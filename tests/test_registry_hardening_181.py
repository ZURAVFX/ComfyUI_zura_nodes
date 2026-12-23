"""Private staging: regression checks for file and network boundaries.

Fixtures are generated in temporary folders. The image-download tests never
contact a provider or use real browser credentials.
"""
import asyncio
import importlib
import ipaddress
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

from aiohttp import web
import v2_bootstrap

media = importlib.import_module('ComfyUI_zura_nodes.media_source')
paintout = types.ModuleType('ComfyUI_zura_nodes.paintout')
paintout.__path__ = [str(Path(__file__).resolve().parents[1] / 'paintout')]
sys.modules[paintout.__name__] = paintout
store = importlib.import_module(paintout.__name__ + '.editor_store')
import folder_paths
import chatgpt_session_worker as download_worker


class LocalFileBoundaryTests(unittest.TestCase):
    def setUp(self):
        fixture = tempfile.TemporaryDirectory()
        self.addCleanup(fixture.cleanup)
        self.root = Path(fixture.name).resolve()
        self.input = self.root / 'input'
        self.input.mkdir()
        self.output = self.root / 'output'
        self.output.mkdir()
        self.temp = self.root / 'temp'
        self.temp.mkdir()
        self.user = self.root / 'user'
        self.user.mkdir()
        for name in ('input', 'output', 'temp', 'user'):
            p = patch.object(folder_paths,
                             'get_' + name + '_directory',
                             return_value=str(getattr(self, name)), create=True)
            p.start()
            self.addCleanup(p.stop)

    def link_directory(self, link, target):
        try:
            link.symlink_to(target, target_is_directory=True)
        except (OSError, NotImplementedError):
            if sys.platform != 'win32':
                self.skipTest('Fixture directory symlink unavailable')
            # Windows supports unprivileged temporary junctions.
            proc = subprocess.run(['cmd.exe', '/d', '/c', 'mklink', '/J', str(link), str(target)],
                                  capture_output=True, text=True, creationflags=subprocess.CREATE_NO_WINDOW)
            if proc.returncode:
                self.skipTest('Fixture directory junction unavailable')

    def test_video_preview_uses_contained_media_only(self):
        path = self.input / 'example.MOV'
        path.write_bytes(b'neutral fixture')
        self.assertEqual(path, media.dialogue_playback_path(path))

    def test_non_media_rejected_in_both_dialogue_workspaces(self):
        path = self.input / 'fixture.json'
        path.write_text('{}')
        for audio in (False, True):
            with self.subTest(audio=audio), self.assertRaises(ValueError):
                media.dialogue_playback_path(path, audio=audio)

    def test_audio_preview_allows_audio_only_in_audio_workspace(self):
        path = self.output / 'sound.wav'
        path.write_bytes(b'neutral fixture')
        self.assertEqual(path, media.dialogue_playback_path(path, audio=True))
        with self.assertRaises(ValueError):
            media.dialogue_playback_path(path)

    def test_external_preview_rejected(self):
        external = self.root / 'example.mp4'
        external.write_bytes(b'neutral fixture')
        with self.assertRaises(ValueError):
            media.dialogue_playback_path(external)

    def test_actual_dialogue_playback_routes_reject_non_media(self):
        package = 'ComfyUI_zura_nodes.'
        try:
            from comfy_api.latest import InputImpl
        except ImportError:
            fake = types.ModuleType('comfy_api.latest')
            fake.InputImpl = types.SimpleNamespace(VideoFromFile=lambda path: path)
            with patch.dict(sys.modules, {'comfy_api.latest': fake}):
                video = importlib.import_module(package + 'dialogue_edit')
        else:
            video = importlib.import_module(package + 'dialogue_edit')
        fake_longcat = types.ModuleType(package + 'longcat')
        fake_longcat.ZuraLongCatVoice = object
        fake_longcat.runtime_config = lambda: None
        with patch.dict(sys.modules, {fake_longcat.__name__: fake_longcat}):
            audio = importlib.import_module(package + 'audio_dialogue')
        note = self.input / 'notes.json'
        note.write_text('{}')
        clip = self.input / 'clip.mov'
        clip.write_bytes(b'fixture')
        for module, path_suffix in ((video, '/zura/dialogue/media'), (audio, '/zura/audio-dialogue/media')):
            routes = web.RouteTableDef()
            module.register_routes(types.SimpleNamespace(routes=routes))
            handler = next(route.handler for route in routes if route.path == path_suffix)
            with self.subTest(module=module.__name__), self.assertRaises(web.HTTPBadRequest):
                asyncio.run(handler(types.SimpleNamespace(headers={}, host='localhost:8188', query={'source':str(note)})))
            response = asyncio.run(handler(types.SimpleNamespace(headers={}, host='localhost:8188', query={'source':str(clip)})))
            self.assertIsInstance(response, web.FileResponse)
            self.assertEqual(response.headers['X-Content-Type-Options'], 'nosniff')

    def test_project_round_trip_preserved(self):
        project = store.save_project(data={'workspace':'watermark'})
        self.assertEqual(project, store.load_project(project['id']))
        export = store.project_path(project['id'], 'exports', 'watermark_mask_'+'a'*24+'.mkv')
        export.parent.mkdir()
        export.write_bytes(b'neutral fixture')
        self.assertEqual(export, store.project_path(project['id'], 'exports', export.name))

    def test_redirected_project_root_rejected_before_creation(self):
        outside = self.root / 'outside'
        outside.mkdir()
        self.link_directory(self.user / 'zura', outside)
        with self.assertRaisesRegex(ValueError,'redirected'):
            store.project_root()
        self.assertFalse((outside/'paintout').exists())

    def test_redirected_project_directory_rejected(self):
        outside = self.root / 'outside'
        outside.mkdir()
        root = store.project_root()
        self.link_directory(root / ('a'*24), outside)
        with self.assertRaisesRegex(ValueError,'redirected'):
            store.project_dir('a'*24)

    def test_redirected_export_directory_rejected(self):
        outside = self.root / 'other'
        outside.mkdir()
        project = store.save_project(data={'workspace':'watermark'})['id']
        self.link_directory(store.project_dir(project) / 'exports', outside)
        with self.assertRaisesRegex(ValueError,'redirected'):
            store.project_path(project, 'exports', 'watermark_mask_'+'a'*24+'.mkv')

    def test_compound_and_alternate_paths_rejected(self):
        project = store.save_project(data={})['id']
        for part in ('../export', 'one/two', 'file:alternate', '..', '.', r'C:\other'):
            with self.subTest(part=part), self.assertRaises(ValueError):
                store.project_path(project, part)


