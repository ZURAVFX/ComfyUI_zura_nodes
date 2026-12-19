"""Direct website clients with explicit, provider-scoped browser connections."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

from .chatgpt_image import _interrupt
from . import browser_sessions as browsers

_locks = {name: threading.Lock() for name in ('gemini', 'chatgpt')}
_state_lock = threading.Lock()
_states = {}
_attempts = {}
_cookies = {}
_selected = {}
_labels = {'gemini': 'Gemini', 'chatgpt': 'ChatGPT'}
_runtime_names = {'gemini': 'gemini-webapi-2.1.1', 'chatgpt': 'g4f-91d9c821'}
_root = Path(os.environ.get('LOCALAPPDATA') or Path.home() / '.local/share') / 'ZuraNodes'


class ProviderError(RuntimeError):
    def __init__(self, message, code='request'):
        super().__init__(message)
        self.code = code


def _provider(provider):
    if provider not in _locks:
        raise ValueError('Unknown image provider.')


def _state(provider, state, message, attempt=None):
    with _state_lock:
        if attempt is not None and _attempts.get(provider) is not attempt:
            return False
        _states[provider] = {'state': state, 'message': message}
        return True


def login_status(provider):
    _provider(provider)
    with _state_lock:
        result = dict(_states.get(provider, {'state': 'disconnected', 'message': 'Sign in using your default browser.'}))
        result['browser'] = _selected.get(provider, '')
    result['browsers'] = browsers.available_browsers()
    return result


def _runtime(provider):
    name = _runtime_names[provider]
    directory = _root / 'runtimes' / f'{name}-py{sys.version_info.major}{sys.version_info.minor}'
    python = directory / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    if (directory / '.zura-ready').is_file() and (directory / 'pyvenv.cfg').is_file() and python.is_file():
        return python
    raise ProviderError(
        f'Prepare the optional {_labels[provider]} session client first. '
        'See docs/IMAGE_STUDIO.md in the Zura Nodes install folder, then reconnect.',
        'setup',
    )


def _worker(provider, request, *, interrupt=False):
    python = _runtime(provider)
    label = _labels[provider]
    env = dict(os.environ)
    env['GEMINI_COOKIE_PATH'] = str(_root / 'sessions' / 'gemini')
    env['PYTHONIOENCODING'] = 'utf-8'
    script = Path(__file__).with_name(f'{provider}_session_worker.py')
    deadline = time.monotonic() + request.get('timeout', 60) + 10
    process = subprocess.Popen([str(python), str(script)], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                               text=True, encoding='utf-8', env=env,
                               creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
    payload = json.dumps(request)
    try:
        while True:
            if interrupt:
                _interrupt()
            if time.monotonic() >= deadline:
                if request.get('action') == 'connect':
                    raise ProviderError(f'{label} sign-in timed out. Check the page in your default browser and try again.', 'timeout')
                raise RuntimeError(f'{label} timed out. Check the conversation before retrying to avoid a duplicate generation.')
            try:
                output, _ = process.communicate(input=payload, timeout=0.25)
                break
            except subprocess.TimeoutExpired:
                payload = None
        try:
            result = json.loads(output)
        except (ValueError, TypeError):
            raise RuntimeError(f'The {label} session client stopped unexpectedly. Reconnect and try again.') from None
        if process.returncode or not result.get('ok'):
            raise ProviderError(result.get('error') or f'The {label} session client stopped unexpectedly.', result.get('code', 'request'))
        return result
    finally:
        if process.poll() is None:
            process.kill()
        process.communicate()


def start_login(provider, browser=None):
    _provider(provider)
    choices = browsers.available_browsers()
    if browser is None:
        browser = browsers.default_browser()
        if not browser or browser not in {item['id'] for item in choices}:
            raise ValueError('Your default browser is unavailable for website sign-in. Check the HTTPS default on the computer running ComfyUI.')
    if not isinstance(browser, str) or browser not in {item['id'] for item in choices}:
        raise ValueError('The requested browser is unavailable on this computer.')
    attempt = threading.Event()
    with _state_lock:
        old = _attempts.get(provider)
        if old:
            old.set()
        _attempts[provider] = attempt
        _selected[provider] = browser
        _cookies.pop(provider, None)
        _states[provider] = {'state': 'checking', 'message': f'Connecting with {browsers.LABELS[browser]}…'}

    def connect():
        label = _labels[provider]
        try:
            if not _state(provider, 'setting_up', 'Opening the sign-in page…', attempt):
                return
            _runtime(provider)
            if attempt.is_set():
                return
            browsers.open_browser(provider, browser, _root)
            _state(provider, 'signing_in', f'Finish signing in to {label} in {browsers.LABELS[browser]}. Studio will check automatically.', attempt)
            deadline = time.monotonic() + 600
            while time.monotonic() < deadline and not attempt.is_set():
                try:
                    cookies = browsers.read_cookies(provider, browser)
                    with _locks[provider]:
                        if attempt.is_set():
                            return
                        _state(provider, 'checking', f'Checking your {label} sign-in…', attempt)
                        _worker(provider, {'action': 'connect', 'cookies': cookies, 'timeout': 120 if provider == 'gemini' else 45})
                    with _state_lock:
                        if _attempts.get(provider) is not attempt or attempt.is_set():
                            return
                        _cookies[provider] = cookies
                        _states[provider] = {'state': 'connected', 'message': f'{label} connected through {browsers.LABELS[browser]}. You can close the sign-in window. Reconnect to change accounts.'}
                    return
                except RuntimeError as exc:
                    if isinstance(exc, ProviderError) and exc.code not in ('auth', 'access'):
                        _state(provider, 'error', str(exc), attempt)
                        return
                    _state(provider, 'signing_in', f'{browsers.LABELS[browser]}: {exc} Checking automatically.', attempt)
                    attempt.wait(5)
            _state(provider, 'error', f'No usable {label} session found. Sign in again using your default browser.', attempt)
        except RuntimeError as exc:
            _state(provider, 'error', str(exc), attempt)
        except Exception:
            _state(provider, 'error', f'Could not connect the {label} session. Check your connection, then reconnect.', attempt)

    threading.Thread(target=connect, name=f'zura-{provider}-connect', daemon=True).start()


def cancel_login(provider):
    _provider(provider)
    with _state_lock:
        attempt = _attempts.pop(provider, None)
        if attempt:
            attempt.set()
        _cookies.pop(provider, None)
        _states[provider] = {'state': 'disconnected', 'message': 'Connection cancelled. Sign in when ready.'}


def generate_image(provider, prompt, paths, timeout):
    _provider(provider)
    with _locks[provider], tempfile.TemporaryDirectory(prefix=f'zura-{provider}-output-') as directory:
        try:
            with _state_lock:
                cookies = dict(_cookies.get(provider, {}))
                attempt = _attempts.get(provider)
            if not cookies:
                raise ProviderError(f'Connect {_labels[provider]} using the sign-in button before generating.', 'auth')
            result = _worker(provider, {'action': 'generate', 'prompt': prompt, 'paths': paths,
                              'cookies': cookies, 'timeout': timeout, 'output_dir': directory}, interrupt=True)
            path = Path(result['path']).resolve()
            if path.parent != Path(directory).resolve() or not path.is_file():
                raise RuntimeError(f'{_labels[provider]} returned an invalid output file.')
            image = path.read_bytes()
            _state(provider, 'connected', f'Generated using your connected {_labels[provider]} account.', attempt)
            return image
        except RuntimeError as exc:
            authenticated = isinstance(exc, ProviderError) and exc.code in ('quota', 'limited', 'aborted', 'timeout', 'protocol', 'result')
            _state(provider, 'connected' if authenticated else 'error', str(exc), attempt)
            raise
