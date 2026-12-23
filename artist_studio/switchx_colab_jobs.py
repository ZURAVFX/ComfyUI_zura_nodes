"""Package one SwitchX graph and import its finished media into local ComfyUI."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import tempfile
from threading import RLock
from time import time
import uuid
from zipfile import ZIP_STORED, ZipFile

from .switchx_colab_worker import MEDIA_FIELDS, RUNTIME_MODULES, ZURA_COMMIT, needs_overlay, validate_h3_stack

CLASSES = set(MEDIA_FIELDS) | set("""
UNETLoader LoraLoaderModelOnly ModelAttentionBackend MiniMaxH3SigmaShift CLIPLoader VAELoader
MiniMaxH3ReferenceToVideo MiniMaxH3AddGuide ImageScale H3ReferenceAudio H3ReferenceVideo
GetVideoComponents TrimAudioDuration EmptyAudio AudioConcat BasicScheduler KSamplerSelect
BasicGuider RandomNoise SamplerCustomAdvanced VAEDecode VAEDecodeAudio CreateVideo ZuraSaveProRes4444
VAEEncode ZuraH3SourceStructure ZuraSwitchXProtectedLatent ModelPatchLoader MiniMaxH3FunControlNetApply
GrowMask DepthAnythingV2Preprocessor ZuraSwitchXLockPrefix ZuraSwitchXStoreSegment
MiniMaxH3ContextWindows ZuraSwitchXAudioWindow ZuraComfyLinkRateAudio ZuraH3LockReferenceAudio
""".split()) | {"Video Slice"}
MEDIA = {".mov", ".mp4", ".m4v", ".mkv", ".webm", ".mxf", ".avi", ".wav", ".mp3",
         ".flac", ".ogg", ".m4a", ".aac", ".png", ".webp", ".tif", ".tiff", ".jpeg", ".jpg", ".bmp"}
RESULT_MEDIA = {".mov", ".mp4", ".mkv", ".webm"}
TERMINAL = {"complete", "failed", "cancelled"}
EARLY_CANCEL_RETENTION = 24 * 60 * 60
EARLY_CANCEL_LIMIT = 1024
_LOCK = RLock()


def job_id(value):
    try:
        parsed = uuid.UUID(value)
    except (ValueError, AttributeError, TypeError) as exc:
        raise ValueError("Invalid SwitchX job ID.") from exc
    if str(parsed) != value or parsed.version != 4:
        raise ValueError("Use a canonical version-4 job ID.")
    return value


def input_media(name, root):
    if not isinstance(name, str) or not name or "\\" in name or ":" in name:
        raise ValueError("SwitchX requires media in the local ComfyUI input folder.")
    relative = PurePosixPath(name)
    if (relative.is_absolute() or ".." in relative.parts or relative.as_posix() != name
            or relative.suffix.lower() not in MEDIA or any(p.startswith(".") for p in relative.parts)):
        raise ValueError("Choose a supported relative SwitchX input file.")
    actual = (root / name).resolve()
    if not actual.is_relative_to(root) or not actual.is_file():
        raise ValueError(f"Missing SwitchX input: {name}")
    return actual


def validate(prompt, input_root):
    if not isinstance(prompt, dict) or not 1 <= len(prompt) <= 8192:
        raise ValueError("Select a SwitchX video workflow.")
    media = {}
    kinds = set()
    for node in prompt.values():
        if not isinstance(node, dict) or not isinstance(node.get("inputs"), dict):
            raise ValueError("Invalid SwitchX workflow.")
        kind = node.get("class_type")
        if not isinstance(kind, str) or kind not in CLASSES:
            raise ValueError(f"Unsupported SwitchX node: {kind}")
        kinds.add(kind)
        inputs = node["inputs"]
        for field in MEDIA_FIELDS.get(kind, ()):
            name = inputs.get(field)
            if name == "" or name is None:
                continue
            if not isinstance(name, str):
                raise ValueError("Invalid SwitchX media reference.")
            if name not in media:
                media[name] = input_media(name, input_root)
        # These fields can select filesystem paths in the remote Comfy instance.
        for key in ("unet_name", "lora_name", "clip_name", "vae_name", "ckpt_name", "name"):
            if key in inputs and not re.fullmatch(r"[A-Za-z0-9_.-]+", str(inputs[key])):
                raise ValueError("SwitchX requires a catalogue model filename.")
        if kind == "ZuraSaveProRes4444" and inputs.get("filename_prefix") != "switch_x_native/Ref2VA-source-video":
            raise ValueError("Unexpected SwitchX output prefix.")
    finals = [node["class_type"] for node in prompt.values()
              if node["class_type"] in ("ZuraSaveProRes4444", "ZuraSwitchXDeliver", "ZuraSwitchXDeliverSegments")]
    if (len(finals) != 1 or "MiniMaxH3ReferenceToVideo" not in kinds or
            not media or not ({"ZuraSwitchXGuide", "ZuraSwitchXNativeReference", "LoadVideo"} & kinds)):
        raise ValueError("Choose a native or mask-guided SwitchX render.")
    validate_h3_stack(prompt)
    needs_overlay(prompt)
    return media


def write_atomic(path, data):
    tmp = path.with_suffix(".part")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def prepare_worker(directory, prompt):
    """Package only reviewed, installed code for the CLI's trusted worker script."""
    template = Path(__file__).with_name("switchx_colab_worker.py")
    if not needs_overlay(prompt):
        return template
    sources = {}
    for name in RUNTIME_MODULES:
        path = template.with_name(name)
        if not path.is_file() or path.is_symlink() or path.resolve().parent != template.resolve().parent:
            raise ValueError(f"Update or reinstall Zura Nodes before sending SwitchX to Colab. Unexpected {name}.")
        source = path.read_text(encoding="utf-8")
        compile(source, name, "exec")
        sources[name] = (hashlib.sha256(source.encode()).hexdigest(), source)
    script = template.read_text(encoding="utf-8")
    marker = "STUDIO_OVERLAY = {}"
    if script.count(marker) != 1:
        raise ValueError("Update the SwitchX Colab worker before submitting.")
    worker = directory / "worker.py"
    with worker.open("x", encoding="utf-8", newline="\n") as output:
        output.write(script.replace(marker, "STUDIO_OVERLAY = " + repr(sources)))
    return worker


