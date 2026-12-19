"""Read the Studio recipe from JS and exercise Director conversion without a GPU, account or network."""
import copy
import importlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import AsyncMock, Mock, patch

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
pkg = types.ModuleType("_zura_h3_graph_tests")
pkg.__path__ = [str(ROOT / "artist_studio")]
sys.modules[pkg.__name__] = pkg
shared = importlib.import_module(pkg.__name__ + ".director_shared_graph")
models = importlib.import_module(pkg.__name__ + ".director_shared_models")


def recipe(clips, **fields):
    cfg = dict(engine="h3", timedGuides=True, width=512, height=288, frames=101, fps=24,
               prompt="Wide shot", clips=clips, seed=42)
    cfg.update(fields)
    code = """import {buildDirectorGraph} from './web/director_recipes.js';
    import {readFileSync} from 'node:fs';
    console.log(JSON.stringify(buildDirectorGraph(JSON.parse(readFileSync(0,'utf8')))));"""
    return json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e", code], cwd=ROOT, input=json.dumps(cfg).encode()))


@unittest.skipUnless(shutil.which("node"), "Requires Node to assemble the Studio recipe")
class SharedH3Tests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.media = self.root / "zura_director"
        self.media.mkdir()
        self.stage = self.root / "staged"
        Image.new("RGB", (512, 288), "blue").save(self.media / "start.png")
        (self.media / "clip.mp4").write_bytes(b"VHS reference")
        (self.media / "cue.wav").write_bytes(b"source audio")
        self.still = dict(kind="image", startFrame=0, endFrame=1, asset={"file": "zura_director/start.png"})
        self.direction = dict(kind="prompt", startFrame=1, endFrame=70, text="Dolly left.")
        self.motion = dict(kind="video", startFrame=70, endFrame=101, trimStart=2,
                           asset={"file": "zura_director/clip.mp4", "duration": 2})
        self.sound = dict(kind="audio", startFrame=24, endFrame=48, asset={"file": "zura_director/cue.wav"})
        self.plan = dict(prompt="Wide shot. [Shot 1] Dolly left.", length=107,
                         ref_mode_on=False, events=[])
        native = Mock()
        self.compiler = native.plan.plan_timeline
        self.compiler.return_value = self.plan
        p = patch.object(shared.media, "_director_module", return_value=native)
        p.start()
        self.addCleanup(p.stop)

    def test_timed_shot_keeps_guide_chain_clock_audio_and_delivery(self):
        graph = recipe([self.still, self.direction, self.motion, self.sound])
        before = copy.deepcopy(graph)

        def prepare(inputs, dest):
            cues = json.loads(inputs["timeline_data"])["audioSegments"]
            self.assertEqual((24, 24), (cues[0]["start"], cues[0]["length"]))
            self.assertEqual((self.media / "cue.wav").resolve(), Path(cues[0]["audioFile"]))
            dest.write_bytes(b"prepared mix")
            return dest

        with patch.object(shared.media, "prepare_director_audio", side_effect=prepare):
            flow, files = shared.compile_shared_graph(graph, self.root, self.stage)
        self.assertEqual(graph, before)
        self.assertEqual(self.compiler.call_args.args[0]["segments"][1]["prompt"], "Dolly left.")
        self.assertEqual(flow["cloud_condition"]["inputs"]["prompt"], self.plan["prompt"])
        self.assertEqual(flow["cloud_condition"]["class_type"], "MiniMaxH3ImageToVideo")
        self.assertEqual(flow["cloud_condition"]["inputs"]["length"], 107)
        self.assertEqual(flow["timeline_length"]["inputs"]["length"], 101)
        self.assertEqual(flow["timeline_audio"]["inputs"]["duration"], 101 / 24)
        self.assertEqual(flow["trim_audio"]["inputs"]["audio"], ["cloud_mix", 0])
        self.assertEqual(flow["audio_guide"]["inputs"]["audio"], ["trim_audio", 0])
        visual = [n["inputs"] for n in flow.values() if n["class_type"] == "MiniMaxH3AddGuide"
                  and "image" in n["inputs"]]
        self.assertEqual([g["frame_idx"] for g in visual], [0, 70, 92, 97, 100])
        self.assertTrue(all(g["latent"] == ["cloud_condition", 1] for g in visual))
        self.assertEqual(set(files), {"zura_director/start.png", "zura_director/clip.mp4", "prepared:cloud_mix.wav"})
        self.assertEqual(flow["save"]["inputs"]["format.codec"], "prores")
        self.assertEqual(flow["save"]["inputs"]["format"], "mov")
        bound = shared.bind_shared_media(flow, {k: f"asset{i}{v.suffix}" for i, (k, v) in enumerate(files.items())})
        self.assertNotIn("zura_director/", json.dumps(bound))
        self.assertNotIn("timeline_data", json.dumps(bound))
        for node in bound.values():
            for value in node["inputs"].values():
                if isinstance(value, list):
                    self.assertIn(value[0], bound)
        with self.assertRaisesRegex(ValueError, "missing"):
            shared.bind_shared_media(flow, {})

    def test_paired_endpoints_are_processed_as_separate_keyframes(self):
        graph = recipe([self.still, dict(self.still, startFrame=106, endFrame=107)], frames=107)
        seg = {"imageFile": self.still["asset"]["file"]}
        self.plan["events"] = [dict(role=r, kind="image", seg=seg) for r in ("first", "last")]
        flow, files = shared.compile_shared_graph(graph, self.root, self.stage)
        self.assertEqual(len(files), 2)
        self.assertTrue(all(path.parent == self.stage and path.is_file() for path in files.values()))
        cond = flow["cloud_condition"]["inputs"]
        self.assertNotEqual(cond["first_frame"], cond["last_frame"])
        self.assertNotIn("zura_director/", json.dumps(flow))

    def test_no_silent_retiming_or_dropped_reference(self):
        graph = recipe([self.motion])
        self.plan["length"] = 124
        with self.assertRaisesRegex(ValueError, "grid"):
            shared.compile_shared_graph(graph, self.root, self.stage)
        graph = recipe([self.motion], timedGuides=False)
        self.plan.update(length=107, ref_mode_on=True, ref_image_slots=[], ref_video_segs=[], ref_audio_segs=[])
        with self.assertRaisesRegex(ValueError, "drop a cue"):
            shared.compile_shared_graph(graph, self.root, self.stage)

    def test_never_substitute_a_same_name_file_from_the_live_input_folder(self):
        native = Mock()
        native.resolve_input_path.return_value = str(self.root / "different" / "cue.wav")
        with self.assertRaisesRegex(ValueError, "source changed"):
            shared.media._check_input(native, str((self.media / "cue.wav").resolve()))

    def test_reject_unwired_motion_and_audio(self):
        for field, cue, expected in (("motionSegments", {"videoFile": "zura_director/clip.mp4", "type": "video"}, "motion cue"),
                                     ("audioSegments", {"audioFile": "zura_director/cue.wav", "type": "audio"}, "mix")):
            graph = recipe([self.direction])
            inputs = graph["director"]["inputs"]
            t = json.loads(inputs["timeline_data"])
            t[field] = [dict(cue, start=1, length=2)]
            inputs["timeline_data"] = json.dumps(t)
            with self.assertRaisesRegex(ValueError, expected):
                shared.compile_shared_graph(graph, self.root, self.stage)


class AdapterTests(unittest.IsolatedAsyncioTestCase):
    async def test_timed_fl2va_needs_no_asset_query(self):
        client = Mock(_json=AsyncMock())
        await models.prepare_shared_models({"turbo": {"class_type": "LoraLoaderModelOnly",
                                         "inputs": {"lora_name": "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors"}}}, client)
        client._json.assert_not_awaited()

    async def test_use_only_the_pinned_personal_adapter(self):
        graph = {"turbo": {"class_type": "LoraLoaderModelOnly", "inputs": {"lora_name": models._NAME}}}
        asset = {"size": models._SIZE, "hash": models._CATALOGUE_HASH, "loader_path": "project__" + models._NAME}
        client = Mock(_json=AsyncMock(return_value={"assets": [dict(asset, hash="different")]}))
        with self.assertRaisesRegex(models.CloudError, "Ref2VA"):
            await models.prepare_shared_models(graph, client)
        client._json.return_value = {"assets": [None, dict(asset, loader_path="../other"), asset]}
        await models.prepare_shared_models(graph, client)
        self.assertEqual(graph["turbo"]["inputs"]["lora_name"], asset["loader_path"])


if __name__ == "__main__":
    unittest.main()
