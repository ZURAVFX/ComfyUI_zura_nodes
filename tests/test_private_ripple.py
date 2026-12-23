"""Private Plate inventory, worker packaging, timing and pixel staging without network access."""

import importlib
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

import torch
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
for suffix in ("", "artist_studio", "paintout"):
    key = "_private_edits" + ("." + suffix if suffix else "")
    module = types.ModuleType(key)
    module.__path__ = [str(ROOT / suffix)]
    sys.modules[key] = module

m = importlib.import_module("_private_edits.artist_studio.private_ripple")
remove = importlib.import_module("_private_edits.artist_studio.private_plate")
settings = importlib.import_module("_private_edits.artist_studio.plate_cloud_settings")
quality = importlib.import_module("_private_edits.artist_studio.h3_quality")
spec = importlib.util.spec_from_file_location("plate_prepare", ROOT / "tools/deploy/plate/prepare.py")
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)


def shot(engine="h3", masked=False, action="replace", **extra):
    s = {
        "source": "original.mov",
        "width": 128,
        "height": 64,
        "sequenceFps": 24,
        "engine": engine,
        "plateAction": action,
        "plateH3Fill": masked,
        "plateH3Reference": "edit.png" if masked else None,
        "plateH3ReferenceFrame": 4 if masked else None,
        "plateH3LockSurface": False,
        "mask": "matte.png" if masked else None,
        "maskProject": None,
        "maskRevision": None,
        "seed": 7,
        "prompt": "Change the sign",
        "startFrame": 2,
        "frameCount": 6,
        "sourceColour": "srgb_display",
        "rippleStrength": 1.35 if engine == "ltx" else 1,
        "anchors": [] if masked else [{"file": "edit.png", "frame": 2, "colour_space": "srgb_display"}],
    }
    return {**s, **extra}


def removal(targeted):
    return {
        "mode": "targeted" if targeted else "full",
        "stock": False,
        "source": "test.mov",
        "start": 2,
        "count": 6,
        "width": 128,
        "height": 64,
        "fps": 24,
        "colour": "srgb_display",
        "seed": 42,
        "prompt": "Remove the sign",
        "grow": 0,
        "feather": 0,
        "block": 32 if targeted else 0,
        "anchors": [{"file": "edit.png", "frame": 4, "strength": 1}] if targeted else [],
        "mask": "mask.png" if targeted else "",
        "project": "",
        "revision": None,
    }


