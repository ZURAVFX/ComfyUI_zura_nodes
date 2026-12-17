"""CPU-only real-file evidence for Studio's image delivery contract.

Known restrictions are asserted by real entry point, so compiling a graph does
not misreport corresponding production capabilities. No HTTP, GPU or live media.
"""
import importlib
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import numpy as np
import OpenImageIO as oiio
from PIL import Image
import v2_bootstrap

for name, directory in [('ComfyUI_zura_nodes.artist_studio', 'artist_studio'),
                        ('ComfyUI_zura_nodes.paintout', 'paintout')]:
    if name not in sys.modules:
        package = types.ModuleType(name)
        package.__path__ = [str(v2_bootstrap.ROOT / directory)]
        sys.modules[name] = package
layers = importlib.import_module('ComfyUI_zura_nodes.artist_studio.image_layers')
export = importlib.import_module('ComfyUI_zura_nodes.artist_studio.image_export')


class ImageProductionDelivery(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.roots = {kind: Path(folder.name)/kind for kind in ('input','output')}
        for root in self.roots.values():
            root.mkdir()
        self.w,self.h = 63,41
        self.source = self.asset('source.png')
        self.file = self.asset('patch.png')
        self.mask = self.asset('selection.png')
        source_vals = np.arange(self.h*self.w*3,dtype=np.uint32).reshape(self.h,self.w,3)
        self.master_values = ((source_vals*1097+37)%65536).astype(np.uint16)
        self.write(self.source,self.master_values,oiio.UINT16)
        self.patch_values = np.full((self.h,self.w,3),[116,199,38],dtype=np.uint8)
        self.write(self.file,self.patch_values,oiio.UINT8)
        mask = np.zeros((self.h,self.w),dtype=np.uint8)
        mask[2:25,15:39]=255
        mask[9:15,27:31]=0
        self.region = mask > 0
        Image.fromarray(mask).save(self.path(self.mask))
        self.body = dict(schemaVersion=1, source=self.source,source_colour='srgb_display',
            width=self.w,height=self.h,layers=[
              dict(id='patch',file=self.file,mask=self.mask,opacity=1,blend_pixels=0,
              colour_space='srgb_display',enabled=True,expand_pixels=0,brightness_ev=0)
            ])

    def asset(self,name,kind='input'):
        return dict(type=kind,filename=name,subfolder='')

    def path(self,ref):
        return self.roots[ref['type']]/ref['subfolder']/ref['filename']

    def write(self, ref, values, storage):
        spec=oiio.ImageSpec(self.w,self.h,values.shape[-1],storage)
        spec.channelnames=tuple('RGBA'[:values.shape[-1]])
        writer = oiio.ImageOutput.create(str(self.path(ref)))
        self.assertTrue(writer.open(str(self.path(ref)),spec))
        self.assertTrue(writer.write_image(values))
        writer.close()

    def check_layout(self, ref, storage):
        reader=oiio.ImageInput.open(str(self.path(ref)))
        try:
            spec=reader.spec()
            self.assertEqual(spec.format,storage)
            self.assertEqual((spec.width,spec.height),(self.w,self.h))
            self.assertEqual(tuple(spec.channelnames),('R','G','B'))
            return np.asarray(reader.read_image(storage))
        finally:
            reader.close()

    def test_16_bit_source_to_float_archive_to_tiff_and_png_exact_exterior(self):
        original_bytes=self.path(self.source).read_bytes()
        result = layers.compose(self.body,self.roots)
        master = self.check_layout(result['master'],oiio.FLOAT)
        exterior = self.master_values[~self.region]
        rounded = np.round(master[~self.region] * 65535).astype(np.uint16)
        np.testing.assert_array_equal(rounded,exterior)
        np.testing.assert_allclose(master[self.region],self.patch_values[self.region].astype(np.float32)/255,atol=1e-7)
        self.assertEqual(self.path(self.source).read_bytes(),original_bytes)
        original_ref = {k:result['master'][k] for k in ('type','filename','subfolder')}
        for fmt in ('png16','tiff16'):
            delivery=export.export_image({'asset':original_ref,'format':fmt},self.roots['output'])
            decoded=self.check_layout(delivery['file'],oiio.UINT16)
            np.testing.assert_array_equal(decoded[~self.region],exterior)

    def test_true_layer_feather_does_not_modify_a_protected_island(self):
        hard = layers.compose(self.body,self.roots)
        self.body['layers'][0]['blend_pixels']=4
        soft = layers.compose(self.body,self.roots)
        hard_values = self.check_layout(hard['master'],oiio.FLOAT)
        soft_values = self.check_layout(soft['master'],oiio.FLOAT)
        np.testing.assert_array_equal(hard_values[~self.region],soft_values[~self.region])
        self.assertFalse(np.array_equal(hard_values[self.region],soft_values[self.region]))

    def test_8k_and_arbitrary_aspect_are_currently_denied_by_delivery_backend(self):
        for w,h in ((7680,4320),(8192,4320)):
            with self.subTest(w=w,h=h), self.assertRaisesRegex(ValueError,'original image up to 16 megapixels'):
                layers.compose({**self.body,'width':w,'height':h},self.roots)
        with self.assertRaisesRegex(ValueError,'preserve the original image aspect'):
            layers.compose({**self.body,'delivery':{'width':61,'height':29}},self.roots)

    def test_same_aspect_custom_delivery_keeps_separate_full_size_master(self):
        # 63x41 has no common divisor. Run an explicit 2x delivery so the
        # aspect is exact and source pixels remain verifiable in the canonical EXR.
        delivery={'width':self.w*2,'height':self.h*2}
        output=layers.compose({**self.body,'delivery':delivery},self.roots)
        self.assertEqual((output['width'],output['height']),tuple(delivery.values()))
        self.assertNotEqual(output['master']['filename'],output['canonicalMaster']['filename'])
        with Image.open(self.path(output['preview'])) as preview:
            self.assertEqual(tuple(preview.size),tuple(delivery.values()))
        canonical=self.check_layout(output['canonicalMaster'],oiio.FLOAT)
        np.testing.assert_array_equal(
            np.round(canonical[~self.region]*65535).astype(np.uint16),
            self.master_values[~self.region])
        reader=oiio.ImageInput.open(str(self.path(output['master'])))
        try:
            spec=reader.spec()
            self.assertEqual((spec.width,spec.height),(delivery['width'],delivery['height']))
            self.assertEqual(spec.format,oiio.FLOAT)
        finally:
            reader.close()

    def test_transparent_non_GPT_source_fails_closed_in_layer_backend(self):
        rgba = np.concatenate((self.master_values,np.full((self.h,self.w,1),65535,np.uint16)),axis=2)
        rgba[:3,:3,3]=23313
        self.write(self.source,rgba,oiio.UINT16)
        with self.assertRaisesRegex(ValueError,'need opaque images'):
            layers.compose(self.body,self.roots)

    def preflight_body(self, **updates):
        return {**{key: value for key, value in self.body.items() if key != 'layers'},
                'layer_count':0,'proposed_mask':self.mask,'proposed_feather':4,
                'require_opaque_input':True,'conditioning_source':self.source, **updates}

    def test_preflight_readback_pins_original_and_writes_nothing(self):
        body=self.preflight_body()
        expected=layers.preflight(body,self.roots)
        self.assertEqual(expected['source_sha256'],layers._identity(self.path(self.source))[1])
        self.assertEqual(expected['delivery'],{'width':self.w,'height':self.h})
        self.assertEqual(list(self.roots['output'].iterdir()),[])
        delivered=layers.compose({**self.body,'expected_source_sha256':expected['source_sha256']},self.roots)
        self.assertEqual(delivered['source_sha256'],expected['source_sha256'])
        self.master_values[0,0,0]+=1
        self.write(self.source,self.master_values,oiio.UINT16)
        with self.assertRaisesRegex(ValueError,'original image changed'):
            layers.preflight({**body,'expected_source_sha256':expected['source_sha256']},self.roots)

    def test_preflight_stops_oversized_aspect_and_capacity_before_reading_plate(self):
        with patch.object(layers,'_pixels',side_effect=AssertionError('must not read an invalid plate')):
            for updates,error in (
              ({'width':7680,'height':4320},'smaller source plate'),
              ({'delivery':{'width':61,'height':29}},'Original resolution'),
              ({'layer_count':32},'Remove an edit layer'),
            ):
                with self.subTest(updates=updates), self.assertRaisesRegex(ValueError,error):
                    layers.preflight(self.preflight_body(**updates),self.roots)

    def test_preflight_checks_empty_wrong_size_and_opaque_conditioning(self):
        alpha = np.full((self.h,self.w,1),65535,np.uint16)
        alpha[0,0,0] = 1024
        conditioning=self.asset('conditioned.png')
        self.write(conditioning,np.concatenate((self.master_values,alpha),axis=2),oiio.UINT16)
        with self.assertRaisesRegex(ValueError,'need opaque images'):
            layers.preflight(self.preflight_body(allow_alpha=True,conditioning_source=conditioning),self.roots)
        self.assertTrue(layers.preflight(self.preflight_body(allow_alpha=True,
            require_opaque_input=False,conditioning_source=conditioning),self.roots)['ok'])
        Image.fromarray(np.zeros((self.h-1,self.w),dtype=np.uint8)).save(self.path(self.mask))
        with self.assertRaisesRegex(ValueError,'match the original'):
            layers.preflight(self.preflight_body(),self.roots)
        Image.fromarray(np.zeros((self.h,self.w),dtype=np.uint8)).save(self.path(self.mask))
        with self.assertRaisesRegex(ValueError,'selection is empty'):
            layers.preflight(self.preflight_body(),self.roots)


if __name__=='__main__':
    unittest.main()
