"""CPU-only, opt-in Paint VFX finish. Never submits a prompt or replaces a take."""
from __future__ import annotations

import asyncio
import io
import json
from pathlib import Path
import re
import subprocess
from uuid import UUID, uuid4

import numpy as np
from PIL import Image, ImageOps

from . import paint_vfx as paint
from .hdr_prores import make_sdr_preview, write_prores4444

_ASSET = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
_MAX_MASTER = 512 * 1024 * 1024


def effect_matte(guide, keys):
    """One stationary union for the entire shot. No per-frame matte pumping."""
    import cv2

    height, width = guide.shape[:2]
    union = np.zeros((height, width), np.uint8)
    for key in keys:
        if key.shape != guide.shape:
            raise ValueError("The painted frames must match the background canvas.")
        union |= (np.max(np.abs(key - guide), axis=2) > 3 / 255).astype(np.uint8)
    if not union.any():
        raise ValueError("The painted frames have no visible differences from this background.")
    if union.mean() > .85:
        raise ValueError("Most of the canvas is painted. Use the original take for a full-frame effect.")
    # Keep room for spray and translucent edges between sparse paint strokes.
    distance = cv2.distanceTransform(1 - union, cv2.DIST_L2, cv2.DIST_MASK_PRECISE)
    size = min(height, width)
    edge = np.clip((distance - .042 * size) / (.065 * size), 0, 1)
    return (1 - edge * edge * (3 - 2 * edge))[..., None]


def _guide(inputs, background, sketches, checked, width, height, colour):
    if not re.fullmatch(r"zura_paint_vfx/background_" + _ASSET + r"\.(png|jpg|webp)", background):
        raise ValueError("Select the original Paint VFX background image.")
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", colour) or len(sketches) != len(checked):
        raise ValueError("Use the background and paint layers saved with this take.")
    raw = paint._image_bytes(paint._path(background, inputs))
    with Image.open(io.BytesIO(raw)) as image:
        if image.width * image.height > paint.MAX_SOURCE_PIXELS or getattr(image, "n_frames", 1) != 1:
            raise ValueError("Choose a stationary background up to 16 megapixels.")
        image = ImageOps.exif_transpose(image).convert("RGBA").resize((width, height), Image.Resampling.BILINEAR)
        clean = Image.new("RGB", (width, height), colour)
        clean.paste(image, mask=image.getchannel("A"))
    plate = np.asarray(clean, dtype=np.float32) / 255
    total = 0
    confirmed = np.zeros((height, width), dtype=bool)
    # Use the exact browser-flattened background everywhere any key is clean.
    # Only pixels covered on every key need the original image as a fallback.
    for (frame, _, data), sketch in zip(checked, sketches):
        if not re.fullmatch(r"zura_paint_vfx/paint_" + str(frame) + "_" + _ASSET + r"\.png", sketch):
            raise ValueError("Use the original Paint VFX strokes.")
        layer = paint._image_bytes(paint._path(sketch, inputs))
        total += len(layer)
        if total > paint.MAX_KEY_BYTES:
            raise ValueError("The saved paint layers exceed 128 MB.")
        with Image.open(io.BytesIO(layer)) as image:
            if image.size != (width, height) or "A" not in image.getbands():
                raise ValueError("The paint layer no longer matches this take.")
            clear = np.asarray(image.getchannel("A")) == 0
        key = paint._pixels(data, width, height)
        if np.any((clear & confirmed) & (np.max(np.abs(key - plate), axis=2) > 3 / 255)):
            raise ValueError("These frames do not share the same still background. Use the original take.")
        plate[clear] = key[clear]
        confirmed |= clear
    return plate


def finish(master, destination, config, guide, keys):
    """Stream native frames into the standard SDR master and browser preview."""
    import av

    width, height, frames, fps = (config[k] for k in ("width", "height", "frames", "fps"))
    paint._geometry(width, height, frames)
    if fps not in paint.SUPPORTED_RATES or guide.shape != (height, width, 3):
        raise ValueError("Check the original canvas and frame rate.")
    if not 0 < master.stat().st_size <= _MAX_MASTER:
        raise ValueError("The Paint VFX master exceeds the supported size.")
    matte = effect_matte(guide, keys)
    with av.open(str(master), format="mov", options={"protocol_whitelist": "file"}) as container:
        if len(container.streams.video) != 1 or len(container.streams.audio) > 1:
            raise ValueError("Choose a single Paint VFX video.")
        stream = container.streams.video[0]
        if (stream.codec_context.name != "prores" or stream.average_rate != fps
                or (stream.width, stream.height, stream.frames) != (width, height, frames)):
            raise ValueError("The video does not match the original Paint VFX take.")

        def composite():
            for i, frame in enumerate(container.decode(stream)):
                if (i >= frames or frame.pts is None or frame.pts * frame.time_base * fps != i
                        or (frame.width, frame.height) != (width, height)):
                    raise ValueError("The source frame timing or dimensions changed.")
                pixels = frame.to_ndarray(format="rgb48le", src_colorspace="ITU709").astype(np.float32) / 65535
                yield guide + matte * (pixels - guide)

        write_prores4444(composite(), destination, width=width, height=height, count=frames,
                         fps=fps, source_space="srgb_display", audio_source=master if container.streams.audio else None)
    return make_sdr_preview(destination)


