"""Run SwitchLight through the shared receipt service with synthetic footage and a fake client."""

import asyncio
import importlib
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from fractions import Fraction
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
        self.assertEqual(report["models"], ["Depth Anything 3 Base"])
        workflow, files, _ = jobs.compile_shot(graph, self.root, self.root, {})
        self.assertNotIn("normals", workflow)
        self.assertNotIn("ImageScale", report["nodes"])
        self.assertEqual(workflow["depth_model"]["class_type"], "LoadDA3Model")
        self.assertEqual(workflow["depth_model"]["inputs"], {
            "model_name": "depth_anything_3_base.safetensors",
            "weight_dtype": "default",
        })
        self.assertEqual(workflow["depth"]["class_type"], "DA3Inference")
        self.assertEqual(workflow["depth"]["inputs"], {
            "image": ["source", 0],
            "da3_model": ["depth_model", 0],
            "resolution": 504,
            "resize_method": "upper_bound_resize",
            "mode": "multiview",
            "mode.ref_view_strategy": "saddle_balanced",
            "mode.pose_method": "cam_dec",
        })
        self.assertEqual(workflow["depth_render"]["class_type"], "DA3Render")
        self.assertEqual(workflow["depth_render"]["inputs"], {
            "da3_geometry": ["depth", 0],
            "output": "depth",
            "output.normalization": "min_max",
            "output.apply_sky_clip": False,
        })
        self.assertEqual(workflow["video"]["inputs"]["images"], ["depth_render", 0])
        self.assertEqual(workflow["video"]["inputs"]["bit_depth"], 10)
        self.assertEqual(workflow["save"]["inputs"]["format.codec"], "prores")
        self.assertEqual(list(files), ["prepared:switchlight.mkv"])
        self.assertNotIn("audio", workflow["video"]["inputs"])
        for bad in [
            {"pass": "metric"},
            {"pass": "normals"},
            {"model": "da3_large.safetensors"},
            {"output.normalization": "raw"},
            {"count": 49},
            {"seed": 123},
            {"width": 2048},
        ]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                jobs._describe(
                    {"switchlight": {**graph["switchlight"], **bad}}, self.root
                )

    def test_shared_depth_requires_confirmed_native_weights(self):
        workflow = m._workflow({**self.graph["switchlight"], "pass": "depth"})
        info = {n["class_type"]: {"input": {}} for n in workflow.values()}
        required = {}
        info["LoadDA3Model"]["input"]["required"] = required
        base = "depth_anything_3_base.safetensors"
        small = "depth_anything_3_small.safetensors"
        for entry in ([[small, base]], ["COMBO", {"options": [base]}]):
            with self.subTest(entry=entry):
                required["model_name"] = entry
                jobs.verify_catalogue(workflow, info)
        for entry in ([], [[]], [[small]], ["COMBO", {"options": [small]}]):
            with self.subTest(entry=entry), self.assertRaises(jobs.CloudError):
                required["model_name"] = entry
                jobs.verify_catalogue(workflow, info)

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

    def test_fractional_sources_keep_first_and_last_selected_pixels(self):
        for rate in (Fraction(24000, 1001), Fraction(30000, 1001)):
            with self.subTest(rate=rate):
                with av.open(str(self.clip), "w") as output:
                    stream = output.add_stream("mpeg4", rate=rate)
                    stream.width, stream.height, stream.pix_fmt = 128, 64, "yuv420p"
                    for i in range(24):
                        image = np.full((64, 128, 3), 16 + i * 8, dtype=np.uint8)
                        output.mux(stream.encode(av.VideoFrame.from_ndarray(image, format="rgb24")))
                    output.mux(stream.encode())
                graph = {"switchlight": dict(self.graph["switchlight"], fps=round(float(rate), 3))}
                folder = self.root / str(rate.numerator)
                folder.mkdir()
                workflow, files, _ = jobs.compile_shot(graph, self.root, folder, {})
                self.assertEqual(Fraction(m.switchlight_rate(graph, folder / "source")), rate)
                self.assertEqual(workflow["video"]["inputs"]["fps"], float(rate))
                with av.open(str(files[m._CLIP])) as src:
                    frames = [f.to_ndarray(format="rgb24") for f in src.decode(video=0)]
                with av.open(str(self.clip)) as src:
                    expected = [f.to_ndarray(format="rgb24") for f in src.decode(video=0)][6:18]
                np.testing.assert_array_equal(frames, expected)

    @unittest.skipUnless(shutil.which("ffmpeg"), "FFmpeg required")
    def test_fractional_passes_preserve_packets_and_exact_preview_clock(self):
        def packets(path):
            with av.open(str(path)) as clip:
                return [bytes(p) for p in clip.demux(video=0) if p.size]

        for fps, cloud_fps, with_audio in (
            ("24000/1001", "24", False),
            ("30000/1001", "29.97", True),
        ):
            with self.subTest(fps=fps):
                folder = self.root / fps.split("/")[0]
                folder.mkdir()
                raw, dest, mix = folder / "cloud.mov", folder / "master.mov", folder / "audio.wav"
                subprocess.run(
                    ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=128x64:rate=" + cloud_fps,
                     "-frames:v", "12", "-c:v", "prores_ks", "-profile:v", "4",
                     "-pix_fmt", "yuv444p10le", str(raw)],
                    check=True,
                )
                if with_audio:
                    subprocess.run(
                        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                         "sine=frequency=420:duration=1:sample_rate=48000", str(mix)],
                        check=True,
                    )
                original = packets(raw)
                record = dict(jobs._delivery(self.graph), exact_rate=fps, mix_required=with_audio)
                with self.assertRaisesRegex(ValueError, "frame count"):
                    jobs.restore_master(raw, dest, dict(record, frames=11), mix)
                jobs.restore_master(raw, dest, record, mix)
                self.assertEqual(packets(dest), original)
                manager = jobs.SharedJobs(folder / "jobs", self.root, folder)
                identity = str(uuid4())
                manager.persist(dict(record, id=identity))
                preview = manager.make_preview(dest, identity)
                for path in (dest, preview):
                    with av.open(str(path)) as clip:
                        self.assertEqual(bool(clip.streams.audio), with_audio)
                        self.assertEqual(clip.streams.video[0].average_rate, Fraction(fps))
                        self.assertEqual(
                            [frame.pts * frame.time_base for frame in clip.decode(video=0)],
                            [i / Fraction(fps) for i in range(12)],
                        )
                if with_audio:
                    with av.open(str(dest)) as clip:
                        self.assertEqual(sum(frame.samples for frame in clip.decode(audio=0)),
                                         round(12 * 48000 / Fraction(fps)))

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
        self.assertEqual(Fraction(record["exact_rate"]), 24)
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
