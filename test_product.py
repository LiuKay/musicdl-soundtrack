import os
import subprocess
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import requests

import app
import releases
import version


class ProductMetadataTest(unittest.TestCase):
    def test_provider_display_uses_registered_source_instead_of_internal_song_label(self):
        song = SimpleNamespace(source='MIGUMUMUSIC', identifier='one', song_name='Song',
                               singers='Artist', album='', ext='mp3', file_size='', duration='03:00', cover_url='')
        with mock.patch.object(app.REGISTRY, 'get', return_value={'source': 'MiguMusicClient', 'song_info': song}):
            payload = app._track_payload(song, 'token')
        self.assertEqual(payload['source_label'], '咪咕音乐')
        self.assertEqual(payload['source'], 'Migu')

    def test_short_audio_is_only_suspected_and_explicit_trial_is_confirmed(self):
        short = app._quality_payload(SimpleNamespace(duration_s=30, bitrate=320000))
        self.assertFalse(short['preview'])
        self.assertTrue(short['preview_suspected'])
        self.assertEqual(short['bitrate_kbps'], 320)
        trial = app._quality_payload(SimpleNamespace(duration='03:20', raw_data={
            'download': {'data': [{'freeTrialInfo': {'start': 10, 'end': 40}, 'br': 128000}]}}))
        self.assertTrue(trial['preview'])
        self.assertFalse(trial['preview_suspected'])
        self.assertEqual(trial['bitrate_kbps'], 128)

    def test_missing_or_malformed_metadata_never_invents_quality_or_preview(self):
        for values in [{}, {'bitrate': 'NULL', 'duration_s': None},
                       {'bitrate': float('nan'), 'duration_s': 'NULL', 'raw_data': None},
                       {'raw_data': {'download': {'data': {'freeTrialInfo': {'end': 'bad'}}}}}]:
            metadata = app._quality_payload(SimpleNamespace(**values))
            self.assertIsNone(metadata['bitrate_kbps'])
            self.assertFalse(metadata['preview'])
            self.assertFalse(metadata['preview_suspected'])
        self.assertFalse(app._quality_payload(SimpleNamespace(duration='03:20'))['preview_suspected'])


class CalendarVersionTest(unittest.TestCase):
    def test_next_version_counts_releases_and_resets_each_day(self):
        with mock.patch.object(version, 'VERSION', '26.12.30.9'):
            self.assertEqual(version.next_version(date(2026, 12, 30)), '26.12.30.10')
            self.assertEqual(version.next_version(date(2026, 12, 31)), '26.12.31.1')
            self.assertEqual(version.next_version(date(2027, 1, 1)), '27.01.01.1')
            with self.assertRaises(ValueError):
                version.next_version(date(2026, 12, 29))

    def test_release_tag_must_match_the_app_version(self):
        command = [sys.executable, version.__file__, '--check-tag']
        match = subprocess.run(command + ['v' + version.VERSION], capture_output=True, text=True, check=True)
        self.assertEqual(match.stdout.strip(), version.VERSION)
        mismatch = subprocess.run(command + ['v0.11.0'], capture_output=True, text=True)
        self.assertNotEqual(mismatch.returncode, 0)
        self.assertIn('Expected v' + version.VERSION, mismatch.stderr)

    def test_calendar_versions_require_real_dates_and_positive_daily_numbers(self):
        self.assertEqual(version.version_parts('v28.02.29.1'), (2028, 2, 29, 1))
        self.assertEqual(version.version_parts('26.12.31.2'), (2026, 12, 31, 2))
        for tag in ('v26.00.01.1', '26.13.01.1', '26.02.29.1', '26.04.31.1', '26.01.01.0',
                    '26.01.01.01', '26.1.1.1', 'v26.12.31.1-beta', '26.12.31', 'v26.12.31.1\n'):
            with self.subTest(tag=tag):
                self.assertIsNone(version.version_parts(tag))


