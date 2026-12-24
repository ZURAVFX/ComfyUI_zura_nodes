import importlib.util
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
import zipfile

import numpy as np
from PIL import Image
import torch


MODULE = Path(__file__).resolve().parents[1] / "artist_studio" / "alpha_video.py"
package=types.ModuleType('zura_test_alpha_video_package');package.__path__=[str(MODULE.parent)];sys.modules[package.__name__]=package
spec = importlib.util.spec_from_file_location("zura_test_alpha_video_package.alpha_video", MODULE)
alpha = importlib.util.module_from_spec(spec)
spec.loader.exec_module(alpha)


class FrameBufferTests(unittest.TestCase):
    def test_partial_reads_keep_writable_independent_rgb_buffers(self):
        # FFmpeg can split a frame across pipe reads. FILM and Face Fix pass
        # the resulting buffer directly to torch.frombuffer.
        pipe = io.BytesIO(bytes(range(8)))
        chunks = types.SimpleNamespace(read=lambda n: pipe.read(min(n, 2)))
        frame = alpha._read_exact(chunks, 6)
        self.assertFalse(memoryview(frame).readonly)
        pixels = torch.frombuffer(frame, dtype=torch.uint8).reshape(1, 2, 3)
        self.assertEqual(alpha._read_exact(chunks, 6), bytes([6, 7]))
        self.assertEqual(pixels.tolist(), [[[0, 1, 2], [3, 4, 5]]])


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg and FFprobe required")
class AlphaVideoTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.source = self.directory / "source.mkv"
        self.output = self.directory / "output"
        self.output.mkdir()
        self.folder_paths = types.SimpleNamespace(get_input_directory=lambda: str(self.directory), get_output_directory=lambda: str(self.output))
        self.modules = patch.dict(sys.modules, {"folder_paths": self.folder_paths})
        self.modules.start()
        self.addCleanup(self.modules.stop)
        width, height, count = 117, 75, 12
        pixels = np.empty((count, height, width, 3), dtype=np.uint8)
        for index in range(count):
            pixels[index, :, :, 0] = 50 + index * 5
            pixels[index, :, :, 1] = np.arange(width, dtype=np.uint8)
            pixels[index, :, :, 2] = np.arange(height, dtype=np.uint8)[:, None] + 80
        self.pixels = pixels
        result = subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}",
                                 "-r", "30000/1001", "-i", "pipe:0", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.4004",
                                 "-frames:v", str(count), "-c:v", "ffv1", "-pix_fmt", "bgr0", "-c:a", "pcm_s16le", "-shortest", str(self.source)],
                                input=pixels.tobytes(), capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr.decode("utf8", "replace"))

    def probe(self, path):
        result = subprocess.run([shutil.which("ffprobe"), "-v", "error", "-show_streams", "-of", "json", str(path)], check=True, capture_output=True, text=True)
        return json.loads(result.stdout)["streams"]

    def test_prepare_holds_end_and_pads_without_stretching(self):
        images, info, width, height, count, fps = alpha.ZuraAlphaVideoInput().prepare(str(self.source), 3, 2, 1)
        self.assertEqual((width, height, count), (128, 96, 9))
        self.assertEqual(info["fps_rational"], "30000/1001")
        self.assertAlmostEqual(fps, 30000 / 1001)
        self.assertTrue(torch.equal(images[1], images[8]))
        self.assertTrue(torch.allclose(images[0, :75, :117], torch.tensor(self.pixels[3]).float() / 255, atol=1 / 255))
        self.assertTrue(torch.equal(images[0, :75, 116], images[0, :75, 127]))
        self.assertTrue(torch.equal(images[0, 74], images[0, 95]))

    def test_scaled_prepare_and_invalid_ranges(self):
        images, info, width, height, count, _ = alpha.ZuraAlphaVideoInput().prepare(str(self.source), 1, 9, .5)
        self.assertEqual((width, height, count), (64, 64, 9))
        self.assertEqual((info["content_width"], info["content_height"]), (58, 38))
        for start, count in [(11, 2), (0, 146), (-1, 2)]:
            with self.assertRaises(ValueError):
                alpha.ZuraAlphaVideoInput().prepare(str(self.source), start, count, 1)
        with self.assertRaisesRegex(ValueError, "Lower the processing"):
            alpha.processing_geometry(3840, 2160, 1)

    def test_source_matched_delivery_has_soft_alpha_correct_polarity_and_clock(self):
        images, info, *_ = alpha.ZuraAlphaVideoInput().prepare(str(self.source), 3, 2, .5)
        matte = torch.zeros_like(images)
        matte[:, :, 20:40] = .5
        matte[:, :, 40:] = 1
        result = alpha.ZuraAlphaVideoOutput().save(matte, info, "ZURA STUDIO/test")
        files = result["ui"]["images"]
        self.assertEqual({f["role"] for f in files}, {"matte", "preview", "alpha", "sequence"})
        paths = {f["role"]: self.output / f["subfolder"] / f["filename"] for f in files}
        self.assertEqual(paths['matte'].suffix,'.mov')
        matte_stream=next(s for s in self.probe(paths['matte']) if s['codec_type']=='video')
        self.assertEqual(matte_stream['codec_name'],'prores')
        self.assertEqual((matte_stream['width'],matte_stream['height']),(117,75))
        matte_file=next(f for f in files if f['role']=='matte');self.assertTrue(matte_file['preview']['filename'].endswith('_matte_preview.mp4'))
        streams = self.probe(paths["alpha"])
        video = next(s for s in streams if s["codec_type"] == "video")
        self.assertEqual((video["width"], video["height"], int(video["nb_frames"])), (117, 75, 2))
        self.assertEqual(video["avg_frame_rate"], "30000/1001")
        self.assertTrue(video["pix_fmt"].startswith("yuva444"))
        self.assertTrue(any(s["codec_type"] == "audio" for s in streams))
        raw = subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-i", str(paths["alpha"]), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba64le", "pipe:1"], check=True, capture_output=True).stdout
        decoded = np.frombuffer(raw, dtype="<u2").reshape(75, 117, 4)
        self.assertLess(int(decoded[35, 10, 3]), 100)
        self.assertLess(abs(int(decoded[35, 60, 3]) - 32768), 100)
        self.assertGreater(int(decoded[35, 110, 3]), 65400)
        with zipfile.ZipFile(paths["sequence"]) as archive:
            self.assertEqual(len([name for name in archive.namelist() if name.endswith(".png")]), 2)
            timing = json.loads(archive.read("timing.json"))
            self.assertEqual(timing["fps"], "30000/1001")
            png = Image.open(io.BytesIO(archive.read("000000.png")))
            self.assertEqual(png.size, (117, 75))
            self.assertEqual(int(np.asarray(png)[35, 60]), 32768)
        self.assertFalse(list(self.output.rglob("*.partial*")))
        full=next(file for file in result['ui']['files'] if file['role']=='alpha_float')
        manifest_path=self.output/full['subfolder']/full['filename'];manifest=json.loads(manifest_path.read_text())
        self.assertEqual((manifest['layout'],manifest['sampleType'],manifest['width'],manifest['height']),('A','float32',117,75))
        self.assertEqual(manifest['frameRate'],{'numerator':30000,'denominator':1001})
        retained=np.frombuffer((manifest_path.parent/manifest['frames'][0]['filename']).read_bytes(),dtype='<f4').reshape(75,117)
        self.assertEqual(float(retained[35,60]),.5)

    def test_rejects_misalignment_changed_source_nonfinite_and_escaping_prefix(self):
        images, info, *_ = alpha.ZuraAlphaVideoInput().prepare(str(self.source), 0, 2, 1)
        with self.assertRaisesRegex(ValueError, "frame count"):
            alpha.ZuraAlphaVideoOutput().save(images[:2], info)
        broken = images.clone()
        broken[0, 5, 5, 0] = float("nan")
        with self.assertRaisesRegex(ValueError, "invalid pixels"):
            alpha.ZuraAlphaVideoOutput().save(broken, info)
        with self.assertRaisesRegex(ValueError, "inside"):
            alpha.ZuraAlphaVideoOutput().save(images, info, "../outside")
        with self.assertRaisesRegex(ValueError, "frame range"):
            alpha.ZuraAlphaVideoOutput().save(images, {**info, "frame_count": 10})
        self.assertFalse(list(self.output.rglob("*.partial*")))
        self.source.touch()
        with self.assertRaisesRegex(ValueError, "changed"):
            alpha.ZuraAlphaVideoOutput().save(images, info)

    def test_nine_frame_silent_delivery_preserves_exact_count(self):
        silent = self.directory / "silent.mkv"
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-y", "-i", str(self.source),
                        "-map", "0:v:0", "-c:v", "copy", "-an", str(silent)], check=True, capture_output=True)
        images, info, *_ = alpha.ZuraAlphaVideoInput().prepare(str(silent), 2, 9, 1)
        result = alpha.ZuraAlphaVideoOutput().save(torch.ones_like(images), info)
        for item in result["ui"]["images"]:
            if item["role"] == "sequence":
                continue
            streams = self.probe(self.output / item["subfolder"] / item["filename"])
            self.assertFalse(any(stream["codec_type"] == "audio" for stream in streams))
            video = next(stream for stream in streams if stream["codec_type"] == "video")
            self.assertEqual(int(video["nb_frames"]), 9)
            self.assertEqual(video["avg_frame_rate"], "30000/1001")

    def test_long_plans_preserve_phase_and_avoid_tiny_tail_sections(self):
        from zura_test_alpha_video_package.alpha_sections import section_plan, PIXEL_BUDGET
        self.assertEqual(section_plan(586, 544, 960, True), [(0, 586)])
        self.assertGreater(len(section_plan(586, 544, 960, True, PIXEL_BUDGET//4)), 1)
        for w, h in [(544,960),(1920,1088),(288,480)]:
            for count in (146, 161, 586, 642, 1200, 1202, 10001, 100000):
                for fusion in (True, False):
                    sections = section_plan(count, w, h, fusion)
                    self.assertEqual(sections[0][0], 0)
                    self.assertEqual(sum(sections[-1]), count)
                    for i, (start, n) in enumerate(sections):
                        self.assertEqual(start % 8, 0)
                        self.assertGreater(n, 25)
                        self.assertLessEqual(n, 1201 if fusion else 81)
                        self.assertLessEqual(w*h*(((n+6)//8)*8+1), PIXEL_BUDGET)
                        if i:
                            self.assertEqual(sum(sections[i-1])-start, 25)

    def test_continuation_pins_and_preserves_every_selected_frame(self):
        from zura_test_alpha_video_package.alpha_sections import ZuraAlphaPlan, ZuraAlphaSection, ZuraAlphaStage, ZuraAlphaFinish
        self.folder_paths.get_temp_directory = lambda: str(self.directory)
        # A changing frame counter makes an off-by-one seek or duplicate visible.
        source = self.directory / "clock.mkv"
        values = np.arange(220, dtype=np.uint8)
        pixels = np.broadcast_to(values[:,None,None,None], (220,64,96,3))
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
                        "-s", "96x64", "-r", "30000/1001", "-i", "pipe:0", "-f", "lavfi", "-i",
                        "sine=frequency=440:sample_rate=48000:duration=8", "-c:v", "ffv1", "-pix_fmt",
                        "bgr0", "-c:a", "pcm_s16le", str(source)], input=pixels.tobytes(), check=True)
        run, count = ZuraAlphaPlan().plan(str(source), 11, 199, 1, False)
        self.addCleanup(run.close)
        self.assertGreater(count, 2)
        for i, (start, n) in enumerate(run.sections):
            images, anchor, _, _, padded, _, bypass = ZuraAlphaSection().prepare(run, i)
            self.assertEqual(bypass, i == 0)
            self.assertEqual(padded % 8, 1)
            expected = (np.arange(n)+start+11)/255
            np.testing.assert_allclose(images[:n,0,0,0].numpy(), expected, atol=.00001)
            if i:
                self.assertAlmostEqual(float(anchor[0,0,0,0]), expected[0], places=5)
            ZuraAlphaStage().stage(run, i, images)
        self.assertEqual(run.written, 199)
        self.assertEqual(run.review, [])
        result = ZuraAlphaFinish().save(run, 'alpha_long_test')
        self.assertTrue(run.file.closed)
        files = result['ui']['images']
        movie = next(f for f in files if f['role']=='alpha')
        streams = self.probe(self.output / movie['subfolder'] / movie['filename'])
        self.assertEqual(int(streams[0]['nb_frames']), 199)
        self.assertEqual(streams[0]['avg_frame_rate'], '30000/1001')
        self.assertAlmostEqual(float(streams[1]['duration']), 199*1001/30000, delta=.025)
        archive = next(f for f in files if f['role']=='sequence')
        with zipfile.ZipFile(self.output / archive['subfolder'] / archive['filename']) as z:
            self.assertEqual(json.loads(z.read('timing.json'))['start_frame'], 11)
            for i in range(199):
                with Image.open(io.BytesIO(z.read(f'{i:06d}.png'))) as frame:
                    self.assertEqual(frame.getpixel((0,0)), (i+11)*257)

    def test_overlap_rejects_nonfinite_and_flags_subject_change(self):
        from zura_test_alpha_video_package.alpha_sections import MatteSequence, ZuraAlphaStage
        info = dict(working_width=32, working_height=32, start_frame=20,
                    source_path=str(self.source), source_pin=alpha._pin(self.source))
        run = MatteSequence(info, [(0,81),(56,81)], io.BytesIO())
        run.stage(torch.zeros(81,32,32,1),0)
        run.stage(torch.ones(81,32,32,1),1)
        self.assertEqual(run.written,137)
        self.assertEqual(run.review,[88])
        ramp = [float(run.read(i)[0,0]) for i in range(56,81)]
        self.assertEqual((ramp[0],ramp[-1]),(0.,1.))
        self.assertEqual(ramp, sorted(ramp))
        run.close()
        run = MatteSequence(info,[(0,9)],io.BytesIO())
        with self.assertRaisesRegex(ValueError, 'invalid pixels'):
            ZuraAlphaStage().stage(run,0,torch.full((9,32,32,3),float('nan')))
        self.assertTrue(run.file.closed)

    def test_background_hold_rejects_drift_but_releases_for_motion(self):
        from zura_test_alpha_video_package.alpha_stability import BackgroundHold
        rgb = np.full((128, 192, 3), .4, np.float32)
        initial = np.zeros((128, 192), np.float32)
        initial[10:110, 100:155] = 1
        drift = initial.copy()
        drift[60:100, 20:90] = .96
        hold = BackgroundHold([(rgb, initial), (rgb, drift), (rgb, drift)])
        self.assertLess(hold.apply(rgb, drift)[80,50], .001)
        changed = rgb.copy()
        changed[55:105, 10:95] = .8
        np.testing.assert_array_equal(hold.apply(changed, drift), drift)
        np.testing.assert_array_equal(hold.apply(rgb, initial), initial)
        empty = np.zeros_like(initial)
        self.assertFalse(BackgroundHold([(rgb, empty), (rgb, drift), (rgb, drift)]).regions)
        self.assertFalse(BackgroundHold([(rgb, initial), (rgb, drift), (rgb, initial)]).regions)

    def test_hdr_footage_is_rejected(self):
        base = {"streams": [{"codec_type": "video", "color_transfer": "smpte2084", "width": 1920, "height": 1080,
                              "avg_frame_rate": "24/1", "r_frame_rate": "24/1", "nb_frames": "9"}]}
        fake = types.SimpleNamespace(stdout=json.dumps(base))
        with patch.object(alpha, "_run", return_value=fake):
            with self.assertRaisesRegex(ValueError, "SDR"):
                alpha.probe_source(self.source)


if __name__ == "__main__":
    unittest.main()
