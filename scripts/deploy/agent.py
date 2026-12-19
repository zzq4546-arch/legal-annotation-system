#!/usr/bin/env python3
"""Root-owned pull deployment agent. No GitHub or ECS credentials in releases."""
import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shlex
import shutil
import subprocess
import tarfile
import tempfile
import time
import urllib.error
import urllib.request

REPO = 'zzq4546-arch/legal-annotation-system'
API = 'https://api.github.com/repos/' + REPO
BASE = 'https://8.159.130.179'
STATE = Path('/var/lib/las-deploy')
RELEASES = Path('/opt/las-releases')
CURRENT = Path('/opt/las-current')

def request(url, limit=2_000_000):
    accept = 'application/vnd.github+json' if url.startswith(API + '/') else 'application/json'
    req = urllib.request.Request(url, headers={'User-Agent': 'las-deployment/1', 'Accept': accept})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read(limit + 1)
    if len(data) > limit:
        raise ValueError('Response too large')
    return data

def api(path):
    return json.loads(request(API + path))

def run(args, **kw):
    return subprocess.run(args, check=True, timeout=kw.pop('timeout', 180), **kw)

def main_sha():
    text = subprocess.check_output(['git', 'ls-remote', 'https://github.com/' + REPO + '.git', 'refs/heads/main'], text=True, timeout=30)
    sha = text.split()[0]
    if not re.fullmatch('[0-9a-f]{40}', sha):
        raise ValueError('Invalid main')
    return sha

def status(state, target, current=None, error=None):
    value = dict(state=state, target=target, current=current, error=error,
                 updated_at=datetime.now(timezone.utc).isoformat())
    path = STATE / 'public/status.json'
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(value) + '\n')
    tmp.chmod(0o644)
    os.replace(tmp, path)

def current_sha():
    try:
        return json.loads((CURRENT / 'release.json').read_text())['commit']
    except (OSError, ValueError, KeyError):
        return None

def validate(meta, sha, workflow, ci, jobs):
    if (meta.get('format') != 1 or meta.get('repository') != REPO or meta.get('commit') != sha
        or meta.get('platform') != 'linux' or meta.get('arch') != 'x64'
        or meta.get('node_major') != 24 or meta.get('java_major') != 25
        or meta.get('run_id') != workflow['id'] or meta.get('run_attempt') != workflow['run_attempt']
        or meta.get('ci_run_id') != ci['id']):
        raise ValueError('Invalid provenance')
    for item, path, event in [(workflow, '.github/workflows/deploy.yml', 'workflow_run'), (ci, '.github/workflows/ci.yml', 'push')]:
        if (item.get('head_sha') != sha or item.get('head_branch') != 'main'
            or item.get('event') != event or item.get('path') != path
            or item.get('repository', {}).get('full_name') != REPO):
            raise ValueError('Invalid workflow identity')
    if ci.get('conclusion') != 'success':
        raise ValueError('CI did not pass')
    if not any(j.get('name') == 'Publish tested main' and j.get('conclusion') == 'success' for j in jobs):
        raise ValueError('Publication did not pass')

def extract(bundle, destination):
    with tarfile.open(bundle) as archive:
        members = archive.getmembers()
        if sum(m.size for m in members) > 1_500_000_000 or len(members) > 100000:
            raise ValueError('Archive limit exceeded')
        for member in members:
            if member.name.split('/')[0] not in {'apps', 'release.json'}:
                raise ValueError('Unexpected archive path')
        archive.extractall(destination, filter='data')

def env_file(path):
    result = {}
    for line in Path(path).read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        key, value = line.split('=', 1)
        words = shlex.split(value)
        result[key] = words[0] if words else ''
    return result

def schema():
    return subprocess.check_output(['runuser', '-u', 'postgres', '--', 'psql', '-X', '-At', '-d', 'annotation_prod', '-c', 'SELECT version FROM flyway_schema_history WHERE success ORDER BY installed_rank DESC LIMIT 1'], text=True, timeout=15).strip()

def switch(path):
    tmp = CURRENT.with_name('.las-current-next')
    tmp.unlink(missing_ok=True)
    tmp.symlink_to(path)
    os.replace(tmp, CURRENT)

def healthy(sha, timeout=90):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            health = json.loads(request(BASE + '/actuator/health/readiness'))
            marker = json.loads(request(BASE + '/assets/deployment.json'))
            if health.get('status') == 'UP' and marker.get('commit') == sha:
                return True
        except (OSError, ValueError):
            pass
        time.sleep(3)
    return False

