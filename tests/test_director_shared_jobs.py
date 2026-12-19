"""Exercise the real shared review and receipt lifecycle without a paid request."""

import asyncio
import importlib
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
        self.graph = {"video": {"inputs": {"fps": 30}}, "timeline_audio": {"inputs": {"duration": 121 / 30}}}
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

    async def test_queue_cancel_never_uses_workspace_interrupt(self):
        client = m.SharedClient(("oauth", "example", ""))
        client._json = AsyncMock(return_value={"status": "in_progress"})
        await client.cancel("one")
        client._json.assert_awaited_once_with("GET", "/api/jobs/one")
        client._json.return_value = {"status": "pending"}
        await client.cancel("one")
        client._json.assert_awaited_with("POST", "/api/queue", json={"delete": ["one"]})


if __name__ == "__main__":
    unittest.main()
