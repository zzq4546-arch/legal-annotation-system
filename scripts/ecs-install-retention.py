#!/usr/bin/env python3
"""在本次 ECS 部署上启用用户确认的三天备份保留；先上传三个 mjs 文件至 /root。"""
import grp
import os
from pathlib import Path
import subprocess
import tempfile
import time

NODE = '/opt/las-runtime/node-v24.24.0-linux-x64/bin'
WEB = Path('/opt/las-current/apps/web').resolve()
HELPER = Path('/usr/local/sbin/las-backup')
ENV = Path('/etc/las/backup.env')


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def replace(path, data, mode, group=0):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.las-retention-', delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, mode)
        os.chown(temporary, 0, group)
        os.replace(temporary, path)
    finally:
        if temporary and temporary.exists():
            temporary.unlink()


def main():
    assert os.geteuid() == 0
    files = ['backup.mjs', 'retention.mjs', 'retention.test.mjs']
    for name in files:
        assert (Path('/root') / name).is_file()
    assert HELPER.is_file() and ENV.is_file()
    old_helper = HELPER.read_text()
    assert 'node ops/backup.mjs once' in old_helper
    lines = ENV.read_text().splitlines()
    lines = [line for line in lines if not line.startswith('LAS_BACKUP_RETENTION_DAYS=')]
    lines.append('LAS_BACKUP_RETENTION_DAYS=3')
    run(['systemctl', 'stop', 'las-backup.timer'])
    try:
        # 不中断正在执行的备份。
        for attempt in range(300):
            state = subprocess.check_output(['systemctl', 'show', 'las-backup.service',
                                             '-p', 'ActiveState', '--value'], text=True).strip()
            if state not in {'active', 'activating', 'deactivating', 'reloading'}:
                break
            time.sleep(1)
        else:
            raise RuntimeError('备份仍在执行，未修改配置')
        group = grp.getgrnam('las').gr_gid
        for name in files:
            replace(WEB / 'ops' / name, (Path('/root') / name).read_bytes(), 0o640, group)
        replace(ENV, ('\n'.join(lines) + '\n').encode(), 0o600)
        helper = f'''#!/bin/sh
set -eu
set -a
. /etc/las/backup.env
set +a
export PATH={NODE}:/usr/bin:/bin
cd /opt/las-current/apps/web
backup_status=0
node ops/backup.mjs once || backup_status=$?
if [ -f /var/backups/las/verified.json ]; then
  chown root:las /var/backups/las/verified.json
  chmod 640 /var/backups/las/verified.json
fi
exit "$backup_status"
'''
        replace(HELPER, helper.encode(), 0o700)
        run(['sh', '-n', str(HELPER)])
        run([NODE + '/node', '--check', str(WEB / 'ops/backup.mjs')])
        run(['systemctl', 'start', 'las-backup.service'])
    finally:
        run(['systemctl', 'start', 'las-backup.timer'])
    print('已启用三天保留策略，备份及清理执行成功，定时任务已恢复。')


if __name__ == '__main__':
    main()
