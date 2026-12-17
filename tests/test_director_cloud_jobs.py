import importlib
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

# Load the integration without booting ComfyUI or allocating a GPU.
pack = types.ModuleType("_director_cloud_test_pack")
pack.__path__ = [str(Path(__file__).resolve().parents[1])]
sys.modules[pack.__name__] = pack
PACKAGE = pack.__name__ + ".artist_studio"
package = types.ModuleType(PACKAGE)
package.__path__ = [str(Path(__file__).resolve().parents[1] / "artist_studio")]
sys.modules[PACKAGE] = package
jobs = importlib.import_module(PACKAGE + ".director_cloud_jobs")
settings_mod = importlib.import_module(PACKAGE + ".director_cloud_settings")


class DirectorJobTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.client = MagicMock(endpoint="https://dep-test.run.comfy.app")
        self.client.__aenter__ = AsyncMock(return_value=self.client)
        self.client.submit = AsyncMock(return_value="remote-1")
        self.client.find = AsyncMock(return_value="remote-1")
        self.client.status = AsyncMock(return_value={"status": "queued"})
        self.client.cancel = AsyncMock()
        self.settings = MagicMock()
        self.settings.client.return_value = self.client
        self.settings.check.return_value = self.client
        self.manager = self.new_manager()
        self.id = str(uuid4())
        self.graph = {"director": {"inputs": {"timeline_data": "{}"}}}
        for name, value in [("director_media", {}), ("describe_graph", {}), ("shot_fingerprint", "approved"), ("bind_director_media", self.graph)]:
            mock = patch.object(jobs, name, return_value=value)
            mock.start()
            self.addCleanup(mock.stop)

    def new_manager(self):
        return jobs.DirectorJobs(self.root / "receipts", self.root, self.root / "outputs", self.settings)

    async def test_one_submission_download_and_reload(self):
        self.manager.start(self.id, self.graph, approved="approved")
        self.manager.start(self.id, self.graph, approved="approved")
        with self.assertRaises(ValueError):
            self.manager.start(self.id, {"changed": True})
        await self.manager.tasks[self.id]
        self.client.submit.assert_awaited_once_with(self.graph, self.id)
        self.assertEqual("queued", self.manager.read(self.id)["status"])
        manager = self.new_manager()
        self.client.status.return_value = {"status": "succeeded", "outputs": [
            {"id": "wrong", "node_id": "preview", "name": "preview.mov"},
            {"id": "master", "node_id": "save", "name": "result.mov"}]}

        async def download(output, path):
            self.assertEqual("master", output["id"])
            path.write_bytes(b"master")

        self.client.download = download
        preview_module = types.ModuleType(PACKAGE + ".hdr_prores")
        preview_module.make_sdr_preview = lambda path: path.with_suffix(".mp4")
        with patch.dict(sys.modules, {preview_module.__name__: preview_module}):
            manager.status(self.id)
            await manager.tasks[self.id]
        finished = manager.status(self.id)
        self.assertEqual("succeeded", finished["status"])
        self.assertEqual("director.mov", finished["file"]["filename"])
        self.assertEqual("director.mp4", finished["file"]["preview"]["filename"])
        self.assertNotIn("workflow", manager.read(self.id))

    async def test_lost_submission_and_scoped_cancel_are_recoverable(self):
        self.client.submit.side_effect = jobs.CloudError("Response lost.", ambiguous=True)
        self.manager.start(self.id, self.graph, approved="approved")
        await self.manager.tasks[self.id]
        self.assertEqual("unknown", self.manager.read(self.id)["status"])
        manager = self.new_manager()
        self.client.status.return_value = {"status": "canceled"}
        manager.cancel(self.id)
        await manager.tasks[self.id]
        self.client.find.assert_awaited_once_with(self.id)
        self.client.cancel.assert_awaited_once_with("remote-1")
        self.assertEqual("canceled", manager.status(self.id)["status"])
        self.assertEqual(1, self.client.submit.await_count)

    async def test_cancel_arriving_before_submission_reserves_id(self):
        self.manager.cancel(self.id)
        self.assertEqual("canceled", self.manager.start(self.id, self.graph, approved="approved")["status"])
        self.assertFalse(self.manager.tasks)
        self.client.submit.assert_not_awaited()

    def test_no_implicit_approval(self):
        with self.assertRaisesRegex(ValueError, "confirm"):
            self.manager.start(self.id, self.graph)
        self.client.submit.assert_not_awaited()

    async def test_changed_engine_route_blocks_upload_even_when_old_endpoint_still_configured(self):
        moved = MagicMock(endpoint="https://dep-moved.run.comfy.app")
        self.settings.check.side_effect = [self.client, moved]
        self.client.upload = AsyncMock()
        self.manager.start(self.id, self.graph, approved="approved")
        await self.manager.tasks[self.id]
        record = self.manager.read(self.id)
        self.assertEqual(record["status"], "failed")
        self.assertIn("deployment changed", record["message"])
        self.client.upload.assert_not_awaited()
        self.client.submit.assert_not_awaited()

    def test_review_fingerprint_uses_selected_worker(self):
        self.settings.client.return_value = MagicMock(endpoint="https://dep-shared.run.comfy.app")
        self.manager.preflight(self.graph)
        jobs.shot_fingerprint.assert_called_once_with(self.graph, {}, self.client.endpoint)

    def test_route_override_never_falls_back_when_partial_and_recovery_stays_pinned(self):
        import json
        settings = settings_mod.CloudSettings()
        common = self.client.endpoint
        h3 = "https://dep-h3.run.comfy.app"
        def inventory(url, node):
            path = self.root / (node + ".json")
            path.write_text(json.dumps({"endpoint": url, "nodes": [node], "models": ["test"],
                            "prores": True, "verified": True,
                            "computeConfig": {"min": 0, "max": 1, "keepWarmSeconds": 60}}))
            return str(path)
        shared = {"COMFY_CLOUD_DEPLOYMENT_URL": common, "COMFY_CLOUD_API_KEY": "fixture",
                  "ZURA_DIRECTOR_WORKER_INVENTORY": inventory(common, "LTXDirector")}
        overrides = {"ZURA_DIRECTOR_H3_DEPLOYMENT_URL": h3,
                     "ZURA_DIRECTOR_H3_WORKER_INVENTORY": inventory(h3, "MiniMaxH3DirectorCS")}
        with patch.dict("os.environ", {**shared, **overrides}, clear=True):
            self.assertEqual(settings.check(engine="h3").endpoint, h3)
            self.assertEqual(settings.check(engine="ltx").endpoint, common)
            for origin in (h3, common):
                self.assertEqual(settings.client(origin).endpoint, origin)
            with self.assertRaises(jobs.CloudError):
                settings.client("https://dep-from-disk.run.comfy.app")
        with patch.dict("os.environ", shared, clear=True):
            with self.assertRaisesRegex(jobs.CloudError, "original deployment"):
                settings.client(h3)
            self.assertFalse(settings.status(engine="h3")["configured"])
        for variable, value in overrides.items():
            with patch.dict("os.environ", {**shared, variable: value}, clear=True):
                self.assertIn("Configure both", settings.status(engine="h3")["reason"])
                self.assertTrue(settings.status(engine="ltx")["configured"])

    def test_only_explicit_verified_server_connection(self):
        import json
        settings = settings_mod.CloudSettings()
        path = self.root / "inventory.json"
        with patch.dict("os.environ", {"COMFY_CLOUD_DEPLOYMENT_URL": self.client.endpoint,
                                      "COMFY_CLOUD_API_KEY": "fixture",
                                      "ZURA_DIRECTOR_WORKER_INVENTORY": str(path)}, clear=True):
            self.assertFalse(settings.status()["configured"])
            inventory = {"verified": True, "prores": True, "endpoint": self.client.endpoint,
                         "nodes": ["LTXDirector"], "models": ["ltx-2.5-video-vae-conv-bf16.safetensors"],
                         "modelSha256": {"ltx-2.5-video-vae-conv-bf16.safetensors":
                                         "685b06ee3d9b2039647698fc4ea33175112462fc374e2777312c907897dfce8d"}}
            for unsafe in (None, {"min":1,"max":1,"keepWarmSeconds":60},
                           {"min":0,"max":2,"keepWarmSeconds":60},
                           {"min":0,"max":1,"keepWarmSeconds":600}):
                path.write_text(json.dumps({**inventory,"computeConfig":unsafe}))
                self.assertFalse(settings.status(inventory)["configured"])
            inventory["computeConfig"]={"min":0,"max":1,"keepWarmSeconds":60}
            path.write_text(json.dumps(inventory))
            self.assertTrue(settings.status(inventory)["configured"])
            self.assertFalse(settings.status({**inventory, "nodes": ["MissingNode"]})["configured"])
            self.assertFalse(settings.status({**inventory, "models": ["missing.safetensors"]})["configured"])
            path.write_text(json.dumps({**inventory, "modelSha256": {}}))
            self.assertFalse(settings.status(inventory)["configured"])
            self.assertNotIn("fixture", str(settings.status()))
            path.write_text(json.dumps({**inventory, "prores": False}))
            self.assertFalse(settings.status()["configured"])

if __name__ == "__main__":
    unittest.main()
