"""CPU checks for local Extend Length delivery, including the exposed join."""
from fractions import Fraction
import importlib
import sys
import types
import unittest
from unittest.mock import patch

import torch
import v2_bootstrap

NAME = "ComfyUI_zura_nodes.artist_studio"
if NAME not in sys.modules:
    module = types.ModuleType(NAME)
    module.__path__ = [str(v2_bootstrap.ROOT / "artist_studio")]
    sys.modules[NAME] = module

extend = importlib.import_module(NAME + ".h3_extend")
matching = importlib.import_module(NAME + ".h3_extend_match")


class ContinuationTests(unittest.TestCase):
    def setUp(self):
        # A textured stationary surface, with a small moving feature.
        rng = torch.Generator().manual_seed(403)
        picture = torch.rand((80, 96, 3), generator=rng) * .3 + .4
        self.original = picture.repeat(4, 1, 1, 1)
        self.decoded = picture.repeat(12, 1, 1, 1) - torch.tensor([.010, .013, .015])
        for i, frame in enumerate(self.decoded):
            frame[24:45, 18+i:36+i] = .15

    def test_stable_area_matches_without_copying_over_new_motion(self):
        tail = self.decoded.clone()
        matching.match_join(self.original, self.decoded, tail, list(range(12)))
        self.assertLess((tail[0, 55:] - self.original[-1, 55:]).abs().mean().item(), .003)
        self.assertLess(tail[0, 33, 26].max().item(), .2)
        self.assertGreater(tail[10, 33, 22].min().item(), .35)
        self.assertLess(tail[10, 33, 38].max().item(), .2)
        self.assertTrue(torch.isfinite(tail).all())

    def test_no_correction_on_exact_match_flash_cut_or_unstable_shot(self):
        clean = self.original[-1:].repeat(12, 1, 1, 1)
        unstable = self.original.clone()
        unstable[-2].add_(.15)
        for original, decoded in ((self.original, clean), (self.original, clean + .1),
                                  (self.original, torch.zeros_like(clean)), (unstable, self.decoded)):
            tail = decoded.clone()
            matching.match_join(original, decoded, tail, list(range(12)))
            self.assertTrue(torch.equal(tail, decoded))

    def test_delivery_keeps_source_audio_and_fractional_clock(self):
        types_api = types.SimpleNamespace(VideoComponents=types.SimpleNamespace)
        latest = types.SimpleNamespace(Types=types_api,
                                       InputImpl=types.SimpleNamespace(VideoFromComponents=lambda c: c))
        utils = types.ModuleType("comfy.utils")
        modules = {"comfy": types.SimpleNamespace(utils=utils), "comfy.utils": utils,
                   "comfy_api.latest": latest}
        original = self.original.clone()
        generated = torch.cat((original[:1].repeat(5, 1, 1, 1), self.decoded))
        snapshot = generated.clone()
        for fps in (Fraction(24000, 1001), Fraction(24), Fraction(30), Fraction(48)):
            wave = torch.rand(1, 2, round(len(original) * 48000 / fps))
            source = types.SimpleNamespace(images=original, frame_rate=fps,
                                           audio={"sample_rate": 48000, "waveform": wave})
            with self.subTest(fps=fps), patch.dict(sys.modules, modules), patch.object(
                    sys.modules[NAME], "fit_audio", side_effect=lambda a, _: a, create=True):
                node = extend.ZuraH3ExtendDelivery()
                full, tail = node.assemble(source, generated, 5, .5, match_join=True)
                _, raw = node.assemble(source, generated, 5, .5)
                self.assertEqual(full.frame_rate, fps)
                self.assertEqual(tail.frame_rate, fps)
                self.assertEqual(len(tail.images), round(fps / 2))
                self.assertTrue(torch.equal(original, self.original))
                self.assertTrue(torch.equal(generated, snapshot))
                self.assertTrue(torch.equal(full.images[:4], original))
                self.assertTrue(torch.equal(full.images[4:], tail.images))
                self.assertTrue(torch.equal(raw.images[0], self.decoded[0]))
                self.assertFalse(torch.equal(tail.images[0], raw.images[0]))
                self.assertTrue(torch.equal(full.audio["waveform"][..., :wave.shape[-1]], wave))
                self.assertTrue(torch.equal(raw.audio["waveform"], tail.audio["waveform"]))
                for i in range(1, len(raw.images)):
                    if torch.equal(raw.images[i], raw.images[i - 1]):
                        self.assertTrue(torch.equal(tail.images[i], tail.images[i - 1]))
