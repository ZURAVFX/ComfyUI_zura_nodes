"""Source-clock tests for Local Plate, with real media and no model inference."""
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


package = types.ModuleType("plate_cadence_test")
package.__path__ = [str(Path(__file__).resolve().parents[1] / "paintout")]
sys.modules[package.__name__] = package
plate = importlib.import_module(package.__name__ + ".paintout")
media = importlib.import_module(package.__name__ + ".media")


def ffmpeg(*args):
    return subprocess.run(
        ["ffmpeg", "-v", "error", "-y", *map(str, args)],
        check=True, capture_output=True,
    ).stdout


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg required")
class PlateCadenceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_preserves_fractional_source_pts_trim_and_audio_offset(self):
        hz, start, count = 48000, 3, 9
        samples = np.random.default_rng(49).integers(-16000, 16000, size=hz, dtype="<i2")
        raw = self.root / "audio.s16"
        raw.write_bytes(samples.tobytes())
        source, target = self.root / "source.mov", self.root / "target.mov"
        for rate in (Fraction(24000, 1001), Fraction(30000, 1001), Fraction(25)):
            for delay in (0, hz // 5, hz * 3 // 4):
                with self.subTest(rate=rate, delay=delay):
                    video = ["-f", "lavfi", "-i", f"testsrc2=size=64x64:rate={rate}:duration=1"]
                    ffmpeg(*video, "-f", "s16le", "-ar", hz,
                           "-ac", 1, "-i", raw, "-af", f"asetpts=PTS+{delay}",
                           "-c:v", "libx264", "-c:a", "pcm_s16le", "-use_editlist", 1, source)
                    with av.open(str(source)) as original:
                        stream = original.streams.audio[0]
                        self.assertEqual(stream.start_time * stream.time_base, Fraction(delay, hz))
                    plate._check_plate_clock(str(source), source.stat().st_size,
                                             source.stat().st_mtime_ns, rate, start, count)
                    ffmpeg(*video, "-frames:v", count, "-c:v", "prores_ks", "-profile:v", 4,
                           "-pix_fmt", "yuv444p10le", target)
                    media.correct_video_clock(target, rate)
                    self.assertTrue(media.copy_source_audio(target, {
                        "source": {"kind": "video", "path": str(source)}, "fps": float(rate),
                        "fps_rational": str(rate), "start": start, "count": count,
                    }))
                    media._verify_delivery_clock(target, count, rate)
                    with self.assertRaisesRegex(ValueError, "consecutive frames"):
                        media._verify_delivery_clock(target, count + 1, rate)
                    with av.open(str(target)) as clip:
                        self.assertEqual(clip.streams.video[0].average_rate, rate)
                        self.assertEqual(
                            [frame.pts * frame.time_base for frame in clip.decode(video=0)],
                            [i / rate for i in range(count)],
                        )
                    actual = np.frombuffer(ffmpeg("-i", target, "-map", "0:a:0",
                                                  "-f", "s16le", "pipe:1"), dtype="<i2")
                    first, last = (round(i * hz / rate) for i in (start, start + count))
                    expected = np.pad(samples, (delay, 0))[first:last]
                    np.testing.assert_array_equal(actual, expected)

    def test_early_audio_end_pads_silence_without_trimming_video(self):
        src, dest = self.root / "short.mov", self.root / "result.mov"
        video = ["-f", "lavfi", "-i", "testsrc2=size=64x64:rate=25:duration=1"]
        ffmpeg(*video, "-f", "lavfi", "-i", "sine=frequency=550:sample_rate=48000:duration=0.1",
               "-c:v", "libx264", "-c:a", "pcm_s16le", src)
        ffmpeg(*video, "-frames:v", 8, "-c:v", "libx264", dest)
        media.copy_source_audio(dest, {
            "source": {"kind": "video", "path": str(src)}, "fps": 25, "start": 1, "count": 8,
        })
        with av.open(str(dest)) as clip:
            self.assertEqual(len(list(clip.decode(video=0))), 8)
        media._verify_delivery_clock(dest, 8, Fraction(25))
        pcm = np.frombuffer(ffmpeg("-i", dest, "-map", "0:a:0", "-f", "s16le", "pipe:1"),
                            dtype="<i2")
        self.assertEqual(len(pcm), 8 * 1920)
        self.assertTrue(pcm[:2880].any())
        self.assertFalse(pcm[2880:].any())

    def test_rejects_interior_timestamp_error_even_with_matching_average_rate(self):
        src = self.root / "variable.mkv"
        ffmpeg("-f", "lavfi", "-i", "testsrc2=size=64x64:rate=25:duration=1",
               "-vf", r"settb=1/1000,setpts=PTS+if(eq(N\,7)\,8\,0)",
               "-fps_mode", "passthrough", "-enc_time_base", "1/1000", "-c:v", "ffv1", src)
        with patch.object(plate, "resolve_input", return_value=src):
            desc = plate.describe(src)
            self.assertEqual(Fraction(desc["fps_rational"]), 25)
            with self.assertRaisesRegex(ValueError, "Variable frame timing"):
                plate._check_plate_interval(desc, 4, 8)

    def test_rejects_nearby_but_distinct_plate_and_mask_clocks(self):
        def describe(rate):
            return dict(kind="video", width=64, height=64, count=48, fps=float(rate),
                        fps_rational=str(rate), path="not-opened.mov")

        source = describe(Fraction(30000, 1001))
        mask = describe(Fraction(2997, 100))
        with patch.object(plate, "describe", return_value=source):
            with self.assertRaisesRegex(ValueError, "Mask/plate fps mismatch"):
                plate.ZuraPaintoutCrop().prepare("source.mov", mask, "srgb_display", 0, 8,
                                                25, 128, 768, 0, 0, "SDR (sRGB)")

    def test_exact_source_clock_survives_legacy_float_fallback(self):
        self.assertEqual(media._delivery_rate(30000 / 1001), Fraction(30000, 1001))
        rate = Fraction(24_000_001, 1_000_000)
        self.assertEqual(media._delivery_rate(str(rate)), rate)

    def test_sequence_fps_is_normalised_once_for_metadata_and_delivery(self):
        image = np.zeros((64, 64, 3), dtype=np.float32)
        src = dict(kind="sequence", files=["frame.png"], count=1, width=64, height=64)
        with patch.object(plate, "describe", return_value=src), \
                patch.object(plate, "frames", return_value=iter([image])), \
                patch.object(plate, "working", side_effect=lambda value, *args: value):
            result = plate.ZuraPaintoutFullFrame().prepare(
                "frame.png", "srgb_display", 0, 1, 24000 / 1001, 128, 768, 0, 0,
                "SDR (sRGB)", "Source resolution (pad, no resize)", 64, 64,
            )
        self.assertEqual(result[2]["fps_rational"], "24000/1001")


if __name__ == "__main__":
    unittest.main()
