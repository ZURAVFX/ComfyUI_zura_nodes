"""Real local HTTP requests and tiny fixture downloads; no publisher network."""
import asyncio
import hashlib
import importlib
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
import numpy
import torch
from PIL import Image, ImageOps

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer


class InstallRoutesTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        folders = types.ModuleType('folder_paths')
        folders.models_dir = str(self.root/'models')
        folders.get_user_directory = lambda: str(self.root/'user')
        folders.folder_names_and_paths = {'vae': ([str(self.root/'models/vae')], {'.safetensors'})}
        folders.supported_pt_extensions = {'.safetensors'}
        folders.filename_list_cache = {}
        folders.get_folder_paths = lambda name: folders.folder_names_and_paths[name][0]
        folders.get_filename_list = lambda name: [str(p.relative_to(Path(r))) for r in folders.get_folder_paths(name) if Path(r).exists() for p in Path(r).rglob('*.safetensors')]
        def add(name, path, is_default=False):
            roots = folders.folder_names_and_paths.setdefault(name, ([], set()))[0]
            if path in roots:roots.remove(path)
            roots.insert(0 if is_default else len(roots),path)
        folders.add_model_folder_path = add
        package = types.ModuleType('install_fixture');package.__path__=[str(Path(__file__).resolve().parents[1])]
        subpackage = types.ModuleType('install_fixture.artist_studio');subpackage.__path__=[str(Path(package.__path__[0])/'artist_studio')]
        self.modules = patch.dict(sys.modules, {'folder_paths':folders,'install_fixture':package,'install_fixture.artist_studio':subpackage})
        self.modules.start()
        self.downloads=importlib.import_module('install_fixture.artist_studio.model_downloads')
        self.data=b'tiny model fixture for HTTP tests'
        item={'folder':'vae','filename':'needed.safetensors','repo':'test/models','revision':'a'*40,'remote_path':'needed.safetensors','size_bytes':len(self.data),'sha256':hashlib.sha256(self.data).hexdigest()}
        self.catalogue=patch.dict(self.downloads.CATALOG,{'test':{'name':'Fixture','files':[item],'gated':False,'license_url':''}},clear=True);self.catalogue.start()
        routes=web.RouteTableDef()
        def response(handler):
            async def call(request):
                try:return await handler(request)
                except ValueError as error:return web.json_response({'error':str(error)},status=400)
            return call
        self.downloads.register(routes,response)
        app=web.Application();app.add_routes(routes)
        self.client=TestClient(TestServer(app));await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close();self.catalogue.stop();self.modules.stop();self.tmp.cleanup()
        for name in list(sys.modules):
            if name.startswith('install_fixture'):sys.modules.pop(name,None)

    async def test_gated_preflight_uses_registered_catalogue_over_http(self):
        item = self.downloads.CATALOG['test']['files'][0]
        chosen = {key: item[key] for key in ('repo', 'revision', 'remote_path')}
        reply = types.SimpleNamespace(status_code=403, close=lambda: None)
        with patch('requests.head', return_value=reply):
            result = await self.client.post('/zura/studio/model-access', json={'action': 'check_files', 'files': [chosen]})
        self.assertEqual(result.status, 200)
        data = await result.json()
        self.assertFalse(data['allowed'])
        self.assertEqual(data['access_repos'], ['test/models'])
        with patch('requests.head', side_effect=AssertionError('Unlisted request')):
            result = await self.client.post('/zura/studio/model-access', json={'action': 'check_files', 'files': [{**chosen, 'repo': 'bad/repo'}]})
        self.assertEqual(result.status, 400)

    async def test_storage_and_batch_install_refresh_over_real_http(self):
        external=self.root/'shared';external.mkdir()
        response=await self.client.post('/zura/studio/model-folders',json={'path':str(external)})
        self.assertEqual(response.status,200)
        self.assertEqual((await response.json())['external'],str(external.resolve()))
        first=self.root/'first';first.mkdir()
        response=await self.client.post('/zura/studio/model-folders',json={'folders':[str(first),str(external)],'download_to':str(external)})
        self.assertEqual(response.status,200)
        self.assertEqual((await response.json())['folders'],[str(first),str(external)])
        class Response:
            status_code=200
            def __enter__(inner):return inner
            def __exit__(inner,*args):pass
            def raise_for_status(inner):pass
            def iter_content(inner,chunk_size):yield self.data
        with patch('requests.get',return_value=Response()) as fetch:
            response=await self.client.get('/zura/studio/model-downloads')
            self.assertEqual((await response.json())['models'][0]['remaining_bytes'],len(self.data));fetch.assert_not_called()
            response=await self.client.post('/zura/studio/model-downloads',json={'model_ids':['test'],'file_keys':['vae/needed.safetensors']})
            self.assertEqual(response.status,200);identity=(await response.json())['id']
            for _ in range(300):
                status=await (await self.client.get('/zura/studio/model-downloads/'+identity)).json()
                if status['phase'] in ('done','failed'):break
                await asyncio.sleep(.01)
            self.assertEqual(status['phase'],'done',status)
            self.assertEqual((external/'vae/needed.safetensors').read_bytes(),self.data)
            self.assertEqual(fetch.call_count,1)
            catalogue=await (await self.client.get('/genj/studio/model-downloads')).json()
            self.assertEqual(catalogue['models'][0]['remaining_bytes'],0)
        self.assertTrue((self.root/'user/zura/model-folders.json').exists())

    async def test_cross_origin_storage_changes_and_unlisted_files_are_rejected(self):
        response=await self.client.post('/zura/studio/model-folders',json={'path':str(self.root)},headers={'Origin':'https://unrelated.example'})
        self.assertEqual(response.status,403)
        response=await self.client.post('/zura/studio/model-downloads',json={'model_ids':['test'],'file_keys':['vae/not-allowlisted.safetensors']})
        self.assertEqual(response.status,400)
        response=await self.client.get('/genj/studio/model-folders')
        self.assertEqual(response.status,200)

    async def test_access_failure_connect_and_retry_uses_shared_credential(self):
        self.downloads.CATALOG['test']['gated'] = True
        token = 'hf_FixtureDownloadConnection'
        class Reply:
            status_code = 200
            def __enter__(inner):return inner
            def __exit__(inner,*args):pass
            def raise_for_status(inner):pass
            def json(inner):return {'name':'test-account'}
            def iter_content(inner,chunk_size):yield self.data
        denied=Reply();denied.status_code=403
        async def wait(identity):
            for _ in range(300):
                state=await (await self.client.get('/zura/studio/model-downloads/'+identity)).json()
                if state['phase'] in ('done','failed'):return state
                await asyncio.sleep(.01)
            self.fail('Download did not finish')
        with patch('huggingface_hub.get_token',return_value=None), patch('requests.get',return_value=denied):
            identity=(await (await self.client.post('/zura/studio/model-downloads',json={'model_id':'test'})).json())['id']
            state=await wait(identity)
            self.assertTrue(state['auth_required']);self.assertEqual(state['access_repo'],'test/models')
        with patch('requests.get',return_value=Reply()) as fetch:
            response=await self.client.post('/zura/studio/model-access',json={'token':token})
            self.assertEqual(response.status,200)
            self.assertNotIn(token,await response.text())
            state=await (await self.client.get('/genj/studio/model-access')).json()
            self.assertEqual(state['name'],'test-account')
            identity=(await (await self.client.post('/zura/studio/model-downloads',json={'model_id':'test'})).json())['id']
            self.assertEqual((await wait(identity))['phase'],'done')
            self.assertTrue(all(call.kwargs['headers']['Authorization']=='Bearer '+token for call in fetch.call_args_list))
        response=await self.client.post('/zura/studio/model-access',json={'disconnect':True},headers={'Origin':'https://unrelated.example'})
        self.assertEqual(response.status,403)

    async def test_browser_import_streams_to_selected_folder_and_verifies_hash(self):
        external=self.root/'external';external.mkdir()
        await self.client.post('/zura/studio/model-folders',json={'path':str(external)})
        url='/zura/studio/model-downloads/import-file?model_id=test&filename=needed.safetensors'
        response=await self.client.post(url,data=b'x'*len(self.data))
        self.assertEqual(response.status,400)
        self.assertFalse((external/'vae/needed.safetensors').exists())
        self.assertFalse(list(external.rglob('*.part')))
        response=await self.client.post(url,data=self.data)
        self.assertEqual(response.status,200,await response.text())
        identity=(await response.json())['id']
        state=await (await self.client.get('/zura/studio/model-downloads/'+identity)).json()
        self.assertEqual(state['phase'],'done')
        self.assertEqual((external/'vae/needed.safetensors').read_bytes(),self.data)
        response=await self.client.post(url,data=self.data)
        self.assertEqual(response.status,400,'No overwrite of an installed model')
        self.assertFalse(list(external.rglob('*.part')))

    async def test_import_rejects_unlisted_paths_wrong_size_and_cross_origin(self):
        for query,body,origin in [('model_id=test&filename=../elsewhere',self.data,None),('model_id=test&filename=needed.safetensors',b'too short',None),('model_id=test&filename=needed.safetensors',self.data,'https://unrelated.example')]:
            response=await self.client.post('/zura/studio/model-downloads/import-file?'+query,data=body,headers={'Origin':origin} if origin else {})
            self.assertEqual(response.status,403 if origin else 400)
        self.assertFalse(list(self.root.rglob('*.part')))

    async def test_cancelling_browser_upload_never_installs_partial_model(self):
        release=asyncio.Event()
        async def body():
            yield self.data[:8]
            await release.wait()
            yield self.data[8:]
        task=asyncio.create_task(self.client.post('/zura/studio/model-downloads/import-file?model_id=test&filename=needed.safetensors',data=body(),headers={'Content-Length':str(len(self.data))}))
        identity=None
        try:
            for _ in range(300):
                active=(await (await self.client.get('/zura/studio/model-downloads')).json()).get('active')
                if active:identity=active['id'];break
                await asyncio.sleep(.01)
            self.assertIsNotNone(identity)
            response=await self.client.post('/zura/studio/model-downloads/'+identity+'/cancel',json={})
            self.assertEqual(response.status,200)
            release.set()
            response=await task
            self.assertEqual(response.status,400)
            state=await (await self.client.get('/zura/studio/model-downloads/'+identity)).json()
            self.assertEqual(state['phase'],'cancelled')
            self.assertFalse((self.root/'models/vae/needed.safetensors').exists())
            self.assertFalse(list(self.root.rglob('*.part')))
        finally:
            release.set()
            if not task.done():await task


    async def test_browser_signin_routes_keep_device_secret_server_side(self):
        class Reply:
            def raise_for_status(self): pass
            def json(self): return dict(device_code='private-device-secret', user_code='PUBLIC-CODE', verification_uri='https://huggingface.co/oauth/device', expires_in=300)
        with patch('requests.post', return_value=Reply()) as post:
            response=await self.client.post('/zura/studio/model-access',json={'action':'browser_start'},headers={'Origin':'https://unrelated.example'})
            self.assertEqual(response.status,403);post.assert_not_called()
            response=await self.client.post('/zura/studio/model-access',json={'action':'browser_start'})
            self.assertEqual(response.status,200)
            login=await response.json();self.assertNotIn('private-device-secret',str(login))
        response=await self.client.post('/genj/studio/model-access',json={'action':'browser_cancel','id':login['id']})
        self.assertEqual((await response.json())['phase'],'cancelled')
        response=await self.client.post('/zura/studio/model-access',json={'action':'browser_poll','id':login['id']})
        self.assertEqual(response.status,400)
        self.assertTrue((await (await self.client.get('/zura/studio/model-access')).json())['browser_signin_available'])


    async def test_setup_plan_http_recheck(self):
        url = '/zura/studio/setup-plan/flux3_klein'
        self.downloads.CATALOG['flux3_klein'] = self.downloads.CATALOG['test']
        self.assertEqual((await self.client.get(url + '_unknown')).status, 400)
        self.assertEqual((await self.client.get(url, headers={'Origin': 'https://unrelated.example'})).status, 403)
        with patch('requests.get', side_effect=AssertionError('Unexpected download')), \
                patch('requests.head', side_effect=AssertionError('Unexpected access check')):
            response = await self.client.get(url)
            self.assertEqual(response.headers['Cache-Control'], 'no-store')
            data = await response.json()
            self.assertEqual(data['state'], 'missing')
            self.assertEqual(data['install'], {'model_ids': ['flux3_klein'], 'file_keys': ['vae/needed.safetensors']})
            self.assertFalse((self.root / 'models').exists())
        class Response:
            status_code = 200
            def __enter__(inner): return inner
            def __exit__(inner, *args): pass
            def raise_for_status(inner): pass
            def iter_content(inner, chunk_size): yield self.data
        with patch('install_fixture.model_access.credential', return_value=None), \
                patch('requests.get', return_value=Response()) as fetch:
            result = await self.client.post('/zura/studio/model-downloads', json=data['install'])
            identity = (await result.json())['id']
            for _ in range(300):
                status = await (await self.client.get('/zura/studio/model-downloads/' + identity)).json()
                if status['phase'] in ('done', 'failed'):
                    break
                await asyncio.sleep(.01)
            self.assertEqual(status['phase'], 'done', status)
            checked = await (await self.client.get(url)).json()
            self.assertEqual(checked['state'], 'ready')
            self.assertIsNone(checked['install'])
            self.assertEqual(fetch.call_count, 1)

    async def test_priority_and_integrity(self):
        folders = sys.modules['folder_paths']
        plan = importlib.import_module('install_fixture.artist_studio.setup_plan').plan
        package = self.downloads.CATALOG['test']
        self.downloads.CATALOG['flux3_klein'] = package
        package['files'].append(package['files'][0].copy())
        first = self.root / 'models/vae/needed.safetensors'
        second = self.root / 'other/vae/needed.safetensors'
        for f in (first, second):
            f.parent.mkdir(parents=True)
        roots = folders.folder_names_and_paths['vae'][0]
        roots.extend([str(first.parent), str(second.parent)])
        original = list(roots)
        def scan():
            return plan('flux3_klein', folders)
        self.assertEqual(scan()['remaining_bytes'], len(self.data))
        second.write_bytes(self.data)
        self.assertEqual(scan()['state'], 'ready')
        first.write_bytes(b'?' * len(self.data))
        self.assertEqual(scan()['state'], 'unverified')
        self.assertIsNone(scan()['install'])
        first.write_bytes(b'?')
        self.assertEqual(scan()['state'], 'unverified')
        first.unlink()
        second.rename(first)
        with patch.object(self.downloads, '_hash_flux_vae', side_effect=OSError('restricted')):
            self.assertEqual(scan()['state'], 'unverified')
        self.assertEqual(scan()['state'], 'ready')
        destination = first.parent / 'nested' / first.name
        destination.parent.mkdir()
        first.rename(destination)
        self.assertEqual(scan()['state'], 'unverified')
        self.assertEqual(roots, original)

    async def test_setup_plan_flux_alternate(self):
        plan = importlib.import_module('install_fixture.artist_studio.setup_plan').plan
        folders = sys.modules['folder_paths']
        item = self.downloads.CATALOG['test']['files'][0]
        item['filename'] = 'flux2-vae.safetensors'
        self.downloads.CATALOG['flux3_klein_bf16'] = self.downloads.CATALOG['test']
        path = self.root / 'models/vae' / item['filename']
        path.parent.mkdir(parents=True)
        path.write_bytes(b'alternate')
        pins = {(item['size_bytes'], item['sha256']), (9, hashlib.sha256(b'alternate').hexdigest())}
        with patch.object(self.downloads, '_FLUX_VAE_LAYOUTS', pins):
            result = plan('flux3_klein_bf16', folders)
            self.assertEqual(result['state'], 'ready')
            self.assertEqual(result['files'][0]['sha256'], item['sha256'])
            path.write_bytes(b'badbytes!')
            self.assertEqual(plan('flux3_klein_bf16', folders)['state'], 'unverified')


    async def test_video_loader_resolution(self):
        folders = sys.modules['folder_paths']
        plan = importlib.import_module('install_fixture.artist_studio.setup_plan').plan
        package = self.downloads.CATALOG['test']
        for name in ('ltx_alpha', 'ltx_ripple', 'h3_first_last', 'h3_reference_core'):
            self.downloads.CATALOG[name] = package
        path = self.root / 'models/vae/sub/needed.safetensors'
        path.parent.mkdir(parents=True)
        path.write_bytes(self.data)
        for name in ('ltx_alpha', 'ltx_ripple', 'h3_first_last'):
            self.assertEqual(plan(name, folders)['state'], 'ready')
        self.assertEqual(plan('h3_reference_core', folders)['state'], 'unverified')
        duplicate = path.parent.parent / 'another' / path.name
        duplicate.parent.mkdir()
        duplicate.write_bytes(self.data)
        self.assertEqual(plan('h3_first_last', folders)['state'], 'unverified')
        path.rename(path.parent.parent / path.name)
        self.assertEqual(plan('h3_first_last', folders)['state'], 'ready')
        self.assertEqual(plan('ltx_alpha', folders)['state'], 'unverified')

    async def test_director_alternate_decoder_only(self):
        folders = sys.modules['folder_paths']
        plan = importlib.import_module('install_fixture.artist_studio.setup_plan').plan
        package = self.downloads.CATALOG['test']
        for name in ('h3_first_last', 'h3_reference_core'):
            self.downloads.CATALOG[name] = package
        name = self.downloads._H3_VAE_NAME
        package['files'][0]['filename'] = name
        path = self.root / 'models/vae' / name
        path.parent.mkdir(parents=True)
        path.write_bytes(b'w')
        pins = {(1, hashlib.sha256(b'w').hexdigest()): ('Kijai', 'rev', 'Alternate')}
        with patch.object(self.downloads, '_H3_DIRECTOR_PINS', pins):
            result = plan('h3_first_last', folders)
            self.assertEqual(result['state'], 'ready')
            self.assertEqual(result['files'][0]['director_vae']['label'], 'Alternate')
            self.assertNotIn('director_vae', package['files'][0])
            self.assertEqual(plan('h3_reference_core', folders)['state'], 'unverified')

    async def test_clean_catalogue_profiles(self):
        self.catalogue.stop()
        folders = sys.modules['folder_paths']
        plan = importlib.import_module('install_fixture.artist_studio.setup_plan').plan
        for category in ('diffusion_models', 'text_encoders', 'loras', 'embeddings', 'latent_upscale_models', 'model_patches', 'frame_interpolation'):
            folders.add_model_folder_path(category, str(self.root / 'models' / category))
        for profile, count in {'flux3_klein': 4, 'flux3_klein_bf16': 4, 'ltx_director': 4, 'ltx_alpha': 5,
                               'ltx_ripple': 5, 'hdr_native': 5, 'hdr_sdr': 5, 'h3_first_last': 5,
                               'h3_reference_core': 5, 'h3_control': 1, 'h3_crossview': 1, 'h3_camera_still': 3,
                               'h3_frames': 5, 'h3_extend_turbo': 5, 'h3_extend_quality': 4,
                               'h3_camera_video_full': 5, 'h3_first_last_full': 4, 'h3_reference_core_full': 4, 'h3_reference_fast': 5, 'h3_viewport_union_quality': 6,
                               'h3_viewport_union_fast': 6, 'h3_camera_video': 6,
                               'ltx_viewport': 6, 'ltx_frames_two_stage': 5, 'relight:h3': 5,
                               'relight:ltx': 5, 'h3_plate_fill': 6, 'interpolation': 1, 'paint_vfx': 5,
                               'seedvr2_7b_x2': 2, 'relayvsr_x2': 2, 'relayvsr_x2_bf16': 2,
                               'ltx25_latent_x2': 2, 'ltx25_tiled_x2': 4, 'ltx25_hdr_refine_x2': 5,
                               'flux2': 3, 'klein9b': 3, 'flux2bf16': 3, 'klein9bbf16': 3,
                               'flux3edit': 4, 'flux3editbf16': 4, 'zimage': 3, 'qwen2511': 4,
                               'qwen21edit': 3, 'flux2devedit': 3, 'ph3edit': 5}.items():
            result = plan(profile, folders)
            self.assertEqual(result['state'], 'missing', profile)
            self.assertEqual(len(result['install']['file_keys']), count, profile)
            self.assertTrue(all(k in self.downloads.CATALOG for k in result['install']['model_ids']))
            self.assertEqual(result['remaining_bytes'], sum(f['size_bytes'] for f in result['files']))
        self.assertFalse((self.root / 'models').exists())

    async def test_viewport_matches_raw_layout_not_pose(self):
        self.catalogue.stop()
        folders = sys.modules['folder_paths']
        plan = importlib.import_module('install_fixture.artist_studio.setup_plan').plan
        layout = importlib.import_module('install_fixture.artist_studio.ltx25').VIEWPORT_MODELS
        expected = set(layout.values()) | {'gemma4-12b-with-proj-ltx-2.5-nvfp4.safetensors'}
        self.assertEqual({f['filename'] for f in plan('ltx_viewport', folders)['files']}, expected)

    async def test_seed_alias_is_verified_not_redownloaded(self):
        folders = sys.modules['folder_paths']
        plan = importlib.import_module('install_fixture.artist_studio.setup_plan').plan
        package = self.downloads.CATALOG['test']
        self.downloads.CATALOG['seedvr2_7b_x2'] = package
        package['files'][0]['filename'] = 'seedvr2_ema_vae_fp16.safetensors'
        path = self.root / 'models/vae/sub/ema_vae_fp16.safetensors'
        path.parent.mkdir(parents=True)
        path.write_bytes(self.data)
        self.assertEqual(plan('seedvr2_7b_x2', folders)['state'], 'ready')
        path.write_bytes(b'?' * len(self.data))
        result = plan('seedvr2_7b_x2', folders)
        self.assertEqual(result['state'], 'unverified')
        self.assertIsNone(result['install'])

    async def test_stale_receipt_on_second_file(self):
        folders = sys.modules['folder_paths']
        plan = importlib.import_module('install_fixture.artist_studio.setup_plan').plan
        package = self.downloads.CATALOG['test']
        self.downloads.CATALOG['flux3_klein'] = package
        first = self.root / 'models/vae/needed.safetensors'
        first.parent.mkdir(parents=True)
        first.write_bytes(self.data)
        second = first.with_name('second.safetensors')
        second.write_bytes(self.data)
        package['files'].append(dict(package['files'][0], filename=second.name))
        original = self.downloads._hash_flux_vae
        def swap(path, identity):
            if path == second:
                first.write_bytes(b'changed')
            return original(path, identity)
        with patch.object(self.downloads, '_hash_flux_vae', side_effect=swap):
            self.assertEqual(plan('flux3_klein', folders)['state'], 'unverified')


if __name__=='__main__':unittest.main()
