"""Paint finish admission, guide reconstruction and stationary matte. No model or queue."""
import importlib
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
from uuid import uuid4

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
pkg = types.ModuleType("_paint_finish")
pkg.__path__ = [str(ROOT / "artist_studio")]
sys.modules[pkg.__name__] = pkg
finish = importlib.import_module(pkg.__name__ + ".paint_vfx_finish")
shared = importlib.import_module(pkg.__name__ + ".shared_paint_vfx")


class PaintFinishTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.inputs = self.root / "input"
        self.outputs = self.root / "output"
        self.users = self.root / "user"
        (self.inputs / "zura_paint_vfx").mkdir(parents=True)
        self.identity = str(uuid4())
        self.original = np.zeros((256, 256, 3), np.uint8)
        self.original[:, :, 1] = np.arange(256)
        keys, sketches = [], {}
        for frame, x in ((0, 60), (8, 90)):
            rgb = self.original.copy()
            rgb[60:70, x:x+10] = (220, 120, 0)
            paint = np.zeros((256, 256, 4), np.uint8)
            paint[60:70, x:x+10] = (220, 120, 0, 255)
            name = f"zura_paint_vfx/key_{frame}_{uuid4()}.png"
            sketch = f"zura_paint_vfx/paint_{frame}_{uuid4()}.png"
            Image.fromarray(rgb).save(self.inputs / name)
            Image.fromarray(paint).save(self.inputs / sketch)
            keys.append(dict(frame=frame, image=name))
            sketches[str(frame)] = sketch
        background = f"zura_paint_vfx/background_{uuid4()}.png"
        Image.new("RGB", (512, 512), (0, 8, 12)).save(self.inputs / background)
        self.body = dict(id=self.identity, backend="local", width=256, height=256, frames=9, fps=24,
                         background=background, colour="#000000", keys=keys, sketches=sketches)
        self.file = dict(type="output", subfolder="zura/paint_vfx", filename="result_00001_.mov")
        control = dict(width=256, height=256, frames=9, keys=json.dumps(keys))
        entry = dict(status=dict(completed=True), outputs=dict(save=dict(images=[self.file])),
                     prompt=[0, self.identity, dict(control=dict(class_type="ZuraPaintKeyframeVideo", inputs=control)),
                             dict(zura_paint_vfx=True)])
        self.server = types.SimpleNamespace(prompt_queue=types.SimpleNamespace(get_history=lambda i: {self.identity: entry}))

    def run_finish(self, **changes):
        return finish._run({**self.body, **changes}, self.server, self.inputs, self.outputs, self.users)

    def test_local_reconstructs_actual_canvas_and_preserves_original(self):
        master = self.outputs / self.file["subfolder"] / self.file["filename"]
        master.parent.mkdir(parents=True)
        master.write_bytes(b"retained")
        def capture(source, dest, config, plate, keys):
            self.assertEqual(source, master)
            self.assertNotEqual(source, dest)
            np.testing.assert_array_equal(np.rint(255*plate), self.original)
            mask = finish.effect_matte(plate, keys)
            self.assertEqual(mask[64, 63, 0], 1)
            self.assertEqual(mask[64, 93, 0], 1)
            self.assertEqual(mask[64, 200, 0], 0)
            self.assertTrue(0 < mask[64, 120, 0] < 1)
            return dest.with_suffix(".mp4")
        with patch.object(finish, "finish", side_effect=capture):
            file = self.run_finish()["file"]
        self.assertEqual(file["metadata"]["frame_count"], 9)
        self.assertTrue(file["subfolder"].startswith("zura/paint_vfx/locked/"))
        self.assertEqual(master.read_bytes(), b"retained")

    def test_cloud_receipt_binds_keys_and_geometry(self):
        path = self.users / "default/zura_studio/director_shared_v1" / (self.identity + ".json")
        path.parent.mkdir(parents=True)
        graph = {"paint_control": {k: self.body[k] for k in ("width", "height", "frames", "fps", "keys")}}
        graph["paint_control"].update(prompt="ainvfxfluid, splash", seed=42)
        receipt = shared.paint_delivery(graph)
        receipt.update(id=self.identity, status="succeeded", file=dict(type="output",
                       subfolder="director_cloud/"+self.identity, filename="director.mov"))
        path.write_text(json.dumps(receipt))
        body = dict(self.body, backend="shared")
        self.assertEqual(finish._take(body, None, self.users).name, "director.mov")
        for bad in (dict(keys=body["keys"][::-1]), dict(width=512), dict(fps=25)):
            with self.assertRaises(ValueError):
                finish._take({**body, **bad}, None, self.users)

    def test_mismatched_clean_layer_fails_closed(self):
        keys = self.body["keys"]
        changed = self.original.copy()
        changed[:20, :20] = 120
        Image.fromarray(changed).save(self.inputs / keys[-1]["image"])
        checked = finish.paint._keys(256, 256, 9, json.dumps(keys), self.inputs)
        with self.assertRaisesRegex(ValueError, "same still background"):
            finish._guide(self.inputs, self.body["background"], list(self.body["sketches"].values()),
                          checked, 256, 256, self.body["colour"])

    def test_no_untrusted_master_or_oversized_inputs(self):
        for bad in (dict(id="../shot"), dict(backend="other"), dict(frames=999),
                    dict(width=1920, height=1920, frames=321), dict(keys=self.body["keys"][::-1]),
                    dict(master="other.mov")):
            with self.assertRaises(ValueError):
                self.run_finish(**bad)
        self.file["subfolder"] = "../outside"
        with self.assertRaises(ValueError):
            self.run_finish()
        with self.assertRaisesRegex(ValueError, "no visible"):
            finish.effect_matte(self.original, [self.original])

    def test_background_and_master_limits_before_processing(self):
        with patch.object(finish.paint, "MAX_SOURCE_PIXELS", 512*512-1):
            with self.assertRaisesRegex(ValueError, "16 megapixels"):
                finish._guide(self.inputs, self.body["background"], [], [], 256, 256, "#000000")
        master = self.root / "oversize.mov"
        master.write_bytes(b"over")
        with patch.object(finish, "_MAX_MASTER", 3):
            with self.assertRaisesRegex(ValueError, "supported size"):
                finish.finish(master, self.root / "locked.mov", self.body, self.original, [])
        with self.assertRaisesRegex(ValueError, "canvas"):
            finish.finish(master, self.root / "locked.mov", self.body, self.original[:128], [])


if __name__ == "__main__":
    unittest.main()
