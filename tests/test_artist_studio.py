"""Shared-engine contract checks; no GPU, network or paid submissions."""
import copy
import importlib
import json
import sys
import tempfile
import types
import unittest
from fractions import Fraction
from pathlib import Path
from unittest.mock import patch

import v2_bootstrap
import torch

NAME = 'ComfyUI_zura_nodes.artist_studio'
package = types.ModuleType(NAME)
package.__path__ = [str(v2_bootstrap.ROOT / 'artist_studio')]
sys.modules[NAME] = package
studio = importlib.import_module(NAME + '.studio')
wan = importlib.import_module(NAME + '.wan')
h3 = importlib.import_module(NAME + '.h3')
wan_speech = importlib.import_module(NAME + '.wan_speech')
adapters = importlib.import_module('ComfyUI_zura_nodes.wan_artist')


class SharedEngineTests(unittest.TestCase):
    def test_main_ltx_hdr_output_is_explicit_and_never_applied_to_h3_or_wan(self):
        for output in ('sdr', 'hlg_video', 'hlg_and_exr', 'acescg_exr'):
            c = studio.clean_config({'engine': 'local', 'workflow_mode': 'motion', 'ltx_output': output})
            self.assertEqual(c['ltx_output'], output)
        for engine, mode in (('h3', 'swap'), ('h3', 'camera'), ('h3', 'relight'), ('wan', 'swap'), ('wan2', 'motion')):
            c = studio.clean_config({'engine': engine, 'workflow_mode': mode, 'ltx_output': 'hlg_video'})
            self.assertEqual(c['ltx_output'], 'sdr')
        with self.assertRaises(ValueError):
            studio.clean_config({'ltx_output': 'tag-sdr-as-hdr'})

    def test_paintout_handoff_only_resolves_valid_uploaded_videos(self):
        store = types.SimpleNamespace(load=lambda identity: {'id': identity, 'asset_kind': 'video'})
        self.assertEqual(studio.paintout_asset_path(store, 'asset', lambda asset: '/verified/video.mp4'), '/verified/video.mp4')
        store.load = lambda identity: {'asset_kind': 'image'}
        with self.assertRaisesRegex(ValueError, 'uploaded video'):
            studio.paintout_asset_path(store, 'asset', lambda asset: '/wrong.png')
        store.load = lambda identity: {'asset_kind': 'video'}
        with self.assertRaisesRegex(ValueError, 'changed'):
            studio.paintout_asset_path(store, 'asset', lambda asset: (_ for _ in ()).throw(ValueError('changed')))

    def test_hdr_paintout_handoff_validates_detected_colour(self):
        describe = lambda path: {'kind':'video', 'transfer':'arib-std-b67', 'primaries':'bt2020'}
        media = lambda path: {'path':path, 'kind':'video'}
        info = studio.paintout_hdr_asset_info('/source.mov', 'auto', describe, lambda details, space:'hlg_rec2020', media)
        self.assertEqual(info['colour_space'], 'hlg_rec2020')
        with self.assertRaisesRegex(ValueError, 'not identified as HDR'):
            studio.paintout_hdr_asset_info('/sdr.mov', 'auto', describe, lambda details, space:'rec709_oetf', media)
        with self.assertRaisesRegex(ValueError, 'Choose HLG'):
            studio.paintout_hdr_asset_info('/source.mov', 'srgb_display', describe, lambda details, space:space, media)
        info = studio.paintout_hdr_asset_info('/p3.mov', 'auto', describe, lambda details, space:'pq_display_p3', media)
        self.assertEqual(info['colour_space'], 'auto')

    def test_ripple_uploaded_source_accepts_verified_sdr_without_weakening_hdr_handoff(self):
        asset = {'asset_kind': 'video'}
        store = types.SimpleNamespace(load=lambda identity: asset)
        seen = []
        def probe(path):
            seen.append(path)
            return {'path': path, 'resolved_colour': 'srgb_display', 'frames': 85, 'fps': 30}
        info = studio.ripple_uploaded_source_info(store, 'one', lambda entry: '/verified/sdr.mp4', probe)
        self.assertEqual(info['frames'], 85)
        self.assertEqual(info['resolved_colour'], 'srgb_display')
        self.assertEqual(seen, ['/verified/sdr.mp4'])
        asset['asset_kind'] = 'image'
        with self.assertRaisesRegex(ValueError, 'uploaded video'):
            studio.ripple_uploaded_source_info(store, 'one', lambda entry: '/bad.png', probe)
        self.assertEqual(seen, ['/verified/sdr.mp4'])
        asset['asset_kind'] = 'video'
        with self.assertRaisesRegex(ValueError, 'changed'):
            studio.ripple_uploaded_source_info(store, 'one', lambda entry: (_ for _ in ()).throw(ValueError('changed')), probe)
        self.assertEqual(seen, ['/verified/sdr.mp4'])

    def test_opening_resolution_accepts_larger_images_with_pixel_budget(self):
        config = studio.clean_config({'opening_width': 2304, 'opening_height': 1280})
        self.assertEqual((config['opening_width'], config['opening_height']), (2304, 1280))
        config = studio.clean_config({'opening_width': 3840, 'opening_height': 2160})
        self.assertEqual((config['opening_width'], config['opening_height']), (3840, 2160))
        with self.assertRaisesRegex(ValueError, 'pixel limit'):
            studio.clean_config({'opening_width': 4096, 'opening_height': 4096})
        config = studio.clean_config({'opening_model': 'ph3', 'opening_width': 4096, 'opening_height': 4096})
        self.assertEqual((config['opening_width'], config['opening_height']), (4096, 4096))
        with self.assertRaisesRegex(ValueError, 'multiples of 32'):
            studio.clean_config({'opening_model': 'qwen21', 'opening_width': 2320, 'opening_height': 1280})

    def project(self):
        config = studio.clean_config({'engine': 'wan', 'duration': 3, 'resolution': 1280})
        return {'id': 'a' * 32, 'source': {'sha': 'source', 'file': 'source.mp4'}, 'character': {'sha': 'character', 'file': 'character.png'},
            'config': config, 'review': 'shot_' + 'a' * 16, 'opening_key': 'look', 'opening_approval': 'look',
            'opening_input': {'sha': 'look', 'file': 'opening.png'}, 'phase': 'opening', 'actions': []}

    def test_save_recreates_missing_project_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = studio.Store(tmp)
            store.root.rmdir()
            record = {'id': 'a' * 32, 'kind': 'asset'}
            store.save(record)
            self.assertEqual(store.load(record['id'])['kind'], 'asset')

    def test_engine_and_output_changes_preserve_review_and_look(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = studio.Store(tmp)
            controller = studio.Studio.__new__(studio.Studio)
            controller.store = store
            controller.collect = lambda p: p
            p = self.project()
            p['approval'] = studio.prep_key(p)
            p['prepared_key'] = p['approval']
            before = (p['review'], p['approval'], copy.deepcopy(p['opening_input']))
            for engine in ('local', 'h3', 'wan', 'seedance', 'wan'):
                controller.configure(p, {**p['config'], 'engine': engine, 'resolution': 1920})
                self.assertEqual((p['review'], p['approval'], p['opening_input']), before)
            controller.configure(p, {**p['config'], 'duration': 2})
            self.assertIsNone(p['review'], 'Changing the selected interval requires a new review')

    def test_ltx_delivery_format_preserves_review_and_starting_image(self):
        with tempfile.TemporaryDirectory() as tmp:
            controller = studio.Studio.__new__(studio.Studio)
            controller.store = studio.Store(tmp)
            controller.collect = lambda p: p
            p = self.project()
            p['config'] = studio.clean_config({**p['config'], 'engine': 'local', 'workflow_mode': 'motion'})
            p['approval'] = p['prepared_key'] = studio.prep_key(p)
            before = (p['review'], p['approval'], copy.deepcopy(p['opening_input']))
            for output in ('hlg_video', 'hlg_and_exr', 'acescg_exr', 'sdr'):
                controller.configure(p, {**p['config'], 'ltx_output': output})
                self.assertEqual((p['review'], p['approval'], p['opening_input']), before,
                                 'Delivery format must not invalidate the selected mask or starting image')

    def test_camera_resolution_persists_and_invalidates_stale_still(self):
        with tempfile.TemporaryDirectory() as tmp:
            controller = studio.Studio.__new__(studio.Studio)
            controller.store = studio.Store(tmp)
            controller.collect = lambda p: p
            p = self.project()
            p['config'] = studio.clean_config({'engine': 'h3', 'workflow_mode': 'camera',
                'camera_width': 768, 'camera_height': 448})
            p['opening_approval'] = p['opening_key']
            controller.configure(p, {**p['config'], 'camera_width': 448, 'camera_height': 768,
                                     'camera_shape': 'custom', 'camera_megapixels': .35})
            self.assertEqual((p['config']['camera_width'], p['config']['camera_height']), (448, 768))
            self.assertEqual(p['config']['camera_shape'], 'custom')
            self.assertIsNone(p['opening_input'], 'The prior still has different framing')
            self.assertIsNone(p['opening_approval'])
            saved = controller.store.load(p['id'])
            self.assertEqual((saved['config']['camera_width'], saved['config']['camera_height']), (448, 768))

    def test_finished_frame_config_validates_numbers_and_routes(self):
        for engine in ("local", "h3"):
            config = studio.clean_config({"engine": engine, "workflow_mode": "motion", "finished_frame_position": "frame", "finished_frame_number": 49})
            self.assertEqual(config["finished_frame_number"], 49)
        for number in (True, 0, -1, 2.5, float("inf"), "bad"):
            with self.subTest(number=number), self.assertRaises(ValueError):
                studio.clean_config({"finished_frame_number": number})
        for engine in ("wan", "seedance"):
            with self.assertRaisesRegex(ValueError, "Timed finished-frame"):
                studio.clean_config({"engine": engine, "finished_frame_position": "last"})

    def test_finished_frame_change_invalidates_cached_conditioning(self):
        with tempfile.TemporaryDirectory() as tmp:
            controller = studio.Studio.__new__(studio.Studio)
            controller.store = studio.Store(tmp)
            controller.collect = lambda p: p
            p = self.project()
            p["config"] = studio.clean_config({"engine": "local", "workflow_mode": "motion"})
            p["approval"] = studio.prep_key(p)
            p["prepared_key"] = p["approval"]
            p["ltx25_run"] = {"stale": True}
            opening = copy.deepcopy(p["opening_input"])
            controller.configure(p, {**p["config"], "finished_frame_position": "last"})
            self.assertEqual(p["opening_input"], opening)
            self.assertIsNone(p["opening_approval"])
            self.assertNotIn("ltx25_run", p)

    def test_old_resolution_migrates(self):
        self.assertEqual(studio.clean_config({'render_size': 1920})['resolution'], 1920)
        self.assertEqual(studio.clean_config({'size': 768})['resolution'], 768)
        self.assertEqual(studio.clean_config({'size': 512, 'resolution': 1280})['size'], 512)

    def test_workflow_modes_migrate_legacy_settings_and_only_viewport_enables_layout_route(self):
        motion = studio.clean_config({'edit_area': 'scene'})
        swap = studio.clean_config({'edit_area': 'mask'})
        viewport = studio.clean_config({'workflow_mode': 'viewport'})
        self.assertEqual(motion['workflow_mode'], 'motion')
        self.assertFalse(motion['viewport_render'])
        self.assertEqual(swap['workflow_mode'], 'swap')
        self.assertTrue(viewport['viewport_render'])
        self.assertNotIn('viewport_guide', viewport)
        self.assertEqual(viewport['edit_area'], 'scene')
        self.assertTrue(studio._viewport_project({'config': viewport})['viewport_render'])
        self.assertNotIn('viewport_guide', studio.clean_config(
            {'workflow_mode': 'viewport', 'viewport_guide': 'depth'}))

    def test_scene_opening_replaces_reference_identity_without_changing_masked_design(self):
        p = self.project()
        p['config'] = studio.clean_config({**p['config'], 'engine': 'local',
            'workflow_mode': 'motion', 'prompt': 'Warm evening light.'})
        with patch.object(studio, 'assert_approved'), patch.object(studio, 'check_asset'):
            scene = studio.build_graph(p, 'design', use_cache=False)
            p['config'] = studio.clean_config({**p['config'], 'workflow_mode': 'swap'})
            masked = studio.build_graph(p, 'design', use_cache=False)
        prompt = scene['127']['inputs']['value']
        self.assertIn('If the second image shows a character, replace the visible performer in the first image with that character', prompt)
        for required in ('face identity', 'hairstyle', 'hat or headwear', 'clothing and accessories',
                         "do not retain the first performer's face or clothing", 'same body pose',
                         'head angle', 'camera framing', 'ground plane', 'foot contact',
                         'any environment shown in the second image', "first image's geometry",
                         'For a character sheet, select one coherent identity and outfit',
                         'If the second image shows only an environment',
                         "without inventing a reference character or changing the performer's identity and outfit",
                         'without a reference sheet or duplicate character'):
            self.assertIn(required, prompt)
        self.assertIn('Additional appearance direction: Warm evening light.', prompt)
        self.assertEqual(scene['121']['inputs']['image'], 'character.png')
        self.assertNotIn('any environment shown in the second image', masked['127']['inputs']['value'])
        self.assertIn('zura_look_mask', masked)
        self.assertNotIn('zura_look_mask', scene)

    def test_new_optional_defaults_do_not_reset_finished_legacy_shot(self):
        p = self.project()
        p['phase'] = 'done'
        for key in ('audio_id', 'audio_start', 'length_mode'):
            p['config'].pop(key)
        with tempfile.TemporaryDirectory() as tmp:
            controller = studio.Studio.__new__(studio.Studio)
            controller.store = studio.Store(tmp)
            controller.collect = lambda p: p
            controller.configure(p, dict(p['config']))
        self.assertEqual(p['phase'], 'done')

    def test_h3_uses_selected_resolution_and_full_interval(self):
        p = self.project()
        p['config'] = studio.clean_config({**p['config'], 'engine': 'h3', 'quality': 'detailed'})
        package.verify_review = lambda value: (None, {'clip': {'frames': 72}})
        with patch.object(studio, 'assert_approved'), patch.object(studio, 'check_asset'), \
                patch.object(h3, 'cache_key', return_value='b' * 64), tempfile.TemporaryDirectory() as tmp, \
                patch.object(h3, 'cache_path', return_value=Path(tmp) / 'missing.pt'):
            graph = h3.build_h3_graph(p)
            self.assertEqual(graph['h3_shot']['inputs']['render_long_edge'], 1280)
            self.assertEqual(graph['h3_shot']['inputs']['preview_seconds'], 0)
            self.assertEqual(graph['h3_schedule']['inputs']['steps'], 10)
            self.assertEqual(graph['h3_sampler']['inputs']['sampler_name'], 'euler')
            self.assertEqual(graph['h3_inpaint']['inputs']['strength'], 1.0)
            self.assertEqual(graph['h3_inpaint']['inputs']['control_video'], ['h3_depth_size',0])
            self.assertEqual(graph['h3_model']['inputs']['unet_name'], 'minimax_h3_ref2va_pruned_int8_convrot.safetensors')
            self.assertEqual(graph['turbo']['inputs']['lora_name'], 'minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors')
            self.assertEqual(graph['h3_inpaint']['inputs']['model'], ['turbo', 0])
            self.assertNotIn('h3_sparse', graph)
            p['config']['h3_steps'] = 15
            custom = h3.build_h3_graph(p)
            self.assertEqual(custom['h3_schedule']['inputs']['steps'], 15)
            p['config']['h3_steps'] = 40
            full = h3.build_h3_graph(p)
            self.assertEqual(full['h3_schedule']['inputs']['steps'], 40)
            self.assertNotIn('turbo', full)
            self.assertEqual(full['h3_inpaint']['inputs']['model'], ['h3_shift', 0])
            self.assertNotIn('ref_videos.ref_video_0',graph['h3_references']['inputs'])
            self.assertEqual(graph['h3_references']['inputs']['ref_audios.ref_audio_0'],['h3_pad',2])

    def test_h3_short_take_keeps_full_model_context_and_original_delivery_length(self):
        images = torch.rand(48, 32, 32, 3)
        masks = torch.ones_like(images)
        audio = {'waveform':torch.ones(1, 1, 48000), 'sample_rate':24000}
        video = types.SimpleNamespace(get_components=lambda:types.SimpleNamespace(images=images, audio=audio, frame_rate=24))
        mask = types.SimpleNamespace(get_components=lambda:types.SimpleNamespace(images=masks, frame_rate=24))
        padded, _, track, _, _, context, delivery = h3.GenjH3FramePad().pad(video, mask)
        self.assertEqual((context, delivery), (124,48))
        self.assertTrue(torch.equal(padded[:48], images))
        self.assertTrue(torch.equal(padded[-1], images[-1]))
        self.assertEqual(track['waveform'].shape[-1], 48000, 'Model context must not extend the artist audio take')

    def test_h3_voice_changes_invalidate_encoded_reference_cache(self):
        import folder_paths
        p = self.project()
        p['audio'] = {'file':'speech.wav','sha':'first-voice'}
        with patch.object(folder_paths, 'get_full_path', return_value=str(Path(__file__))):
            before = h3.cache_key(p)
            p['audio']['sha'] = 'different-voice'
            self.assertNotEqual(before, h3.cache_key(p))
            p['audio']['sha'] = 'first-voice'
            p['config']['audio_start'] = 1.0
            self.assertNotEqual(before, h3.cache_key(p))
            p['config']['audio_start'] = 0
            p['config']['lip_sync'] = True
            self.assertNotEqual(before, h3.cache_key(p))

    def test_h3_replacement_speech_stays_locked_after_loading_reference_cache(self):
        p = self.project()
        p['audio'] = {'file':'speech.wav', 'sha':'speech'}
        p['config'].update(engine='h3', audio_id='b'*32, lip_sync=True)
        package.verify_review = lambda _: (None, {'clip': {'frames':72}})
        with patch.object(studio,'assert_approved'), patch.object(studio,'check_asset'), \
                patch.object(h3,'cache_key',return_value='c'*64), tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'references.pt'
            with patch.object(h3,'cache_path',return_value=path):
                graph = h3.build_h3_graph(p)
                self.assertEqual(graph['h3_sample']['inputs']['latent_image'], ['h3_locked_audio',0])
                self.assertEqual(graph['h3_locked_audio']['inputs']['audio'], ['h3_pad',2])
                self.assertEqual(graph['h3_locked_audio']['inputs']['latent'], ['h3_preserve_background',0])
                self.assertEqual(graph['h3_preserve_background']['inputs']['latent'], ['h3_references',1])
                picture = torch.zeros(1, 24, 1, 2, 2)
                track = torch.zeros(1, 32, 2, 8)
                torch.save({'version': 1,
                    'positive': [[torch.zeros(1, 2, 5120), {
                        'minimax_refs': [
                            {'kind': 'image', 'latent': picture},
                            {'kind': 'audio', 'audio_latent': track}],
                        'minimax_keyframes': [{'resolved_frame_index': 0, 'latent': picture}]}]],
                    'latent': {'samples': {'genj_h3_nested_tensors': [
                        torch.zeros(1, 24, 37, 2, 2), torch.zeros(1, 32, 2, 207)]}}}, path)
                graph = h3.build_h3_graph(p)
                self.assertEqual(graph['h3_sample']['inputs']['latent_image'], ['h3_locked_audio',0])
                self.assertEqual(graph['h3_locked_audio']['inputs']['latent'], ['h3_preserve_background',0])
                self.assertEqual(graph['h3_preserve_background']['inputs']['latent'], ['h3_cached',1])
                self.assertNotIn('h3_references', graph)
                p['config']['lip_sync'] = False
                graph = h3.build_h3_graph(p)
                self.assertEqual(graph['h3_locked_audio']['inputs']['latent'], ['h3_preserve_background',0])
                p.pop('audio')
                p['config']['lip_sync'] = True
                graph = h3.build_h3_graph(p)
                self.assertEqual(graph['h3_locked_audio']['inputs']['audio'], ['h3_pad',2])
                preserved = h3.build_h3_graph(p, preserve_background=True)
                self.assertEqual(preserved['h3_source_latent']['inputs']['pixels'], ['h3_pad',0])
                self.assertEqual(preserved['h3_preserve_background']['inputs']['latent'], ['h3_cached',1])
                self.assertEqual(preserved['h3_locked_audio']['inputs']['latent'], ['h3_preserve_background',0])
                unmasked = h3.build_h3_graph(p, preserve_background=False)
                self.assertEqual(unmasked['h3_locked_audio']['inputs']['latent'], ['h3_cached',1])
                self.assertNotIn('h3_preserve_background', unmasked)

    def test_native_h3_and_ltx_speech_do_not_overwrite_faces_by_default(self):
        p = self.project()
        p['audio'] = {'file':'speech.wav','sha':'speech'}
        p['config'].update(audio_id='b'*32, lip_sync=True)
        package.verify_review = lambda _: (None, {'clip': {'frames':48}})
        with patch.object(studio,'assert_approved'), patch.object(studio,'check_asset'), \
                patch.object(h3,'cache_key',return_value='c'*64), \
                patch.object(studio,'text_cache_info',return_value=('cache',{})):
            for engine, stage in [('h3','h3'),('local','background'),('local','restyle')]:
                p['config']['engine'] = engine
                graph = studio.build_graph(p, stage, use_cache=False)
                self.assertNotIn('zura_speech_0video',graph)
                if engine=='h3':
                    self.assertEqual(graph['h3_speech']['inputs']['audio'],['h3_pad',2])
                    self.assertIn('replacement dialogue',graph['h3_prompt']['inputs']['value'])
                else:
                    self.assertEqual(graph['zura_av_coupling']['inputs']['modality_scale'],1.0)
                    prompt = graph['5404' if stage=='background' else '5508']['inputs']['value']
                    self.assertIn('replacement dialogue',prompt)
                    self.assertNotIn('expression and lip movements',prompt)
                p['config']['refine_lips'] = True
                self.assertIn('zura_speech_0video',studio.build_graph(p,stage,use_cache=False))
                p['config']['refine_lips'] = False

    def test_wan_native_preparation_and_model_stack(self):
        p = self.project()
        import folder_paths
        with patch.object(studio, 'assert_approved'), patch.object(studio, 'check_asset'), \
                patch.object(wan, 'cache_key', return_value='a' * 64), tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'cache.pt'
            review = Path(tmp) / 'genj' / 'reviews' / p['review']
            review.mkdir(parents=True)
            manifest = {'clip': {'frames': 72, 'fps': 24, 'source_hash': p['source']['sha']},
                        'files': {'mask.mp4': 'approved-mask'}}
            (review / 'review.json').write_text(json.dumps(manifest), encoding='utf-8')
            with patch.object(wan, 'cache_path', return_value=path), \
                    patch.object(folder_paths, 'get_output_directory', return_value=tmp, create=True), \
                    patch.object(package, 'verify_review', return_value=(review, manifest)):
                graph = wan.build_wan_graph(p)
                self.assertIn('wan_save', graph)
                self.assertEqual(graph['wan_save']['class_type'], 'ZuraWanSavePreparationPart')
                self.assertEqual(graph['wan_frames']['inputs']['frame_count'], 72)
                self.assertFalse(any(n['class_type'] == 'UNETLoader' for n in graph.values()))
                self.assertEqual(graph['wan_shot']['inputs']['render_long_edge'], 1280)
                self.assertEqual(graph['wan_shot']['inputs']['preview_seconds'], 0)
                self.assertEqual(graph['wan_save']['inputs']['pose'], ['wan_pose_draw', 0])
                self.assertEqual(graph['wan_save']['inputs']['mask'], ['wan_block_mask', 0])
                self.assertEqual(graph['wan_character_crop']['inputs']['mask'], ['wan_character_mask_size', 0])
                self.assertEqual(graph['wan_character_mask_size']['inputs']['resize_type.match'], ['wan_character', 0])
                path.touch()
                fast = wan.build_wan_graph(p)
                p['config']['quality'] = 'detailed'
                detailed = wan.build_wan_graph(p)
                self.assertEqual(fast['wan_render']['inputs']['steps'], 6)
                self.assertEqual(detailed['wan_render']['inputs']['steps'], 40)
                self.assertIn('wan_turbo', fast)
                self.assertNotIn('wan_turbo', detailed)
                self.assertEqual(fast['wan_shift']['inputs']['shift'], 8)
                self.assertEqual(fast['wan_render']['inputs']['reference_image'], ['wan_opening_size', 0])
                self.assertEqual(fast['wan_opening_size']['inputs']['crop'], 'disabled')
                self.assertEqual(fast['wan_render']['inputs']['vision_reference'], ['wan_cached', 1])
                self.assertEqual(fast['wan_render']['inputs']['chunk_frames'], 81)
                self.assertEqual(fast['wan_render']['inputs']['join_mode'], 'Native continuation')

    def test_wan_loads_native_speech_performance_before_rendering(self):
        p = self.project()
        p['audio'] = {'file':'speech.wav', 'sha':'speech'}
        p['config'].update(audio_id='b'*32, lip_sync=True)
        with patch.object(studio, 'assert_approved'), patch.object(studio, 'check_asset'), \
                patch.object(wan, 'cache_key', return_value='a'*64), \
                patch.object(wan_speech, 'load_guide', return_value={'path': '/synthetic-guide.mp4',
                    'guide_key': 'b'*64, 'sha': 'c'*64,
                    'key_data': {'source': {'frames': 72}}}):
            graph = wan.build_wan_graph(p, use_cache=False)
            self.assertEqual(graph['wan_speech_video']['class_type'], 'VHS_LoadVideoFFmpegPath')
            self.assertEqual(graph['wan_speech_video']['inputs']['frame_load_cap'], 72)
            self.assertEqual(graph['wan_speech_video']['inputs']['format'], 'None')
            self.assertEqual(graph['wan_speech_face_detect']['inputs']['images'], ['wan_speech_video',0])
            self.assertEqual(graph['wan_cached']['inputs']['face'], ['wan_speech_face_detect',1])
            self.assertEqual(graph['wan_cached']['inputs']['pose'], ['wan_pose_draw',0])
            self.assertFalse(any(n['class_type']=='ZuraSpeechFaceGuide' for n in graph.values()))
            self.assertNotIn('zura_speech_0video', graph)
            self.assertEqual(graph['wan_render']['inputs']['prompt'], ['wan_direction',0])
            self.assertIn('resting closed mouth during silence', graph['wan_direction']['inputs']['value'])
            self.assertNotIn('action, expressions', graph['wan_direction']['inputs']['value'])
            p['config']['refine_lips'] = True
            refined = wan.build_wan_graph(p, use_cache=False)
            self.assertEqual(refined['wan_export']['inputs']['video'], ['zura_speech_0video',0])

    def test_ltx_speech_reaches_both_sampling_passes(self):
        p = self.project()
        p['config']['engine'] = 'local'
        package.text_cache_path = lambda key: Path('/nonexistent-zura-cache')
        with patch.object(studio, 'assert_approved'), patch.object(studio, 'check_asset'), \
                patch.object(studio, 'text_cache_info', return_value=('cache', {})):
            for stage, guiders, refs, concats in (
                    ('background', ('5410:4828', '5414:5209'), ('5409:5114', '5410:5013'), ('5409:5391', '5413:5396')),
                    ('restyle', ('5516:4828', '5517:4964'), ('9002:5012', '5549'), ('9002:4528', '5517:4969'))):
                graph = studio.build_graph(p, stage)
                self.assertFalse(any(node['class_type']=='GemmaAPITextEncode' for node in graph.values()))
                self.assertFalse(any('api_key' in node['inputs'] for node in graph.values()))
                self.assertEqual(graph['zura_av_coupling']['class_type'], 'LTXVModalityGuidance')
                self.assertEqual(graph['zura_fixed_audio_mask']['inputs']['value'], 0.0)
                self.assertFalse(any(node['class_type'] == 'LTXVSetAudioRefTokens' for node in graph.values()))
                for index, (guider, ref, concat) in enumerate(zip(guiders, refs, concats)):
                    self.assertEqual(graph[guider]['inputs']['positive'], [ref, 0])
                    self.assertEqual(graph[guider]['inputs']['negative'], [ref, 1])
                    self.assertEqual(graph[guider]['inputs']['model'], ['zura_av_coupling', 0])
                    frozen = 'zura_frozen_audio_' + str(index)
                    self.assertEqual(graph[concat]['inputs']['audio_latent'], [frozen, 0])
                    self.assertEqual(graph[frozen]['class_type'], 'SetLatentNoiseMask')
                    self.assertEqual(graph[frozen]['inputs']['mask'], ['zura_fixed_audio_mask', 0])
                first_audio = ['5409:5389', 0] if stage == 'background' else ['9002:3980', 0]
                self.assertEqual(graph['zura_frozen_audio_0']['inputs']['samples'], first_audio)
                if stage == 'restyle':
                    self.assertEqual(graph['9002:3980']['class_type'], 'VAEEncodeAudio')
                    self.assertEqual(graph['9002:3980']['inputs']['audio'], ['9006', 1])
                else:
                    for identity in ('5408:5379', '5408:5382'):
                        self.assertEqual(graph[identity]['class_type'], 'ThresholdMask')
                        self.assertEqual(graph[identity + '_grow']['class_type'], 'MaskFix+')
                        self.assertEqual(graph[identity + '_grow']['inputs']['blur'], 0)
                        self.assertEqual(graph[identity + '_kernel']['inputs']['expression'], '2*a+1')

    def test_fast_rectangular_mask_growth_matches_original_pooling(self):
        import numpy as np
        from scipy.ndimage import grey_dilation
        from torch.nn.functional import max_pool2d
        rng = np.random.default_rng(7)
        mask = rng.random((3, 13, 17)).astype('float32')
        mask[0] = 0
        mask[0, 0, 0] = 1
        mask[1, -1, -1] = .5
        for radius in (0, 1, 3, 15):
            expected = max_pool2d(torch.from_numpy(mask[:, None]), 2*radius+1,
                stride=1, padding=radius)[:, 0] > .5
            fast = np.stack([grey_dilation(frame, size=(2*radius+1, 2*radius+1)) for frame in mask]) > .5
            self.assertTrue(np.array_equal(fast, expected.numpy()))

    def test_review_frames_masks_and_safe_cache(self):
        images = torch.rand(48, 32, 16, 3)
        masks = torch.zeros(48, 16, 8, 3)
        masks[:, 4:12, 2:6] = 1
        source = {'images': images, 'audio': None, 'frame_rate': 24}
        mask_video = {'images': masks, 'audio': None, 'frame_rate': 24}
        frames, mask, w, h = adapters.ZuraWanReviewedFrames().unpack(source, mask_video)
        self.assertEqual((w, h), (16, 32))
        self.assertEqual(mask.shape, frames.shape[:3])
        self.assertTrue(set(mask.unique().tolist()) <= {0, 1})
        with tempfile.TemporaryDirectory() as tmp, patch.object(adapters, 'cache_path', return_value=Path(tmp) / 'cache.pt'):
            adapters.ZuraWanSavePreparation().save(frames, mask, frames, torch.rand(48, 8, 8, 3), images[:1], 'a' * 64, 'person')
            footage, reference, width, height = adapters.ZuraWanLoadPreparation().load('a' * 64)
            self.assertEqual((width, height), (16, 32))
            self.assertTrue(torch.equal(footage['character_mask'], mask))
            self.assertEqual(footage['replacement_area'], 'Whole character')
            self.assertEqual(reference.shape[0], 1)
        with self.assertRaises(ValueError):
            adapters.ZuraWanReviewedFrames().unpack(source, {**mask_video, 'images': masks[:47]})

    def test_ui_has_one_resolution_and_length_and_all_engines(self):
        text = (v2_bootstrap.ROOT / 'web/studio_core.js').read_text(encoding='utf8')
        self.assertEqual(text.count('id="gs-resolution"'), 1)
        self.assertEqual(text.count('id="gs-duration"'), 1)
        self.assertNotIn('id="gs-size"', text)
        self.assertNotIn('id="gs-render_size"', text)
        self.assertNotIn('first 2 seconds', text)
        for engine in ('local', 'h3', 'wan', 'seedance'):
            self.assertIn(f'value="{engine}"', text)
        self.assertIn('value="viewport"', text)
        self.assertIn('Viewport to final', text)
        self.assertIn('data-reference-role', text)

    def test_zura_routes_keep_legacy_projects_accessible(self):
        server = types.SimpleNamespace(routes=studio.web.RouteTableDef(),
            prompt_queue=types.SimpleNamespace(get_history=lambda **kwargs: {}))
        module = types.ModuleType('server')
        module.PromptServer = types.SimpleNamespace(instance=server)
        with patch.dict('os.environ', {'ZURA_HDR_LONG_PREVIEW': '1'}), patch.dict(sys.modules, {'server': module}), patch.object(studio, 'Studio'), \
                patch.object(studio.folder_paths, 'get_folder_paths', return_value=[], create=True), \
                patch.object(studio.folder_paths, 'get_user_directory', return_value=tempfile.gettempdir(), create=True):
            studio.register()
            routes = {(r.method, r.path) for r in server.routes}
            branded = {(method, path.replace('/zura/studio', '/genj/studio'))
                for method, path in routes if path.startswith('/zura/studio')}
            legacy = {(method, path) for method, path in routes if path.startswith('/genj/studio')}
            current_only={('POST','/genj/studio/image-layers/compose'),('POST','/genj/studio/image-export'),('GET','/genj/studio/reference-preview')}
            # Only the current Studio paths can prepare media or spend credits.
            for method, paths in {
                "GET": ("h3-cloud/{identity}", "director/cloud/config", "director/cloud/jobs/{identity}",
                        "image/shared/models", "partner/preview/{token}"),
                "POST": ("partner/probe", "image-layers/preflight", "h3-cloud/quote", "h3-cloud/{identity}/submit",
                         "h3-cloud/{identity}/cancel", "h3-cloud/{identity}/recover", "director/cloud/preflight",
                         "director/cloud/jobs/{identity}", "director/cloud/jobs/{identity}/cancel"),
            }.items():
                current_only.update((method, "/genj/studio/" + path) for path in paths)
            for route in ("director/shared", "image/shared", "plate/shared", "interpolation/shared",
                          "plate/private", "ripple/private"):
                prefix = f"/genj/studio/{route}/"
                current_only.update(("GET",prefix+part) for part in ("config","jobs/{identity}"))
                current_only.update(("POST",prefix+part) for part in (
                    "preflight","jobs/{identity}","jobs/{identity}/cancel","jobs/{identity}/recover"))
            self.assertTrue(current_only.isdisjoint(legacy))
            self.assertEqual(branded-current_only, legacy)
            self.assertTrue(current_only <= branded)
            self.assertGreaterEqual(len(branded), 14)
            self.assertIn(('GET', '/zura/studio/status'), routes)
            self.assertIn(('GET', '/zura/studio/output-settings'), routes)
            self.assertIn(('POST', '/zura/studio/projects/{identity}/wan-graph/plan'), routes)
            self.assertIn(('POST', '/zura/studio/projects/{identity}/opening'), routes)
            self.assertIn(('POST', '/zura/studio/hdr/source-info'), routes)
            self.assertIn(('POST', '/zura/studio/hdr/output/paintout'), routes)
            self.assertIn(('POST', '/zura/studio/hdr/jobs'), routes)
            route_count = len(server.routes)
            studio.register()
            self.assertEqual(len(server.routes), route_count, 'Reloading must not register duplicate routes')

    def test_reference_audio_reaches_preparation_and_invalidates_old_approval(self):
        p = self.project()
        before = studio.prep_key(p)
        p['audio'] = {'file': 'reference.wav', 'sha': 'speech'}
        p['config']['audio_start'] = 1.25
        self.assertNotEqual(studio.prep_key(p), before)
        with patch.object(studio, 'check_asset'):
            graph = studio.build_graph(p, 'prepare')
        self.assertEqual(graph['zura_reference_audio']['class_type'], 'LoadAudio')
        self.assertEqual(graph['3']['inputs']['audio'], ['zura_reference_audio', 0])
        self.assertEqual(graph['3']['inputs']['audio_start_seconds'], 1.25)
        for value in (float('nan'), -1, 86401):
            with self.assertRaises(ValueError):
                studio.clean_config({'audio_start': value})

    def test_graph_export_keeps_native_wan_preparation_editable(self):
        p = self.project()
        p['approval'] = studio.prep_key(p)
        p['opening_approval'] = None
        original = copy.deepcopy(p)
        from ComfyUI_zura_nodes.artist_studio import wan_parts
        def bounded(project, graph, key):
            self.assertEqual(graph['wan_save']['class_type'], 'ZuraWanSavePreparation')
            graph['wan_frames']['class_type'] = 'ZuraWanPreparationWindow'
            graph['wan_frames']['inputs'].update(clip_details=['wan_shot', 3], start_frame=0, frame_count=72)
            graph['wan_save']['class_type'] = 'ZuraWanSavePreparationPart'
            return graph
        with patch.object(studio, 'assert_approved'), patch.object(studio, 'check_asset'), \
                patch.object(wan, 'cache_key', return_value='a' * 64), \
                patch.object(wan, 'cache_path', return_value=Path('missing-wan-test-cache.pt')), \
                patch.object(wan_parts, 'prepare_next_part_graph', side_effect=bounded) as planner:
            graph, stage = studio.editable_graph(p, 'animate')
        self.assertEqual(stage, 'wan_prepare')
        planner.assert_called_once()
        self.assertEqual(p, original, 'Export must not approve or queue the saved project')
        self.assertIn('wan_pose_detect', graph)
        self.assertIn('wan_character_detect', graph)
        self.assertNotIn('wan_render', graph, 'Preparation and sampling are distinct queue jobs')
        self.assertEqual(graph['wan_save']['class_type'], 'ZuraWanSavePreparationPart')
        self.assertEqual(graph['wan_frames']['class_type'], 'ZuraWanPreparationWindow')
        self.assertNotIn('wan_cached', graph)
        self.assertEqual(graph['wan_frames']['inputs']['source'], ['wan_shot', 0])
        self.assertNotIn('zura_audio_selection', graph)

    def test_warm_wan_graph_exports_streamed_video_without_full_image_preparation(self):
        p = self.project()
        p['approval'] = studio.prep_key(p)
        original = copy.deepcopy(p)
        with patch.object(studio, 'assert_approved'), patch.object(studio, 'check_asset'), \
                patch.object(wan, 'cache_key', return_value='a' * 64), \
                patch.object(wan, 'cache_path', return_value=Path(__file__)):
            graph, stage = studio.editable_graph(p, 'animate')
        self.assertEqual(stage, 'wan')
        self.assertEqual(p, original)
        self.assertEqual(graph['wan_cached']['class_type'], 'ZuraWanLoadWindowPreparation')
        self.assertEqual(graph['wan_render']['class_type'], 'ZuraWan22StreamedSampler')
        self.assertEqual(graph['wan_export']['inputs']['video'], ['wan_render', 0])
        self.assertEqual(graph['wan_export']['inputs']['model_stride'], 4)
        self.assertFalse({'ZuraWanReviewedFrames', 'ZuraWanPackPreparation',
                          'ZuraWan22LoopedChunksSampler'} & {n['class_type'] for n in graph.values()})

    def test_wan_graph_labels_cpu_merge_as_separate_stage(self):
        p = self.project()
        p['approval'] = studio.prep_key(p)
        graph = {'finish': {'class_type': 'ZuraWanMergePreparation', 'inputs': {}}}
        with patch.object(studio, 'build_graph', return_value=graph) as builder:
            exported, stage = studio.editable_graph(p, 'animate')
        self.assertEqual(stage, 'wan_merge')
        self.assertEqual(exported, graph)
        self.assertTrue(builder.call_args.kwargs['use_cache'])

    def test_graph_export_does_not_freeze_h3_prompt_in_cache(self):
        p = self.project()
        p['config']['engine'] = 'h3'
        p['approval'] = studio.prep_key(p)
        p['audio'] = {'file': 'speech.wav', 'sha': 'speech'}
        package.verify_review = lambda value: (None, {'clip': {'frames': 72}})
        with patch.object(studio, 'assert_approved'), patch.object(studio, 'check_asset'), \
                patch.object(h3, 'cache_key', return_value='b' * 64), \
                patch.object(h3, 'cache_path', return_value=Path(__file__)):
            graph, stage = studio.editable_graph(p, 'animate')
        self.assertEqual(stage, 'h3')
        self.assertIn('h3_references', graph)
        self.assertNotIn('h3_cached', graph)
        self.assertEqual(graph['h3_pad']['inputs']['source'], ['zura_audio_selection', 0])
        self.assertEqual(graph['zura_audio_selection']['inputs']['audio'], ['zura_reference_audio', 0])

    def test_original_clip_length_uses_native_full_source_selection(self):
        p = self.project()
        previous = studio.prep_key(p)
        p['config'] = studio.clean_config({**p['config'], 'start': 1, 'length_mode': 'original'})
        self.assertEqual(p['config']['start'], 0)
        self.assertNotEqual(previous, studio.prep_key(p))
        with patch.object(studio, 'check_asset'):
            graph = studio.build_graph(p, 'prepare')
        self.assertTrue(graph['3']['inputs']['use_original_length'])
        self.assertEqual(graph['3']['inputs']['start_seconds'], 0)


class AudioAdapterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        latest = types.ModuleType('comfy_api.latest')
        class FileVideo:
            def __init__(self, path):
                self.path = path
            def get_stream_source(self):
                return self.path
            def get_dimensions(self):
                return 64, 64
        latest.InputImpl = types.SimpleNamespace(VideoFromFile=FileVideo,
            VideoFromComponents=lambda c: types.SimpleNamespace(get_components=lambda: c))
        latest.Types = types.SimpleNamespace(VideoComponents=lambda **kwargs: types.SimpleNamespace(**kwargs))
        cls.ns = {'__name__': 'zura_audio_unit'}
        source = (v2_bootstrap.ROOT / 'artist_studio/__init__.py').read_text(encoding='utf8')
        with patch.dict(sys.modules, {'comfy_api.latest': latest}):
            exec(compile(source.split('NODE_CLASS_MAPPINGS =')[0], 'artist_studio/__init__.py', 'exec'), cls.ns)

    def test_silent_audio_survives_both_ltx_padding_cases(self):
        for count, expected in ((9, 9), (48, 49)):
            components = types.SimpleNamespace(images=torch.zeros(count, 4, 4, 3), audio=None,
                frame_rate=Fraction(24))
            video = types.SimpleNamespace(get_components=lambda: components)
            result = self.ns['GenjLTXFramePad']().pad(video)[0].get_components()
            self.assertEqual(len(result.images), expected)
            self.assertEqual(result.audio['waveform'].shape, (1, 2, round(expected/24*48000)))
            self.assertEqual(float(result.audio['waveform'].abs().max()), 0)

    def test_reference_offset_padding_and_invalid_offset(self):
        import folder_paths
        with tempfile.TemporaryDirectory() as tmp, patch.object(folder_paths, 'get_output_directory', return_value=tmp, create=True):
            audio = {'sample_rate': 8000, 'waveform': torch.ones(1, 1, 8000)*.2}
            selected, details = self.ns['reference_audio']({'duration': 2}, audio, .5)
            self.assertEqual(selected['waveform'].shape[-1], 16000)
            self.assertEqual(float(selected['waveform'][..., 4000:].abs().max()), 0)
            self.assertEqual(details['audio_mode'], 'reference')
            self.assertTrue(Path(details['audio_source']).exists())
            self.assertEqual(self.ns['digest_file'](details['audio_source']), details['audio_hash'])
            for offset in (-1, 1, float('nan')):
                with self.assertRaises(ValueError):
                    self.ns['reference_audio']({'duration': 2}, audio, offset)

    def test_trim_resamples_non_24fps_sources_to_the_selected_frame_count(self):
        """Real 25 and 29.97 fps sources must deliver the advertised 24 fps trim."""
        import av
        import folder_paths
        import numpy as np
        for rate in (Fraction(24000, 1001), Fraction(25), Fraction(30000, 1001)):
            with self.subTest(rate=rate), tempfile.TemporaryDirectory() as tmp, \
                    patch.object(folder_paths, 'get_output_directory', return_value=tmp, create=True):
                source = Path(tmp) / 'source.mp4'
                with av.open(str(source), mode='w') as out:
                    stream = out.add_stream('libx264', rate=rate)
                    stream.width, stream.height, stream.pix_fmt = 64, 64, 'yuv420p'
                    for index in range(round(float(rate) * 2)):
                        image = np.full((64, 64, 3), index * 3 % 256, dtype=np.uint8)
                        frame = av.VideoFrame.from_ndarray(image, format='rgb24')
                        for packet in stream.encode(frame):
                            out.mux(packet)
                    for packet in stream.encode():
                        out.mux(packet)
                video = self.ns['InputImpl'].VideoFromFile(str(source))
                selected, details, _ = self.ns['GenjSelectClip']().select(video, .3, 1.25, 256)
                self.assertEqual(details['frames'], 30)
                self.assertEqual(details['duration'], 1.25)
                with av.open(selected.path) as media:
                    self.assertEqual(media.streams.video[0].average_rate, Fraction(24))
                    self.assertEqual(sum(1 for _ in media.decode(video=0)), 30)
                whole, whole_details, _ = self.ns['GenjSelectClip']().select(
                    video, 0, 1, 256, use_original_length=True)
                with av.open(whole.path) as media:
                    self.assertEqual(sum(1 for _ in media.decode(video=0)), whole_details['frames'])

    def test_original_length_selects_all_frames_and_adds_silence_track(self):
        import av
        import folder_paths
        with tempfile.TemporaryDirectory() as tmp, patch.object(folder_paths, 'get_output_directory', return_value=tmp, create=True):
            source = Path(tmp) / 'silent.mp4'
            self.ns['encode_frames'](source, torch.zeros(36, 64, 64, 3))
            video = self.ns['InputImpl'].VideoFromFile(str(source))
            selected, details, _ = self.ns['GenjSelectClip']().select(video, .5, .25, 256, use_original_length=True)
            self.assertEqual(details['duration'], 1.5)
            self.assertEqual(details['frames'], 36)
            self.assertEqual(details['start'], 0)
            with av.open(selected.path) as media:
                self.assertEqual(len(media.streams.audio), 1)
                self.assertEqual(sum(1 for _ in media.decode(video=0)), 36)

    def test_fractional_trim_holds_frame_without_leaking_later_audio(self):
        import folder_paths
        import numpy as np
        import shutil
        import subprocess
        ffmpeg = shutil.which('ffmpeg')
        if not ffmpeg:
            self.skipTest('FFmpeg is unavailable')
        with tempfile.TemporaryDirectory() as tmp, patch.object(folder_paths, 'get_output_directory', return_value=tmp, create=True):
            source = Path(tmp) / 'source.mp4'
            subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-y',
                            '-f', 'lavfi', '-i', 'color=size=64x64:rate=24:duration=2',
                            '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000:duration=2',
                            '-c:v', 'libx264', '-c:a', 'aac', '-shortest', str(source)], check=True)
            video = self.ns['InputImpl'].VideoFromFile(str(source))
            selected, details, _ = self.ns['GenjSelectClip']().select(video, .25, .97, 256, round_up=True)
            self.assertEqual(details['frames'], 24)
            self.assertAlmostEqual(details['selected_duration'], .97)
            pcm = subprocess.check_output([ffmpeg, '-hide_banner', '-loglevel', 'error', '-i', str(selected.path),
                                           '-map', '0:a:0', '-f', 'f32le', '-ac', '1', '-ar', '24000', '-'])
            wave = np.frombuffer(pcm, dtype='<f4')
            self.assertGreater(np.abs(wave[12000:22000]).mean(), .01)
            self.assertLess(np.abs(wave[23520:]).max(), .002)

    def test_whole_source_rounds_up_and_hold_nodes_preserve_last_frame(self):
        import av
        import folder_paths
        import numpy as np
        with tempfile.TemporaryDirectory() as tmp, patch.object(folder_paths, 'get_output_directory', return_value=tmp, create=True):
            source = Path(tmp) / 'odd-length.mp4'
            with av.open(str(source), mode='w') as out:
                stream=out.add_stream('libx264',rate=25);stream.width=64;stream.height=64;stream.pix_fmt='yuv420p'
                for index in range(53):
                    frame=av.VideoFrame.from_ndarray(np.full((64,64,3),index*4,dtype=np.uint8),format='rgb24')
                    for packet in stream.encode(frame):out.mux(packet)
                for packet in stream.encode():out.mux(packet)
            video=self.ns['InputImpl'].VideoFromFile(str(source))
            selected,details,_=self.ns['GenjSelectClip']().select(video,0,1,256,use_original_length=True)
            self.assertEqual(details['frames'],51)
            self.assertGreaterEqual(details['duration'],53/25)
            with av.open(selected.path) as media:
                frames=list(media.decode(video=0))
            self.assertEqual(len(frames),51)
            self.assertGreater(float(frames[-1].to_ndarray(format='rgb24').mean()),195)
            custom, custom_details, _ = self.ns['GenjSelectClip']().select(video, 0, 2.1, 256, round_up=True)
            self.assertEqual(custom_details['frames'], 51)
            with av.open(custom.path) as custom_media:
                self.assertEqual(sum(1 for _ in custom_media.decode(video=0)), 51)
        batch=torch.arange(50,dtype=torch.float32).reshape(50,1,1,1).expand(-1,2,2,3)
        padded,count=self.ns['GenjHoldToModelLength']().hold(batch,4)
        self.assertEqual(count,53);self.assertTrue(torch.equal(padded[:50],batch));self.assertTrue(torch.equal(padded[-1],batch[-1]))
        h3, count = self.ns['GenjHoldToModelLength']().hold(batch,17,5)
        self.assertEqual(count,56); self.assertTrue(torch.equal(h3[:50],batch)); self.assertTrue(torch.equal(h3[-1],batch[-1]))
        audio = {'waveform':torch.ones(1,2,5000), 'sample_rate':2400}
        held_audio, = self.ns['GenjPadAudioToFrames']().pad(audio, 56, 24.)
        self.assertEqual(held_audio['waveform'].shape[-1], 5600)
        self.assertTrue(torch.equal(held_audio['waveform'][..., :5000], audio['waveform']))
        self.assertTrue(torch.all(held_audio['waveform'][..., 5000:] == 0))
        control,=self.ns['GenjHoldImages']().hold(batch,81)
        self.assertEqual(len(control),81);self.assertTrue(torch.equal(control[-1],batch[-1]))


if __name__ == '__main__':
    unittest.main()
