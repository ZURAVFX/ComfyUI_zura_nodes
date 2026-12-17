"""Local-only preflight and confirmed native Director deployment jobs."""
import asyncio
import secrets
from time import monotonic
from pathlib import Path
from ipaddress import ip_address
from urllib.parse import urlsplit

from aiohttp import web

from .director_cloud_api import CloudError
from .director_cloud_jobs import DirectorJobs
from .director_cloud_settings import CloudSettings


def local_request(request):
    try:
        peer = ip_address(request.remote)
        host = urlsplit("//" + request.host).hostname
        local_host = host == "localhost" or ip_address(host).is_loopback
        local_peer = (getattr(peer, "ipv4_mapped", None) or peer).is_loopback
    except (TypeError, ValueError):
        local_host = local_peer = False
    origin = request.headers.get("Origin")
    if (not local_host or not local_peer or request.headers.get("Sec-Fetch-Site") == "cross-site"
            or (origin and origin not in (f"http://{request.host}", f"https://{request.host}"))):
        raise web.HTTPForbidden(text="Open Director on the computer running local ComfyUI.")


def register(routes):
    manager = None
    approvals = {}

    def jobs():
        nonlocal manager
        if manager is None:
            import folder_paths
            user = Path(folder_paths.get_user_directory())
            settings = CloudSettings()
            manager = DirectorJobs(user / "default/zura_studio/director_deployment_v2", folder_paths.get_input_directory(),
                                   folder_paths.get_output_directory(), settings)
        return manager

    base = "/zura/studio/director/cloud"

    @routes.get(base + "/config")
    async def config(request):
        local_request(request)
        return web.json_response(jobs().settings.status(engine=request.query.get("engine")), headers={"Cache-Control": "no-store"})

    async def shot_body(request):
        local_request(request)
        if request.content_type != "application/json":
            raise web.HTTPUnsupportedMediaType()
        if request.content_length is None or request.content_length > 8 * 1024 * 1024:
            raise ValueError("The Director graph is too large.")
        body = await request.json()
        if not isinstance(body, dict) or not isinstance(body.get("graph"), dict):
            raise ValueError("A Director workflow is required.")
        return body

    @routes.post(base + "/preflight")
    async def preflight(request):
        try:
            body = await shot_body(request)
            report = await asyncio.to_thread(jobs().preflight, body["graph"])
            if report["configured"]:
                # One short-lived, single-use review ticket. The job manager
                # verifies the graph and media hashes before uploading anything.
                now = monotonic()
                for key in list(approvals):
                    if approvals[key][0] <= now:
                        approvals.pop(key)
                if len(approvals) >= 32:
                    approvals.pop(next(iter(approvals)))
                ticket = secrets.token_hex(32)
                approvals[ticket] = (now + 300, report["fingerprint"])
                report["fingerprint"] = ticket
            return web.json_response(report, headers={"Cache-Control": "no-store"})
        except (ValueError, CloudError) as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except (TypeError, KeyError, OSError, RecursionError):
            return web.json_response({"error": "Check the Director graph and local source media."}, status=400)

    @routes.post(base + "/jobs/{identity}")
    async def submit(request):
        try:
            body = await shot_body(request)
            if body.get("confirmUpload") is not True or body.get("confirmSpend") is not True:
                raise ValueError("Confirm both the media upload and paid render first.")
            receipt = approvals.pop(body.get("fingerprint"), None)
            if not receipt or receipt[0] <= monotonic():
                raise ValueError("This review has expired or was already used. Check existing jobs first.")
            result = jobs().start(request.match_info["identity"], body["graph"], approved=receipt[1])
        except (ValueError, CloudError) as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except (TypeError, KeyError, OSError, RecursionError):
            return web.json_response({"error": "Check the Director graph and local source media."}, status=400)
        return web.json_response(result, status=202)

    @routes.get(base + "/jobs/{identity}")
    async def read(request):
        local_request(request)
        try:
            result = jobs().status(request.match_info["identity"])
        except (KeyError, ValueError):
            return web.json_response({"error": "This Director cloud job has no local receipt."}, status=404)
        return web.json_response(result, headers={"Cache-Control": "no-store"})

    @routes.post(base + "/jobs/{identity}/cancel")
    async def cancel(request):
        local_request(request)
        try:
            result = jobs().cancel(request.match_info["identity"])
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        return web.json_response(result)
