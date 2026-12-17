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
