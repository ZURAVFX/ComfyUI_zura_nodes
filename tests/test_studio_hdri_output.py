"""Native HDRI export producer proof; actual CPU files, no Comfy model job."""
import hashlib
import importlib
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import numpy as np
import OpenImageIO as oiio
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from test_studio_image_layers import layers

routes_module = importlib.import_module('ComfyUI_zura_nodes.artist_studio.hdri_routes')
outputs_module = importlib.import_module('ComfyUI_zura_nodes.artist_studio.output_settings')


class NativeHDRIOutput(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.input, self.output = self.root / 'input', self.root / 'output'
        self.input.mkdir(); self.output.mkdir()
        self.original = self.input / 'native.exr'
        self.pixels = np.full((8, 16, 3), [.125, .25, 3.5], np.float32)
        spec = oiio.ImageSpec(16, 8, 3, oiio.FLOAT)
        spec.channelnames = ('R', 'G', 'B')
        spec.attribute('oiio:ColorSpace', 'ACEScg')
        writer = oiio.ImageOutput.create(str(self.original))
        self.assertTrue(writer.open(str(self.original), spec))
        self.assertTrue(writer.write_image(self.pixels)); writer.close()
        self.source_bytes = self.original.read_bytes()
        self.asset = dict(id='a' * 32, file='native.exr', sha=hashlib.sha256(self.source_bytes).hexdigest(), color_space='acescg')

        def load(identity):
            if identity != self.asset['id']:
                raise ValueError('Unknown owned HDRI source.')
            return self.asset

        def check(asset):
            path = self.input / asset['file']
            if hashlib.sha256(path.read_bytes()).hexdigest() != asset['sha']:
                raise ValueError('The owned HDRI source changed.')
            return path

        def response(handler):
            async def wrapped(request):
                try:
                    return await handler(request)
                except (ValueError, OSError, KeyError, TypeError) as error:
                    return web.json_response({'error': str(error)}, status=400)
            return wrapped

        folder = types.SimpleNamespace(get_input_directory=lambda: str(self.input), get_output_directory=lambda: str(self.output))
        self.folder_patch = patch.dict(sys.modules, {'folder_paths': folder})
        self.folder_patch.start(); self.addCleanup(self.folder_patch.stop)
        table = web.RouteTableDef()
        routes_module.register(types.SimpleNamespace(store=types.SimpleNamespace(load=load)), table, response, check)
        app = web.Application(); app.add_routes(table)
        self.client = TestClient(TestServer(app)); await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()

    async def test_actual_native_export_binds_original_and_retains_float_hdr_pixels(self):
        response = await self.client.post('/zura/studio/hdri/export', json={
            'source_id': self.asset['id'], 'color_space': 'acescg', 'export_space': 'acescg',
            'yaw': 0, 'exposure': 0, 'lights': [], 'view_exposure': -6})
        self.assertEqual(response.status, 200, await response.text())
        result = await response.json()
        self.assertEqual(result['source_id'], self.asset['id'])
        self.assertEqual(result['source_sha256'], self.asset['sha'])
        self.assertTrue(result['source_hdr'])
        self.assertEqual(result['colour'], {'encoding': 'acescg', 'sceneLinear': True})
        self.assertEqual((result['sampleType'], result['bitDepth'], result['hasAlpha']), ('float32', 32, False))
        path = self.output / result['file']['subfolder'] / result['file']['filename']
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), result['sha256'])
        reader = oiio.ImageInput.open(str(path)); spec = reader.spec()
        self.assertEqual(spec.format, oiio.FLOAT)
        self.assertEqual(tuple(spec.channelnames), ('R', 'G', 'B'))
        self.assertIn(str(spec.getattribute('oiio:ColorSpace')).lower(), {'acescg', 'lin_ap1_scene'})
        np.testing.assert_array_equal(reader.read_image(format=oiio.FLOAT), self.pixels)
        reader.close()
        self.assertEqual(self.original.read_bytes(), self.source_bytes)
        service = outputs_module.OutputSettings(self.output, self.root / 'settings')
        self.assertEqual(service.source_file(result['file']), path)

    async def test_cloud_wrap_finish_is_local_full_resolution_and_reversible(self):
        from PIL import Image
        from uuid import uuid4
        identity = str(uuid4())
        path = self.output / 'zura_images' / 'shared' / identity / 'result.png'
        path.parent.mkdir(parents=True)
        yy, xx = np.indices((512, 1024))
        # Deliberate exposure discontinuity with fine texture superimposed.
        pixels = (64 + ((xx + yy) % 7) * 2 + xx // 8).astype(np.uint8)
        pixels = np.repeat(pixels[..., None], 3, axis=2)
        alpha = (228 + xx % 28).astype(np.uint8)
        Image.fromarray(np.dstack([pixels, alpha])).save(path)
        original = path.read_bytes()
        route = '/zura/studio/hdri/finish-wrap'
        reply = await self.client.post(route, json={'id': identity})
        self.assertEqual(reply.status, 200, await reply.text())
        payload = await reply.json()
        self.assertEqual(payload['id'], identity)
        self.assertEqual((payload['width'], payload['height']), (1024, 512))
        with Image.open(self.output / payload['file']['subfolder'] / payload['file']['filename']) as im:
            self.assertEqual(im.mode, 'RGBA')
            np.testing.assert_array_equal(alpha, np.array(im.getchannel('A')))
            result = np.array(im.convert('RGB'))
        self.assertEqual(path.read_bytes(), original)
        np.testing.assert_array_equal(pixels[:, 21:-21], result[:, 21:-21])
        self.assertLess(np.abs(result[:, 0].astype(float) - result[:, -1]).mean(), 5)
        # Vertical texture at the edge survives the colour correction.
        self.assertGreater(np.abs(np.diff(result[:, :20].astype(float), axis=0)).mean(), 2.5)
        for invalid in ('../native.exr', str(uuid4())):
            self.assertEqual((await self.client.post(route, json={'id': invalid})).status, 400)
        for size, alpha in [((32, 32), 255), ((128, 64), 0)]:
            Image.new('RGBA', size, (1, 2, 3, alpha)).save(path)
            self.assertEqual((await self.client.post(route, json={'id': identity})).status, 400)

    async def test_original_and_balanced_erp_export_use_native_straight_rgb(self):
        from PIL import Image
        from uuid import uuid4
        identity = str(uuid4())
        relative = 'zura_images/shared/' + identity
        path = self.output / relative / 'result.png'
        path.parent.mkdir(parents=True)
        # Single-pixel stripes above the 2048 pixel preview limit. A thumbnail
        # or premultiplied alpha would visibly change the white stripes.
        pixels = np.zeros((1056, 2112, 4), dtype=np.uint8)
        pixels[:, ::2, :3] = 255
        pixels[..., 3] = 229
        Image.fromarray(pixels).save(path)
        repaired = await self.client.post('/zura/studio/hdri/finish-wrap', json={'id': identity})
        self.assertEqual(repaired.status, 200, await repaired.text())
        files = [dict(type='output',subfolder=relative,filename='result.png'), (await repaired.json())['file']]
        node = types.SimpleNamespace(NODE_CLASS_MAPPINGS={'PanoramaStudio': None})
        # The production primary conversion matrices preserve neutral grey.
        # Use identity primaries for this monochrome fixture outside ComfyUI.
        identity_rgb = np.eye(3, dtype=np.float32).tolist()
        colour = types.SimpleNamespace(_REC709_TO_REC2020=identity_rgb, _REC2020_TO_ACESCG=identity_rgb)
        with patch.dict(sys.modules, {'nodes': node, 'comfy_extras.nodes_images': colour}):
            for file in files:
                r = await self.client.post('/zura/studio/hdri/scene', json={
                    'file':file,'width':1024,'height':512,'export':True,
                    'state':{'camera':{},'stickers':[],'painting':{'paint':{'strokes':[]}}}})
                self.assertEqual(r.status, 200, await r.text())
                scene = await r.json()
                self.assertEqual((scene['width'],scene['height']), (2112,1056))
                f = scene['composition_file']
                reader = oiio.ImageInput.open(str(self.output / f['subfolder'] / f['filename']))
                image = reader.read_image(format=oiio.FLOAT)
                reader.close()
                self.assertEqual(image.shape, (1056,2112,3))
                np.testing.assert_allclose(image[527, 200:1800, :], pixels[527, 200:1800, :3]/255., atol=1e-4)

    async def test_unknown_or_modified_source_cannot_claim_native_hdr_identity(self):
        body = dict(source_id='b' * 32, source_hdr=True, color_space='acescg', export_space='acescg')
        response = await self.client.post('/zura/studio/hdri/export', json=body)
        self.assertEqual(response.status, 400)
        body['source_id'] = self.asset['id']; self.original.write_bytes(b'changed source')
        response = await self.client.post('/zura/studio/hdri/export', json=body)
        self.assertEqual(response.status, 400)


if __name__ == '__main__':
    unittest.main()
