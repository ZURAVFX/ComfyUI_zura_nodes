"""Native image graph parity, review and recoverable delivery without an account."""

import asyncio
import copy
import importlib
import json
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

from aiohttp import web
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
pkg = types.ModuleType("_zura_shared_image_checks")
pkg.__path__ = [str(ROOT / "artist_studio")]
sys.modules[pkg.__name__] = pkg
images = importlib.import_module(pkg.__name__ + ".shared_images")


def graph(model, **config):
    script = """
    import {buildImageGraph} from './web/image_recipes.js';
    import {readFileSync} from 'node:fs';
    console.log(JSON.stringify(buildImageGraph(JSON.parse(readFileSync(0, 'utf8')))));"""
    body = dict(
        operation=config.pop("operation", "create"),
        model=model,
        prompt="Synthetic test image",
        seed=0,
        **config,
    )
    return json.loads(
        subprocess.check_output(
            ["node", "--input-type=module", "-e", script], cwd=ROOT, input=json.dumps(body).encode()
        )
    )


def inventory(graph):
    info = {node["class_type"]: {"input": {"required": {}}} for node in graph.values()}
    for key, field in (("model", "unet_name"), ("text", "clip_name"), ("text", "type"), ("vae", "vae_name")):
        node = graph[key]
        value = node["inputs"][field]
        info[node["class_type"]]["input"]["required"][field] = (
            [[value]] if key == "text" else ["COMBO", {"options": [value]}]
        )
    for node in graph.values():
        kind = node["class_type"]
        if kind == "CLIPLoader" and node["inputs"]["clip_name"] != graph["text"]["inputs"]["clip_name"]:
            info[kind]["input"]["required"]["clip_name"][0].append(node["inputs"]["clip_name"])
        if "lora_name" in node["inputs"]:
            info[kind]["input"]["required"]["lora_name"] = [[node["inputs"]["lora_name"]]]
    return info


