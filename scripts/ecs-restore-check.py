#!/usr/bin/env python3
"""从本次已校验备份进行隔离恢复；不写原数据库。"""
import json
import os
from pathlib import Path
import pwd
import shlex
import shutil
import subprocess
import time
import uuid

BIN = '/usr/lib/postgresql/17/bin'
NODE = '/opt/las-runtime/node-v24.24.0-linux-x64/bin/node'
VAULT = Path('/var/backups/las')


def run(args, **kw):
    return subprocess.run(args, check=True, **kw)


def main():
    assert os.geteuid() == 0
    evidence = json.loads(Path('/root/las-deployment-smoke.json').read_text())
    document = str(uuid.UUID(evidence['document_version_id']))
    # 新的恢复点必须包含接口验收所写的文书。
    run(['/usr/local/sbin/las-backup'])
    point = json.loads((VAULT / 'verified.json').read_text())['name']
    target = Path('/var/lib/postgresql/las-restore-check-' + uuid.uuid4().hex)
    env = {**os.environ, 'LAS_BACKUP_DIR': str(VAULT), 'LAS_PG_BIN': BIN}
    restore_tool = str(Path('/opt/las-current/apps/web/ops/restore.mjs').resolve())
    run([NODE, restore_tool, point, str(target)], env=env)
    postgres = pwd.getpwnam('postgres')
    for parent, dirs, files in os.walk(target):
        os.chown(parent, postgres.pw_uid, postgres.pw_gid)
        for name in dirs + files:
            os.chown(Path(parent) / name, postgres.pw_uid, postgres.pw_gid)
    options = shlex.join([
        '-c', 'config_file=/etc/postgresql/17/main/postgresql.conf',
        '-c', 'data_directory=' + str(target),
        '-c', 'external_pid_file=' + str(target / 'restore.pid'),
        '-c', 'port=55433', '-c', 'listen_addresses=127.0.0.1',
        '-c', 'unix_socket_directories=' + str(target),
        '-c', 'archive_mode=off', '-c', 'shared_buffers=32MB',
        '-c', 'logging_collector=off',
    ])
    ctl = ['runuser', '-u', 'postgres', '--', BIN + '/pg_ctl', '-D', str(target)]
    started = False
    succeeded = False
    try:
        run(ctl + ['-o', options, '-l', str(target / 'restore.log'), '-w', '-t', '60', 'start'])
        started = True
        connection = ['runuser', '-u', 'postgres', '--', BIN + '/psql', '-X', '-At',
                      '-h', str(target), '-p', '55433', '-d', 'annotation_prod',
                      '-v', 'ON_ERROR_STOP=1']
        for attempt in range(60):
            state = run(connection, input='SELECT pg_is_in_recovery();', text=True, capture_output=True)
            if state.stdout.strip() == 'f':
                break
            time.sleep(1)
        else:
            raise RuntimeError('隔离实例尚未到达指定恢复点')
        query = f"""SELECT version='25' AND success FROM runtime_schema;
SELECT count(*)=1 FROM users WHERE login='ecs_admin' AND system_role='SUPER_ADMIN';
SELECT count(*)=1 FROM document_versions WHERE id='{document}'
 AND body=E'【部署验收合成文本】\\n本院认为，甲已交货，乙应付款。';
SELECT count(*)=48 FROM pg_tables WHERE schemaname='public' AND tablename<>'flyway_schema_history';
SELECT NOT pg_is_in_recovery();
"""
        result = run(connection, input=query, text=True, capture_output=True)
        assert result.stdout.strip().splitlines() == ['t'] * 5, '恢复核对结果: ' + repr(result.stdout)
        succeeded = True
    finally:
        # 即使启动等待失败，也先检查 pid，再停机；不删除运行中的数据目录。
        if started or (target / 'postmaster.pid').exists():
            run(ctl + ['-m', 'fast', '-w', 'stop'])
        if succeeded:
            shutil.rmtree(target)
            print('已停止隔离恢复实例，并删除本次临时恢复目录。')
    report = {'restore_point': point, 'checks': [
        'Physical backup manifest and archived WAL checksums verified',
        'Isolated PG17 recovery completed on loopback port 55433',
        'Schema V25, 48 business tables, admin role and saved synthetic document verified',
        'Recovery instance stopped and temporary directory removed',
    ]}
    Path('/root/las-deployment-restore.json').write_text(json.dumps(report, indent=2) + '\n')
    Path('/root/las-deployment-restore.json').chmod(0o600)
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