def prepare(folder, prompt, media, cancelled):
    with ZipFile(folder / "input.zip", "w", ZIP_STORED, allowZip64=True) as archive:
        archive.writestr("manifest.json", json.dumps({"workflow": prompt, "repo_commit": ZURA_COMMIT}))
        for relative, path in media.items():
            with path.open("rb") as src, archive.open("inputs/" + relative, "w", force_zip64=True) as out:
                while chunk := src.read(4 * 1024 * 1024):
                    if cancelled():
                        raise RuntimeError("Render cancelled.")
                    out.write(chunk)


def import_result(archive_path, output_root, identity, cancel, receipt_path=None):
    cancelled = cancel.is_set
    destination = output_root / "switchx_colab" / identity
    if not destination.resolve().is_relative_to(output_root.resolve()):
        raise ValueError("Invalid local result folder.")
    final = destination
    destination = final.with_name("." + identity + ".partial")
    destination.mkdir(parents=True, exist_ok=False)
    def save_member(archive, name):
        if (not isinstance(name, str) or not re.fullmatch(r"[\w .()-]+", name)
                or Path(name).suffix.lower() not in RESULT_MEDIA or name.startswith(".")):
            raise ValueError("The Colab result has an invalid media name.")
        entry = archive.getinfo(name)
        if entry.file_size < 1 or archive.namelist().count(name) != 1:
            raise ValueError("The Colab result is empty or ambiguous.")
        target = destination / name
        temp = target.with_suffix(target.suffix + ".part")
        try:
            with archive.open(entry) as src, temp.open("xb") as out:
                while chunk := src.read(4 * 1024 * 1024):
                    if cancelled():
                        raise RuntimeError("Render cancelled.")
                    out.write(chunk)
            os.replace(temp, target)
        finally:
            temp.unlink(missing_ok=True)
        return {"filename": name, "subfolder": f"switchx_colab/{identity}", "type": "output"}
    def extract():
        with ZipFile(archive_path) as archive:
            if archive.getinfo("result.json").file_size > 32768:
                raise ValueError("Invalid result manifest.")
            manifest = json.loads(archive.read("result.json"))
            master = save_member(archive, manifest["filename"])
            preview = master
            if manifest.get("preview") and manifest["preview"] != master["filename"]:
                preview = save_member(archive, manifest["preview"])
            elif Path(master["filename"]).suffix.lower() in {".mov", ".mkv"}:
                try:
                    from .media_import import _browser_preview
                    _browser_preview(destination / master["filename"], destination / "playback.mp4", cancel)
                    preview = {**master, "filename": "playback.mp4"}
                except Exception:
                    if cancelled():
                        raise
                    # Preserve the full master even if a local playback codec is missing.
            return {"output": master, "preview": preview}
    try:
        imported = extract()
        if cancelled():
            raise RuntimeError("Render cancelled.")
        if receipt_path is not None:
            write_atomic(receipt_path, imported)
        destination.rename(final)
        return imported
    finally:
        if destination.exists():
            shutil.rmtree(destination)


