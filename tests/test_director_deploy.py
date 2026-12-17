"""Offline tests for Director worker packaging. Never upload or start a deployment."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
RECIPE = ROOT / "tools" / "deploy" / "director"
spec = importlib.util.spec_from_file_location("prepare_director", RECIPE / "prepare.py")
recipe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recipe)


class DirectorBuildTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dest = Path(temp.name) / "candidate"

    def build(self, engine="both", vae="kijai"):
        receipt = recipe.prepare(self.dest, engine, vae)
        spec = json.loads((self.dest / "comfy-build.yaml").read_text(encoding="utf-8"))
        self.assertIsNone(spec["id"])
        self.assertIsNone(spec["syncedRevision"])
        self.assertEqual(spec["definition"]["baseComfyVersion"], "v0.49.1")
        inventory = json.loads((self.dest / "inventory.template.json").read_text(encoding="utf-8"))
        self.assertFalse(inventory["verified"])
        self.assertFalse(inventory["prores"])
        self.assertEqual(inventory["endpoint"], "")
        self.assertIn("ZuraDirectorTimelineAssets", inventory["nodes"])
        self.assertIn("ZuraSaveProRes4444", inventory["nodes"])
        self.assertEqual("LTXDirector" in inventory["nodes"], engine != "h3")
        self.assertEqual("MiniMaxH3DirectorCS" in inventory["nodes"], engine != "ltx")
        self.assertEqual(inventory["modelSha256"], {m["filename"]:m["sha256"] for m in spec["definition"]["models"]})
        return receipt, spec["definition"]

    def test_exact_models_and_packs(self):
        receipt, definition = self.build()
        self.assertEqual(receipt["modelCount"], 11)
        self.assertEqual(receipt["modelBytes"], 104341149655)
        pins = {obj["filename"]:obj for obj in definition["models"]}
        self.assertEqual(set(pins), set(recipe.H3 + recipe.LTX))
        self.assertEqual(pins[recipe.H3_VAE]["sha256"], "9bb2d96f218c76babd85e0611b85ca8fb330a90546c01a0005e8a58a59593410")
        for model in pins.values():
            self.assertRegex(model["sourceUri"], r"^https://huggingface\.co/[^/]+/[^/]+/resolve/[a-f0-9]{40}/")
            self.assertRegex(model["sha256"], r"^[a-f0-9]{64}$")
        for node in definition["customNodes"]:
            if node["name"] == recipe.PACK:
                self.assertEqual(node["localPath"], recipe.PACK)
                continue
            self.assertRegex(node["gitRef"], r"^[a-f0-9]{40}$")
        self.assertEqual({n["name"] for n in definition["customNodes"]},
                         {recipe.PACK,"WhatDreamsCost-ComfyUI","minimaxh3-director","ComfyUI-VideoHelperSuite","ComfyUI-KJNodes"})
        with self.assertRaises(FileExistsError):
            self.build()

    def test_no_silent_decoder_choice(self):
        with self.assertRaises(ValueError):
            self.build("h3", None)
        receipt, definition = self.build("h3", "comfy-org")
        self.assertEqual(receipt["modelCount"], 7)
        self.assertNotIn("WhatDreamsCost-ComfyUI", str(definition))
        vae = next(m for m in definition["models"] if m["filename"] == recipe.H3_VAE)
        self.assertIn("Comfy-Org/MiniMax-H3", vae["sourceUri"])
        self.assertEqual(vae["sha256"], "52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e")

    def test_ltx_only(self):
        receipt, definition = self.build("ltx", None)
        self.assertEqual(receipt["modelCount"], 4)
        self.assertNotIn("minimax", str(definition).lower())
        self.assertIn("WhatDreamsCost-ComfyUI", str(definition))

    @unittest.skipUnless(shutil.which("node"), "Node.js required for actual Studio graph builders")
    def test_native_timed_graphs_fit_inventory(self):
        self.build()
        inv = json.loads((self.dest / "inventory.template.json").read_text(encoding="utf8"))
        script = """
