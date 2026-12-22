"""Prepare an LTX Video Layout to Render shot and restore its soundtrack locally."""
import base64
import io
import json
import math
from pathlib import Path
import re
import tempfile
from fractions import Fraction

import av
from PIL import Image, ImageOps

from . import h3_cloud_media as media
from . import viewport_clock
from .ltx25 import resolve_finished_frame

FPS = 24
MAX_URI = 15_000_000
DEFAULT_PROMPT = "Render the layout in the look of the reference."


def _asset(value, kind):
    if not isinstance(value, dict) or value.get("asset_kind") != kind:
        raise ValueError("Choose an uploaded viewport video and a finished first-frame image.")
    if value.get("native_hdr") is not None or value.get("native_hdr_video") is not None:
        raise ValueError("Use Local to preserve HDR media.")
    return value


def _seconds(value):
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
        raise ValueError("Choose a valid clip range.")
    return value


def viewport_plan(project):
    from .studio import check_asset

    c = project["config"]
    if c.get("workflow_mode") != "viewport" or c.get("engine") != "local" or project.get("look_mode") != "ready":
        raise ValueError("Choose LTX Viewport to Render and add a finished first frame.")
    if (c.get("ltx_output", "sdr") != "sdr" or c.get("delivery_mode", "native") != "native"
            or c.get("edit_area", "scene") != "scene" or c.get("viewport_audio", "auto") != "auto"
            or any(c.get(k) for k in ("ae_frame_contract", "viewport_character_pose", "viewport_pose_video",
                                     "viewport_footage_id", "audio_id", "custom_loras", "lip_sync", "mask_video"))
            or any(project.get(k) for k in ("references", "audio", "viewport_pose_asset", "viewport_footage",
                                            "selection_mask"))):
        raise ValueError("Use Local for extra footage, references, pose, masks, audio overrides, HDR or custom guides.")
    source = _asset(project.get("source"), "video")
    look = _asset(project.get("starting_asset"), "image")
    if project.get("character") and project["character"].get("id") != look.get("id"):
        raise ValueError("Use Local for additional references.")
    opening = project.get("opening_input") or {}
    if opening.get("sha") and opening["sha"] != look.get("sha"):
        raise ValueError("The finished image changed. Review the current first frame again.")
    if opening.get("native_hdr") is not None:
        raise ValueError("Use Local to preserve HDR media.")
    duration = _seconds(source.get("duration"))
    if c.get("length_mode") == "original":
        start, seconds = 0, duration
    elif c.get("length_mode") == "custom":
        start = _seconds(c.get("start", 0))
        seconds = min(duration - start, _seconds(c.get("duration")))
    else:
        raise ValueError("Choose original length or a custom range for the viewport.")
    clock = viewport_clock.selection(source, start, seconds, original=c.get("length_mode") == "original")
    frames = viewport_clock.provider_frames(clock)
    start = float(clock["first"] / Fraction(clock["rate"]))
    if not 2 <= frames <= 360:
        raise ValueError("Choose a viewport selection of 2 to 360 frames at 24 fps.")
    if resolve_finished_frame(c, frames) != 0:
        raise ValueError("Place the finished image at frame 1 for LTX Cloud.")
    edge = c.get("resolution")
    if type(edge) is not int or edge not in (1280, 1920):
        raise ValueError("Choose 720p or 1080p for LTX Cloud.")
    w, h = source.get("width"), source.get("height")
    if not all(type(n) is int and n > 0 for n in (w, h)):
        raise ValueError("Reimport the viewport to verify its dimensions.")
    width, height = [2 * round(n * edge / max(w, h) / 2) for n in (w, h)]
    if min(width, height) < 512:
        raise ValueError("LTX Cloud needs at least 512 pixels on the short side. Choose 1080p or use Local.")
    prompt = c.get("prompt", "")
    if not isinstance(prompt, str) or len(prompt.strip()) > 5000:
        raise ValueError("Use up to 5,000 characters for the LTX prompt.")
    keyframes = project.get("viewport_keyframes", [])
    if not isinstance(keyframes, list) or len(keyframes) > 3:
        raise ValueError("LTX Cloud supports up to three extra keyframes.")
    refs = [{"asset": look, "frame": 0}]
    used = {0}
    for item in keyframes:
        index = resolve_finished_frame({"finished_frame_position": "frame",
                                        "finished_frame_number": item["frame"]}, frames)
        if index in used:
            raise ValueError("Choose a different frame for each still, including the first frame.")
        used.add(index)
        refs.append({"asset": _asset(item["asset"], "image"), "frame": index})
    if c.get("viewport_keyframes", []) != [{"asset_id": r["asset"]["id"], "frame": r["frame"] + 1}
                                           for r in refs[1:]]:
        raise ValueError("The keyframes changed. Review this shot again.")
    check_asset(source)
    for ref in refs:
        check_asset(ref["asset"])
    return {"source": source, "start": start, "seconds": seconds, "frames": frames, "clock": clock,
            "fps": FPS, "width": width, "height": height, "prompt": prompt.strip() or DEFAULT_PROMPT,
            "refs": refs, "track": (source, start) if source.get("has_audio") else None}


