"""No key or GPU required. Never sends a request to a provider."""
import asyncio
import importlib
import json
import shutil
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import v2_bootstrap

NAME = "ComfyUI_zura_nodes.artist_studio"
package = sys.modules.setdefault(NAME, types.ModuleType(NAME))
package.__path__ = [str(v2_bootstrap.ROOT / "artist_studio")]
studio = importlib.import_module(NAME + ".studio")
cloud = importlib.import_module(NAME + ".h3_cloud")
router = importlib.import_module(NAME + ".h3_router")
media = cloud.media


class Pricing(unittest.IsolatedAsyncioTestCase):
    def test_coverage_and_bad_quotes(self):
        row = "| Model / provider | **Comfy (default)** | **fal** | **WaveSpeed** |\n"
        row += "| [H3](https://docs.comfy.org/development/comfy-router/models/minimax/minimax-h3/code.md) | ✓ | ✓ | ✓* |"
        self.assertEqual(router.providers(row), ["fal"])
        self.assertEqual(router.providers(row.replace("h3/", "h3-image/")), [])
        good = dict(model=router.MODEL, currency="USD", source="exact", amount="0.25", provider="comfy")
        self.assertEqual(router.price(good, ""), .25)
        with self.assertRaises(ValueError):
            router.price({**good, "provider": "fal"}, "runware")
        for changed in (dict(source="unknown"), dict(amount="0"), dict(amount="NaN"),
                        dict(provider="other"), dict(model="other"), dict(currency="EUR")):
            with self.assertRaises(ValueError):
                router.price({**good, **changed}, "")
        with self.assertRaises(ValueError):
            router.price({**good, "source": "estimated", "min_amount": "2", "max_amount": "1"}, "")

    async def test_unknown_reference_price_uses_published_range_without_submitting(self):
        payload = json.dumps(dict(duration=4, resolution="768P", content=[
            {"type": "text"}, {"role": "reference_image"},
            {"role": "reference_video"}, {"role": "reference_video"}])).encode()
        tariff = ("| MiniMax H3 Reference to Video | MiniMax H3 | 768P | 27.16 / sec, plus 12.07 / image over 5 |\n"
                  "| MiniMax H3 Reference to Video | Adds **12.07** credits per reference image beyond 5. "
                  "Reference videos bill at **27.16** credits/sec at 768P or **39.22** credits/sec at 2K. "
                  "Each reference video counts as at least 2 seconds, up to 15 seconds total. |")
        billing = r"211 credits = \$1 USD"
        client = router.Router({})
        client.call = AsyncMock(return_value=dict(model=router.MODEL, provider="comfy",
            currency="USD", source="unknown", reason="not_quotable"))
        with patch.object(router.aiohttp, "ClientSession") as mock:
            session = mock.return_value.__aenter__.return_value = MagicMock()
            def get(url, **kwargs):
                request = MagicMock()
                response = request.__aenter__.return_value
                response.status = 200
                response.text = AsyncMock(return_value={
                    router.TARIFF: tariff, router.BILLING: billing, router.COVERAGE: ""}[url])
                return request
            session.get.side_effect = get
            quote = await client.quote(payload)
            client.call.assert_awaited_once_with(session, "POST", "/estimate", payload=payload, provider="")
        self.assertEqual(quote["pricing"], "published")
        self.assertEqual((quote["min_credits"], quote["max_credits"]), ("217.28", "516.04"))
        with self.assertRaises(ValueError):
            router.published_range(payload, "", billing)

    async def test_cheapest_and_pin(self):
        client = router.Router({})
        default = dict(model=router.MODEL, provider="comfy", currency="USD", source="exact", amount="0.5")
        alt = {**default, "provider": "fal", "source": "estimated", "min_amount": "0.2", "max_amount": "0.4"}
        client.call = AsyncMock(side_effect=[default, alt, {"request_id": "run-1"}])
        with patch.object(router.aiohttp, "ClientSession") as mock, patch.object(router, "providers", return_value=["fal"]):
            mock.return_value.__aenter__.return_value = MagicMock()
            resp = mock.return_value.__aenter__.return_value.get.return_value.__aenter__.return_value
            resp.status = 200
            quote = await client.quote(b"shot")
        self.assertEqual(quote, {"provider": "fal", "quoted_provider": "fal", "usd": "0.4", "min_usd": "0.2", "compared": 2})
        await client.submit(None, b"shot", quote["provider"], "own")
        client.call.assert_awaited_with(None, "POST", "/requests", payload=b"shot", provider="fal", key="own")

    async def test_untrusted_video_url(self):
        client = router.Router({})
        client.call = AsyncMock(side_effect=[{"status": "COMPLETED", "request_id": "run"},
            {"task": {"status": "succeeded", "content": {"url": "https://storage.comfy.org.invalid/result.mp4"}}}])
        with self.assertRaisesRegex(ValueError, "host"):
            await client.download(None, "run", None)

    def test_finder_homebrew_path(self):
        with patch.object(media.sys, "platform", "darwin"), patch.object(media.shutil, "which", side_effect=[None, "/opt/homebrew/bin/ffmpeg"]) as which:
            self.assertEqual(media.find_ffmpeg(), "/opt/homebrew/bin/ffmpeg")
            which.assert_called_with("ffmpeg", path="/opt/homebrew/bin:/usr/local/bin")

    def test_requires_local_online_signed_in_session(self):
        request = types.SimpleNamespace(remote="127.0.0.1", url=types.SimpleNamespace(host="localhost"))
        args = types.SimpleNamespace(offline=False, disable_partner_nodes=False)
        session = dict(auth_token_comfy_org="test.session")
        with patch.dict(sys.modules, {"comfy.cli_args": types.SimpleNamespace(args=args)}), \
                patch.dict("os.environ", {"COMFY_API_KEY": "test-only"}), \
                patch.object(media, "find_ffmpeg", return_value="ffmpeg") as ffmpeg:
            self.assertTrue(cloud.readiness(request)["available"])
            self.assertEqual(cloud.credentials(request, session), {"Authorization": "Bearer test.session"})
            for body in ({}, {"api_key_comfy_org": "key"}, {"auth_token_comfy_org": "comfyui-key"},
                         {"auth_token_comfy_org": "x\ny"}, {**session, "api_key_comfy_org": "key"}):
                with self.assertRaisesRegex(ValueError, "Sign in"):
                    cloud.credentials(request, body)
            for flag in ("offline", "disable_partner_nodes"):
                with patch.object(args, flag, True), self.assertRaisesRegex(ValueError, "disabled"):
                    cloud.credentials(request, session)
            with patch.object(request, "remote", "192.0.2.1"), self.assertRaisesRegex(ValueError, "localhost"):
                cloud.credentials(request, session)
            ffmpeg.return_value = None
            self.assertFalse(cloud.readiness(request)["available"])

    async def test_request_limits_and_account_errors(self):
        client = router.Router({"Authorization": "Bearer test.session"})
        session = MagicMock()
        response = session.request.return_value.__aenter__.return_value
        response.headers = {}
        for code, message in [(401, "Sign in"), (402, "insufficient credits"), (403, "permissions")]:
            response.status = code
            with self.assertRaisesRegex(ValueError, message):
                await client.submit(session, b"shot", "", "receipt")
        args = session.request.call_args.kwargs
        self.assertEqual(args["params"], {"reject_unknown_fields": "true"})
        self.assertFalse(args["allow_redirects"])
        self.assertEqual(args["headers"]["Idempotency-Key"], "receipt")


