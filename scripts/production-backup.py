#!/usr/bin/env python3
"""Consistent cold backup, encrypted before reaching disk. Run as root on the VPS."""
import argparse
import datetime
import json
import os
from pathlib import Path
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parents[1]
DOCKER = ROOT / 'contrib/docker'
COMPOSE = [str(ROOT / 'scripts/production-compose.sh')]

def output(command):
    return subprocess.check_output(command, text=True)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--recipient', required=True, help='age public recipient file')
    parser.add_argument('--output', required=True, help='new .tar.age path')
    args = parser.parse_args()
    os.umask(0o077)
    target = Path(args.output).resolve()
    if target.exists():
        raise SystemExit('Refusing to overwrite a backup')
    config = json.loads(output(COMPOSE + ['config', '--format', 'json']))
    running = output(COMPOSE + ['ps', '--services', '--status', 'running']).split()
    subprocess.run(COMPOSE + ['stop'], check=True)
    try:
        with target.open('xb') as destination:
            encrypt = subprocess.Popen(['age', '-R', args.recipient], stdin=subprocess.PIPE, stdout=destination)
            try:
                with tarfile.open(fileobj=encrypt.stdin, mode='w|') as archive:
                    archive.add(DOCKER / '.env.production', arcname='config/.env.production')
                    archive.add(DOCKER / 'docker-compose.prod.yaml', arcname='config/docker-compose.prod.yaml')
                    archive.add(DOCKER / 'letsencrypt', arcname='config/letsencrypt')
                    releases = DOCKER / 'production/releases'
                    if releases.exists():
                        archive.add(releases, arcname='config/releases')
                    for logical, volume in config['volumes'].items():
                        result = subprocess.run(['docker', 'volume', 'inspect', volume['name']], capture_output=True, text=True)
                        if result.returncode:
                            continue  # Service has not yet been deployed.
                        mount = json.loads(result.stdout)[0]['Mountpoint']
                        archive.add(mount, arcname='volumes/' + logical)
                encrypt.stdin.close()
                if encrypt.wait() != 0:
                    raise RuntimeError('Encryption failed')
            except BaseException:
                encrypt.kill()
                encrypt.wait()
                target.unlink(missing_ok=True)
                raise
    finally:
        if running:
            subprocess.run(COMPOSE + ['start'] + running, check=True)
    print('Encrypted consistent backup created:', target)

if __name__ == '__main__':
    main()
