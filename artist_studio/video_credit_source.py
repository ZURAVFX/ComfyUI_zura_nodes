"""Prepare only reviewed Studio frames for a hosted video node."""

import re
import tempfile
from fractions import Fraction
from io import BytesIO
from pathlib import Path

from ..paintout.media_access import LOCAL_VIDEO_INPUT
from .alpha_video import _check_cancelled, _pin, _run, _tool
from .alpha_video import probe_source as _probe_source


def probe_source(path):
    return _probe_source(path, input_args=LOCAL_VIDEO_INPUT)


def uploaded_video(asset_id):
    from .studio import Store, paintout_asset_path

    if not isinstance(asset_id, str) or not re.fullmatch("[0-9a-f]{32}", asset_id):
        raise ValueError("Choose a Studio-uploaded video.")
    path = paintout_asset_path(Store(), asset_id)
    if (
        path.parent.name != asset_id
        or path.stem != "reference"
        or path.resolve() != path
        or path.stat().st_nlink != 1
    ):
        raise ValueError("Add the original video to Studio again.")
    return path


def alpha_geometry(width, height, scale, count):
    # LTX hosted video requires even H.264 dimensions, not local latent padding.
    if type(scale) not in (float, int) or scale not in (0.25, 0.5, 0.75, 1):
        raise ValueError("Choose a supported alpha processing scale.")
    cw, ch = round(width * scale), round(height * scale)
    pw, ph = cw + cw % 2, ch + ch % 2
    short, long = sorted((pw, ph))
    if not (480 <= short <= 2160 and long <= 3840 and long * 9 <= short * 32):
        raise ValueError(
            "Use a processing size from 480p to 4K with an aspect ratio up to 32:9."
        )
    if count * pw * ph > 300_000_000:
        raise ValueError(
            "Shorten the clip or reduce processing resolution for local matte delivery."
        )
    return cw, ch, pw, ph


def encode_selection(path, output, info, start, count, *, audio=False, geometry=None, canvas=None, hold_frames=0):
    if (
        type(start) is not int
        or type(count) is not int
        or start < 0
        or count < 2
        or start + count > info["source_frames"]
    ):
        raise ValueError("Choose at least two frames inside the source clip.")
    rate = Fraction(info["fps_rational"])
    video = f"trim=start_frame={start}:end_frame={start + count},setpts=PTS-STARTPTS"
    if type(hold_frames) is not int or not 0 <= hold_frames <= 60 or (hold_frames and audio):
        raise ValueError("Use a short end hold on silent video only.")
    if hold_frames:
        # Pad after the trim. No frame beyond the approved range can be sent.
        video += f",tpad=stop_mode=clone:stop={hold_frames}"
    if geometry:
        cw, ch, pw, ph = geometry
        video += (
            f",scale={cw}:{ch}:flags=lanczos,pad={pw}:{ph}:0:0,"
            f"fillborders=right={pw - cw}:bottom={ph - ch}:mode=smear"
        )
    elif info["width"] % 2 or info["height"] % 2:
        raise ValueError("Use a clip with even dimensions for cloud rendering.")
    if canvas:
        w, h, x, y = canvas
        video += f",pad={w}:{h}:{x}:{y}:color=black"
    args = [
        _tool("ffmpeg"),
        "-v",
        "error",
        "-nostdin",
        "-noautorotate",
        *LOCAL_VIDEO_INPUT,
        "-i",
        str(path),
        "-map",
        "0:v:0",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-vf",
        video + ",setsar=1",
        "-r",
        str(rate),
        "-c:v",
        "libx264",
        "-crf",
        "12",
        "-pix_fmt",
        "yuv420p",
    ]
    if audio and info["has_audio"]:
        args += [
            "-map",
            "0:a:0",
            "-af",
            f"atrim=start={float(start / rate):.12f}:end={float((start + count) / rate):.12f},asetpts=PTS-STARTPTS",
            "-c:a",
            "aac",
            "-b:a",
            "256k",
        ]
    else:
        args += ["-an"]
    _run([*args, str(output)])
    encoded = probe_source(output)
    if (
        encoded["source_frames"] != count + hold_frames
        or not audio
        and encoded["has_audio"]
        or Fraction(encoded["fps_rational"]) != rate
    ):
        raise ValueError(
            "Could not isolate the selected clip at its original frame rate."
        )