@unittest.skipUnless(shutil.which("ffmpeg"), "FFmpeg needed")
class CloudRender(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        import folder_paths
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        for fn in ("get_input_directory", "get_output_directory"):
            item = patch.object(folder_paths, fn, return_value=str(self.root))
            item.start()
            self.addCleanup(item.stop)
        self.store = studio.Store(self.root / "projects")
        self.jobs = cloud.CloudJobs(types.SimpleNamespace(store=self.store, lock=asyncio.Lock()))
        folder = self.root / "genj_studio"
        folder.mkdir()
        self.video = folder / "source.mp4"
        media.ffmpeg("-f", "lavfi", "-i", "testsrc2=size=480x270:rate=24:duration=4",
                     "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
                     "-c:v", "libx264", "-c:a", "aac", self.video)
        self.photo = folder / "look.png"
        media.Image.new("RGB", (512, 288), "red").save(self.photo)
        self.source = dict(id="a"*32, kind="asset", asset_kind="video", file="genj_studio/source.mp4",
                           sha=studio.sha(self.video), duration=4, has_audio=True, width=480, height=270)
        self.store.save(self.source)

    def project(self):
        config = studio.clean_config(dict(workflow_mode="viewport", engine="h3", resolution=1280,
            length_mode="custom", duration=2, start=1, h3_viewport_direct=True, viewport_audio="viewport",
            prompt="A brass train.", seed=71, h3_viewport_guide="reference"))
        project = dict(id="b"*32, kind="project", source=self.source, config=config, phase="new",
                       actions=[], results=[], references=[dict(file="genj_studio/look.png", role="character",
                                                              sha=studio.sha(self.photo))])
        self.store.save(project)
        return project

    async def test_viewport_quote_and_delivery(self):
        p = self.project()
        async def download(session, request_id, target):
            shutil.copyfile(self.video, target)
            return True
        api = types.SimpleNamespace(auth={"Authorization": "Bearer active"}, quote=AsyncMock(return_value={"usd": "0.5", "provider": "", "compared": 1}),
                                    submit=AsyncMock(return_value="receipt"), download=download)
        quote = await self.jobs.quote({"mode": "viewport", "project": p["id"]}, api)
        api.submit.assert_not_awaited()
        data = json.loads(api.quote.await_args.args[0])
        self.assertEqual((data["duration"], data["seed"], data["ratio"]), (4, 71, "16:9"))
        self.assertEqual([x.get("role") for x in data["content"]], [None, "reference_image", "reference_video"])
        prompt = data["content"][0]["text"]
        self.assertIn("@Video1", prompt)
        self.assertIn("@Image1", prompt)
        self.assertIn("A brass train.", prompt)
        with self.assertRaisesRegex(ValueError, "session changed"):
            self.jobs.confirm(quote["id"], {"Authorization": "Bearer previous"})
        api.submit.assert_not_awaited()
        self.jobs.confirm(quote["id"], api.auth)
        with self.assertRaises(ValueError):
            self.jobs.confirm(quote["id"], api.auth)
        await self.jobs.running[quote["id"]][0]
        api.submit.assert_awaited_once()
        self.assertEqual(api.submit.await_args.args[1], api.quote.await_args.args[0])
        job = self.jobs.status(quote["id"])
        self.assertEqual(job["state"], "complete", job)
        finished = self.jobs.collect(self.store.load(p["id"]))
        self.assertEqual(finished["phase"], "done")
        self.assertEqual(len(self.jobs.collect(finished)["results"]), 1)
        file = job["file"]
        with media.av.open(str(self.root / file["subfolder"] / file["filename"])) as output:
            self.assertEqual(output.streams.video[0].frames, 48)
            self.assertEqual(output.streams.video[0].codec_context.name, "prores")
            self.assertTrue(output.streams.audio)
        self.assertTrue((self.root / file["subfolder"] / file["preview"]["filename"]).is_file())
        self.assertNotIn("base64", json.dumps(job))

    async def test_stale_and_duplicate_quotes_are_rejected(self):
        p = self.project()
        api = types.SimpleNamespace(auth={"Authorization": "Bearer active"},
                                    quote=AsyncMock(return_value={"usd": "0.5", "provider": "", "compared": 1}),
                                    submit=AsyncMock())
        request = {"mode": "viewport", "project": p["id"]}
        with self.assertRaisesRegex(ValueError, "another window"):
            await self.jobs.quote({**request, "updated": p["updated"] - 5}, api)
        api.quote.assert_not_awaited()
        quote = await self.jobs.quote({**request, "updated": p["updated"]}, api)
        p["config"]["seed"] += 1
        self.store.save(p)
        with self.assertRaisesRegex(ValueError, "shot changed"):
            self.jobs.confirm(quote["id"], api.auth)
        api.submit.assert_not_awaited()
        self.assertEqual(self.store.load(p["id"])["phase"], "new")

    async def test_unpadded_still_and_bad_seed(self):
        p = self.project()
        p["config"].update(viewport_audio="generate", h3_viewport_guide="clay")
        p["source"] = dict(file="genj_studio/look.png", sha=studio.sha(self.photo),
                           asset_kind="image", width=512, height=288)
        p["references"] = []
        plan = media.viewport_plan(p)
        self.assertEqual((plan["width"], plan["height"]), (1280, 720))
        payload, summary = media.prepare(plan)
        self.assertEqual(summary["ratio"], "16:9")
        self.assertEqual(json.loads(payload)["content"][1]["role"], "reference_image")
        for seed in (-1, 2**32, True):
            with self.assertRaisesRegex(ValueError, "seed"):
                media.prepare({**plan, "seed": seed})
        for setting in ("viewport_keyframes", "viewport_character_pose", "ae_frame_contract"):
            with self.assertRaisesRegex(ValueError, "Local"):
                media.viewport_plan({**p, "config": {**p["config"], setting: True}})

    def test_director_media_and_limits(self):
        folder = self.root / "zura_director"
        folder.mkdir()
        shutil.copyfile(self.photo, folder / "look.png")
        media.ffmpeg("-i", self.video, "-vn", folder / "track.wav")
        config = dict(engine="h3", fps=24, frames=72, width=480, height=270, prompt="Move.", seed=12,
                      directions=[dict(start=24, length=24, prompt="Zoom.")], clips=[
            dict(kind="video", startFrame=0, endFrame=72, asset=self.source, trimStart=24),
            dict(kind="image", startFrame=18, endFrame=19, asset=dict(file="zura_director/look.png")),
            dict(kind="audio", startFrame=0, endFrame=72, asset=dict(file="zura_director/track.wav"))])
        plan = media.director_plan(config, self.store)
        data = json.loads(media.prepare(plan)[0])
        self.assertEqual(data["duration"], 4)
        for snippet in ("@Video1", "@Image1", "@Audio1", "1.000–2.000s: Zoom."):
            self.assertIn(snippet, data["content"][0]["text"])
        config["clips"][0]["useOriginal"] = True
        with self.assertRaisesRegex(ValueError, "original"):
            media.director_plan(config, self.store)
        with self.assertRaises(ValueError):
            media.director_asset(dict(kind="image", asset=dict(file="genj_studio/look.png")), self.store)
        with self.assertRaises(ValueError):
            media.prepare({**plan, "frames": 361})
        p = self.project()
        p["config"]["h3_viewport_guide"] = "depth"
        with self.assertRaisesRegex(ValueError, "Flexible"):
            media.viewport_plan(p)

    async def failed_viewport(self):
        project = self.project()
        api = types.SimpleNamespace(auth={"Authorization": "Bearer fixture"},
                                    quote=AsyncMock(return_value={"usd": "0.36", "provider": ""}),
                                    submit=AsyncMock(return_value="saved-receipt"),
                                    download=AsyncMock(side_effect=ValueError("Unexpected cloud video host.")))
        quote = await self.jobs.quote({"mode": "viewport", "project": project["id"]}, api)
        self.jobs.confirm(quote["id"], api.auth)
        await self.jobs.running[quote["id"]][0]
        failed = self.jobs.collect(self.store.load(project["id"]))
        self.assertTrue(failed["actions"][-1]["recoverable"])
        self.assertEqual(failed["phase"], "error")
        return failed, self.store.load(quote["id"])

    async def test_recover_existing_paid_result_using_only_recorded_request(self):
        failed, job = await self.failed_viewport()
        async def download(session, request, target):
            self.assertEqual(request, "saved-receipt")
            shutil.copyfile(self.video, target)
            return True
        api = types.SimpleNamespace(download=AsyncMock(side_effect=download), quote=AsyncMock(), submit=AsyncMock())
        body = {"project": failed["id"], "updated": failed["updated"], "request_id": "ignore-this"}
        with patch.object(media, "prepare", side_effect=AssertionError("must not prepare uploads")):
            first = await self.jobs.recover(job["id"], body, api)
            self.assertEqual(first["phase"], "working")
            self.assertFalse(first["actions"][-1]["recoverable"])
            run = self.jobs.running[job["id"]][0]
            with self.assertRaises(ValueError):
                await self.jobs.recover(job["id"], body, api)
            await run
        result = self.jobs.collect(self.store.load(failed["id"]))
        self.assertEqual(result["phase"], "done")
        self.assertEqual(len(result["actions"]), 1)
        self.assertEqual(len(result["results"]), 1)
        self.assertEqual(result["results"][0]["action_id"], job["id"])
        api.quote.assert_not_awaited()
        api.submit.assert_not_awaited()
        api.download.assert_awaited_once()
        with self.assertRaises(ValueError):
            await self.jobs.recover(job["id"], body, api)

    async def test_legacy_recovery_route_checks_auth_and_preserves_receipt_on_failure(self):
        failed, job = await self.failed_viewport()
        del job["viewport_key"]
        del failed["actions"][-1]["recoverable"]
        self.store.save(job)
        self.store.save(failed)
        routes = cloud.web.RouteTableDef()
        cloud.register(self.jobs.studio, routes, lambda f: f)
        handler = next(r.handler for r in routes if r.path.endswith("/recover"))
        request = types.SimpleNamespace(remote="127.0.0.1", url=types.SimpleNamespace(host="localhost"),
                                        match_info={"identity": job["id"]})
        body = {"project": failed["id"]}
        args = types.SimpleNamespace(offline=False, disable_partner_nodes=False)
        with patch.dict(sys.modules, {"comfy.cli_args": types.SimpleNamespace(args=args)}),                 patch.object(cloud, "Router") as router_class:
            request.json = AsyncMock(return_value=body)
            with self.assertRaisesRegex(ValueError, "Sign in"):
                await handler(request)
            router_class.assert_not_called()
            request.json = AsyncMock(return_value={**body, "auth_token_comfy_org": "synthetic-session"})
            api = router_class.return_value
            api.download = AsyncMock(side_effect=ValueError("Result unavailable."))
            response = await handler(request)
            self.assertEqual(json.loads(response.body)["phase"], "working")
            jobs = self.jobs.studio.h3_cloud
            await jobs.running[job["id"]][0]
            api.submit.assert_not_called()
            api.quote.assert_not_called()
            self.assertEqual(api.download.await_args.args[1], job["request_id"])
            current = jobs.collect(self.store.load(failed["id"]))
            self.assertEqual(current["phase"], "error")
            self.assertEqual(len(current["actions"]), 1)
            self.assertTrue(current["actions"][-1]["recoverable"])
            self.assertNotIn("synthetic-session", json.dumps([current, self.store.load(job["id"])]))

    async def test_recovery_rejects_stale_or_invalid_receipts_and_changed_media(self):
        failed, job = await self.failed_viewport()
        api = types.SimpleNamespace(download=AsyncMock(), quote=AsyncMock(), submit=AsyncMock())
        body = {"project": failed["id"]}
        for changes in ({"width": 1}, {"height": 1}, {"duration": 1.1}, {"kind": "asset"},
                        {"state": "complete"}, {"request_id": None}, {"request_id": "../jobs"},
                        {"viewport_key": "wrong"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.store.save({**job, **changes})
                await self.jobs.recover(job["id"], body, api)
        self.store.save(job)
        with self.assertRaisesRegex(ValueError, "another window"):
            await self.jobs.recover(job["id"], {**body, "updated": 0}, api)
        for change in ({"state": "queued"}, {"cloud": False}, {"paid": False},
                       {"stage": "video"}, {"cancel_pending": True}, {"id": "c"*32}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.store.save({**failed, "actions": [{**failed["actions"][0], **change}]})
                await self.jobs.recover(job["id"], body, api)
        self.store.save({**failed, "config": {**failed["config"], "prompt": "Changed shot."}})
        with self.assertRaisesRegex(ValueError, "references changed"):
            await self.jobs.recover(job["id"], body, api)
        self.store.save(failed)
        self.video.write_bytes(b"different media")
        with self.assertRaisesRegex(ValueError, "uploaded reference has changed"):
            await self.jobs.recover(job["id"], body, api)
        api.download.assert_not_awaited()
        api.quote.assert_not_awaited()
        api.submit.assert_not_awaited()