def deploy(path, sha):
    previous = CURRENT.resolve()
    old_schema = schema()
    timer = subprocess.run(['systemctl', 'is-active', '--quiet', 'las-backup.timer']).returncode == 0
    try:
        if timer:
            run(['systemctl', 'stop', 'las-backup.timer'])
        end = time.monotonic() + 300
        while subprocess.run(['systemctl', 'is-active', '--quiet', 'las-backup.service']).returncode == 0:
            if time.monotonic() > end:
                raise RuntimeError('Backup busy')
            time.sleep(3)
        run(['/usr/local/sbin/las-backup'], timeout=300)
        if main_sha() != sha:
            status('superseded', sha, current_sha())
            return
        run(['systemctl', 'stop', 'las.service'])
        try:
            env = {'PATH': '/usr/bin:/bin', **env_file('/etc/las/migrate.env')}
            user = pwd.getpwnam('las')
            run(['/usr/bin/java', '-jar', 'target/api-0.0.1-SNAPSHOT.jar', 'migrate'],
                cwd=path/'apps/api', env=env, user=user.pw_uid, group=user.pw_gid, extra_groups=[])
            switch(path)
            run(['systemctl', 'start', 'las.service'])
            if not healthy(sha):
                raise RuntimeError('Public health/version failed')
        except BaseException:
            run(['systemctl', 'stop', 'las.service'])
            if schema() == old_schema:
                switch(previous)
                run(['systemctl', 'start', 'las.service'])
            raise
    finally:
        if timer:
            run(['systemctl', 'start', 'las-backup.timer'])
    status('ready', sha, sha)
    releases = sorted(RELEASES.glob('auto-*'), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in releases[5:]:
        if old.resolve() not in {CURRENT.resolve(), previous} and old.is_dir() and not old.is_symlink():
            shutil.rmtree(old)

def poll(retry=False):
    sha = main_sha()
    if current_sha() == sha:
        if healthy(sha, 5):
            status('ready', sha, sha)
        else:
            status('failed', sha, sha, 'health_failed')
        return
    blocked = STATE/'failed-commit'
    if blocked.exists() and blocked.read_text().strip() == sha and not retry:
        return
    try:
        workflows = api('/actions/workflows/deploy.yml/runs?branch=main&event=workflow_run&per_page=10')['workflow_runs']
    except urllib.error.HTTPError as error:
        if error.code != 404:
            raise
        status('waiting', sha, current_sha())
        return
    candidates = [r for r in workflows if r['head_sha'] == sha]
    if not candidates:
        status('waiting', sha, current_sha())
        return
    workflow = candidates[0]
    tag = f"ecs-{sha}-{workflow['id']}-{workflow['run_attempt']}"
    try:
        release = api('/releases/tags/' + tag)
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
        status('waiting', sha, current_sha())
        return
    if release.get('draft') or release.get('target_commitish') != sha or release.get('author', {}).get('login') != 'github-actions[bot]':
        raise ValueError('Invalid release')
    meta = json.loads(release['body'])
    ci = api('/actions/runs/' + str(int(meta['ci_run_id'])))
    jobs = api(f"/actions/runs/{workflow['id']}/attempts/{workflow['run_attempt']}/jobs")['jobs']
    validate(meta, sha, workflow, ci, jobs)
    status('downloading', sha, current_sha())
    with tempfile.TemporaryDirectory(prefix='.download-', dir=RELEASES) as tmp:
        tmp = Path(tmp)
        assets = {a['name']: a for a in release['assets']}
        for name, limit in [('las-release.sha256', 256), ('las-release.tar.gz', 512_000_000)]:
            url = assets[name]['browser_download_url']
            if url != f'https://github.com/{REPO}/releases/download/{tag}/{name}':
                raise ValueError('Invalid asset URL')
            if assets[name]['size'] > limit:
                raise ValueError('Asset too large')
            if name == 'las-release.tar.gz':
                run(['/usr/bin/aria2c', '--no-conf=true', '--check-certificate=true',
                     '--max-connection-per-server=16', '--split=16', '--min-split-size=1M',
                     '--connect-timeout=20', '--timeout=60', '--max-tries=5', '--retry-wait=5',
                     '--file-allocation=none', '--auto-file-renaming=false',
                     '--console-log-level=warn', '--summary-interval=0', '--download-result=hide',
                     '--enable-color=false', '--dir=' + str(tmp), '--out=' + name, url], timeout=900)
                if (tmp/name).stat().st_size != assets[name]['size']:
                    raise ValueError('Asset size mismatch')
                continue
            with urllib.request.urlopen(url, timeout=900) as source, (tmp/name).open('wb') as dest:
                count = 0
                while chunk := source.read(1024*1024):
                    count += len(chunk)
                    if count > limit:
                        raise ValueError('Asset too large')
                    dest.write(chunk)
        checksum = (tmp/'las-release.sha256').read_text().split()[0]
        with (tmp/'las-release.tar.gz').open('rb') as source:
            if hashlib.file_digest(source, 'sha256').hexdigest() != checksum:
                raise ValueError('Checksum mismatch')
        stage = tmp/'stage'
        stage.mkdir()
        extract(tmp/'las-release.tar.gz', stage)
        if json.loads((stage/'release.json').read_text()) != meta:
            raise ValueError('Metadata mismatch')
        path = RELEASES/('auto-' + sha)
        if path.exists():
            raise RuntimeError('Release already exists; inspect before retry')
        run(['chown', '-R', 'root:las', str(stage)])
        run(['chmod', '-R', 'u=rwX,g=rX,o=', str(stage)])
        stage.rename(path)
    status('deploying', sha, current_sha())
    try:
        deploy(path, sha)
    except BaseException:
        blocked.write_text(sha)
        status('failed', sha, current_sha(), 'deployment_failed_check_journal')
        raise

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--retry', action='store_true')
    args = parser.parse_args()
    with (STATE/'lock').open('w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit(0)
        poll(args.retry)