class ZuraVideoCreditSource:
    CATEGORY = "Zura Studio/video"
    FUNCTION = "prepare"
    RETURN_TYPES = ("VIDEO", "ZURA_CREDIT_SELECTION")

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "asset_id": ("STRING", {}),
                "start_frame": ("INT", {"min": 0}),
                "frame_count": ("INT", {"min": 2, "max": 2401}),
                "operation": (["alpha", "upscale"],),
                "processing_scale": ("FLOAT", {"min": 0.25, "max": 1}),
            }
        }

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def prepare(self, asset_id, start_frame, frame_count, operation, processing_scale):
        from comfy_api.latest import InputImpl

        path = uploaded_video(asset_id)
        pin = _pin(path)
        info = probe_source(path)
        geometry = None
        if operation == "alpha":
            geometry = alpha_geometry(
                info["width"], info["height"], processing_scale, frame_count
            )
            if frame_count > 145 or frame_count / info["fps"] > 10:
                raise ValueError(
                    "Use at least 480 pixels on the short side and up to 145 frames or 10 seconds."
                )
            info.update(
                content_width=geometry[0],
                content_height=geometry[1],
                working_width=geometry[2],
                working_height=geometry[3],
            )
        elif operation != "upscale" or processing_scale != 1:
            raise ValueError("Choose an unscaled source for LTX Upscale.")
        with tempfile.TemporaryDirectory(prefix="zura-selected-") as folder:
            output = Path(folder) / "clip.mp4"
            encode_selection(
                path,
                output,
                info,
                start_frame,
                frame_count,
                audio=False,
                geometry=geometry,
            )
            if _pin(path) != pin or output.stat().st_size > 512 * 1024**2:
                raise ValueError(
                    "Check the source and select a smaller clip under 512 MB."
                )
            _check_cancelled()
            video = InputImpl.VideoFromFile(BytesIO(output.read_bytes()))
        return video, dict(
            info, start_frame=start_frame, frame_count=frame_count, source_pin=pin,
            asset_id=asset_id, operation=operation,
        )


class ZuraVideoCreditAlphaOutput:
    CATEGORY = "Zura Studio/video"
    FUNCTION = "save"
    OUTPUT_NODE = True
    RETURN_TYPES = ()

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {"video": ("VIDEO",), "selection": ("ZURA_CREDIT_SELECTION",)}
        }

    def save(self, video, selection):
        from .alpha_video import ZuraAlphaVideoOutput

        path = Path(selection["source_path"])
        parts = video.get_components()
        from .partner_media import source_frame_indices

        expected = selection["working_height"], selection["working_width"]
        if (
            tuple(parts.images.shape[1:3]) != expected
            or _pin(path) != selection["source_pin"]
        ):
            raise ValueError(
                "The cloud matte and source no longer match. Check the clip in Comfy history."
            )
        indices = source_frame_indices(selection["frame_count"], selection["fps_rational"],
                                       len(parts.images), parts.frame_rate)
        matte = parts.images if len(indices) == len(parts.images) else parts.images[indices]
        # A hosted matte has no local latent padding. Keep the same float, original-alpha,
        # source audio, preview, sequence and transparent MOV delivery as the local recipe.
        return ZuraAlphaVideoOutput()._deliver(
            matte,
            selection,
            path,
            "ZURA STUDIO/alpha/cloud",
            input_args=LOCAL_VIDEO_INPUT,
        )


