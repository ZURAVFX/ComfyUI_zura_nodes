"""Paid H3 requests are opt-in. Only a confirmed, short-lived quote can be queued."""
import asyncio
import hashlib
import hmac
import json
import re
import tempfile
import time
import subprocess
import uuid
from pathlib import Path

import aiohttp
from aiohttp import web

from . import h3_cloud_media as media
from .h3_router import Router


def readiness(request):
    if getattr(request, "remote", None) not in ("127.0.0.1", "::1") or request.url.host not in ("localhost", "127.0.0.1", "::1"):
        return {"available": False, "reason": "Open Studio on localhost in ComfyUI to use Comfy Credits."}
    try:
        from comfy.cli_args import args
    except ImportError:
        return {"available": False, "reason": "Open Studio inside a running ComfyUI session."}
    if any(getattr(args, name, False) for name in ("offline", "disable_partner_nodes", "disable_api_nodes")):
        return {"available": False, "reason": "This ComfyUI session has partner nodes disabled. Use Local or reopen with partner nodes enabled."}
    if not media.find_ffmpeg():
        return {"available": False, "reason": "Install FFmpeg and restart ComfyUI to prepare and save H3 shots."}
    return {"available": True, "reason": ""}


def credentials(request, body):
    capability = readiness(request)
    if not capability["available"]:
        raise ValueError(capability["reason"])
    token = body.get("auth_token_comfy_org") if isinstance(body, dict) else None
    if (not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_~.+/-]{1,32768}={0,2}", token)
            or token.startswith("comfyui-") or body.get("api_key_comfy_org")):
        raise ValueError("Sign in to ComfyUI and check the price again to use Comfy Credits.")
    return {"Authorization": "Bearer " + token}


