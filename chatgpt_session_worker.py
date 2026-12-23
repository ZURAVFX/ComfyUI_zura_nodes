"""ChatGPT web-session worker. Explicit provider only; no Codex or browser fallback."""
import asyncio
import contextlib
import io
import json
import logging
import ipaddress
import re
import socket
import sys
from urllib.request import getproxies
from pathlib import Path
from urllib.parse import urlsplit, urljoin



class SessionError(RuntimeError):
    pass


def session(cookies):
    from curl_cffi import requests
    if not any(name.startswith('__Secure-next-auth.session-token') for name in cookies):
        raise SessionError('Sign in to ChatGPT in your default browser, then reconnect.')
    response = requests.get('https://chatgpt.com/api/auth/session', cookies=cookies, impersonate='chrome', timeout=30)
    if response.status_code != 200:
        raise SessionError('ChatGPT did not accept the browser session. Open ChatGPT normally, then reconnect.')
    token = response.json().get('accessToken')
    if not token:
        raise SessionError('No signed-in ChatGPT session found. Sign in in your default browser, then reconnect.')
    return token, cookies


def _public_address(address):
    if not address.is_global or address.is_multicast or address.is_reserved:
        return False
    if address.version == 6:
        # Only native global-unicast addresses; exclude legacy transition
        # and mapped addresses regardless of Python's changing classifications.
        return (address in ipaddress.ip_network('2000::/3') and
                not address.is_site_local and address.ipv4_mapped is None and
                address.sixtofour is None and address.teredo is None)
    return True


def _download_address(url):
    try:
        parts = urlsplit(url)
        host = parts.hostname
        if (parts.scheme != 'https' or not host or parts.username is not None or
                parts.password is not None or parts.port not in (None, 443) or parts.fragment or
                any(ord(c) < 33 for c in url) or '\\' in parts.netloc or
                not re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?', host) or '..' in host):
            raise ValueError('invalid address')
        try:
            ipaddress.ip_address(host)
        except ValueError:
            pass
        else:
            raise ValueError('literal address')
        addresses = sorted({ipaddress.ip_address(item[4][0]) for item in
                            socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)}, key=str)
        if not addresses or any(not _public_address(address) for address in addresses):
            raise ValueError('non-public address')
        # A direct connection must use the exact public DNS result just checked.
        # Do not silently bypass a configured proxy, which would resolve remotely.
        if any(getproxies().get(key) for key in ('http', 'https', 'all')):
            raise SessionError('A configured network proxy prevents safe image download. Open the completed image in ChatGPT.')
        return parts, host, addresses[0]
    except (ValueError, OSError, UnicodeError) as exc:
        raise SessionError('ChatGPT returned an invalid download address.') from exc


def download(url, token, cookies):
    for _ in range(5):
        parts, host, address = _download_address(url)
        from curl_cffi import requests, CurlOpt
        auth = {'headers': {'authorization': f'Bearer {token}'}, 'cookies': cookies} if parts.netloc == 'chatgpt.com' else {}
        # libcurl RESOLVE binds the inspected DNS result, retaining TLS hostname verification.
        address_text = f'[{address}]' if address.version == 6 else str(address)
        options = {CurlOpt.RESOLVE: [f'{host}:443:{address_text}'.encode('ascii')]}
        response = requests.get(url, **auth, impersonate='chrome', timeout=45, allow_redirects=False,
                                curl_options=options)
        if response.status_code in (301, 302, 303, 307, 308):
            location = response.headers.get('location')
            if not location:
                raise SessionError('ChatGPT returned an invalid download redirect.')
            url = urljoin(url, location)
            continue
        response.raise_for_status()
        return response.content
    raise SessionError('ChatGPT image download redirected too many times.')


async def run(request):
    token, cookies = await asyncio.to_thread(session, request.get('cookies') or {})
    if request['action'] == 'connect':
        return {'ok': True}
    import g4f
    from g4f.Provider.needs_auth.OpenaiChat import OpenaiChat
    from g4f.providers.response import ImageResponse, ImagePreview
    g4f.debug.logging = False
    g4f.debug.version_check = False
    media = [(Path(path).read_bytes(), Path(path).name) for path in request.get('paths', [])]
    timeout = request.get('timeout', 300)
    stream = OpenaiChat.create_async_generator(
        model='gpt-image', messages=[{'role': 'user', 'content': request['prompt']}],
        api_key=token, cookies=cookies, timeout=timeout, image_timeout=timeout,
        media=media or None,
    )
    async with contextlib.aclosing(stream):
        async for chunk in stream:
            if isinstance(chunk, ImageResponse) and not isinstance(chunk, ImagePreview):
                urls = chunk.get_list()
                if not urls:
                    continue
                data = await asyncio.to_thread(download, urls[0], token, cookies)
                path = Path(request['output_dir']) / 'generated.png'
                path.write_bytes(data)
                return {'ok': True, 'path': str(path)}
    raise SessionError('ChatGPT completed the request without a generated image. Check your account limits or try a different prompt.')


if __name__ == '__main__':
    try:
        request = json.load(sys.stdin)
        logging.disable(logging.CRITICAL)
        # Upstream errors/debug messages can include request headers. Keep them local.
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            answer = asyncio.run(asyncio.wait_for(run(request), request.get('timeout', 300)))
    except SessionError as exc:
        answer = {'ok': False, 'code': 'auth' if locals().get('request', {}).get('action') == 'connect' else 'request', 'error': str(exc)}
    except Exception as exc:
        answer = {'ok': False, 'error': f'ChatGPT request failed ({type(exc).__name__}). Open ChatGPT in your default browser and check your session or account limits, then reconnect.'}
    print(json.dumps(answer))
