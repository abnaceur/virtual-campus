#!/usr/bin/env python3
"""Decrypt and verify a backup in isolated disposable containers with no network."""
import argparse
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tarfile
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]

def run(args, **kwargs):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **kwargs)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--identity', required=True)
    parser.add_argument('backup')
    parser.add_argument('--check-probe', action='store_true', help='Verify the deployment attendance and map probes')
    parser.add_argument('--check-app', action='store_true', help='Start the archived play image against isolated restored storage')
    args = parser.parse_args()
    os.umask(0o077)
    directory = Path(tempfile.mkdtemp(prefix='1122-restore-', dir='/root'))
    containers = []
    network = None
    try:
        decrypt = subprocess.Popen(['age', '-d', '-i', args.identity, args.backup], stdout=subprocess.PIPE)
        with tarfile.open(fileobj=decrypt.stdout, mode='r|') as archive:
            archive.extractall(directory, filter='data')
        if decrypt.wait() != 0:
            raise RuntimeError('Decryption failed')
        # Recovery must use the archived release, even after the live stack changes.
        env = directory/'config/.env.production'
        values = dict(line.split('=', 1) for line in env.read_text().splitlines()
                      if line and not line.startswith('#') and '=' in line)
        revision = values.get('RELEASE_REVISION', '')
        if len(revision) != 40 or any(c not in '0123456789abcdef' for c in revision):
            raise RuntimeError('Backup has no valid source revision')
        config = json.loads((directory/'config/releases'/revision/'images.json').read_text())
        assert config['x-source-revision'] == revision
        if args.check_app:
            network = '1122-restore-'+uuid.uuid4().hex[:10]
            run(['docker','network','create','--internal',network])
        database = directory/'volumes/admin-data/admin.sqlite'
        with sqlite3.connect(database) as db:
            assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
            assert db.execute("SELECT COUNT(*) FROM settings").fetchone()[0] > 0
        runtime = json.loads((directory/'volumes/oauth-runtime/oauth-config.json').read_text())
        assert runtime['session_secret']
        run(['docker','run','--rm','--network','none','--env-file',str(env),
             '-e','ADMIN_DB_PATH=/restore/admin.sqlite','-e','OAUTH_RUNTIME_CONFIG=/tmp/oauth-config.json',
             '-v',f'{database.parent}:/restore', config['services']['admin-space']['image'],
             'node','-e',"const {db,decrypt}=require('./db');const r=db.prepare('SELECT session_secret_encrypted FROM oauth_client_config WHERE id=1').get();if(!decrypt(r.session_secret_encrypted))process.exit(1);db.close()"])
        print('SQLite integrity, OAuth runtime, and recovered encryption key: PASS')
        for service, volume, target, probe, command in [
            ('virtual-campus-db','virtual-campus-db-data','/var/lib/postgresql/data',
             ['pg_isready','-U','virtual_campus_user','-d','virtual_campus'],[]),
            ('redis','redisdata','/data',['redis-cli','ping'],['redis-server','--appendonly','yes'])
        ]:
            source = directory/'volumes'/volume
            if not source.exists():
                raise RuntimeError('Missing required volume: '+volume)
            name = '1122-restore-'+uuid.uuid4().hex[:10]
            containers.append(name)
            # Extracted data may have a different numeric owner; the image entrypoint repairs it.
            net_args = ['--network',network,'--network-alias',service] if network else ['--network','none']
            run(['docker','run','-d','--name',name,*net_args,'-v',f'{source}:{target}',
                 config['services'][service]['image']]+command)
            for attempt in range(30):
                result = subprocess.run(['docker','exec',name]+probe, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                if result.returncode == 0:
                    break
                time.sleep(1)
            else:
                raise RuntimeError(service+' restore did not become ready')
            if service == 'virtual-campus-db':
                result = run(['docker','exec',name,'psql','-U','virtual_campus_user','-d','virtual_campus','-Atc',
                              "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"]).stdout
                assert int(result) > 0, 'Analytics migrations absent in restored database'
                if args.check_probe:
                    probe = run(['docker','exec',name,'psql','-U','virtual_campus_user','-d','virtual_campus','-Atc',
                                 "SELECT count(*) FROM vc_attendance_sessions WHERE user_uuid='deployment-restore-probe'"]).stdout
                    assert int(probe) == 1, 'Attendance probe missing from restored database'
            print(service+' isolated restore: PASS')
        if args.check_app:
            archived = json.loads(run(['docker','compose','--env-file',str(env),
                '-f',str(directory/'config/docker-compose.prod.yaml'),'config','--format','json']).stdout)
            for dependency, mounts in [
                ('admin-space', [('admin-data','/app/data'),('oauth-runtime','/runtime')]),
                ('back', []), ('map-storage', [('map-storage-data','/maps')])
            ]:
                settings = archived['services'][dependency]['environment']
                assert all('\n' not in str(value) for value in settings.values())
                dependency_env = directory/(dependency+'.env')
                dependency_env.write_text(''.join(f'{key}={value}\n' for key,value in settings.items() if value is not None))
                dependency_name = '1122-restore-'+dependency+'-'+uuid.uuid4().hex[:8]
                containers.append(dependency_name)
                mount_args = [arg for volume,target in mounts
                              for arg in ['-v',f'{directory / "volumes" / volume}:{target}']]
                run(['docker','run','-d','--name',dependency_name,'--network',network,
                     '--network-alias',dependency,'--env-file',str(dependency_env),*mount_args,
                     config['services'][dependency]['image']])
            play_env = directory/'play.env'
            entries = archived['services']['play']['environment']
            assert all('\n' not in str(value) for value in entries.values())
            play_env.write_text(''.join(f'{key}={value}\n' for key,value in entries.items() if value is not None))
            name = '1122-restore-play-'+uuid.uuid4().hex[:10]
            containers.append(name)
            run(['docker','run','-d','--name',name,'--network',network,'--env-file',str(play_env),
                 config['services']['play']['image']])
            for attempt in range(40):
                result = subprocess.run(['docker','exec',name,'curl','-fsS','http://localhost:3000/ping'],
                                        stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
                if result.returncode == 0:
                    break
                time.sleep(1)
            else:
                raise RuntimeError('Archived application did not start against restored storage')
            if args.check_probe:
                remaining = run(['docker','exec',containers[0],'psql','-U','virtual_campus_user','-d','virtual_campus','-Atc',
                    "SELECT count(*) FROM vc_attendance_sessions WHERE user_uuid='deployment-restore-probe'"]).stdout
                assert int(remaining) == 1, 'Archived application migration removed restored attendance'
            print('Archived application startup with restored PostgreSQL/Redis: PASS ('+revision+')')
        assert (directory/'volumes/map-storage-data').is_dir()
        if args.check_probe:
            assert (directory/'volumes/map-storage-data/.1122-restore-probe').read_text().strip() == '1122 restore verification'
            print('Attendance and map persistence probes: PASS')
        for volume in ['jitsi-prosody-config','jitsi-prosody-data','jitsi-web-config','jitsi-jicofo-config','jitsi-jvb-config']:
            assert (directory/'volumes'/volume).is_dir(), volume
        assert (directory/'config/letsencrypt/acme.json').stat().st_size > 0
        print('Map, Jitsi, and ACME state restored: PASS (remote media requires separate verification)')
    finally:
        for name in containers:
            subprocess.run(['docker','rm','-f',name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if network:
            subprocess.run(['docker','network','rm',network], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.rmtree(directory)

if __name__ == '__main__':
    main()