class ImageDownloadBoundaryTests(unittest.TestCase):
    @staticmethod
    def dns(addresses):
        return [(socket.AF_INET6 if ':' in address else socket.AF_INET, socket.SOCK_STREAM, 6, '', (address, 443)) for address in addresses]

    def setUp(self):
        self.requests = types.SimpleNamespace()
        self.respond = []
        self.calls = []
        def get(url, **kwargs):
            self.calls.append((url, kwargs))
            return self.respond.pop(0)
        self.requests.get = get
        mock = types.SimpleNamespace(requests=self.requests, CurlOpt=types.SimpleNamespace(RESOLVE=10203))
        patches = [patch.dict(sys.modules, {'curl_cffi':mock}),
                   patch.object(download_worker.socket, 'getaddrinfo', return_value=self.dns(['93.184.216.34'])),
                   patch.object(download_worker, 'getproxies', return_value={})]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    @staticmethod
    def ok():
        return types.SimpleNamespace(status_code=200, content=b'fixture', raise_for_status=lambda:None)

    def test_public_destination_pinned_and_tls_host_unchanged(self):
        self.respond.append(self.ok())
        url='https://files.example.com/result'
        self.assertEqual(download_worker.download(url, 'mock', {}), b'fixture')
        self.assertEqual(self.calls[0][0], url)
        self.assertEqual(self.calls[0][1]['curl_options'], {10203:[b'files.example.com:443:93.184.216.34']})
        self.assertFalse(self.calls[0][1]['allow_redirects'])
        self.assertNotIn('verify', self.calls[0][1])

    def test_nonpublic_or_mixed_dns_never_reaches_requests(self):
        for addresses in (['127.0.0.1'], ['10.0.0.2'], ['::1'], ['fec0::1'], ['64:ff9b::7f00:1'], ['2002:7f00:1::1'], ['::ffff:127.0.0.1'], ['93.184.216.34','192.168.1.2']):
            with self.subTest(addresses=addresses), patch.object(download_worker.socket, 'getaddrinfo', return_value=self.dns(addresses)), self.assertRaises(download_worker.SessionError):
                download_worker.download('https://files.example.com/result', 'mock', {})
        self.assertEqual(self.calls, [])

    def test_native_public_ipv6_pins_the_exact_address(self):
        self.respond.append(self.ok())
        with patch.object(download_worker.socket, 'getaddrinfo', return_value=self.dns(['2606:4700::1111'])):
            self.assertEqual(download_worker.download('https://files.example.com/result', 'mock', {}), b'fixture')
        self.assertEqual(self.calls[0][1]['curl_options'], {10203:[b'files.example.com:443:[2606:4700::1111]']})

    def test_bad_schemes_or_credentials_or_ports_rejected(self):
        for url in ('http://files.example.com/result','https://user:pwd@files.example.com/result',
                    'https://files.example.com:444/result','https://127.0.0.1/result',
                    'https://[::1]/result','https://files.example.com/result#fragment'):
            with self.subTest(url=url), self.assertRaises(download_worker.SessionError):
                download_worker.download(url,'mock',{})
        self.assertEqual(self.calls, [])

    def test_each_redirect_is_validated_before_get(self):
        self.respond.append(types.SimpleNamespace(status_code=302,headers={'location':'https://nonpublic.example.com/result'}))
        with patch.object(download_worker.socket, 'getaddrinfo', side_effect=[self.dns(['93.184.216.34']),self.dns(['10.0.0.2'])]), self.assertRaises(download_worker.SessionError):
            download_worker.download('https://chatgpt.com/asset','mock',{})
        self.assertEqual(len(self.calls),1)

    def test_configured_proxy_fails_closed_with_clear_message(self):
        with patch.object(download_worker,'getproxies',return_value={'https':'https://proxy.example.com'}), self.assertRaisesRegex(download_worker.SessionError,'configured network proxy'):
            download_worker.download('https://files.example.com/result','mock',{})
        self.assertEqual(self.calls,[])


if __name__ == '__main__':
    unittest.main()



