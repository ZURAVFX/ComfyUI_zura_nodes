"""Exercise Studio's real job routes and result publication without a cloud account."""
import asyncio
import importlib
import json
from pathlib import Path
import sys
import tempfile
import threading
import types
import unittest
from unittest.mock import patch
import uuid
from zipfile import ZipFile

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

ROOT = Path(__file__).resolve().parents[1]
for name, base in (("switchx_test", ROOT), ("switchx_test.artist_studio", ROOT / "artist_studio")):
    mod = types.ModuleType(name)
    mod.__path__ = [str(base)]
    sys.modules[name] = mod
jobs = importlib.import_module("switchx_test.artist_studio.switchx_colab_jobs")
transport = importlib.import_module("switchx_test.artist_studio.colab_transport")
# Isolate the unused ML dependency while preserving native extensions imported
# by media_source. Restoring all of sys.modules would unload NumPy.
torch_stub = types.ModuleType("torch")
sys.modules.setdefault("torch", torch_stub)
try:
    importlib.import_module("switchx_test.media_source")
finally:
    if sys.modules.get("torch") is torch_stub:
        del sys.modules["torch"]


class JobsHTTP(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.user = self.root / "user"
        for path in ("input", "output"):
            (self.root / path).mkdir()
        (self.root / "input/shot.mp4").write_bytes(b"example")
        folders = types.SimpleNamespace(get_user_directory=lambda: self.user,
                    get_input_directory=lambda: self.root / "input", get_output_directory=lambda: self.root / "output")
        self.enterContext(patch.dict(sys.modules, {"folder_paths": folders}))
        self.enterContext(patch.object(transport, "check_connection", return_value={"ready": True}))
        self.id = str(uuid.uuid4())
        self.data = {"request_id": self.id, "prompt": {
            "source": {"class_type": "LoadVideo", "inputs": {"file": "shot.mp4"}},
            "references": {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": {}},
            "save": {"class_type": "ZuraSaveProRes4444", "inputs": {"filename_prefix": "switch_x_native/Ref2VA-source-video"}}}}
        self.done = threading.Event()
        self.calls = 0

        def transfer(folder, worker, progress, cancelled):
            self.calls += 1
            with ZipFile(folder / "input.zip") as archive:
                self.assertEqual(archive.read("inputs/shot.mp4"), b"example")
            progress("Rendering fixture")
            while not self.done.wait(.01):
                if cancelled():
                    raise RuntimeError("Render cancelled.")
            with ZipFile(folder / "result.zip", "w") as out:
                out.writestr("result.json", json.dumps({"filename":"grade.mov","preview":"grade.mp4"}))
                out.writestr("grade.mov", b"master data")
                out.writestr("grade.mp4", b"preview data")
            return folder / "result.zip"
        self.enterContext(patch.object(transport, "render_switchx", side_effect=transfer))
        routes = web.RouteTableDef()
        jobs.register(routes)
        app = web.Application()
        app.add_routes(routes)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.addCleanup(self.done.set)
        self.base = "/zura/colab/switchx"
        self.submit = self.base + "/jobs"

    async def state(self):
        for _ in range(80):
            resp = await self.client.get(self.submit + "/" + self.id)
            current = await resp.json()
            if current["state"] in jobs.TERMINAL:
                return current
            await asyncio.sleep(.02)
        self.fail(f"Job did not end: {current}")

    async def test_complete_retry_and_local_outputs(self):
        self.assertTrue((await (await self.client.get(self.base + "/status")).json())["ready"])
        first = await self.client.post(self.submit, json=self.data)
        self.assertEqual(first.status, 202)
        retry = await self.client.post(self.submit, json=self.data)
        self.assertEqual((await retry.json())["id"], self.id)
        self.done.set()
        state = await self.state()
        self.assertEqual(state["state"], "complete", state)
        self.assertEqual(self.calls, 1)
        for key, contents in (("output", b"master data"), ("preview", b"preview data")):
            file = state[key]
            self.assertEqual((self.root / "output" / file["subfolder"] / file["filename"]).read_bytes(), contents)

    async def test_cancel_and_reject_second_job(self):
        self.assertEqual((await self.client.post(self.submit, json=self.data)).status, 202)
        self.assertEqual((await self.client.post(self.submit,
                         json={**self.data, "request_id": str(uuid.uuid4())})).status, 409)
        await self.client.post(self.submit + "/" + self.id + "/cancel")
        self.assertEqual((await self.state())["state"], "cancelled")
        self.assertEqual(list((self.root/"output").iterdir()), [])

    async def test_cancel_before_submit_blocks_late_requests_and_replays_after_restart(self):
        url = self.submit + "/" + self.id
        cancelled = await self.client.post(url + "/cancel")
        self.assertEqual(cancelled.status, 200)
        self.assertEqual((await cancelled.json())["state"], "cancelled")
        self.assertEqual((await (await self.client.get(url)).json())["state"], "cancelled")
        for _ in range(2):
            self.assertEqual((await self.client.post(self.submit, json=self.data)).status, 202)
        self.assertEqual((await self.state())["state"], "cancelled")
        records = self.user / "default/zura_studio/colab_jobs"
        restarted = jobs.Jobs(records, self.root / "input", self.root / "output")
        self.assertEqual(restarted.submit(self.id, self.data["prompt"])["state"], "cancelled")
        self.assertEqual(self.calls, 0)
        self.assertEqual(restarted.live, {})

    async def test_early_cancel_storage_is_bounded_and_preserves_live_reservations(self):
        url = self.submit + "/" + self.id
        other = self.submit + "/" + str(uuid.uuid4())
        with patch.object(jobs, "EARLY_CANCEL_LIMIT", 1), patch.object(jobs, "time", return_value=100) as clock:
            self.assertEqual((await self.client.post(url + "/cancel")).status, 200)
            self.assertEqual((await self.client.post(url + "/cancel")).status, 200)
            self.assertEqual((await self.client.post(other + "/cancel")).status, 409)
            self.assertEqual((await (await self.client.get(url)).json())["state"], "cancelled")
            clock.return_value += jobs.EARLY_CANCEL_RETENTION + 1
            self.assertEqual((await self.client.post(other + "/cancel")).status, 200)
        self.assertEqual(self.calls, 0)

    async def test_reject_bad_media_and_foreign_browser_origin(self):
        self.assertEqual((await self.client.get(self.base + "/status",
                         headers={"Origin":"http://example.invalid"})).status, 403)
        self.assertEqual((await self.client.post(self.submit + "/" + self.id + "/cancel",
                         headers={"Origin":"http://example.invalid"})).status, 403)
        self.data["prompt"]["source"]["inputs"]["file"] = "../secrets"
        self.assertEqual((await self.client.post(self.submit, json=self.data)).status, 400)
        self.assertEqual(self.calls, 0)