class ZuraVideoCreditUpscaleOutput:
    """Deliver a higher-resolution raster on the exact original shot clock."""

    CATEGORY = "Zura Studio/video"
    FUNCTION = "save"
    OUTPUT_NODE = True
    RETURN_TYPES = ()

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"video": ("VIDEO",), "selection": ("ZURA_CREDIT_SELECTION",),
                             "format": (["mp4", "mov"],)}}

    def save(self, video, selection, format):
        import folder_paths
        from secrets import token_hex
        from .partner_media import _audio_trim, _conform_filters, _ff, _stream, _video, source_frame_indices
        from .hdr_prores import make_sdr_preview

        if selection.get("operation") != "upscale" or format not in ("mov", "mp4"):
            raise ValueError("Select a reviewed upscale clip and delivery format.")
        path = uploaded_video(selection["asset_id"])
        if _pin(path) != selection["source_pin"]:
            raise ValueError("Restore the original source before saving this result.")
        original = _video(path)
        rate = Fraction(original["fps_rational"])
        count, start = selection["frame_count"], selection["start_frame"]
        if not 0 <= start < start + count <= original["source_frames"] or count > 2401:
            raise ValueError("The reviewed range no longer matches the original source.")
        root = Path(folder_paths.get_output_directory()).resolve()
        folder = root / "ZURA STUDIO" / "upscale" / "cloud" / token_hex(16)
        if folder.resolve() != folder:
            raise ValueError("Choose a local Studio output directory.")
        folder.mkdir(parents=True)
        dest = folder / ("result." + format)
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            src = _stream(video, Path(tmp) / "provider.mp4")
            meta = _video(src)
            w, h = meta["width"], meta["height"]
            sw, sh = original["width"], original["height"]
            if w <= sw or h <= sh or abs(w * sh - h * sw) > 2 * max(sw, sh):
                raise ValueError("Cloud upscale changed the framing or did not increase resolution.")
            clock = Fraction(meta["fps_rational"])
            n = meta["source_frames"]
            source_frame_indices(count, rate, n, clock)
            filters = _conform_filters(count, rate, n, clock) + ["setsar=1"]
            args = [_tool("ffmpeg"), "-v", "error", "-nostdin", "-filter_threads", "2",
                    *LOCAL_VIDEO_INPUT, "-i", str(src)]
            if original["has_audio"]:
                args += [*LOCAL_VIDEO_INPUT, "-i", str(path), "-map", "1:a:0", "-af",
                         _audio_trim(original, start / rate, count / rate),
                         "-c:a", "pcm_s24le" if format == "mov" else "aac"]
            args += ["-map", "0:v:0", "-map_metadata", "-1", "-map_chapters", "-1",
                     "-video_track_timescale", str(rate.numerator)]
            if format == "mp4" and n == count and rate == clock and meta["codec"] in ("h264", "hevc"):
                # Preserve the existing compressed stream on an exact timing match.
                args += ["-c:v", "copy"]
            else:
                args += ["-r", str(rate), "-vf", ",".join(filters), "-fps_mode", "cfr", "-threads:v", "4"]
                args += (["-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuv444p10le"]
                         if format == "mov" else ["-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p"])
            candidate = Path(tmp) / dest.name
            _ff([*args, "-movflags", "+faststart", str(candidate)], timeout=1800)
            out = _video(candidate)
            if (out["source_frames"] != count or Fraction(out["fps_rational"]) != rate
                    or out["has_audio"] != original["has_audio"] or _pin(path) != selection["source_pin"]):
                raise ValueError("The upscale result did not retain the source timing and audio.")
            candidate.replace(dest)

        def ref(p):
            return {"type": "output", "filename": p.name, "subfolder": folder.relative_to(root).as_posix()}

        file = ref(dest)
        if format == "mov":
            file["preview"] = ref(make_sdr_preview(dest))
        return {"ui": {"images": [file], "animated": [True]}, "result": ()}
