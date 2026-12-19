#!/usr/bin/env python3
"""本次 ECS 首次部署；仅在已安装 PG17/Node24/Chrome 的目标机以 root 运行。"""
import grp
import os
from pathlib import Path
import pwd
import secrets
import subprocess

RELEASE = Path('/opt/las-releases/20261219-0d6127e')
NODE = '/opt/las-runtime/node-v24.24.0-linux-x64/bin'
ETC = Path('/etc/las')
VAULT = Path('/var/backups/las')


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def write(path, content, mode=0o600, group=None):
    path = Path(path)
    # 部署配置只首次创建，重跑不会覆盖凭据或服务。
    with path.open('x') as stream:
        stream.write(content)
    path.chmod(mode)
    if group:
        os.chown(path, 0, grp.getgrnam(group).gr_gid)


def sql(query, database='postgres', capture=False):
    result = run(['runuser', '-u', 'postgres', '--', 'psql', '-X', '-v',
                  'ON_ERROR_STOP=1', '-At', '-d', database], input=query,
                 text=True, stdout=subprocess.PIPE if capture else subprocess.DEVNULL)
    return result.stdout.strip() if capture else None


def main():
    assert os.geteuid() == 0, '仅允许 root 初始化'
    assert (RELEASE / 'apps/api/target/api-0.0.1-SNAPSHOT.jar').is_file()
    assert (RELEASE / 'apps/web/dist/index.html').is_file()
    assert not ETC.exists(), '已有 /etc/las，停止以保留原配置'
    assert not Path('/etc/systemd/system/las.service').exists()
    assert not Path('/opt/las-current').exists()
    run([NODE + '/node', '--version'])
    run(['google-chrome', '--version'])
    run(['pg_isready', '-h', '127.0.0.1', '-p', '5432'])
    assert sql("SELECT count(*) FROM pg_roles WHERE rolname IN "
               "('annotation_owner','annotation_app','las_backup');", capture=True) == '0', '已有角色，停止'
    assert sql("SELECT count(*) FROM pg_database WHERE datname='annotation_prod';", capture=True) == '0'

    las = pwd.getpwnam('las')
    ETC.mkdir(mode=0o750)
    os.chown(ETC, 0, las.pw_gid)
    (ETC / 'tls').mkdir(mode=0o750)
    os.chown(ETC / 'tls', 0, las.pw_gid)
    VAULT.mkdir(mode=0o751)
    os.chown(VAULT, 0, las.pw_gid)
    (VAULT / 'wal').mkdir(mode=0o700)
    postgres = pwd.getpwnam('postgres')
    os.chown(VAULT / 'wal', postgres.pw_uid, postgres.pw_gid)
    logs = Path('/var/log/las')
    logs.mkdir(mode=0o750)
    os.chown(logs, las.pw_uid, las.pw_gid)

    owner, app, backup, tls = [secrets.token_hex(32) for _ in range(4)]
    jdbc = 'jdbc:postgresql://127.0.0.1:5432/annotation_prod'
    write(ETC / 'migrate.env', f'LAS_JDBC={jdbc}\nLAS_OWNER_PASSWORD={owner}\n')
    write(ETC / 'backup.env', f'LAS_JDBC={jdbc}\nLAS_BACKUP_PASSWORD={backup}\n'
          'LAS_PG_BIN=/usr/lib/postgresql/17/bin\nLAS_BACKUP_DIR=/var/backups/las\n'
          'LAS_BACKUP_RETENTION_DAYS=3\n')
    write(ETC / 'runtime.env', f'LAS_JDBC={jdbc}\nLAS_APP_PASSWORD={app}\n'
          f'LAS_TLS_PASSWORD={tls}\nLAS_KEYSTORE=/etc/las/tls/localhost.p12\n'
          'LAS_BIND=127.0.0.1\nLAS_PORT=8443\nLAS_LOG_DIR=/var/log/las\n'
          'LAS_BACKUP_MARKER=/var/backups/las/verified.json\n')
    sql(f"CREATE ROLE annotation_owner LOGIN PASSWORD '{owner}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;\n"
        f"CREATE ROLE annotation_app LOGIN PASSWORD '{app}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;\n"
        f"CREATE ROLE las_backup LOGIN REPLICATION PASSWORD '{backup}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;\n"
        "CREATE DATABASE annotation_prod OWNER annotation_owner;\n"
        "REVOKE CONNECT ON DATABASE annotation_prod FROM PUBLIC;\n"
        "GRANT CONNECT ON DATABASE annotation_prod TO annotation_owner,annotation_app,las_backup;")
    sql('GRANT pg_read_all_settings TO las_backup;\nGRANT EXECUTE ON FUNCTION '
        'pg_control_system(),pg_create_restore_point(text),pg_switch_wal() TO las_backup;', 'annotation_prod')
    write('/etc/postgresql/17/main/conf.d/las.conf',
          "listen_addresses = '127.0.0.1'\nmax_connections = 40\nshared_buffers = '128MB'\n"
          "archive_mode = on\narchive_library = 'basic_archive'\n"
          "basic_archive.archive_directory = '/var/backups/las/wal'\narchive_timeout = '5min'\n"
          "max_wal_size = '1GB'\nmin_wal_size = '80MB'\n", 0o644)
    run(['pg_ctlcluster', '17', 'main', 'restart'])

    # 私钥和 PKCS12 始终只留 ECS；30 天自签证书仅用于 SSH 隧道。
    certenv = {**os.environ, 'LAS_TLS_PASSWORD': tls}
    run(['openssl', 'req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '30',
         '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
         '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'extendedKeyUsage=serverAuth',
         '-keyout', str(ETC / 'tls/localhost.key'), '-out', str(ETC / 'tls/localhost.crt')],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    (ETC / 'tls/localhost.key').chmod(0o600)
    run(['openssl', 'pkcs12', '-export', '-name', 'las-localhost',
         '-inkey', str(ETC / 'tls/localhost.key'), '-in', str(ETC / 'tls/localhost.crt'),
         '-out', str(ETC / 'tls/localhost.p12'), '-passout', 'env:LAS_TLS_PASSWORD'], env=certenv)
    os.chown(ETC / 'tls/localhost.p12', 0, las.pw_gid)
    (ETC / 'tls/localhost.p12').chmod(0o640)
    (ETC / 'tls/localhost.crt').chmod(0o644)

    run(['java', '-Xmx256m', '-jar', 'target/api-0.0.1-SNAPSHOT.jar', 'migrate'],
        cwd=RELEASE / 'apps/api', env={**os.environ, 'LAS_JDBC': jdbc, 'LAS_OWNER_PASSWORD': owner})
    # 服务只能读取发布代码；业务文件写入数据库和独立日志目录。
    run(['chown', '-R', 'root:las', str(RELEASE)])
    run(['chmod', '-R', 'g+rX,g-w,o-rwx', str(RELEASE)])
    Path('/opt/las-current').symlink_to(RELEASE)

    write('/etc/systemd/system/las.service', f'''[Unit]
Description=Legal annotation HTTPS (SSH tunnel)
After=network.target postgresql@17-main.service
Requires=postgresql@17-main.service

[Service]
Type=simple
User=las
Group=las
WorkingDirectory=/opt/las-current/apps/api
EnvironmentFile=/etc/las/runtime.env
Environment=PATH={NODE}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=/usr/bin/java -Xms128m -Xmx448m -XX:MaxDirectMemorySize=96m -jar target/api-0.0.1-SNAPSHOT.jar --spring.profiles.active=prod --spring.config.location=classpath:/ --spring.datasource.hikari.maximum-pool-size=6 --spring.datasource.hikari.minimum-idle=2
Restart=on-failure
RestartSec=5
TimeoutStopSec=45
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/log/las /var/lib/las
MemoryHigh=900M
MemoryMax=1100M
TasksMax=256

[Install]
WantedBy=multi-user.target
''', 0o644)
    # root 专用入口：读取迁移凭据后通过环境传递，密码不放入命令行。
    write('/usr/local/sbin/las-account', f'''#!/usr/bin/python3
import os,sys
from pathlib import Path
env = {{**os.environ, "PATH": "{NODE}:/usr/bin:/bin"}}
for line in Path("/etc/las/migrate.env").read_text().splitlines():
    key,value=line.split("=",1)
    env[key]=value
os.chdir("/opt/las-current/apps/web")
os.execve("/usr/sbin/runuser",["runuser","--preserve-environment","-u","las","--","{NODE}/node","account.mjs",*sys.argv[1:]],env)
''', 0o700)
    write('/usr/local/sbin/las-backup', f'''#!/bin/sh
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
''', 0o700)
    write('/etc/systemd/system/las-backup.service', '''[Unit]
Description=LAS verified physical backup and WAL checkpoint
After=postgresql@17-main.service
Requires=postgresql@17-main.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/las-backup
UMask=0077
TimeoutStartSec=300
''', 0o644)
    write('/etc/systemd/system/las-backup.timer', '''[Unit]
Description=LAS backup every five minutes

[Timer]
OnBootSec=2min
OnUnitInactiveSec=5min
Unit=las-backup.service

[Install]
WantedBy=timers.target
''', 0o644)
    run(['systemd-analyze', 'verify', '/etc/systemd/system/las.service',
         '/etc/systemd/system/las-backup.service', '/etc/systemd/system/las-backup.timer'])
    run(['systemctl', 'daemon-reload'])
    run(['systemctl', 'enable', '--now', 'las.service', 'las-backup.timer'])
    run(['systemctl', 'start', 'las-backup.service'])
    print('Provision complete; no credentials printed.')


if __name__ == '__main__':
    main()
