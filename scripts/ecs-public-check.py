#!/usr/bin/env python3
"""从 Mac 或其他外部电脑验证公网 HTTPS；使用系统 CA，不跳过证书校验。"""
from datetime import datetime, timezone
import hashlib
import http.cookiejar
import json
from pathlib import Path
import re
import urllib.error
import urllib.request

BASE = 'https://8.159.130.179'


def main():
    cookies = http.cookiejar.CookieJar()
    client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookies))

    def request(path, expected=200, data=None):
        req = urllib.request.Request(BASE + path, data=data,
                                     headers={'Content-Type': 'application/json'} if data is not None else {})
        try:
            response = client.open(req, timeout=20)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            assert response.status == expected, (path, response.status)
            return response.read(), response.headers

    html, _ = request('/')
    title = re.search(r'<title>(.*?)</title>', html.decode()).group(1)
    assert '法律' in title
    assets = re.findall(r'(?:src|href)="(/assets/[^\"]+)"', html.decode())
    assert assets
    for path in assets:
        data, _ = request(path)
        assert data
    health, _ = request('/health/ready')
    assert json.loads(health)['status'] == 'UP'
    request('/api/v1/me', 401)
    body, headers = request('/api/v1/auth/csrf')
    assert json.loads(body)['token']
    cookie = headers.get('Set-Cookie', '')
    assert '__Host-LAS=' in cookie and 'Secure' in cookie and 'HttpOnly' in cookie
    request('/api/v1/auth/login', 403, b'{}')  # 无 CSRF 的写请求被拒。
    with urllib.request.urlopen('http://8.159.130.179/', timeout=20) as response:
        assert response.url == BASE + '/'
    report = {'checked_at': datetime.now(timezone.utc).isoformat(), 'url': BASE + '/',
              'title': title, 'static_assets': len(assets),
              'index_sha256': hashlib.sha256(html).hexdigest(), 'checks': [
                  'System CA validates public IP HTTPS', 'HTML and static assets',
                  'Readiness UP', 'Anonymous access isolation', 'CSRF and secure cookie',
                  'Write without CSRF rejected', 'HTTP redirects to HTTPS']}
    folder = Path(__file__).resolve().parents[1] / '.local/ecs'
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / 'public-https-check.json'
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print('Saved:', path)


if __name__ == '__main__':
    main()
