"""CPU-only tests. No cloud account, Comfy queue or audio model required."""
import copy
import hashlib
import os
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import patch
from uuid import uuid4

import numpy as np
import soundfile as sf

import audio_stems_refine as r


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class RefinementTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "zura_stem_inputs" / (str(uuid4()) + ".wav")
        self.source.parent.mkdir()
        self.folder = "ZURA STUDIO/audio/stems/" + uuid4().hex
        self.dest = self.root / self.folder
        self.dest.mkdir(parents=True)
        self.identity = str(uuid4())
        self.queue = types.SimpleNamespace(get_history=lambda job: {self.identity: self.entry})
        self.paths = [self.dest / (role + ".wav") for role in r._ROLES]
        self.create()

    def create(self, rate=44100, guide_rate=44100, channels=2, seconds=4):
        rng = np.random.default_rng(19)
        self.mix = rng.normal(scale=.1, size=(rate * seconds, channels)).astype(np.float32)
        sf.write(self.source, self.mix, rate, subtype="FLOAT")
        self.guides = [rng.normal(scale=.06, size=(guide_rate * seconds, 2)).astype(np.float32)
                       for _ in r._ROLES]
        for path, guide in zip(self.paths, self.guides):
            sf.write(path, guide, guide_rate, subtype="FLOAT")
        source = self.source.relative_to(self.root).as_posix()
        graph = {
            "source": {"class_type": "LoadAudio", "inputs": {"audio": source}},
            "split": {"class_type": "ByteDanceSeedAudio15StemSeparation", "inputs": {"audio": ["source", 0]}},
            "save": {"class_type": "ZuraSaveDialogueStems", "inputs": {
                "source_sha256": digest(self.source),
                **{name: ["split", i] for i, name in enumerate(r._ROLES)},
            }},
        }
        self.pins = [digest(p) for p in self.paths]
        self.entry = {
            "prompt": [0, self.identity, graph], "status": {"status_str": "success"},
            "outputs": {"save": {
                "audio": [{"type": "output", "filename": p.name, "subfolder": self.folder} for p in self.paths],
                "stem_hashes": self.pins.copy(),
            }},
        }

    def run_job(self):
        return r.refine_job(self.queue, self.identity, self.root, self.root)

    def verify(self, rate):
        files = self.run_job()
        self.assertEqual([p["filename"] for p in files], ["dialogue.wav", "backing.wav"])
        waves = []
        for f in files:
            samples, clock = sf.read(self.root / f["subfolder"] / f["filename"], always_2d=True)
            self.assertEqual(clock, rate)
            self.assertEqual(samples.shape, self.mix.shape)
            waves.append(samples)
        np.testing.assert_allclose(sum(waves), self.mix, atol=1e-7)
        self.assertEqual(self.pins, [digest(p) for p in self.paths])
        return waves

    def test_chunked_matches_single_pass_and_never_overwrites(self):
        windows = []
        original = r._dialogue

        def check(mix, *guides):
            self.assertLessEqual(mix.shape[1], r._BLOCK + 2 * r._WINDOW)
            windows.append(mix.shape[1])
            return original(mix, *guides)

        with patch.object(r, "_dialogue", side_effect=check):
            voice, _ = self.verify(44100)
        self.assertGreater(len(windows), 1)
        expected = original(self.mix.T, *(a.T for a in self.guides)).T
        np.testing.assert_allclose(voice, expected, atol=2e-7)
        with patch.object(r, "_process", side_effect=AssertionError("already complete")):
            self.verify(44100)

    def test_resample_guides_to_original_mono_clock(self):
        self.create(rate=48000, guide_rate=44100, channels=1)
        self.verify(48000)

    def test_exact_block_boundary_and_silent_guides(self):
        self.create(rate=32768, guide_rate=32768, seconds=2)
        for i, path in enumerate(self.paths):
            sf.write(path, np.zeros_like(self.guides[i]), 32768, subtype="FLOAT")
        self.pins = self.entry["outputs"]["save"]["stem_hashes"] = [digest(p) for p in self.paths]
        voice, backing = self.verify(32768)
        np.testing.assert_array_equal(voice, np.zeros_like(voice))
        np.testing.assert_array_equal(backing, self.mix)

    def test_failures_leave_only_original_stems(self):
        with patch.object(r, "_dialogue", side_effect=RuntimeError("test failure")):
            with self.assertRaises(RuntimeError):
                self.run_job()
        self.assertEqual(set(self.dest.iterdir()), set(self.paths))
        self.assertEqual(self.pins, [digest(p) for p in self.paths])
        sf.write(self.paths[2], self.guides[2][:-9], 44100, subtype="FLOAT")
        self.entry["outputs"]["save"]["stem_hashes"][2] = digest(self.paths[2])
        with self.assertRaisesRegex(r.RefinementError, "duration"):
            self.run_job()
        self.assertEqual(set(self.dest.iterdir()), set(self.paths))

    def test_reject_replaced_or_linked_files(self):
        with self.source.open("ab") as stream:
            stream.write(b"modified")
        with self.assertRaises(r.RefinementError):
            self.run_job()
        self.create()
        os.link(self.paths[1], self.root / "alias.wav")
        with self.assertRaises(r.RefinementError):
            self.run_job()
        self.assertEqual(set(self.dest.iterdir()), set(self.paths))

    def test_reject_unrelated_history_and_paths_before_file_access(self):
        valid = self.entry
        with patch.object(r, "_open", side_effect=AssertionError("must not open files")):
            for field, value in [
                (("prompt", 2, "source", "inputs", "audio"), self.source.as_posix()),
                (("prompt", 2, "source", "inputs", "audio"), "zura_stem_inputs/../outside.wav"),
                (("prompt", 2, "split", "class_type"), "DifferentPartner"),
                (("prompt", 2, "save", "inputs", "effects"), ["split", 2]),
                (("outputs", "save", "audio", 0, "subfolder"), "ZURA STUDIO/audio/stems/../../other"),
                (("outputs", "save", "audio", 1, "filename"), "../other.wav"),
                (("outputs", "save", "stem_hashes"), []),
                (("status", "status_str"), "error"),
            ]:
                with self.subTest(field=field):
                    self.entry = copy.deepcopy(valid)
                    obj = self.entry
                    for key in field[:-1]:
                        obj = obj[key]
                    obj[field[-1]] = value
                    with self.assertRaises(r.RefinementError):
                        self.run_job()
            for value in (None, [], "unknown", str(uuid4()), "../file.wav"):
                with self.subTest(value=value), self.assertRaises(r.RefinementError):
                    r.refine_job(self.queue, value, self.root, self.root)


if __name__ == "__main__":
    unittest.main()
