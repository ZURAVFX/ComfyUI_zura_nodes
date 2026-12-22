"""Synthetic media exercises upload boundaries, trims, duration, soundtrack and HLG delivery."""

import importlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import numpy as np
from aiohttp import web
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
for part in ("", "artist_studio", "paintout"):
    name = "_partner_test" + ("." + part if part else "")
    pkg = types.ModuleType(name)
    pkg.__path__ = [str(ROOT / part)]
    sys.modules[name] = pkg
media = importlib.import_module("_partner_test.artist_studio.partner_media")


class Clip:
    def __init__(self, value):
        self.source = value

    def get_stream_source(self):
        return self.source


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg required")
class PartnerMedia(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.inputs = self.root / "input"
        self.outputs = self.root / "output"
        self.source = self.inputs / "zura_partner" / "clip.mp4"
        self.source.parent.mkdir(parents=True)
        self.ref = self.source.relative_to(self.inputs).as_posix()
        self.folders = types.SimpleNamespace(
            get_input_directory=lambda: str(self.inputs), get_output_directory=lambda: str(self.outputs)
        )
        comfy = types.SimpleNamespace(InputImpl=types.SimpleNamespace(VideoFromFile=Clip))
        modules = patch.dict(sys.modules, {"folder_paths": self.folders, "comfy_api.latest": comfy})
        modules.start()
        self.addCleanup(modules.stop)
        self.generate(self.source, 24, 440)

    def generate(self, dest, count, hz, hdr=False):
        opts = ["-c:v", "libx264", "-pix_fmt", "yuv420p"]
        if hdr:
            opts = [
                "-c:v",
                "prores_ks",
                "-profile:v",
                "4",
                "-pix_fmt",
                "yuv444p10le",
                "-color_primaries",
                "bt2020",
                "-color_trc",
                "arib-std-b67",
                "-colorspace",
                "bt2020nc",
                "-bsf:v",
                "prores_metadata=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc",
            ]
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=160x96:rate=24000/1001",
                "-f",
                "lavfi",
                "-i",
                f"sine=frequency={hz}",
                "-t",
                str(count * 1001 / 24000),
                *opts,
                "-c:a",
                "aac",
                "-metadata",
                "title=private",
                str(dest),
            ],
            check=True,
        )

    def test_still_and_scope(self):
        pic = self.source.with_suffix(".png")
        Image.new("RGB", (160, 96), "red").save(pic)
        row = media.probe(str(pic), "image")
        self.assertEqual(set(row), {"sha256", "width", "height"})
        node = media.ZuraPartnerStill()
        tensor = node.prepare(str(pic), row["sha256"], -1)[0]
        self.assertEqual(tensor.shape, (1, 96, 160, 3))
        wrong = self.inputs / "other.png"
        shutil.copyfile(pic, wrong)
        for name in (
            "other.png",
            "zura_partner/../other.png",
            "zura_partner//clip.png",
            "zura_partner/./clip.png",
        ):
            with self.assertRaises(ValueError):
                media.probe(name, "image")
        os.link(pic, self.inputs / "alias.png")
        with self.assertRaises(ValueError):
            media.probe(str(pic), "image")

    def test_selection(self):
        row = media.probe(self.ref, "video")
        self.assertEqual((row["frames"], row["hasAudio"]), (24, True))
        self.assertAlmostEqual(row["fps"], 24000 / 1001)
        still = media.ZuraPartnerStill().prepare(self.ref, row["sha256"], 8)[0]
        self.assertEqual(still.shape, (1, 96, 160, 3))
        for audio in (False, True):
            selected = media.ZuraPartnerClip().prepare(self.ref, row["sha256"], 2, 12, audio)[0]
            self.assertIsInstance(selected.source, BytesIO)
            self.assertNotIn(b"private", selected.source.getvalue())
            info = media._video(media._stream(selected, self.root / f"selection-{audio}.mp4"))
            self.assertEqual(
                (info["source_frames"], info["has_audio"], info["fps_rational"]), (12, audio, "24000/1001")
            )
        with self.source.open("ab") as f:
            f.write(b"changed")
        with self.assertRaisesRegex(ValueError, "changed"):
            media.ZuraPartnerClip().prepare(self.ref, row["sha256"], 2, 12, False)

    def test_delivery(self):
        provider = self.root / "short.mp4"
        self.generate(provider, 18, 880)
        for mode, hz in (("restore", 440), ("provider", 880), ("silent", 0), ("hdr", 440)):
            if mode == "hdr":
                provider = self.root / "hdr.mov"
                self.generate(provider, 18, 880, True)
                with self.assertRaises(ValueError):
                    media._video(provider)
                with self.assertRaises(ValueError):
                    media._video(self.source, True)
            result = media.ZuraPartnerDelivery().save(
                Clip(BytesIO(provider.read_bytes())), mode, Clip(str(self.source))
            )
            ref = result["ui"]["images"][0]
            master = self.outputs / ref["subfolder"] / ref["filename"]
            preview = master.parent / ref["preview"]["filename"]
            info = media._video(master, mode == "hdr")
            self.assertEqual(
                (info["source_frames"], info["fps_rational"], info["has_audio"]), (18, "24000/1001", bool(hz))
            )
            self.assertEqual(media._video(preview)["source_frames"], 18)
            if hz:
                samples = subprocess.check_output(
                    [
                        "ffmpeg",
                        "-v",
                        "error",
                        "-i",
                        str(master),
                        "-vn",
                        "-ac",
                        "1",
                        "-ar",
                        "24000",
                        "-f",
                        "f32le",
                        "-",
                    ]
                )
                signal = np.frombuffer(samples, dtype="<f4")
                self.assertAlmostEqual(len(signal) / 24000, 18 * 1001 / 24000, places=3)
                self.assertAlmostEqual(np.argmax(abs(np.fft.rfft(signal))) * 24000 / len(signal), hz, delta=2)

    async def test_probe_route(self):
        routes = web.RouteTableDef()
        media.register(routes)
        post, preview = [r.handler for r in routes]

        async def body():
            return {"file": self.ref, "kind": "video"}

        request = types.SimpleNamespace(
            remote="127.0.0.1",
            host="localhost:8188",
            headers={},
            json=body,
            content_type="application/json",
            content_length=45,
        )
        result = json.loads((await post(request)).body)
        self.assertEqual(result["name"], "clip.mp4")
        request.match_info = {"token": result["preview_url"].split("/")[-1]}
        self.assertIsInstance(await preview(request), web.FileResponse)
        request.headers = {"Sec-Fetch-Site": "cross-site"}
        with self.assertRaises(web.HTTPForbidden):
            await post(request)
        with self.assertRaises(web.HTTPForbidden):
            await preview(request)


if __name__ == "__main__":
    unittest.main()
