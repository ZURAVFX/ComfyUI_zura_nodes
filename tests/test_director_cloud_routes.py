"""Round trip the actual Studio recipes with synthetic files. No remote calls."""
import copy
import importlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import MagicMock, patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

ROOT = Path(__file__).resolve().parents[1]
pack = types.ModuleType("_director_cloud_route_pack")
pack.__path__ = [str(ROOT)]
sys.modules[pack.__name__] = pack
pkg = types.ModuleType(pack.__name__ + ".artist_studio")
pkg.__path__ = [str(ROOT / "artist_studio")]
sys.modules[pkg.__name__] = pkg
routes = importlib.import_module(pkg.__name__ + ".director_cloud_routes")
graphs = importlib.import_module(pkg.__name__ + ".director_cloud_graph")
path = "/zura/studio/director/cloud"
fixture = """
import {buildDirectorGraph} from './web/director_recipes.js';
const graphs={};
for(const engine of ['ltx','h3']){
  for(const audio of [false,true]){
    const clips=[
      {kind:'image',startFrame:0,endFrame:1,asset:{file:'zura_director/image.png'}},
      {kind:'prompt',text:'Follow the coast',startFrame:1,endFrame:70},
      {kind:'video',startFrame:70,endFrame:101,trimStart:3,
        asset:{file:'genj_studio/0123456789abcdef0123456789abcdef/reference.mp4',duration:5}}
    ];
    if(audio)clips.push({kind:'audio',startFrame:15,endFrame:80,trimStart:2,audioDurationFrames:200,
                          asset:{file:'zura_director/track.wav',duration:8}});
    const cfg={engine,seed:42,width:1696,height:960,outputWidth:1672,outputHeight:942,
               frames:101,fps:24,timedGuides:engine==='h3',prompt:'A synthetic shot',clips};
    graphs[engine+(audio?'_audio':'')]=buildDirectorGraph(cfg);
  }
}
console.log(JSON.stringify(graphs));
"""


class DirectorDeploymentTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.examples = json.loads(subprocess.check_output(
            ["node", "--input-type=module", "-"], input=fixture.encode(), cwd=ROOT, timeout=30))

    async def asyncSetUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for name in ("zura_director/image.png", "genj_studio/0123456789abcdef0123456789abcdef/reference.mp4",
                     "zura_director/track.wav"):
            local = self.root / name
            local.parent.mkdir(parents=True, exist_ok=True)
            local.write_bytes(b"opaque synthetic fixture")
        folders = MagicMock()
        folders.get_input_directory.return_value = str(self.root)
        folders.get_output_directory.return_value = str(self.root / "out")
        folders.get_user_directory.return_value = str(self.root / "users")
        self.enterContext(patch.dict(sys.modules, {"folder_paths": folders}))
        self.enterContext(patch.dict("os.environ", {"COMFY_CLOUD_DEPLOYMENT_URL": "",
                                                   "COMFY_CLOUD_API_KEY": ""}))
        route_table = web.RouteTableDef()
        routes.register(route_table)
        app = web.Application()
        app.add_routes(route_table)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def test_all_media_and_distilled_settings_survive_worker_binding(self):
        for variant, original in self.examples.items():
            with self.subTest(variant=variant):
                local = copy.deepcopy(original)
                preflight = await self.client.post(path + "/preflight", json={"graph": local})
                report = await preflight.json()
                self.assertEqual(preflight.status, 200, report)
                self.assertFalse(report["configured"])
                self.assertEqual(report["nodeCount"], len(local))
                self.assertEqual(report["mediaCount"], 3 if variant.endswith("audio") else 2)
                self.assertEqual(report["engine"], variant.split("_")[0])
                self.assertIn("ZuraDirectorTimelineAssets", report["nodes"])
                names = graphs.director_media(local, self.root)
                handles = {name: {"__type": "core/ASSET", "info": {"id": str(i)}}
                           for i, name in enumerate(names)}
                bound = graphs.bind_director_media(local, handles)
                # Simulate v2 resolving opaque references into actual staged names,
                # including a remote-side rename, then run the worker helper.
                mapping = {name: "worker/" + str(i) + Path(name).suffix for i, name in enumerate(names)}
                for node in bound.values():
                    for key, value in node["inputs"].items():
                        if isinstance(value, dict):
                            self.assertEqual(value["__type"], "core/ASSET")
                            name = list(names)[int(value["info"]["id"])]
                            node["inputs"][key] = mapping[name]
                helper = bound.pop("zura_timeline_assets")["inputs"]
                timeline, = graphs.ZuraDirectorTimelineAssets().resolve(**helper)
                bound["director"]["inputs"]["timeline_data"] = json.loads(timeline)
                expected = copy.deepcopy(local)
                direct, data, rows = graphs._inspect(expected)
                for node, field, name in direct:
                    expected[node]["inputs"][field] = mapping[name]
                for row, field, name in rows:
                    row[field] = mapping[name]
                expected["director"]["inputs"]["timeline_data"] = data
                self.assertEqual(bound, expected)
                self.assertEqual(local, original)
                self.assertEqual(data["segments"][1]["prompt"], "Follow the coast")
                self.assertEqual(data["motionSegments"][0]["start"], 70)
                self.assertEqual(data["motionSegments"][0]["length"], 31)
                self.assertEqual(bound["timeline_length"]["inputs"]["length"], 101)
                self.assertIn("plate_0_guide_0_1", bound)

    async def test_separate_workers_selected_from_the_graph_without_shared_default(self):
        downloads = importlib.import_module(pkg.__name__ + ".model_downloads")
        pins = {f["filename"]: f["sha256"] for pack in downloads.CATALOG.values()
                for f in pack.get("files", [])}
        pins[downloads._H3_VAE_NAME] = next(iter(downloads._H3_DIRECTOR_PINS))[1]
        env = {"COMFY_CLOUD_API_KEY": "fixture"}
        for engine in ("h3", "ltx"):
            graph = self.examples[engine]
            inventory = graphs.describe_graph(graph, self.root)
            origin = f"https://dep-{engine}.run.comfy.app"
            inventory.update(endpoint=origin, verified=True, prores=True,
                             computeConfig={"min": 0, "max": 1, "keepWarmSeconds": 60},
                             modelSha256={name: pins[name] for name in inventory["models"]})
            file = self.root / (engine + ".json")
            file.write_text(json.dumps(inventory))
            prefix = "ZURA_DIRECTOR_" + engine.upper()
            env[prefix + "_DEPLOYMENT_URL"] = origin
            env[prefix + "_WORKER_INVENTORY"] = str(file)
        with patch.dict("os.environ", env, clear=True):
            for engine in ("h3", "ltx"):
                config = await (await self.client.get(path + "/config?engine=" + engine)).json()
                self.assertTrue(config["configured"], config)
                report = await (await self.client.post(path + "/preflight",
                                                       json={"graph": self.examples[engine]})).json()
                self.assertTrue(report["configured"], report)
                self.assertNotIn("run.comfy.app", str(report))
                self.assertNotIn("fixture", str(config))
            for suffix in ("", "?engine=unknown"):
                self.assertFalse((await (await self.client.get(path + "/config" + suffix)).json())["configured"])

    async def test_no_cross_origin_or_implicit_spend(self):
        self.assertFalse((await (await self.client.get(path + "/config")).json())["configured"])
        cross = await self.client.post(path + "/preflight", json={"graph": self.examples["h3"]},
                                       headers={"Origin": "https://outside.invalid"})
        self.assertEqual(cross.status, 403)
        for options in ({}, {"confirmSpend": True, "confirmUpload": True, "fingerprint": "unknown"}):
            denied = await self.client.post(path + "/jobs/b04c7c1d-2910-4fe1-968a-3d1d01bf881c",
                                            json={"graph": self.examples["h3"], **options})
            self.assertEqual(denied.status, 400)
        self.assertFalse((self.root / "users").exists())

    async def test_refuses_disconnected_asset_injection_and_unmanaged_files(self):
        altered = copy.deepcopy(self.examples["h3"])
        altered["shadow"] = copy.deepcopy(altered["plate_0_read"])
        with self.assertRaisesRegex(ValueError, "detached"):
            graphs.describe_graph(altered, self.root)
        altered["plate_0_read"]["inputs"]["image"] = "unrelated.png"
        (self.root / "unrelated.png").write_bytes(b"unrelated")
        with self.assertRaisesRegex(ValueError, "Re-add"):
            graphs.describe_graph(altered, self.root)

    async def test_one_time_approval_and_staged_bytes_guard(self):
        import asyncio
        from unittest.mock import AsyncMock
        from uuid import uuid4
        api = MagicMock(endpoint="https://dep-test.run.comfy.app")
        api.__aenter__ = AsyncMock(return_value=api)
        api.upload = AsyncMock(side_effect=lambda _, name: {"__type": "core/ASSET", "info": {"id": name}})
        api.submit = AsyncMock(return_value="synthetic-job")
        api.status = AsyncMock(return_value={"status": "queued"})
        with patch.object(routes.CloudSettings, "client", return_value=api), \
                patch.object(routes.CloudSettings, "check", return_value=api):
            for mutate in (True, False):
                body = {"graph": self.examples["h3"]}
                report = await (await self.client.post(path + "/preflight", json=body)).json()
                self.assertTrue(report["configured"])
                api.upload.assert_not_awaited()
                api.submit.assert_not_awaited()
                if mutate:
                    (self.root / "zura_director/image.png").write_bytes(b"changed after review")
                body.update(fingerprint=report["fingerprint"], confirmUpload=True, confirmSpend=True)
                job = path + "/jobs/" + str(uuid4())
                self.assertEqual((await self.client.post(job, json=body)).status, 202)
                replay = await self.client.post(path + "/jobs/" + str(uuid4()), json=body)
                self.assertEqual(replay.status, 400)
                for _ in range(100):
                    result = await (await self.client.get(job)).json()
                    if result["status"] in ("failed", "queued"):
                        break
                    await asyncio.sleep(.01)
                if mutate:
                    self.assertEqual(result["status"], "failed")
                    self.assertIn("changed", result["message"])
                    api.upload.assert_not_awaited()
                    api.submit.assert_not_awaited()
                else:
                    self.assertEqual(result["status"], "queued")
                    self.assertEqual(api.upload.await_count, 2)
                    api.submit.assert_awaited_once()
                    submitted = api.submit.await_args.args[0]
                    self.assertEqual(submitted["director"]["inputs"]["timeline_data"], ["zura_timeline_assets", 0])
                    self.assertEqual(submitted["timeline_length"]["inputs"]["length"], 101)
