"""Read-only, cached checks against this project's public stable releases."""

import platform
import sys
import threading
import time
from urllib.parse import quote

import requests

from version import VERSION, version_parts


RELEASES_URL = 'https://github.com/LiuKay/musicdl-soundtrack/releases'
API_URL = 'https://api.github.com/repos/LiuKay/musicdl-soundtrack/releases/latest'
_lock = threading.Lock()
_cached = None
_expires = 0


def _installer(assets, tag):
    """Only link uploaded desktop ZIPs from this repository's release path."""
    machine = platform.machine().lower()
    if sys.platform == 'darwin' and machine == 'arm64':
        target = 'macOS'
    elif sys.platform == 'win32' and machine in ('amd64', 'x86_64'):
        target = 'Windows'
    else:
        return {}
    filename = f'Soundtrack-{target}-{tag}.zip'
    if isinstance(assets, list) and any(
            isinstance(asset, dict) and asset.get('name') == filename and asset.get('state') == 'uploaded'
            and isinstance(asset.get('size'), int) and asset['size'] > 0 for asset in assets):
        return {'platform': target, 'download_url': f'{RELEASES_URL}/download/{tag}/{filename}'}
    return {}


def check_update(refresh=False):
    global _cached, _expires
    with _lock:
        if not refresh and _cached is not None and time.monotonic() < _expires:
            return dict(_cached)
        result = {'current': VERSION, 'releases_url': RELEASES_URL, 'status': 'unavailable'}
        try:
            response = requests.get(API_URL, timeout=(3.05, 8), allow_redirects=False,
                                    headers={'Accept': 'application/vnd.github+json',
                                             'User-Agent': 'Soundtrack/' + VERSION})
            if response.status_code in (403, 429):
                # GitHub's public latest-release redirect is independent of the
                # anonymous API quota. Read only the tag, never follow Location.
                redirect = requests.get(RELEASES_URL + '/latest', timeout=(2, 3), allow_redirects=False)
                prefix = RELEASES_URL + '/tag/'
                location = redirect.headers.get('Location', '')
                if redirect.status_code != 302 or not location.startswith(prefix):
                    raise ValueError('invalid release redirect')
                data = {'tag_name': location[len(prefix):]}
            elif response.status_code == 200:
                data = response.json()
            else:
                raise ValueError('release unavailable')
            tag = data.get('tag_name', '')
            latest = version_parts(tag)
            if not isinstance(tag, str) or latest is None or data.get('draft') or data.get('prerelease'):
                raise ValueError('not a stable version')
            result.update(status='available' if latest > version_parts(VERSION) else 'current',
                          latest=tag.lstrip('v'), url=RELEASES_URL + '/tag/' + quote(tag, safe=''))
            if result['status'] == 'available':
                result.update(_installer(data.get('assets'), tag))
        except (requests.RequestException, ValueError, TypeError, AttributeError):
            result['message'] = '暂时无法检查更新，请稍后重试或前往发布页。'
        _cached = result
        _expires = time.monotonic() + (60 if result['status'] == 'unavailable' else 3600)
        return dict(result)
