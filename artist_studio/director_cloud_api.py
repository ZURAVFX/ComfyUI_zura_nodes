"""Comfy API v2 transport for Director's managed GPU deployment."""

import asyncio
import mimetypes
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import urljoin, urlsplit

import aiohttp


class CloudError(RuntimeError):
    def __init__(self, message, *, status=None, ambiguous=False):
        super().__init__(message)
        self.status = status
        self.ambiguous = ambiguous


def _resource_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", value):
        raise CloudError("Comfy Cloud returned an invalid resource ID.")
    return value


def _output_id(value):
    # The v2 proxy returns signed base64url payload.signature handles for outputs.
    if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{43}", value):
        return value
    return _resource_id(value)


def _origin(endpoint):
    value = (endpoint or "").strip().rstrip("/")
    if not re.fullmatch(r"https://dep-[a-z0-9][a-z0-9-]{0,58}\.run\.comfy\.app", value):
        raise CloudError("Connect the Comfy deployment URL in the server settings.")
    return value


class DirectorCloudAPI:
    def __init__(self, endpoint, api_key):
        self.endpoint = _origin(endpoint)
        self._key = (api_key or "").strip()
        if not self._key or not self._key.isascii() or not self._key.isprintable() or " " in self._key:
            raise CloudError("Configure deployment access on the server.")
        self._session = None

    @classmethod
    def from_env(cls):
        return cls(os.getenv("COMFY_CLOUD_DEPLOYMENT_URL"),
                   os.getenv("COMFY_CLOUD_API_KEY"))

    @classmethod
    def configured(cls):
        try:
            cls.from_env()
        except CloudError:
            return False
        return True

    async def __aenter__(self):
        self._session = aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=None, sock_connect=30, sock_read=300),
            cookie_jar=aiohttp.DummyCookieJar(),
        )
        return self

    async def __aexit__(self, *_):
        await self._session.close()

    def _safe_message(self, value):
        if not isinstance(value, str):
            return ""
        value = value.replace(self._key, "[redacted]")
        value = re.sub(r"(?i)https?://\S+|\bcomfyui-[\w-]+|\bBearer\s+\S+", "[redacted]", value)
        return " ".join(value.split())[:500]

    def _headers(self):
        return {"Authorization": "Bearer " + self._key}

    async def _json(self, method, path, *, submit=False, headers=None, **options):
        auth = {**self._headers(), **(headers or {})}
        try:
            async with self._session.request(method, self.endpoint + path, headers=auth,
                                             allow_redirects=False, **options) as response:
                status = response.status
                try:
                    body = await response.json(content_type=None)
                except (ValueError, UnicodeError):
                    body = None
                if not 200 <= status < 300:
                    detail = body.get("error", body) if isinstance(body, dict) else {}
                    detail = detail if isinstance(detail, dict) else {}
                    code = detail.get("code")
                    message = self._safe_message(detail.get("message"))
                    ambiguous = submit and (status >= 500 or status == 408 or code == "idempotency_key_reuse")
                    raise CloudError(f"Comfy Cloud HTTP {status}" + (f": {message}" if message else "."),
                                     status=status, ambiguous=ambiguous)
                if not isinstance(body, dict):
                    raise CloudError("Comfy Cloud returned an unreadable response.", status=status, ambiguous=submit)
                return body
        except (aiohttp.ClientError, asyncio.TimeoutError):
            raise CloudError("The connection to Comfy Cloud was interrupted.", ambiguous=submit) from None

    async def upload(self, path, remote_name):
        if (not isinstance(remote_name, str) or not remote_name or "\\" in remote_name or ":" in remote_name
                or any(part in ("", ".", "..") for part in remote_name.split("/"))):
            raise CloudError("Choose a relative placement filename for the cloud asset.")
        media_type = mimetypes.guess_type(remote_name)[0] or "application/octet-stream"
        with Path(path).open("rb") as file:
            form = aiohttp.FormData()
            form.add_field("content_type", media_type)
            form.add_field("file_path", remote_name)
            form.add_field("file", file, filename=remote_name.rsplit("/", 1)[-1], content_type=media_type)
            body = await self._json("POST", "/api/v2/assets", data=form)
        return {"__type": "core/ASSET", "info": {"id": _resource_id(body.get("id")), "file_path": remote_name}}

    async def submit(self, graph, local_id):
        local_id = _resource_id(local_id)
        response = await self._json("POST", "/api/v2/jobs", submit=True, headers={"Idempotency-Key": local_id},
                                    json={"workflow": graph, "metadata": {"zura_job": local_id}})
        try:
            return _resource_id(response.get("id"))
        except CloudError:
            raise CloudError("Comfy Cloud accepted the request without a usable job ID.", ambiguous=True) from None

    async def find(self, local_id):
        params = {"metadata[zura_job]": _resource_id(local_id)}
        seen = set()
        while True:
            page = await self._json("GET", "/api/v2/jobs", params=params)
            jobs = page.get("jobs")
            if not isinstance(jobs, list):
                raise CloudError("Comfy Cloud returned an unreadable job list.")
            for job in jobs:
                if not isinstance(job, dict):
                    continue
                label = job.get("metadata")
                if isinstance(label, dict):
                    label = label.get("zura_job")
                if label == local_id:
                    return _resource_id(job.get("id"))
            cursor = page.get("next_cursor")
            if not cursor:
                return None
            if not isinstance(cursor, str) or cursor in seen:
                raise CloudError("Comfy Cloud returned an invalid job-list cursor.")
            seen.add(cursor)
            params["cursor"] = cursor

    async def status(self, job_id):
        job = await self._json("GET", "/api/v2/jobs/" + _resource_id(job_id))
        if isinstance(job.get("error"), dict):
            job["error"] = {"message": self._safe_message(job["error"].get("message"))}
        return job

    async def cancel(self, job_id):
        return await self._json("POST", "/api/v2/jobs/" + _resource_id(job_id) + "/cancel")

    def _download_url(self, output):
        return self.endpoint + "/api/v2/assets/" + _output_id(output.get("id")) + "/content"

    async def download(self, output, destination):
        # Mint a fresh signed URL for this asset. The reported output URL can expire.
        url = self._download_url(output)
        destination = Path(destination)
        headers = self._headers()
        expected_size = output.get("size_bytes")
        temp = None
        try:
            for _ in range(5):
                async with self._session.get(url, headers=headers, allow_redirects=False) as response:
                    if response.status in (301, 302, 303, 307, 308):
                        href = response.headers.get("Location", "")
                        url = urljoin(url, href)
                        target = urlsplit(url)
                        if not href or target.scheme != "https" or not target.hostname or target.username is not None:
                            raise CloudError("Comfy Cloud returned an invalid download redirect.")
                        headers = {}
                        continue
                    if response.status != 200:
                        raise CloudError(f"Could not download the cloud result (HTTP {response.status}).",
                                         status=response.status)
                    with tempfile.NamedTemporaryFile(dir=destination.parent, suffix=".part", delete=False) as file:
                        temp = Path(file.name)
                        async for chunk in response.content.iter_chunked(1024 * 1024):
                            file.write(chunk)
                        size = file.tell()
                    # The proxy uses zero for unknown length. Always reject empty data.
                    if not size or (isinstance(expected_size, int) and expected_size != 0 and size != expected_size):
                        raise CloudError("Comfy Cloud returned an incomplete output file.")
                    os.replace(temp, destination)
                    return destination
            raise CloudError("Comfy Cloud returned too many download redirects.")
        except (aiohttp.ClientError, asyncio.TimeoutError):
            raise CloudError("The cloud result download was interrupted.") from None
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)
