"""Offline fixtures exercise partner trim and shared interpolation round trips."""

import asyncio
import importlib
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

root = types.ModuleType("zura_test_video_credits")
root.__path__ = [str(Path(__file__).resolve().parents[1])]
sys.modules[root.__name__] = root
paintout = types.ModuleType(root.__name__ + ".paintout")
paintout.__path__ = [str(Path(root.__path__[0]) / "paintout")]
sys.modules[paintout.__name__] = paintout
pkg = types.ModuleType(root.__name__ + ".artist_studio")
pkg.__path__ = [str(Path(__file__).resolve().parents[1] / "artist_studio")]
sys.modules[pkg.__name__] = pkg
video = importlib.import_module(pkg.__name__ + ".video_credit_source")
shared = importlib.import_module(pkg.__name__ + ".shared_interpolation")


@unittest.skipUnless(
    shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg and FFprobe required"
)
class VideoCredits(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.clip = self.root / "master.mp4"
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=640x480:rate=24000/1001",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440",
                "-t",
                "1",
                "-c:v",
                "libx264",
                "-c:a",
                "aac",
                "-metadata",
                "title=PRIVATE TITLE",
                str(self.clip),
            ],
            check=True,
        )
        self.graph = {
            "asset": "a" * 32,
            "start": 2,
            "count": 5,
            "multiplier": 2,
            "multiplyFPS": True,
            "model": "film_net_fp16.safetensors",
        }
        swap = patch.object(shared, "uploaded_video", return_value=self.clip)
        swap.start()
        self.addCleanup(swap.stop)

    def test_trim_audio_and_tags(self):
        info = video.probe_source(self.clip)
        for audio in (False, True):
            result = self.root / f"trim{audio}.mp4"
            video.encode_selection(
                self.clip,
                result,
                info,
                4,
                6,
                audio=audio,
                geometry=None if audio else (640, 480, 640, 480),
            )
            encoded = video.probe_source(result)
            self.assertEqual(encoded["has_audio"], audio)
            self.assertEqual(encoded["source_frames"], 6)
            self.assertEqual(encoded["fps_rational"], "24000/1001")
            self.assertNotIn(b"PRIVATE TITLE", result.read_bytes())
        with self.assertRaises(ValueError):
            video.encode_selection(self.clip, self.root / "invalid.mp4", info, 23, 2)

    def test_rebuild_and_deliver(self):
        with self.assertRaises(ValueError):
            shared.plan(dict(self.graph, model="local.safetensors"))
        with self.assertRaises(ValueError):
            shared.plan(dict(self.graph, remote_url="x"))
        for multiply in (True, False):
            graph = dict(self.graph, multiplyFPS=multiply)
            workflow, _, _, timing = shared.plan(graph)
            self.assertNotIn(self.graph["asset"], str(workflow))
            self.assertEqual(workflow["source"]["inputs"]["file"], "clip.mp4")
            raw = self.root / f"raw{multiply}.mov"
            subprocess.run(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=640x480:rate=" + timing["fps"],
                    "-frames:v",
                    str(timing["native"]),
                    "-c:v",
                    "prores_ks",
                    "-profile:v",
                    "4",
                    "-pix_fmt",
                    "yuv444p10le",
                    str(raw),
                ],
                check=True,
            )
            target = self.root / f"finished{multiply}.mov"
            shared.restore(raw, target, {"selection": graph})
            saved = video.probe_source(target)
            self.assertTrue(saved["has_audio"])
            self.assertEqual(saved["source_frames"], 10)
            self.assertEqual(
                saved["fps_rational"], "48000/1001" if multiply else "24000/1001"
            )
            manager = shared.InterpolationJobs(self.root / "jobs", self.root, self.root)
            identity = str(uuid4())
            manager.persist(dict(id=identity, exact_rate=timing["fps"], frames=timing["frames"]))
            preview = manager.make_preview(target, identity)
            shared.verify_cadence(preview, 10, timing["fps"])
            with self.assertRaisesRegex(ValueError, "source timing changed"):
                shared.restore(raw, target, dict(selection=graph, exact_rate="24", frames=10))

    def test_review_requires_consent_and_same_settings(self):
        jobs = shared.InterpolationJobs(self.root, self.root, self.root)

        class Client:
            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                pass

            async def principal(self):
                return "workspace"

            async def _json(self, method, path):
                assert (method, path) == ("GET", "/api/object_info")
                workflow = shared.plan(graph)[0]
                schema = {
                    n["class_type"]: {"output": ["VIDEO"]} for n in workflow.values()
                }
                schema["FrameInterpolationModelLoader"]["input"] = {
                    "required": {"model_name": [[graph["model"]]]}
                }
                return schema

        async def client(refresh):
            return Client()

        graph = self.graph
        jobs.client = client
        jobs.schedule = lambda _: None

        async def run():
            report = await jobs.review(graph, {})
            body = {
                "graph": graph,
                "fingerprint": report["fingerprint"],
                "confirmUpload": True,
                "confirmSpend": False,
            }
            with self.assertRaises(ValueError):
                await jobs.begin(str(uuid4()), body)
            body["confirmSpend"] = True
            with self.assertRaises(ValueError):
                await jobs.begin(str(uuid4()), dict(body, graph=dict(graph, start=0)))
            with self.assertRaises(ValueError):
                await jobs.begin(str(uuid4()), body)
            body["fingerprint"] = (await jobs.review(graph, {}))["fingerprint"]
            receipt = await jobs.begin(str(uuid4()), body)
            self.assertEqual(receipt["status"], "preparing")
            self.assertNotIn("selection", receipt)

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
