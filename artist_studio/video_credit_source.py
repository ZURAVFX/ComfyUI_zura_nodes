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


def encode_selection(path, output, info, start, count, *, audio=False, geometry=None):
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
    if geometry:
        cw, ch, pw, ph = geometry
        video += (
            f",scale={cw}:{ch}:flags=lanczos,pad={pw}:{ph}:0:0,"
            f"fillborders=right={pw - cw}:bottom={ph - ch}:mode=smear"
        )
    elif info["width"] % 2 or info["height"] % 2:
        raise ValueError("Use a clip with even dimensions for cloud rendering.")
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
        encoded["source_frames"] != count
        or not audio
        and encoded["has_audio"]
        or abs(encoded["fps"] - info["fps"]) > 0.001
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
                audio=operation == "upscale",
                geometry=geometry,
            )
            if _pin(path) != pin or output.stat().st_size > 512 * 1024**2:
                raise ValueError(
                    "Check the source and select a smaller clip under 512 MB."
                )
            _check_cancelled()
            video = InputImpl.VideoFromFile(BytesIO(output.read_bytes()))
        return video, dict(
            info, start_frame=start_frame, frame_count=frame_count, source_pin=pin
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
        expected = (
            selection["frame_count"],
            selection["working_height"],
            selection["working_width"],
        )
        if (
            tuple(parts.images.shape[:3]) != expected
            or abs(float(parts.frame_rate) - selection["fps"]) > 0.001
            or _pin(path) != selection["source_pin"]
        ):
            raise ValueError(
                "The cloud matte and source no longer match. Check the clip in Comfy history."
            )
        # A hosted matte has no local latent padding. Keep the same float, original-alpha,
        # source audio, preview, sequence and transparent MOV delivery as the local recipe.
        return ZuraAlphaVideoOutput()._deliver(
            parts.images,
            selection,
            path,
            "ZURA STUDIO/alpha/cloud",
            input_args=LOCAL_VIDEO_INPUT,
        )
