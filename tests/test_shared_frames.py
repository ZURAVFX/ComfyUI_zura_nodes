"""Offline comparisons with the three real Studio endpoint graph builders."""

import importlib.util
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("shared_frames", ROOT / "artist_studio/shared_frames.py")
frames = importlib.util.module_from_spec(spec)
spec.loader.exec_module(frames)


@unittest.skipUnless(shutil.which("node"), "Node is required to run the original graph builders")
class SharedFramesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        script = """
        import {ENDPOINT_RECIPES} from './web/video_recipe_catalog.js';
        const cases={};
        for (const recipe of ENDPOINT_RECIPES) {
          const c={first:{file:'zura_frames/first.png'},prompt:'Reverse dolly',width:512,height:288,
                   frames:recipe.defaultFrames,steps:recipe.defaultSteps,seed:0};
          const last={file:'zura_frames/last picture.jpg'};
          const shots={first:c,pair:{...c,last},restore:{...c,last,outputWidth:510,outputHeight:284},
            equal:{...c,last,outputWidth:512,outputHeight:288},maximum:{...c,last,frames:recipe.maxFrames}};
          if (recipe.id!=='wan')shots.audio={...c,audio:{file:'zura_frames/audio.wav'},audioEnabled:true};
          if (recipe.id==='ltx'){shots.fast={...c,fast:true};shots.two={...c,twoStage:true};}
          if (recipe.id==='h3')shots.more={...c,steps:20};
          if (recipe.id==='wan')shots.tiled={...c,lowMemoryDecode:true,fastFp8:false};
          const current=cases[recipe.id]={};
          for (const [key,shot] of Object.entries(shots))current[key]=recipe.build(shot,undefined,{shared:true});
          current.noPatch=recipe.build(c,{},{shared:true});
          current.pytorch=recipe.build(c,{ModelAttentionBackend:{input:{required:{attention:[['pytorch attention']]}}}},{shared:true});
        }
        console.log(JSON.stringify(cases));
        """
        cls.graphs = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script], cwd=ROOT))

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.inputs = self.root / "zura_frames"
        self.inputs.mkdir()
        Image.new("RGB", (512, 288), "blue").save(self.inputs / "first.png")
        Image.new("RGB", (512, 288), "orange").save(self.inputs / "last picture.jpg")

    def test_shipped_graphs_only_replace_delivery_and_map_wan_directory(self):
        for engine, variants in self.graphs.items():
            for case, graph in variants.items():
                if case in ("fast", "two", "audio"):
                    continue
                with self.subTest(engine=engine, case=case):
                    saved = deepcopy(graph)
                    report = frames.describe_frames(graph, self.root)
                    self.assertEqual(report["engine"], engine)
                    self.assertEqual(report["nodeCount"], len(graph))
                    needed = frames.frame_media(graph, self.root)
                    self.assertEqual(report["mediaCount"], 1 + int("last" in graph))
                    self.assertEqual(report["bytes"], sum(p.stat().st_size for p in needed.values()))
                    workflow, files = frames.compile_frames(graph, self.root, self.root / "staging")
                    self.assertEqual(files, needed)
                    self.assertEqual(graph, saved)
                    self.assertEqual(set(workflow), set(graph))
                    for key, node in workflow.items():
                        if key == "save":
                            self.assertEqual(node["class_type"], "SaveVideo")
                            self.assertEqual(node["inputs"]["format.codec"], "prores")
                            self.assertEqual(node["inputs"]["format"], "mov")
                            continue
                        expected = deepcopy(graph[key])
                        expected.pop("_meta", None)
                        if key == "video":
                            expected["inputs"].update(bit_depth=10, chroma_subsampling="444")
                        if engine == "wan" and key.endswith("_model"):
                            expected["inputs"]["unet_name"] = expected["inputs"]["unet_name"].split(chr(92))[-1]
                        self.assertEqual(node, expected)
                    delivery = frames.frame_delivery(graph)
                    self.assertEqual(delivery["fps"], 24)
                    self.assertEqual(delivery["silent"], engine == "wan")
                    self.assertEqual(
                        delivery["frames"],
                        (
                            {"wan": 361, "ltx": 361, "h3": 362}
                            if case == "maximum"
                            else {"wan": 81, "ltx": 49, "h3": 73}
                        )[engine],
                    )
                    self.assertEqual(
                        (delivery["width"], delivery["height"]), (510, 284) if case == "restore" else (512, 288)
                    )

    def test_rejects_additional_stages_and_reference_audio(self):
        for engine, key in [("h3", "audio"), ("ltx", "audio"), ("ltx", "fast"), ("ltx", "two")]:
            with self.subTest(engine=engine, key=key), self.assertRaises(ValueError):
                frames.compile_frames(self.graphs[engine][key], self.root, self.root)

    def test_rejects_modified_links_precision_timing_and_class_swaps(self):
        for engine, node, field, value in [
            ("wan", "high_model", "unet_name", "elsewhere/wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors"),
            ("wan", "low_sample", "start_at_step", 1),
            ("wan", "low_sample", "noise_seed", 3),
            ("wan", "endpoints", "end_image", ["fit_first", 0]),
            ("wan", "video", "audio", ["first", 0]),
            ("ltx", "guide_last", "frame_idx", 1),
            ("ltx", "guide_first", "strength", 1),
            ("ltx", "sigmas", "sigmas", "1,0"),
            ("ltx", "empty_video", "length", 48),
            ("h3", "fit_last", "image", ["first", 0]),
            ("h3", "endpoints", "length", 101),
            ("h3", "turbo", "lora_name", "other.safetensors"),
            ("h3", "noise", "noise_seed", True),
            ("h3", "scheduler", "steps", 41),
            ("h3", "model", "weight_dtype", "fp8_e4m3fn_fast"),
            ("h3", "save", "filename_prefix", "../other"),
            ("h3", "video", "fps", 60),
            ("ltx", "video", "images", ["decode", False]),
            ("ltx", "video", "color_space", "HLG"),
        ]:
            with self.subTest(engine=engine, node=node, field=field):
                graph = deepcopy(self.graphs[engine]["pair"])
                graph[node]["inputs"][field] = value
                with self.assertRaises(ValueError):
                    frames.describe_frames(graph, self.root)

    def test_rejects_detached_nodes_and_unreviewed_metadata(self):
        for change in ("extra", "link", "metadata", "title", "missing", "loader"):
            graph = deepcopy(self.graphs["h3"]["pair"])
            if change == "extra":
                graph["extra"] = deepcopy(graph["last"])
            if change == "link":
                graph["video"]["inputs"]["images"] = ["video", 0]
            if change == "metadata":
                graph["first"]["_meta"] = {"unexpected": 42}
            if change == "title":
                graph["first"]["_meta"] = {"title": ["first", 0]}
            if change == "missing":
                del graph["fit_last"]
            if change == "loader":
                graph["first"]["class_type"] = "LoadAudio"
            with self.subTest(change=change), self.assertRaises(ValueError):
                frames.frame_media(graph, self.root)

    def test_rejects_unsafe_missing_and_multi_frame_media(self):
        graph = deepcopy(self.graphs["ltx"]["pair"])
        (self.inputs / "not.png").write_bytes(b"no image")
        Image.new("RGB", (10, 10), "green").save(
            self.inputs / "animated.png", save_all=True, append_images=[Image.new("RGB", (10, 10), "red")]
        )
        for name in (
            "other/first.png",
            "zura_frames/../first.png",
            "zura_frames/missing.png",
            "zura_frames/first.png [output]",
            "zura_frames/first.exr",
            "zura_frames/a.png:stream.png",
            "zura_frames/a\\b.png",
            "zura_frames/not.png",
            "zura_frames/CON.png",
            "zura_frames/animated.png",
        ):
            graph["first"]["inputs"]["image"] = name
            with self.subTest(name=name), self.assertRaises(ValueError):
                frames.frame_media(graph, self.root)

    def test_deduplicates_the_same_source_and_blocks_hardlinks(self):
        graph = deepcopy(self.graphs["h3"]["pair"])
        graph["last"]["inputs"]["image"] = "zura_frames/first.png"
        self.assertEqual(frames.describe_frames(graph, self.root)["mediaCount"], 1)
        os.link(self.inputs / "first.png", self.root / "alias.png")
        with self.assertRaises(ValueError):
            frames.frame_media(graph, self.root)


if __name__ == "__main__":
    unittest.main()
