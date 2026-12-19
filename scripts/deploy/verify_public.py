"""Verify the deployed SHA and readiness from outside ECS with normal TLS checks."""
import argparse
import json
import os
import time
import urllib.request

BASE = 'https://8.159.130.179'
def get(url, github=False):
    headers = {'User-Agent': 'las-public-verification'}
    if github and os.environ.get('GH_TOKEN'):
        headers['Authorization'] = 'Bearer ' + os.environ['GH_TOKEN']
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=15) as response:
        return json.load(response)

def verify(commit, timeout):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            state = get(BASE + '/__deploy/status')
            if state.get('target') == commit and state.get('state') == 'failed':
                raise RuntimeError('ECS reported deployment failure: ' + str(state.get('error')))
            if state.get('state') == 'ready' and state.get('current') == commit:
                assert get(BASE + '/assets/deployment.json')['commit'] == commit
                assert get(BASE + '/actuator/health/readiness')['status'] == 'UP'
                assert isinstance(get(BASE + '/api/v1/public/config'), dict)
                with urllib.request.urlopen(BASE + '/', timeout=15) as response:
                    assert response.status == 200 and b'<html' in response.read(100000).lower()
                print('Public HTTPS, page, configuration, readiness and exact commit verified:', commit)
                return
            main = get('https://api.github.com/repos/zzq4546-arch/legal-annotation-system/git/ref/heads/main', True)['object']['sha']
            if main != commit:
                print('Superseded by a newer main commit:', main)
                return
        except (OSError, ValueError, AssertionError) as error:
            print(type(error).__name__, 'waiting for deployment', flush=True)
        time.sleep(15)
    raise RuntimeError('Public deployment verification timed out')

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--commit', required=True)
    parser.add_argument('--timeout', type=int, default=1500)
    args = parser.parse_args()
    verify(args.commit, args.timeout)
