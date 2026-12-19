#!/bin/sh
# Execute as root on the ECS, from this directory. Contains no credentials.
set -eu
[ "$(id -u)" = 0 ]
cd "$(dirname "$0")"
if ! command -v aria2c >/dev/null 2>&1; then
    apt-get update
    apt-get install -y --no-install-recommends aria2
fi
install -d -m 755 /usr/local/lib/las-autodeploy
install -m 644 agent.py /usr/local/lib/las-autodeploy/agent.py
install -d -m 750 /var/lib/las-deploy
install -d -m 755 /var/lib/las-deploy/public
chmod 755 /var/lib/las-deploy
cat > /etc/systemd/system/las-autodeploy.service <<'UNIT'
[Unit]
Description=Deploy tested main releases from GitHub
After=network-online.target
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -B /usr/local/lib/las-autodeploy/agent.py
TimeoutStartSec=1800
UMask=0077
PrivateTmp=true
ProtectHome=true
NoNewPrivileges=true
[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/las-autodeploy.timer <<'UNIT'
[Unit]
Description=Check for tested main releases every two minutes
[Timer]
OnBootSec=1min
OnUnitInactiveSec=2min
RandomizedDelaySec=10s
Unit=las-autodeploy.service
[Install]
WantedBy=timers.target
UNIT
python3 - <<'PY'
from pathlib import Path
p = Path('/etc/nginx/sites-available/las-public')
s = p.read_text()
if 'location = /__deploy/status' not in s:
    backup = p.with_name('las-public.before-autodeploy')
    if not backup.exists():
        backup.write_text(s)
    needle = '    location / {\n        proxy_pass'
    assert needle in s
    s = s.replace(needle, '''    location = /__deploy/status {
        alias /var/lib/las-deploy/public/status.json;
        default_type application/json;
        add_header Cache-Control "no-store" always;
        limit_except GET { deny all; }
    }
''' + needle)
    p.write_text(s)
PY
nginx -t
systemctl reload nginx
systemctl daemon-reload
systemctl enable --now las-autodeploy.timer
