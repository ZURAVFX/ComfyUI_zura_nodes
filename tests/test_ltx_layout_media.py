"""Offline checks for the LTX Viewport Router media boundary."""
import base64
import hashlib
import importlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import av
from PIL import Image, PngImagePlugin

ROOT = Path(__file__).resolve().parents[1]
NAME = "_layout_fixture.artist_studio"
for name, path in [("_layout_fixture", ROOT), (NAME, ROOT / "artist_studio")]:
    module = types.ModuleType(name)
    module.__path__ = [str(path)]
    sys.modules[name] = module
layout = importlib.import_module(NAME + ".ltx_layout_media")
studio = types.ModuleType(NAME + ".studio")
sys.modules[NAME + ".studio"] = studio


def decode(uri):
    return base64.b64decode(uri.split(",", 1)[1], validate=True)


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.check = self.enterContext(patch.object(studio, "check_asset", create=True))
        self.look = {"id": "look", "asset_kind": "image"}
        self.source = {"id": "clip", "asset_kind": "video", "duration": 2.0,
                       "width": 512, "height": 288, "has_audio": True}
        self.config = {"engine": "local", "workflow_mode": "viewport", "length_mode": "custom",
                       "start": .25, "duration": .5, "resolution": 1280, "prompt": "Move right."}
        self.project = {"look_mode": "ready", "config": self.config, "source": self.source,
                        "starting_asset": self.look, "character": self.look}

    def test_dimensions_timing_and_one_based_frames(self):
        self.source.update(width=720, height=1280)
        self.config.update(resolution=1920, viewport_keyframes=[{"asset_id": "look", "frame": 12}])
        self.project["viewport_keyframes"] = [{"asset": self.look, "frame": 12}]
        plan = layout.viewport_plan(self.project)
        self.assertEqual((plan["width"], plan["height"], plan["frames"]), (1080, 1920, 12))
        self.assertEqual(plan["track"], (self.source, .25))
        self.assertEqual([item["frame"] for item in plan["refs"]], [0, 11])
        self.assertEqual(self.check.call_count, 3)
        for frame in [0, 1, 13]:
            self.project["viewport_keyframes"][0]["frame"] = frame
            with self.subTest(frame=frame), self.assertRaises(ValueError):
                layout.viewport_plan(self.project)

    def test_original_length_and_last_frame(self):
        self.config.update(length_mode="original", viewport_keyframes=[{"frame": 48, "asset_id": "look"}])
        self.project["viewport_keyframes"] = [{"frame": 48, "asset": self.look}]
        plan = layout.viewport_plan(self.project)
        self.assertEqual((plan["start"], plan["frames"], plan["refs"][-1]["frame"]), (0, 48, 47))
        self.source["duration"] = 16
        with self.assertRaisesRegex(ValueError, "360 frames"):
            layout.viewport_plan(self.project)

    def test_incompatible_settings_do_not_drop_inputs(self):
        for change in [{"engine": "h3"}, {"audio_id": "sound"}, {"delivery_mode": "enhanced1080"},
                       {"custom_loras": [{}]}, {"ltx_output": "hdr"}, {"resolution": 512},
                       {"viewport_pose_video": "pose"}, {"viewport_character_pose": True},
                       {"ae_frame_contract": {"frameCount": 12}}, {"viewport_footage_id": "clip"},
                       {"finished_frame_position": "last"}, {"duration": .001}, {"start": 2.1},
                       {"prompt": "x" * 5001}, {"viewport_keyframes": [{"frame": 5, "asset_id": "missing"}]}]:
            with self.subTest(change=next(iter(change))), self.assertRaises(ValueError):
                layout.viewport_plan({**self.project, "config": {**self.config, **change}})
        for change in [{"audio": {"id": "sound"}}, {"references": [self.look]},
                       {"source": {**self.source, "native_hdr_video": {}}},
                       {"starting_asset": {**self.look, "native_hdr": {}}},
                       {"viewport_footage": self.source}, {"viewport_keyframes": [{}] * 4},
                       {"look_mode": "build"}, {"character": {"id": "other"}}, {"opening_input": {"sha": "changed"}}]:
            with self.subTest(change=next(iter(change))), self.assertRaises(ValueError):
                layout.viewport_plan({**self.project, **change})
        self.check.assert_not_called()

    def test_data_uri_limit_includes_encoding(self):
        with patch.object(layout, "MAX_URI", 25), self.assertRaises(ValueError):
            layout._uri("video/mp4", b"abc")


