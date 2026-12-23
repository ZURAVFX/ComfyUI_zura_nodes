"""Reviewed, account-bound Director renders on the shared Comfy queue."""

import asyncio
from contextlib import asynccontextmanager
from fractions import Fraction
import hashlib
import json
import os
from pathlib import Path
from secrets import token_hex
import shutil
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic, time

from aiohttp import web
from .director_cloud_api import CloudError
from .director_cloud_graph import describe_graph, director_media, shot_fingerprint
from .director_cloud_jobs import DirectorJobs, TERMINAL, job_id, public
from .director_cloud_routes import local_request
from .director_shared_api import credentials, SharedClient, ORIGIN
from .director_shared_graph import compile_shared_graph, bind_shared_media
from .director_shared_ltx import compile_shared_ltx
from .director_shared_models import prepare_shared_models


def recipe(graph, quality):
    if not isinstance(quality, dict) or quality.keys() - {"speed", "precision"}:
        raise ValueError("Choose the shared model settings again.")
    return hashlib.sha256(json.dumps([graph, quality], sort_keys=True, allow_nan=False).encode()).hexdigest()


def _frames(graph):
    return (
        "director" not in graph
        and isinstance(graph.get("first"), dict)
        and graph["first"].get("class_type") == "LoadImage"
    )


_LOCAL_MIX = {"local:ripple_mix.wav", "local:switchlight_mix.wav"}


def _extension(graph):
    """Each mode owns a closed recipe. Never dispatch an ambiguous graph."""
    keys = graph.keys() & {"director", "references", "ripple", "paint_control", "switchlight"}
    if len(keys) > 1:
        raise ValueError("Choose one Studio workflow.")
    if "switchlight" in keys:
        from .shared_switchlight import describe_switchlight, switchlight_media, switchlight_delivery, compile_switchlight
        return describe_switchlight, switchlight_media, switchlight_delivery, compile_switchlight
    if "references" in keys:
        from .shared_references import describe_references, reference_media, reference_delivery, compile_references
        return describe_references, reference_media, reference_delivery, compile_references
    if "ripple" in keys:
        from .shared_ripple import describe_ripple, ripple_media, ripple_delivery, compile_ripple
        return describe_ripple, ripple_media, ripple_delivery, compile_ripple
    if "paint_control" in keys:
        from .shared_paint_vfx import describe_paint, paint_media, paint_delivery, compile_paint
        return describe_paint, paint_media, paint_delivery, compile_paint


def _describe(graph, root):
    if extension := _extension(graph):
        return extension[0](graph, root)
    if _frames(graph):
        from .shared_frames import describe_frames

        return describe_frames(graph, root)
    return describe_graph(graph, root)


def _media(graph, root):
    if extension := _extension(graph):
        return extension[1](graph, root)
    if _frames(graph):
        from .shared_frames import frame_media

        return frame_media(graph, root)
    return director_media(graph, root)


def _delivery(graph):
    if extension := _extension(graph):
        return extension[2](graph)
    if _frames(graph):
        from .shared_frames import frame_delivery

        return frame_delivery(graph)
    native = graph["director"]["inputs"]
    resize = graph.get("restore_output", {}).get("inputs", {})
    return {
        "frames": delivery_frames(graph),
        "fps": graph["video"]["inputs"]["fps"],
        "width": resize.get("width", native["custom_width"]),
        "height": resize.get("height", native["custom_height"]),
        "silent": False,
    }