class ReleaseCheckTest(unittest.TestCase):
    def setUp(self):
        self.cache = mock.patch.multiple(releases, _cached=None, _expires=0, VERSION='0.8.0')
        self.cache.start()
        self.addCleanup(self.cache.stop)

    def response(self, tag, **extra):
        return SimpleNamespace(status_code=200, json=lambda: {'tag_name': tag, **extra})

    def test_versions_compare_numerically_and_cache_without_following_redirects(self):
        with mock.patch.object(releases.requests, 'get', return_value=self.response('v0.10.0')) as get:
            result = releases.check_update()
            self.assertEqual(result['status'], 'available')
            self.assertEqual(result['url'], releases.RELEASES_URL + '/tag/v0.10.0')
            self.assertEqual(releases.check_update(), result)
            get.assert_called_once()
            self.assertFalse(get.call_args.kwargs['allow_redirects'])
            self.assertEqual(get.call_args.args, (releases.API_URL,))

    def test_calendar_update_checks_cover_legacy_daily_and_year_boundaries(self):
        for current, tag, status in [
                ('0.11.0', 'v26.12.31.1', 'available'), ('26.12.31.1', 'v0.11.0', 'current'),
                ('26.12.30.9', 'v26.12.30.10', 'available'), ('26.12.30.10', 'v26.12.31.1', 'available'),
                ('26.12.31.2', 'v26.12.31.1', 'current'), ('26.12.31.2', 'v27.01.01.1', 'available'),
                ('27.01.01.1', 'v27.01.01.1', 'current'), ('26.12.31.1', 'v26.13.01.1', 'unavailable')]:
            with self.subTest(current=current, tag=tag), \
                    mock.patch.multiple(releases, _cached=None, _expires=0, VERSION=current), \
                    mock.patch.object(releases.requests, 'get', return_value=self.response(tag)):
                self.assertEqual(releases.check_update()['status'], status)

    def test_unavailable_is_not_reported_as_up_to_date(self):
        for result in [self.response('v26.12.31.1-beta'), self.response('v26.12.31.1', draft=True),
                       self.response('v26.12.31.1', prerelease=True), self.response('https://evil.invalid'),
                       SimpleNamespace(status_code=429), SimpleNamespace(status_code=302)]:
            with self.subTest(result=result), mock.patch.multiple(releases, _cached=None, _expires=0), \
                    mock.patch.object(releases.requests, 'get', return_value=result):
                self.assertEqual(releases.check_update()['status'], 'unavailable')
        with mock.patch.multiple(releases, _cached=None, _expires=0), \
                mock.patch.object(releases.requests, 'get', side_effect=requests.Timeout):
            self.assertEqual(releases.check_update()['status'], 'unavailable')

    def test_rate_limit_fallback_only_reads_the_fixed_release_tag_redirect(self):
        for location, status in [
                (releases.RELEASES_URL + '/tag/v26.12.31.2', 'available'),
                ('https://example.invalid/releases/tag/v26.12.31.2', 'unavailable'),
                (releases.RELEASES_URL + '/tag/v26.12.31.2/extra', 'unavailable'),
                (releases.RELEASES_URL + '/tag/v26.12.31.2-beta', 'unavailable')]:
            responses = [SimpleNamespace(status_code=403),
                         SimpleNamespace(status_code=302, headers={'Location': location})]
            with self.subTest(location=location), mock.patch.object(releases.requests, 'get', side_effect=responses) as get:
                result = releases.check_update(refresh=True)
                self.assertEqual(result['status'], status)
                self.assertNotIn('download_url', result)
                self.assertEqual(get.call_count, 2)
                self.assertEqual(get.call_args.args, (releases.RELEASES_URL + '/latest',))
                self.assertFalse(get.call_args.kwargs['allow_redirects'])

    def test_manual_refresh_finds_new_release_despite_cached_result(self):
        client = app.app.test_client()
        with mock.patch.object(releases, 'VERSION', '26.12.31.1'), \
                mock.patch.object(releases.requests, 'get', side_effect=[
                    self.response('v26.12.31.1'), self.response('v26.12.31.2')]) as get:
            self.assertEqual(client.get('/api/version?check=1').json['status'], 'current')
            self.assertEqual(client.get('/api/version?check=1').json['status'], 'current')
            fresh = client.get('/api/version?check=1&refresh=1').json
            self.assertEqual(fresh['status'], 'available')
            self.assertEqual(fresh['latest'], '26.12.31.2')
            self.assertEqual(client.get('/api/version?check=1').json, fresh)
            self.assertEqual(get.call_count, 2)

    def test_update_links_only_to_uploaded_platform_zip_in_fixed_repository(self):
        tag = 'v26.12.31.2'
        for system, machine, target in [('darwin', 'arm64', 'macOS'), ('win32', 'AMD64', 'Windows')]:
            filename = f'Soundtrack-{target}-{tag}.zip'
            asset = {'name': filename, 'state': 'uploaded', 'size': 123,
                     'browser_download_url': 'https://invalid.example/other.zip'}
            with self.subTest(system=system), mock.patch.object(releases.sys, 'platform', system), \
                    mock.patch.object(releases.platform, 'machine', return_value=machine), \
                    mock.patch.object(releases.requests, 'get', return_value=self.response(tag, assets=[asset])):
                result = releases.check_update(refresh=True)
                self.assertEqual(result['platform'], target)
                self.assertEqual(result['download_url'], f'{releases.RELEASES_URL}/download/{tag}/{filename}')
                for patch in [{'state': 'starter'}, {'name': 'other.zip'}, {'size': 0}]:
                    self.assertFalse(releases._installer([{**asset, **patch}], tag))
                with mock.patch.object(releases, 'VERSION', '26.12.31.2'):
                    self.assertNotIn('download_url', releases.check_update(refresh=True))
        with mock.patch.object(releases.sys, 'platform', 'linux'):
            self.assertFalse(releases._installer([asset], tag))

    def test_version_endpoint_is_local_until_check_is_requested(self):
        with mock.patch.object(releases.requests, 'get', return_value=self.response('v0.8.0')) as get:
            client = app.app.test_client()
            response = client.get('/api/version')
            self.assertEqual(response.json['current'], app.VERSION)
            get.assert_not_called()
            self.assertEqual(client.get('/api/version?check=1').json['status'], 'current')