def _viewport_key(project):
    # Persist only the identity of the reviewed inputs. UI state, receipt state
    # and result history can change without changing the selected media.
    fields = ("id", "config", "source", "references", "character", "viewport_footage",
              "audio", "reference_audio", "viewport_keyframes", "viewport_pose_asset")
    data = {k: project.get(k) for k in fields}
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _recoverable(job, action):
    return bool(job.get("state") == "failed" and action.get("cloud") is True
                and action.get("paid") is True and action.get("stage") == "h3"
                and not action.get("cancel_pending")
                and not re.search(r"cancel(?:led|ed)", str(job.get("error", "")), re.I)
                and isinstance(job.get("request_id"), str)
                and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", job["request_id"]))


class CloudJobs:
    def __init__(self, studio):
        self.studio = studio
        self.quotes = {}
        self.running = {}
        self.preparing = asyncio.Semaphore(2)

    async def quote(self, body, router):
        if not media.find_ffmpeg():
            raise ValueError("Install FFmpeg and restart ComfyUI. On macOS, run brew install ffmpeg in Terminal.")
        project = None
        async with self.preparing:
            if body["mode"] == "viewport":
                project = self.studio.store.load(body["project"])
                if project.get("kind") != "project" or project["phase"] == "working":
                    raise ValueError("Finish the current shot first.")
                if "updated" in body and body["updated"] != project["updated"]:
                    raise ValueError("This shot changed in another window. Reopen it before sending references.")
                plan = await asyncio.to_thread(media.viewport_plan, project)
            elif body["mode"] == "director":
                plan = await asyncio.to_thread(media.director_plan, body["config"], self.studio.store)
            else:
                raise ValueError("Cloud is available for H3 Director and Viewport only.")
            payload, summary = await asyncio.to_thread(media.prepare, plan)
            if project and self.studio.store.load(project["id"]) != project:
                raise ValueError("This shot changed while preparing references. Check it again before sending.")
            price = await router.quote(payload)
        identity = uuid.uuid4().hex
        if len(self.quotes) >= 3:
            self.quotes.pop(next(iter(self.quotes)))
        self.quotes[identity] = (router, payload, price, plan, project)
        asyncio.get_running_loop().call_later(120, self.quotes.pop, identity, None)
        return {"id": identity, **summary, **price, "seconds": plan["frames"] / plan["fps"],
                "size": f'{plan["width"]} × {plan["height"]}', "references": len(plan["refs"])}

    def confirm(self, identity, auth):
        from .studio import public_project
        quote = self.quotes.get(identity)
        if not quote:
            raise ValueError("This quote expired or was already used. Check your runs before quoting again.")
        router, payload, price, plan, project = quote
        if not hmac.compare_digest(router.auth["Authorization"], auth["Authorization"]):
            raise ValueError("Your Comfy session changed. Check the price again before rendering.")
        # Consume once inside the Studio lock, before scheduling any paid request.
        del self.quotes[identity]
        if project:
            current = self.studio.store.load(project["id"])
            if current != project:
                raise ValueError("The shot changed. Check its new cloud price.")
            project["actions"].append({"id": identity, "stage": "h3", "cloud": True, "paid": True,
                                       "state": "queued", "created": time.time(), **price})
            project.update(phase="working", error=None)
        job = {"id": identity, "kind": "h3_cloud", "state": "sending", **price,
               "duration": plan["frames"] / plan["fps"], "width": plan["width"], "height": plan["height"]}
        if project:
            job["viewport_key"] = _viewport_key(project)
        self.studio.store.save(job)
        # A failed receipt write must never strand a project in "working".
        if project:
            self.studio.store.save(project)
        task = asyncio.create_task(self.execute(router, job, payload, plan))
        self.running[identity] = (task, router)
        task.add_done_callback(lambda _: self.running.pop(identity, None))
        return public_project(project) if project else {"id": identity}

    async def recover(self, identity, body, router):
        """Restore one previously paid result. The browser never supplies a remote id."""
        from .studio import public_project
        project_id = body.get("project")
        async with self.studio.lock:
            project = self.studio.store.load(project_id)
            job = self.studio.store.load(identity)
            actions = project.get("actions") or []
            action = actions[-1] if actions else {}
            if (project.get("kind") != "project" or project.get("id") != project_id
                    or project.get("phase") != "error" or action.get("id") != identity
                    or action.get("state") != "failed" or job.get("id") != identity
                    or job.get("kind") != "h3_cloud" or not _recoverable(job, action)
                    or identity in self.running):
                raise ValueError("No failed paid Viewport render is available for this shot.")
            if "updated" in body and body["updated"] != project["updated"]:
                raise ValueError("This shot changed in another window. Reopen it before recovering.")
            # Pre-1.4.1 receipts did not fingerprint project inputs. Require the
            # original matching project failure and its stored request reference.
            key = _viewport_key(project)
            if "viewport_key" in job:
                if job["viewport_key"] != key:
                    raise ValueError("The original Viewport settings or references changed.")
            elif (job.get("error") != project.get("error") or
                  job["request_id"] not in str(project.get("error") or "")):
                raise ValueError("Cannot verify the original Viewport receipt.")

        # Recheck source hashes and the soundtrack selection outside the lock.
        # No encoding of media, pricing, upload or submission happens here.
        async with self.preparing:
            plan = await asyncio.to_thread(media.viewport_plan, project)
        if (plan["width"] != job.get("width") or plan["height"] != job.get("height")
                or plan["frames"] / plan["fps"] != job.get("duration")):
            raise ValueError("The shot size or duration differs from the original paid render.")
        async with self.studio.lock:
            if (identity in self.running or self.studio.store.load(project_id) != project
                    or self.studio.store.load(identity) != job):
                raise ValueError("This shot changed or is already being recovered.")
            job.update(state="rendering", viewport_key=key)
            job.pop("error", None)
            action.update(state="queued", recoverable=False)
            project.update(phase="working", error=None)
            self.studio.store.save(project)
            self.studio.store.save(job)
            task = asyncio.create_task(self.fetch_existing(router, job, plan))
            self.running[identity] = (task, router)
            task.add_done_callback(lambda _: self.running.pop(identity, None))
            return public_project(project)

    @staticmethod
    def _failed(job, exc):
        reason = str(exc) if isinstance(exc, ValueError) else "The cloud connection or local video processing failed."
        receipt = job.get("request_id", job["id"])
        job.update(state="failed", error=f"{reason} Check Comfy before retrying. Reference {receipt}.")

    async def execute(self, router, job, payload, plan):
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=150)) as session:
                request_id = await router.submit(session, payload, job["provider"], job["id"])
        except Exception as exc:
            self._failed(job, exc)
            self.studio.store.save(job)
            return
        del payload
        job.update(request_id=request_id, state="rendering")
        self.studio.store.save(job)
        await self.fetch_existing(router, job, plan)

    async def fetch_existing(self, router, job, plan):
        import folder_paths
        request_id = job["request_id"]
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=150)) as session:
                with tempfile.TemporaryDirectory() as tmp:
                    source = Path(tmp) / "result.mp4"
                    deadline = time.monotonic() + 3600
                    failures = 0
                    while time.monotonic() < deadline:
                        try:
                            if await router.download(session, request_id, source):
                                break
                            failures = 0
                        except (aiohttp.ClientError, asyncio.TimeoutError):
                            failures += 1
                            if failures >= 5:
                                raise
                        await asyncio.sleep(3 + failures * 3)
                    else:
                        raise ValueError("Timed out waiting for the cloud render.")
                    job["state"] = "finishing"
                    self.studio.store.save(job)
                    file = await asyncio.to_thread(media.deliver, source, plan, job["id"], folder_paths.get_output_directory())
                    job.update(state="complete", file=file)
        except Exception as exc:
            self._failed(job, exc)
        self.studio.store.save(job)

    def status(self, identity):
        job = self.studio.store.load(identity)
        if job.get("kind") != "h3_cloud":
            raise ValueError("Unknown cloud run.")
        if job["state"] not in ("complete", "failed") and identity not in self.running:
            job.update(state="failed", error="Studio restarted. Check Comfy for this request before retrying: "
                       + job.get("request_id", identity))
            self.studio.store.save(job)
        return job

    def collect(self, project):
        from .studio import media_url, append_result_once
        action = project["actions"][-1]
        job = self.status(action["id"])
        if job["state"] == "complete":
            file = job["file"]
            append_result_once(project, {"stage": "h3", "label": "H3 · Cloud", "asset": file,
                "url": media_url(file), "created": time.time(), "action_id": job["id"],
                "duration": round(job["duration"], 3), "output_raster": {"width": job["width"], "height": job["height"]}})
            project.update(phase="done", error=None)
        elif job["state"] == "failed":
            project.update(phase="error", error=job["error"])
        else:
            return project
        action["state"] = job["state"]
        action["recoverable"] = _recoverable(job, action)
        self.studio.store.save(project)
        return project

    async def cancel(self, identity):
        job = self.status(identity)
        if job["state"] != "rendering" or identity not in self.running:
            raise ValueError("Cancellation is available while the cloud request is queued or rendering.")
        _, router = self.running[identity]
        try:
            await router.cancel(job["request_id"])
        except (aiohttp.ClientError, asyncio.TimeoutError):
            raise ValueError("Cancellation could not be confirmed. Studio is still checking this run.")


