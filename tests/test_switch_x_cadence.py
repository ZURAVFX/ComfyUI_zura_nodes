"""CPU-only SwitchX round trips from a real CFR source and numbered H3 frames."""
from fractions import Fraction
import importlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import av
import numpy as np
import torch  # Load native extensions once, before temporarily patching sys.modules.

package = types.ModuleType("_switch_x_timing")
package.__path__ = [str(Path(__file__).resolve().parents[1] / "artist_studio")]
sys.modules[package.__name__] = package
media = importlib.import_module(package.__name__ + ".switch_x_media")
routes = importlib.import_module(package.__name__ + ".switch_x_routes")


class SwitchTimingTests(unittest.TestCase):
    def test_keep_contour_tracks_source_instead_of_generated_jitter(self):
        keep = importlib.import_module(package.__name__ + ".switch_x_edges").keep_contour
        for frame, drift in enumerate((-2, 2, -1, 2, -2, 1)):
            # The matte moves across a processing tile boundary. The model's
            # darker relit background must replace every trace of the old one.
            x = 381 + frame
            alpha = np.zeros((112, 640), np.float32)
            alpha[:, x:] = 1
            alpha[:, x] = .5
            source = np.full((*alpha.shape, 3), .4, np.float32)
            source[:, :x] = .9
            source[:, x] = .65
            source[:, x+6:x+8] = .25
            render = np.full_like(source, .1)
            render[:, x+drift:] = .5
            result = keep(source, render, alpha)
            self.assertEqual(np.argmax(result[60, :, 0] > .4), x + 1)
            self.assertAlmostEqual(float(result[60, x, 0]), .30, delta=.01)
            self.assertAlmostEqual(float(result[60, x+6, 0]), .35, delta=.01)
            self.assertTrue(np.array_equal(result[:, :x-10], render[:, :x-10]))
            self.assertTrue(np.array_equal(result[:, x+30:], render[:, x+30:]))

    def test_no_contour_keeps_generated_frame(self):
        keep = importlib.import_module(package.__name__ + ".switch_x_edges").keep_contour
        rgb = np.zeros((64, 96, 3), np.float32)
        for level in (0, 1):
            self.assertIs(keep(1-rgb, rgb, np.full(rgb.shape[:2], level, np.float32)), rgb)
        with self.assertRaisesRegex(ValueError, "raster"):
            keep(rgb, rgb, rgb[:, :-1, 0])

    def test_h3_padding_excluded_and_nearest_real_endpoints(self):
        for count, rate in [(48, 24), (50, 25), (60, Fraction(30000, 1001)),
                            (48, Fraction(24000, 1001)), (120, 60), (24, 12)]:
            with self.subTest(rate=rate):
                n = media.native_count(count, rate)
                self.assertEqual(n, 48)
                outgoing = [media.sample_index(i, count, rate, n, 24) for i in range(n)]
                restored = list(media.native_frames(iter(range(56)), count, rate))
                for mapping, expected in [(outgoing, count), (restored, n)]:
                    self.assertEqual(mapping[0], 0)
                    self.assertEqual(mapping[-1], expected - 1)
                    self.assertEqual(mapping, sorted(mapping))
                self.assertEqual(len(restored), count)
                if count == n:
                    self.assertEqual(restored, list(range(count)))
        with self.assertRaisesRegex(ValueError, "ended"):
            list(media.native_frames(iter(range(47)), 50, 25))

    def test_reject_mask_on_different_clock(self):
        with patch.object(routes, "input_path", side_effect=Path), patch.object(
            routes, "source_info", side_effect=[(640, 416, 48, Fraction(24)),
                                                (640, 416, 48, Fraction(24000, 1001))]
        ), self.assertRaisesRegex(ValueError, "frame rate"):
            routes.build(dict(source="source.mov", matte="mask.mov"))

    def test_subject_detail_guides_follow_the_wide_pass(self):
        latest = types.ModuleType("comfy_api.latest")
        latest.io = types.SimpleNamespace(ComfyNode=object, Custom=lambda name: name)
        with patch.dict(sys.modules, {"comfy_api.latest": latest}):
            detail = importlib.import_module(package.__name__ + ".subject_detail")
            rate = Fraction(30000, 1001)
            review = dict(plate="wide.mov", frames=60, rect=[0, 0, 400, 360], padding=8, signature="sig")
            with patch.object(detail, "generated_plate", side_effect=Path), patch.object(
                detail, "plate_signature", return_value="sig"
            ), patch.object(detail, "input_path", side_effect=Path), patch.object(
                detail, "source_info", return_value=(640, 416, 60, rate)
            ), patch.object(detail, "active_picture", return_value=None):
                graph, _ = detail.detail_graph(review, .5, seconds=1, performance="actor.mov",
                                               face="face.mov", dialogue="speech.wav")
                full, _ = detail.detail_graph(review, .5, seconds=1, performance="actor.mov", steps=40)
            self.assertEqual(graph["schedule"]["inputs"]["steps"], 10)
            self.assertEqual(graph["schedule"]["inputs"]["denoise"], .54)
            self.assertEqual(sum(n["class_type"] == "LoraLoaderModelOnly" for n in graph.values()), 1)
            self.assertEqual(full["schedule"]["inputs"]["steps"], 40)
            self.assertEqual(full["schedule"]["inputs"]["denoise"], .50)
            self.assertFalse(any(n["class_type"] == "LoraLoaderModelOnly" for n in full.values()))
            self.assertEqual(graph["detail_1_performance"]["inputs"]["target_fps"], str(rate))
            self.assertEqual(graph["detail_2_expression"]["inputs"]["target_fps"], str(rate))
            self.assertEqual(graph["detail_2_voice_window"]["inputs"]["start"], float(25 / rate))
            self.assertEqual(graph["detail_2_voice_clock"]["inputs"]["speed"], float(24 / rate))
            self.assertEqual(sum(n["inputs"]["count"] for n in graph.values()
                                 if n["class_type"] == "ZuraSwitchXStoreSegment"), 60)

    @unittest.skipUnless(shutil.which("ffmpeg"), "Needs ffmpeg")
    def test_real_master_and_preview_have_source_clock_and_audio(self):
        latest = types.ModuleType("comfy_api.latest")
        latest.io = types.SimpleNamespace(ComfyNode=object, Custom=lambda name: name)
        mm = types.ModuleType("comfy.model_management")
        mm.throw_exception_if_processing_interrupted = lambda: None
        with patch.dict(sys.modules, {"comfy_api.latest": latest, "comfy.model_management": mm}):
            nodes = importlib.import_module(package.__name__ + ".switch_x_nodes")
            with tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                for rate in (Fraction(24000, 1001), Fraction(30000, 1001), Fraction(25)):
                    count = 48
                    source = root / "source.mov"
                    subprocess.run([
                        "ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
                        f"testsrc2=size=64x64:rate={rate}", "-itsoffset", "0.125",
                        "-f", "lavfi", "-i", "sine=frequency=800:sample_rate=48000:duration=3",
                        "-frames:v", str(count), "-c:v", "libx264", "-c:a", "pcm_s16le", str(source),
                    ], check=True)
                    real = media.native_count(count, rate)
                    frames = (np.full((64, 64, 3), i / 60, np.float32) for i in range(56))
                    master, preview = nodes.render_master(source, frames, 64, root, False, source, native=True)
                    for path in (master, preview):
                        with self.subTest(rate=rate, path=path), av.open(str(path)) as movie:
                            stream = movie.streams.video[0]
                            self.assertEqual(stream.average_rate, rate)
                            decoded = list(movie.decode(video=0))
                            self.assertEqual(len(decoded), count)
                            self.assertEqual([f.pts * f.time_base for f in decoded],
                                             [i / rate for i in range(count)])
                            last = decoded[-1].to_ndarray(format="rgb24").mean()
                            self.assertAlmostEqual(last, (real - 1) * 255 / 60, delta=3)
                    with av.open(str(master)) as movie:
                        sound = np.concatenate([f.to_ndarray().ravel() for f in movie.decode(audio=0)])
                        self.assertEqual(len(sound), round(count * 48000 / rate))
                        self.assertFalse(sound[:5900].any())
                        self.assertTrue(sound[6100:6600].any())


if __name__ == "__main__":
    unittest.main()
