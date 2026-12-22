"""CPU-only bridge from the two Studio shot recipes to MiniMax H3."""
import base64
import io
import json
import math
import re
import shutil
import subprocess
import tempfile
import sys
from fractions import Fraction
from pathlib import Path

import av
from PIL import Image, ImageOps

from . import viewport_clock

RATIOS = ("21:9", "16:9", "4:3", "1:1", "3:4", "9:16")
MAX_BODY = 100 * 1024**2


def find_ffmpeg():
    # A macOS app launched from Finder may not inherit the shell's Homebrew PATH.
    executable = shutil.which("ffmpeg")
    if not executable and sys.platform == "darwin":
        executable = shutil.which("ffmpeg", path="/opt/homebrew/bin:/usr/local/bin")
    return executable


def ffmpeg(*args):
    executable = find_ffmpeg()
    if not executable:
        raise ValueError("Install FFmpeg on this workstation to prepare H3 cloud shots.")
    result = subprocess.run([executable, "-nostdin", "-v", "error", "-y", *map(str, args)],
                            capture_output=True, timeout=300)
    if result.returncode:
        raise ValueError("Could not process the H3 media. Check the clip range, format and available disk space.")


def local_input(path):
    # Do not let a playlist reference other local files or network sources.
    return ["-protocol_whitelist", "file", "-format_whitelist",
            "mov,matroska,webm,avi,wav,mp3,flac,ogg,aac", "-i", path]


def director_asset(clip, store):
    from .studio import check_asset
    import folder_paths
    asset = clip["asset"]
    if clip["kind"] == "video":
        saved = store.load(asset["id"])
        if saved.get("asset_kind") != "video" or saved["file"] != asset["file"]:
            raise ValueError("Upload the Director video again.")
        return check_asset(saved)
    root = Path(folder_paths.get_input_directory()).resolve()
    path = (root / asset["file"]).resolve(strict=True)
    if path.parent != root / "zura_director" or not path.is_file():
        raise ValueError("Use an image or audio file uploaded in Director.")
    if clip["kind"] == "audio" and path.suffix.lower() not in {".mp3", ".wav", ".flac", ".m4a", ".ogg"}:
        raise ValueError("Use WAV, MP3, FLAC, M4A or OGG for Director audio.")
    return path


