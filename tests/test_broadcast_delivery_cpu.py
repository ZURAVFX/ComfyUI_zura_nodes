"""Synthetic, real FFmpeg/OpenEXR delivery qualification; no model or GPU calls."""
import importlib
import json
from fractions import Fraction
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import av
import numpy as np
from scipy.signal import correlate, correlation_lags
import torch
import v2_bootstrap
import folder_paths

for sub in ("paintout", "artist_studio"):
    ns = "ComfyUI_zura_nodes." + sub
    package = sys.modules.setdefault(ns, types.ModuleType(ns))
    package.__path__ = [str(v2_bootstrap.ROOT / sub)]
paint = importlib.import_module("ComfyUI_zura_nodes.paintout.paintout")
media = importlib.import_module("ComfyUI_zura_nodes.paintout.media")


def ffmpeg(*args):
    return subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)],
                          capture_output=True, check=True).stdout


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg required")
class BroadcastDeliveryCPU(unittest.TestCase):
    def test_nonzero_trim_fractional_and_integer_pcm_clock_and_working_colour(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(folder_paths, "get_output_directory", return_value=folder):
            root = Path(folder)
            for fps in (Fraction(24000, 1001), Fraction(24), Fraction(25), Fraction(30000, 1001)):
                with self.subTest(fps=fps):
                    directory = root / f"{fps.numerator}-{fps.denominator}"
                    directory.mkdir()
                    source, wave = directory / "source.mov", directory / "source.f32"
                    start, count, width, height = 7, 11, 67, 35
                    t = np.arange(48000) / 48000
                    audio = (.25*np.sin(2*np.pi*(600*t+2100*t*t))+.03*np.random.default_rng(14).standard_normal(t.size)).astype("<f4")
                    wave.write_bytes(audio.tobytes())
                    ffmpeg("-f", "lavfi", "-i", f"testsrc=size={width}x{height}:rate={fps}", "-f", "f32le",
                           "-ar", 48000, "-ac", 1, "-i", wave, "-frames:v", 24, "-c:v", "libx264",
                           "-pix_fmt", "yuv444p", "-c:a", "pcm_s24le", source)
                    plate = dict(fps=float(fps), fps_rational=str(fps), start=start, count=count,
                                 source={"kind":"video","path":str(source)}, space="linear_rec709")
                    out = media.Delivery(directory, plate, "EXR + HLG video", False)
                    for frame in range(count):
                        pixels = torch.full((height,width,3), .12+frame*.06)
                        if frame in (1,7):
                            pixels[15,15] = torch.tensor([-0.2,1.4,.5])
                        out.append(pixels)
                    record = out.finish()["images"][0]
                    path = root / record["subfolder"] / record["filename"]
                    sidecar = json.loads(path.with_suffix(".mov.json").read_text())
                    self.assertEqual(sidecar["clippedSamples"], record["clippedSamples"])
                    self.assertEqual(record["clippedSamples"], 4)
                    self.assertEqual(record["colour"], {"encoding":"acescg","sceneLinear":True})
                    self.assertEqual(sidecar["frameRate"], {"numerator":fps.numerator,"denominator":fps.denominator})
                    with av.open(str(path)) as mov:
                        stream = mov.streams.video[0]
                        self.assertEqual((stream.width,stream.height,stream.average_rate),(width,height,fps))
                        self.assertEqual((stream.codec_context.name,stream.codec_context.codec_tag),("prores","ap4h"))
                        self.assertNotIn(stream.codec_context.color_trc,(16,18))   # Not PQ or HLG.
                        self.assertEqual(mov.streams.audio[0].codec_context.name,"pcm_s24le")
                        decoded = list(mov.decode(video=0))
                        self.assertEqual([frame.pts*frame.time_base for frame in decoded],[frame/fps for frame in range(count)])
                        swatches = [np.asarray(frame.to_ndarray(format="rgb48le"))[0,0,1]/65535 for frame in decoded]
                        np.testing.assert_allclose(swatches,.12+np.arange(count)*.06,atol=.006,rtol=0)
                    audio_actual = np.frombuffer(ffmpeg("-i",path,"-map","0:a:0","-f","f32le","pipe:1"),dtype="<f4")
                    first,last = (round(frame*48000/fps) for frame in (start,start+count))
                    expected = audio[first:last]
                    self.assertLessEqual(abs(len(audio_actual)-len(expected)),2)
                    n = min(len(expected),len(audio_actual))
                    lag = correlation_lags(n,n)[np.argmax(correlate(audio_actual[:n],expected[:n],method="fft"))]
                    self.assertLessEqual(abs(lag),2)
                    self.assertGreater(float(np.corrcoef(audio_actual[:n],expected[:n])[0,1]), .98)

    def test_real_exr_patch_is_bit_exact_outside_matte_and_versioned(self):
        try:
            import OpenImageIO as oiio
        except ImportError:
            self.skipTest("OpenImageIO required for the uncropped float32 fixture")
        with tempfile.TemporaryDirectory() as folder, patch.object(folder_paths,"get_output_directory",return_value=folder):
            root = Path(folder)
            width,height,start,count = 67,35,5,3
            source = {"kind":"sequence","width":width,"height":height,"count":16}
            mask = {"kind":"rectangle","width":width,"height":height,"rect":[19,10,14,7],"count":1}
            plate = dict(source=source,mask=mask,space="acescg",processing="HDR (ACEScct)",start=start,count=count,
                         fps=25,fps_rational="25",rect=[0,0,width,height],padded=[64,128],resized=[height,width],
                         grow=0,feather=0)
            original = np.linspace(-.2,2.0,width*height*3,dtype=np.float32).reshape(height,width,3)
            decoded = paint.encode_ct(torch.full((count,64,128,3),.42))
            with patch.object(paint,"frames",side_effect=lambda *_:(original.copy() for __ in range(count))):
                first,second = [Path(paint.ZuraPaintoutUncrop().save(decoded,plate,"minishot/repair","float32",False,
                                         export_format="EXR sequence",motion_preview=False)["result"][0]) for _ in range(2)]
            self.assertEqual((first.name,second.name),("repair_0001","repair_0002"))
            for take in (first,second):
                self.assertEqual([p.name for p in sorted(take.glob("frame_*.exr"))],
                                 [f"frame_{i:06d}.exr" for i in range(start,start+count)])
                image = oiio.ImageInput.open(str(take/"frame_000005.exr"))
                self.assertTrue(image)
                try:
                    spec = image.spec()
                    self.assertEqual((spec.width,spec.height,spec.nchannels), (width,height,3))
                    self.assertEqual(spec.format,oiio.FLOAT)
                    frame = image.read_image(oiio.FLOAT)
                finally:
                    image.close()
                support = np.zeros((height,width),dtype=bool)
                support[10:17,19:33] = True
                np.testing.assert_array_equal(frame[~support],original[~support])
                np.testing.assert_allclose(frame[support],.42,atol=1e-6,rtol=0)
