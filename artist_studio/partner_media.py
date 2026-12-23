"""Local media boundary and streaming ProRes delivery for reviewed partner recipes."""

import asyncio
import hashlib
import json
import math
import re
import shutil
import subprocess
from collections import OrderedDict
from fractions import Fraction
from io import BytesIO
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from time import monotonic

from aiohttp import web
from PIL import Image, ImageOps

from ..paintout.media_access import LOCAL_VIDEO_INPUT, VIDEO_EXTENSIONS, resolve_media
from .alpha_video import _check_cancelled, _tool
from .cadence import _audio_trim, _conform_filters, source_frame_indices
from .director_cloud_routes import local_request
from .video_credit_source import encode_selection

_BASE = "/zura/studio/partner"
_FOLDERS = {"genj_studio", "switch_x_inputs", "zura_partner"}
_MODES = ["restore", "hdr", "provider", "silent"]
_IMAGES = {".jpg", ".jpeg", ".png", ".webp"}
_CATEGORY = "Zura Studio/video"


def _path(file, kind):
    import folder_paths

    if (
        not isinstance(file, str)
        or not 1 <= len(file) <= 4096
        or any(ord(c) < 32 for c in file)
        or kind not in ("image", "video")
    ):
        raise ValueError("Choose an image or video in Studio.")
    path = Path(file)
    if ".." in path.parts or file.startswith(("//", chr(92) * 2)):
        raise ValueError("Choose a local file without traversal or network paths.")
    if not path.is_absolute():
        parts = file.split("/")
        if (
            len(parts) < 2
            or parts[0] not in _FOLDERS
            or chr(92) in file
            or ":" in file
            or any(part in ("", ".", "..") or part.endswith((" ", ".")) for part in parts)
        ):
            raise ValueError("Add the media to Studio again.")
        path = Path(folder_paths.get_input_directory()).resolve() / path
    if path.suffix.lower() not in (_IMAGES if kind == "image" else VIDEO_EXTENSIONS):
        raise ValueError("Use an SDR PNG, JPEG, WebP or supported video.")
    real = resolve_media(path)
    if real != path or not real.is_file() or real.stat().st_nlink != 1:
        raise ValueError("Links and file aliases cannot be used. Choose the original.")
    if not 0 < real.stat().st_size <= (128 * 1024**2 if kind == "image" else 16 * 1024**3):
        raise ValueError("Choose an image up to 128 MB or a video up to 16 GB.")
    return real


def _digest(path):
    stamp = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(2**20), b""):
            stamp.update(block)
    return stamp.hexdigest()


def _check(file, kind, sha256):
    path = _path(file, kind)
    if not isinstance(sha256, str) or not re.fullmatch("[a-f0-9]{64}", sha256) or _digest(path) != sha256:
        raise ValueError("The selected media changed. Review the original file again.")
    return path


