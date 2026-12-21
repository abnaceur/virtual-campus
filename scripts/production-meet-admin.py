#!/usr/bin/env python3
"""Provision the separate meeting admin; passwords go to container stdin only."""
import getpass
import json
from pathlib import Path
import subprocess

if __name__ == '__main__':
    email = input('Meeting admin email: ').strip()
    password = getpass.getpass('Password: ')
    if password != getpass.getpass('Repeat password: '):
        raise SystemExit('Passwords do not match')
    subprocess.run([
        str(Path(__file__).resolve().parent / 'production-compose.sh'),
        'exec', '-T', 'meet-portal', 'node', 'meet-portal.js', '--set-admin',
    ], input=json.dumps({'email': email, 'password': password}), text=True, check=True)
