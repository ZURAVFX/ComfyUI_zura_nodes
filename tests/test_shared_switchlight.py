"""Run SwitchLight through the shared receipt service with synthetic footage and a fake client."""

import asyncio
import importlib
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import av
import numpy as np

pkg = types.ModuleType("_zura_switchlight_tests")
pkg.__path__ = [str(Path(__file__).resolve().parents[1] / "artist_studio")]
sys.modules[pkg.__name__] = pkg
m = importlib.import_module(pkg.__name__ + ".shared_switchlight")
jobs = importlib.import_module(pkg.__name__ + ".director_shared_jobs")


class SwitchLightTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.name = "genj_studio/" + "a" * 32 + "/reference.mp4"
        self.graph = {
            "switchlight": {
                "source": self.name,
                "width": 128,
                "height": 64,
                "fps": 24,
                "start": 6,
                "count": 12,
                "seed": 42,
            }
        }
        self.clip = self.root / self.name
        self.clip.parent.mkdir(parents=True)
        with av.open(str(self.clip), "w") as out:
            video = out.add_stream("mpeg4", rate=24)
            video.width, video.height, video.pix_fmt = 128, 64, "yuv420p"
            for index in range(36):
                pixels = np.full((64, 128, 3), 20 + 5 * index, dtype=np.uint8)
                for packet in video.encode(
                    av.VideoFrame.from_ndarray(pixels, format="rgb24")
                ):
                    out.mux(packet)
            for packet in video.encode():
                out.mux(packet)

    def test_dispatch_and_trim(self):
        report = jobs._describe(self.graph, self.root)
        self.assertEqual(report["engine"], "switchlight")
        self.assertEqual(
            jobs._delivery(self.graph),
            {"frames": 12, "fps": 24, "width": 128, "height": 64, "silent": True},
        )
        workflow, files, _ = jobs.compile_shot(self.graph, self.root, self.root, {})
        self.assertEqual(list(files), ["prepared:switchlight.mkv"])
        with av.open(str(next(iter(files.values())))) as src:
            frames = list(src.decode(video=0))
            self.assertEqual(len(frames), 12)
            self.assertAlmostEqual(
                frames[0].to_ndarray(format="rgb24").mean(), 50, delta=5
            )
            self.assertAlmostEqual(
                frames[-1].to_ndarray(format="rgb24").mean(), 105, delta=5
            )
        self.assertEqual(workflow["normals"]["class_type"], "NormalCrafterNode")
        self.assertEqual(workflow["normals"]["inputs"]["window_size"], 14)
        self.assertNotIn("audio", workflow["video"]["inputs"])
        self.assertEqual(workflow["save"]["inputs"]["format.codec"], "prores")
        self.assertEqual(workflow["video"]["inputs"]["bit_depth"], 10)

    def test_shared_depth_is_a_bounded_relative_video(self):
        graph = {"switchlight": {**self.graph["switchlight"], "pass": "depth"}}
        report = jobs._describe(graph, self.root)
        self.assertEqual(report["models"], ["Depth Anything V3 Large"])
        workflow, files, _ = jobs.compile_shot(graph, self.root, self.root, {})
        self.assertNotIn("normals", workflow)
        self.assertEqual(
            workflow["depth_model"]["inputs"]["model"], "da3_large.safetensors"
        )
        self.assertEqual(workflow["depth"]["class_type"], "DepthAnythingV3_MultiView")
        self.assertEqual(workflow["depth"]["inputs"]["normalization_mode"], "V2-Style")
        self.assertEqual(workflow["restore"]["inputs"]["image"], ["depth", 0])
        self.assertEqual(workflow["save"]["inputs"]["format.codec"], "prores")
        self.assertEqual(list(files), ["prepared:switchlight.mkv"])
        self.assertEqual(workflow["fit"]["inputs"]["width"] % 14, 0)
        self.assertNotIn("audio", workflow["video"]["inputs"])
        for bad in [
            {"pass": "metric"},
            {"pass": "normals"},
            {"count": 49},
            {"seed": 123},
            {"width": 2048},
        ]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                jobs._describe(
                    {"switchlight": {**graph["switchlight"], **bad}}, self.root
                )

    def test_bad_paths_ranges_and_graph_injection(self):
        for patch in [
            {"source": "genj_studio/../reference.mp4"},
            {"start": -1},
            {"seed": True},
            {"count": 201},
            {"width": 129},
            {"fps": float("nan")},
            {"other": True},
            {"width": 4096, "height": 4096, "count": 100},
        ]:
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                m.switchlight_media(
                    {"switchlight": {**self.graph["switchlight"], **patch}}, self.root
                )
        with self.assertRaises(ValueError):
            m.switchlight_media({**self.graph, "extra": {}}, self.root)
        self.graph["switchlight"]["count"] = 34
        with self.assertRaisesRegex(ValueError, "last readable frame"):
            m.compile_switchlight(self.graph, self.root, self.root / "short")

    @unittest.skipUnless(
        shutil.which("ffmpeg"), "FFmpeg is needed to exercise local audio restoration"
    )
    async def test_review_excludes_local_audio_and_prevents_resubmission(self):
        audio = self.root / "sound.mp4"
        await asyncio.to_thread(
            subprocess.run,
            [
                "ffmpeg",
                "-nostdin",
                "-v",
                "error",
                "-i",
                str(self.clip),
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=500:duration=1.5",
                "-c:v",
                "copy",
                "-c:a",
                "aac",
                str(audio),
            ],
            check=True,
        )
        audio.replace(self.clip)
        client = MagicMock()
        client.__aenter__ = AsyncMock(return_value=client)
        client.principal = AsyncMock(return_value="account")
        client.upload = AsyncMock(return_value="anonymous.mkv")
        info = {
            name: {"input": {}}
            for name in m.describe_switchlight(self.graph, self.root)["nodes"]
        }
        client._json = AsyncMock(return_value=info)
        manager = jobs.SharedJobs(self.root / "jobs", self.root, self.root / "out")
        manager.client = AsyncMock(return_value=client)
        manager.schedule = MagicMock()
        review = await manager.review(self.graph, {})
        self.assertEqual(review["sharedMediaCount"], 1)
        client.upload.assert_not_called()
        identity = str(uuid4())
        approved = {
            "graph": self.graph,
            "fingerprint": review["fingerprint"],
            "confirmUpload": True,
            "confirmSpend": True,
        }
        await manager.begin(identity, approved)
        record = manager.read(identity)
        self.assertTrue(record["mix_required"])
        async with manager.connection(record):
            workflow = await manager.stage(identity, record, client)
        self.assertEqual(workflow["source"]["inputs"]["video"], "anonymous.mkv")
        self.assertEqual(client.upload.await_count, 1)
        self.assertTrue(client.upload.await_args.args[1].endswith(".mkv"))
        with av.open(str(manager.root / (identity + ".wav"))) as sound:
            self.assertAlmostEqual(sound.duration / av.time_base, 0.5, delta=0.003)
        with self.assertRaises(ValueError):
            await manager.begin(str(uuid4()), approved)


if __name__ == "__main__":
    unittest.main()