import {buildDirectorGraph} from './web/director_recipes.js';
const clips=[
  {kind:'image',id:'still',startFrame:0,endFrame:1,asset:{file:'zura_director/fixture.png',width:640,height:384}},
  {kind:'prompt',id:'direction',startFrame:1,endFrame:70,text:'Move forward'},
  {kind:'video',id:'footage',startFrame:70,endFrame:101,trimStart:3,videoDurationFrames:160,
   asset:{file:'genj_studio/'+'b'.repeat(32)+'/reference.mp4',duration:6,width:640,height:384},strength:1}
];
console.log(JSON.stringify(['h3','ltx'].map(engine=>buildDirectorGraph({
  engine,prompt:'Follow this moving plate',timedGuides:engine==='h3',width:640,height:384,
  frames:101,fps:24,seed:42,steps:8,clips
}))));
"""
        result = subprocess.run(["node","--input-type=module"], cwd=ROOT, text=True,
                                input=script, capture_output=True, check=True, timeout=20)
        graphs = json.loads(result.stdout)
        for graph, native_frames in zip(graphs, (107,105), strict=True):
            self.assertEqual(graph["director"]["inputs"]["duration_frames"], native_frames)
            self.assertIn("Move forward", json.dumps(graph["director"]["inputs"]))
            kinds = {n["class_type"] for n in graph.values()}
            self.assertTrue({"LoadImage","VHS_LoadVideoFFmpeg","GetImagesFromBatchIndexed"} <= kinds)
            self.assertFalse(kinds - set(inv["nodes"]))
            models = {v for n in graph.values() for k,v in n["inputs"].items()
                      if k in {"unet_name","lora_name","clip_name","vae_name"}}
            self.assertTrue(models)
            self.assertFalse(models - set(inv["models"]))

    def test_minimal_pack(self):
        receipt, _ = self.build()
        pack = self.dest / "custom_nodes" / recipe.PACK
        files = {p.relative_to(pack).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                 for p in pack.rglob("*") if p.is_file()}
        self.assertEqual(files,receipt["workerSha256"])
        self.assertEqual(set(files), {"LICENSE","__init__.py","artist_studio/__init__.py",
            "artist_studio/director_cloud_graph.py","artist_studio/hdr_prores.py",
            "artist_studio/model_downloads.py","paintout/__init__.py","paintout/media_tools.py"})
        with patch.dict(sys.modules):
            spec = importlib.util.spec_from_file_location(recipe.PACK, pack / "__init__.py")
            mod = importlib.util.module_from_spec(spec)
            sys.modules[recipe.PACK] = mod
            spec.loader.exec_module(mod)
            self.assertEqual(set(mod.NODE_CLASS_MAPPINGS), {"ZuraDirectorTimelineAssets","ZuraSaveProRes4444"})
            helper = mod.NODE_CLASS_MAPPINGS["ZuraDirectorTimelineAssets"]()
            source = {"audioSegments":[], "segments":[{"type":"image","imageFile":"asset-0.png","start":0,"length":1}],
                      "motionSegments":[{"type":"video","videoFile":"asset-1.mp4","start":70,"length":31}]}
            actual = json.loads(helper.resolve(json.dumps(source), asset_0="scene.png", asset_1="video.mp4")[0])
            source["segments"][0]["imageFile"] = "scene.png"
            source["motionSegments"][0]["videoFile"] = "video.mp4"
            self.assertEqual(actual, source)

    @unittest.skipUnless(shutil.which("ffmpeg") and importlib.util.find_spec("av"), "FFmpeg and PyAV required")
    def test_worker_export(self):
        self.build()
        script = """
import av, numpy as np
from pathlib import Path
from zura_director_worker.artist_studio.hdr_prores import write_prores4444, inspect_prores4444, make_sdr_preview
p = Path('proof.mov')
write_prores4444(np.full((4,72,128,3),0.5,dtype=np.float32), p, width=128, height=72,
                 count=4, fps=24, source_space='srgb_display')
assert inspect_prores4444(p)['codec']=='prores4444'
for f in [p,make_sdr_preview(p)]:
    with av.open(str(f)) as video:
        assert len(list(video.decode(video=0))) == 4
"""
        subprocess.run([sys.executable, "-B", "-c", script], cwd=self.dest, check=True,
                       env={**os.environ,"PYTHONPATH":str(self.dest/"custom_nodes")},timeout=30)

    @unittest.skipUnless(os.environ.get("COMFY_BUILD_CLI"), "Provide the path to Comfy CLI 1.30.0 or newer")
    def test_offline_cli_validation(self):
        for engine, vae in (("ltx",None),("h3","kijai"),("both","kijai"),("both","comfy-org")):
            with self.subTest(engine=engine,vae=vae):
                self.dest = self.dest.parent / f"{engine}-{vae}"
                self.build(engine,vae)
                result = subprocess.run([os.environ["COMFY_BUILD_CLI"],"build","validate",str(self.dest/"comfy-build.yaml")],
                                        check=True,capture_output=True,text=True,timeout=30)
                data = json.loads(result.stdout)
                self.assertTrue(data["ok"])
                self.assertFalse(data["data"]["remote"])


if __name__ == "__main__":
    unittest.main()