def register(studio, routes, response):
    jobs = studio.h3_cloud = CloudJobs(studio)

    @routes.post("/zura/studio/h3-cloud/quote")
    @response
    async def quote(request):
        body = await request.json()
        router = Router(credentials(request, body))
        try:
            return web.json_response(await jobs.quote(body, router))
        except subprocess.TimeoutExpired:
            raise ValueError("Preparing the reference timed out. Shorten the clip and try again.")
        except (aiohttp.ClientError, asyncio.TimeoutError):
            raise ValueError("Could not reach Comfy Router. No render was submitted.")

    @routes.post("/zura/studio/h3-cloud/{identity}/submit")
    @response
    async def submit(request):
        auth = credentials(request, await request.json())
        async with studio.lock:
            return web.json_response(jobs.confirm(request.match_info["identity"], auth))

    @routes.post("/zura/studio/h3-cloud/{identity}/recover")
    @response
    async def recover(request):
        body = await request.json()
        router = Router(credentials(request, body))
        return web.json_response(await jobs.recover(request.match_info["identity"], body, router))

    @routes.get("/zura/studio/h3-cloud/{identity}")
    @response
    async def status(request):
        return web.json_response(jobs.status(request.match_info["identity"]))

    @routes.post("/zura/studio/h3-cloud/{identity}/cancel")
    @response
    async def cancel(request):
        await jobs.cancel(request.match_info["identity"])
        return web.json_response({"requested": True})
