"""Contracts for the isolated, unqualified H3 head-swap comparison."""
import importlib.util
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from types import SimpleNamespace
from fractions import Fraction
from dataclasses import replace

ROOT = Path(__file__).resolve().parents[1]
import types
import importlib
package = types.ModuleType("studio_fixture")
package.__path__ = [str(ROOT / "artist_studio")]
sys.modules.setdefault("studio_fixture", package)
head = importlib.import_module("studio_fixture.h3_head_swap")



class HeadSwapTests(unittest.TestCase):
    def request(self):
        return head.HeadSwapRequest('source.mp4', 'portrait.png', True)

    def test_quality_keeps_the_camera_adapter_and_unshifted_mask_model(self):
        for saved, count in ((8, 10), (12, 12), (15, 15), (40, 40)):
            with self.subTest(steps=saved):
                graph = head.build_graph(replace(self.request(), steps=saved))
                self.assertEqual(graph['model']['inputs']['unet_name'], 'minimax_h3_ref2va_pruned_int8_convrot.safetensors')
                self.assertNotIn('sparse', graph)
                upstream = ['attention' if 'attention' in graph else 'model', 0]
                self.assertEqual('turbo' in graph, count != 40)
                if count != 40:
                    self.assertEqual(graph['turbo']['inputs'], {'model':upstream, 'strength_model':1.,
                        'lora_name':'minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors'})
                    upstream = ['turbo', 0]
                self.assertEqual(graph['camera']['inputs'], {'model':upstream, 'strength_model':.5,
                    'lora_name':'camera_motion_h3_lora_v1_1000_pruned.safetensors'})
                self.assertEqual(graph['latent_mask']['inputs']['model'], ['camera', 0])
                self.assertEqual(graph['shift']['inputs'], {'model':['camera', 0], 'shift_video':12., 'shift_audio':3.})
                self.assertEqual(graph['guider']['inputs']['model'], ['shift', 0])
                self.assertEqual(graph['sampler']['inputs']['sampler_name'], 'euler')
                self.assertEqual(graph['sigmas']['inputs'], {'model':['shift', 0], 'steps':count,
                                                           'scheduler':'simple', 'denoise':1.})
                kinds = dict.fromkeys(n['class_type'] for n in graph.values())
                status = head.readiness(kinds, lambda _, name: None if name == head.H3_TURBO else name, saved)
                self.assertEqual(status['ready'], count == 40)
                self.assertIn(graph['camera']['inputs']['lora_name'], {f['filename'] for f in status['model_files']})

    def test_inference_uses_masked_source_crop_and_landmark_reference(self):
        graph = head.build_graph(self.request())
        self.assertEqual(graph['source_latent']['inputs']['images'], ['crop', 0])
        self.assertEqual(graph['source_latent']['inputs']['latent_mask'], ['latent_mask', 2])
        self.assertEqual(graph['source_latent']['inputs']['audio_mode'], 'keep')
        self.assertEqual(graph['sample']['inputs']['latent_image'], ['source_latent', 0])
        refs = graph['references']['inputs']
        self.assertEqual(refs['ref_videos.ref_video_0'], ['face_motion', 0])
        self.assertEqual(refs['ref_images.ref_image_0'], ['portrait_white', 0])
        self.assertNotIn('ref_audios.ref_audio_0', refs)
        self.assertEqual(graph['face_motion']['inputs']['detect_face'], 'enable')
        self.assertEqual(graph['references']['inputs']['length'], ['crop_size', 2])
        self.assertEqual(graph['uncrop']['inputs']['cropped_masks'], ['blend_mask', 0])
        self.assertEqual(graph['uncrop']['inputs']['bboxes'], ['crop', 2])
        self.assertEqual(graph['pad']['inputs'], {'images':['components',0], 'stride':17, 'remainder':5})
        self.assertEqual(graph['trim']['inputs']['num_frames'], ['crop_size', 2])
        self.assertEqual(graph['uncrop']['inputs']['cropped_images'], ['trim', 0])
        self.assertEqual(graph['uncrop']['inputs']['original_images'], ['pad', 0])
        self.assertEqual(graph['trim_output']['inputs']['num_frames'], ['source_size', 2])
        self.assertEqual(graph['hold_output']['inputs']['images'], ['trim_output', 0])
        self.assertEqual(graph['hold_output']['inputs']['remainder'], 5)
        self.assertEqual(graph['video']['inputs']['images'], ['hold_output', 0])
        self.assertEqual(graph['export']['inputs']['clip_details'], ['select', 1])

    def test_invalid_or_unqualified_requests_cannot_build(self):
        for change in ({'source_has_audio':False}, {'source_has_audio':'yes'},
                       {'duration_seconds':6}, {'duration_seconds':float('inf')},
                       {'start_seconds':float('nan')}, {'seed':-1},
                       {'object_indices':'0,invalid'}, {'reference_size':'unbounded'}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                head.build_graph(replace(self.request(), **change))

    def test_fractional_studio_selection_preserves_artist_interval(self):
        # A valid two-second, 30 fps source with a custom partial-frame trim.
        stream = SimpleNamespace(duration=60, time_base=Fraction(1, 30))
        container = SimpleNamespace(streams=SimpleNamespace(video=[stream], audio=[object()]))
        import av
        with patch.object(av, 'open') as opened:
            opened.return_value.__enter__.return_value = container
            start, duration, frames = head._selection(
                {'source': {}, 'config': {'length_mode': 'custom', 'start': .125, 'duration': .97}},
                lambda _: 'source.mp4')
        self.assertEqual((start, duration, frames), (.125, .97, 24))
        graph = head.build_graph(replace(self.request(), start_seconds=start, duration_seconds=duration))
        self.assertEqual(graph['select']['inputs']['duration_seconds'], .97)
        self.assertTrue(graph['select']['inputs']['round_up'])

    def test_static_schema_and_all_edges_against_supplied_snapshot(self):
        filename = os.environ.get('ZURA_OBJECT_INFO_PATH')
        if not filename:
            self.skipTest('Set ZURA_OBJECT_INFO_PATH to a Comfy schema snapshot')
        info = json.loads(Path(filename).read_text(encoding='utf-8-sig'))
        graph = head.build_graph(self.request())
        for key, node in graph.items():
            with self.subTest(node=key):
                schema = info[node['class_type']]
                slots = {**schema['input'].get('required', {}), **schema['input'].get('optional', {})}
                required = set(schema['input'].get('required', {}))
                for name, slot in list(slots.items()):
                    if slot[0] == 'COMFY_DYNAMICCOMBO_V3':
                        choice = next(x for x in slot[1]['options'] if x['key'] == node['inputs'][name])
                        nested = choice['inputs']
                        slots.update({name+'.'+k:v for k,v in {**nested.get('required',{}),**nested.get('optional',{})}.items()})
                        required.update(name+'.'+k for k in nested.get('required',{}))
                self.assertTrue(required <= set(node['inputs']), required-set(node['inputs']))
                for name, value in node['inputs'].items():
                    slot = slots.get(name)
                    if slot is None:
                        prefix, field = name.split('.', 1)
                        auto = slots[prefix]
                        self.assertEqual(auto[0], 'COMFY_AUTOGROW_V3')
                        template = auto[1]['template']
                        self.assertTrue(field.startswith(template['prefix']))
                        slot = next(iter(template['input']['required'].values()))
                    expected = slot[0]
                    if isinstance(value, list):
                        parent, index = value
                        output = info[graph[parent]['class_type']]['output'][index]
                        self.assertEqual(output, expected)
                    elif isinstance(expected, list):
                        if (key,name) not in [('portrait','image'),('source','file')]:
                            self.assertIn(value, expected)
                    elif expected == 'COMBO':
                        if (key,name) not in [('portrait','image'),('source','file')]:
                            self.assertIn(value, slot[1]['options'])


if __name__ == '__main__':
    unittest.main()
