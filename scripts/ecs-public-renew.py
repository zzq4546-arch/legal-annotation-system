#!/usr/bin/env python3
"""Certbot 成功续期后的 root 钩子；同时维护回环上游证书。"""
import grp
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import tempfile
import time
import urllib.request


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def main():
    assert os.geteuid() == 0
    tls = Path('/etc/las/tls')
    # 公网证书与上游证书独立。上游不足两周时续成一年，私钥仍留 ECS。
    valid = subprocess.run(['openssl', 'x509', '-checkend', str(14 * 86400),
                            '-noout', '-in', str(tls / 'localhost.crt')],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    if not valid:
        cfg = dict(line.split('=', 1) for line in Path('/etc/las/runtime.env').read_text().splitlines() if '=' in line)
        env = {**os.environ, 'LAS_TLS_PASSWORD': cfg['LAS_TLS_PASSWORD']}
        with tempfile.TemporaryDirectory(prefix='.public-renew-', dir=tls) as temporary:
            work = Path(temporary)
            run(['openssl', 'req', '-x509', '-new', '-key', str(tls / 'localhost.key'),
                 '-days', '365', '-subj', '/CN=localhost',
                 '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
                 '-addext', 'basicConstraints=critical,CA:FALSE',
                 '-addext', 'extendedKeyUsage=serverAuth', '-out', str(work / 'localhost.crt')],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            run(['openssl', 'pkcs12', '-export', '-name', 'las-localhost',
                 '-inkey', str(tls / 'localhost.key'), '-in', str(work / 'localhost.crt'),
                 '-out', str(work / 'localhost.p12'), '-passout', 'env:LAS_TLS_PASSWORD'], env=env)
            for name in ['localhost.crt', 'localhost.p12']:
                shutil.copy2(tls / name, tls / (name + '.previous'))
                (tls / (name + '.previous')).chmod(0o600)
                os.chown(work / name, 0, grp.getgrnam('las').gr_gid)
                (work / name).chmod(0o640 if name.endswith('.p12') else 0o644)
                os.replace(work / name, tls / name)
        run(['systemctl', 'restart', 'las'])
    ctx = ssl.create_default_context(cafile=str(tls / 'localhost.crt'))
    for attempt in range(60):
        try:
            with urllib.request.urlopen('https://127.0.0.1:8443/health/ready', context=ctx, timeout=3) as response:
                assert response.status == 200
                break
        except Exception:
            if attempt == 59:
                raise
            time.sleep(1)
    run(['nginx', '-t'])
    run(['systemctl', 'reload', 'nginx'])
    print('Public TLS deployed; verified upstream TLS retained.')


if __name__ == '__main__':
    main()
