"""Offline checks against Studio's real LTX recipe builder. No worker or account."""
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

import numpy as np
from PIL import Image
from scipy.io import wavfile


ROOT = Path(__file__).resolve().parents[1]
package = types.ModuleType("_zura_shared_ltx_tests")
package.__path__ = [str(ROOT / "artist_studio")]
sys.modules[package.__name__] = package
shared = importlib.import_module(package.__name__ + ".director_shared_ltx")
bind = importlib.import_module(package.__name__ + ".director_shared_graph").bind_shared_media


def clip(kind, name, start, end, **fields):
    return dict(kind=kind, asset={"file": "zura_director/" + name}, startFrame=start, endFrame=end, **fields)


def graph(clips, **fields):
    shot = dict(engine="ltx", width=512, height=288, frames=101, fps=24, prompt="Wide shot", clips=clips)
    shot.update(fields)
    code = """import {buildDirectorGraph} from './web/director_recipes.js';
    import {readFileSync} from 'node:fs';
    console.log(JSON.stringify(buildDirectorGraph(JSON.parse(readFileSync(0, 'utf8')))));"""
    return json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e", code], input=json.dumps(shot).encode(), cwd=ROOT))


@unittest.skipUnless(shutil.which("node"), "Requires Node for the native Studio graph builder")
class SharedLTXTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.inputs = self.root / "zura_director"
        self.inputs.mkdir()
        Image.new("RGB", (48, 48), "blue").save(self.inputs / "still.png")
        (self.inputs / "motion.mp4").write_bytes(b"test only - passed through to VHS")
        self.audio = np.full((44100, 2), 0.25, dtype=np.float32)
        self.audio[22050:] = [0.5, -0.5]
        wavfile.write(self.inputs / "tone.wav", 44100, self.audio)

    def compile(self, native):
        original = copy.deepcopy(native)
        result, files = shared.compile_shared_ltx(native, self.root, self.root / "stage")
        self.assertEqual(native, original)
        self.assertEqual(result["save"]["inputs"]["format.codec"], "prores")
        self.assertEqual(result["save"]["inputs"]["format"], "mov")
        self.assertEqual(result["video"]["inputs"]["chroma_subsampling"], "444")
        self.assertNotIn("guide", result)
        self.assertNotIn("start_frame", result["director"]["inputs"])
        bound = bind(result, {key: "remote_" + str(i) + path.suffix for i, (key, path) in enumerate(files.items())})
        self.assertNotIn("zura_director/", json.dumps(bound))
        self.assertNotIn("prepared:", json.dumps(bound))
        for node in result.values():
            for value in node["inputs"].values():
                if isinstance(value, list):
                    self.assertIn(value[0], result)
                    if value[0] == "director":
                        self.assertIn(value[1], (0, 1, 2))
        return result, files

    def test_101_frame_timeline_keeps_visual_guides_direction_sound_and_delivery(self):
        native = graph([
            clip("image", "still.png", 0, 1, strength=0.65),
            dict(kind="prompt", startFrame=1, endFrame=70, text="Slow pan"),
            clip("video", "motion.mp4", 70, 101, trimStart=3, videoDurationFrames=48, strength=0.8),
            clip("audio", "tone.wav", 2, 14, trimStart=12, audioDurationFrames=24),
        ])
        out, files = self.compile(native)
        for key in native:
            if key.startswith("plate_") or key in ("timeline_length", "timeline_audio", "freeze_audio", "encode_audio"):
                self.assertEqual(native[key], out[key])
        self.assertEqual(out["timeline_length"]["inputs"]["length"], 101)
        self.assertEqual(out["director"]["inputs"]["segment_lengths"], "1,69,35")
        self.assertEqual(out["director"]["inputs"]["local_prompts"], "Wide shot | Slow pan | Wide shot")
        self.assertEqual(out["trim_audio"]["inputs"]["audio"], ["ltx_mix", 0])
        self.assertEqual(set(files), {"zura_director/still.png", "zura_director/motion.mp4", "prepared:ltx_mix.wav"})
        sr, audio = wavfile.read(files["prepared:ltx_mix.wav"])
        self.assertEqual(sr, 44100)
        self.assertEqual(audio.shape, (192938, 2))
        np.testing.assert_array_equal(audio[:3675], 0)
        np.testing.assert_array_equal(audio[3675:25725], self.audio[22050:])
        np.testing.assert_array_equal(audio[25725:], 0)

    def test_windowed_single_frame_guides_and_generated_audio(self):
        native = graph([clip("image", "still.png", 12, 13, strength=0.4),
                        clip("image", "still.png", 60, 61)], startFrame=12, frames=49)
        out, files = self.compile(native)
        self.assertEqual(len(files), 1)
        self.assertEqual(out["ltx_still_0_guide"]["inputs"]["frame_idx"], 0)
        self.assertEqual(out["ltx_still_0_guide"]["inputs"]["strength"], 0.4)
        self.assertEqual(out["ltx_still_1_guide"]["inputs"]["frame_idx"], 48)
        self.assertEqual(out["guider"]["inputs"]["model"], ["director", 0])
        self.assertEqual(out["av_latent"]["inputs"]["video_latent"], ["ltx_still_1_guide", 2])
        self.assertEqual(out["av_latent"]["inputs"]["audio_latent"], ["ltx_audio", 0])
        self.assertEqual(out["ltx_audio"]["inputs"]["frames_number"], 49)

    def test_retimed_end_marker_uses_last_native_sample(self):
        native = graph([clip("image", "still.png", 3, 4, isEndFrame=True)], fps=12, frames=20)
        out, _ = self.compile(native)
        self.assertEqual(out["ltx_still_0_guide"]["inputs"]["frame_idx"], 7)

    def test_delivery_only_loader_cannot_hide_a_missing_guide(self):
        native = graph([clip("video", "motion.mp4", 2, 21, videoDurationFrames=30, useOriginal=True)])
        self.assertIn("original_0_read", native)
        (self.inputs / "substitute.mp4").touch()
        native["plate_0_read"]["inputs"]["video"] = "zura_director/substitute.mp4"
        with self.assertRaisesRegex(ValueError, "missing its timed plate loader"):
            self.compile(native)

    def test_no_cues_has_no_files_and_keeps_text_and_model(self):
        out, files = self.compile(graph([]))
        self.assertFalse(files)
        self.assertEqual(out["director"]["inputs"]["global_prompt"], "Wide shot")
        self.assertEqual(out["guider"]["inputs"]["positive"], ["director", 1])
        self.assertEqual(out["av_latent"]["inputs"]["video_latent"], ["director", 2])

    def test_delivery_clock_and_locked_frames_do_not_change(self):
        native = graph([clip("image", "still.png", 0, 5, useOriginal=True),
                        clip("audio", "tone.wav", 1, 11, trimStart=2, audioDurationFrames=30),
                        clip("audio", "tone.wav", 2, 11, trimStart=2, audioDurationFrames=30)],
                       fps=30, frames=62)
        out, files = self.compile(native)
        for key in ("timeline_rate", "timeline_join_0", "original_0_hold", "timeline_audio"):
            self.assertEqual(out[key], native[key])
        self.assertEqual(out["video"]["inputs"]["fps"], 30)
        sr, audio = wavfile.read(files["prepared:ltx_mix.wav"])
        self.assertEqual(sr, 44100)
        np.testing.assert_array_equal(audio[0], 0)
        np.testing.assert_array_equal(audio[1500], 0.25)
        np.testing.assert_array_equal(audio[3000], 0.5)

    def test_missing_audio_or_unrepresentable_guidance_refuses_submission(self):
        native = graph([clip("audio", "tone.wav", 0, 6)])
        (self.inputs / "tone.wav").write_bytes(b"not audio")
        with self.assertRaisesRegex(ValueError, "sound cue"):
            self.compile(native)
        native = graph([clip("video", "motion.mp4", 2, 21, videoDurationFrames=30)])
        node = native["director"]["inputs"]
        timeline = json.loads(node["timeline_data"])
        timeline["motionSegments"][0]["videoFile"] = "zura_director/unmatched.mp4"
        (self.inputs / "unmatched.mp4").touch()
        node["timeline_data"] = json.dumps(timeline)
        with self.assertRaisesRegex(ValueError, "missing its timed plate loader"):
            self.compile(native)
        native = graph([])
        native["director"]["inputs"]["segment_lengths"] = "45"
        with self.assertRaisesRegex(ValueError, "prompt timing"):
            self.compile(native)


if __name__ == "__main__":
    unittest.main()