def _uri(mime, data):
    uri = f"data:{mime};base64," + base64.b64encode(data).decode("ascii")
    if len(uri) > MAX_URI:
        raise ValueError("A reference exceeds the LTX Cloud size limit. Shorten the shot or reduce the resolution.")
    return uri


def _image(path, plan, index):
    with Image.open(path, formats=("JPEG", "PNG", "WEBP")) as image:
        if image.width * image.height > 64_000_000 or getattr(image, "n_frames", 1) != 1:
            raise ValueError("Choose a single finished image up to 64 MP.")
        if ("A" in image.getbands() or "transparency" in image.info) and image.convert("RGBA").getchannel("A").getextrema()[0] < 255:
            raise ValueError("Flatten transparent areas in the finished image first, or use Local.")
        rgb = ImageOps.exif_transpose(image).convert("RGB")
        if index and abs(rgb.width / rgb.height / (plan["width"] / plan["height"]) - 1) > .01:
            raise ValueError(f"Match the aspect ratio at frame {index + 1} to the viewport within 1%.")
        rgb.thumbnail((1920, 1920), Image.Resampling.LANCZOS)
        # Re-encode pixels only. Never forward EXIF, filenames, ICC profiles or comments.
        rgb.info.clear()
        data = io.BytesIO()
        rgb.save(data, "PNG")
    return _uri("image/png", data.getvalue())


def _verify_video(path, plan, *, master=False):
    with av.open(str(path), options={"protocol_whitelist": "file", "format_whitelist": "mov,matroska,webm"}) as movie:
        if len(movie.streams.video) != 1:
            raise ValueError("Expected one LTX video stream.")
        video = movie.streams.video[0]
        if ((video.width, video.height) != (plan["width"], plan["height"])
                or video.average_rate != (Fraction(plan["clock"]["rate"]) if master else FPS)
                or video.frames != (plan["clock"]["count"] if master else plan["frames"])):
            raise ValueError("The LTX video size, rate or frame count does not match the selected shot.")
        if master and bool(movie.streams.audio) != bool(plan["track"]):
            raise ValueError("Could not restore the selected LTX soundtrack.")


def prepare(plan):
    from .studio import check_asset

    w, h = plan["width"], plan["height"]
    body = {"prompt": plan["prompt"]}
    for ref in plan["refs"]:
        index = ref["frame"]
        uri = _image(check_asset(ref["asset"]), plan, index)
        if not index:
            body["look_uri"] = uri
        else:
            body.setdefault("keyframes", []).append({"image_uri": uri, "time": index / FPS, "strength": 1.0})
    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp) / "layout.mp4"
        path = check_asset(plan["source"])
        viewport_clock.verify_clock(path, plan["clock"], selected=True)
        filters = viewport_clock.guide_filters(plan["clock"], plan["frames"])
        media.ffmpeg(*media.local_input(path),
                     "-map", "0:v:0", "-an", "-map_metadata", "-1", "-map_chapters", "-1",
                     "-vf", ",".join([*filters, f"scale={w}:{h}:flags=lanczos,setsar=1"]),
                     "-r", FPS, "-fps_mode", "cfr",
                     "-frames:v", plan["frames"], "-c:v", "libx264", "-pix_fmt", "yuv420p",
                     "-preset", "veryfast", "-crf", "18", target)
        _verify_video(target, plan)
        if target.stat().st_size > MAX_URI * 3 // 4:
            raise ValueError("The layout is too large for LTX Cloud. Shorten the clip or choose 720p.")
        body["video_uri"] = _uri("video/mp4", target.read_bytes())
    divisor = math.gcd(w, h)
    return json.dumps(body, separators=(",", ":")).encode(), {
        "resolution": f"{w}×{h}", "ratio": f"{w // divisor}:{h // divisor}", "duration": plan["frames"] / FPS}


def deliver(source, plan, identity, root):
    from .hdr_prores import make_sdr_preview
    from .studio import check_asset

    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", identity):
        raise ValueError("Invalid LTX job identity.")
    folder = "zura/ltx_layout_cloud"
    destination = Path(root) / folder
    if not destination.resolve().is_relative_to(Path(root).resolve()):
        raise ValueError("Choose a local Studio output directory for this shot.")
    destination.mkdir(parents=True, exist_ok=True)
    master = destination / f"ltx_{identity}.mov"
    _verify_video(source, plan)
    track = None
    if plan["track"]:
        asset, offset = plan["track"]
        track = (check_asset(asset), offset)
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        candidate = Path(tmp) / master.name
        viewport_clock.encode(source, candidate, plan["clock"], plan["frames"], plan["width"], plan["height"],
                              track, layout=True)
        _verify_video(candidate, plan, master=True)
        browser = make_sdr_preview(candidate, executable=media.find_ffmpeg())
        viewport_clock.verify_clock(browser, plan["clock"])
        preview = destination / browser.name
        candidate.replace(master)
        browser.replace(preview)

    def ref(path):
        return {"filename": path.name, "type": "output", "subfolder": folder}

    return {**ref(master), "preview": ref(preview)}