def viewport_plan(project):
    from .studio import _viewport_project, check_asset, h3_viewport_direct, h3_render_rasters
    from .h3 import build_h3_viewport_graph
    c = project["config"]
    if not h3_viewport_direct(project) or c.get("workflow_mode") != "viewport" or c["engine"] != "h3":
        raise ValueError("Choose H3 and direct viewport generation for Cloud.")
    if ((project.get("source", {}).get("asset_kind") != "image" and c.get("h3_viewport_guide") != "reference")
            or c.get("custom_loras") or c.get("delivery_mode") == "enhanced1080"):
        raise ValueError("Cloud needs Flexible camera without local LoRAs or enhancement. Use local generation for these controls.")
    if c.get("ae_frame_contract") or c.get("viewport_keyframes") or c.get("viewport_character_pose") or c.get("viewport_pose_video"):
        raise ValueError("Use Local for frame contracts, keyframes or pose controls.")
    snapshot = _viewport_project(project)
    graph = build_h3_viewport_graph(snapshot)
    if "h3_finished_frame" in graph or "h3_locked_audio" in graph:
        raise ValueError("Use local generation for locked frame or audio guides.")
    native = graph["h3_references"]["inputs"]
    source = project["source"]
    still = source["asset_kind"] == "image"
    start = 0 if still or c["length_mode"] == "original" else c["start"]
    seconds = c["duration"] if still or c["length_mode"] != "original" else source["duration"]
    frames = max(1, math.ceil(seconds * 24 - 1e-6))
    clock = None
    if not still:
        clock = viewport_clock.selection(source, start, seconds, original=c["length_mode"] == "original")
        start = float(clock["first"] / Fraction(clock["rate"]))
        seconds = float(viewport_clock.duration(clock))
        frames = viewport_clock.provider_frames(clock)
    images = {a["file"]: a for a in [source, *snapshot["viewport_references"]]}
    refs = []
    for i in range(9):
        link = native.get(f"ref_images.ref_image_{i}")
        if link:
            # The native graph may pad a still to the local sampler grid.
            # Upload the verified original, then deliver at its unpadded size.
            if link[0] == "h3_layout_working":
                link = graph[link[0]]["inputs"]["image"]
            if graph[link[0]]["class_type"] != "LoadImage":
                raise ValueError("Use Local for generated image guides.")
            name = graph[link[0]]["inputs"]["image"]
            refs.append(("image", check_asset(images[name]), 0, 0))
    if still:
        size = graph.get("h3_layout_restore", {}).get("inputs", native)
        width, height = size["width"], size["height"]
    else:
        _, size = h3_render_rasters(project, c["resolution"])
        width, height = size["width"], size["height"]
        refs.append(("video", check_asset(source), start, seconds))
    if "h3_original_clip" in graph:
        refs.append(("video", check_asset(project["viewport_footage"]), 0,
                     graph["h3_original_clip"]["inputs"]["duration_seconds"]))
    track = None
    if "h3_selected_audio" in graph:
        selected = {"reference": project.get("audio"), "footage": project.get("viewport_footage"),
                    "viewport": source}[c["viewport_audio"]]
        offset = graph.get("h3_audio_window", {}).get("inputs", {}).get("start_index", 0)
        if selected is source:
            offset = start
        track = (check_asset(selected), offset)
        if selected.get("duration") and selected["duration"] - offset < seconds - .001:
            raise ValueError("The selected soundtrack is shorter than this shot. Choose a longer track or Generate audio.")
    elif "h3_generated_audio" not in graph:
        raise ValueError("Choose a soundtrack or Generate audio before using Cloud.")
    return dict(prompt=native["prompt"], seed=c["seed"], width=width, height=height, frames=frames,
                fps=24, refs=refs, track=track, high=c["resolution"] > 1280, clock=clock)


def director_plan(config, store):
    if config.get("engine") != "h3" or config.get("startFrame", 0) != 0:
        raise ValueError("Only MiniMax H3 Director supports Cloud.")
    fps, frames = config["fps"], config["frames"]
    if fps not in (12, 15, 24, 25, 30, 48, 50, 60) or not isinstance(frames, int) or not 1 <= frames <= 15 * fps:
        raise ValueError("Choose a Director timeline up to 15 seconds.")
    width, height = config.get("outputWidth") or config["width"], config.get("outputHeight") or config["height"]
    lines = [config["prompt"].strip()]
    if not lines[0]:
        raise ValueError("Describe the shot before generating.")
    refs, track = [], None
    clips = config["clips"]
    if len(clips) > 128:
        raise ValueError("Simplify the timeline before using Cloud.")
    for clip in sorted(clips, key=lambda item: item["startFrame"]):
        kind = clip["kind"]
        first, end, trim = clip["startFrame"], clip["endFrame"], clip.get("trimStart", 0)
        if not all(isinstance(n, int) for n in (first, end, trim)) or not 0 <= first < end <= frames or trim < 0:
            raise ValueError("A Director cue is outside the shot.")
        if clip.get("useOriginal") or clip.get("strength", 1) != 1:
            raise ValueError("Use local Director for Keep original or custom guide strengths.")
        if kind == "prompt":
            continue  # The native recipe already resolved overlapping prompt cues.
        if kind not in ("image", "video", "audio"):
            raise ValueError("Unsupported Director cue.")
        path = director_asset(clip, store)
        if kind == "audio":
            if track or first or end != frames:
                raise ValueError("Use one full-length soundtrack for Cloud or render this audio edit locally.")
            track = (path, trim / fps)
        index = 1 + sum(ref[0] == kind for ref in refs)
        refs.append((kind, path, trim / fps, (end - first) / fps))
        lines.append(f"{first/fps:.3f}–{end/fps:.3f}s: follow @{kind.title()}{index} for "
                     + {"image": "composition and appearance.", "video": "motion and framing.",
                        "audio": "speech, sound and timing."}[kind])
    for segment in config["directions"]:
        if segment["prompt"]:
            lines.append(f'{segment["start"]/fps:.3f}–{min(frames,segment["start"]+segment["length"])/fps:.3f}s: {segment["prompt"]}')
    return dict(prompt="\n".join(lines), seed=config["seed"], width=width, height=height, frames=frames,
                fps=fps, refs=refs, track=track, high=max(width, height) > 1408)