def compile_shot(graph, root, folder, quality):
    report = _describe(graph, root)
    _delivery(graph)
    staged = folder / "source"
    staged.mkdir()
    snapshot = {}
    for name, path in _media(graph, root).items():
        target = staged / name
        if not target.resolve().is_relative_to(staged.resolve()):
            raise ValueError("Choose a Studio input for this shot.")
        target.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(path, target)
        snapshot[name] = target
    if extension := _extension(graph):
        if quality:
            raise ValueError("Use the sampling settings for the selected workflow.")
        build = extension[3]
    elif _frames(graph):
        from .shared_frames import compile_frames

        if quality:
            raise ValueError("First & Last Frame uses its own sampling settings.")
        build = compile_frames
    else:
        build = compile_shared_graph if report["engine"] == "h3" else compile_shared_ltx
    workflow, files = build(graph, staged, folder / "prepared")
    if quality:
        from .director_shared_quality import apply_quality

        apply_quality(workflow, report["engine"], quality)
    for path in files.values():
        if not path.resolve().is_relative_to(folder.resolve()) or not path.is_file():
            raise ValueError("A cue could not be staged safely.")
    return workflow, files, shot_fingerprint(graph, snapshot, ORIGIN)


def verify_catalogue(workflow, info, *, verified_loras=()):
    from .director_cloud_graph import _MODEL_INPUTS

    for node in workflow.values():
        name = node["class_type"]
        schema = info.get(name)
        if not schema or schema.get("api_node"):
            raise CloudError(
                "Shared Comfy Cloud cannot run " + name + " in this shot. Keep the original timeline in Local."
            )
        fields = schema.get("input", {}).get("required", {})
        if name in _MODEL_INPUTS or name == "LoadDA3Model":
            # Depth uses a fixed Studio recipe, outside Director's graph allowlist.
            key = "model_name" if name == "LoadDA3Model" else _MODEL_INPUTS[name][0]
            model = node["inputs"][key]
            entry = fields.get(key, [])
            options = (
                entry[0]
                if entry and isinstance(entry[0], list)
                else (entry[1].get("options", []) if len(entry) > 1 and isinstance(entry[1], dict) else [])
            )
            if name == "LoadDA3Model" and (not isinstance(options, list) or not options):
                raise CloudError("Could not verify the shared Depth Anything 3 model library.")
            if options and model not in options and not (name == "LoraLoaderModelOnly" and ("ref2va" in model or model in verified_loras)):
                raise CloudError("Missing from the shared model library: " + model)


def verify_cadence(path, frames, rate):
    """Check presentation order separately from decode order (H.264 B-frames)."""
    import av

    rate = Fraction(rate)
    with av.open(str(path)) as src:
        stream = src.streams.video[0]
        if stream.average_rate != rate or stream.frames != frames:
            raise ValueError("The video does not match the selected frame count and rate.")
        timestamps = []
        for packet in src.demux(stream):
            if not packet.size:
                continue
            if packet.pts is None or len(timestamps) >= frames:
                raise ValueError("Unexpected frame timestamps in the returned video.")
            timestamps.append(packet.pts * stream.time_base)
        if sorted(timestamps) != [i / rate for i in range(frames)]:
            raise ValueError("A video frame is missing or out of time with the selected shot.")