def _take(body, server, users):
    """Resolve the master exclusively from a completed server-side receipt."""
    from .shared_paint_vfx import paint_key_digest

    identity = body["id"]
    if not isinstance(identity, str) or str(UUID(identity)) != identity:
        raise ValueError("Choose a completed Paint VFX take.")
    if body["backend"] == "shared":
        receipt = users / "default/zura_studio/director_shared_v1" / (identity + ".json")
        record = json.loads(receipt.read_text(encoding="utf8"))
        if (record.get("status") != "succeeded" or record.get("id") != identity
                or record.get("paint_keys") != paint_key_digest(body["keys"])
                or any(record.get(k) != body[k] for k in ("width", "height", "frames", "fps"))):
            raise ValueError("The Cloud receipt does not match these painted frames.")
        file = record["file"]
        if file["subfolder"] != "director_cloud/" + identity or file["filename"] != "director.mov":
            raise ValueError("Choose a saved Cloud Paint VFX master.")
    elif body["backend"] == "local":
        history = server.prompt_queue.get_history(identity).get(identity)
        if not history or not history["status"]["completed"] or not history["prompt"][3].get("zura_paint_vfx"):
            raise ValueError("The original Paint VFX job is no longer available in ComfyUI history.")
        control = history["prompt"][2]["control"]
        if (control["class_type"] != "ZuraPaintKeyframeVideo"
                or json.loads(control["inputs"]["keys"]) != body["keys"]
                or any(control["inputs"][k] != body[k] for k in ("width", "height", "frames"))):
            raise ValueError("The saved Paint VFX job does not match these keys.")
        file = history["outputs"]["save"]["images"][0]
        if file["subfolder"] != "zura/paint_vfx" or not re.fullmatch(r"result_[0-9]+_\.mov", file["filename"]):
            raise ValueError("Choose a saved Local Paint VFX master.")
    else:
        raise ValueError("Choose a Local or Cloud take.")
    if file["type"] != "output":
        raise ValueError("Use the saved Paint VFX master.")
    return Path(file["subfolder"]) / file["filename"]


def _inside(root, relative):
    if relative.is_absolute() or ".." in relative.parts:
        raise ValueError("Choose a Studio output.")
    path = root
    for part in relative.parts:
        path /= part
        if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
            raise ValueError("Linked Paint VFX outputs are unsupported.")
    if not path.resolve().is_relative_to(root):
        raise ValueError("Choose a Studio output.")
    return path


def _run(body, server, inputs, outputs, users):
    if type(body) is not dict or body.keys() != {
        "id", "backend", "width", "height", "frames", "fps", "keys", "sketches", "background", "colour"
    }:
        raise ValueError("Choose a saved Paint VFX take.")
    width, height, frames = (body[k] for k in ("width", "height", "frames"))
    paint._geometry(width, height, frames)
    if type(body["fps"]) is not int or body["fps"] not in paint.SUPPORTED_RATES:
        raise ValueError("Unsupported Paint VFX frame rate.")
    keys = body["keys"]
    if (type(keys) is not list or not 2 <= len(keys) <= paint.MAX_KEYS
            or type(body["sketches"]) is not dict or len(body["sketches"]) != len(keys)
            or any(type(k) is not dict or type(k.get("frame")) is not int
                   or not re.fullmatch("zura_paint_vfx/key_" + str(k["frame"]) + "_" + _ASSET + r"\.png", k["image"])
                   for k in keys)):
        raise ValueError("Choose the saved frames for this take.")
    master = _inside(outputs, _take(body, server, users))
    if not master.is_file() or master.stat().st_nlink != 1:
        raise ValueError("The original Paint VFX master is unavailable.")
    checked = paint._keys(width, height, frames, json.dumps(keys), inputs)
    sketches = [body["sketches"][str(frame)] for frame, _, _ in checked]
    guide = _guide(inputs, body["background"], sketches, checked, width, height, body["colour"])
    folder = Path("zura/paint_vfx/locked") / str(uuid4())
    target = _inside(outputs, folder)
    target.mkdir(parents=True, exist_ok=False)
    destination = target / "locked.mov"
    preview = finish(master, destination, body, guide, (paint._pixels(data, width, height) for _, _, data in checked))
    ref = {"type": "output", "subfolder": folder.as_posix()}
    return {"file": {**ref, "filename": destination.name, "preview": {**ref, "filename": preview.name},
                     "colour": {"encoding": "srgb_display", "sceneLinear": False},
                     "metadata": {"kind": "video", "width": width, "height": height, "frame_count": frames,
                                  "fps": body["fps"], "duration": frames / body["fps"]}}}


def register(server):
    from aiohttp import web
    from .director_cloud_routes import local_request
    import folder_paths

    running = set()

    @server.routes.post("/zura/studio/paint-vfx/lock-background")
    async def lock_background(request):
        local_request(request)
        if request.content_type != "application/json" or not 0 < (request.content_length or 0) <= 32768:
            raise web.HTTPBadRequest(text="Choose a saved Paint VFX take.")
        try:
            body = await request.json()
            if running:
                return web.json_response({"error": "Another background finish is running."}, status=409)
            roots = [Path(getter()).resolve() for getter in (folder_paths.get_input_directory,
                     folder_paths.get_output_directory, folder_paths.get_user_directory)]
            task = asyncio.create_task(asyncio.to_thread(_run, body, server, *roots))
            running.add(task)
            task.add_done_callback(running.discard)
            return web.json_response(await asyncio.shield(task))
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except (OSError, KeyError, TypeError, IndexError, AttributeError, subprocess.SubprocessError):
            return web.json_response({"error": "Check the saved take, paint layers and available disk space."}, status=400)