@unittest.skipUnless(shutil.which("ffmpeg"), "FFmpeg required")
class MediaTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        image = self.folder / "look.png"
        text = PngImagePlugin.PngInfo()
        text.add_text("Comment", "private-image-note")
        Image.new("RGB", (320, 180), "orange").save(image, pnginfo=text)
        video = self.folder / "clip.mp4"
        # Only the middle half-second should be sent. Both excluded intervals are red.
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i",
                        "color=red:s=320x180:r=24:d=1,drawbox=c=blue:t=fill:enable='between(n,6,17)'",
                        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1",
                        "-metadata", "comment=private-video-note", "-c:v", "libx264", "-c:a", "aac", str(video)],
                       check=True, timeout=30)
        def asset(path, kind):
            return {"asset_kind": kind, "id": path.stem, "file": path.name,
                    "sha": hashlib.sha256(path.read_bytes()).hexdigest()}
        def verify(entry):
            path = self.folder / entry["file"]
            if hashlib.sha256(path.read_bytes()).hexdigest() != entry["sha"]:
                raise ValueError("changed")
            return path
        self.enterContext(patch.object(studio, "check_asset", side_effect=verify, create=True))
        self.project = {
            "source": {**asset(video, "video"), "duration": 1, "width": 320, "height": 180, "has_audio": True},
            "look_mode": "ready", "starting_asset": asset(image, "image"),
            "viewport_keyframes": [{"asset": asset(image, "image"), "frame": 11}],
            "config": {"workflow_mode": "viewport", "engine": "local", "resolution": 1280,
                       "length_mode": "custom", "start": .25, "duration": .5,
                       "viewport_keyframes": [{"asset_id": "look", "frame": 11}]}}
        self.plan = layout.viewport_plan(self.project)

    def test_trim_private_metadata_audio_and_silent_delivery(self):
        encoded, summary = layout.prepare(self.plan)
        self.assertEqual(summary, {"resolution": "1280×720", "ratio": "16:9", "duration": .5})
        payload = json.loads(encoded)
        self.assertEqual(set(payload), {"prompt", "look_uri", "keyframes", "video_uri"})
        self.assertEqual(payload["keyframes"][0]["time"], 10 / 24)
        self.assertEqual(payload["keyframes"][0]["image_uri"], payload["look_uri"])
        self.assertNotIn(b"private-image-note", decode(payload["look_uri"]))
        video = self.folder / "remote.mp4"
        video.write_bytes(decode(payload["video_uri"]))
        self.assertNotIn(b"private-video-note", video.read_bytes())
        with av.open(str(video)) as movie:
            self.assertFalse(movie.streams.audio)
            frames = list(movie.decode(video=0))
            self.assertEqual(len(frames), 12)
            self.assertTrue(all(frame.to_image().getpixel((30, 30))[2] > 220 for frame in frames))
        for sound in [True, False]:
            self.project["source"]["has_audio"] = sound
            plan = layout.viewport_plan(self.project)
            output = layout.deliver(video, plan, f"job-{sound}", self.folder)
            folder = self.folder / output["subfolder"]
            self.assertTrue((folder / output["preview"]["filename"]).is_file())
            with av.open(str(folder / output["filename"])) as master:
                stream = master.streams.video[0]
                self.assertEqual((stream.frames, stream.average_rate), (12, 24))
                self.assertEqual(stream.codec_context.profile, "4444")
                self.assertEqual(bool(master.streams.audio), sound)
                if sound:
                    self.assertEqual(sum(f.samples for f in master.decode(audio=0)), 24000)

    def test_transparent_pixels_and_off_ratio_keyframes_are_not_sent(self):
        path = self.folder / "extra.png"
        Image.new("RGBA", (320, 180), (123, 12, 6, 0)).save(path)
        with self.assertRaisesRegex(ValueError, "transparent"):
            layout._image(path, self.plan, 0)
        Image.new("RGB", (320, 320), "orange").save(path)
        with self.assertRaisesRegex(ValueError, "aspect ratio"):
            layout._image(path, self.plan, 11)

    def test_bad_result_or_changed_still_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "frame count"):
            layout.deliver(self.folder / "clip.mp4", self.plan, "bad", self.folder)
        with self.assertRaisesRegex(ValueError, "identity"):
            layout.deliver(self.folder / "clip.mp4", self.plan, "../escape", self.folder)
        (self.folder / "look.png").write_bytes(b"edited")
        with self.assertRaisesRegex(ValueError, "changed"):
            layout.prepare(self.plan)
        self.assertFalse(list(self.folder.rglob("*.mov")))


if __name__ == "__main__":
    unittest.main()