def _ff(command, timeout=300):
    try:
        result = subprocess.run(
            command,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            check=False,
            timeout=timeout,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired as exc:
        raise ValueError("Media processing timed out. Try a shorter clip.") from exc
    if result.returncode:
        raise ValueError("FFmpeg could not process this clip. Check the media and free disk space.")
    return result.stdout


def _video(path, hdr=False):
    raw = _ff([_tool("ffprobe"), "-v", "error", *LOCAL_VIDEO_INPUT, "-show_streams", "-of", "json", str(path)])
    streams = json.loads(raw).get("streams", [])
    tracks = [s for s in streams if s.get("codec_type") == "video"]
    if len(tracks) != 1 or tracks[0].get("disposition", {}).get("attached_pic"):
        raise ValueError("Choose a clip with a single video track.")
    v = tracks[0]
    rotations = [v.get("tags", {}).get("rotate", 0), *(d.get("rotation", 0) for d in v.get("side_data_list", []))]
    if any(float(r) % 360 for r in rotations):
        raise ValueError("Bake the rotation into the video before importing.")
    w, h = v["width"], v["height"]
    if min(w, h) < 1 or max(w, h) > 8192 or w * h > 36_000_000:
        raise ValueError("Use a video up to 8192 pixels per side and 36 MP.")
    transfer, primaries = v.get("color_transfer"), v.get("color_primaries")
    if hdr:
        if (
            transfer != "arib-std-b67"
            or primaries != "bt2020"
            or v.get("color_space") not in ("bt2020nc", "bt2020c")
            or not re.search("(10|12|16)(le|be)$", v.get("pix_fmt", ""))
        ):
            raise ValueError("The provider did not return a tagged 10-bit or higher BT.2020 HLG master.")
    elif transfer in ("smpte2084", "arib-std-b67", "linear") or primaries in ("bt2020", "smpte432"):
        raise ValueError("Choose an SDR source for this operation.")
    try:
        rate = Fraction(v.get("avg_frame_rate", "0/1"))
        nominal = Fraction(v.get("r_frame_rate", "0/1"))
    except (ZeroDivisionError, ValueError) as exc:
        raise ValueError("Choose a constant-frame-rate video.") from exc
    if not 1 <= rate <= 120 or abs(rate - nominal) > 0.02:
        raise ValueError("Choose a constant source rate between 1 and 120 fps.")
    count = v.get("nb_frames")
    if count in ("", None, "N/A"):
        raw = _ff(
            [
                _tool("ffprobe"),
                "-v",
                "error",
                *LOCAL_VIDEO_INPUT,
                "-select_streams",
                "v:0",
                "-count_frames",
                "-show_entries",
                "stream=nb_read_frames",
                "-of",
                "json",
                str(path),
            ]
        )
        count = json.loads(raw)["streams"][0].get("nb_read_frames")
    if not str(count).isdigit() or int(count) < 1:
        raise ValueError("The source has no readable video frames.")
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    return {
        "codec": v.get("codec_name"),
        "width": w,
        "height": h,
        "source_frames": int(count),
        "fps": float(rate),
        "fps_rational": str(rate),
        "has_audio": audio is not None,
        "audio_rate": int(audio["sample_rate"]) if audio else None,
        "audio_offset": (
            Fraction(audio.get("start_time", "0")) - Fraction(v.get("start_time", "0")) if audio else None
        ),
    }


def _image(path):
    with Image.open(path, formats=("PNG", "JPEG", "WEBP")) as source:
        if (
            source.width * source.height > 36_000_000
            or max(source.size) > 8192
            or getattr(source, "n_frames", 1) != 1
            or source.mode not in ("RGB", "RGBA", "L", "LA", "P")
            or source.info.get("cICP")
            or source.info.get("mp")
        ):
            raise ValueError("Use a single SDR still, converted to standard sRGB without a custom profile.")
        pixels = ImageOps.exif_transpose(source).convert("RGB")
        if source.info.get("icc_profile"):
            from PIL import ImageCms

            try:
                profile = ImageCms.getOpenProfile(BytesIO(source.info["icc_profile"]))
                if "srgb" not in ImageCms.getProfileDescription(profile).lower():
                    raise ValueError("Convert the reference image to standard sRGB.")
                pixels = ImageCms.profileToProfile(
                    pixels, profile, ImageCms.createProfile("sRGB"), outputMode="RGB"
                )
            except (ImageCms.PyCMSError, OSError) as exc:
                raise ValueError("Check the reference colour profile or convert the still to sRGB.") from exc
        return pixels


def probe(file, kind, *, playback=False):
    path = _path(file, kind)
    sha = _digest(path)
    if kind == "image":
        width, height = _image(path).size
        return {"width": width, "height": height, "sha256": sha}
    info = _video(path)
    return {
        "width": info["width"],
        "height": info["height"],
        "sha256": sha,
        "frames": info["source_frames"],
        "fps": info["fps"],
        "hasAudio": info["has_audio"],
        **(
            {
                "proxy": info["codec"] not in ("h264", "vp8", "vp9", "av1")
                or path.suffix.lower() not in (".mp4", ".webm")
            }
            if playback
            else {}
        ),
    }


def register(routes):
    tickets = OrderedDict()

    @routes.post(_BASE + "/probe")
    async def inspect(request):
        local_request(request)
        if (
            request.content_type != "application/json"
            or not request.content_length
            or request.content_length > 32768
        ):
            raise web.HTTPBadRequest(text="Send a file and media kind.")
        try:
            data = await request.json()
            if not isinstance(data, dict) or set(data) != {"file", "kind"}:
                raise ValueError("Choose an image or video in Studio.")
            result = await asyncio.to_thread(probe, playback=True, **data)
            path = _path(**data)
            token = token_hex(24)
            if len(tickets) >= 128:
                tickets.popitem(last=False)
            tickets[token] = (
                monotonic() + 3600,
                data,
                result.pop("proxy", False),
                path.stat().st_mtime_ns,
                path.stat().st_size,
            )
            return web.json_response(
                {**result, "name": path.name, "preview_url": _BASE + "/preview/" + token},
                headers={"Cache-Control": "no-store"},
            )
        except (ValueError, OSError, TypeError, Image.DecompressionBombError) as exc:
            message = str(exc) if type(exc) is ValueError else "The selected media could not be read."
            return web.json_response({"error": message}, status=400)

    @routes.get(_BASE + "/preview/{token}")
    async def preview(request):
        local_request(request)
        try:
            expiry, data, proxy, modified, size = tickets[request.match_info["token"]]
            path = _path(**data)
            if monotonic() > expiry or (path.stat().st_mtime_ns, path.stat().st_size) != (modified, size):
                raise ValueError()
        except (KeyError, ValueError, OSError) as exc:
            raise web.HTTPNotFound() from exc
        if proxy:
            from ..paintout.browser import _playback_file

            try:
                path = await _playback_file(path)
            except (OSError, subprocess.SubprocessError) as exc:
                raise web.HTTPUnprocessableEntity(text="Could not prepare an SDR playback copy.") from exc
        return web.FileResponse(path, headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


def _recast_canvas(width, height):
    """Put off-ratio footage on a standard canvas without cropping the source."""
    if width % 2 or height % 2:
        raise ValueError("Use even dimensions for Recast.")
    choices = []
    for a, b in ((1, 1), (4, 3), (3, 4), (16, 9), (9, 16)):
        units = 2 * max(math.ceil(width / (2 * a)), math.ceil(height / (2 * b)))
        w, h = a * units, b * units
        if max(w, h) <= 8192 and w * h <= 36_000_000:
            choices.append((w * h, w, h))
    if not choices:
        raise ValueError("Choose a smaller source for Recast.")
    _, w, h = min(choices)
    return w, h, 2 * ((w - width) // 4), 2 * ((h - height) // 4)


def _face_fix_hold(hold, count, rate):
    # HitPaw can reject sub-second tasks. Bind the reviewed hold to the
    # original file clock and never extend the actual source selection.
    if (
        type(hold) is not int or not 1 <= hold <= 60
        or count * 2 < rate or count + hold != math.ceil(rate)
    ):
        raise ValueError("Review the short Face Fix clip and its end hold again.")


class ZuraPartnerClip:
    CATEGORY = _CATEGORY
    RETURN_TYPES = ("VIDEO", "ZURA_PARTNER_SELECTION")
    FUNCTION = "prepare"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "file": ("STRING", {}),
                "sha256": ("STRING", {}),
                "start_frame": ("INT", {"min": 0}),
                "frame_count": ("INT", {"min": 2, "max": 7200}),
                "include_audio": ("BOOLEAN", {"default": False}),
            },
            "optional": {
                "recast": ("BOOLEAN", {"default": False}),
                "magi": ("BOOLEAN", {"default": False}),
                "face_fix_hold": ("INT", {"default": 0, "min": 0, "max": 60}),
                "protect_face_plate": ("BOOLEAN", {"default": False}),
            },
        }

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def prepare(self, file, sha256, start_frame, frame_count, include_audio, recast=False, magi=False,
                face_fix_hold=0, protect_face_plate=False):
        from comfy_api.latest import InputImpl

        path = _check(file, "video", sha256)
        info = _video(path)
        if (
            type(include_audio) is not bool
            or type(frame_count) is not int
            or frame_count > 60 * Fraction(info["fps_rational"])
        ):
            raise ValueError("Select at most 60 seconds of footage.")
        if type(face_fix_hold) is not int or (face_fix_hold and (include_audio or recast or magi)):
            raise ValueError("Use the end hold only for silent Face Fix inputs.")
        if face_fix_hold:
            _face_fix_hold(face_fix_hold, frame_count, Fraction(info["fps_rational"]))
        if type(protect_face_plate) is not bool or (protect_face_plate and (include_audio or recast or magi)):
            raise ValueError("Plate protection requires a silent Face Fix selection.")
        if protect_face_plate:
            # This node is upstream of HitPaw. Do not pass a VIDEO to a paid
            # operation until the complete original selection has been tracked.
            try:
                from .face_plate import track_source
                track = track_source(path, info, start_frame, frame_count)
            except Exception as exc:
                raise ValueError("Face Fix could not verify one small frontal face. Check the detector and "
                                 "shot or turn off Protect surrounding plate. Nothing was sent to HitPaw.") from exc
        with TemporaryDirectory(prefix="zura-partner-") as folder:
            output = Path(folder) / "selected.mp4"
            canvas = _recast_canvas(info["width"], info["height"]) if recast else None
            encode_selection(path, output, info, start_frame, frame_count, audio=include_audio,
                             canvas=canvas, hold_frames=face_fix_hold)
            _check(file, "video", sha256)
            if output.stat().st_size > 512 * 1024**2:
                raise ValueError("Select a shorter clip under 512 MB.")
            _check_cancelled()
            selection = dict(file=file, sha256=sha256, start_frame=start_frame, frame_count=frame_count)
            if face_fix_hold:
                selection["face_fix_hold"] = face_fix_hold
            if protect_face_plate:
                selection["face_plate_track"] = track
            if recast:
                selection["recast"] = True
                if magi:
                    selection["magi"] = True
            return InputImpl.VideoFromFile(BytesIO(output.read_bytes())), selection


class ZuraPartnerStill:
    CATEGORY = _CATEGORY
    RETURN_TYPES = ("IMAGE", "ZURA_PARTNER_SELECTION")
    FUNCTION = "prepare"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "file": ("STRING", {}),
                "sha256": ("STRING", {}),
                "frame": ("INT", {"min": -1, "default": -1}),
            }
        }

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def prepare(self, file, sha256, frame):
        import numpy as np
        import torch

        if type(frame) is not int or frame < -1:
            raise ValueError("Choose a single source frame.")
        kind = "image" if frame == -1 else "video"
        path = _check(file, kind, sha256)
        if frame == -1:
            pixels = np.array(_image(path))
        else:
            info = _video(path)
            if frame >= info["source_frames"]:
                raise ValueError("Choose a frame inside the video.")
            raw = _ff(
                [
                    _tool("ffmpeg"),
                    "-nostdin",
                    "-v",
                    "error",
                    *LOCAL_VIDEO_INPUT,
                    "-i",
                    str(path),
                    "-vf",
                    f"trim=start_frame={frame}:end_frame={frame + 1}",
                    "-frames:v",
                    "1",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "rgb24",
                    "pipe:1",
                ]
            )
            pixels = np.frombuffer(raw, dtype="uint8").reshape(info["height"], info["width"], 3).copy()
        _check(file, kind, sha256)
        # Camera animates one video frame, but must still inherit its exact source clock.
        selection = None if frame == -1 else dict(file=file, sha256=sha256, start_frame=frame, frame_count=0)
        return torch.from_numpy(pixels).float().unsqueeze(0) / 255, selection


