"""No key or GPU required. Never sends a request to a provider."""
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
                  "2s per video, up to 15s total")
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
        self.assertEqual(quote, {"provider": "fal", "quoted_provider": "fal", "usd": "0.4", "compared": 2})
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

    def test_no_network_key_fallback(self):
        request = types.SimpleNamespace(remote="192.0.2.1")
        with patch.dict(cloud.os.environ, {"COMFY_API_KEY": "test-only"}), self.assertRaises(ValueError):
            cloud.credentials(request, {})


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
        self.jobs = cloud.CloudJobs(types.SimpleNamespace(store=self.store))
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
        api = types.SimpleNamespace(quote=AsyncMock(return_value={"usd": "0.5", "provider": "", "compared": 1}),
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
        self.jobs.confirm(quote["id"])
        with self.assertRaises(ValueError):
            self.jobs.confirm(quote["id"])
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
