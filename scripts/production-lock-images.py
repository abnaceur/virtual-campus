#!/usr/bin/env python3
"""Capture immutable image IDs/digests without serializing environment secrets."""
import json
from pathlib import Path
import subprocess
ROOT = Path(__file__).resolve().parents[1]
config = json.loads(subprocess.check_output([str(ROOT/'scripts/production-compose.sh'), 'config', '--format', 'json']))
services = {}
for name, service in config['services'].items():
    image = json.loads(subprocess.check_output(['docker', 'image', 'inspect', service['image']]))[0]
    services[name] = {'image': (image['RepoDigests'] or [image['Id']])[0], 'pull_policy': 'never'}
revision = subprocess.check_output(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], text=True).strip()
directory = ROOT / 'contrib/docker/production/releases' / revision
directory.mkdir(parents=True, exist_ok=True)
path = directory / 'images.json'
path.write_text(json.dumps({'services': services}, indent=2) + '\n')
print(path)
