"""Comfy shared queue. Only the fixed Cloud origin receives account headers."""

import hashlib
import json
import mimetypes
import os
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlencode

import aiohttp

from .director_cloud_api import CloudError, DirectorCloudAPI, _resource_id

ORIGIN = "https://cloud.comfy.org"
LOGIN = "Sign in with comfy cloud login on this computer, then check the shot again."
_HELPER = """
from comfy_cli.credentials import resolve_cloud_credential, command_workspace_id
import json
c=resolve_cloud_credential(purpose='cloud',base_url='https://cloud.comfy.org',allow_clear=False)
if c: print(json.dumps([c.kind,c.value,command_workspace_id('cloud') or '']))
"""


def credentials():
    # Use the official CLI's refresh and OS credential handling in isolation.
    # The pipe is private to the server. Never log it or include it in a receipt.
    key = os.environ.get("COMFY_CLOUD_API_KEY", "").strip()
    if key:
        return "api_key", key, ""
    helper = Path(sys.prefix) / "zura-cloud" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    exe = os.environ.get("ZURA_COMFY_CLI_PYTHON") or (str(helper) if helper.is_file() else sys.executable)
    if not Path(exe).is_absolute():
        raise CloudError("Set ZURA_COMFY_CLI_PYTHON to an absolute Python executable path.")
    try:
        p = subprocess.run(
            [exe, "-I", "-B", "-c", _HELPER],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=25,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if p.returncode:
            raise CloudError(
                "Install comfy-cli 1.30 in a separate Python environment, set ZURA_COMFY_CLI_PYTHON to its Python, then run comfy cloud login."
            )
        kind, value, workspace = json.loads(p.stdout)
        if (
            kind in ("oauth", "api_key")
            and isinstance(value, str)
            and value
            and value.isascii()
            and value.isprintable()
        ):
            return kind, value, workspace
    except (OSError, ValueError, TypeError, subprocess.TimeoutExpired):
        pass
    raise CloudError(LOGIN)


class SharedClient(DirectorCloudAPI):
    endpoint = ORIGIN
    queue_cancel_only = True

    def __init__(self, credential):
        self.kind, self._key, self.workspace = credential
        self._session = None

    def _headers(self):
        return {"Authorization": "Bearer " + self._key} if self.kind == "oauth" else {"X-API-Key": self._key}

    async def principal(self):
        user = (await self._json("GET", "/api/user")).get("id")
        if not isinstance(user, str) or not user:
            raise CloudError(LOGIN)
        scope = self.workspace or (
            hashlib.sha256(self._key.encode()).hexdigest() if self.kind == "api_key" else ""
        )
        return hashlib.sha256(json.dumps([user, scope]).encode()).hexdigest()

    async def upload(self, path, remote_name):
        with Path(path).open("rb") as stream:
            form = aiohttp.FormData()
            form.add_field("type", "input")
            form.add_field(
                "image",
                stream,
                filename=remote_name,
                content_type=mimetypes.guess_type(remote_name)[0] or "application/octet-stream",
            )
            data = await self._json("POST", "/api/upload/image", data=form)
        name = data.get("name")
        if not isinstance(name, str) or not name or "/" in name or chr(92) in name or name in (".", ".."):
            raise CloudError("Comfy did not return a usable input name.")
        return name

    async def submit(self, graph, local_id):
        # No partner API nodes, no access token in the persisted prompt.
        result = await self._json(
            "POST",
            "/api/prompt",
            submit=True,
            json={"prompt": graph, "client_id": local_id, "extra_data": {"zura_job": local_id}},
        )
        if result.get("prompt_id"):
            try:
                return _resource_id(result["prompt_id"])
            except CloudError:
                raise CloudError("Check the shared job in Comfy Cloud history.", ambiguous=True) from None
        raise CloudError("Shared Cloud returned no job reference. Check job history.", ambiguous=True)

    async def find(self, local_id):
        page = await self._json("GET", "/api/jobs", params={"limit": "12"})
        rows = page.get("jobs")
        if not isinstance(rows, list):
            raise CloudError("Comfy Cloud returned an unreadable job list.")
        for row in rows[:12]:
            if not isinstance(row, dict) or not row.get("id"):
                continue
            remote = _resource_id(row["id"])
            try:
                job = await self._json("GET", "/api/jobs/" + remote)
            except CloudError as exc:
                if exc.status == 404:
                    continue  # An unrelated job may have expired since listing.
                raise
            workflow = job.get("workflow")
            extra = workflow.get("extra_data") if isinstance(workflow, dict) else None
            if isinstance(extra, dict) and extra.get("zura_job") == local_id:
                return remote
        return None

    async def cancel(self, remote):
        # /api/interrupt would stop every running job in the account.
        job = await self.status(remote)
        if job["status"] == "queued":
            await self._json("POST", "/api/queue", json={"delete": [_resource_id(remote)]})

    async def status(self, remote):
        detail = await self._json("GET", "/api/jobs/" + _resource_id(remote))
        state = detail.get("status")
        if state == "completed":
            outputs = (detail.get("outputs") or {}).get("save") or {}
            files = []
            for group in outputs.values():
                if not isinstance(group, list):
                    continue
                for item in group:
                    if isinstance(item, dict) and item.get("type") == "output" and item.get("filename"):
                        files.append(dict(item, name=item["filename"], node_id="save"))
            return {"status": "succeeded", "outputs": files}
        if state == "failed":
            info = detail.get("execution_error") or {}
            return {
                "status": "failed",
                "error": {
                    "message": self._safe_message(info.get("exception_message"))
                    or "The shared workflow failed. Check this job in Comfy Cloud history."
                },
            }
        return {
            "status": {"pending": "queued", "in_progress": "running", "cancelled": "canceled"}.get(state, state)
        }

    def _download_url(self, output):
        return (
            ORIGIN
            + "/api/view?"
            + urlencode(
                {"type": "output", "filename": output["filename"], "subfolder": output.get("subfolder", "")}
            )
        )