def _stream(video, dest):
    data = video.get_stream_source()
    if isinstance(data, (str, Path)):
        path = Path(data)
        if not path.is_absolute() or not path.is_file() or path.resolve() != path or path.stat().st_nlink != 1:
            raise ValueError("The provider video is unavailable.")
        return path
    if not isinstance(data, BytesIO) or not 0 < data.getbuffer().nbytes <= 4 * 1024**3:
        raise ValueError("Expected a file-backed provider video up to 4 GB.")
    with dest.open("xb") as stream:
        stream.write(data.getbuffer())
    return dest


def _selection(selection, mode, target_seconds):
    if not isinstance(selection, dict):
        raise ValueError("Connect the original Studio video selection.")
    path = _check(selection.get("file"), "video", selection.get("sha256"))
    source = _video(path)
    start, count = selection.get("start_frame"), selection.get("frame_count")
    rate = Fraction(source["fps_rational"])
    if (
        type(start) is not int
        or type(count) is not int
        or not 0 <= start < source["source_frames"]
        or count < 0
        or count == 1
        or start + count > source["source_frames"]
        or count > 60 * rate
        or type(target_seconds) not in (float, int)
        or not math.isfinite(target_seconds)
        or (mode == "provider" and not 1 <= target_seconds <= 15)
        or (mode != "provider" and (count < 2 or target_seconds != 0))
    ):
        raise ValueError("Review the original trim, frame rate and requested duration.")
    # A Camera still contributes no original frames. Extend adds to the reviewed trim.
    count += round(Fraction(str(target_seconds)) * rate)
    return path, source, start, count


