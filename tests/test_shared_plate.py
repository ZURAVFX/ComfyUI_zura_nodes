"""Local-only shared Plate checks with synthetic media and mocked Cloud receipts."""

import importlib
import json
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from fractions import Fraction
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import av
import torch
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
for suffix in ("", "artist_studio", "paintout"):
    name = "_plate_checks" + ("." + suffix if suffix else "")
    package = types.ModuleType(name)
    package.__path__ = [str(ROOT / suffix)]
    sys.modules[name] = package

plate = importlib.import_module("_plate_checks.artist_studio.shared_plate")
private = importlib.import_module("_plate_checks.artist_studio.private_plate")


def plan(**opts):
    p = {
        "mode": "targeted",
        "stock": True,
        "source": "private.mov",
        "start": 2,
        "count": 6,
        "width": 128,
        "height": 64,
        "fps": 24,
        "colour": "srgb_display",
        "seed": 42,
        "prompt": "Remove the sign",
        "grow": 0,
        "feather": 0,
        "block": 32,
        "anchors": [{"file": "private.png", "frame": 5, "strength": 0.75}],
        "mask": "private-mask.png",
        "project": "",
        "revision": None,
    }
    p.update(opts)
    return p


def full(**opts):
    return plan(mode="full", stock=False, anchors=[], mask="", block=0, **opts)