class DownloadOrganizationTest(unittest.TestCase):
    def test_templates_and_layouts_keep_paths_inside_root(self):
        entry = {'source': 'MiguMusicClient', 'song_info': SimpleNamespace(song_name='Song', singers='Artist')}
        with tempfile.TemporaryDirectory() as temp:
            root = os.path.realpath(temp)
            for layout, folder in [('source', 'Migu'), ('artist', 'Artist'), ('flat', '')]:
                for naming, name in [('title-artist', 'Song - Artist'), ('artist-title', 'Artist - Song'), ('title', 'Song')]:
                    sub, filename = app._download_destination(root, entry, 'mp3', {'layout': layout, 'naming': naming})
                    self.assertEqual(sub, os.path.join(root, folder).rstrip(os.sep))
                    self.assertEqual(filename, name + '.mp3')

    def test_untrusted_components_and_invalid_preferences_cannot_escape(self):
        entry = {'source': 'MiguMusicClient', 'song_info': SimpleNamespace(song_name='../NUL\x00', singers='../CON')}
        with tempfile.TemporaryDirectory() as temp:
            sub, filename = app._download_destination(os.path.realpath(temp), entry, 'mp3', {'layout': 'artist', 'naming': 'artist-title'})
            self.assertTrue(Path(sub).is_relative_to(Path(temp).resolve()))
            self.assertNotIn('/', filename)
            self.assertNotIn('\x00', filename)
            for value in [None, {}, {'layout': '../', 'naming': 'title'}, {'layout': 'flat', 'naming': '../../file'}]:
                with self.assertRaises(ValueError): app._download_organization({'organization': value})
            self.assertEqual(app._safe_name('CON'), '_CON')
            self.assertEqual(app._safe_name('...'), 'track')
            self.assertLessEqual(len(app._safe_name('测试' * 120).encode('utf-8')), 120)

    def test_artist_directory_symlink_outside_root_is_rejected(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as outside:
            try:
                (Path(root) / 'Artist').symlink_to(outside, target_is_directory=True)
            except OSError:
                self.skipTest('symlink permission unavailable')
            entry = {'source': 'MiguMusicClient', 'song_info': SimpleNamespace(song_name='Song', singers='Artist')}
            with self.assertRaises(ValueError):
                app._download_destination(os.path.realpath(root), entry, 'mp3', {'layout': 'artist', 'naming': 'title'})


if __name__ == '__main__':
    unittest.main()
