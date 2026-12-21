"""Exercise the real shared review and receipt lifecycle without a paid request."""

import asyncio
import importlib
import json
import shutil
import subprocess
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

pkg = types.ModuleType("_zura_shared_receipts")
pkg.__path__ = [str(Path(__file__).resolve().parents[1] / "artist_studio")]
sys.modules[pkg.__name__] = pkg
m = importlib.import_module(pkg.__name__ + ".director_shared_jobs")


class SharedReceipts(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.graph = {
            "director": {"inputs": {"custom_width": 512, "custom_height": 288}},
            "video": {"inputs": {"fps": 30}},
            "timeline_audio": {"inputs": {"duration": 121 / 30}},
        }
        self.quality = {"speed": "match", "precision": "match"}
        self.identity = str(uuid4())
        self.client = MagicMock()
        self.client.__aenter__ = AsyncMock(return_value=self.client)
        self.client.principal = AsyncMock(return_value="session1")
        self.client.upload = AsyncMock(return_value="asset.png")
        self.client.submit = AsyncMock(return_value="job1")
        self.client.find = AsyncMock(return_value=None)
        self.client.status = AsyncMock(return_value={"status": "running"})
        self.client._json = AsyncMock(return_value={"LoadImage": {"input": {}}})
        self.manager = m.SharedJobs(self.root / "jobs", self.root, self.root / "output")
        self.manager.client = AsyncMock(return_value=self.client)
        self.original = self.root / "still.png"
        self.original.write_bytes(b"original source")

        def prepare(graph, root, folder, quality):
            source = folder / "still.png"
            source.write_bytes(self.original.read_bytes())
            return (
                {"img": {"class_type": "LoadImage", "inputs": {"image": "a"}}},
                {"a": source},
                m.shot_fingerprint(graph, {"a": source}, m.ORIGIN),
            )

        p = patch.multiple(
            m,
            describe_graph=lambda *a: {"engine": "h3"},
            compile_shot=prepare,
            director_media=lambda *a: {"a": self.original},
        )
        p.start()
        self.addCleanup(p.stop)

    async def review(self):
        report = await self.manager.review(self.graph, self.quality)
        self.client.upload.assert_not_awaited()
        self.client.submit.assert_not_awaited()
        return dict(
            graph=self.graph,
            quality=self.quality,
            fingerprint=report["fingerprint"],
            confirmSpend=True,
            confirmUpload=True,
        )

    async def start(self, body):
        await self.manager.begin(self.identity, body)
        await self.manager.tasks[self.identity]
        return self.manager.read(self.identity)

    async def test_transfer_and_account_bound_single_use(self):
        data = await self.review()
        result = await self.start(data)
        self.assertEqual(result["remote"], "job1")
        self.assertEqual(result["frames"], 121)
        self.assertEqual(result["status"], "running")
        self.client.submit.assert_awaited_once()
        with self.assertRaises(ValueError):
            await self.manager.begin(str(uuid4()), data)
        self.assertFalse(self.manager.staged)

    async def test_account_switched(self):
        body = await self.review()
        self.client.principal.return_value = "session2"
        self.assertEqual((await self.start(body))["status"], "failed")
        self.client.upload.assert_not_awaited()

    async def test_source_replaced(self):
        body = await self.review()
        self.original.write_bytes(b"replacement")
        self.assertEqual((await self.start(body))["status"], "failed")
        self.client.upload.assert_not_awaited()

    async def test_quality_and_consent(self):
        body = await self.review()
        with self.assertRaises(ValueError):
            await self.manager.begin(self.identity, dict(body, confirmSpend=False))
        with self.assertRaises(ValueError):
            await self.manager.begin(self.identity, dict(body, quality={"speed": "quality"}))
        self.client.submit.assert_not_awaited()

    async def test_ambiguous_submission_is_never_repeated(self):
        self.client.submit.side_effect = m.CloudError("lost receipt", ambiguous=True)
        record = await self.start(await self.review())
        self.assertEqual(record["status"], "unknown")
        await asyncio.sleep(0)
        self.manager.status(self.identity)
        await self.manager.tasks[self.identity]
        self.client.find.assert_awaited_once()
        self.client.submit.assert_awaited_once()

    async def test_lost_receipt_backs_off_and_pauses_across_reloads(self):
        self.client.submit.side_effect = m.CloudError("lost", ambiguous=True)
        result = await self.start(await self.review())
        self.assertEqual(result["status"], "unknown")
        await asyncio.sleep(0)
        for misses in (2, 3, 4):
            with patch.object(m, "time", return_value=10_000_000_000 + 100 * misses):
                self.manager.status(self.identity)
                await self.manager.tasks[self.identity]
                await asyncio.sleep(0)
                snapshot = self.manager.status(self.identity)
                self.assertNotIn(self.identity, self.manager.tasks)
        self.assertTrue(snapshot["canRecover"])
        self.assertEqual(self.client.find.await_count, 3)
        other = m.SharedJobs(self.manager.root, self.root, self.manager.outputs)
        other.client = self.manager.client
        self.assertTrue(other.status(self.identity)["canRecover"])
        self.assertNotIn(self.identity, other.tasks)
        self.client.find.return_value = "recovered"
        other.recover(self.identity)
        await other.tasks[self.identity]
        self.assertEqual(other.read(self.identity)["remote"], "recovered")
        self.assertEqual(other.read(self.identity)["status"], "running")
        self.client.upload.assert_awaited_once()
        self.client.submit.assert_awaited_once()

    async def test_local_delivery_failure_is_recoverable_without_repeating_upload(self):
        self.client.status.return_value = {
            "status": "succeeded",
            "outputs": [{"node_id": "save", "name": "result.mov"}],
        }

        async def download(master, path):
            path.write_bytes(b"original master")

        self.client.download = AsyncMock(side_effect=download)

        def broken(*args):
            raise OSError("ffmpeg unavailable")

        def fixed(raw, path, *args):
            raw.replace(path)

        with patch.object(m, "restore_master", broken):
            result = await self.start(await self.review())
            await asyncio.sleep(0)
            self.assertTrue(result["canRecover"])
            self.assertIn("without a new render", result["message"])
            self.assertEqual(result["status"], "unknown")
            self.manager.status(self.identity)
            self.assertNotIn(self.identity, self.manager.tasks)
        preview = types.ModuleType(pkg.__name__ + ".hdr_prores")
        preview.make_sdr_preview = lambda path: path.with_suffix(".mp4")
        with patch.dict(sys.modules, {preview.__name__: preview}), patch.object(m, "restore_master", fixed):
            self.manager.recover(self.identity)
            await self.manager.tasks[self.identity]
        self.assertEqual(self.manager.read(self.identity)["status"], "succeeded")
        self.client.download.assert_awaited_once()
        self.client.upload.assert_awaited_once()
        self.client.submit.assert_awaited_once()
        with self.assertRaises(ValueError):
            self.manager.recover(self.identity)

    async def test_recovery_cannot_authorise_a_fresh_submission(self):
        self.manager.persist(dict(id=self.identity, status="unknown", canRecover=True))
        with self.assertRaises(ValueError):
            self.manager.recover(self.identity)
        self.client.upload.assert_not_awaited()
        self.client.submit.assert_not_awaited()

    async def test_verify_final_output_dimensions_profile_and_intentional_silence(self):
        import av

        context = MagicMock()
        codec = types.SimpleNamespace(
            name="prores", codec_tag="ap4h", format=types.SimpleNamespace(name="yuv444p12le"), color_trc=1
        )
        v = types.SimpleNamespace(codec_context=codec, width=512, height=288, frames=121, average_rate=30)
        context.__enter__.return_value.streams = types.SimpleNamespace(video=[v], audio=[])
        self.graph["restore_output"] = {"inputs": {"width": 640, "height": 360}}
        expected = m._delivery(self.graph)
        self.assertEqual((expected["width"], expected["height"]), (640, 360))
        raw = self.root / "raw.mov"
        raw.write_bytes(b"original")
        args = (raw, self.root / "result.mov", expected, self.root / "mix.wav")
        with patch.object(av, "open", return_value=context):
            with self.assertRaisesRegex(ValueError, "size"):
                m.restore_master(*args)
            v.width, v.height = 640, 360
            codec.codec_tag = "apcn"
            with self.assertRaisesRegex(ValueError, "ProRes 4444"):
                m.restore_master(*args)
            codec.codec_tag = "ap4h"
            with self.assertRaisesRegex(ValueError, "soundtrack"):
                m.restore_master(*args)
            expected["silent"] = True
            m.restore_master(*args)
        self.assertEqual(args[1].read_bytes(), b"original")

    async def test_find_checks_bounded_history_and_skips_expired_jobs(self):
        client = m.SharedClient(("oauth", "example", ""))
        client._json = AsyncMock(
            side_effect=[
                {"jobs": [{"id": "expired"}, {"id": "found"}]},
                m.CloudError("expired", status=404),
                {"workflow": {"extra_data": {"zura_job": self.identity}}},
            ]
        )
        self.assertEqual(await client.find(self.identity), "found")
        client._json = AsyncMock(side_effect=[{"jobs": [{"id": "job"}] * 20}] + [{}] * 12)
        self.assertIsNone(await client.find(self.identity))
        self.assertEqual(client._json.await_count, 13)

    async def test_queue_cancel_never_uses_workspace_interrupt(self):
        client = m.SharedClient(("oauth", "example", ""))
        client._json = AsyncMock(return_value={"status": "in_progress"})
        await client.cancel("one")
        client._json.assert_awaited_once_with("GET", "/api/jobs/one")
        client._json.return_value = {"status": "pending"}
        await client.cancel("one")
        client._json.assert_awaited_with("POST", "/api/queue", json={"delete": ["one"]})


@unittest.skipUnless(shutil.which("node"), "Node is required to run Studio graph builders")
class SharedFrameReceipts(unittest.IsolatedAsyncioTestCase):
    async def test_three_native_endpoint_workflows_preserve_delivery_and_receipts(self):
        from PIL import Image

        script = """
        import {ENDPOINT_RECIPES} from './web/video_recipe_catalog.js';
        console.log(JSON.stringify(ENDPOINT_RECIPES.map(recipe=>[recipe.id,recipe.defaultFrames,
          recipe.build({first:{file:'zura_frames/first.png'},last:{file:'zura_frames/last.png'},
             width:512,height:288,outputWidth:510,outputHeight:284,prompt:'Reverse dolly',
             frames:recipe.defaultFrames,steps:recipe.defaultSteps,seed:0},undefined,{shared:true})])));
        """
        graphs = json.loads(
            subprocess.check_output(
                ["node", "--input-type=module", "-e", script], cwd=Path(__file__).resolve().parents[1]
            )
        )
        self.assertEqual({g[0] for g in graphs}, {"wan", "h3", "ltx"})
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "zura_frames").mkdir()
            for name in ("first", "last"):
                Image.new("RGB", (512, 288), "orange").save(root / "zura_frames" / (name + ".png"))
            for engine, frames, graph in graphs:
                with self.subTest(engine=engine):
                    client = MagicMock()
                    client.__aenter__ = AsyncMock(return_value=client)
                    client.principal = AsyncMock(return_value="account")
                    client.upload = AsyncMock(side_effect=["one.png", "two.png"])
                    client.submit = AsyncMock(return_value="original")
                    client.status = AsyncMock(return_value={"status": "running"})
                    info = {node["class_type"]: {"input": {}} for node in graph.values()}
                    info["SaveVideo"] = {"input": {}}
                    client._json = AsyncMock(return_value=info)
                    manager = m.SharedJobs(root / "jobs", root, root / "outputs")
                    manager.client = AsyncMock(return_value=client)
                    report = await manager.review(graph, {})
                    self.assertEqual(report["engine"], engine)
                    self.assertEqual(report["sharedMediaCount"], 2)
                    client.upload.assert_not_awaited()
                    identity = str(uuid4())
                    await manager.begin(
                        identity,
                        dict(
                            graph=graph,
                            confirmSpend=True,
                            confirmUpload=True,
                            fingerprint=report["fingerprint"],
                        ),
                    )
                    await manager.tasks[identity]
                    record = manager.read(identity)
                    self.assertEqual(record["status"], "running", record["message"])
                    self.assertEqual(
                        (record["width"], record["height"], record["frames"], record["fps"]),
                        (510, 284, frames, 24),
                    )
                    self.assertEqual(record["silent"], engine == "wan")
                    self.assertEqual(client.upload.await_count, 2)
                    client.submit.assert_awaited_once()
                    submitted = client.submit.await_args.args[0]
                    self.assertEqual(submitted["save"]["class_type"], "SaveVideo")
                    self.assertEqual(
                        {submitted[k]["inputs"]["image"] for k in ("first", "last")}, {"one.png", "two.png"}
                    )


if __name__ == "__main__":
    unittest.main()
