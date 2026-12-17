"""Real ProRes output: codec, working RGB, exact cadence and float limits."""
import importlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import types
import unittest
from fractions import Fraction
from unittest.mock import patch

import av
import numpy as np
import v2_bootstrap

name='ComfyUI_zura_nodes.artist_studio'
if name not in sys.modules:
    package=types.ModuleType(name);package.__path__=[str(v2_bootstrap.ROOT/'artist_studio')];sys.modules[name]=package
# Load only the real media resolver; importing the entire Paintout package
# would register ComfyUI routes in this standalone test.
paintout_name='ComfyUI_zura_nodes.paintout'
if paintout_name not in sys.modules:
    package=types.ModuleType(paintout_name);package.__path__=[str(v2_bootstrap.ROOT/'paintout')];sys.modules[paintout_name]=package
prores=importlib.import_module(name+'.hdr_prores')

@unittest.skipUnless(shutil.which('ffmpeg'),'FFmpeg required')
class ProResTests(unittest.TestCase):
    def test_portable_ffmpeg_writes_master_and_browser_preview_without_path(self):
        ffmpeg = Path(shutil.which('ffmpeg')).resolve()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            local = root/'ffmpeg'/'bin'/('ffmpeg.exe' if os.name == 'nt' else 'ffmpeg')
            local.parent.mkdir(parents=True)
            try:
                local.hardlink_to(ffmpeg)
            except OSError:
                shutil.copy2(ffmpeg, local)
            folder_paths = types.ModuleType('folder_paths')
            folder_paths.base_path = str(root)
            with patch.dict(sys.modules, {'folder_paths': folder_paths}), patch.object(shutil, 'which', return_value=None):
                master = prores.write_prores4444([np.full((32,32,3),.5,dtype=np.float32)], root/'master.mov',
                                                   width=32, height=32, count=1, fps=25, source_space='srgb_display')
                preview = prores.make_sdr_preview(master)
            self.assertEqual(prores.inspect_prores4444(master)['codec'],'prores4444')
            with av.open(str(preview)) as container:
                self.assertEqual(container.streams.video[0].codec_context.name, 'h264')

    def test_director_audio_reaches_the_last_frame(self):
        # Ending the video encoder with -frames:v can drop the last PCM packet.
        pixels = np.full((32, 32, 3), .3, dtype=np.float32)
        for sample_rate in (32000, 48000):
            count = round(sample_rate * 101 / 24)
            samples = np.zeros((1, 2, count), dtype=np.float32)
            samples[:, :, -100:] = .25
            with self.subTest(sample_rate=sample_rate), tempfile.TemporaryDirectory() as folder:
                output = Path(folder) / 'director.mov'
                prores.write_prores4444([pixels] * 101, output, width=32, height=32, count=101,
                                        fps=24, audio={'waveform': samples, 'sample_rate': sample_rate})
                with av.open(str(output)) as container:
                    self.assertEqual(container.streams.video[0].frames, 101)
                    pcm = list(container.decode(audio=0))
                    self.assertLessEqual(abs(sum(frame.samples for frame in pcm) - count), 1)
                    self.assertTrue(np.any(pcm[-1].to_ndarray()))

    def test_comfy_video_component_clock_survives_prores_export(self):
        # GetVideoComponents emits a float. CreateVideo wraps it with
        # Fraction(fps), which can exceed the MOV track timescale limit.
        pixels = np.full((64, 64, 3), .3, dtype=np.float32)
        for expected in (Fraction(24000, 1001), Fraction(30000, 1001), Fraction(60000, 1001),
                         Fraction(2997, 125), Fraction(25)):
            with self.subTest(rate=expected), tempfile.TemporaryDirectory() as folder:
                clock = Fraction(float(expected))
                dest = Path(folder) / 'upscaled.mov'
                prores.write_prores4444([pixels] * 9, dest, width=64, height=64, count=9, fps=clock)
                with av.open(str(dest)) as movie:
                    self.assertEqual(movie.streams.video[0].average_rate, expected)
                    self.assertEqual(movie.streams.video[0].frames, 9)
                stored = json.loads(dest.with_suffix('.mov.json').read_text())['frameRate']
                self.assertEqual(Fraction(stored['numerator'], stored['denominator']), expected)

    def test_raw_rgb_and_fractional_cadence(self):
        with tempfile.TemporaryDirectory() as folder:
            output=Path(folder)/'master.mov'
            pixels=np.full((32,32,3),.3,dtype=np.float32)
            pixels[:16,:16]=[.2,.6,.8];pixels[16:,16:]=[.9,.4,.1]
            prores.write_prores4444([pixels]*3,output,width=32,height=32,count=3,fps=30000/1001,source_space='acescg')
            prores.inspect_prores4444(output)
            with av.open(str(output)) as container:
                stream=container.streams.video[0];self.assertEqual(stream.average_rate,Fraction(30000,1001))
                frames=list(container.decode(video=0));self.assertEqual(len(frames),3)
                actual=frames[0].to_ndarray(format='rgb48le').astype(np.float32)/65535
                self.assertLess(float(np.max(np.abs(actual-pixels))),.004,'No HLG/gamma transform may change working samples')
            info=json.loads(output.with_suffix('.mov.json').read_text())
            self.assertEqual(info['colour'],{'encoding':'acescg','sceneLinear':True})
            self.assertEqual(info['clippedSamples'],0)

    def test_float_limit_is_explicit_not_a_hidden_colour_mapping(self):
        with tempfile.TemporaryDirectory() as folder:
            output=Path(folder)/'master.mov';pixels=np.full((32,32,3),.5,dtype=np.float32)
            pixels[0,0,0]=-1;pixels[0,0,1]=2
            prores.write_prores4444([pixels],output,width=32,height=32,count=1,fps=24)
            self.assertEqual(json.loads(output.with_suffix('.mov.json').read_text())['clippedSamples'],2)

    def test_bad_frame_does_not_publish_a_movie(self):
        with tempfile.TemporaryDirectory() as folder:
            output=Path(folder)/'master.mov'
            with self.assertRaises(ValueError):prores.write_prores4444([np.full((32,32,3),np.nan)],output,width=32,height=32,count=1,fps=24)
            self.assertFalse(output.exists())

    def test_rgba_keeps_alpha(self):
        with tempfile.TemporaryDirectory() as folder:
            output=Path(folder)/'alpha.mov';pixels=np.full((32,32,4),.3,dtype=np.float32);pixels[:,:,3]=.25
            prores.write_prores4444([pixels],output,width=32,height=32,count=1,fps=24,channels=4)
            with av.open(str(output)) as container:
                self.assertIn('yuva444',container.streams.video[0].codec_context.format.name)
                actual=next(container.decode(video=0)).to_ndarray(format='rgba64le')[:,:,3]/65535
                self.assertLess(float(np.max(np.abs(actual-.25))),.002)

    def test_sdr_video_node_writes_mov_master_and_separate_browser_preview(self):
        import torch
        import folder_paths
        with tempfile.TemporaryDirectory() as folder:
            frames=torch.full((2,1024,32,3),.3)
            rate=Fraction(496125000,16537483)
            components=types.SimpleNamespace(images=frames,frame_rate=rate,audio=None,alpha=None)
            video=types.SimpleNamespace(get_components=lambda:components)
            latest=types.SimpleNamespace(InputImpl=types.SimpleNamespace(VideoFromFile=lambda path:path))
            updates=[]
            utils=types.SimpleNamespace(ProgressBar=lambda count:types.SimpleNamespace(
                update_absolute=lambda current,total:updates.append((current,total))))
            with patch.dict(sys.modules,{'comfy_api.latest':latest,'comfy.utils':utils}),patch.object(folder_paths,'get_output_directory',return_value=folder,create=True),patch.object(folder_paths,'get_save_image_path',return_value=(folder,'result',1,'',None),create=True):
                result=prores.ZuraSaveProRes4444().save(video,'result',full_size_preview=True)
            self.assertEqual(updates,[(1,2),(2,2)])
            ref=result['ui']['images'][0]
            self.assertTrue(ref['filename'].endswith('.mov'));self.assertTrue(ref['preview']['filename'].endswith('_preview.mp4'))
            self.assertTrue((Path(folder)/ref['preview']['filename']).is_file())
            with av.open(str(Path(folder)/ref['preview']['filename'])) as container:
                self.assertEqual((container.streams.video[0].width,container.streams.video[0].height),(32,1024))
            master=Path(folder)/ref['filename']
            prores.inspect_prores4444(master)
            with av.open(str(master)) as container:
                stream=container.streams.video[0]
                self.assertEqual(stream.average_rate,rate)
                self.assertEqual([frame.pts*frame.time_base for frame in container.decode(stream)],[0,1/rate])
