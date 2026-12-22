"""Offline shared H3 tests using Studio's actual browser graph and temporary media."""

import importlib
import json
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from copy import deepcopy
from pathlib import Path

import av
import numpy as np
from PIL import Image
from scipy.io import wavfile

ROOT = Path(__file__).resolve().parents[1]
pkg = types.ModuleType("_zura_shared_ref")
pkg.__path__ = [str(ROOT / "artist_studio")]
sys.modules[pkg.__name__] = pkg
ref = importlib.import_module(pkg.__name__ + ".shared_references")
jobs = importlib.import_module(pkg.__name__ + ".director_shared_jobs")


@unittest.skipUnless(shutil.which("node"), "Run Studio's JS graph builder with Node")
class SharedReferenceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        script = """
        import {sharedReferencePlan} from './web/studio_references_shared.js';
        const pic='zura_references/still.png',voice='zura_references/vocal.wav';
        const movie='genj_studio/'+'a'.repeat(32)+'/reference.mp4';
        const base={engine:'h3',model:'ref2va',prompt:'A dancer',width:512,height:288,frames:124,steps:20,
            seed:9,speedup:'quality',images:[{file:pic}]};
        const videos=[{file:movie,start:1,duration:2}],audios=[{file:voice,duration:0.5}];
        console.log(JSON.stringify([
          base,
          {...base,firstFrame:pic,outputWidth:510,outputHeight:286,videos,audios,audioDriver:'audio:'+voice},
          {...base,images:[],videos:[{...videos[0],audioFile:voice}],audioDriver:'video:'+movie},
          {...base,images:[],audios,speedup:'turbo',steps:8,frames:362},
          {...base,images:[],videos},
          {...base,audios,frames:192,audioDriver:'audio:'+voice}
        ].map(sharedReferencePlan)));
        """
        cls.plans = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script], cwd=ROOT))

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        folder = self.root / "zura_references"
        folder.mkdir()
        Image.new("RGB", (300, 512), "blue").save(folder / "still.png")
        wavfile.write(folder / "vocal.wav", 48000, np.arange(96000, dtype=np.float32) / 96000)
        motion = self.root / "genj_studio" / ("a" * 32) / "reference.mp4"
        motion.parent.mkdir(parents=True)
        with av.open(str(motion), "w") as out:
            track = out.add_stream("mpeg4", rate=30)
            track.width, track.height, track.pix_fmt = 64, 32, "yuv420p"
            for i in range(120):
                pixels = np.full((32, 64, 3), 30 + i, dtype=np.uint8)
                for packet in track.encode(av.VideoFrame.from_ndarray(pixels, format="rgb24")):
                    out.mux(packet)
            for packet in track.encode():
                out.mux(packet)

    def test_exact_native_graph_and_trimmed_uploads(self):
        for i, plan in enumerate(self.plans):
            with self.subTest(i=i):
                graph = deepcopy(plan["graph"])
                workflow, files = ref.compile_references(graph, self.root, self.root / str(i))
                self.assertEqual(graph, plan["graph"])
                self.assertEqual(len(files), plan["mediaCount"])
                self.assertTrue(all(k.startswith("prepared:") for k in files))
                self.assertEqual(ref.describe_references(graph, self.root)["nodeCount"], len(graph))
                bound = jobs.bind_shared_media(workflow, {k: str(n) for n, k in enumerate(files)})
                self.assertNotIn("zura_references", json.dumps(bound))
                self.assertNotIn("genj_studio", json.dumps(bound))
                self.assertNotIn("H3ReferenceAudio", json.dumps(bound))
                self.assertNotIn("H3ReferenceVideo", json.dumps(bound))
                self.assertEqual(bound["save"]["inputs"]["format.codec"], "prores")
                self.assertEqual(bound["video"]["inputs"]["chroma_subsampling"], "444")
                self.assertEqual(bound["scheduler"]["inputs"]["steps"], 8 if "turbo" in graph else 20)
                if "video_1" in graph:
                    with av.open(str(files["prepared:video_1.mkv"])) as src:
                        self.assertFalse(src.streams.audio)
                        frames = list(src.decode(video=0))
                        self.assertEqual(len(frames), 48)
                        self.assertAlmostEqual(frames[0].to_ndarray(format="rgb24").mean(), 60, delta=5)
                if "audio_1" in graph:
                    rate, pcm = wavfile.read(files["prepared:audio_guard_1.wav"])
                    self.assertEqual(pcm.shape, (rate // 2, 2))
                    np.testing.assert_array_equal(pcm[:, 0], pcm[:, 1])
                if "vocal_guide" in graph:
                    self.assertEqual(bound["vocal_guide"]["inputs"]["audio"], ["followed_audio", 0])
                    self.assertEqual(bound["video"]["inputs"]["audio"], ["followed_audio", 0])
                    rate, pcm = wavfile.read(files["prepared:cloud_mix.wav"])
                    self.assertEqual(pcm.shape, (graph["references"]["inputs"]["length"] * 2000, 2))
                    self.assertAlmostEqual(pcm[0, 0], 0.5 if i == 2 else 0.0)
                    self.assertFalse(pcm[96000:].any())
                else:
                    self.assertIn("decode_audio", bound)
                    self.assertNotIn("prepared:cloud_mix.wav", files)

    def test_source_delivery_and_shared_dispatch(self):
        graph = self.plans[1]["graph"]
        self.assertEqual(
            jobs._delivery(graph), {"width": 510, "height": 286, "fps": 24, "frames": 124, "silent": False}
        )
        folder = self.root / "stage"
        folder.mkdir()
        workflow, files, digest = jobs.compile_shot(graph, self.root, folder, {})
        self.assertEqual(
            digest, jobs.shot_fingerprint(graph, ref.reference_media(graph, self.root), jobs.ORIGIN)
        )
        self.assertEqual(workflow["video"]["inputs"]["images"], ["restore_size", 0])
        self.assertEqual(workflow["vocal_guide"]["inputs"]["positive"], ["first_guide", 0])
        self.assertIn("prepared:cloud_mix.wav", files)

    def test_unreviewed_nodes_files_links_and_values_are_rejected(self):
        for key, field, value in [
            ("image_1", "image", "../still.png"),
            ("image_1", "image", "zura_references/NUL.png"),
            ("image_1", "image", "zura_references/evil:still.png"),
            ("audio_1", "audio", "zura_references/other/vocal.wav"),
            ("video_1", "file", "genj_studio/other/reference.mp4"),
            ("model", "unet_name", "substitute.safetensors"),
            ("video", "images", ["restore_size", False]),
            ("vocal_window", "audio", ["image_1", 0]),
            ("references", "ref_images.ref_image_0", ["audio_1", 0]),
            ("references", "length", 100),
            ("scheduler", "steps", 21),
            ("video_window_1", "start_time", -1),
            ("audio_guard_1", "max_seconds", 11),
            ("save", "filename_prefix", "outside"),
            ("noise", "noise_seed", True),
        ]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                graph = deepcopy(self.plans[1]["graph"])
                graph[key]["inputs"][field] = value
                ref.reference_delivery(graph)
        graph = deepcopy(self.plans[1]["graph"])
        graph["hidden"] = graph["audio_1"]
        with self.assertRaises(ValueError):
            ref.reference_media(graph, self.root)


if __name__ == "__main__":
    unittest.main()
