"""Source-relative parallax, timing and guardrails for the product camera."""
import importlib.util
from pathlib import Path
import unittest

import numpy as np
import torch


def module(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).resolve().parents[1] / 'artist_studio' / (name + '.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


camera = module('panorama_camera')
orbit = module('product_orbit')


class ProductOrbitTests(unittest.TestCase):
    def test_scene_bypasses_ltx_and_uses_the_same_frame_range_for_depth_and_pixels(self):
        for fps in (24, 25, 30000 / 1001):
            source = dict(sha='a' * 64, file='source.mov', fps=fps, duration=8, has_audio=True)
            plan = camera.plan(source, dict(width=640, height=416, start=1, duration=2, product_orbit=True,
                                            orbit_arc=-6, two_stage=True))
            graph = camera.build_graph(source, plan, None, 'render')
            self.assertFalse(plan['two_stage'])
            self.assertEqual(graph['source']['inputs']['skip_first_frames'], round(fps))
            self.assertEqual(graph['source']['inputs']['frame_load_cap'], plan['frames'])
            indices = [graph[f'view_{i}']['inputs']['batch_index'] for i in range(5)]
            self.assertEqual(indices[0], 0)
            self.assertEqual(indices[-1], plan['frames'] - 1)
            if fps == 24:
                self.assertEqual(indices, [0, 12, 24, 35, 47])
            self.assertEqual(graph['orbit']['inputs']['images'], ['source_frames', 0])
            self.assertEqual(graph['orbit']['inputs']['arc'], -6)
            self.assertEqual(graph['video']['inputs']['audio'], ['source', 2])
            self.assertEqual(graph['video']['inputs']['fps'], fps)
            self.assertFalse(any('LTX' in n['class_type'] or 'Sampler' in n['class_type'] for n in graph.values()))
            with self.assertRaises(ValueError):
                camera.build_graph(source, plan, None, 'render', look='old.png')
        plan = camera.plan(source, dict(duration=.07, product_orbit=True))
        graph = camera.build_graph({**source, 'has_audio': False}, plan, None, 'render')
        self.assertNotIn('audio', graph['video']['inputs'])
        self.assertEqual(sum(n['class_type'] == 'ImageFromBatch' for n in graph.values()), plan['frames'])

    def test_near_label_stays_centred_and_far_marker_moves_in_both_directions(self):
        w, h = 192, 128
        images = torch.zeros(9, h, w, 3)
        images[:, 54:74, 92:100, 0] = 1
        images[:, 23:33, 27:37, 1] = 1
        images[..., 2] = torch.arange(9)[:, None, None] / 10
        snapshot = images.clone()
        depth = torch.full((5, h, w), 2.)
        depth[:, 40:90, 75:120] = 1
        geom = dict(mode='multiview', depth=depth)
        node = orbit.ZuraProductOrbit()
        for direction in (-1, 1):
            result, = node.render(images, geom, direction * 6)
            self.assertEqual(result.shape, images.shape)
            np.testing.assert_allclose(result[:, 20, 20, 2], np.arange(9) / 10, atol=1e-6)
            centres = []
            for channel in (0, 1):
                pixels = result[..., channel].numpy().sum(axis=1)
                centres.append(np.average(np.broadcast_to(np.arange(w), pixels.shape), weights=pixels, axis=1))
            self.assertLess(np.ptp(centres[0]), .5)
            self.assertGreater((centres[1][0] - centres[1][-1]) * direction, 4)
            self.assertLess(np.max(np.abs(np.diff(centres[1]))), 3)
            self.assertTrue(torch.equal(images, snapshot))
        self.assertTrue(torch.equal(node.render(images, geom, 0)[0], images))

    def test_invalid_settings_and_missing_depth_fail_closed(self):
        source = dict(sha='a' * 64, file='s.mp4', fps=24, duration=5)
        for angle in (0, -9, 9, float('nan'), True):
            with self.assertRaises(ValueError):
                camera.plan(source, dict(product_orbit=True, orbit_arc=angle))
        frames = torch.zeros(2, 32, 32, 3)
        for depth in (torch.zeros(2, 32, 32), torch.ones(1, 32, 32)):
            with self.assertRaises(ValueError):
                orbit.ZuraProductOrbit().render(frames, dict(mode='multiview', depth=depth), 5)