class Jobs:
    def __init__(self, root, inputs, outputs):
        self.root, self.inputs, self.outputs = root, inputs.resolve(), outputs
        self.root.mkdir(parents=True, exist_ok=True)
        self.live = {}
        self.early_cancel_file = self.root / "early_cancellations.json"

    def _early_cancellations(self):
        try:
            records = json.loads(self.early_cancel_file.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        now = time()
        return {identity: until for identity, until in records.items() if until > now}

    @staticmethod
    def _cancelled_record(identity):
        return {"id": identity, "state": "cancelled", "message": "Render cancelled before submission."}

    def _record(self, identity):
        path = self.root / job_id(identity) / "state.json"
        if not path.is_file():
            if identity in self._early_cancellations():
                return self._cancelled_record(identity)
            raise KeyError(identity)
        return json.loads(path.read_text(encoding="utf-8"))

    def update(self, identity, **changes):
        with _LOCK:
            record = self._record(identity)
            record.update(changes)
            write_atomic(self.root / identity / "state.json", record)
            return record

    def submit(self, identity, prompt):
        identity = job_id(identity)
        digest = hashlib.sha256(json.dumps(prompt, sort_keys=True, allow_nan=False).encode()).hexdigest()
        with _LOCK:
            folder = self.root / identity
            if identity in self._early_cancellations():
                return self._cancelled_record(identity)
            if folder.exists():
                record = self._record(identity)
                if record.get("digest") != digest:
                    raise ValueError("This job ID belongs to a different render.")
                return record
            media = validate(prompt, self.inputs)
            if self.live:
                raise RuntimeError("A personal Colab render is already running. Let it finish or cancel it first.")
            from threading import Event, Thread
            folder.mkdir()
            write_atomic(folder / "state.json", {"id": identity, "digest": digest, "state": "queued",
                                                "message": "Preparing SwitchX inputs."})
            cancel = Event()
            self.live[identity] = cancel
            Thread(target=self._run, args=(identity, prompt, media, cancel), daemon=True).start()
            return self._record(identity)

    def _run(self, identity, prompt, media, cancel):
        from .colab_transport import render_switchx
        folder = self.root / identity
        try:
            self.update(identity, state="running", message="Packaging shot inputs.")
            prepare(folder, prompt, media, cancel.is_set)
            with tempfile.TemporaryDirectory(prefix="switchx-worker-") as stage:
                worker = prepare_worker(Path(stage), prompt)
                archive = render_switchx(folder, worker, lambda text: self.update(identity, message=text), cancel.is_set)
            if cancel.is_set():
                raise RuntimeError("Render cancelled.")
            output = import_result(archive, self.outputs, identity, cancel, folder / "receipt.json")
            message = "Render downloaded."
            if any(folder.glob("switchx-*.session")):
                message += " Check Colab sessions to confirm the runtime stopped."
            self.update(identity, state="complete", message=message, **output)
        except Exception as exc:
            self.update(identity, state="cancelled" if cancel.is_set() else "failed",
                        message=str(exc) or type(exc).__name__)
        finally:
            for filename in ("input.zip", "result.zip"):
                (folder / filename).unlink(missing_ok=True)
            with _LOCK:
                self.live.pop(identity, None)

    def recover(self):
        from .colab_transport import stop_abandoned
        for path in self.root.glob("*/state.json"):
            identity = path.parent.name
            with _LOCK:
                if identity in self.live:
                    continue
                record = self._record(identity)
                state = record["state"]
                if state in TERMINAL and not any(path.parent.glob("switchx-*.session")):
                    continue
            try:
                stop_abandoned(path.parent)
                if state not in TERMINAL:
                    receipt = path.parent / "receipt.json"
                    final = self.outputs / "switchx_colab" / identity
                    partial = final.with_name("." + identity + ".partial")
                    archive = path.parent / "result.zip"
                    if receipt.is_file() and final.is_dir():
                        output = json.loads(receipt.read_text(encoding="utf-8"))
                        self.update(identity, state="complete", message="Recovered the downloaded render.", **output)
                    elif record.get("cancel_requested"):
                        self.update(identity, state="cancelled", message="Render cancelled.")
                    elif archive.is_file():
                        from threading import Event
                        if partial.is_dir():
                            shutil.rmtree(partial)
                        output = import_result(archive, self.outputs, identity, Event(), receipt)
                        self.update(identity, state="complete", message="Recovered the downloaded render.", **output)
                    else:
                        self.update(identity, state="failed", message="Studio restarted before the render downloaded.")
                for filename in ("input.zip", "result.zip"):
                    (path.parent / filename).unlink(missing_ok=True)
            except Exception as exc:
                self.update(identity, message=f"Check the interrupted Colab session: {exc}")

    def cancel(self, identity):
        identity = job_id(identity)
        with _LOCK:
            try:
                record = self._record(identity)
            except KeyError:
                # A disconnected Submit may still arrive. Reserve its ID before
                # acknowledging Cancel, without starting a render or contacting Colab.
                records = self._early_cancellations()
                if len(records) >= EARLY_CANCEL_LIMIT:
                    raise RuntimeError("Could not reserve another cancellation. Try again later.")
                records[identity] = time() + EARLY_CANCEL_RETENTION
                write_atomic(self.early_cancel_file, records)
                return self._cancelled_record(identity)
            if record["state"] not in TERMINAL and identity in self.live:
                self.live[identity].set()
                return self.update(identity, cancel_requested=True, message="Cancelling the Colab render.")
            return record


def register(routes):
    import asyncio
    from aiohttp import web
    from ipaddress import ip_address
    from urllib.parse import urlsplit
    from ..media_source import require_same_origin
    from .colab_transport import check_connection
    manager = None
    def local(request):
        require_same_origin(request)
        try:
            peer = ip_address(request.remote)
            peer = getattr(peer, "ipv4_mapped", None) or peer
            host = urlsplit("//" + request.host).hostname
            is_local = host == "localhost" or ip_address(host).is_loopback
            if not peer.is_loopback or not is_local:
                raise ValueError()
        except (TypeError, ValueError):
            raise web.HTTPForbidden(text="Open SwitchX on this computer to use its personal Colab account.")
    def jobs():
        nonlocal manager
        if manager is None:
            import folder_paths
            manager = Jobs(Path(folder_paths.get_user_directory()) / "default/zura_studio/colab_jobs",
                           Path(folder_paths.get_input_directory()), Path(folder_paths.get_output_directory()))
            from threading import Thread
            Thread(target=manager.recover, daemon=True).start()
        return manager
    base = "/zura/colab/switchx"
    @routes.get(base + "/status")
    async def status(request):
        local(request)
        jobs()
        return web.json_response(await asyncio.to_thread(check_connection))
    @routes.post(base + "/jobs")
    async def submit(request):
        local(request)
        try:
            data = await request.json()
            record = await asyncio.to_thread(jobs().submit, data["request_id"], data["prompt"])
            return web.json_response({"id": record["id"]}, status=202)
        except (ValueError, TypeError, KeyError) as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except RuntimeError as exc:
            return web.json_response({"error": str(exc)}, status=409)
    @routes.get(base + "/jobs/{identity}")
    async def read(request):
        local(request)
        try:
            return web.json_response(jobs()._record(request.match_info["identity"]))
        except (KeyError, ValueError):
            raise web.HTTPNotFound()
    @routes.post(base + "/jobs/{identity}/cancel")
    async def cancel(request):
        local(request)
        try:
            return web.json_response(jobs().cancel(request.match_info["identity"]))
        except (KeyError, ValueError):
            raise web.HTTPNotFound()
        except RuntimeError as exc:
            return web.json_response({"error": str(exc)}, status=409)