def media_bytes(kind, path, start, seconds, *, clock=None):
    if kind == "image":
        with Image.open(path, formats=("JPEG", "PNG", "WEBP")) as image:
            if image.width * image.height > 64_000_000 or not .4 <= image.width / image.height <= 2.5:
                raise ValueError("Use a reference image up to 64 MP with an aspect ratio between 2:5 and 5:2.")
            image = ImageOps.exif_transpose(image).convert("RGB")
            image.thumbnail((2560, 2560), Image.Resampling.LANCZOS)
            if min(image.size) < 256:
                raise ValueError("Use images at least 256 pixels on each side.")
            data = io.BytesIO()
            image.save(data, "JPEG", quality=96, subsampling=0)
            return "image/jpeg", data.getvalue()
    with tempfile.TemporaryDirectory() as tmp:
        video = kind == "video"
        target = Path(tmp) / ("clip.mp4" if video else "clip.mp3")
        options = (["-map", "0:v:0", "-an", "-vf",
                    "fps=24,scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p"]
                   if video else ["-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-b:a", "192k"])
        if clock:
            viewport_clock.verify_clock(path, clock, selected=True)
            count = viewport_clock.provider_frames(clock)
            filters = viewport_clock.guide_filters(clock, count)
            options[4] = ",".join([*filters, options[4].removeprefix("fps=24,")])
            ffmpeg(*local_input(path), "-map_metadata", "-1", "-map_chapters", "-1", *options,
                   "-r", 24, "-fps_mode", "cfr", "-frames:v", count, target)
            viewport_clock.verify_clock(target, {"rate": "24", "count": count})
        else:
            ffmpeg("-ss", start, *local_input(path), "-t", seconds, "-map_metadata", "-1", *options, target)
        with av.open(str(target)) as container:
            if not container.duration or container.duration / av.time_base < seconds - .08:
                raise ValueError("A reference ends before its selected range. Shorten the clip.")
        if target.stat().st_size > MAX_BODY * .75:
            raise ValueError("Shorten the reference clip for Comfy Router.")
        return ("video/mp4" if video else "audio/mpeg"), target.read_bytes()