def _encode(src, original, movie, preview, mode, selection=None, keep_provider_size=False, target_seconds=0):
    hdr = mode == "hdr"
    info = _video(src, hdr)
    provider_rate = rate = Fraction(info["fps_rational"])
    count = info["source_frames"]
    width, height = info["width"], info["height"]
    if count / rate > (75 if mode == "provider" else 60) + (1 / rate if selection else 0):
        raise ValueError("Provider footage exceeds the selected duration limit.")
    audio_index = None
    audio_start = Fraction(0)
    cmd = [_tool("ffmpeg"), "-v", "error", "-nostdin", "-filter_threads", "2", *LOCAL_VIDEO_INPUT, "-i", str(src)]
    if selection is not None:
        original, source, start, count = _selection(selection, mode, target_seconds)
        rate = Fraction(source["fps_rational"])
        available = info["source_frames"]
        filters = []
        if "face_fix_hold" in selection:
            hold = selection["face_fix_hold"]
            _face_fix_hold(hold, count, rate)
            if (
                mode != "restore" or keep_provider_size or selection.get("recast") or selection.get("magi")
                or available not in (count, count + hold)
                or abs(provider_rate / rate - 1) > Fraction(1, 1000)
                or (width, height) != (source["width"], source["height"])
            ):
                raise ValueError("Face Fix changed the reviewed timing or framing. Check the original job.")
            if available == count + hold:
                # Exclude the entire hold before mapping. Nearest-neighbour
                # conform would otherwise substitute a held final frame.
                available = count
                filters.append(f"trim=end_frame={count}")
        # H3 Camera rounds the shot to 17k+5. Extend can append a tail on a
        # separate 17-frame grid. Never accelerate the original performance.
        requested = round(Fraction(selection["frame_count"], 1) * provider_rate /
                          rate + Fraction(str(target_seconds)) * provider_rate)
        prefix = round(selection["frame_count"] * provider_rate / rate)
        on_grid = (available - prefix) % 17 == 0 if prefix else (available - 5) % 17 == 0
        if (mode == "provider" and provider_rate == 24 and on_grid
                and 0 < available - requested < 17):
            available = requested
            filters.append(f"trim=end_frame={available}")
        if selection.get("magi") and provider_rate == 25:
            # MAGI-2 can return 5.2 s for a 5 s request. Keep the performance
            # at real speed and discard only the observed extra five frames.
            intended = round(count / rate) * 25
            if available == intended + 5 and abs(count - intended * rate / 25) <= Fraction(1, 2):
                available = intended
                filters.append(f"trim=end_frame={available}")
        source_frame_indices(count, rate, available, provider_rate)
        filters += _conform_filters(count, rate, available, provider_rate)
        if selection.get("recast"):
            sw, sh = source["width"], source["height"]
            cw, ch, x, y = _recast_canvas(sw, sh)
            if abs(width * ch - height * cw) > 2 * max(cw, ch):
                raise ValueError("Recast changed the requested canvas. Check framing before delivery.")
            if (width, height) != (cw, ch):
                filters.append(f"scale={cw}:{ch}:flags=lanczos+accurate_rnd")
            filters.append(f"crop={sw}:{sh}:{x}:{y}:exact=1")
            width, height = sw, sh
        elif not keep_provider_size and (width, height) != (source["width"], source["height"]):
            # Allow at most two pixels of codec alignment, never a different crop.
            if abs(width * source["height"] - height * source["width"]) > 2 * max(source["width"], source["height"]):
                raise ValueError("The cloud result changed the shot aspect ratio. Check the framing before delivery.")
            width, height = source["width"], source["height"]
            filters.append(f"scale={width}:{height}:flags=lanczos+accurate_rnd")
        filters.append("setsar=1")
        audio_start = start / rate
    duration = count / rate
    if mode in ("restore", "hdr") and original is not None:
        if selection is None:
            source = _video(original)
        if source["has_audio"]:
            cmd += [*LOCAL_VIDEO_INPUT, "-i", str(original)]
            audio_index = 1
    elif mode == "provider" and info["has_audio"]:
        audio_index = 0
        audio_start = Fraction(0)
    if selection is not None:
        cmd += ["-vf", ",".join(filters), "-r", str(rate)]
    cmd += [
        "-map",
        "0:v:0",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-c:v",
        "prores_ks",
        "-profile:v",
        "4",
        "-threads:v",
        "4",
        "-pix_fmt",
        "yuv444p10le",
        "-fps_mode",
        "cfr" if selection is not None else "passthrough",
        "-video_track_timescale",
        str(rate.numerator),
    ]
    if hdr:
        cmd += [
            "-color_primaries",
            "bt2020",
            "-colorspace",
            "bt2020nc",
            "-color_trc",
            "arib-std-b67",
            "-bsf:v",
            "prores_metadata=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc",
        ]
    else:
        cmd += ["-color_primaries", "bt709", "-colorspace", "bt709", "-color_trc", "bt709"]
    if audio_index is None:
        cmd += ["-an"]
    else:
        cmd += [
            "-map",
            f"{audio_index}:a:0",
            "-af",
            _audio_trim(source if audio_index else info, audio_start, duration),
            "-c:a",
            "pcm_s24le",
        ]
    _ff([*cmd, "-movflags", "+faststart+write_colr", str(movie)], timeout=1200)
    saved = _video(movie, hdr)
    expected = (width, height, count, str(rate), audio_index is not None)
    if tuple(saved[k] for k in ("width", "height", "source_frames", "fps_rational", "has_audio")) != expected:
        raise ValueError("The ProRes master did not retain the reviewed raster, frame clock or intended audio.")
    _check_cancelled()
    scale = "scale='min(960,iw)':'min(960,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
    if hdr:
        scale += (
            ",zscale=transfer=linear:npl=100,format=gbrpf32le,zscale=primaries=bt709,"
            "tonemap=tonemap=hable:desat=0,zscale=transfer=bt709:matrix=bt709:range=limited"
        )
    _ff(
        [
            _tool("ffmpeg"),
            "-v",
            "error",
            "-nostdin",
            "-filter_threads",
            "2",
            "-i",
            str(movie),
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-vf",
            scale + ",format=yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "19",
            "-threads:v",
            "4",
            "-color_primaries",
            "bt709",
            "-colorspace",
            "bt709",
            "-color_trc",
            "bt709",
            "-c:a",
            "aac",
            "-video_track_timescale",
            str(rate.numerator),
            "-movflags",
            "+faststart",
            str(preview),
        ]
    )
    viewing = _video(preview)
    if (viewing["fps_rational"], viewing["source_frames"]) != (str(rate), count):
        raise ValueError("The viewing copy does not match the master frame clock.")
    return {
        "source_fps": str(rate),
        "provider_fps": str(provider_rate),
        "source_frames": count,
        "provider_frames": info["source_frames"],
        "provider_width": info["width"],
        "provider_height": info["height"],
        "width": width,
        "height": height,
        "sampling": "one_to_one" if count == info["source_frames"] else (
            "trimmed_tail" if selection and count == available else "nearest"
        ),
    }


