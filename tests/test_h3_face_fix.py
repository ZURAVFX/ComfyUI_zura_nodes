"""CPU tests for local Face Fix geometry and source-timed video/audio delivery."""
import importlib
from fractions import Fraction
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import torch

package = types.ModuleType("zura_face_fixture")
package.__path__ = [str(Path(__file__).resolve().parents[1] / "artist_studio")]
sys.modules[package.__name__] = package
fix = importlib.import_module(package.__name__ + ".h3_face_fix")


class FaceFixTests(unittest.TestCase):
    def setUp(self):
        fake = types.ModuleType("comfy.model_management")
        fake.throw_exception_if_processing_interrupted = lambda: None
        self.mock = patch.dict(sys.modules, {"comfy.model_management": fake})
        self.mock.start()
        self.addCleanup(self.mock.stop)
        torch.set_num_threads(2)

    def test_fade_is_resolution_relative(self):
        self.assertEqual(fix.repair_strength(110,1080),1)
        self.assertEqual(fix.repair_strength(145,1080),.5)
        self.assertEqual(fix.repair_strength(180,1080),0)
        self.assertEqual(fix.repair_strength(360,2160),0)

    def test_moving_crop_only_blends_selected_face_keeps_closeup_and_missing(self):
        frames=torch.full((6,216,256,3),.2)
        masks=torch.zeros((6,216,256))
        masks[0,30:48,35:52]=1
        masks[1,33:51,38:55]=1
        masks[2,50:100,35:85]=1
        masks[4,100:122,84:104]=1
        masks[5,100:129,84:112]=1
        with patch.object(fix,"CROP",64):
            crops,matte,transform,padded=fix.ZuraFaceFixCrop().prepare(frames,masks)
        self.assertEqual((padded,len(crops),len(matte)),(22,22,22))
        self.assertTrue(torch.equal(crops[5],crops[-1]))
        self.assertEqual(transform[1][2:4],(0,0))
        stitch=fix.ZuraFaceFixStitch()
        self.assertEqual(stitch.check_lazy_status(frames,masks,transform,None),["repaired"])
        actual=stitch.stitch(frames,masks,transform,torch.full_like(crops,.8))[0]
        self.assertGreater(float(actual[0,39,43,0]),.4)
        self.assertTrue(torch.equal(actual[masks==0],frames[masks==0]))
        self.assertTrue(torch.equal(actual[2:4],frames[2:4]))
        self.assertLess(float(actual[5,115,100,0]),float(actual[4,111,94,0]))

    def test_no_face_skips_repair_and_preserves_tensor(self):
        frames=torch.rand((5,72,96,3))
        masks=torch.zeros(frames.shape[:3])
        with patch.object(fix,"CROP",32):
            _,_,transform,_=fix.ZuraFaceFixCrop().prepare(frames,masks)
        stitch=fix.ZuraFaceFixStitch()
        self.assertEqual(stitch.check_lazy_status(frames,masks,transform,None),[])
        self.assertIs(stitch.stitch(frames,masks,transform,None)[0],frames)
        self.assertEqual(stitch.check_lazy_status(frames,masks,transform,None,preserve_expression=True),[])
        self.assertIs(stitch.stitch(frames,masks,transform,None,preserve_expression=True)[0],frames)

    def test_expression_protection_rejects_changed_features_but_allows_aligned_detail(self):
        frames=torch.full((5,416,160,3),.5)
        masks=torch.zeros(frames.shape[:3])
        masks[:,80:116,60:96]=1
        with patch.object(fix,"CROP",90):
            crops,_,transform,_=fix.ZuraFaceFixCrop().prepare(frames,masks)
        # Two alternating rows of texture have zero mean, as do the two
        # displaced high-contrast features. Exposure matching should be neutral.
        crops[:,34:36,34:56]+=.02
        crops[:,36:38,34:56]-=.02
        crops[:,46:54,34:42]-=.30
        crops[:,46:54,48:56]+=.30
        stitch=fix.ZuraFaceFixStitch()
        self.assertFalse(stitch.INPUT_TYPES()['optional']['preserve_expression'][1]['default'])
        self.assertEqual(stitch.check_lazy_status(frames,masks,transform,None,True),["repaired"])
        original=stitch.stitch(frames,masks,transform,crops)[0]
        self.assertTrue(torch.equal(original,stitch.stitch(frames,masks,transform,crops,False)[0]))
        protected,report=stitch.stitch(frames,masks,transform,crops,True)
        self.assertEqual(report,'Repaired 5 of 5 frames.')
        self.assertTrue(torch.equal(protected[masks==0],frames[masks==0]))
        self.assertGreater(float(protected[0,88,78,0]),.518)
        self.assertLess(float(original[0,103,71,0]),.21)
        self.assertGreater(float(protected[0,103,71,0]),.499)
        self.assertTrue(torch.equal(protected[0],protected[-1]))

    def test_protection_retains_low_contrast_eye_detail_in_a_soft_repair(self):
        images = torch.full((5, 216, 160, 3), .5)
        masks = torch.zeros(images.shape[:3])
        masks[:, 80:100, 60:80] = 1
        # Both eyes and a smile disappear under a flat, colour-matched
        # repair. Small intensity differences alone must not permit this.
        images[:, 86, 64:68] -= .04
        images[:, 86, 72:76] -= .04
        images[:, 93, 66:74] -= .04
        images[:, 92, (65, 74)] -= .04
        with patch.object(fix, 'CROP', 50):
            crops, _, transform, _ = fix.ZuraFaceFixCrop().prepare(images, masks)
        soft = torch.full_like(crops, .5)
        stitch = fix.ZuraFaceFixStitch()
        raw = stitch.stitch(images, masks, transform, soft, False)[0]
        result = stitch.stitch(images, masks, transform, soft, True)[0]
        self.assertTrue(torch.equal(result[masks == 0], images[masks == 0]))
        for y, x in ((86, 65), (86, 73), (93, 70)):
            self.assertLess(float(result[0, y, x, 0]), .47)
            self.assertGreater(float(raw[0, y, x, 0]), .49)
        self.assertGreaterEqual(result.min(), images.min())
        self.assertLessEqual(result.max(), images.max())

    def test_source_scope(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as outside:
            folder = types.ModuleType('folder_paths')
            folder.get_output_directory = folder.get_input_directory = folder.get_temp_directory = lambda: root
            file = Path(outside) / 'not-a-comfy-input.mp4'
            file.write_bytes(b'anything')
            with patch.dict(sys.modules,{'folder_paths':folder}), self.assertRaisesRegex(ValueError, "ComfyUI input"):
                fix.ZuraFaceFixSource().read(str(file),0,5)

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'Requires FFmpeg')
    def test_nonzero_trim_retains_original_fps_raster_frame_count_and_audio(self):
        import av
        progress=types.ModuleType('comfy.utils')
        progress.ProgressBar=lambda _count: types.SimpleNamespace(update_absolute=lambda *_args:None)
        models=types.ModuleType(package.__name__+'.model_downloads')
        models._publish_verified=lambda result,destination: shutil.copyfile(result,destination)
        with tempfile.TemporaryDirectory() as directory:
            folder=types.ModuleType('folder_paths')
            folder.get_output_directory=folder.get_input_directory=folder.get_temp_directory=lambda: directory
            folder.get_save_image_path=lambda *_: (directory,'Face_Fix',1,'',None)
            with patch.dict(sys.modules,{'comfy.utils':progress,models.__name__:models,'folder_paths':folder}):
                for audio in (True,False):
                    path=Path(directory)/f"input_{audio}.mp4"
                    command=['ffmpeg','-v','error','-f','lavfi','-i','color=c=blue:s=96x64:r=24000/1001']
                    if audio:
                        command+=['-f','lavfi','-i','sine=frequency=550:sample_rate=48000','-c:a','aac']
                    subprocess.run(command+['-t','1','-c:v','libx264','-pix_fmt','yuv420p',str(path)],check=True)
                    frames,selection=fix.ZuraFaceFixSource().read(str(path),3,8)
                    expected=(8,64,96,3)
                    self.assertEqual(tuple(frames.shape),expected)
                    result=fix.ZuraSaveFaceFix().save(frames,selection,"face")
                    video=result['ui']['videos'][0]['filename']
                    with av.open(str(Path(directory)/video)) as output:
                        stream=output.streams.video[0]
                        self.assertEqual((stream.frames,stream.height,stream.width),expected[:3])
                        self.assertEqual(stream.average_rate,Fraction(24000,1001))
                        self.assertEqual(bool(output.streams.audio),audio)
                        if audio:
                            self.assertTrue(any(frame.to_ndarray().max() > .05 for frame in output.decode(audio=0)))


if __name__ == "__main__":
    unittest.main()
