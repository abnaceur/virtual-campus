#!/usr/bin/env python3
"""Create unique local secrets once; does not replace existing environment or ACME state."""
from pathlib import Path
import os
import secrets
import subprocess
ROOT = Path(__file__).resolve().parents[1]
directory = ROOT/'contrib/docker'
os.umask(0o077)
content = (directory/'.env.production.example').read_text()
for key in ['SECRET_KEY','ADMIN_SESSION_SECRET','ADMIN_ENCRYPTION_KEY','ADMIN_INTERNAL_TOKEN',
            'VC_ADMIN_API_TOKEN','MAP_STORAGE_API_TOKEN','SESSION_SECRET','VC_ANALYTICS_HASH_SECRET',
            'VC_ANALYTICS_DB_PASSWORD','SECRET_JITSI_KEY','JICOFO_AUTH_PASSWORD','JVB_AUTH_PASSWORD']:
    content = content.replace('\n'+key+'=\n', '\n'+key+'='+secrets.token_hex(32)+'\n')
revision = subprocess.check_output(['git','-C',str(ROOT),'rev-parse','HEAD'],text=True).strip()
content = content.replace('RELEASE_REVISION=\n', 'RELEASE_REVISION='+revision+'\n')
with (directory/'.env.production').open('x') as file:
    file.write(content)
acme = directory/'letsencrypt'
acme.mkdir(mode=0o700,exist_ok=True)
state = acme/'acme.json'
if not state.exists():
    state.touch(mode=0o600)
print('Created private environment. Configure verified Gateway values before enabling sign-in.')