def prepare(plan):
    width, height = plan["width"], plan["height"]
    if not all(isinstance(n, int) and 16 <= n <= 4096 for n in (width, height)) or width * height > 8_400_000:
        raise ValueError("Choose a smaller H3 canvas.")
    seconds = plan["frames"] / plan["fps"]
    if not 0 < seconds <= 15:
        raise ValueError("Cloud supports up to 15 seconds. Trim this shot or use local generation.")
    if type(plan.get("seed")) is not int or not 0 <= plan["seed"] < 2**32:
        raise ValueError("Choose a seed between 0 and 4294967295 for Comfy Credits.")
    if not plan["prompt"].strip():
        raise ValueError("Describe your shot before checking a price.")
    for kind, limit in (("video", 3), ("image", 9), ("audio", 1)):
        durations = [ref[3] for ref in plan["refs"] if ref[0] == kind]
        if len(durations) > limit or (kind != "image" and (sum(durations) > 15 + 1e-6 or any(t < 1.8 for t in durations))):
            raise ValueError(f"H3 accepts up to {limit} {kind} references. Video and audio clips need 1.8–15 seconds, at most 15 seconds total per type.")
    def distance(ratio):
        x, y = map(int, ratio.split(":"))
        return abs(math.log((width / height) / (x / y)))
    ratio = min(RATIOS, key=distance)
    if distance(ratio) > .10:
        raise ValueError("Choose a canvas closer to a supported H3 aspect ratio or use local generation.")
    prompt = re.sub(r"<(Picture|Video|Audio) (\d+)>",
                    lambda m: "@" + ("Image" if m[1] == "Picture" else m[1]) + m[2], plan["prompt"])
    content = [{"type": "text", "text": prompt}]
    body = {"content": content, "duration": max(4, math.ceil(seconds)), "ratio": ratio,
            "resolution": "2K" if plan["high"] else "768P", "seed": plan["seed"]}
    size = 0
    clock = plan.get("clock")
    for kind, path, start, duration in plan["refs"]:
        if kind == "video" and clock:
            mime, data = media_bytes(kind, path, start, duration, clock=clock)
            clock = None  # Only the primary viewport owns the output timeline.
        else:
            mime, data = media_bytes(kind, path, start, duration)
        size += len(data)
        if size > MAX_BODY * .75:
            raise ValueError("Reduce the references to fit Comfy Router's 100 MiB request limit.")
        url = "data:" + mime + ";base64," + base64.b64encode(data).decode("ascii")
        key = kind + "_url"
        content.append({"type": key, "role": "reference_" + kind, key: {"url": url}})
    payload = json.dumps(body, separators=(",", ":")).encode()
    if len(payload) > MAX_BODY:
        raise ValueError("Shot exceeds Comfy Router's 100 MiB request limit.")
    return payload, {k: v for k, v in body.items() if k != "content"}


def deliver(source, plan, identity, root):
    from .hdr_prores import make_sdr_preview
    folder = "zura/h3_cloud"
    directory = Path(root) / folder
    if not directory.resolve().is_relative_to(Path(root).resolve()):
        raise ValueError("Choose a local Studio output directory for this shot.")
    directory.mkdir(parents=True, exist_ok=True)
    master = directory / f"h3_{identity}.mov"
    fps, frames = plan["fps"], plan["frames"]
    width, height = plan["width"], plan["height"]
    if plan.get("clock"):
        with tempfile.TemporaryDirectory(dir=directory) as tmp:
            candidate = Path(tmp) / master.name
            viewport_clock.encode(source, candidate, plan["clock"], frames, width, height,
                                  plan["track"], generated=not plan["track"])
            browser = make_sdr_preview(candidate, executable=find_ffmpeg())
            viewport_clock.verify_clock(browser, plan["clock"])
            preview = directory / browser.name
            candidate.replace(master)
            browser.replace(preview)
        return {"filename": master.name, "type": "output", "subfolder": folder,
                "preview": {"filename": preview.name, "type": "output", "subfolder": folder}}
    audio = []
    if plan["track"]:
        path, offset = plan["track"]
        audio = ["-ss", offset, *local_input(path)]
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        candidate = Path(tmp) / master.name
        ffmpeg(*local_input(source), *audio, "-map", "0:v:0", "-map", "1:a:0" if audio else "0:a:0?",
               "-vf", f"fps={fps},scale={width}:{height}:flags=lanczos,setsar=1",
               "-t", frames / fps, "-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuv444p10le",
               "-c:a", "pcm_s24le", "-map_metadata", "-1", candidate)
        with av.open(str(candidate)) as result:
            if result.streams.video[0].frames != frames:
                raise ValueError("Cloud returned a shorter video than the requested timeline.")
            if not result.streams.audio:
                raise ValueError("This result has no soundtrack. Check the shot in Comfy before retrying.")
        candidate.replace(master)
    preview = make_sdr_preview(master, executable=find_ffmpeg())
    def ref(path):
        return {"filename": path.name, "type": "output", "subfolder": folder}
    return {**ref(master), "preview": ref(preview)}
