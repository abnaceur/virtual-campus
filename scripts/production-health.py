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
    for attempt in range(36):
        result = subprocess.run(COMPOSE+['ps','--format','json'],capture_output=True,text=True,check=True)
        rows = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
        if len(rows) == 15 and all(row.get('Health') == 'healthy' for row in rows):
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
    report['result'] = 'PASS'
except Exception as error:
    report['result'] = 'FAIL'
    report['error_type'] = type(error).__name__
output = Path('/var/lib/1122-campus/deployment-health.json')
output.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
output.write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report))
raise SystemExit(0 if report['result'] == 'PASS' else 1)