class PrivatePlate(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def test_build_covers_every_private_recipe_and_loads_the_whitelisted_worker(self):
        for engine in ("ltx", "h3", "both"):
            dest = self.root / engine
            receipt = tool.prepare(dest, engine)
            with self.assertRaises(FileExistsError):
                tool.prepare(dest, engine)
            manifest = json.loads((dest / "inventory.template.json").read_text())
            self.assertFalse(manifest["verified"])
            self.assertFalse(manifest["prores"])
            self.assertEqual(receipt["modelCount"], {"ltx": 7, "h3": 9, "both": 16}[engine])
            self.assertFalse(
                any(
                    "model_downloads" in name or "studio.py" == Path(name).name
                    for name in receipt["workerSha256"]
                )
            )
            package = dest / "custom_nodes" / tool.PACK
            worker_spec = importlib.util.spec_from_file_location(
                "_plate_worker_" + engine, package / "__init__.py"
            )
            worker = importlib.util.module_from_spec(worker_spec)
            sys.modules[worker.__name__] = worker
            worker_spec.loader.exec_module(worker)
            self.assertTrue(set(worker.NODE_CLASS_MAPPINGS) <= set(manifest["nodes"]))
            if engine != "ltx":
                inputs = worker.NODE_CLASS_MAPPINGS["ZuraRippleWorkerInputs"]()
                context, images = inputs.prepare(
                    torch.zeros(9, 64, 128, 3), torch.ones(2, 64, 128, 3), "[0, 3]", 2, 6, 24
                )
                self.assertEqual(context["length"], 22)
                self.assertEqual([a["frame"] for a in context["markers"]], [0, 3])
                self.assertEqual(len(images), 2)
                self.assertEqual(context["source"], "")
            for family in ("h3", "ltx") if engine == "both" else (engine,):
                reports = [m.describe_private_ripple(shot(family))]
                if family == "ltx":
                    reports += [remove.describe_private(removal(t)) for t in (True, False)]
                else:
                    reports += [
                        m.describe_private_ripple(shot(masked=True, action=a)) for a in ("paint", "replace")
                    ]
                for report in reports:
                    self.assertFalse(set(report["nodes"]) - set(manifest["nodes"]), report)
                    self.assertFalse(set(report["models"]) - set(manifest["models"]), report)
            self.assertEqual(len(manifest["models"]), len(manifest["modelSha256"]))

    def test_deployment_is_fail_closed(self):
        tool.prepare(self.root / "spec", "h3")
        path = self.root / "spec" / "inventory.template.json"
        endpoint = "https://dep-test.run.comfy.app"
        env = {
            "COMFY_CLOUD_API_KEY": "local-mock",
            "ZURA_PLATE_H3_DEPLOYMENT_URL": endpoint,
            "ZURA_PLATE_H3_WORKER_INVENTORY": str(path),
        }
        report = m.describe_private_ripple(shot())
        auth = settings.PlateCloudSettings()
        with patch.dict(os.environ, env, clear=True):
            self.assertFalse(auth.status(report)["configured"])
            manifest = json.loads(path.read_text())
            manifest.update(
                verified=True,
                prores=True,
                endpoint=endpoint,
                computeConfig={"min": 0, "max": 1, "keepWarmSeconds": 60},
            )
            path.write_text(json.dumps(manifest))
            self.assertTrue(auth.status(report)["configured"])
            self.assertFalse(auth.status(engine="ltx")["configured"])
            # An older generic worker identifier and matching endpoint alone
            # cannot approve an OmniRef-only deployment for the new graphs.
            old = [n for n in manifest["models"] if n not in (quality.H3_TURBO, quality.H3_FL2VA, quality.H3_REF2VA)]
            old.append("fasth3_omniref_8step_pruned_int8_convrot.safetensors")
            path.write_text(json.dumps({**manifest, "models": old}))
            for recipe in (shot(), shot(masked=True, action="paint")):
                check = auth.status(m.describe_private_ripple(recipe))
                self.assertFalse(check["configured"])
                self.assertIn(quality.H3_TURBO, check["reason"])
            self.assertFalse(auth.status(engine="h3")["configured"])
            with self.assertRaises(m.CloudError):
                auth.client("https://dep-other.run.comfy.app")
            for changes in [
                {"endpoint": "https://dep-other.run.comfy.app"},
                {"nodes": []},
                {"models": []},
                {"prores": False},
                {"modelSha256": {}},
                {"worker": "director"},
                {"computeConfig": {"min": 1, "max": 1, "keepWarmSeconds": 60}},
            ]:
                path.write_text(json.dumps({**manifest, **changes}))
                self.assertFalse(auth.status(report)["configured"], changes)

    def test_h3_uses_lightx2v_before_the_optional_ripple_adapter(self):
        for config, ripple in [
            (shot(rippleStrength=1.25), True),
            (shot(action="paint"), True),
            (shot(masked=True), True),
            (shot(masked=True, action="paint"), False),
            (shot(masked=True, plateH3Reference=None, plateH3ReferenceFrame=None), False),
        ]:
            graph = m._graph(config, m._plan(config))
            report = m.describe_private_ripple(config)
            self.assertNotIn("BlockSparseAttention", report["nodes"])
            self.assertEqual(graph["model"]["inputs"]["unet_name"], quality.H3_FL2VA if ripple else quality.H3_REF2VA)
            self.assertEqual(graph["turbo"]["inputs"], dict(model=["model", 0], lora_name=quality.H3_TURBO, strength_model=1))
            self.assertEqual(graph["sigmas"]["inputs"]["steps"], 10)
            self.assertEqual(graph["shift"]["inputs"]["model"], ["lora" if ripple else "turbo", 0])
            self.assertEqual(graph["guider"]["inputs"]["model"], ["inpaint" if config["plateH3Fill"] else "attention", 0])
            self.assertEqual("lora" in graph, ripple)
            if ripple:
                self.assertEqual(graph["lora"]["inputs"], dict(model=["turbo", 0], lora_name=m.H3["ripple"],
                                                               strength_model=config["rippleStrength"]))
                self.assertIn("WN_RippleApply", report["nodes"])
            else:
                self.assertIn("MiniMaxH3ReferenceToVideo", report["nodes"])
            self.assertEqual("patch" in graph, config["plateH3Fill"])

    def test_exact_routes_and_invalid_combinations(self):
        for c in [
            shot(),
            shot("ltx"),
            shot(masked=True),
            shot(masked=True, action="paint"),
            shot(masked=True, plateH3Reference=None, plateH3ReferenceFrame=None),
        ]:
            workflow = m._graph(c, m._plan(c))
            self.assertNotIn("original.mov", json.dumps(workflow))
            self.assertNotIn("edit.png", json.dumps(workflow))
            self.assertEqual(workflow["save"]["inputs"]["format.codec"], "prores")
            if c["engine"] == "ltx":
                self.assertEqual(workflow["latent"]["inputs"]["length"], 17)
                self.assertEqual(workflow["align"]["inputs"]["batch_index"], 1)
            elif c["plateAction"] == "paint":
                self.assertEqual(workflow["anchor"]["inputs"]["frame_idx"], 2)
                self.assertEqual(workflow["inpaint"]["inputs"]["strength"], 1)
            elif c["plateH3Reference"]:
                self.assertEqual(workflow["inpaint"]["inputs"]["strength"], 0.45)
                self.assertEqual(workflow["ripple_guide"]["inputs"]["frames"], "[2]")
            else:
                self.assertEqual(workflow["trim"]["inputs"]["length"], 6)
        for patch_ in [
            {"seed": False},
            {"steps": 40},
            {"other": {}},
            {"anchors": []},
            {"sourceColour": "acescg"},
            {"mask": "rogue.png"},
            {"rippleStrength": 4},
            {"frameCount": 2001},
            {"width": 70},
        ]:
            with self.assertRaises(ValueError):
                m.describe_private_ripple(shot(**patch_))

    @unittest.skipUnless(importlib.util.find_spec("OpenImageIO"), "Requires OpenImageIO")
    def test_synthetic_add_replace_and_ltx_working_pixels(self):
        source = self.root / "frames"
        source.mkdir()
        for i in range(8):
            Image.new("RGB", (128, 64), (i * 20, 30, 40)).save(source / f"{i}.png")
        Image.new("RGB", (128, 64), "blue").save(self.root / "edit.png")
        mask = Image.new("RGB", (128, 64), "black")
        mask.paste("white", (12, 10, 40, 38))
        mask.save(self.root / "matte.png")
        folders = types.SimpleNamespace(
            get_input_directory=lambda: str(self.root), get_output_directory=lambda: str(self.root)
        )
        job = m.PrivateRippleJobs(self.root, self.root, self.root)
        with patch.dict(sys.modules, {"folder_paths": folders}):
            for c in (shot(), shot("ltx"), shot(masked=True), shot(masked=True, action="paint")):
                c["source"] = str(source)
                graph, files, original = job._compile(c, self.root)
                self.assertEqual(job._originals(c), original)
                self.assertEqual(len(files), 3 if c["plateH3Fill"] else (1 if c["engine"] == "ltx" else 2))
                pixels = remove.ZuraPlateGuideFile().load(**graph["source"]["inputs"])[0]
                self.assertEqual(len(pixels), 17 if c["engine"] == "ltx" else 9)
                if c["engine"] == "ltx":
                    self.assertAlmostEqual(float(pixels[0, ..., 2].mean()), 1, places=3)


if __name__ == "__main__":
    unittest.main()
