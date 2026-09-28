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
    args = parser.parse_args()
    os.umask(0o077)
    directory = Path(tempfile.mkdtemp(prefix='1122-restore-', dir='/root'))
    containers = []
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
            run(['docker','run','-d','--name',name,'--network','none','-v',f'{source}:{target}',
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
        shutil.rmtree(directory)

if __name__ == '__main__':
    main()
