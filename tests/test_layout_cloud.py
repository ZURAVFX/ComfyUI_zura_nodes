"""Offline tests of paid Layout to Render requests. No account or external calls."""
import asyncio
import importlib
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import v2_bootstrap

NAME = "ComfyUI_zura_nodes.artist_studio"
package = sys.modules.setdefault(NAME, types.ModuleType(NAME))
package.__path__ = [str(v2_bootstrap.ROOT / "artist_studio")]
studio = importlib.import_module(NAME + ".studio")
cloud = importlib.import_module(NAME + ".h3_cloud")
router = importlib.import_module(NAME + ".h3_router")
MODEL = router.LAYOUT_MODEL
AUTH = {"Authorization": "Bearer fixture"}
BADGE = '''class LtxVideoLayoutToRenderNode(IO.ComfyNode):
    node_id="LtxApiVideoLayoutToRender"
    price_badge=IO.PriceBadge(
        expr="""{"type":"range_usd","min_usd":0.2145,"max_usd":0.429,"format":{"approximate":true,"suffix":"/second"}}""",
    )
'''
UNKNOWN = dict(model=MODEL, provider="ltx", currency="USD", source="unknown", reason="not_quotable")


class LayoutTransport(unittest.IsolatedAsyncioTestCase):
    async def test_official_badge_only_for_unquotable_layout(self):
        client = router.LayoutRouter(AUTH)
        client.call = AsyncMock(return_value=UNKNOWN)
        with patch.object(router.aiohttp, "ClientSession") as session_class:
            session = session_class.return_value.__aenter__.return_value = MagicMock()
            response = session.get.return_value.__aenter__.return_value
            response.status = 200
            response.text = AsyncMock(return_value=BADGE)
            result = await client.quote(b"fixture", frames=49, fps=24)
            self.assertEqual(result["min_usd"], "0.4379375")
            self.assertEqual(result["usd"], "0.875875")
            self.assertEqual(result["pricing"], "published")
            self.assertEqual(result["quoted_provider"], "ltx")
            self.assertNotIn("credits", result)
            client.call.assert_awaited_once_with(session, "POST", "/estimate", payload=b"fixture")
            session.get.assert_called_once_with(router.LAYOUT_BADGE, allow_redirects=False, timeout=12)
            response.status = 302
            with self.assertRaisesRegex(ValueError, "published"):
                await client.quote(b"fixture", frames=48, fps=24)

    def test_badge_drift_fails_closed(self):
        for source in ("", BADGE * 2, BADGE.replace("LayoutToRender", "Upscale"),
                       BADGE.replace("0.429", "0.43"), BADGE.replace("second", "frame"),
                       BADGE.replace('price_badge=', 'async def execute():\n    price_badge=')):
            with self.subTest(value=source[:30]), self.assertRaises(ValueError):
                router.layout_range(source, 48, 24)

    async def test_matching_prices_and_invalid_estimates_never_use_h3_rates(self):
        client = router.LayoutRouter(AUTH)
        with patch.object(router.aiohttp, "ClientSession") as session_class:
            session = session_class.return_value.__aenter__.return_value = MagicMock()
            for change in ({"model": router.MODEL}, {"provider": "comfy"}, {"currency": "GBP"},
                           {"reason": "unpriced_model"}, {"source": "exact", "amount": "NaN"},
                           {"source": "estimated", "min_amount": "2", "max_amount": "1"}):
                client.call = AsyncMock(return_value={**UNKNOWN, **change})
                with self.subTest(change=change), self.assertRaises(ValueError):
                    await client.quote(b"fixture", frames=48, fps=24)
            client.call = AsyncMock(return_value={**UNKNOWN, "source": "estimated",
                                                  "min_amount": "0.1", "max_amount": "0.2"})
            quote = await client.quote(b"fixture", frames=48, fps=24)
            self.assertEqual((quote["min_usd"], quote["usd"]), ("0.1", "0.2"))
            session.get.assert_not_called()

    async def test_queued_route_idempotency_download_and_cancellation(self):
        client = router.LayoutRouter(AUTH)
        session = MagicMock()
        response = session.request.return_value.__aenter__.return_value
        response.status, response.headers = 200, {}
        response.json = AsyncMock(side_effect=[
            {"request_id": "job"}, {"request_id": "job", "status": "IN_PROGRESS"},
            {"request_id": "job", "status": "COMPLETED"},
            {"id": "provider-id", "status": "completed", "result": {"video_url": "https://storage.comfy.org/file"}},
            {"request_id": "job"}])
        async def chunks(_):
            yield b"0000ftyp"
        asset = session.get.return_value.__aenter__.return_value
        asset.status, asset.content.iter_chunked = 200, chunks
        with tempfile.TemporaryDirectory() as root:
            dest = Path(root) / "result.mp4"
            self.assertEqual(await client.submit(session, b"fixture", "", "receipt"), "job")
            self.assertFalse(await client.download(session, "job", dest))
            self.assertTrue(await client.download(session, "job", dest))
            self.assertEqual(dest.read_bytes(), b"0000ftyp")
        with patch.object(router.aiohttp, "ClientSession") as session_class:
            session_class.return_value.__aenter__.return_value = session
            await client.cancel("job")
        calls = session.request.call_args_list
        base = "https://api.comfy.org/v2/models/ltx/ltx-video-layout-to-render/requests"
        self.assertEqual([c.args for c in calls], [("POST", base), ("GET", base + "/job/status"),
                         ("GET", base + "/job/status"), ("GET", base + "/job"), ("PUT", base + "/job/cancel")])
        self.assertEqual(calls[0].kwargs["headers"]["Idempotency-Key"], "receipt")
        self.assertEqual(calls[0].kwargs["params"], {"reject_unknown_fields": "true"})
        self.assertEqual(session.get.call_args.kwargs, {"allow_redirects": False})

    async def test_ltx_errors_and_untrusted_output_hosts_do_not_download(self):
        client = router.LayoutRouter(AUTH)
        for reply in ({"status": "failed", "error": {"message": "failed"}},
                      {"status": "completed", "result": {"video_url": "https://storage.comfy.org.invalid/clip"}},
                      {"task": {"status": "succeeded", "content": {"url": "https://storage.comfy.org/file"}}}):
            session = MagicMock()
            client.call = AsyncMock(side_effect=[{"request_id": "job", "status": "COMPLETED"}, reply])
            with self.assertRaises(ValueError):
                await client.download(session, "job", None)
            session.get.assert_not_called()


