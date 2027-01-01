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
from fractions import Fraction
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

# Load PyAV before patch.dict restores sys.modules between tests. Reloading
# its native types can leave frames incompatible with the video reformatter.
import av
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


class FrameMapping(unittest.TestCase):
    def test_identity_nearest_and_invalid_duration(self):
        indices = media.source_frame_indices
        self.assertEqual(indices(1440, "24000/1001", 1440, "24"), list(range(1440)))
        self.assertEqual(indices(25, 25, 24, 24), [*range(13), *range(12, 24)])
        self.assertEqual(indices(24, 24, 25, 25), [*range(12), *range(13, 25)])
        self.assertEqual(indices(6, 24, 12, 48), [0, 2, 4, 6, 8, 11])
        for dims in [(25, 25, 22, 24), (48, 24, 48, 30), (120, 24, 1, 24)]:
            with self.subTest(dims=dims), self.assertRaises(ValueError):
                indices(*dims)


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

    def test_upscale_keeps_source_rate_and_audio_for_both_formats(self):
        utility = importlib.import_module("_partner_test.artist_studio.video_credit_source")
        selection = dict(operation="upscale", asset_id="a"*32, source_pin=utility._pin(self.source),
                         start_frame=2, frame_count=12)
        provider = self.root / "upscaled.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                        "testsrc2=size=320x192:rate=24", "-frames:v", "12", "-c:v", "libx264",
                        str(provider)], check=True)
        with patch.object(utility, "uploaded_video", return_value=self.source):
            for fmt in ("mp4", "mov"):
                result = utility.ZuraVideoCreditUpscaleOutput().save(Clip(str(provider)), selection, fmt)
                file = result["ui"]["images"][0]
                info = media._video(self.outputs / file["subfolder"] / file["filename"])
                self.assertEqual((info["width"], info["height"], info["fps_rational"],
                                  info["source_frames"], info["has_audio"]), (320, 192, "24000/1001", 12, True))
            with self.assertRaisesRegex(ValueError, "framing"):
                utility.ZuraVideoCreditUpscaleOutput().save(Clip(str(self.source)), selection, "mov")

    def test_recast_protects_off_ratio_source_without_stretch(self):
        self.assertEqual(media._recast_canvas(640, 416), (640, 480, 0, 32))
        self.assertEqual(media._recast_canvas(1920, 1080), (1920, 1080, 0, 0))
        self.assertEqual(media._recast_canvas(416, 640), (480, 640, 32, 0))
        clip, selection = media.ZuraPartnerClip().prepare(self.ref, media._digest(self.source), 0, 12, False, True)
        provider = self.root / "padded.mp4"
        provider.write_bytes(clip.get_stream_source().getvalue())
        master, timing = self.deliver(provider, selection)
        self.assertEqual((timing["width"], timing["height"]), (160, 96))
        self.assertEqual(media._video(master)["source_frames"], 12)

    def test_magi_five_second_tail_and_25_to_24_delivery(self):
        path = self.inputs / "zura_partner" / "performance.mp4"
        self.numbered(path, 120, 24, "160x104")
        provider = self.root / "magi.mp4"
        self.numbered(provider, 130, 25, "320x240")
        _, selection = media.ZuraPartnerClip().prepare(str(path), media._digest(path), 0, 120, False,
                                                        recast=True, magi=True)
        master, timing = self.deliver(provider, selection)
        self.assertEqual((timing["provider_frames"], timing["source_frames"]), (130, 120))
        self.assertEqual((timing["width"], timing["height"]), (160, 104))
        self.assertEqual(media._video(master)["fps_rational"], "24")
        with self.assertRaisesRegex(ValueError, "duration"):
            self.deliver(provider, dict(selection, magi=False))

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

    def numbered(self, dest, count, rate, size="160x96"):
        # Successive flat luma values make a duplicated, skipped or blended frame detectable.
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                f"nullsrc=s={size}:rate={rate},geq=lum='32+7*mod(N,30)':cb=128:cr=128",
                "-frames:v", str(count), "-c:v", "libx264", "-crf", "0", "-pix_fmt", "yuv420p", str(dest),
            ],
            check=True,
        )

    def deliver(self, provider, selection, mode="restore", **options):
        result = media.ZuraPartnerDelivery().save(Clip(str(provider)), mode, selection=selection, **options)
        ref = result["ui"]["images"][0]
        master = self.outputs / ref["subfolder"] / ref["filename"]
        return master, ref["timing"]

    def test_face_fix_end_hold_uses_only_the_reviewed_frames(self):
        def indices(clip):
            raw = subprocess.check_output([
                "ffmpeg", "-v", "error", "-i", str(clip), "-vf", "format=yuv444p,extractplanes=y",
                "-f", "rawvideo", "-",
            ])
            pixels = np.frombuffer(raw, dtype="u1").reshape(-1, 160 * 96)
            return np.rint((pixels.mean(axis=1) - 32) / 7).astype(int).tolist()

        for rate, count, hold in [(24, 22, 2), (25, 24, 1), ("30000/1001", 15, 15)]:
            with self.subTest(rate=rate):
                source = self.source.with_name(f"trim-{count}.mp4")
                self.numbered(source, 30, rate)
                clip, selection = media.ZuraPartnerClip().prepare(
                    str(source), media._digest(source), 3, count, False, face_fix_hold=hold
                )
                self.assertEqual((selection["start_frame"], selection["frame_count"]), (3, count))
                sent = media._stream(clip, self.root / f"sent-{count}.mp4")
                expected = list(range(3, 3 + count))
                self.assertEqual(indices(sent), expected + [expected[-1]] * hold)
                # Give the returned tail different values so an incorrect last-frame
                # substitution or a hidden retime cannot pass unnoticed.
                provider = self.root / f"face-fix-{count}.mp4"
                self.numbered(provider, count + hold, rate)
                master, timing = self.deliver(provider, selection)
                self.assertEqual(timing["sampling"], "trimmed_tail")
                self.assertEqual(timing["provider_frames"], count + hold)
                self.assertEqual(timing["source_frames"], count)
                self.assertEqual(media._video(master)["fps_rational"], str(rate))
                self.assertEqual(indices(master), list(range(count)))

    def test_face_fix_strict_return_and_original_sound(self):
        node = media.ZuraPartnerClip()
        sha = media._digest(self.source)
        for count, hold in [(11, 13), (12, 11), (22, 3), (24, 1), (23, True)]:
            with self.subTest(count=count, hold=hold), self.assertRaisesRegex(ValueError, "Face Fix"):
                node.prepare(self.ref, sha, 0, count, False, face_fix_hold=hold)
        for audio, recast, magi in [(True, False, False), (False, True, False), (False, False, True)]:
            with self.assertRaisesRegex(ValueError, "Face Fix"):
                node.prepare(self.ref, sha, 0, 22, audio, recast, magi, 2)
        clip, selection = node.prepare(self.ref, sha, 2, 22, False, face_fix_hold=2)
        sent = media._stream(clip, self.root / "silent.mp4")
        self.assertFalse(media._video(sent)["has_audio"])
        for count in (22, 24):
            provider = self.root / f"returned-{count}.mp4"
            self.numbered(provider, count, 24)
            master, timing = self.deliver(provider, selection)
            self.assertEqual(timing["sampling"], "one_to_one" if count == 22 else "trimmed_tail")
            self.assertEqual(media._video(master)["fps_rational"], "24000/1001")
            samples = subprocess.check_output([
                "ffmpeg", "-v", "error", "-i", str(master), "-vn", "-ac", "1", "-f", "s16le", "-",
            ])
            self.assertEqual(len(samples) // 2, round(22 * 44100 * Fraction(1001, 24000)))
        for i, (count, rate, size) in enumerate([(23, 24, "160x96"), (24, 25, "160x96"), (24, 24, "320x192")]):
            provider = self.root / f"bad-{i}.mp4"
            self.numbered(provider, count, rate, size)
            with self.assertRaisesRegex(ValueError, "Face Fix"):
                self.deliver(provider, selection)
        with self.assertRaisesRegex(ValueError, "Face Fix"):
            self.deliver(sent, dict(selection, face_fix_hold=1))
        with self.assertRaisesRegex(ValueError, "Face Fix"):
            self.deliver(sent, selection, mode="silent")

    def test_protect_face_plate_stops_before_handoff_or_recovers_paid_input(self):
        node = media.ZuraPartnerClip()
        face = importlib.import_module("_partner_test.artist_studio.face_plate")
        sha = media._digest(self.source)
        args = (self.ref, sha, 2, 22, False)
        for issue in (ImportError(), face.UncertainFace("ambiguous")):
            with (
                patch.object(face, "track_source", side_effect=issue),
                patch.object(media, "encode_selection") as send,
            ):
                with self.assertRaisesRegex(ValueError, "Nothing was sent"):
                    node.prepare(*args, protect_face_plate=True)
                send.assert_not_called()
        with patch.object(face, "track_source", return_value=((80.0, 48.0, 32.0),) * 22) as tracker:
            _, plain = node.prepare(*args)
            self.assertNotIn("face_plate_track", plain)
            tracker.assert_not_called()
            _, selection = node.prepare(*args, face_fix_hold=2, protect_face_plate=True)
            self.assertEqual(tracker.call_args.args[2:], (2, 22))
        provider = self.root / "paid.mp4"
        self.numbered(provider, 24, 24)
        saved = media.ZuraPartnerDelivery().save(Clip(str(provider)), "restore", selection=selection)
        ref = saved["ui"]["images"][0]
        raw = saved["ui"]["zura_provider"][0]
        self.assertEqual(
            (self.outputs / raw["subfolder"] / raw["filename"]).read_bytes(), provider.read_bytes()
        )
        timing = ref["timing"]
        self.assertTrue(timing["protected_face_plate"])
        self.assertEqual((timing["provider_frames"], timing["source_frames"]), (24, 22))
        self.assertEqual(timing["sampling"], "trimmed_tail")
        master = media._video(self.outputs / ref["subfolder"] / ref["filename"])
        self.assertEqual(master["fps_rational"], "24000/1001")
        self.assertTrue(master["has_audio"])
        # A failed local composite cannot be passed to downstream nodes as a master.
        blocker = object()
        fake = types.SimpleNamespace(ExecutionBlocker=lambda _: blocker)
        with patch.dict(sys.modules, {"comfy_execution.graph_utils": fake}):
            for invalid in [dict(selection, sha256="0" * 64), dict(selection, face_plate_track=())]:
                saved = media.ZuraPartnerDelivery().save(
                    Clip(BytesIO(provider.read_bytes())), "restore", selection=invalid
                )
                self.assertNotIn("images", saved["ui"])
                self.assertIs(saved["result"][0], blocker)
                raw = saved["ui"]["zura_provider"][0]
                self.assertEqual(
                    (self.outputs / raw["subfolder"] / raw["filename"]).read_bytes(), provider.read_bytes()
                )

    def test_face_plate_is_spatially_bounded_and_rejects_unreliable_tracks(self):
        face = importlib.import_module("_partner_test.artist_studio.face_plate")
        source = np.full((160, 160, 3), 128, dtype=np.uint8)
        proposed = source.copy()
        proposed[::2] += 8
        proposed[1::2] -= 8
        proposed[75:85, 68:78] = 0
        mask = np.zeros((160, 160), bool)
        mask[58:103, 62:99] = True
        blended = face.composite(source, proposed, (80.0, 80.0, 40.0))
        self.assertTrue(np.array_equal(source[~mask], blended[~mask]))
        self.assertEqual(int(blended[80, 72, 0]), 128)
        self.assertGreater(int(blended[80, 85, 0]), 132)
        with self.assertRaises(ValueError):
            face.composite(source, proposed[:-1], (80.0, 80.0, 40.0))
        with self.assertRaisesRegex(ValueError, "120 frames"):
            face.track_source(self.source, media._video(self.source), 0, 121)

    def test_delivery_preserves_exact_ticks_and_visible_frame_identity(self):
        for i, (rate, count, returned, provided_rate) in enumerate(
            [("24000/1001", 24, 24, 24), ("30000/1001", 30, 24, 24), ("25", 25, 24, 24),
             ("24", 24, 25, 25), ("24", 24, 23, 24), ("24", 24, 25, 24), ("24", 24, 60, 60)]
        ):
            with self.subTest(rate=rate, returned=returned):
                source = self.source.with_name(f"silent-{i}.mp4")
                self.numbered(source, count + 3, rate)
                provider = self.root / f"result-{i}.mp4"
                self.numbered(provider, returned, provided_rate)
                _, selection = media.ZuraPartnerClip().prepare(str(source), media._digest(source), 3, count, False)
                master, timing = self.deliver(provider, selection)
                self.assertEqual(timing["sampling"], "one_to_one" if count == returned else "nearest")
                for path in (master, master.parent / "preview.mp4"):
                    info = media._video(path)
                    self.assertEqual((info["source_frames"], info["fps_rational"], info["has_audio"]), (count, rate, False))
                    pts = json.loads(subprocess.check_output([
                        "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts",
                        "-of", "json", str(path),
                    ]))["frames"]
                    self.assertEqual([f["pts"] for f in pts], [n * Fraction(rate).denominator for n in range(count)])
                raw = subprocess.check_output([
                    "ffmpeg", "-v", "error", "-i", str(master), "-vf", "format=yuv444p,extractplanes=y",
                    "-f", "rawvideo", "-",
                ])
                measured = np.frombuffer(raw, dtype="u1").reshape(count, -1).mean(axis=1)
                # ProRes quantisation and luma conversion move patches by roughly 1-2 codes.
                # Decode the seven-code marker before comparing every frame index exactly.
                expected = np.asarray(media.source_frame_indices(count, rate, returned, provided_rate)) % 30
                np.testing.assert_array_equal(np.rint((measured - 32) / 7), expected)

    def test_raster_and_source_pin(self):
        source = self.source.with_name("plate.mp4")
        self.numbered(source, 8, 24, "640x416")
        provider = self.root / "large.mp4"
        self.numbered(provider, 8, 24, "960x624")
        _, selection = media.ZuraPartnerClip().prepare(str(source), media._digest(source), 0, 8, False)
        master, timing = self.deliver(provider, selection)
        self.assertEqual((timing["width"], timing["height"]), (640, 416))
        self.assertEqual((media._video(master)["width"], media._video(master)["height"]), (640, 416))
        square = self.root / "square.mp4"
        self.numbered(square, 8, 24, "320x320")
        with self.assertRaisesRegex(ValueError, "aspect ratio"):
            self.deliver(square, selection)
        _, timing = self.deliver(square, selection, keep_provider_size=True)
        self.assertEqual((timing["width"], timing["height"]), (320, 320))
        with source.open("ab") as stream:
            stream.write(b"changed")
        with self.assertRaisesRegex(ValueError, "changed"):
            self.deliver(provider, selection)

    def test_trimmed_soundtrack_and_generated_durations(self):
        sha = media._digest(self.source)
        _, selection = media.ZuraPartnerClip().prepare(self.ref, sha, 6, 12, False)
        provider = self.root / "short.mp4"
        self.numbered(provider, 12, 24)
        master, _ = self.deliver(provider, selection)
        def pcm(path):
            raw = subprocess.check_output([
                "ffmpeg", "-v", "error", "-i", str(path), "-vn", "-f", "f32le", "-",
            ])
            return np.frombuffer(raw, dtype="<f4")
        start = round(6 * Fraction(1001, 24000) * 44100)
        length = round(12 * Fraction(1001, 24000) * 44100)
        np.testing.assert_allclose(pcm(master), pcm(self.source)[start:start+length], atol=0.000002)
        with self.assertRaisesRegex(ValueError, "duration"):
            self.deliver(self.source, selection)
        _, still = media.ZuraPartnerStill().prepare(self.ref, sha, 5)
        padded = self.root / "camera-56.mp4"
        self.numbered(padded, 56, 24)
        master, timing = self.deliver(padded, still, "provider", target_seconds=2, keep_provider_size=True)
        self.assertEqual(timing["source_frames"], 48)
        self.assertEqual(timing["sampling"], "trimmed_tail")
        self.assertEqual(media._video(master)["fps_rational"], "24000/1001")
        padded_tail = self.root / "extend-46.mp4"
        self.numbered(padded_tail, 46, 24)
        master, timing = self.deliver(padded_tail, selection, "provider", target_seconds=1, keep_provider_size=True)
        self.assertEqual(timing["source_frames"], 36)
        self.assertEqual(timing["sampling"], "trimmed_tail")
        for count, item in [(24, still), (36, selection)]:
            generated = self.root / f"generated-{count}.mp4"
            self.generate(generated, count, 880)
            movie, timing = self.deliver(generated, item, "provider", target_seconds=1, keep_provider_size=True)
            self.assertEqual((timing["source_frames"], timing["source_fps"]), (count, "24000/1001"))
            samples = pcm(movie)
            self.assertAlmostEqual(np.argmax(abs(np.fft.rfft(samples))) * 44100 / len(samples), 880, delta=2)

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
