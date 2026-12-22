"""Check the shared LTX adapter with generated media and no Cloud submission."""

import asyncio
import importlib
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import av
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
for name, path in (
    ("_test_ripple_cloud", ROOT),
    ("_test_ripple_cloud.artist_studio", ROOT / "artist_studio"),
    ("_test_ripple_cloud.paintout", ROOT / "paintout"),
):
    package = types.ModuleType(name)
    package.__path__ = [str(path)]
    sys.modules[name] = package
ripple = importlib.import_module("_test_ripple_cloud.artist_studio.shared_ripple")
jobs = importlib.import_module("_test_ripple_cloud.artist_studio.director_shared_jobs")


class RippleTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.spec = {
            "source": str(self.root / "source.mov"),
            "edit": str(self.root / "edit.png"),
            "start": 2,
            "count": 6,
            "fps": 30,
            "width": 64,
            "height": 64,
            "sourceWidth": 128,
            "sourceHeight": 80,
            "restore": True,
            "sourceColour": "rec709_oetf",
            "editColour": "srgb_display",
            "prompt": "Cool white lighting",
            "seed": 0,
            "strength": 1.35,
            "intent": "relight",
        }
        self.graph = {"ripple": self.spec}
        folders = types.SimpleNamespace(get_input_directory=lambda: str(self.root))
        mock = patch.dict(sys.modules, {"folder_paths": folders})
        mock.start()
        self.addCleanup(mock.stop)

    def test_only_fixed_recipe_and_checked_media(self):
        for changes in (
            {"count": True},
            {"intent": "h3"},
            {"sourceColour": "hlg_rec2020"},
            {"fps": float("nan")},
            {"width": 65},
            {"model": "x"},
            {"seed": False},
            {"restore": 1},
            {"strength": 0},
            {"editColour": "auto"},
        ):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                ripple.ripple_delivery({"ripple": {**self.spec, **changes}})
        with self.assertRaises(ValueError):
            ripple.ripple_delivery({**self.graph, "extra": {}})
        self.spec["source"] = str(self.root.parent / "private.mov")
        with self.assertRaises(ValueError):
            ripple.ripple_media(self.graph, self.root)

    async def test_verified_lora_import_only(self):
        client = AsyncMock()
        graph = {"lora": {"inputs": {}}}
        asset = {
            "size": 654443392,
            "loader_path": "user__" + ripple._LORA,
            "metadata": {"repo_id": ripple._REPO, "filepath": ripple._LORA, "revision": "main"},
        }
        client._json.return_value = {"assets": [asset]}
        with self.assertRaisesRegex(jobs.CloudError, "Model Library"):
            await ripple.prepare_ripple_models(graph, client, {})
        asset["metadata"]["revision"] = ripple._REVISION
        await ripple.prepare_ripple_models(graph, client, {})
        self.assertEqual(graph["lora"]["inputs"]["lora_name"], asset["loader_path"])
        asset["loader_path"] = "../bad__" + ripple._LORA
        with self.assertRaises(jobs.CloudError):
            await ripple.prepare_ripple_models(graph, client, {})

    def test_native_frame_grid(self):
        for count, length in ((1, 9), (2, 17), (9, 17), (10, 25), (985, 993)):
            self.spec.update(count=count, intent="replace", restore=False)
            workflow = ripple._workflow(self.spec, ripple.ripple_delivery(self.graph))
            self.assertEqual(workflow["latent"]["inputs"]["length"], length)
            self.assertEqual(workflow["audio"]["inputs"]["frame_rate"], 30)
            self.assertNotIn("restore_output", workflow)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "Requires FFmpeg")
    async def test_silent_trim_and_local_sound(self):
        await asyncio.to_thread(
            subprocess.run,
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=red:s=128x80:r=30:d=0.4",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=0.4",
                "-c:v",
                "mpeg4",
                "-c:a",
                "pcm_s16le",
                self.spec["source"],
            ],
            check=True,
        )
        Image.new("RGB", (128, 80), "blue").save(self.spec["edit"])
        staged = self.root / "staged"
        staged.mkdir()
        for key, path in ripple.ripple_media(self.graph, self.root).items():
            shutil.copyfile(path, staged / key)
        workflow, files = await asyncio.to_thread(
            ripple.compile_ripple, self.graph, staged, self.root / "prepared"
        )
        self.assertEqual(set(files), {"prepared:ripple.mkv", "local:ripple_mix.wav"})
        self.assertNotIn(str(self.root), str(workflow))
        self.assertEqual(workflow["align"]["inputs"], {"image": ["decode", 0], "batch_index": 1, "length": 6})
        self.assertEqual(workflow["conditioning"]["inputs"]["frame_rate"], 24)
        self.assertEqual(workflow["video"]["inputs"]["fps"], 30)
        self.assertNotIn("audio", workflow["video"]["inputs"])
        self.assertEqual(workflow["restore_output"]["inputs"]["width"], 128)
        with av.open(str(files[ripple._GUIDE])) as clip:
            self.assertFalse(clip.streams.audio)
            frames = [f.to_ndarray(format="rgb24") for f in clip.decode(video=0)]
        self.assertEqual(len(frames), 17)
        self.assertGreater(frames[0][0, 0, 2], 240)
        self.assertGreater(frames[1][0, 0, 0], 240)
        self.assertTrue((frames[-1] == frames[6]).all())
        with av.open(str(files["local:ripple_mix.wav"])) as mix:
            self.assertAlmostEqual(mix.duration / av.time_base, 0.2, places=3)
        # Exercise the production approval boundary. The mock must see exactly
        # one guide, with neither the source clip nor its audio sent as assets.
        manager = jobs.SharedJobs(self.root / "receipts", self.root, self.root / "output")
        client = MagicMock()
        client.__aenter__ = AsyncMock(return_value=client)
        client.principal = AsyncMock(return_value="workspace")
        catalogue = {n["class_type"]: {"input": {"required": {}}} for n in workflow.values()}
        catalogue["LoraLoaderModelOnly"]["input"]["required"]["lora_name"] = [[ripple._LORA]]
        client._json = AsyncMock(return_value=catalogue)
        client.upload = AsyncMock(return_value="guide.mkv")
        manager.client = AsyncMock(return_value=client)
        manager.schedule = MagicMock()
        report = await manager.review(self.graph, {})
        self.assertEqual(report["sharedMediaCount"], 1)
        self.assertEqual(report["sharedBytes"], files[ripple._GUIDE].stat().st_size)
        client.upload.assert_not_awaited()
        identity = str(uuid4())
        body = {
            "fingerprint": report["fingerprint"],
            "graph": self.graph,
            "confirmSpend": True,
            "confirmUpload": True,
        }
        await manager.begin(identity, body)
        record = manager.read(identity)
        self.assertTrue(record["mix_required"])
        with self.assertRaises(ValueError):
            await manager.begin(str(uuid4()), body)
        async with manager.connection(record) as session:
            bound = await manager.stage(identity, record, session)
            self.assertEqual(bound["source"]["inputs"]["video"], "guide.mkv")
            client.upload.assert_awaited_once()
            self.assertEqual(client.upload.await_args.args[0].suffix, ".mkv")
            self.assertEqual(
                (manager.root / (identity + ".wav")).read_bytes(), files["local:ripple_mix.wav"].read_bytes()
            )
        self.spec["fps"] = 24
        with self.assertRaisesRegex(ValueError, "timing"):
            ripple.compile_ripple(self.graph, staged, self.root / "rejected")
