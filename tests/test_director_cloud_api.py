"""Comfy API v2 request and recovery contracts, without a cloud account."""

import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import aiohttp


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("director_cloud_api", ROOT / "artist_studio/director_cloud_api.py")
api = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(api)

ENDPOINT = "https://dep-example.run.comfy.app"


def response(status=200, body=None, headers=None, data=b""):
    async def chunks(_):
        yield data
    result = MagicMock(status=status, headers=headers or {})
    result.json = AsyncMock(return_value=body)
    result.content.iter_chunked = chunks
    result.__aenter__ = AsyncMock(return_value=result)
    return result


class CloudAPITests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.client = api.DirectorCloudAPI(ENDPOINT, "comfyui-example")
        self.client._session = MagicMock()

    def test_credentials_are_restricted_to_a_managed_deployment(self):
        for origin in ("http://dep-a.run.comfy.app", ENDPOINT + ".example.org", ENDPOINT + "/v2",
                       "https://user@dep-a.run.comfy.app", "https://cloud.comfy.org"):
            with self.subTest(origin=origin), self.assertRaises(api.CloudError):
                api.DirectorCloudAPI(origin, "comfyui-example")
        with patch.dict("os.environ", {"COMFY_CLOUD_DEPLOYMENT_URL": ENDPOINT, "COMFY_CLOUD_API_KEY": "comfyui-example"}, clear=True):
            self.assertTrue(api.DirectorCloudAPI.configured())
            self.assertEqual(api.DirectorCloudAPI.from_env().endpoint, ENDPOINT)

    async def test_upload_streams_file_after_placement_fields(self):
        seen = []

        def inspect_upload(method, url, *, headers, data, allow_redirects):
            self.assertEqual((method, url, allow_redirects), ("POST", ENDPOINT + "/api/v2/assets", False))
            self.assertEqual(headers["Authorization"], "Bearer comfyui-example")
            parts = [(fields.get("name"), payload) for fields, _, payload in data._fields]
            seen.extend((name, value.read() if name == "file" else value) for name, value in parts)
            return response(201, {"id": "asset-1"})

        self.client._session.request.side_effect = inspect_upload
        with tempfile.TemporaryDirectory() as temp:
            local = Path(temp) / "original.png"
            local.write_bytes(b"image")
            handle = await self.client.upload(local, "cloud.png")
        self.assertEqual(seen, [("content_type", "image/png"), ("file_path", "cloud.png"), ("file", b"image")])
        self.assertEqual(handle, {"__type": "core/ASSET", "info": {"id": "asset-1", "file_path": "cloud.png"}})

    async def test_submit_uses_single_key_and_search_recovers_matching_job(self):
        req = self.client._session.request
        req.side_effect = [
            response(201, {"id": "job-a"}),
            response(200, {"jobs": [{"id": "job-b", "metadata": {"zura_job": "other"}}], "next_cursor": "next"}),
            response(200, {"jobs": [{"id": "job-a", "metadata": {"zura_job": "local-a"}}]}),
        ]
        self.assertEqual(await self.client.submit({"save": {}}, "local-a"), "job-a")
        self.assertEqual(req.call_args.kwargs["json"]["metadata"], {"zura_job": "local-a"})
        self.assertEqual(req.call_args.kwargs["headers"]["Idempotency-Key"], "local-a")
        self.assertEqual(await self.client.find("local-a"), "job-a")
        self.assertEqual(req.call_args.kwargs["params"], {"metadata[zura_job]": "local-a", "cursor": "next"})

    async def test_recovery_handles_text_labels_and_ignores_malformed_entries(self):
        req = self.client._session.request
        req.return_value = response(200, {"jobs": [
            None, {"metadata": ["local-a"]}, {"id": "bad", "metadata": "local-ab"},
            {"id": "original", "metadata": "local-a"},
        ]})
        self.assertEqual(await self.client.find("local-a"), "original")
        self.assertEqual(req.call_count, 1)
        self.assertEqual(req.call_args.args[0], "GET")

    async def test_ambiguous_submit_is_distinct_from_a_validation_failure(self):
        for code, status, ambiguous in (("invalid_workflow", 422, False), ("idempotency_key_reuse", 422, True),
                                        ("upstream_timeout", 504, True), ("insufficient_credits", 402, False)):
            with self.subTest(code=code):
                message = "Invalid node: Authorization Bearer comfyui-example https://signed.invalid/token?q=secret"
                self.client._session.request.return_value = response(status, {"error": {"code": code, "message": message}})
                with self.assertRaises(api.CloudError) as exc:
                    await self.client.submit({}, "local-a")
                self.assertEqual((exc.exception.ambiguous, exc.exception.status), (ambiguous, status))
                self.assertNotIn("secret", str(exc.exception))
                self.assertNotIn("comfyui-example", str(exc.exception))
        self.client._session.request.side_effect = aiohttp.ClientConnectionError("untrusted details")
        with self.assertRaises(api.CloudError) as exc:
            await self.client.submit({}, "local-a")
        self.assertTrue(exc.exception.ambiguous)

    async def test_job_cancel_and_read_are_job_scoped(self):
        self.client._session.request.return_value = response(200, {"id": "a", "status": "canceling"})
        await self.client.cancel("a")
        self.assertEqual(self.client._session.request.call_args.args, ("POST", ENDPOINT + "/api/v2/jobs/a/cancel"))
        self.assertEqual((await self.client.status("a"))["status"], "canceling")
        self.assertEqual(self.client._session.request.call_args.args, ("GET", ENDPOINT + "/api/v2/jobs/a"))

    async def test_download_drops_auth_on_redirect_and_uses_fresh_asset_url(self):
        get = self.client._session.get
        get.side_effect = [response(302, headers={"Location": "https://storage.googleapis.com/bucket/signed"}),
                           response(200, data=b"video")]
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "shot.mov"
            await self.client.download({"id": "asset-1", "url": "https://expired.example", "size_bytes": 5}, path)
            self.assertEqual(path.read_bytes(), b"video")
        original, signed = get.call_args_list
        self.assertEqual(original.args, (ENDPOINT + "/api/v2/assets/asset-1/content",))
        self.assertEqual(original.kwargs["headers"]["Authorization"], "Bearer comfyui-example")
        self.assertEqual(signed.kwargs["headers"], {})
        self.assertFalse(original.kwargs["allow_redirects"])
        self.assertFalse(signed.kwargs["allow_redirects"])

    async def test_signed_output_handle_and_unreported_length(self):
        handle = "a" * 160 + "." + "b" * 43
        get = self.client._session.get
        get.return_value = response(200, data=b"video")
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "shot.mov"
            await self.client.download({"id": handle, "size_bytes": 0}, path)
            self.assertEqual(path.read_bytes(), b"video")
            self.assertEqual(get.call_args.args[0], ENDPOINT + "/api/v2/assets/" + handle + "/content")
            get.return_value = response(200)
            with self.assertRaisesRegex(api.CloudError, "incomplete"):
                await self.client.download({"id": handle, "size_bytes": 0}, path)
            self.assertEqual(path.read_bytes(), b"video")

    async def test_signed_output_does_not_allow_path_or_query_injection(self):
        with tempfile.TemporaryDirectory() as temp:
            for value in ("..", "a/b", "a?b", "a%2Fb", "a.b.c", "a" * 4097):
                with self.subTest(value=value[:5]), self.assertRaises(api.CloudError):
                    await self.client.download({"id": value + "." + "x" * 43}, Path(temp) / "shot.mov")
        self.client._session.get.assert_not_called()

    async def test_partial_download_leaves_existing_master_and_no_temporary_file(self):
        self.client._session.get.return_value = response(200, data=b"bad")
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "shot.mov"
            path.write_bytes(b"prior")
            with self.assertRaisesRegex(api.CloudError, "incomplete"):
                await self.client.download({"id": "asset-1", "size_bytes": 999}, path)
            self.assertEqual(path.read_bytes(), b"prior")
            self.assertEqual(list(Path(temp).iterdir()), [path])


if __name__ == "__main__":
    unittest.main()
