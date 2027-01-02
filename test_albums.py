import json
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import mock

import requests

import album_files
import albums
import app


class AlbumFilesTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        for key, value in [('DOWNLOAD_DIR', str(self.root)), ('DOWNLOADS', {}), ('DOWNLOAD_HISTORY', None)]:
            patcher = mock.patch.object(app, key, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.client = app.app.test_client()
        self.file = self.root / 'one.wav'
        self.file.write_bytes(b'silence')
        self.dest = self.root / 'Albums' / 'Artist' / 'Release' / self.file.name
        self.body = {'album': 'Release', 'artist': 'Artist', 'items': [self.item(self.file)]}

    def item(self, path):
        relative = path.relative_to(self.root).as_posix()
        return {'relative': relative, 'restore_key': app._restore_key(str(self.root), relative, path.stat())}

    def post(self, **extra):
        return self.client.post('/api/library/organize', json={**self.body, **extra})

    def test_preview_then_move_preserves_metadata_lyrics_cover_and_updates_history(self):
        companions = [self.file.with_suffix('.lrc'), Path(str(self.file) + '.soundtrack.json'),
                      Path(str(self.file) + '.soundtrack.cover.png')]
        for path in companions:
            path.write_bytes(b'companion')
        app.DOWNLOADS['test'] = {'status': 'done', 'path': str(self.file)}
        plan = self.post().json
        self.assertFalse(self.dest.parent.exists())
        self.assertEqual(plan['rows'][0]['companions'], 3)
        result = self.post(revision=plan['revision'])
        self.assertEqual(result.status_code, 200)
        self.assertFalse(self.file.exists())
        self.assertEqual(self.dest.read_bytes(), b'silence')
        self.assertEqual(app.DOWNLOADS['test']['path'], str(self.dest))
        self.assertEqual(result.json['rows'][0]['new_key'], self.item(self.dest)['restore_key'])
        for path in companions:
            self.assertFalse(path.exists())
            self.assertEqual((self.dest.parent / path.name).read_bytes(), b'companion')
        self.assertEqual(self.post(revision=plan['revision']).status_code, 409)
        self.assertTrue(self.post(items=[self.item(self.dest)]).json['rows'][0]['unchanged'])

    def test_companion_changes_target_collisions_and_active_jobs_block_entire_album(self):
        other = self.root / 'two.wav'
        other.write_bytes(b'other')
        self.body['items'].append(self.item(other))
        plan = self.post().json
        other.with_suffix('.lrc').write_bytes(b'new')
        self.assertEqual(self.post(revision=plan['revision']).status_code, 409)
        current = self.post().json
        self.dest.parent.mkdir(parents=True)
        target = self.dest.parent / other.name
        target.write_bytes(b'existing')
        self.assertTrue(self.post().json['rows'][1]['error'])
        self.assertEqual(self.post(revision=current['revision']).status_code, 409)
        self.assertEqual(target.read_bytes(), b'existing')
        self.assertFalse(self.dest.exists())
        self.assertTrue(self.file.exists())
        app.DOWNLOADS['busy'] = {'status': 'converting'}
        self.assertEqual(self.post().status_code, 409)

    def test_shared_lyrics_and_replaced_files_require_new_selection(self):
        self.file.with_suffix('.lrc').write_bytes(b'lyrics')
        self.file.with_suffix('.mp3').write_bytes(b'other')
        self.assertIn('共用', self.post().json['rows'][0]['error'])
        self.file.write_bytes(b'replacement')
        self.assertIn('更改', self.post().json['rows'][0]['error'])

    def test_sidecars_cannot_be_shared_with_an_existing_format_at_destination(self):
        self.file.with_suffix('.lrc').write_bytes(b'lyrics')
        self.dest.parent.mkdir(parents=True)
        self.dest.with_suffix('.mp3').write_bytes(b'other')
        plan = self.post().json
        self.assertIn('共用歌词', plan['rows'][0]['error'])
        self.assertEqual(self.post(revision=plan['revision']).status_code, 409)
        self.assertTrue(self.file.exists())

    def test_paths_are_derived_and_reject_escape_duplicates_and_symlinks(self):
        for path in ['../one.wav', '/one.wav', '.hidden/one.wav', 'one.exe', 'bad\x00.wav']:
            self.assertEqual(self.post(items=[{'relative': path}]).status_code, 400)
        self.assertEqual(self.post(items=self.body['items'] * 2).status_code, 400)
        self.assertTrue(self.post(artist='../', album='..').json['rows'][0]['destination'].startswith('Albums/'))
        with TemporaryDirectory() as outside:
            try:
                (self.root / 'Albums').symlink_to(outside, target_is_directory=True)
            except OSError:
                self.skipTest('Cannot create directory symlinks')
            plan = self.post().json
            self.assertTrue(plan['rows'][0]['error'])
            self.assertEqual(self.post(revision=plan['revision']).status_code, 409)
            self.assertEqual(list(Path(outside).iterdir()), [])

    def test_exclusive_link_failure_and_partial_unlink_restore_originals(self):
        lyric = self.file.with_suffix('.lrc')
        lyric.write_bytes(b'lyrics')
        revision = self.post().json['revision']
        real_link = os.link
        def fail_second(src, dest):
            if src == lyric:
                raise OSError('occupied')
            real_link(src, dest)
        with mock.patch.object(album_files.os, 'link', side_effect=fail_second):
            self.assertEqual(self.post(revision=revision).status_code, 409)
        self.assertFalse(self.dest.exists())
        original = Path.unlink
        def fail_lyric(path):
            if path == lyric:
                raise PermissionError('busy')
            original(path)
        with mock.patch.object(Path, 'unlink', fail_lyric):
            self.assertEqual(self.post(revision=revision).status_code, 409)
        self.assertEqual(self.file.read_bytes(), b'silence')
        self.assertTrue(lyric.exists())
        self.assertFalse(self.dest.exists())

    def test_tag_numbers_use_the_position_and_ignore_unusable_values(self):
        self.assertEqual(app._tag_number('02/10'), 2)
        for value in ['0', '-1', '9a', '100000', None]:
            self.assertIsNone(app._tag_number(value))


class AlbumCatalogTest(unittest.TestCase):
    def setUp(self):
        self.client = app.app.test_client()
        patcher = mock.patch.object(albums.requests, 'get')
        self.get = patcher.start()
        self.addCleanup(patcher.stop)
        self.upstream = self.get.return_value.__enter__.return_value
        self.upstream.status_code = 200

    def respond(self, **payload):
        self.upstream.iter_content.return_value = [json.dumps({'code': '000000', **payload}).encode()]

    def test_album_pages_are_metadata_only_and_keep_distinct_releases(self):
        row = {'id': '7948', 'name': '同名', 'singer': '甲|乙', 'resourceType': '2003',
               'imgItems': [{'img': 'https://untrusted.invalid/data/oss/resource/x.png'}], 'extra': 'secret'}
        digital = {**row, 'id': 600927015009000944, 'resourceType': 5,
                   'imgItems': [{'img': '/data/oss/resource/ab/cd.webp'}]}
        self.respond(albumResultData={'totalCount': '44', 'result': [row, row, digital, None, {'id': 'bad'}]})
        data = self.client.get('/api/albums/search?q=歌手&page=2').json
        self.assertEqual(data['total'], 44)
        self.assertTrue(data['more'])
        self.assertNotIn('secret', str(data))
        first, second = data['albums']
        self.assertEqual((first['artist'], first['cover']), ('甲 / 乙', ''))
        self.assertEqual(second['id'], '600927015009000944')
        self.assertEqual(second['cover'], '/api/albums/migu/cover/data/oss/resource/ab/cd.webp')
        self.get.assert_called_once()
        opts = self.get.call_args.kwargs
        self.assertEqual(opts['params']['pageNo'], 2)
        self.assertEqual(json.loads(opts['params']['searchSwitch'])['song'], 0)
        self.assertFalse(opts['allow_redirects'])
        self.assertTrue(opts['timeout'])

    def test_empty_search_differs_from_broken_response(self):
        self.respond(albumResultData={'totalCount': '0'})
        self.assertEqual(self.client.get('/api/albums/search?q=test').json, {'total': 0, 'albums': [], 'more': False})
        for payload in [None, {}, {'totalCount': '2'}, {'totalCount': '2', 'result': [{}]}]:
            self.respond(albumResultData=payload)
            self.assertEqual(self.client.get('/api/albums/search?q=test').status_code, 502)
        self.upstream.iter_content.return_value = [b'invalid']
        self.assertEqual(self.client.get('/api/albums/search?q=test').status_code, 502)
        self.get.side_effect = requests.Timeout('secret')
        response = self.client.get('/api/albums/search?q=test')
        self.assertEqual(response.status_code, 504)
        self.assertNotIn('secret', response.text)

    def test_only_unambiguous_song_metadata_provides_a_regular_album_link(self):
        ref = {'id': '7948', 'name': '示例', 'type': '1'}
        song = mock.Mock(album='示例', raw_data={'search': {'albums': [ref]}})
        self.assertEqual(albums.song_album(song), {'id': '7948', 'kind': '2003'})
        for refs in [[ref, ref], [{**ref, 'id': '../'}], [{**ref, 'type': '2'}],
                     [{**ref, 'name': '另一张'}], [None], 'bad', None]:
            song.raw_data['search']['albums'] = refs
            self.assertIsNone(albums.song_album(song))

    def test_digital_song_links_use_parent_dalbum_id_and_verified_recording(self):
        hit = {'albums': [{'id': '1139605801', 'name': '示例', 'type': '2'}],
               'contentId': '600919000007816057', 'dalbumId': '600927015009000944'}
        song = SimpleNamespace(album='示例', raw_data={'search': hit}, identifier=hit['contentId'])
        self.assertEqual(albums.song_album(song), {'kind': '5', 'id': hit['dalbumId'], 'recording': song.identifier})
        hit['contentId'] = '999'
        self.assertIsNone(albums.song_album(song))
        hit['contentId'] = song.identifier
        hit['dalbumId'] = ''
        self.assertIsNone(albums.song_album(song))

    def test_migu_recording_id_survives_only_verified_non_preview_files(self):
        song = SimpleNamespace(identifier=600902000006889458, song_name='曲目', singers='艺人', ext='mp3',
                               album='示例', source='MiguMusicClient', file_size='3 MB', duration='03:10', cover_url='')
        entry = {'source': song.source, 'song_info': song}
        payload = app._track_payload(song, 'unknown')
        self.assertEqual(payload['content_id'], str(song.identifier))
        self.assertNotEqual(payload['identity'], payload['content_id'])
        self.assertFalse(app._content_id({**entry, 'source': 'Other'}))
        with TemporaryDirectory() as root, mock.patch.object(app, 'DOWNLOAD_DIR', root), \
                mock.patch.object(app, 'SongInfoUtils'):
            path = Path(root) / 'track.mp3'
            path.write_bytes(b'test recording')
            app._save_download_metadata(str(path), entry)
            item = app._library_tracks()[0]
            self.assertEqual(item['content_id'], str(song.identifier))
            self.assertEqual(item['identity'], payload['identity'])
            self.assertEqual(app._content_id(app._local_entry('track.mp3')), str(song.identifier))
            path.write_bytes(b'changed')
            self.assertFalse(app._library_tracks()[0]['content_id'])
            song.is_preview = True
            app._save_download_metadata(str(path), entry)
            self.assertFalse(app._library_tracks()[0]['content_id'])

    def test_disc_order_is_per_album_even_when_a_recording_repeats(self):
        song = {'songName': '示例', 'disc': 'Disc 1', 'trackNumber': '10', 'contentId': '123', 'length': '00:03:20'}
        row = {'title': '双碟', 'albumId': '42', 'resourceType': '2003', 'totalCount': '4',
               'songItems': [{'disc': 2, 'trackNumber': '1', 'songName': '另一首'}, song,
                             {**song, 'trackNumber': '2'}, None]}
        self.respond(resource=[row])
        data = self.client.get('/api/albums/migu/2003/42').json
        self.assertEqual(data['total'], 4)
        self.assertEqual([(t['disc'], t['number'], t['id']) for t in data['tracks']],
                         [(1, 2, '123'), (1, 10, '123'), (2, 1, '')])
        self.assertEqual(data['tracks'][0]['duration'], '03:20')

    def test_digital_detail_validates_parent_id_and_preserves_unknown_order(self):
        row = {'resourceType': '5', 'title': '数字专辑', 'contentId': '600927015009000944',
               'songItems': [{'songName': '先', 'trackNumber': '3'}, {'songName': '后', 'length': '00:45'}]}
        self.respond(resource=[row])
        data = self.client.get('/api/albums/migu/5/600927015009000944').json
        self.assertEqual([x['title'] for x in data['tracks']], ['先', '后'])
        self.assertEqual(data['tracks'][1]['duration'], '00:45')
        self.assertEqual(self.client.get('/api/albums/migu/5/123').status_code, 502)
        self.respond(resource=[])
        self.assertEqual(self.client.get('/api/albums/migu/2003/123').status_code, 404)

    def test_invalid_inputs_never_trigger_upstream_traffic(self):
        for path in ['search', 'search?q=' + 'x' * 121, 'search?q=x&page=-1', 'search?q=x&page=0',
                     'migu/2/1', 'migu/5/x', 'migu/5/000', 'migu/cover/https://example.invalid/a.png',
                     'migu/cover/data/oss/resource/../bad.png', 'migu/cover/data/oss/resource/a.svg']:
            with self.subTest(path=path):
                self.assertIn(self.client.get('/api/albums/' + path).status_code, (400, 404))
        self.get.assert_not_called()

    def test_cover_paths_stay_on_the_image_cdn(self):
        path = 'data/oss/service98/00/1w/hq/image.png'
        self.assertEqual(albums._cover([{'img': albums.IMAGE_ORIGIN + '/' + path}]),
                         '/api/albums/migu/cover/' + path)
        for url in ['//example.invalid/' + path, albums.IMAGE_ORIGIN + '.invalid/' + path,
                    'https://example.invalid/' + path, '/data/oss/resource/../file.jpg']:
            self.assertEqual(albums._cover([{'img': url}]), '')

    def test_album_cover_allows_only_bounded_images_without_redirects(self):
        path = '/api/albums/migu/cover/data/oss/resource/image.webp'
        self.upstream.headers = {'Content-Type': 'image/webp'}
        self.upstream.iter_content.return_value = [b'cover']
        self.assertEqual(self.client.get(path).data, b'cover')
        self.assertEqual(self.get.call_args.args[0], albums.IMAGE_ORIGIN + '/data/oss/resource/image.webp')
        self.assertFalse(self.get.call_args.kwargs['allow_redirects'])
        with mock.patch.object(app, 'MAX_COVER_BYTES', 4):
            self.assertEqual(self.client.get(path).status_code, 502)
        self.upstream.headers = {'Content-Type': 'text/html'}
        self.assertEqual(self.client.get(path).status_code, 404)
        self.upstream.status_code = 302
        self.assertEqual(self.client.get(path).status_code, 502)
