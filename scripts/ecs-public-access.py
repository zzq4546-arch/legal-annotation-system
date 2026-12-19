#!/usr/bin/env python3
"""本次公网 IP 入口：prepare（仅挑战入口）、issue（申请）、activate（发布）。"""
import os
from pathlib import Path
import shutil
import subprocess
import sys

IP = '8.159.130.179'
CERTBOT = '/opt/las-acme/bin/certbot'
CERT = Path('/etc/letsencrypt/live/las-public-ip')
SITE = Path('/etc/nginx/sites-available/las-public')
ROOT = Path('/var/www/las-acme')
HOOK = Path('/usr/local/sbin/las-public-renew')


def run(args):
    return subprocess.run(args, check=True)


def write(path, content, mode=0o644):
    path = Path(path)
    path.write_text(content)
    path.chmod(mode)


def http_server(active):
    fallback = 'return 301 https://' + IP + '$request_uri;' if active else 'return 404;'
    return f'''# Managed LAS public endpoint
server {{
    listen 80 default_server;
    server_name {IP};
    access_log /var/log/nginx/las-access.log las_public;
    location ^~ /.well-known/acme-challenge/ {{
        root {ROOT};
        default_type text/plain;
        try_files $uri =404;
    }}
    location / {{ {fallback} }}
}}
'''


def prepare():
    assert not SITE.exists(), '已有公网站点配置，停止以避免覆盖'
    ROOT.mkdir(parents=True, exist_ok=True)
    challenge = ROOT / '.well-known/acme-challenge'
    challenge.mkdir(parents=True, exist_ok=True)
    write(challenge / 'las-connectivity-check', 'LAS_ACME_OK\n')
    write('/etc/nginx/conf.d/las-log-format.conf',
          'log_format las_public \'$remote_addr [$time_iso8601] "$request_method $uri $server_protocol" $status $body_bytes_sent\';\n')
    write(SITE, http_server(False))
    default = Path('/etc/nginx/sites-enabled/default')
    if default.is_symlink() and default.resolve() == Path('/etc/nginx/sites-available/default'):
        default.unlink()  # 仅取消新装 Nginx 欢迎页链接，原配置文件保留。
    Path('/etc/nginx/sites-enabled/las-public').symlink_to(SITE)
    shutil.copy2(Path(__file__).with_name('ecs-public-renew.py'), HOOK)
    HOOK.chmod(0o700)
    run(['nginx', '-t'])
    run(['systemctl', 'enable', '--now', 'nginx'])
    run(['systemctl', 'reload', 'nginx'])
    run(['curl', '--fail', '--silent', '--show-error', '--retry', '5', '--retry-all-errors',
         '--retry-delay', '1', '-H', 'Host: ' + IP,
         'http://127.0.0.1/.well-known/acme-challenge/las-connectivity-check'])


def issue(staging):
    args = [CERTBOT, 'certonly', '--non-interactive', '--agree-tos',
            '--register-unsafely-without-email', '--webroot', '--webroot-path', str(ROOT),
            '--ip-address', IP, '--cert-name', 'las-public-ip', '--preferred-profile', 'shortlived']
    if staging:
        args += ['--dry-run']
    else:
        args += ['--deploy-hook', str(HOOK)]
    run(args)


def activate():
    run(['openssl', 'verify', '-verify_ip', IP, '-CAfile', '/etc/ssl/certs/ca-certificates.crt',
         '-untrusted', str(CERT / 'chain.pem'), str(CERT / 'cert.pem')])
    run(['openssl', 'x509', '-checkend', '86400', '-noout', '-in', str(CERT / 'cert.pem')])
    public = http_server(True) + f'''
server {{
    listen 443 ssl default_server;
    server_name {IP};
    ssl_certificate {CERT}/fullchain.pem;
    ssl_certificate_key {CERT}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:LASSSL:10m;
    ssl_session_timeout 1h;
    server_tokens off;
    client_max_body_size 104m;
    access_log /var/log/nginx/las-access.log las_public;
    error_log /var/log/nginx/las-error.log warn;
    if ($host != "{IP}") {{ return 444; }}
    location / {{
        proxy_pass https://127.0.0.1:8443;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host {IP};
        proxy_set_header Forwarded "";
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-Port 443;
        proxy_set_header X-Forwarded-Host {IP};
        proxy_ssl_server_name on;
        proxy_ssl_name localhost;
        proxy_ssl_verify on;
        proxy_ssl_verify_depth 2;
        proxy_ssl_trusted_certificate /etc/las/tls/localhost.crt;
        proxy_connect_timeout 5s;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
    }}
}}
'''
    previous = SITE.read_text()
    write(SITE, public)
    try:
        run(['nginx', '-t'])
    except Exception:
        write(SITE, previous)
        raise
    # Nginx 覆盖所有转发头，Tomcat 仅信任来自回环代理的头。
    env = Path('/etc/las/runtime.env')
    values = env.read_text().splitlines()
    keys = {'SERVER_FORWARD_HEADERS_STRATEGY', 'SERVER_TOMCAT_REMOTEIP_INTERNAL_PROXIES'}
    values = [line for line in values if line.split('=', 1)[0] not in keys]
    values += ['SERVER_FORWARD_HEADERS_STRATEGY=native',
               r"SERVER_TOMCAT_REMOTEIP_INTERNAL_PROXIES='127\.0\.0\.1'"]
    write(env, '\n'.join(values) + '\n', 0o600)
    run(['systemctl', 'restart', 'las'])
    run([str(HOOK)])
    write('/etc/systemd/system/las-cert-renew.service', f'''[Unit]
Description=Renew LAS public IP certificate
Wants=network-online.target
After=network-online.target nginx.service

[Service]
Type=oneshot
ExecStart={CERTBOT} renew --quiet --cert-name las-public-ip
ExecStartPost=/usr/bin/openssl x509 -checkend 172800 -noout -in {CERT}/cert.pem
TimeoutStartSec=900
UMask=0077
''')
    write('/etc/systemd/system/las-cert-renew.timer', '''[Unit]
Description=Check LAS public certificate renewal every six hours

[Timer]
OnCalendar=*-*-* 00,06,12,18:00:00
RandomizedDelaySec=15min
Persistent=true

[Install]
WantedBy=timers.target
''')
    run(['systemd-analyze', 'verify', '/etc/systemd/system/las-cert-renew.service',
         '/etc/systemd/system/las-cert-renew.timer'])
    run(['systemctl', 'daemon-reload'])
    run(['systemctl', 'enable', '--now', 'las-cert-renew.timer'])
    run(['systemctl', 'start', 'las-cert-renew.service'])
    print('Activated public HTTPS:', 'https://' + IP + '/')


if __name__ == '__main__':
    assert os.geteuid() == 0
    if sys.argv[1:] == ['prepare']:
        prepare()
    elif sys.argv[1:] == ['test-issuance']:
        issue(True)
    elif sys.argv[1:] == ['issue']:
        issue(False)
    elif sys.argv[1:] == ['activate']:
        activate()
    else:
        raise SystemExit('使用 prepare | test-issuance | issue | activate')
