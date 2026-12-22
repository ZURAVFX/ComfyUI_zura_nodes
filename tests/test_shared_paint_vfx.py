"""Offline coverage for sparse Paint VFX Cloud controls and graph parity."""

import importlib
import json
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import uuid4

import av
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
pkg = types.ModuleType("_test_shared_paint")
pkg.__path__ = [str(ROOT / "artist_studio")]
sys.modules[pkg.__name__] = pkg
paint = importlib.import_module(pkg.__name__ + ".shared_paint_vfx")
jobs = importlib.import_module(pkg.__name__ + ".director_shared_jobs")


class SharedPaintTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / "zura_paint_vfx").mkdir()
        keys = []
        for frame, colour in [(0, "red"), (9, "lime"), (16, "blue")]:
            name = f"zura_paint_vfx/key_{frame}_{uuid4()}.png"
            Image.new("RGB", (8, 8), colour).save(self.root / name)
            keys.append({"frame": frame, "image": name})
        self.s = {
            "width": 256,
            "height": 256,
            "frames": 17,
            "fps": 25,
            "seed": 42,
            "keys": keys,
            "prompt": "ainvfxfluid, rising smoke",
        }
        self.graph = {"paint_control": self.s}

    def test_encodes_only_flattened_controls_and_keeps_black_gaps(self):
        g, files, _ = jobs.compile_shot(self.graph, self.root, self.root, {})
        self.assertEqual(set(files), {paint._GUIDE})
        self.assertFalse(any(key["image"] in str(g) for key in self.s["keys"]))
        self.assertEqual(g["guide"]["inputs"]["latent_downscale_factor"], ["adapter", 1])
        self.assertEqual(g["video"]["inputs"]["audio"], ["decode_audio", 0])
        with av.open(str(files[paint._GUIDE])) as movie:
            self.assertFalse(movie.streams.audio)
            self.assertEqual(movie.streams.video[0].average_rate, 25)
            frames = list(movie.decode(video=0))
        self.assertEqual(len(frames), 17)
        for i, frame in enumerate(frames):
            rgb = frame.to_ndarray(format="rgb24")
            expected = {0: [255, 0, 0], 9: [0, 255, 0], 16: [0, 0, 255]}.get(i, [0, 0, 0])
            self.assertTrue((rgb == expected).all())

    def test_rejects_arbitrary_files_extra_nodes_and_off_grid_keys(self):
        for mod in (
            {"fps": 30},
            {"width": 255},
            {"frames": 321, "width": 1920},
            {"seed": True},
            {"keys": self.s["keys"][1:]},
            {"keys": [{"frame": 0, "image": "other.png"}, self.s["keys"][-1]]},
            {"prompt": ""},
            {"model": "other"},
        ):
            with self.subTest(mod=mod), self.assertRaises(ValueError):
                paint.paint_media({"paint_control": {**self.s, **mod}}, self.root)
        with self.assertRaises(ValueError):
            paint.paint_media({**self.graph, "save": {}}, self.root)

    @unittest.skipUnless(shutil.which("node"), "Requires Node")
    def test_graph_matches_local_sampling(self):
        js = """
        import {buildPaintVfxGraph} from './web/studio_paint_vfx_recipes.js';
        console.log(JSON.stringify(buildPaintVfxGraph(JSON.parse(process.argv[1]))));
        """
        native = json.loads(
            subprocess.check_output(["node", "--input-type=module", "-e", js, json.dumps(self.s)], cwd=ROOT)
        )
        cloud, _ = paint.compile_paint(self.graph, self.root, self.root / "out")
        self.assertEqual(native.keys(), cloud.keys())
        for key in native.keys() - {"control", "video", "save"}:
            native[key].pop("_meta", None)
            self.assertEqual(native[key], cloud[key], key)

    async def test_pinned_adapter_is_required(self):
        client = AsyncMock()
        client._json.return_value = {"assets": []}
        g = {"adapter": {"inputs": {}}}
        with self.assertRaisesRegex(jobs.CloudError, "ainvfx-fluid"):
            await paint.prepare_paint_model(g, client, {})
        info = {
            "LTXICLoRALoaderModelOnly": {
                "input": {"required": {"lora_name": ["COMBO", {"options": [paint._ADAPTER]}]}}
            }
        }
        await paint.prepare_paint_model(g, client, info)
        self.assertEqual(g["adapter"]["inputs"]["lora_name"], paint._ADAPTER)
