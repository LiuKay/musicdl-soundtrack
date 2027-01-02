"""Read-only album catalogue. No media resolution or musicdl client state."""
import json
import re

import requests


PAGE_SIZE = 20
KINDS = {'2003': 'albumId', '5': 'contentId'}
SEARCH_URL = 'https://c.musicapp.migu.cn/v1.0/content/search_all.do'
DETAIL_URL = 'https://app.c.nf.migu.cn/v1.0/content/resourceinfo.do'
IMAGE_ORIGIN = 'https://d.musicapp.migu.cn'
IMAGE_PATH = re.compile(
    r'(?:data/oss/(?:resource|service[0-9]{1,3})|prod/file-service)/[a-zA-Z0-9_/-]+(?:\.(?:webp|jpg|jpeg|png))?'
)


def _get(url, params):
    with requests.get(url, params=params, stream=True, timeout=(4, 9), allow_redirects=False) as response:
        if response.status_code != 200:
            raise ValueError('Catalogue unavailable')
        data = bytearray()
        for chunk in response.iter_content(65536):
            data.extend(chunk)
            if len(data) > 4 * 1024 * 1024:
                raise ValueError('Catalogue too large')
    result = json.loads(data)
    if not isinstance(result, dict) or result.get('code') != '000000':
        raise ValueError('Invalid catalogue response')
    return result


def _text(value, limit=256):
    return value.strip()[:limit] if isinstance(value, str) else ''


def valid_id(value):
    return bool(re.fullmatch(r'[1-9][0-9]{0,21}', str(value)))


def _number(value):
    return int(value) if re.fullmatch(r'[0-9]{1,8}', str(value)) else None


def _cover(images):
    if isinstance(images, list):
        for image in reversed(images):
            if not isinstance(image, dict):
                continue
            path = _text(image.get('img'), 512)
            if path.startswith(IMAGE_ORIGIN + '/'):
                path = path[len(IMAGE_ORIGIN) + 1:]
            else:
                path = path.removeprefix('/')
            if IMAGE_PATH.fullmatch(path):
                return '/api/albums/migu/cover/' + path
    return ''


def _summary(row, kind, album_id):
    return {
        'source': 'migu', 'id': album_id, 'kind': kind,
        'title': _text(row.get('title') or row.get('name')),
        'artist': _text(row.get('singer')).replace('|', ' / '),
        'date': _text(row.get('publishDate'), 10),
        'cover': _cover(row.get('imgItems') or row.get('imgItem')),
    }


def search(query, page):
    data = _get(SEARCH_URL, {
        'text': query, 'pageNo': page, 'pageSize': PAGE_SIZE, 'isCopyright': 1, 'sort': 1,
        'searchSwitch': json.dumps({'song': 0, 'album': 1, 'singer': 0, 'tagSong': 0,
                                    'mvSong': 0, 'bestShow': 0}),
    }).get('albumResultData')
    if not isinstance(data, dict):
        raise ValueError('Missing album results')
    total = _number(data.get('totalCount'))
    rows = data.get('result', [])
    if total is None or not isinstance(rows, list) or (not rows and total > (page - 1) * PAGE_SIZE):
        raise ValueError('Invalid album page')
    items = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        kind, album_id = str(row.get('resourceType')), str(row.get('id'))
        if kind in KINDS and valid_id(album_id) and _text(row.get('name')):
            items[kind, album_id] = _summary(row, kind, album_id)
    if rows and not items:
        raise ValueError('No usable albums')
    return {'albums': list(items.values()), 'total': total, 'more': page * PAGE_SIZE < total}


def song_album(song):
    """Only link an unambiguous, named album in the provider's song metadata."""
    raw = getattr(song, 'raw_data', None)
    hit = raw.get('search') if isinstance(raw, dict) else None
    refs = hit.get('albums') if isinstance(hit, dict) else None
    if not isinstance(refs, list) or len(refs) != 1 or not isinstance(refs[0], dict):
        return None
    ref = refs[0]
    name = _text(ref.get('name'))
    if not name or name != _text(getattr(song, 'album', None)) or not valid_id(ref.get('id')):
        return None
    if str(ref.get('type')) == '1':
        return {'kind': '2003', 'id': str(ref['id'])}
    # On digital releases albums[].id belongs to the song's nested album.
    if (str(ref.get('type')) == '2' and valid_id(hit.get('dalbumId'))
            and valid_id(hit.get('contentId')) and str(hit['contentId']) == str(getattr(song, 'identifier', ''))):
        return {'kind': '5', 'id': str(hit['dalbumId']), 'recording': str(hit['contentId'])}
    return None


def _track(row):
    disc = re.fullmatch(r'(?:Disc\s*)?([0-9]{1,4})', str(row.get('disc', '')), re.I)
    content_id = str(row.get('contentId'))
    return {
        'id': content_id if valid_id(content_id) else '',
        'disc': int(disc[1]) if disc else None, 'number': _number(row.get('trackNumber')),
        'title': _text(row.get('songName')), 'artist': _text(row.get('singer')).replace('|', ' / '),
        'duration': re.sub(r'^00:(?=\d\d:\d\d$)', '', _text(row.get('length'), 16)),
    }


def detail(kind, album_id):
    rows = _get(DETAIL_URL, {'needSimple': '01', 'resourceType': kind, 'resourceId': album_id}).get('resource')
    if not isinstance(rows, list):
        raise ValueError('Missing album')
    if not rows:
        return None
    # A digital release uses contentId, not the albumId on its individual songs.
    row = next((item for item in rows if isinstance(item, dict)
                and str(item.get(KINDS[kind])) == album_id and str(item.get('resourceType')) == kind), None)
    if not row or not _text(row.get('title')) or not isinstance(row.get('songItems'), list):
        raise ValueError('Invalid album')
    tracks = [_track(item) for item in row['songItems'] if isinstance(item, dict) and _text(item.get('songName'))]
    if all(t['disc'] and t['number'] for t in tracks):
        tracks.sort(key=lambda t: (t['disc'], t['number']))
    return {
        **_summary(row, kind, album_id), 'summary': _text(row.get('summary'), 6000),
        'label': _text(row.get('publishCompany') or row.get('publishCorp')),
        'language': _text(row.get('language')), 'total': _number(row.get('totalCount')),
        'tracks': tracks,
    }
