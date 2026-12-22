"""Submit one native Director timeline and recover its master in local Studio history."""
import asyncio
import hashlib
import json
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from time import time
from uuid import UUID

from .director_cloud_api import CloudError
from .director_cloud_graph import bind_director_media, describe_graph, director_media, shot_fingerprint


TERMINAL = {"succeeded", "failed", "canceled"}


def job_id(value):
    try:
        parsed = UUID(value)
    except (TypeError, ValueError, AttributeError):
        raise ValueError("Invalid cloud job ID.") from None
    if parsed.version != 4 or str(parsed) != value:
        raise ValueError("Invalid cloud job ID.")
    return value


def public(record):
    return {key: record[key] for key in ("id", "status", "message", "progress", "file", "canRecover") if key in record}


class DirectorJobs:
    def __init__(self, root, inputs, outputs, settings):
        self.root, self.inputs, self.outputs = Path(root), Path(inputs).resolve(), Path(outputs).resolve()
        self.settings = settings
        self.tasks = {}

    def read(self, identity):
        path = self.root / (job_id(identity) + ".json")
        if not path.is_file():
            raise KeyError(identity)
        return json.loads(path.read_text(encoding="utf-8"))

    def persist(self, record):
        self.root.mkdir(parents=True, exist_ok=True)
        path = self.root / (job_id(record["id"]) + ".json")
        tmp = path.with_suffix(".part")
        tmp.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
        return record

    def change(self, identity, **values):
        record = self.read(identity)
        record.update(values)
        if record["status"] in TERMINAL:
            record.pop("graph", None)
            record.pop("workflow", None)
        return self.persist(record)

    def preflight(self, graph):
        report = describe_graph(graph, self.inputs)
        try:
            endpoint = self.settings.check(report).endpoint
        except CloudError as exc:
            endpoint = None
            report.update(configured=False, reason=str(exc))
        else:
            report.update(configured=True, reason="The verified worker inventory matches.")
        report["fingerprint"] = shot_fingerprint(graph, director_media(graph, self.inputs), endpoint)
        return report

    def start(self, identity, graph, *, approved=None):
        job_id(identity)
        fingerprint = hashlib.sha256(json.dumps(graph, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        try:
            record = self.read(identity)
        except KeyError:
            if not approved:
                raise ValueError("Review the media and confirm the paid render first.")
            client = self.settings.check(describe_graph(graph, self.inputs))
            record = self.persist({"id": identity, "endpoint": client.endpoint, "fingerprint": fingerprint,
                                   "approved": approved,
                                   "graph": graph, "status": "preparing", "message": "Preparing the Director shot."})
        if record.get("fingerprint", fingerprint) != fingerprint:
            raise ValueError("This Director job ID already belongs to another shot.")
        self.schedule(record)
        return public(record)

    def schedule(self, record):
        identity = record["id"]
        if record["status"] not in TERMINAL and identity not in self.tasks:
            task = asyncio.create_task(self.advance(identity))
            self.tasks[identity] = task
            task.add_done_callback(lambda _: self.tasks.pop(identity, None))

    def status(self, identity):
        record = self.read(identity)
        self.schedule(record)
        return public(record)

    def cancel(self, identity):
        try:
            record = self.read(identity)
        except KeyError:
            # A delayed POST can arrive after the user cancels a disconnected submission.
            record = self.persist({"id": job_id(identity), "status": "canceled", "message": "Cloud render cancelled."})
        if record["status"] not in TERMINAL:
            record = self.change(identity, cancel_requested=True, status="canceling",
                                 message="Cancelling the cloud render.")
            self.schedule(record)
        return public(record)

    def canceled_before_submit(self, identity):
        if not self.read(identity).get("cancel_requested"):
            return False
        self.change(identity, status="canceled", message="Cloud render cancelled before submission.")
        return True

    def connection(self, record):
        return self.settings.client(record["endpoint"])

    async def stage(self, identity, record, client):
        graph = record["graph"]
        report = describe_graph(graph, self.inputs)
        # Stage once, then verify the exact outgoing bytes against
        # the artist's reviewed snapshot before opening any network request.
        with TemporaryDirectory(dir=self.root, prefix="director-media-") as temp:
            media = {}
            for index, (name, source) in enumerate(director_media(graph, self.inputs).items()):
                target = Path(temp) / f"asset-{index}{source.suffix.lower()}"
                await asyncio.to_thread(shutil.copyfile, source, target)
                media[name] = target
            actual = await asyncio.to_thread(shot_fingerprint, graph, media, client.endpoint)
            if actual != record["approved"]:
                raise ValueError("The shot or its media changed. Review it again before uploading.")
            if self.canceled_before_submit(identity):
                return
            # The previous endpoint may still be configured for another
            # engine. Recheck the selected route immediately before upload.
            if self.settings.check(report).endpoint != client.endpoint:
                raise CloudError("The deployment changed. Review this shot again.")
            handles = {}
            for index, (name, path) in enumerate(media.items()):
                self.change(identity, message=f"Uploading timeline media {index + 1} of {len(media)}.")
                handles[name] = await client.upload(path, f"asset-{index}{path.suffix.lower()}")
                if self.canceled_before_submit(identity):
                    return
            workflow = bind_director_media(graph, handles)
        return workflow

    def recovery_error(self, identity, message):
        self.change(identity, status="unknown", message=message)

    async def advance(self, identity):
        record = self.read(identity)
        if not record.get("approved") or not record.get("endpoint"):
            self.change(identity, status="failed", message="This older receipt cannot authorise a new cloud render.")
            return
        try:
            async with self.connection(record) as client:
                if not record.get("remote"):
                    if not record.get("attempted"):
                        if self.canceled_before_submit(identity):
                            return
                        workflow = await self.stage(identity, record, client)
                        if workflow is None or self.canceled_before_submit(identity):
                            return
                        # Commit the payload and key before the one chargeable operation.
                        self.change(identity, workflow=workflow, graph=None, attempted=time(),
                                    message="Submitting to Comfy Cloud.")
                        remote = await client.submit(workflow, identity)
                    else:
                        remote = await client.find(identity)
                        if not remote:
                            self.recovery_error(identity, "Checking the cloud queue for the original job. No second render has been submitted.")
                            return
                    record = self.change(identity, remote=remote, workflow=None, status="queued",
                                         message="Waiting for a Comfy Cloud worker.")
                if self.read(identity).get("cancel_requested") and not record.get("cancel_sent"):
                    try:
                        await client.cancel(record["remote"])
                        self.change(identity, cancel_sent=True)
                    except CloudError as exc:
                        if exc.status not in (404, 409, 422):
                            raise
                await self.refresh_result(client, identity, record["remote"])
        except (CloudError, OSError, ValueError, TypeError, KeyError) as exc:
            state = self.read(identity)
            message = str(exc) if isinstance(exc, (CloudError, ValueError)) else "Check the local media files and available storage."
            if state.get("remote"):
                if isinstance(exc, CloudError) and exc.status == 404:
                    self.change(identity, status="failed", message="The cloud job or its output is no longer available in this workspace.")
                else:
                    self.recovery_error(identity, f"Could not update this cloud job. {message}")
            elif state.get("attempted") and (
                not isinstance(exc, CloudError) or exc.ambiguous or state["status"] == "unknown"
                or state.get("cancel_requested") or record.get("attempted")
            ):
                self.recovery_error(identity, f"Checking whether Comfy accepted this shot. {message}")
            elif state.get("cancel_requested"):
                self.change(identity, status="canceled", message="Cloud render cancelled before submission.")
            else:
                self.change(identity, status="failed", message=message)
        except Exception:
            # Media decoders and the upstream timeline planner can raise runtime-specific errors.
            # Preserve uncertain submissions and avoid wedging the UI on a preparation error.
            import logging
            logging.getLogger(__name__).exception("Could not process cloud job %s", identity)
            state = self.read(identity)
            if state.get("remote") or state.get("attempted"):
                self.recovery_error(identity, "Could not update the cloud job. Check Comfy Cloud job history.")
            else:
                self.change(identity, status="failed", message="Could not prepare this workflow. Check the local ComfyUI log.")

    async def save_master(self, client, master, path, identity):
        if not path.is_file():
            await client.download(master, path)

    def make_preview(self, path, identity):
        from .hdr_prores import make_sdr_preview
        return make_sdr_preview(path)

    async def refresh_result(self, client, identity, remote):
        result = await client.status(remote)
        status = result.get("status")
        if status in {"failed", "canceled", "expired"}:
            message = (result.get("error") or {}).get("message") or f"Comfy Cloud job {status}."
            self.change(identity, status="canceled" if status == "canceled" else "failed", message=message)
        elif status == "succeeded":
            master = next((out for out in result.get("outputs", []) if out.get("node_id") == "save"
                           and str(out.get("name", "")).lower().endswith(".mov")), None)
            if not master:
                self.change(identity, status="failed", message="Comfy Cloud finished without a ProRes master. Check the original job in Cloud history.")
                return
            self.change(identity, message="Saving the cloud master to your local output folder.")
            subfolder = "director_cloud/" + identity
            folder = (self.outputs / subfolder).resolve()
            if not folder.is_relative_to(self.outputs):
                raise ValueError("Invalid Director output folder.")
            folder.mkdir(parents=True, exist_ok=True)
            path = folder / "director.mov"
            if await self.save_master(client, master, path, identity) is False:
                return
            file = {"filename": path.name, "subfolder": subfolder, "type": "output"}
            try:
                preview = await asyncio.to_thread(self.make_preview, path, identity)
            except Exception:
                message = "Master saved. Local playback preview is unavailable."
            else:
                file["preview"] = {**file, "filename": preview.name}
                message = "Cloud render complete."
            self.change(identity, status="succeeded", file=file, progress=1, message=message)
        elif status in {"queued", "running", "canceling"}:
            progress = (result.get("progress") or {}).get("value")
            state = "canceling" if self.read(identity).get("cancel_requested") else status
            if state == "canceling" and status == "running" and getattr(client, "queue_cancel_only", False) is True:
                self.change(identity,status="running",progress=progress,message="Already running. Stop this job in Comfy Cloud. Credits may still be used.")
                return
            self.change(identity, status=state, progress=progress, message={
                "queued": "Waiting for a Comfy Cloud worker.", "running": "Rendering on Comfy Cloud.",
                "canceling": "Cancelling the cloud render."}[state])
        else:
            raise CloudError("Comfy returned an unrecognised job state.")
