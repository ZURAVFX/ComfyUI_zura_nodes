"""Router receipts may carry signed URLs. Never follow a redirect or forward the account token."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, MagicMock

spec = importlib.util.spec_from_file_location('zura_h3_result', Path(__file__).resolve().parents[1]/'artist_studio'/'h3_router.py')
router = importlib.util.module_from_spec(spec)
spec.loader.exec_module(router)
SIGNED = 'https://storage.googleapis.com/partner-nodes-assets/group/task?Expires=2100000000&GoogleAccessId=service%40example.com&Signature=fake%2Bsig%2F%3D'


class ResultStorage(unittest.IsolatedAsyncioTestCase):
    def test_layout_v4_is_scoped_to_the_layout_route(self):
        url = ("https://storage.googleapis.com/ltxv-api-ephemeral-prd/example/shot/video.mp4?"
               "X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=test%2F20261222%2Fauto%2Fstorage%2Fgoog4_request"
               "&X-Goog-Date=20261222T181901Z&X-Goog-Expires=600&X-Goog-SignedHeaders=host&X-Goog-Signature=" + "a"*512)
        self.assertEqual(router.validate_result_url(url, layout=True), url)
        with self.assertRaises(ValueError):
            router.validate_result_url(url)
        for bad in (url[:-1], url.replace('/example/', '/%2E%2E/'), url.replace('-prd/', '-other/'),
                    url.replace('.mp4?', '.txt?'), url + '&X-Goog-SignedHeaders=host'):
            with self.assertRaises(ValueError):
                router.validate_result_url(bad, layout=True)

    def test_rejects_lookalikes(self):
        for bad in (
            SIGNED.replace('https:', 'http:'), SIGNED.replace('googleapis.com', 'googleapis.com.invalid'),
            SIGNED.replace('storage.', 'user@storage.'), SIGNED.replace('.com/', '.com:443/'),
            SIGNED.replace('partner-nodes-assets', 'another-bucket'),
            SIGNED.replace('group', '..'), SIGNED.replace('group', '%2e%2E'),
            SIGNED.replace('group', '%252e%252e'), SIGNED.replace('group', 'x%2f..%2fa'),
            SIGNED.replace('group', 'g%5c..'), SIGNED.split('?')[0], SIGNED+'#fragment',
            SIGNED.replace('Signature=', 'Invalid='), SIGNED+'&Signature=second', None,
        ):
            with self.subTest(url=bad), self.assertRaisesRegex(ValueError, 'host'):
                router.validate_result_url(bad)

    async def test_delivery_never_replays_or_sends_credentials(self):
        async def chunks(_):
            yield b'0000ftyp'
        transport = router.Router({'Authorization':'Bearer test'})
        session = MagicMock()
        response = session.get.return_value.__aenter__.return_value
        response.status = 200
        response.content.iter_chunked = chunks
        transport.call = AsyncMock(side_effect=[
            {'request_id':'run','status':'COMPLETED'},
            {'task':{'status':'succeeded','content':{'url':SIGNED}}},
        ])
        with tempfile.TemporaryDirectory() as root:
            self.assertTrue(await transport.download(session,'run',Path(root)/'test.mp4'))
        self.assertEqual([item.args[1] for item in transport.call.await_args_list], ['GET','GET'])
        self.assertEqual(str(session.get.call_args.args[0]), SIGNED)
        self.assertEqual(session.get.call_args.kwargs, {'allow_redirects':False})
