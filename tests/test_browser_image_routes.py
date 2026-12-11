"""Account routes: no real profile, credentials, network or model access."""
import importlib
import json
import sys
import types
import unittest
from unittest.mock import Mock, patch
from aiohttp import web
import v2_bootstrap

routes_module = importlib.import_module('ComfyUI_zura_nodes.browser_image_routes')


class BrowserRoutesTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        routes = web.RouteTableDef()
        routes_module.register(routes)
        self.routes = {route.path: route.handler for route in routes}
        self.sessions = types.ModuleType('ComfyUI_zura_nodes.web_sessions')
        self.sessions.start_login = Mock()
        self.sessions.cancel_login = Mock()
        self.sessions.login_status = Mock(return_value={'state': 'disconnected', 'message': 'Connect'})
        self.modules = patch.dict(sys.modules, {self.sessions.__name__: self.sessions})
        self.modules.start()
        self.addCleanup(self.modules.stop)

    def request(self, data=None, headers=None, peer='127.0.0.1'):
        async def body():
            return data
        request_headers = {'Host': '127.0.0.1:8188', **(headers or {})}
        return types.SimpleNamespace(host=request_headers['Host'], headers=request_headers, scheme='http',
                                     transport=Mock(get_extra_info=Mock(return_value=(peer, 12345))),
                                     query={'provider': 'gemini'}, json=body)

    async def test_only_explicit_login_starts_session_access(self):
        response = await self.routes['/zura/browser_image_status'](self.request())
        self.assertEqual(json.loads(response.body)['state'], 'disconnected')
        self.sessions.start_login.assert_not_called()
        response = await self.routes['/zura/browser_image_login'](self.request({'provider': 'gemini'}))
        self.assertEqual(response.status, 200)
        self.sessions.start_login.assert_called_once_with('gemini', None)

    async def test_cross_site_requests_never_touch_session_state(self):
        for handler in self.routes.values():
            for headers in ({'Origin': 'https://other.example'}, {'Sec-Fetch-Site': 'cross-site'}):
                with self.assertRaises(web.HTTPForbidden):
                    await handler(self.request({'provider': 'gemini'}, headers))
        self.sessions.start_login.assert_not_called()
        self.sessions.login_status.assert_not_called()
        self.sessions.cancel_login.assert_not_called()

    async def test_session_controls_require_local_client_and_host(self):
        for handler in self.routes.values():
            for request in (self.request(peer='192.0.2.7'),
                            self.request(headers={'Host': 'studio.example', 'Origin': 'http://studio.example'})):
                with self.assertRaises(web.HTTPForbidden):
                    await handler(request)
        self.sessions.start_login.assert_not_called()
        self.sessions.login_status.assert_not_called()
        self.sessions.cancel_login.assert_not_called()

    async def test_browser_choice_reaches_connection_and_can_be_cancelled(self):
        response = await self.routes['/zura/browser_image_login'](self.request({'provider': 'gemini', 'browser': 'safari'}))
        self.assertEqual(response.status, 200)
        self.sessions.start_login.assert_called_once_with('gemini', 'safari')
        response = await self.routes['/zura/browser_image_cancel'](self.request({'provider': 'gemini'}))
        self.sessions.cancel_login.assert_called_once_with('gemini')
        self.assertEqual(response.headers['Cache-Control'], 'no-store')

    async def test_invalid_request_is_reported_without_session_access(self):
        response = await self.routes['/zura/browser_image_login'](self.request(['gemini']))
        self.assertEqual(response.status, 400)
        self.sessions.start_login.assert_not_called()
        self.sessions.start_login.side_effect = ValueError('Unknown image provider.')
        response = await self.routes['/zura/browser_image_login'](self.request({'provider': 'unknown'}))
        self.assertEqual(response.status, 400)


if __name__ == '__main__':
    unittest.main()