@unittest.skipUnless(shutil.which("node"), "Requires Node for the Studio image recipe")
class SharedImageTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.store = images.SharedImageJobs(self.root / "jobs", self.root / "inputs", self.root / "outputs")
        self.graph = graph("zimage", shape="custom", width=513, height=297)
        self.client = MagicMock()
        self.client.__aenter__ = AsyncMock(return_value=self.client)
        self.client.principal = AsyncMock(return_value="account-A")
        self.client._json = AsyncMock(return_value=inventory(self.graph))
        self.client.submit = AsyncMock(return_value="remote-id")
        self.client.status = AsyncMock(
            return_value={"status": "succeeded", "outputs": [{"node_id": "save", "name": "cloud.png"}]}
        )
        self.client.find = AsyncMock(return_value="remote-id")
        self.client.download = AsyncMock(
            side_effect=lambda item, path: Image.new("RGB", (513, 297)).save(path)
        )
        self.store.client = AsyncMock(return_value=self.client)
        self.identity = str(uuid4())

    async def review(self):
        result = await self.store.review(self.graph)
        self.assertTrue(result["configured"])
        self.assertEqual(result["model"], "zimage")
        self.assertEqual((result["width"], result["height"]), (513, 297))
        self.assertEqual(result["sharedMediaCount"], 0)
        self.client.submit.assert_not_awaited()
        self.client._json.assert_awaited_once_with("GET", "/api/object_info")
        return {
            "graph": self.graph,
            "fingerprint": result["fingerprint"],
            "confirmUpload": True,
            "confirmSpend": True,
        }

    async def finish(self):
        await self.store.tasks[self.identity]
        await asyncio.sleep(0)
        return self.store.read(self.identity)

    def test_native_graphs_and_exact_non_grid_sizes(self):
        for model in ("zimage", "flux2bf16"):
            for params in ({}, {"shape": "custom", "width": 1003, "height": 501}):
                shot = graph(model, **params)
                original = copy.deepcopy(shot)
                compiled, report = images.compile_image(shot)
                self.assertEqual(shot, original)
                self.assertEqual(report["nodeCount"], len(shot))
                self.assertEqual(report["model"], model)
                self.assertEqual(report["seed"], 0)
                if params:
                    self.assertEqual((report["width"], report["height"]), (1003, 501))
                for node in original.values():
                    node.pop("_meta")
                self.assertEqual(compiled, original)
                images._verify_models(compiled, inventory(shot))

    def test_only_known_plain_graphs(self):
        for key, field, value in [
            ("model", "unet_name", "other.safetensors"),
            ("text", "type", "other"),
            ("save", "filename_prefix", "arbitrary"),
            ("sample", "steps", 10),
            ("sample", "seed", False),
            ("sample", "denoise", True),
            ("size", "batch_size", 2),
            ("size", "width", 511),
            ("delivery_size", "width", 100000),
            ("prompt", "text", ["unreviewed", 0]),
        ]:
            invalid = copy.deepcopy(self.graph)
            invalid[key]["inputs"][field] = value
            with self.assertRaises(ValueError, msg=field):
                images.compile_image(invalid)
        for invalid in [
            {**self.graph, "foreign": {"class_type": "LoadImage", "inputs": {"image": "a.png"}}},
            graph("flux2bf16", references=[{"file": "/example.png", "width": 512, "height": 512}]),
            graph("zimage", loras=[{"name": "foo.safetensors", "strength": 1}]),
            graph("chatgpt"),
        ]:
            with self.assertRaises(ValueError):
                images.compile_image(invalid)

    def test_native_references_and_layer_delivery(self):
        for model, count in {
            "flux2": 4,
            "flux2bf16": 4,
            "flux3": 10,
            "flux3bf16": 1,
            "klein9b": 4,
            "klein9bbf16": 2,
            "qwen2511": 3,
            "ph3edit": 8,
            "qwen21edit": 10,
            "flux2devedit": 3,
            "flux3edit": 10,
            "flux3editbf16": 2,
        }.items():
            edit = model not in ("flux2", "flux2bf16", "flux3", "flux3bf16")
            refs = [{"file": f"ref_{i}.png", "width": 513, "height": 297} for i in range(count)]
            with self.subTest(model=model):
                shot = graph(
                    model,
                    operation="edit" if edit else "create",
                    references=refs,
                    image_layer_base={"layers": []} if edit else None,
                    retain_layer_context=edit,
                    shape="custom",
                    width=1026,
                    height=594,
                    deliveryResolution="custom",
                    processingResolution="manual",
                )
                compiled, report = images.compile_image(shot)
                self.assertEqual(report["model"], model)
                self.assertEqual(report["mediaCount"], count)
                self.assertEqual(report["layered"], edit)
                self.assertEqual(report["width"], 1026)
                if edit:
                    self.assertEqual(report["sourceWidth"], 513)
                for node in shot.values():
                    node.pop("_meta")
                self.assertEqual(compiled, shot)
                images._verify_models(compiled, inventory(shot))
                shot["source_size"]["inputs"]["image"] = ["reference_2", 0]
                with self.assertRaises(ValueError):
                    images.compile_image(shot)

    async def test_qwen_panorama_only_accepts_known_canvas_and_adapter(self):
        adapter = images._QWEN_PANORAMA_ADAPTER
        shot = graph(
            "qwen21edit",
            operation="edit",
            shape="custom",
            width=1024,
            height=512,
            references=[{"file": "guide.png", "width": 1024, "height": 512}],
            loras=[{"name": adapter, "strength": 1}],
            processingResolution="manual",
            deliveryResolution="custom",
        )
        compiled, report = images.compile_image(shot)
        self.assertEqual(report["mediaCount"], 1)
        self.assertEqual(compiled["reference_cache"]["inputs"]["model"], ["custom_image_lora_1", 0])
        info = inventory(shot)
        self.assertTrue(images._catalogue(info)["qwenPanoramaAdapter"])
        self.assertFalse(images._catalogue(info)["panoramaAdapter"])
        info["LoraLoaderModelOnly"]["input"]["required"]["lora_name"] = [["other.safetensors"]]
        self.assertFalse(images._catalogue(info)["qwenPanoramaAdapter"])
        with self.assertRaises(images.CloudError):
            images._verify_models(compiled, info)
        for node, key, value in (
            ("custom_image_lora_1", "strength_model", 0.9),
            ("custom_image_lora_1", "lora_name", images._PANORAMA_ADAPTER),
            ("custom_image_lora_1", "lora_name", "other.safetensors"),
            ("source_size", "width", 960),
            ("output_size", "height", 576),
        ):
            bad = copy.deepcopy(shot)
            bad[node]["inputs"][key] = value
            with self.assertRaises(ValueError, msg=key):
                images.compile_image(bad)
        self.client._json = AsyncMock(return_value=inventory(shot))
        self.store.inputs.mkdir()
        guide = self.store.inputs / "guide.png"
        Image.new("RGB", (512, 512)).save(guide)
        with self.assertRaisesRegex(ValueError, "2:1"):
            await self.store.review(shot)
        Image.new("RGB", (1024, 512)).save(guide)
        self.assertTrue((await self.store.review(shot))["configured"])
        self.client.submit.assert_not_awaited()

    async def test_references_are_reviewed_and_bound_before_any_upload(self):
        from PIL.PngImagePlugin import PngInfo

        self.store.inputs.mkdir()
        ref = self.store.inputs / "private.png"
        metadata = PngInfo()
        metadata.add_text("parameters", "private workflow")

        def draw(colour):
            Image.new("RGB", (513, 297), colour).save(ref, pnginfo=metadata)

        draw("red")
        shot = graph(
            "qwen2511",
            operation="edit",
            references=[{"file": ref.name, "width": 513, "height": 297}],
            image_layer_base={"layers": []},
            retain_layer_context=True,
            shape="custom",
            width=1026,
            height=594,
            deliveryResolution="custom",
            processingResolution="manual",
        )
        self.client._json.return_value = inventory(shot)
        review = await self.store.review(shot)
        self.assertEqual(review["sharedMediaCount"], 1)
        self.assertGreater(review["sharedBytes"], 0)
        self.client.upload.assert_not_called()
        body = {
            "graph": shot,
            "fingerprint": review["fingerprint"],
            "confirmUpload": True,
            "confirmSpend": True,
        }
        draw("blue")
        await self.store.begin(self.identity, body)
        record = await self.finish()
        self.assertEqual(record["status"], "failed")
        self.client.upload.assert_not_called()
        self.client.submit.assert_not_called()
        self.identity = str(uuid4())
        body["fingerprint"] = (await self.store.review(shot))["fingerprint"]

        def upload(path, name):
            self.assertNotIn("private", name)
            with Image.open(path) as png:
                self.assertEqual(png.getpixel((0, 0)), (0, 0, 255))
                self.assertNotIn("parameters", png.info)
            return "remote.png"

        self.client.upload = AsyncMock(side_effect=upload)
        self.client.status.return_value["outputs"].append({"node_id": "save_layer", "name": "layer.png"})
        await self.store.begin(self.identity, body)
        record = await self.finish()
        self.assertEqual(record["status"], "succeeded", record)
        self.client.upload.assert_awaited_once()
        self.client.submit.assert_awaited_once()
        submitted = self.client.submit.await_args.args[0]
        self.assertEqual(submitted["reference_1"]["inputs"]["image"], "remote.png")
        self.assertNotIn("private", json.dumps(submitted))
        self.assertEqual(self.client.download.await_args.args[0]["node_id"], "save_layer")

    def test_route_names_match_the_client(self):
        routes = web.RouteTableDef()
        images.register(routes)
        self.assertEqual(
            {(r.method, r.path) for r in routes},
            {
                (verb, "/zura/studio/image/shared" + suffix)
                for verb, suffix in [
                    ("GET", "/config"),
                    ("GET", "/models"),
                    ("POST", "/preflight"),
                    ("POST", "/jobs/{identity}"),
                    ("GET", "/jobs/{identity}"),
                    ("POST", "/jobs/{identity}/cancel"),
                    ("POST", "/jobs/{identity}/recover"),
                ]
            },
        )

    async def test_no_missing_or_paid_nodes(self):
        for kind, field in [("UNETLoader", "unet_name"), ("CLIPLoader", "type"), ("VAELoader", "vae_name")]:
            data = inventory(self.graph)
            data[kind]["input"]["required"][field] = [[]]
            self.client._json.return_value = data
            with self.assertRaises(images.CloudError):
                await self.store.review(self.graph)
        data = inventory(self.graph)
        data["SaveImage"]["api_node"] = True
        self.client._json.return_value = data
        with self.assertRaises(images.CloudError):
            await self.store.review(self.graph)
        self.client.submit.assert_not_called()

    async def test_one_approved_job_and_rgb_png(self):
        body = await self.review()
        await self.store.begin(self.identity, body)
        record = await self.finish()
        self.assertEqual(record["status"], "succeeded", record)
        path = self.store.outputs / record["file"]["subfolder"] / record["file"]["filename"]
        with Image.open(path) as image:
            self.assertEqual(image.size, (513, 297))
        with self.assertRaises(ValueError):
            await self.store.begin(str(uuid4()), body)
        self.client.submit.assert_awaited_once()
        self.client.upload.assert_not_called()
        self.assertNotIn("Synthetic test image", json.dumps(record))

    def test_qwen_21_native_alpha_is_preserved_only_for_that_recipe(self):
        path = self.root / "native.png"
        record = dict(width=32, height=32, model="qwen21edit")
        native = Image.new("RGBA", (32, 32), (0, 128, 192, 255))
        native.putpixel((0, 0), (0, 128, 192, 241))
        native.save(path)
        original = path.read_bytes()
        images._verify_png(path, record)
        self.assertEqual(path.read_bytes(), original)
        with self.assertRaises(ValueError):
            images._verify_png(path, dict(record, model="zimage"))
        Image.new("RGBA", (32, 32), (0, 0, 0, 0)).save(path)
        with self.assertRaises(ValueError):
            images._verify_png(path, record)

    async def test_account_switch_blocks_submission(self):
        body = await self.review()
        self.client.principal.return_value = "account-B"
        await self.store.begin(self.identity, body)
        record = await self.finish()
        self.assertEqual(record["status"], "failed")
        self.client.submit.assert_not_called()

    async def test_changed_or_unapproved_payload_never_submits(self):
        body = await self.review()
        for flag in ("confirmUpload", "confirmSpend"):
            with self.assertRaises(ValueError):
                await self.store.begin(self.identity, {**body, flag: False})
        self.graph["prompt"]["inputs"]["text"] = "changed"
        with self.assertRaises(ValueError):
            await self.store.begin(self.identity, body)
        self.client.submit.assert_not_called()

    async def test_failed_validation_recovers_original_without_resubmitting(self):
        body = await self.review()
        good = self.client.download.side_effect
        self.client.download.side_effect = lambda item, path: Image.new(
            "RGBA", (512, 297), (0, 0, 0, 0)
        ).save(path)
        await self.store.begin(self.identity, body)
        record = await self.finish()
        self.assertTrue(record["canRecover"])
        self.assertFalse(list(self.store.outputs.rglob("*.png")))
        self.store.status(self.identity)
        self.assertNotIn(self.identity, self.store.tasks)
        self.client.download.side_effect = good
        self.store.recover(self.identity)
        record = await self.finish()
        self.assertEqual(record["status"], "succeeded")
        self.client.submit.assert_awaited_once()
        self.assertEqual(self.client.download.await_count, 2)


if __name__ == "__main__":
    unittest.main()