def _conform_pass(raw, dest, record, mix):
    """Restore a pass one source frame per packet, without recompressing ProRes."""
    import av
    from .hdr_prores import _ffmpeg

    rate = Fraction(record["exact_rate"])
    frames = record["frames"]
    with TemporaryDirectory(dir=dest.parent) as directory:
        video = Path(directory) / "pass.mov"
        with av.open(str(raw)) as src, av.open(
            str(video), "w", options={"video_track_timescale": str(rate.numerator)}
        ) as out:
            source = src.streams.video[0]
            stream = out.add_stream_from_template(source)
            stream.time_base = Fraction(1, rate.numerator)
            count = 0
            for packet in src.demux(source):
                if not packet.size:
                    continue
                if packet.pts is None or packet.pts * source.time_base != count / source.average_rate:
                    raise ValueError("The returned pass has non-uniform timestamps.")
                packet.pts = packet.dts = count * rate.denominator
                packet.duration = rate.denominator
                packet.time_base = Fraction(1, rate.numerator)
                packet.stream = stream
                out.mux(packet)
                count += 1
            if count != frames:
                raise ValueError("The returned pass has missing or extra frames.")
        if mix.is_file():
            result = Path(directory) / "mixed.mov"
            with av.open(str(mix)) as sound:
                samples = round(frames * sound.streams.audio[0].rate / rate)
            subprocess.run(
                [
                    _ffmpeg(), "-nostdin", "-v", "error", "-i", str(video), "-i", str(mix),
                    "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-video_track_timescale",
                    str(rate.numerator), "-af", f"apad=whole_len={samples},atrim=end_sample={samples}",
                    "-c:a", "pcm_s24le", str(result),
                ],
                check=True, timeout=180, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        else:
            result = video
        verify_cadence(result, frames, rate)
        os.replace(result, dest)
    raw.unlink(missing_ok=True)


def restore_master(raw, dest, record, mix):
    import av
    from .hdr_prores import _ffmpeg, inspect_prores4444

    inspect_prores4444(raw)
    with av.open(str(raw)) as video:
        v = video.streams.video[0]
        if (
            (v.width, v.height) != (record.get("width", v.width), record.get("height", v.height))
            or v.frames != record["frames"]
            or not v.average_rate
            or (not record.get("exact_rate") and abs(float(v.average_rate) - record["fps"]) > 0.001)
        ):
            raise ValueError("The downloaded size, frame count or rate differs from the reviewed shot.")
        if record.get("mix_required") and not mix.is_file():
            raise ValueError(
                "The original cue mix is missing. Keep the downloaded video and restore the audio before delivery."
            )
        if not record.get("silent") and not mix.is_file() and not video.streams.audio:
            raise ValueError("The downloaded shot has no soundtrack. Check Comfy Cloud history.")
    if record.get("exact_rate"):
        # Normals and depth are one-to-one image passes. The container clock
        # chosen by the cloud writer is incidental to their frame identity.
        return _conform_pass(raw, dest, record, mix)
    if not mix.is_file():
        os.replace(raw, dest)
        return
    # Shared SaveVideo may encode AAC. Preserve the original locally mixed cue instead.
    # Use the same time base and rounding as the local ProRes writer.
    duration = record["frames"] / record["fps"]
    temp = dest.with_name("assembling.mov")
    subprocess.run(
        [
            _ffmpeg(),
            "-nostdin",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(raw),
            "-i",
            str(mix),
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "copy",
            "-af",
            f"atrim=duration={duration:.9f},apad=whole_dur={duration:.9f},atrim=duration={duration:.9f}",
            "-c:a",
            "pcm_s24le",
            str(temp),
        ],
        check=True,
        timeout=180,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    os.replace(temp, dest)
    raw.unlink(missing_ok=True)


def delivery_frames(graph):
    fps = graph["video"]["inputs"]["fps"]
    if not isinstance(fps, (int, float)) or not 1 <= fps <= 120:
        raise ValueError("Use a valid Director delivery frame rate.")
    if "timeline_audio" in graph:
        duration = graph["timeline_audio"]["inputs"]["duration"]
        frames = round(duration * fps)
        if not 1 <= frames <= 2000 or abs(duration * fps - frames) > 0.0001:
            raise ValueError("Check the Director delivery duration.")
        return frames
    return graph["director"]["inputs"]["duration_frames"]


class SharedJobs(DirectorJobs):
    def __init__(self, root, inputs, outputs):
        super().__init__(root, inputs, outputs, None)
        self.reviews = {}
        self.staged = {}
        self.auth = None
        self.lock = asyncio.Lock()
        self.compiling = asyncio.Semaphore(2)

    async def client(self, refresh=False):
        async with self.lock:
            if refresh or not self.auth or self.auth[0] < monotonic():
                self.auth = (monotonic() + 55, await asyncio.to_thread(credentials))
            return SharedClient(self.auth[1])

    def expire(self, ticket):
        review = self.reviews.pop(ticket, None)
        if review:
            review["temp"].cleanup()

    async def review(self, graph, quality):
        report = await asyncio.to_thread(_describe, graph, self.inputs)
        identity = recipe(graph, quality)
        if len(self.reviews) >= 12:
            self.expire(next(iter(self.reviews)))
        self.root.mkdir(parents=True, exist_ok=True)
        temp = TemporaryDirectory(dir=self.root, prefix="review-")
        try:
            async with self.compiling, await self.client(True) as client:
                principal = await client.principal()
                workflow, files, source = await asyncio.to_thread(
                    compile_shot, graph, self.inputs, Path(temp.name), quality
                )
                timing = {}
                if "switchlight" in graph:
                    from .shared_switchlight import switchlight_rate
                    timing["exact_rate"] = await asyncio.to_thread(
                        switchlight_rate, graph, Path(temp.name) / "source"
                    )
                info = await client._json("GET", "/api/object_info")
                if "ripple" in graph and "director" not in graph:
                    from .shared_ripple import prepare_ripple_models
                    await prepare_ripple_models(workflow, client, info)
                    verified = {n["inputs"]["lora_name"] for n in workflow.values()
                                if n["class_type"] == "LoraLoaderModelOnly" and
                                n["inputs"]["lora_name"].split("__")[-1] == "LTX25_Ripple_v11.safetensors"}
                    verify_catalogue(workflow, info, verified_loras=verified)
                else:
                    verify_catalogue(workflow, info)
                if "paint_control" in graph:
                    from .shared_paint_vfx import prepare_paint_model
                    await prepare_paint_model(workflow, client, info)
                if not _frames(graph):
                    await prepare_shared_models(workflow, client)
                digest = await asyncio.to_thread(shot_fingerprint, workflow, files, principal)
            if len(self.reviews) >= 12:
                self.expire(next(iter(self.reviews)))
            ticket = token_hex(32)
            self.reviews[ticket] = dict(
                temp=temp,
                timing=timing,
                expires=monotonic() + 300,
                workflow=workflow,
                files=files,
                source=source,
                identity=identity,
                principal=principal,
                digest=digest,
            )
            asyncio.get_running_loop().call_later(300, self.expire, ticket)
            return dict(
                report,
                configured=True,
                fingerprint=ticket,
                sharedNodeCount=len(workflow),
                sharedMediaCount=sum(k not in _LOCAL_MIX for k in files),
                sharedBytes=sum(p.stat().st_size for k, p in files.items() if k not in _LOCAL_MIX),
            )
        except BaseException:
            temp.cleanup()
            raise

    async def begin(self, identity, body):
        job_id(identity)
        if body.get("confirmUpload") is not True or body.get("confirmSpend") is not True:
            raise ValueError("Review the upload and the credit charge first.")
        token = body.get("fingerprint")
        review = self.reviews.pop(token, None) if isinstance(token, str) else None
        if not review:
            raise ValueError("Review expired or already used. Check existing jobs before retrying.")
        try:
            graph = body["graph"]
            if review["expires"] < monotonic() or review["identity"] != recipe(graph, body.get("quality", {})):
                raise ValueError("This shot changed. Check the timeline again.")
            if (self.root / (identity + ".json")).exists():
                raise ValueError("This shot already has a receipt. Check history.")
            record = self.persist(
                dict(
                    id=identity,
                    approved=review["digest"],
                    endpoint=ORIGIN,
                    principal=review["principal"],
                    **_delivery(graph),
                    **review.get("timing", {}),
                    mix_required=bool(
                        ({"prepared:cloud_mix.wav", "prepared:ltx_mix.wav"} | _LOCAL_MIX) & review["files"].keys()
                    ),
                    status="preparing",
                    message="Checking the reviewed shot.",
                )
            )
            self.staged[identity] = (review, graph)
            self.schedule(record)
            return public(record)
        except BaseException:
            review["temp"].cleanup()
            raise

    @asynccontextmanager
    async def connection(self, record):
        try:
            if record["endpoint"] != ORIGIN:
                raise CloudError("This job belongs to another render service.")
            async with await self.client(not record.get("attempted") or record.get("manualRecovery")) as client:
                if await client.principal() != record["principal"]:
                    raise CloudError("Reconnect the original Comfy workspace before continuing.")
                yield client
        finally:
            held = self.staged.pop(record["id"], None)
            if held:
                held[0]["temp"].cleanup()

    async def stage(self, identity, record, client):
        if identity not in self.staged:
            raise CloudError("The server restarted before submission. Review your timeline again.")
        review, graph = self.staged[identity]
        workflow, files = review["workflow"], review["files"]
        original = await asyncio.to_thread(shot_fingerprint, graph, _media(graph, self.inputs), ORIGIN)
        digest = await asyncio.to_thread(shot_fingerprint, workflow, files, record["principal"])
        if original != review["source"] or digest != record["approved"]:
            raise ValueError("The timeline or its media changed. Review the shot again.")
        handles = {}
        for key in _LOCAL_MIX.intersection(files):
            await asyncio.to_thread(shutil.copyfile, files[key], self.root / (identity + ".wav"))
        uploads = [(key, path) for key, path in files.items() if key not in _LOCAL_MIX]
        for index, (key, path) in enumerate(uploads):
            if self.canceled_before_submit(identity):
                return
            self.change(identity, message=f"Uploading shared input {index + 1} of {len(uploads)}.")
            if key in ("prepared:cloud_mix.wav", "prepared:ltx_mix.wav"):
                await asyncio.to_thread(shutil.copyfile, path, self.root / (identity + ".wav"))
            handles[key] = await client.upload(path, f"{identity}-{index}{path.suffix.lower()}")
        return bind_shared_media(workflow, handles)

    def schedule(self, record):
        # Polling the local receipt must not repeatedly fetch a broken file or
        # scan the user's cloud job history after an ambiguous submission.
        if record.get("canRecover") or time() < record.get("retryAt", 0):
            return
        super().schedule(record)

    def recovery_error(self, identity, message):
        record = self.read(identity)
        failures = record.get("recoveryFailures", 0) + 1
        paused = failures >= 4 or record.get("manualRecovery", False)
        delay = (0, 5, 20, 60)[min(failures - 1, 3)]
        if paused:
            message += " Automatic checks paused. Retry recovery for this job without a new render."
        self.change(
            identity,
            status="unknown",
            message=message,
            recoveryFailures=failures,
            retryAt=time() + delay,
            canRecover=paused,
            manualRecovery=False,
        )

    def recover(self, identity):
        record = self.read(identity)
        if (
            not record.get("attempted")
            or not record.get("canRecover")
            or record["status"] in TERMINAL
            or identity in self.tasks
        ):
            raise ValueError("This receipt is not waiting for recovery.")
        # The persisted attempted flag forces the read-only find/status path.
        record = self.change(
            identity,
            status="unknown",
            canRecover=False,
            retryAt=0,
            manualRecovery=True,
            message="Recovering the original result without a new render.",
        )
        self.schedule(record)
        return public(record)

    def make_preview(self, path, identity):
        preview = super().make_preview(path, identity)
        record = self.read(identity)
        if record.get("exact_rate"):
            verify_cadence(preview, record["frames"], record["exact_rate"])
        return preview

    async def save_master(self, client, master, path, identity):
        if path.is_file():
            return
        raw = path.with_name("shared.mov")
        record = self.read(identity)
        if not raw.is_file() or record.get("redownload"):
            await client.download(master, raw)
        mix = self.root / (identity + ".wav")
        try:
            await asyncio.to_thread(restore_master, raw, path, record, mix)
        except (ValueError, OSError, TypeError, AttributeError, IndexError, subprocess.SubprocessError) as exc:
            # The cloud job is already paid. Retain both the download and
            # the cue mix, and wait for an explicit user action.
            reason = (
                str(exc) if type(exc) is ValueError else "Check free disk space, the file format and FFmpeg."
            )
            self.change(
                identity,
                status="unknown",
                canRecover=True,
                manualRecovery=False,
                redownload=isinstance(exc, ValueError) and (not record.get("mix_required") or mix.is_file()),
                message="Cloud rendering finished, but the local master could not be saved. "
                + reason
                + " Retry recovery without a new render.",
            )
            return False
        mix.unlink(missing_ok=True)

    def change(self, identity, **values):
        if values.get("status") == "canceling" and values.get("cancel_requested"):
            # An explicit cancellation must still reach an earlier uncertain submission.
            values.update(retryAt=0, canRecover=False, manualRecovery=True)
        if values.get("status") in TERMINAL | {"queued", "running"}:
            values.update(retryAt=0, recoveryFailures=0, canRecover=False, manualRecovery=False)
        result = super().change(identity, **values)
        if result["status"] in ("failed", "canceled"):
            (self.root / (identity + ".wav")).unlink(missing_ok=True)
        return result


def register(routes):
    register_shared_routes(routes, SharedJobs, "/zura/studio/director/shared", "director_shared_v1", _describe)


def register_shared_routes(routes, job_class, base, folder, describe):
    """Register one local-only queue with its own approval tickets and job storage."""
    manager = None

    def jobs():
        nonlocal manager
        if manager is None:
            import folder_paths

            manager = job_class(
                Path(folder_paths.get_user_directory()) / "default/zura_studio" / folder,
                folder_paths.get_input_directory(),
                folder_paths.get_output_directory(),
            )
        return manager

    def route(method, path):
        def decorate(fn):
            @routes.route(method, base + path)
            async def handle(request):
                local_request(request)
                try:
                    result = await fn(request)
                    return web.json_response(result, headers={"Cache-Control": "no-store"})
                except KeyError:
                    return web.json_response({"error": "No matching shared cloud receipt."}, status=404)
                except (ValueError, CloudError) as exc:
                    return web.json_response({"error": str(exc)}, status=400)
                except (OSError, TypeError, RuntimeError, RecursionError):
                    return web.json_response(
                        {"error": "Check the workflow inputs and local extensions."}, status=400
                    )

            return handle

        return decorate

    async def shot(request):
        if (
            request.content_type != "application/json"
            or not request.content_length
            or request.content_length > 8 * 1024 * 1024
        ):
            raise ValueError("Send a workflow under 8 MB.")
        data = await request.json()
        if not isinstance(data, dict) or not isinstance(data.get("graph"), dict):
            raise ValueError("A workflow graph is required.")
        return data

    @route("GET", "/config")
    async def config(request):
        try:
            await jobs().client()
            return dict(configured=True, reason="Check the workflow against your shared Comfy workspace.")
        except CloudError as exc:
            return dict(configured=False, reason=str(exc))

    @route("POST", "/preflight")
    async def preflight(request):
        body = await shot(request)
        try:
            return await jobs().review(body["graph"], body.get("quality", {}))
        except CloudError as exc:
            return dict(
                await asyncio.to_thread(describe, body["graph"], jobs().inputs),
                configured=False,
                reason=str(exc),
                fingerprint="0" * 64,
            )

    @route("POST", "/jobs/{identity}")
    async def start(request):
        return await jobs().begin(request.match_info["identity"], await shot(request))

    @route("GET", "/jobs/{identity}")
    async def status(request):
        return jobs().status(request.match_info["identity"])

    @route("POST", "/jobs/{identity}/recover")
    async def recover(request):
        return jobs().recover(request.match_info["identity"])

    @route("POST", "/jobs/{identity}/cancel")
    async def cancel(request):
        return jobs().cancel(request.match_info["identity"])