def _protected_face_delivery(src, work, selection, mode, keep_provider_size, target_seconds):
    from .face_plate import protect_video

    if mode != "restore" or keep_provider_size or selection.get("recast") or selection.get("magi"):
        raise ValueError("Use plate protection only for Face Fix.")
    original, source, _, count = _selection(selection, mode, target_seconds)
    if "face_fix_hold" in selection:
        _face_fix_hold(selection["face_fix_hold"], count, Fraction(source["fps_rational"]))
    offered = _video(src)
    protected = work / "protected.mkv"
    protect_video(original, src, protected, source, offered, selection)
    timing = _encode(protected, None, work / "result.mov", work / "preview.mp4", mode, selection)
    timing.update(provider_fps=offered["fps_rational"], provider_frames=offered["source_frames"],
                  sampling="trimmed_tail" if count < offered["source_frames"] else "one_to_one",
                  protected_face_plate=True)
    return timing


class ZuraPartnerDelivery:
    CATEGORY = _CATEGORY
    FUNCTION = "save"
    OUTPUT_NODE = True
    RETURN_TYPES = ("VIDEO",)

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {"video": ("VIDEO",), "mode": (_MODES,)},
            "optional": {
                "original": ("VIDEO",),
                "selection": ("ZURA_PARTNER_SELECTION",),
                "keep_provider_size": ("BOOLEAN", {"default": False}),
                "target_seconds": ("FLOAT", {"default": 0, "min": 0, "max": 15}),
            },
        }

    def save(self, video, mode, original=None, selection=None, keep_provider_size=False, target_seconds=0):
        import folder_paths
        from comfy_api.latest import InputImpl

        if mode not in _MODES:
            raise ValueError("Choose a partner delivery mode.")
        if type(keep_provider_size) is not bool or (selection is not None and original is not None):
            raise ValueError("Choose one original source for partner delivery.")
        if selection is None and (keep_provider_size or target_seconds):
            raise ValueError("Connect the original Studio video selection.")
        root = Path(folder_paths.get_output_directory()).resolve()
        folder = root / "zura_partner" / token_hex(16)
        if folder.resolve() != folder:
            raise ValueError("Choose a local output folder without links.")
        folder.mkdir(parents=True)
        subfolder = folder.relative_to(root).as_posix()
        raw = None
        with TemporaryDirectory(dir=folder) as tmp:
            work = Path(tmp)
            src = _stream(video, work / "provider.mp4")
            if isinstance(selection, dict) and "face_plate_track" in selection:
                # Preserve the paid original even if tracking data, timing, source
                # integrity or final encoding fails. Never label it as a master.
                if src != work / "provider.mp4":
                    shutil.copyfile(src, work / "provider.mp4")
                src = folder / "provider.mp4"
                (work / "provider.mp4").replace(src)
                raw = {"filename": src.name, "subfolder": subfolder, "type": "output"}
            try:
                if raw:
                    timing = _protected_face_delivery(src, work, selection, mode, keep_provider_size, target_seconds)
                else:
                    audio = (
                        _stream(original, work / "original.mp4")
                        if original is not None and mode in ("restore", "hdr")
                        else None
                    )
                    timing = _encode(
                        src, audio, work / "result.mov", work / "preview.mp4", mode,
                        selection, keep_provider_size, target_seconds,
                    )
                if selection is not None:
                    _check(selection["file"], "video", selection["sha256"])
                for name in ("result.mov", "preview.mp4"):
                    (work / name).replace(folder / name)
            except Exception:
                if not raw:
                    raise
                from comfy_execution.graph_utils import ExecutionBlocker
                return {"ui": {"zura_provider": [raw]}, "result": (ExecutionBlocker(None),)}
        ref = {
            "filename": "result.mov",
            "subfolder": subfolder,
            "type": "output",
            "timing": timing,
            "colour": {"encoding": "hlg_rec2020" if mode == "hdr" else "rec709_oetf", "sceneLinear": False},
            "preview": {"filename": "preview.mp4", "subfolder": subfolder, "type": "output"},
        }
        return {
            "ui": {"images": [ref], "animated": [True], **({"zura_provider": [raw]} if raw else {})},
            "result": (InputImpl.VideoFromFile(str(folder / "result.mov")),),
        }


PARTNER_NODES = {node.__name__: node for node in (ZuraPartnerClip, ZuraPartnerStill, ZuraPartnerDelivery)}
