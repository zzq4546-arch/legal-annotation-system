#!/usr/bin/env python3
"""在 Ubuntu 24 x64 / Node 24 runner 上封装已构建的同一提交。"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tarfile
import tempfile


def provenance(commit, repository, ci_run, run, attempt):
    if not re.fullmatch(r'[0-9a-f]{40}', commit):
        raise ValueError('Invalid commit')
    if repository != 'zzq4546-arch/legal-annotation-system':
        raise ValueError('Unexpected repository')
    if any(not str(value).isdigit() or int(value) < 1 for value in [ci_run, run, attempt]):
        raise ValueError('Invalid workflow identity')
    return {'format': 1, 'commit': commit, 'repository': repository,
            'ci_run_id': int(ci_run), 'run_id': int(run), 'run_attempt': int(attempt),
            'platform': 'linux', 'arch': 'x64', 'node_major': 24, 'java_major': 25,
            'built_at': datetime.now(timezone.utc).isoformat()}


def package(root, output, meta):
    root, output = root.resolve(), output.resolve()
    if platform.system() != 'Linux' or platform.machine() not in {'x86_64', 'amd64'}:
        raise ValueError('Build on Linux x64')
    head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root, text=True).strip()
    if head != meta['commit']:
        raise ValueError('Checkout does not match tested commit')
    for path in ['apps/web/dist/index.html', 'apps/api/target/api-0.0.1-SNAPSHOT.jar',
                 'apps/web/node_modules/vite/package.json', 'apps/web/node_modules/playwright-core/package.json']:
        if not (root / path).is_file():
            raise ValueError('Missing build input: ' + path)
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='las-package-') as tmp:
        stage = Path(tmp) / 'stage'
        stage.mkdir()
        source = Path(tmp) / 'source.tar'
        subprocess.run(['git', 'archive', '--format=tar', '-o', str(source), head, 'apps'], cwd=root, check=True)
        with tarfile.open(source) as archive:
            for member in archive.getmembers():
                name = Path(member.name).name
                if (name.startswith('.env') and name != '.env.example') or name in {'credentials.json', 'accounts.properties', 'db.properties'} or name.endswith(('.key', '.p12', '.pem', '.pfx')):
                    raise ValueError('Credential-like tracked file: ' + member.name)
            archive.extractall(stage, filter='data')
        shutil.copytree(root / 'apps/web/dist', stage / 'apps/web/dist')
        modules = root / 'apps/web/node_modules'
        def ignore(path, names):
            return {'@embedded-postgres', 'embedded-postgres', '.cache'} & set(names) if Path(path) == modules else set()
        shutil.copytree(modules, stage / 'apps/web/node_modules', symlinks=True, ignore=ignore)
        jar = stage / 'apps/api/target/api-0.0.1-SNAPSHOT.jar'
        jar.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / 'apps/api/target/api-0.0.1-SNAPSHOT.jar', jar)
        (stage / 'release.json').write_text(json.dumps(meta, indent=2) + '\n')
        marker = stage / 'apps/web/dist/assets/deployment.json'
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(json.dumps({k: meta[k] for k in ['commit', 'repository', 'built_at', 'ci_run_id']}) + '\n')
        bundle = output / 'las-release.tar.gz'
        with tarfile.open(bundle, 'w:gz') as archive:
            for child in sorted(stage.iterdir()):
                archive.add(child, arcname=child.name)
        checksum = hashlib.file_digest(bundle.open('rb'), 'sha256').hexdigest()
        (output / 'las-release.sha256').write_text(checksum + '  las-release.tar.gz\n')
        (output / 'provenance.json').write_text(json.dumps(meta, indent=2) + '\n')
        print('Packaged tested commit', head, 'bytes', bundle.stat().st_size)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    package(Path(__file__).resolve().parents[2], args.output,
            provenance(os.environ['DEPLOY_SHA'], os.environ['GITHUB_REPOSITORY'],
                       os.environ['CI_RUN_ID'], os.environ['GITHUB_RUN_ID'], os.environ['GITHUB_RUN_ATTEMPT']))
