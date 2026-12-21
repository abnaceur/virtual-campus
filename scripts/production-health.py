#!/usr/bin/env python3
"""Durable post-boot checks; reports contain no credentials or rendered config."""
import json
from pathlib import Path
import subprocess
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
COMPOSE = [str(ROOT/'scripts/production-compose.sh')]
report = {'boot_id': Path('/proc/sys/kernel/random/boot_id').read_text().strip(), 'checked_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
try:
    expected_services = set(subprocess.check_output(COMPOSE+['config','--services'], text=True).split())
    for attempt in range(36):
        result = subprocess.run(COMPOSE+['ps','--format','json'],capture_output=True,text=True,check=True)
        rows = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
        if {row['Service'] for row in rows} == expected_services and all(row.get('Health') == 'healthy' for row in rows):
            break
        time.sleep(5)
    else:
        raise RuntimeError('Services did not all become healthy')
    report['services'] = {row['Service']: row['Health'] for row in rows}
    report['urls'] = {}
    for url in ['https://campus.1122.academy/', 'https://admin-campus.1122.academy/login',
                'https://meet.1122.academy/config.js',
                'https://campus.1122.academy/maps/1122-maps/map-1122-campus.json']:
        with urllib.request.urlopen(url,timeout=20) as response:
            assert response.status == 200
            report['urls'][url] = response.status
    tables = subprocess.check_output(COMPOSE+['exec','-T','virtual-campus-db','psql','-U','virtual_campus_user','-d','virtual_campus','-Atc',"SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"],text=True)
    report['analytics_tables'] = int(tables.strip())
    assert report['analytics_tables'] >= 16
    state = subprocess.check_output(COMPOSE+['exec','-T','admin-space','node','-e', """
const {db,decrypt}=require('./db');
(async()=>{
 const a=db.prepare('SELECT role,status,must_change_password,password_hash FROM admin_users WHERE email=?').get('abdeljalil@1122.academy');
 const o=db.prepare('SELECT enabled,client_secret_encrypted FROM oauth_client_config WHERE id=1').get();
 const r=await fetch('http://play:3000/api/1122/admin/users/gateway%3A1/tags',{headers:{authorization:'Bearer '+process.env.VC_ADMIN_API_TOKEN}});
 const tags=await r.json();
 console.log(JSON.stringify({admin_role:a?.role,admin_status:a?.status,must_change_password:a?.must_change_password,
 bcrypt:Boolean(a?.password_hash?.startsWith('$2')),oauth_enabled:Boolean(o?.enabled),
 oauth_secret_recoverable:Boolean(o?.client_secret_encrypted&&decrypt(o.client_secret_encrypted)),
 named_gateway_moderator:tags.effectiveTags?.includes('admin')===true}));
 db.close();
})().catch(()=>process.exit(1));
"""],text=True,stderr=subprocess.DEVNULL)
    report['persistent_state'] = json.loads(state)
    assert report['persistent_state']['admin_role'] == 'SUPER_ADMIN'
    assert report['persistent_state']['admin_status'] == 'active'
    for field in ['bcrypt','oauth_enabled','oauth_secret_recoverable','named_gateway_moderator']:
        assert report['persistent_state'][field]
    report['result'] = 'PASS'
except Exception as error:
    report['result'] = 'FAIL'
    report['error_type'] = type(error).__name__
output = Path('/var/lib/1122-campus/deployment-health.json')
output.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
output.write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report))
raise SystemExit(0 if report['result'] == 'PASS' else 1)
