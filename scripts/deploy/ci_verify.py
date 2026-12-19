"""Only run on an isolated GitHub runner with its disposable PostgreSQL service."""
import os
import json
from pathlib import Path
import secrets
import re
import subprocess
import time
import urllib.request

root = Path(__file__).resolve().parents[2]
os.chdir(root)
local = root / '.local'
if any((local / name).exists() for name in ['db.properties', 'credentials.json', 'accounts.properties']):
    raise RuntimeError('Refusing to overwrite an existing database configuration')
local.mkdir(exist_ok=True)
owner, app = secrets.token_hex(24), secrets.token_hex(24)
env = dict(os.environ, PGPASSWORD=os.environ['CI_POSTGRES_PASSWORD'])
subprocess.run(['psql', '-h', '127.0.0.1', '-p', '55432', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'],
               input=f"CREATE ROLE annotation_owner LOGIN PASSWORD '{owner}';\nCREATE ROLE annotation_app LOGIN PASSWORD '{app}';\nCREATE DATABASE annotation OWNER annotation_owner;\n", text=True, env=env, check=True)
config = local / 'db.properties'
config.write_text(f'spring.datasource.url=jdbc:postgresql://127.0.0.1:55432/annotation\nspring.datasource.password={app}\nspring.flyway.password={owner}\n')
config.chmod(0o600)
credentials = local / 'credentials.json'
credentials.write_text(json.dumps({'owner': owner, 'app': app}))
credentials.chmod(0o600)
os.environ.update(LOCAL_DB_PORT='55432', LOCAL_API_URL='http://127.0.0.1:8080', LOCAL_WEB_URL='http://127.0.0.1:5173', M1_TEST_DB='isolated')
processes, logs = [], []
def run(args, cwd=root):
    # Only fixed phase labels and numeric exit codes go into annotations.
    labels = {('npm', 'ci'): 'dependency-install', ('npm', 'test'): 'frontend-tests',
              ('npm', 'run'): 'frontend-build-or-smoke', ('sh', 'mvnw'): 'java-verify',
              ('node', 'workflow.mjs'): 'browser-workflow'}
    phase = labels[tuple(args[:2])]
    print('::notice::Starting phase ' + phase, flush=True)
    capture = phase == 'browser-workflow'
    result = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE if capture else None,
                            stderr=subprocess.STDOUT if capture else None, text=True)
    if result.returncode:
        if capture:
            # Never print captured output; export only whitelisted source locations.
            allowed = {p.name for p in (root/'apps/web').glob('*.mjs')}
            for filename, line, column in re.findall(r'/([A-Za-z0-9_-]+[.]mjs):(\d+):(\d+)', result.stdout):
                if filename in allowed:
                    print(f'::error::Browser callsite {filename}:{line}:{column}', flush=True)
        print(f'::error::Phase {phase} exited with code {result.returncode}', flush=True)
        raise RuntimeError('Phase failed: ' + phase)
def start(args, cwd, name):
    log = (local / (name + '.log')).open('w+')
    logs.append(log)
    processes.append(subprocess.Popen(args, cwd=cwd, stdout=log, stderr=subprocess.STDOUT))
try:
    run(['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], root/'apps/web')
    run(['npm', 'test'], root/'apps/web')
    run(['npm', 'run', 'build'], root/'apps/web')
    run(['sh', 'mvnw', '-B', '-ntp', 'verify'], root/'apps/api')
    start(['java', '-jar', 'target/api-0.0.1-SNAPSHOT.jar', '--spring.profiles.active=local', '--server.port=8080'], root/'apps/api', 'ci-api')
    start(['node', 'node_modules/vite/bin/vite.js', '--port', '5173'], root/'apps/web', 'ci-web')
    for _ in range(90):
        if any(p.poll() is not None for p in processes):
            print('::error::Phase application-start exited early', flush=True)
            raise RuntimeError('Application exited')
        try:
            with urllib.request.urlopen('http://127.0.0.1:5173/actuator/health/readiness', timeout=3) as response:
                if b'UP' in response.read():
                    break
        except OSError:
            pass
        time.sleep(1)
    else:
        print('::error::Phase readiness timed out', flush=True)
        raise RuntimeError('Readiness timed out')
    run(['npm', 'run', 'smoke'], root/'apps/web')
    run(['node', 'workflow.mjs'], root/'apps/web')
except BaseException:
    for log in logs:
        log.flush()
        print(Path(log.name).read_text()[-12000:])
    raise
finally:
    for p in processes:
        p.terminate()
    for p in processes:
        try:
            p.wait(timeout=15)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
    for log in logs:
        log.close()
    config.unlink(missing_ok=True)
    credentials.unlink(missing_ok=True)
    (local / 'accounts.properties').unlink(missing_ok=True)