class LayoutJobs(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        import folder_paths
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = studio.Store(Path(tmp.name))
        self.jobs = cloud.CloudJobs(types.SimpleNamespace(store=self.store, lock=asyncio.Lock()))
        self.project = dict(id="a"*32, kind="project", phase="new", actions=[], results=[], look_mode="ready",
                            starting_asset={"file": "look.png"}, source={"file": "guide.mp4"},
                            config={"engine": "local", "workflow_mode": "viewport"})
        self.store.save(self.project)
        self.body = dict(mode="ltx_viewport", project=self.project["id"], updated=self.project["updated"])
        self.router = router.LayoutRouter(AUTH)
        self.router.quote = AsyncMock(return_value={"usd": "0.40", "provider": "", "quoted_provider": "ltx"})
        self.router.submit = AsyncMock(return_value="server-receipt")
        self.router.download = AsyncMock(side_effect=ValueError("Temporary failure."))
        self.plan = dict(width=1280, height=720, frames=48, fps=24, refs=[{}])
        self.enterContext(patch.object(folder_paths, "get_output_directory", return_value=tmp.name))
        self.enterContext(patch.object(cloud.media, "find_ffmpeg", return_value="ffmpeg"))
        self.enterContext(patch.object(cloud.layout_media, "viewport_plan", return_value=self.plan))
        self.prepare = self.enterContext(patch.object(cloud.layout_media, "prepare", return_value=(
            b"encoded", {"resolution": "1280x720", "ratio": "16:9", "duration": 2})))
        self.deliver = self.enterContext(patch.object(cloud.layout_media, "deliver", return_value={
            "filename": "shot.mov", "subfolder": "zura/ltx_layout_cloud", "type": "output"}))

    async def failed(self):
        quote = await self.jobs.quote(self.body, self.router)
        self.assertEqual(quote["model"], MODEL)
        self.router.quote.assert_awaited_once_with(b"encoded", frames=48, fps=24)
        self.router.submit.assert_not_awaited()
        key = quote["id"]
        with self.assertRaisesRegex(ValueError, "session changed"):
            self.jobs.confirm(key, {"Authorization": "Bearer other"})
        self.jobs.confirm(key, AUTH)
        with self.assertRaises(ValueError):
            self.jobs.confirm(key, AUTH)
        await self.jobs.running[key][0]
        self.router.submit.assert_awaited_once()
        job = self.jobs.status(key)
        self.assertEqual(job["kind"], "ltx_layout_cloud")
        self.assertEqual(job["model"], MODEL)
        self.assertNotIn("encoded", json.dumps(job))
        self.assertNotIn("Bearer", json.dumps(job))
        project = self.jobs.collect(self.store.load(self.project["id"]))
        self.assertEqual(project["phase"], "error")
        self.assertTrue(project["actions"][-1]["recoverable"])
        return key, project

    async def test_recover_from_store_never_resubmits_or_uses_browser_route(self):
        key, project = await self.failed()
        jobs = cloud.CloudJobs(self.jobs.studio)
        self.router.download = AsyncMock(return_value=True)
        body = dict(project=project["id"], updated=project["updated"], mode="viewport", request_id="fake")
        with patch.object(cloud, "LayoutRouter", return_value=self.router) as constructor:
            await jobs.recover(key, body, auth=AUTH)
            constructor.assert_called_once_with(AUTH)
        await jobs.running[key][0]
        self.assertEqual(self.router.download.await_args.args[1], "server-receipt")
        self.prepare.assert_called_once()
        self.deliver.assert_called_once()
        self.router.submit.assert_awaited_once()
        self.router.quote.assert_awaited_once()
        finished = jobs.collect(self.store.load(project["id"]))
        self.assertEqual(finished["phase"], "done")
        self.assertEqual(len(jobs.collect(finished)["results"]), 1)
        self.assertEqual(finished["results"][0]["stage"], "restyle")
        self.assertIn("LTX", finished["results"][0]["label"])

    async def test_mismatched_route_and_changed_references_cannot_recover(self):
        key, project = await self.failed()
        self.router.download.reset_mock()
        body = {"project": project["id"]}
        with self.assertRaisesRegex(ValueError, "route changed"):
            await self.jobs.recover(key, body, router.Router(AUTH))
        for changes in [{"starting_asset": {"file": "other.png"}}, {"look_mode": "build"},
                        {"viewport_keyframes": [{"frame": 24}]},
                        {"actions": [{**project["actions"][-1], "stage": "h3"}]}]:
            self.store.save({**project, **changes})
            with self.assertRaises(ValueError):
                await self.jobs.recover(key, body, self.router)
        self.router.download.assert_not_awaited()

    async def test_no_h3_router_for_layout_quotes(self):
        with self.assertRaisesRegex(ValueError, "route changed"):
            await self.jobs.quote(self.body, router.Router(AUTH))
        self.prepare.assert_not_called()