class Recipes(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        # These are the actual native nodes_images primary-transform constants
        # (Rec.709 D65 -> Rec.2020 D65 -> AP1 D60, Bradford adapted), not an
        # identity colour substitute. Pixel I/O remains real OpenImageIO.
        matrices = types.ModuleType("comfy_extras.nodes_images")
        matrices._REC709_TO_REC2020 = (
            (0.6274038959346991, 0.3292830383778837, 0.0433130656874172),
            (0.0690972893582320, 0.9195403950754587, 0.0113623155663092),
            (0.0163914388751503, 0.0880133078772259, 0.8955952532476238),
        )
        matrices._REC2020_TO_ACESCG = (
            (0.9748949779244186, 0.0195991086370050, 0.0055059134385761),
            (0.0021795627977041, 0.9955354688932213, 0.0022849683090752),
            (0.0047972396837727, 0.0245320166345895, 0.9706707436816380),
        )
        colour_patch = patch.dict(sys.modules, {"comfy_extras.nodes_images": matrices})
        colour_patch.start()
        self.addCleanup(colour_patch.stop)

    def test_mask_and_anchors(self):
        g = plate._workflow(plan(), plate._STOCK)
        self.assertNotIn("private", json.dumps(g))
        self.assertEqual(g["guide"]["inputs"]["attention_mask"], ["invert_mask", 0])
        self.assertEqual(g["anchor_0"]["inputs"]["frame_idx"], 3)
        self.assertEqual(g["sample"]["inputs"]["positive"], ["anchor_0", 0])
        self.assertEqual(g["latent"]["inputs"]["length"], 9)
        self.assertEqual(g["trim"]["inputs"]["length"], 6)
        self.assertEqual(g["lora"]["inputs"]["strength_model"], 1.25)
        self.assertNotIn("block_mask", plate._workflow(plan(block=0), plate._STOCK))
        self.assertEqual(
            plate._positions(plan(anchors=[{"file": "x", "frame": -1, "strength": 0.5}])),
            [(5, 0.5)],
        )
        for invalid in (
            plan(anchors=[]),
            plan(count=0),
            plan(project="bad"),
            plan(block=-1),
            plan(colour="acescg"),
            plan(extra="LoadImage"),
            dict(full(), stock=True),
        ):
            with self.assertRaises(ValueError):
                plate.describe_plate(invalid)

    def test_full(self):
        g = plate._workflow(full(), plate._ADAPTERS["full"])
        self.assertNotIn("attention_mask", g["guide"]["inputs"])
        self.assertNotIn("mask", g)
        self.assertEqual(g["sample"]["inputs"]["positive"], ["guide", 0])
        self.assertEqual(g["lora"]["class_type"], "LTXICLoRALoaderModelOnly")
        self.assertEqual(g["lora"]["inputs"]["strength_model"], 1)

    async def test_no_automatic_stock_substitution(self):
        info = {"LoraLoaderModelOnly": {"input": {"required": {"lora_name": [[plate._STOCK]]}}}}
        client = AsyncMock()
        client._json.return_value = {"assets": []}
        self.assertEqual(await plate._adapter(client, info, "targeted", True), plate._STOCK)
        with self.assertRaises(plate.CloudError):
            await plate._adapter(client, info, "targeted", False)
        with self.assertRaises(plate.CloudError):
            await plate._adapter(client, info, "full", False)

    async def test_pinned_import_loader_path(self):
        client = AsyncMock()
        client._json.return_value = {
            "assets": [
                {
                    "size": 327318439,
                    "loader_path": "user__ltx-2.5-clean.safetensors",
                    "hash": "27f4f7ba552d3bf7273dd817291123a5934f17e7698ca9cd8945b079a5358393.safetensors",
                }
            ]
        }
        self.assertEqual(await plate._adapter(client, {}, "full", False), "user__ltx-2.5-clean.safetensors")

    def test_private_guide_roundtrip(self):
        guide = private.ZuraPlateGuideFile()
        workflow = private.private_graph(plan(stock=False))
        self.assertEqual(workflow["sample"]["inputs"]["model"], ["memory", 0])
        self.assertEqual(workflow["grow_mask"]["inputs"]["mask"], ["mask", 1])
        self.assertNotIn("mask_video", workflow)
        self.assertNotIn("private", json.dumps(workflow))
        with self.assertRaises(ValueError):
            private.private_graph(plan())
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            folders = types.SimpleNamespace(get_input_directory=lambda: tmp)
            files = {}
            with patch.dict(sys.modules, {"folder_paths": folders}):
                for key, shape, slot in [
                    ("source", (9, 64, 96, 3), 0),
                    ("mask", (9, 64, 96), 1),
                    ("clean_0", (1, 64, 96, 3), 0),
                ]:
                    pixels = torch.rand(shape, dtype=torch.float32)
                    private.pack_guide(workflow, files, root, key, pixels)
                    params = workflow[key]["inputs"]
                    self.assertTrue(torch.equal(guide.load(**params)[slot], pixels))
                    with self.assertRaises(ValueError):
                        guide.load(**{**params, "part_0": "../invalid.zplate"})
                    with self.assertRaises(ValueError):
                        guide.load(**{**params, "sha256": "0" * 64})

    async def test_private_ticket_binding(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            client = AsyncMock()
            client.endpoint = "https://dep-test.run.comfy.app"
            client.upload.return_value = {
                "__type": "core/ASSET",
                "info": {"id": "source", "file_path": "source.zplate"},
            }
            settings = MagicMock()
            settings.check.return_value = client
            pkg = types.SimpleNamespace(PlateCloudSettings=lambda: settings)
            with patch.dict(sys.modules, {"_plate_checks.artist_studio.plate_cloud_settings": pkg}):
                jobs = private.PrivatePlateJobs(root, root, root)
            jobs.schedule = MagicMock()

            def build(graph, folder):
                workflow = private.private_graph(graph)
                files = {}
                private.pack_guide(workflow, files, folder, "source", torch.rand(9, 64, 128, 3))
                return workflow, files, "reviewed"

            with patch.object(jobs, "_compile", build), patch.object(jobs, "_originals", return_value="reviewed"):
                report = await jobs.review(full())
                self.assertTrue(report["private"])
                client.upload.assert_not_called()
                client.submit.assert_not_called()
                identity = str(uuid4())
                await jobs.begin(
                    identity,
                    {
                        "graph": full(),
                        "fingerprint": report["fingerprint"],
                        "confirmUpload": True,
                        "confirmSpend": True,
                    },
                )
                record = jobs.read(identity)
                self.assertEqual(record["endpoint"], client.endpoint)
                async with jobs.connection(record) as target:
                    graph = await jobs.stage(identity, record, target)
                    self.assertEqual(graph["source"]["inputs"]["part_0"], client.upload.return_value)
                    self.assertNotIn("private.mov", json.dumps(graph))
                self.assertNotIn(identity, jobs.staged)
                client.submit.assert_not_called()

    async def test_review_and_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            jobs = plate.SharedPlateJobs(root, root, root)
            jobs.schedule = MagicMock()
            client = AsyncMock()
            client.__aenter__.return_value = client
            client.principal.return_value = "reviewing-account"
            jobs.client = AsyncMock(return_value=client)

            def prepare(graph, folder):
                file = folder / "source.mov"
                file.write_bytes(b"synthetic")
                return {"source.mov": file}, "original"

            with (
                patch.object(plate, "_verify"),
                patch.object(plate, "_prepare", prepare),
                patch.object(plate, "_adapter", AsyncMock(return_value=plate._ADAPTERS["full"])),
            ):
                report = await jobs.review(full())
                client.upload.assert_not_called()
                client.submit.assert_not_called()
                identity = str(uuid4())
                body = {
                    "graph": full(),
                    "fingerprint": report["fingerprint"],
                    "confirmSpend": True,
                    "confirmUpload": True,
                }
                with self.assertRaises(ValueError):
                    await jobs.begin(identity, dict(body, confirmSpend=False))
                with self.assertRaises(ValueError):
                    await jobs.begin(identity, dict(body, graph=full(seed=0)))
                body["fingerprint"] = (await jobs.review(full()))["fingerprint"]
                await jobs.begin(identity, body)
                try:
                    with self.assertRaises(ValueError):
                        await jobs.begin(str(uuid4()), body)
                    with patch.object(plate, "_originals", return_value="changed"), self.assertRaises(ValueError):
                        await jobs.stage(identity, jobs.read(identity), client)
                    client.upload.assert_not_called()
                finally:
                    jobs.staged.pop(identity)[0]["temp"].cleanup()

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg required")
    def test_fractional_delivery_after_rounded_worker_export(self):
        # Comfy's native SaveVideo can write 23.976 for a 24000/1001 plate.
        rate = Fraction(24000, 1001)
        count = 17
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            folders = types.SimpleNamespace(get_input_directory=lambda: tmp, get_output_directory=lambda: tmp)
            source, result = root / "original.mov", root / "worker.mov"
            ffmpeg = ["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i"]
            subprocess.run(
                ffmpeg + ["testsrc2=s=160x96:r=24000/1001", "-f", "lavfi", "-i",
                          "sine=frequency=400:sample_rate=48000", "-t", "1", "-c:v", "libx264",
                          "-bf", "0", "-c:a", "pcm_s16le", str(source)],
                check=True,
            )
            subprocess.run(
                ffmpeg + ["testsrc2=s=160x96:r=2997/125", "-frames:v", str(count), "-c:v",
                          "prores_ks", "-profile:v", "4", "-pix_fmt", "yuv444p10le", str(result)],
                check=True,
            )
            with patch.dict(sys.modules, {"folder_paths": folders}):
                graph = full(source=str(source), width=160, height=96, start=0, count=count, fps=float(rate))
                _, digest = plate._prepare(graph, root)
                output = plate._deliver(result, {"plate": graph, "source": digest})
                master, preview = output["images"]
                for item in (master, preview):
                    with av.open(str(root / item["subfolder"] / item["filename"])) as movie:
                        self.assertEqual(movie.streams.video[0].average_rate, rate)
                        pts = [f.pts * f.time_base for f in movie.decode(video=0)]
                        self.assertEqual(pts, [i / rate for i in range(count)])
                        audio = movie.streams.audio[0]
                        self.assertAlmostEqual(float(audio.duration * audio.time_base), float(count / rate), delta=0.001)

                # Delay just frame five by half a frame. Duration, count and
                # average rate still match the expected source exactly.
                uneven = root / "uneven.mov"
                subprocess.run(
                    ffmpeg + ["testsrc2=s=160x96:r=24000/1001", "-vf",
                              r"settb=1/24000,setpts=PTS+500*eq(N\,5)", "-frames:v", str(count),
                              "-fps_mode", "passthrough", "-enc_time_base", "1:24000",
                              "-video_track_timescale", "24000", "-c:v", "prores_ks",
                              "-profile:v", "4", "-pix_fmt", "yuv444p10le", str(uneven)],
                    check=True,
                )
                with self.assertRaisesRegex(ValueError, "uneven frame timing"):
                    plate._deliver(uneven, {"plate": graph, "source": digest})

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg required")
    def test_silent_trim_and_local_master(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            folders = types.SimpleNamespace(get_input_directory=lambda: tmp, get_output_directory=lambda: tmp)
            source, result = root / "source-original.mov", root / "synthetic.mov"
            subprocess.run(
                [
                    "ffmpeg",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=s=160x96:r=24",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=400",
                    "-t",
                    "0.5",
                    "-c:v",
                    "libx264",
                    "-c:a",
                    "aac",
                    str(source),
                ],
                check=True,
            )
            with patch.dict(sys.modules, {"folder_paths": folders}):
                graph = full(source=str(source))
                files, digest = plate._prepare(graph, root)
                with av.open(str(files["source.mov"])) as movie:
                    self.assertFalse(movie.streams.audio)
                    frames = [frame.to_ndarray(format="rgb24") for frame in movie.decode(video=0)]
                    self.assertEqual(len(frames), 9)
                    self.assertTrue((frames[-1] == frames[5]).all())
                subprocess.run(
                    [
                        "ffmpeg",
                        "-loglevel",
                        "error",
                        "-i",
                        str(files["source.mov"]),
                        "-frames:v",
                        "6",
                        "-c:v",
                        "prores_ks",
                        "-profile:v",
                        "4",
                        "-pix_fmt",
                        "yuv444p10le",
                        str(result),
                    ],
                    check=True,
                )
                output = plate._deliver(result, {"plate": graph, "source": digest})
                master, preview = output["images"]
                self.assertTrue(preview["filename"].endswith(".mp4"))
                with av.open(str(root / master["subfolder"] / master["filename"])) as movie:
                    self.assertTrue(movie.streams.audio)
                    v = movie.streams.video[0]
                    self.assertEqual((v.width, v.height, v.frames), (160, 96, 6))

    @unittest.skipUnless(
        importlib.util.find_spec("OpenImageIO") and shutil.which("ffmpeg"),
        "OpenImageIO and FFmpeg required",
    )
    def test_mask_and_clean_pixels(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            folders = types.SimpleNamespace(get_input_directory=lambda: tmp, get_output_directory=lambda: tmp)
            source, anchor, mask = (
                root / "input",
                root / "anchor.png",
                root / "mask.png",
            )
            source.mkdir()
            for i in range(8):
                Image.new("RGB", (128, 64), (20 * i, 60, 70)).save(source / f"{i}.png")
            Image.new("RGB", (128, 64), "blue").save(anchor)
            matte = Image.new("RGB", (128, 64), "black")
            matte.paste("white", (10, 10, 30, 30))
            matte.save(mask)
            graph = plan(
                source=str(source),
                mask=str(mask),
                anchors=[{"file": str(anchor), "frame": 5, "strength": 0.75}],
            )
            with patch.dict(sys.modules, {"folder_paths": folders}):
                files, _ = plate._prepare(graph, root)
                job = private.PrivatePlateJobs.__new__(private.PrivatePlateJobs)
                exact, staged, _ = job._compile(dict(graph, stock=False), root)
                self.assertEqual(len(staged), 3)
                expected = plate._plate(graph)
                for key, field, port in (("mask", "_work_mask", 1), ("source", "_work_images", 0)):
                    actual = private.ZuraPlateGuideFile().load(**exact[key]["inputs"])[port]
                    self.assertTrue(torch.equal(actual, expected[field]))
                self.assertEqual(set(files), {"mask_video.mov", "source.mov", "clean_0.png"})
                with av.open(str(files["mask_video.mov"])) as movie:
                    pixels = next(movie.decode(video=0)).to_ndarray(format="rgb24")
                    self.assertEqual((pixels[20, 20, 0], pixels[50, 50, 0]), (255, 0))


if __name__ == "__main__":
    unittest.main()
