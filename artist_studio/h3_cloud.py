"""Paid H3 requests are opt-in. Only a confirmed, short-lived quote can be queued."""
import asyncio
import os
import tempfile
import time
import subprocess
import uuid
from pathlib import Path

import aiohttp
from aiohttp import web

from . import h3_cloud_media as media
from .h3_router import Router


def credentials(request, body):
    if body.get("api_key_comfy_org"):
        return {"X-API-Key": body["api_key_comfy_org"]}
    if body.get("auth_token_comfy_org"):
        return {"Authorization": "Bearer " + body["auth_token_comfy_org"]}
    key = os.environ.get("COMFY_API_KEY", "").strip()
    if key and request.remote in ("127.0.0.1", "::1") and request.url.host in ("localhost", "127.0.0.1", "::1"):
        return {"X-API-Key": key}
    raise ValueError("Sign in to ComfyUI with a funded Comfy account or set COMFY_API_KEY before starting ComfyUI.")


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
                plan = await asyncio.to_thread(media.viewport_plan, project)
            elif body["mode"] == "director":
                plan = await asyncio.to_thread(media.director_plan, body["config"], self.studio.store)
            else:
                raise ValueError("Cloud is available for H3 Director and Viewport only.")
            payload, summary = await asyncio.to_thread(media.prepare, plan)
            price = await router.quote(payload)
        identity = uuid.uuid4().hex
        if len(self.quotes) >= 3:
            self.quotes.pop(next(iter(self.quotes)))
        self.quotes[identity] = (router, payload, price, plan, project)
        asyncio.get_running_loop().call_later(120, self.quotes.pop, identity, None)
        return {"id": identity, **summary, **price, "seconds": plan["frames"] / plan["fps"],
                "size": f'{plan["width"]} × {plan["height"]}', "references": len(plan["refs"])}

    def confirm(self, identity):
        from .studio import public_project
        quote = self.quotes.pop(identity, None)
        if not quote:
            raise ValueError("This quote expired or was already used. Check your runs before quoting again.")
        router, payload, price, plan, project = quote
        if project:
            current = self.studio.store.load(project["id"])
            if current != project:
                raise ValueError("The shot changed. Check its new cloud price.")
            project["actions"].append({"id": identity, "stage": "h3", "cloud": True, "paid": True,
                                       "state": "queued", "created": time.time(), **price})
            project.update(phase="working", error=None)
            self.studio.store.save(project)
        job = {"id": identity, "kind": "h3_cloud", "state": "sending", **price,
               "duration": plan["frames"] / plan["fps"], "width": plan["width"], "height": plan["height"]}
        self.studio.store.save(job)
        task = asyncio.create_task(self.execute(router, job, payload, plan))
        self.running[identity] = (task, router)
        task.add_done_callback(lambda _: self.running.pop(identity, None))
        return public_project(project) if project else {"id": identity}

    async def execute(self, router, job, payload, plan):
        import folder_paths
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=150)) as session:
                request_id = await router.submit(session, payload, job["provider"], job["id"])
                del payload
                job.update(request_id=request_id, state="rendering")
                self.studio.store.save(job)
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
            reason = str(exc) if isinstance(exc, ValueError) else "The cloud connection or local video processing failed."
            receipt = job.get("request_id", job["id"])
            job.update(state="failed", error=f"{reason} Check Comfy before retrying. Reference {receipt}.")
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
        async with studio.lock:
            return web.json_response(jobs.confirm(request.match_info["identity"]))

    @routes.get("/zura/studio/h3-cloud/{identity}")
    @response
    async def status(request):
        return web.json_response(jobs.status(request.match_info["identity"]))

    @routes.post("/zura/studio/h3-cloud/{identity}/cancel")
    @response
    async def cancel(request):
        await jobs.cancel(request.match_info["identity"])
        return web.json_response({"requested": True})
