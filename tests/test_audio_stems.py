import hashlib
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import soundfile
import torch

import audio_stems as stems


class AudioStemTests(unittest.TestCase):
    def test_overlap_reconstructs_across_chunk_boundaries(self):
        track = torch.arange(142, dtype=torch.float32).reshape(2, 71)
        for overlap in (1, 3, 8, 16):
            actual = stems.overlap_extract(track, lambda block: block * .5, overlap, chunk=16)
            torch.testing.assert_close(actual, track*.5)

    def test_separation_preserves_mono_sample_rate_length_and_mix(self):
        class Model:
            def to(self, device):
                return self
            def __call__(self, batch):
                return batch * .25
        x = torch.arange(523, dtype=torch.float32).reshape(1,1,-1)/523
        a,b = stems.separate({'waveform':x,'sample_rate':48000},Model(),'cpu')
        assert a['sample_rate'] == b['sample_rate'] == 48000
        assert a['waveform'].shape == b['waveform'].shape == x.shape
        torch.testing.assert_close(a['waveform']+b['waveform'],x)


class CloudStemTests(unittest.TestCase):
    def test_decoded_duration_limits_and_unsafe_names(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "zura_stem_inputs"
            folder.mkdir()
            path = folder / (str(uuid4()) + ".wav")
            for seconds in (1, 2, 360, 361):
                soundfile.write(path, torch.zeros(seconds * 8000).numpy(), 8000)
                if 2 <= seconds <= 360:
                    self.assertEqual(stems.inspect_cloud_track(tmp, path.name),
                                     {"seconds": seconds, "bytes": path.stat().st_size})
                    self.assertEqual(stems.inspect_cloud_track(tmp, path.name, fingerprint=True)["sha256"],
                                     hashlib.sha256(path.read_bytes()).hexdigest())
                else:
                    with self.assertRaisesRegex(ValueError, "6 minutes"):
                        stems.inspect_cloud_track(tmp, path.name)
            for name in ("../" + path.name, path.as_posix(), "other.wav", "not_audio.txt"):
                with self.assertRaises(ValueError):
                    stems.inspect_cloud_track(tmp, name)

    def test_cloud_wavs_are_named_and_preserved(self):
        with tempfile.TemporaryDirectory() as tmp:
            folders = types.SimpleNamespace(get_output_directory=lambda: tmp)
            tracks = [{"waveform": torch.full((1, 2, 8000), v), "sample_rate": 8000}
                      for v in (0.25, 0.5, 0.75)]
            with patch.dict(sys.modules, {"folder_paths": folders}):
                result = stems.ZuraSaveDialogueStems().save(*tracks, source_sha256="a" * 64)["ui"]
                files = result["audio"]
                self.assertEqual(len(result["stem_hashes"]), 3)
                self.assertEqual(len(set(result["stem_hashes"])), 3)
                self.assertEqual([i["filename"] for i in files], ["vocals.wav", "effects.wav", "music.wav"])
                for track, file in zip(tracks, files):
                    path = Path(tmp) / file["subfolder"] / file["filename"]
                    samples, rate = soundfile.read(path, dtype="float32")
                    self.assertEqual(rate, 8000)
                    torch.testing.assert_close(torch.from_numpy(samples.T), track["waveform"][0])
                tracks[2]["waveform"][0, 1, 10] = float("nan")
                with self.assertRaises(ValueError):
                    stems.ZuraSaveDialogueStems().save(*tracks)
                self.assertEqual(len(list(Path(tmp).rglob("*.wav"))), 3)
