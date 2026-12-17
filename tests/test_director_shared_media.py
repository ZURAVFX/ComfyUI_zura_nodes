import importlib.util
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import Mock, patch

import av
import numpy as np
from PIL import Image
from scipy.io import wavfile

spec = importlib.util.spec_from_file_location(
    "director_shared_media", Path(__file__).resolve().parents[1] / "artist_studio/director_shared_media.py"
)
media = importlib.util.module_from_spec(spec)
spec.loader.exec_module(media)


class Array:
    """Small CPU tensor fixture with the array operations used by the media writer."""
    def __init__(self, array):
        self.array = np.asarray(array, dtype=np.float32)
        self.shape = self.array.shape

    def detach(self): return self
    def cpu(self): return self
    def numpy(self): return self.array
    def __len__(self): return len(self.array)
    def __getitem__(self, index): return Array(self.array[index])


class SharedDirectorMediaTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_anchor_uses_first_stored_frame_without_rotation(self):
        image = Image.new("RGB", (48, 16), "green")
        exif = Image.Exif()
        exif[274] = 6
        image.save(self.root / "anchor.jpg", exif=exif)
        dest = media.prepare_director_anchor(self.root / "anchor.jpg", self.root / "staged.png")
        with Image.open(dest) as anchor:
            self.assertEqual((48, 16), anchor.size)
            self.assertFalse(anchor.getexif())
            self.assertEqual("RGB", anchor.mode)
        image.save(self.root / "multi.gif", save_all=True, append_images=[Image.new("RGB", image.size, "red")])
        media.prepare_director_anchor(self.root / "multi.gif", dest)
        with Image.open(dest) as anchor:
            self.assertEqual(image.getpixel((0, 0)), anchor.getpixel((0, 0)))
            self.assertEqual(1, anchor.n_frames)

    def test_stereo_float_cues_survive_overlaps_and_keep_native_duration(self):
        audio = {"waveform": Array([[[0.125, 1.5], [-0.25, -1.5]]]), "sample_rate": 44100}
        native = Mock()
        native.media.build_combined_audio.return_value = audio
        native.media.load_audio_segment.return_value = audio
        with patch.object(media, "_director_module", return_value=native):
            cfg = {"timeline_data": "{}", "duration_frames": 22, "start_frame": 3, "frame_rate": 24}
            paths = [media.prepare_director_audio(cfg, self.root / "mix.wav"),
                     media.prepare_director_reference_audio({"trimStart": 7.25}, 24, self.root / "cue.wav")]
        native.media.build_combined_audio.assert_called_once_with("{}", 3, 22, 24, override_audio=False)
        native.media.load_audio_segment.assert_called_once_with({"trimStart": 7.25}, 24)
        for path in paths:
            rate, channels = wavfile.read(path)
            self.assertEqual(44100, rate)
            np.testing.assert_array_equal(channels, audio["waveform"][0].numpy().T)

    def test_reference_uses_source_trim_and_keeps_grid_frames_in_16_bit_rgb(self):
        rng = np.random.default_rng(41)
        pixels = rng.integers(0, 65536, size=(7, 32, 48, 3), dtype=np.uint16)
        native = Mock()
        native.plan = SimpleNamespace(REF_VIDEO_MAX_SEC=10, REF_VIDEO_SHORT_EDGE=512,
                                      REF_VIDEO_ASPECT_BUDGET=2, overlaps=lambda *args: True)
        native.refprep.chunk_frames.return_value = 22
        native.refprep.grid_frames.return_value = 5
        native.core.return_value = SimpleNamespace(adapt_canvas=lambda w,h: (w,h), FPS=24, CANVAS_MULTIPLE=32)
        native.refprep.qwen_video_size.side_effect = lambda sampled,h,w: (h,w)
        native.media.load_video_tensor.return_value = Array(pixels.astype(np.float32) / 65535)
        seg = {"videoFile": "plate.mov", "trimStart": 3.5, "length": 9, "start": 0}
        p = {"win_start": 2, "duration_frames": 22, "fps": 24, "length": 22}
        with patch.object(media, "_director_module", return_value=native):
            dest = media.prepare_director_reference_video(seg, p, self.root / "ref.mkv")
        native.media.load_video_tensor.assert_called_once_with(
            "plate.mov", 5.5 / 24, 7 / 24, max_short_edge=512, max_pixels=524288)
        with av.open(str(dest)) as container:
            self.assertEqual(24, container.streams.video[0].average_rate)
            result = np.stack([f.to_ndarray(format="rgb48le") for f in container.decode(video=0)])
        np.testing.assert_array_equal(result, pixels[:5])
        native.refprep.qwen_video_size.side_effect = lambda sampled,h,w: (h*2,w*2)
        with patch.object(media, "_director_module", return_value=native), self.assertRaisesRegex(ValueError, "reference encoding"):
            media.prepare_director_reference_video(seg, p, self.root / "ref2.mkv")
        self.assertFalse((self.root / "ref2.mkv").exists())


if __name__ == "__main__":
    unittest.main()
