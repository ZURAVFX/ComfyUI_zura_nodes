import hashlib
import importlib.util
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('model_downloads', Path(__file__).resolve().parents[1] / 'artist_studio' / 'model_downloads.py')
downloads = importlib.util.module_from_spec(spec)
spec.loader.exec_module(downloads)


class Response:
    status_code = 200
    def __init__(self, data): self.data = data
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def raise_for_status(self): pass
    def iter_content(self, chunk_size): yield self.data


class ModelDownloadTest(unittest.TestCase):
    def test_paint_vfx_pinned_adapter_and_shared_model_package(self):
        package = downloads.CATALOG['ltx_paint_vfx']
        adapter = package['files'][-1]
        self.assertEqual(adapter['repo'], 'AInVFX/ainvfx-fluid')
        self.assertEqual(adapter['revision'], '6acb88df82c38a1f288a8f94fbd8b70eb5f975fb')
        self.assertEqual(adapter['sha256'], '167b4ccfd3ed5e95c7973a0233f8fbd8edb5e9182ecb3998bd972661c861ebaa')
        self.assertEqual(adapter['size_bytes'], 654446320)
        self.assertEqual(adapter['remote_path'], 'ltx-2.5/ainvfx-fluid.safetensors')
        self.assertFalse(adapter['gated'])
        self.assertEqual(package['files'][:4], [downloads.CATALOG['ltx25_core']['files'][0], downloads.CATALOG['ltx25_text_int8']['files'][0], downloads.CATALOG['ltx25_core']['files'][1], downloads.CATALOG['ltx25_core']['files'][2]])
        self.assertIn('alpha and HDR conversion are separate', package['note'])

    def test_alpha_package_reuses_ltx_files_and_only_offers_missing_adapter(self):
        package = downloads.CATALOG['ltx_alpha']
        self.assertEqual(package['files'][:4], downloads.CATALOG['ltx_ripple']['files'][:4])
        self.assertEqual(len(package['files']), 5)
        adapter = package['files'][-1]
        self.assertEqual(adapter['folder'], 'loras')
        self.assertEqual(adapter['repo'], 'Lightricks/LTX-2.5-22b-IC-LoRA-Alpha-Gen')
        self.assertEqual(adapter['filename'], 'ltx-2.5-22b-ic-lora-alpha-gen-0.9.safetensors')
        self.assertEqual(adapter['remote_path'], adapter['filename'])
        self.assertEqual(adapter['revision'], '4cc554f7f8dd858b50e80f1d37d70ce0103f5c94')
        self.assertEqual(adapter['size_bytes'], 1308787472)
        self.assertEqual(adapter['sha256'], 'd9e143f979e0756f0c83d772e6a8890f4c6b933db1f7d93fc06e25c179f3fd36')
        self.assertTrue(package['gated'])
        self.assertEqual(package['license_url'], 'https://huggingface.co/' + adapter['repo'])
        self.assertFalse(any('Ripple' in f['filename'] or 'upscaler' in f['filename'] for f in package['files']))
        # Use tiny fixtures for existing shared models, not multi-GB sparse files.
        shared = [{**file, 'size_bytes': 1} for file in package['files'][:4]]
        with tempfile.TemporaryDirectory() as tmp:
            external, default = Path(tmp) / 'external', Path(tmp) / 'default'
            locations = {folder: [str(external / folder), str(default / folder)]
                         for folder in ('diffusion_models', 'text_encoders', 'vae', 'loras')}
            for file in shared:
                path = external / file['folder'] / file['filename']
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b'x')
            with patch.dict(downloads.CATALOG, {'ltx_alpha': {**package, 'files': [*shared, adapter]}}), \
                 patch('requests.get', side_effect=AssertionError('Inspect must not download model bytes')):
                result = downloads.inspect('ltx_alpha', locations)
            self.assertTrue(all(file['installed'] for file in result['files'][:4]))
            self.assertEqual(result['remaining_bytes'], adapter['size_bytes'])
            missing = [file for file in result['files'] if not file['installed']]
            self.assertEqual(len(missing), 1)
            self.assertTrue(missing[0]['gated'])
            self.assertEqual(missing[0]['model_card'], package['license_url'])
            self.assertEqual(Path(missing[0]['destination']), external / 'loras' / adapter['filename'])

    def test_ripple_packages_match_native_graph_files_and_keep_per_repo_access(self):
        import json
        import subprocess
        root = Path(__file__).resolve().parents[1]
        script = "import {H3_RIPPLE_FILES} from './web/studio_ripple_recipes.js'; import {PAINTOUT_MODELS} from './web/paintout_studio/paintout_recipes.js'; import {RIPPLE_LORA} from './web/paintout_studio/ripple_recipes.js'; console.log(JSON.stringify({h3:H3_RIPPLE_FILES,ltx:PAINTOUT_MODELS,lora:RIPPLE_LORA}));"
        recipe = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', script], cwd=root, text=True))
        h3 = downloads.CATALOG['h3_ripple']
        self.assertEqual({f['filename'] for f in h3['files']}, set(recipe['h3'].values()) | {downloads.H3_VIDEO_TURBO['filename']})
        ltx = downloads.CATALOG['ltx_ripple']
        self.assertEqual({f['filename'] for f in ltx['files']}, {recipe['ltx'][key] for key in ('model','text','videoVae','audioVae')} | {recipe['lora']})
        for package in (h3,ltx):
            self.assertTrue(all(len(f['revision'])==40 and len(f['sha256'])==64 and f['size_bytes']>0 for f in package['files']))
        with tempfile.TemporaryDirectory() as tmp:
            locations = {key: [str(Path(tmp)/key)] for key in ('vae','text_encoders','diffusion_models','loras')}
            result = downloads.inspect('ltx_ripple', locations)
            self.assertEqual(result['remaining_bytes'], sum(f['size_bytes'] for f in ltx['files']))
            self.assertFalse(next(f for f in result['files'] if f['filename']==recipe['lora'])['gated'])
            self.assertTrue(all(f['gated'] for f in result['files'] if f['filename']!=recipe['lora']))

    def test_wan_endpoint_package_matches_every_native_recipe_file(self):
        import json
        import subprocess
        root = Path(__file__).resolve().parents[1]
        script = "import {WAN_FRAME_VIDEO_MODELS} from './web/wan_frame_video_recipes.js'; console.log(JSON.stringify(WAN_FRAME_VIDEO_MODELS));"
        recipe = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', script], cwd=root, text=True))
        package = downloads.CATALOG['wan22_first_last']
        files = {(file['folder'], file['filename']) for file in package['files']}
        self.assertEqual(files, {('diffusion_models', recipe['high']), ('diffusion_models', recipe['low']),
            ('text_encoders', recipe['text']), ('vae', recipe['vae']),
            ('loras', recipe['highLora']), ('loras', recipe['lowLora'])})
        self.assertTrue(all(len(file['revision']) == 40 and len(file['sha256']) == 64 and file['size_bytes'] > 0 for file in package['files']))
        self.assertEqual(package['files'][2], downloads.CATALOG['wan_animate_2']['files'][1], 'Reuse an installed shared text encoder')

    def test_image_packages_match_every_exposed_native_recipe(self):
        import json
        import subprocess
        root = Path(__file__).resolve().parents[1]
        script = "import {IMAGE_MODELS} from './web/image_recipes.js'; console.log(JSON.stringify(IMAGE_MODELS));"
        models = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', script], cwd=root, text=True))
        packages = {'flux2': 'flux2_klein_9b', 'flux3': 'flux3_klein', 'flux3edit': 'flux3_klein', 'zimage': 'zimage_turbo',
                    'flux2bf16': 'flux2_klein_9b_bf16', 'klein9bbf16': 'flux2_klein_9b_bf16',
                    'flux3bf16': 'flux3_klein_bf16', 'flux3editbf16': 'flux3_klein_bf16',
                    'klein9b': 'flux2_klein_9b', 'qwen2511': 'qwen2511', 'qwen21edit': 'qwen21', 'flux2devedit': 'flux2_dev',
                    'ph3edit': 'ph3_image_edit'}
        for model in models:
            if model.get('provider'):
                self.assertIn(model['provider'], ('chatgpt', 'gemini', 'openai'))
                self.assertNotIn('model', model, 'Browser-account modes have no local model package')
                continue
            package = downloads.CATALOG[packages[model['id']]]
            files = {(file['folder'], file['filename']) for file in package['files']}
            expected = {('diffusion_models', model['model']), ('text_encoders', model['text']), ('vae', model['vae'])}
            if model.get('lora'):
                expected.add(('loras', model['lora']))
            if model.get('upsampler'):
                expected.add(('text_encoders', model['upsampler']))
            if model['id'] == 'ph3edit':
                expected.add(('text_encoders', 'p-h3-image_prompt_upsampler_w4a8.safetensors'))
            self.assertEqual(files, expected, model['name'])
            self.assertTrue(all(len(file['revision']) == 40 and len(file['sha256']) == 64 for file in package['files']))

    def test_ph3_package_reuses_h3_base_without_video_only_components(self):
        package = downloads.CATALOG['ph3_image_edit']
        self.assertEqual(package['files'][0]['filename'], 'minimax_h3_fl2va_pruned_int8_convrot.safetensors')
        self.assertEqual(len(package['files']), 5)
        self.assertEqual(sum(f['size_bytes'] for f in package['files']), 37918538036)
        self.assertFalse(any('audio' in f['filename'] or 'turbo' in f['filename'] for f in package['files']))

    def test_optional_model_folder_can_register_after_routes_load(self):
        class Folders:
            paths = {'loras': ['/models/loras']}
            def get_folder_paths(self, name): return self.paths[name]
        folders = Folders()
        self.assertEqual(downloads.folder_locations(folders, {'detection', 'loras'})['detection'], [])
        folders.paths['detection'] = ['/models/detection']
        self.assertEqual(downloads.folder_locations(folders, {'detection'})['detection'], ['/models/detection'])

    def test_starting_image_and_hdr_packages_include_workflow_dependencies(self):
        packages = downloads.CATALOG
        opening = {(f['folder'], f['filename']) for f in packages['flux2_klein_start']['files']}
        self.assertIn(('text_encoders', 'qwen_3_8b_fp8mixed.safetensors'), opening)
        self.assertIn(('vae', 'full_encoder_small_decoder.safetensors'), opening)
        self.assertEqual(packages['flux2_klein_start']['files'][0], packages['flux2_klein_9b']['files'][0])
        hdr = {(f['folder'], f['filename']) for f in packages['ltx25_sdr_hdr']['files']}
        self.assertIn(('embeddings', 'ltx-2.5-22b-ic-lora-sdr-to-hdr-scene-emb.safetensors'), hdr)
        self.assertEqual(packages['ltx25_text_encoder']['files'][0]['filename'], 'gemma4-12b-with-proj-ltx-2.5-nvfp4.safetensors')
        self.assertEqual(packages['ltx25_outpaint']['files'][0]['filename'], 'ltx-2.3-22b-ic-lora-outpaint.safetensors')
        self.assertEqual(packages['ltx25_in_outpaint']['files'][0]['filename'], 'ltx-2.3-22b-ic-lora-in-outpainting-0.9.safetensors')
        self.assertTrue(packages['ltx25_in_outpaint']['gated'])
        self.assertEqual(packages['h3_control']['files'][0]['folder'], 'model_patches')
        self.assertIn('CrossView', packages['h3_crossview']['files'][0]['filename'])
        wan22 = packages['wan22_animate_core']['files']
        self.assertEqual(wan22[0]['filename'], 'Wan2_2-Animate-14B_fp8_scaled_e4m3fn_KJ_v2.safetensors')
        self.assertEqual(wan22[1:], packages['wan_animate_2']['files'][1:])
        self.assertIn('separately', packages['wan22_animate_core']['note'])
        style = packages['wan22_style']['files']
        self.assertEqual({file['filename'] for file in style}, {
            'WanAnimate_relight_lora_fp16_resized_from_128_to_dynamic_22.safetensors',
            'Wan14B_RealismBoost.safetensors'})
        self.assertEqual({file['size_bytes'] for file in style}, {272805784, 306848616})
        self.assertEqual({file['sha256'] for file in style}, {
            '5e723593ee0b4f6202061ae9d84edd3661de8ee9afa237b5dd29db623e203df0',
            '1cd2217d7df8f2e4de76f8a890174cced33d551cffb58d42f6d6f7f7a6d1c654'})
        self.assertTrue(all(file['folder'] == 'loras' and len(file['revision']) == 40 for file in style))
        self.assertEqual(packages['sam31']['files'], [packages['openjutsu_h3']['files'][4]])
        self.assertEqual(sum(file['size_bytes'] for file in packages['sam31']['files']), 1745546848)
        self.assertEqual({f['folder'] for f in packages['wan22_pose']['files']}, {'detection'})
        self.assertEqual(packages['h3_birefnet']['files'][0]['folder'], 'background_removal')
        self.assertEqual(packages['h3_dmd_ref2va']['files'][0]['filename'], 'minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors')
        for old in ('fasth3_draft', 'h3_omniref', 'h3_plate_fill_legacy'):
            self.assertNotIn(old, packages)
        self.assertFalse(any('fasth3' in item['filename'].lower()
                             for pack in packages.values() for item in pack['files']))
        for key in ('h3_head', 'h3_reference_core', 'h3_first_last', 'h3_ripple', 'h3_plate_fill', 'h3_ripple_fill', 'openjutsu_h3'):
            turbo, full = ({f['filename'] for f in packages[k]['files']} for k in (key, key + '_full'))
            self.assertEqual(turbo - full, {'minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors'})
            self.assertFalse(full - turbo)
        self.assertEqual({f['filename'] for f in packages['h3_head_full']['files']},
                         {'minimax_h3_ref2va_pruned_int8_convrot.safetensors', 'minimax_h3_video_vae_fp16.safetensors',
                          'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', 'minimax_h3_audio_vae_fp32.safetensors',
                          'sam3.1_multiplex_fp16.safetensors'})
        h3core = packages['h3_reference_core']['files']
        self.assertEqual({f['filename'] for f in h3core}, {
            'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
            'minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors',
            'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
            'minimax_h3_video_vae_int8_convrot.safetensors',
            'minimax_h3_audio_vae_fp32.safetensors'})
        self.assertTrue(all(len(f['revision']) == 40 and len(f['sha256']) == 64 for f in h3core))
        self.assertEqual(packages['h3_first_last']['files'][0]['filename'], 'minimax_h3_fl2va_pruned_int8_convrot.safetensors')
        for key in ('openjutsu_h3', 'h3_first_last', 'h3_reference_core', 'h3_ripple', 'h3_plate_fill', 'h3_ripple_fill'):
            self.assertEqual(packages[key]['files'], packages[key + '_full']['files'] + [downloads.H3_VIDEO_TURBO])
            self.assertNotIn(downloads.H3_VIDEO_TURBO, packages[key + '_full']['files'])
        self.assertEqual(packages['ltx25_text_int8']['files'][0]['filename'], 'gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors')
        self.assertTrue(packages['ltx25_clean_plate']['gated'])
        self.assertEqual({f['filename'] for f in packages['h3_head_adapters']['files']}, {'camera_motion_h3_lora_v1_1000_pruned.safetensors'})
        taomate=packages['h3_taomate']['files'][0]
        self.assertEqual(taomate['filename'],'minimax_h3_taomate_3step_lora_avg_rank_19_bf16.safetensors')
        self.assertEqual(taomate['size_bytes'],181697688)
        self.assertEqual(taomate['sha256'],'de9663d974a884b477556748239c6f28239f7ca1825be270f98f023ff5dab6a7')
        qwen=packages['qwen2511']['files']
        self.assertEqual({f['folder'] for f in qwen},{'diffusion_models','text_encoders','vae','loras'})
        self.assertEqual(qwen[0]['size_bytes'],20499083824)
        self.assertEqual(qwen[0]['sha256'],'11b5af5ac601821d73930c84846c9a158e67177356daf927ce1c8d10f3963829')
        self.assertIn('does not state a licence',packages['qwen2511']['note'])
        qwen21=packages['qwen21']
        self.assertEqual({(f['folder'],f['filename']) for f in qwen21['files']}, {
            ('diffusion_models','qwen_image_2.1_int8_convrot.safetensors'),
            ('text_encoders','qwen3vl_8b_int8_convrot.safetensors'),
            ('vae','qwen_image_2.1_vae_bf16.safetensors')})
        self.assertTrue(all(f['repo']=='Comfy-Org/Qwen-Image-2.1' and len(f['revision'])==40 and len(f['sha256'])==64 for f in qwen21['files']))
        self.assertIn('research licence',qwen21['note'])
        relight = packages['wan21_relight']['files']
        self.assertEqual(relight[0]['filename'], 'wan_2.1_idv2v_int8_convrot.safetensors')
        self.assertEqual(relight[1:4], packages['wan_animate_2']['files'][1:])
        self.assertEqual(relight[-1]['filename'], 'lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors')
        for name in ('flux2_klein_start', 'ltx25_full_vae', 'ltx25_refine', 'ltx25_sdr_hdr', 'ltx25_text_encoder', 'ltx25_outpaint', 'ltx25_in_outpaint', 'ltx_control', 'ltx25_layout', 'h3_int8_vae', 'h3_control', 'h3_crossview', 'wan22_animate_core', 'wan22_pose', 'h3_birefnet', 'h3_head_acceleration', 'h3_head_adapters', 'h3_dmd_ref2va', 'wan21_relight', 'h3_first_last', 'ltx25_text_int8', 'ltx25_clean_plate'):
            for f in packages[name]['files']:
                self.assertEqual(len(f['revision']), 40)
                self.assertEqual(len(f['sha256']), 64)
                self.assertGreater(f['size_bytes'], 0)

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.locations = {'diffusion_models': [self.directory.name]}
        data = b'test model bytes'
        self.data = data
        spec = downloads._file('diffusion_models', 'example.safetensors', 'author/model',
                               'a' * 40, 'example.safetensors', len(data),
                               hashlib.sha256(data).hexdigest())
        self.recipe = {'example': dict(name='Example', gated=False, license_url='', files=[spec])}

    def wait(self, manager, job):
        for _ in range(300):
            status = manager.status(job)
            if status['phase'] in ('done', 'cancelled', 'failed'):
                return status
            time.sleep(.01)
        self.fail('Download did not finish')

    def test_allowlisted_download_verifies_and_never_overwrites(self):
        with patch.dict(downloads.CATALOG, self.recipe, clear=True), \
             patch('requests.get', return_value=Response(self.data)) as get:
            plan = downloads.inspect('example', self.locations)
            self.assertEqual(plan['remaining_bytes'], len(self.data))
            manager = downloads.DownloadManager(self.locations)
            status = self.wait(manager, manager.start('example'))
            self.assertEqual(status['phase'], 'done')
            self.assertEqual(status['done_bytes'], len(self.data))
            path = Path(self.directory.name) / 'example.safetensors'
            self.assertEqual(path.read_bytes(), self.data)
            self.assertEqual(downloads.inspect('example', self.locations)['remaining_bytes'], 0)
            self.assertEqual(self.wait(manager, manager.start('example'))['phase'], 'done')
            self.assertEqual(get.call_count, 1)
            with self.assertRaises(ValueError): downloads.inspect('https://example.com/model', self.locations)

    def test_bad_hash_does_not_publish_partial_model(self):
        with patch.dict(downloads.CATALOG, self.recipe, clear=True), \
             patch('requests.get', return_value=Response(b'wrong model bytes')):
            manager = downloads.DownloadManager(self.locations)
            self.assertEqual(self.wait(manager, manager.start('example'))['phase'], 'failed')
            self.assertFalse((Path(self.directory.name) / 'example.safetensors').exists())
            self.assertEqual(list(Path(self.directory.name).iterdir()), [])

    def test_cancel_after_last_network_chunk_does_not_install_file(self):
        sent = threading.Event()
        release = threading.Event()
        class PausedResponse(Response):
            def iter_content(self, chunk_size):
                yield self.data
                sent.set()
                if not release.wait(5): raise RuntimeError('test timed out')
        with patch.dict(downloads.CATALOG, self.recipe, clear=True), \
             patch('requests.get', return_value=PausedResponse(self.data)):
            manager = downloads.DownloadManager(self.locations)
            job = manager.start('example')
            try:
                self.assertTrue(sent.wait(5))
                active = manager.active()
                self.assertEqual(active['id'], job)
                self.assertEqual(active['model_id'], 'example')
                self.assertNotIn('cancel', active)
                manager.cancel(job)
            finally:
                release.set()
            self.assertEqual(self.wait(manager, job)['phase'], 'cancelled')
            self.assertIsNone(manager.active())
            self.assertFalse((Path(self.directory.name) / 'example.safetensors').exists())
            self.assertEqual(list(Path(self.directory.name).iterdir()), [])

    def test_complete_copy_in_later_model_root_is_preferred(self):
        with tempfile.TemporaryDirectory() as second, patch.dict(downloads.CATALOG, self.recipe, clear=True):
            broken = Path(self.directory.name) / 'example.safetensors'
            complete = Path(second) / 'example.safetensors'
            broken.write_bytes(b'partial')
            complete.write_bytes(self.data)
            plan = downloads.inspect('example', {'diffusion_models': [self.directory.name, second]})
            self.assertTrue(plan['files'][0]['installed'])
            self.assertFalse(plan['files'][0]['incomplete'])
            self.assertEqual(plan['files'][0]['destination'], str(complete))
            self.assertEqual(plan['remaining_bytes'], 0)

    def test_nested_model_is_published_inside_its_allowed_model_root(self):
        relative = str(Path('WAN') / 'example.safetensors')
        item = downloads._file('diffusion_models', relative, 'author/model', 'a' * 40,
                               'remote.safetensors', len(self.data), hashlib.sha256(self.data).hexdigest())
        recipe = {'nested': dict(name='Nested', gated=False, license_url='', files=[item])}
        with patch.dict(downloads.CATALOG, recipe, clear=True), patch('requests.get', return_value=Response(self.data)):
            manager = downloads.DownloadManager(self.locations)
            status = self.wait(manager, manager.start('nested'))
            self.assertEqual(status['phase'], 'done', status)
            expected = Path(self.directory.name) / 'WAN' / 'example.safetensors'
            self.assertEqual(expected.read_bytes(), self.data)
            self.assertEqual(downloads.inspect('nested', self.locations)['remaining_bytes'], 0)

    def test_hardlink_unavailable_uses_atomic_noreplace_rename(self):
        with patch.dict(downloads.CATALOG, self.recipe, clear=True), \
             patch('requests.get', return_value=Response(self.data)), \
             patch.object(downloads.os, 'link', side_effect=OSError('hard links unavailable')):
            manager = downloads.DownloadManager(self.locations)
            status = self.wait(manager, manager.start('example'))
            self.assertEqual(status['phase'], 'done', status)
            self.assertEqual((Path(self.directory.name) / 'example.safetensors').read_bytes(), self.data)
            self.assertEqual(len(list(Path(self.directory.name).iterdir())), 1)

    def test_noreplace_race_never_clobbers_destination(self):
        source = Path(self.directory.name) / '.complete'
        dest = Path(self.directory.name) / 'existing.safetensors'
        source.write_bytes(self.data)
        dest.write_bytes(b'existing')
        with patch.object(downloads.os, 'link', side_effect=OSError('hard links unavailable')):
            with self.assertRaises(OSError):
                downloads._publish_verified(source, dest)
        self.assertEqual(dest.read_bytes(), b'existing')
        self.assertEqual(source.read_bytes(), self.data)

    def test_incomplete_existing_file_is_not_installed_or_overwritten(self):
        path = Path(self.directory.name) / 'example.safetensors'
        path.write_bytes(b'incomplete')
        with patch.dict(downloads.CATALOG, self.recipe, clear=True), patch('requests.get') as get:
            result = downloads.inspect('example', self.locations)
            self.assertFalse(result['files'][0]['installed'])
            self.assertTrue(result['files'][0]['incomplete'])
            with self.assertRaisesRegex(ValueError, 'differs from this download'):
                downloads.DownloadManager(self.locations).start('example')
            self.assertEqual(path.read_bytes(), b'incomplete')
            get.assert_not_called()

    def test_unsupported_filesystem_fails_before_download(self):
        with patch.dict(downloads.CATALOG, self.recipe, clear=True), \
             patch('requests.get') as get, \
             patch.object(downloads.os, 'link', side_effect=OSError('hard links unavailable')), \
             patch.object(downloads, '_rename_noreplace', side_effect=OSError('unsupported')):
            manager = downloads.DownloadManager(self.locations)
            result = self.wait(manager, manager.start('example'))
            self.assertEqual(result['phase'], 'failed')
            self.assertIn('atomic installation', result['error'])
            self.assertEqual(list(Path(self.directory.name).iterdir()), [])
            get.assert_not_called()


if __name__ == '__main__': unittest.main()
