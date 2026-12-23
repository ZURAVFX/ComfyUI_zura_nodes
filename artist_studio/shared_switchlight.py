"""Studio normals and relative depth passes. Only silent, reviewed frames go to the shared queue."""

import math
import re
import subprocess
from fractions import Fraction
from pathlib import Path

import av

from .hdr_prores import _ffmpeg
from .shared_frames import _integer

_CLIP = "prepared:switchlight.mkv"
_MIX = "local:switchlight_mix.wav"
_FORMATS = "mov,matroska,webm"


def _require(condition, message="Use the standard SwitchLight normals settings."):
    if not condition:
        raise ValueError(message)


def _selection(graph):
    _require(type(graph) is dict and graph.keys() == {"switchlight"})
    s = graph["switchlight"]
    fields = {"source", "width", "height", "fps", "start", "count", "seed"}
    _require(
        type(s) is dict
        and (
            s.keys() == fields
            or (
                s.keys() == fields | {"pass"}
                and s["pass"] == "depth"
                and s["seed"] == 42
            )
        )
    )
    _require(
        isinstance(s["source"], str)
        and re.fullmatch(
            r"genj_studio/[0-9a-f]{32}/reference\.(mp4|mov|mkv|webm)", s["source"]
        ),
        "Choose an uploaded Studio video.",
    )
    _require(_integer(s["seed"], 0, 2**53 - 1))
    _require(
        _integer(s["start"], 0, 2**31 - 1) and _integer(s["count"], 2, 200),
        "Select 2 to 200 frames from the source.",
    )
    _require(type(s["fps"]) in (int, float) and 1 <= s["fps"] <= 120)
    _require(
        all(_integer(s[k], 64, 4096) and s[k] % 2 == 0 for k in ("width", "height"))
        and s["width"] * s["height"] * s["count"] <= 448_000_000,
        "Use even dimensions up to 4096 pixels and shorten the selection to fit 448 million pixels.",
    )
    if s.get("pass") == "depth":
        _require(s["count"] <= 48, "Choose up to 48 frames for multiview depth.")
        _require(
            max(s["width"], s["height"]) <= 8 * min(s["width"], s["height"]),
            "Choose a clip with an aspect ratio up to 8:1 for multiview depth.",
        )
    return s


def switchlight_delivery(graph):
    s = _selection(graph)
    return {
        "frames": s["count"],
        "fps": s["fps"],
        "width": s["width"],
        "height": s["height"],
        "silent": True,
    }


def switchlight_media(graph, root):
    name = _selection(graph)["source"]
    path = Path(root).resolve() / name
    _require(
        path.resolve() == path
        and path.is_file()
        and not path.is_symlink()
        and path.stat().st_nlink == 1
        and 0 < path.stat().st_size <= 2 * 1024**3,
        "Re-add a regular Studio video up to 2 GB.",
    )
    return {name: path}


def switchlight_rate(graph, root):
    """Pin the original container clock from the same staged file used at review."""
    path = next(iter(switchlight_media(graph, root).values()))
    with path.open("rb") as file, av.open(
        file, options={"protocol_whitelist": "pipe", "format_whitelist": _FORMATS}
    ) as src:
        stream = src.streams.video[0]
        return str(stream.average_rate or stream.base_rate)


def _workflow(s):
    def node(kind, **inputs):
        return {"class_type": kind, "inputs": inputs}

    workflow = {
        "source": node(
            "VHS_LoadVideoFFmpeg",
            video=_CLIP,
            force_rate=0,
            custom_width=0,
            custom_height=0,
            frame_load_cap=s["count"],
            start_time=0,
            format="None",
        ),
        "normals": node(
            "NormalCrafterNode",
            images=["source", 0],
            seed=s["seed"],
            max_res_dimension=1024,
            window_size=14,
            time_step_size=10,
            decode_chunk_size=4,
            offload_pipe_to_cpu_on_finish=True,
            use_xformers="auto",
        ),
        "restore": node(
            "ImageScale",
            image=["normals", 0],
            upscale_method="lanczos",
            width=s["width"],
            height=s["height"],
            crop="disabled",
        ),
        "video": node(
            "CreateVideo",
            images=["restore", 0],
            fps=s["fps"],
            bit_depth=10,
            color_space="sRGB",
            chroma_subsampling="444",
            codec="none",
        ),
        "save": node(
            "SaveVideo",
            video=["video", 0],
            filename_prefix="zura/switchlight/normals",
            format="mov",
            **{"format.codec": "prores"},
        ),
    }

    if s.get("pass") == "depth":
        # Match Local's native multiview inference. DA3 handles its patch grid
        # internally and returns geometry at the original raster.
        workflow.pop("normals")
        workflow.pop("restore")
        workflow["depth_model"] = node(
            "LoadDA3Model",
            model_name="depth_anything_3_base.safetensors",
            weight_dtype="default",
        )
        workflow["depth"] = node(
            "DA3Inference",
            da3_model=["depth_model", 0],
            image=["source", 0],
            resolution=504,
            resize_method="upper_bound_resize",
            mode="multiview",
            **{"mode.ref_view_strategy": "saddle_balanced", "mode.pose_method": "cam_dec"},
        )
        # This is a relative video pass, with near pixels white. Per-frame
        # min/max uses every pixel and avoids V2's random percentile sampling.
        # Raw geometry can exceed 1.0 and would clip in the ProRes encoder.
        workflow["depth_render"] = node(
            "DA3Render",
            da3_geometry=["depth", 0],
            output="depth",
            **{"output.normalization": "min_max", "output.apply_sky_clip": False},
        )
        workflow["video"]["inputs"]["images"] = ["depth_render", 0]
        workflow["save"]["inputs"]["filename_prefix"] = "zura/passes/relative_depth"
    return workflow


def describe_switchlight(graph, root):
    media = switchlight_media(graph, root)
    return {
        "engine": "switchlight",
        "models": [
            "Depth Anything 3 Base"
            if graph["switchlight"].get("pass") == "depth"
            else "NormalCrafter"
        ],
        "nodeCount": 1,
        "mediaCount": 1,
        "nodes": [n["class_type"] for n in _workflow(graph["switchlight"]).values()],
        "bytes": sum(path.stat().st_size for path in media.values()),
    }


def _frames(path, dest, s):
    options = {"protocol_whitelist": "pipe", "format_whitelist": _FORMATS}
    with path.open("rb") as file, av.open(file, options=options) as src:
        _require(src.streams.video, "The uploaded clip has no video stream.")
        track = src.streams.video[0]
        rate = track.average_rate or track.base_rate
        _require(
            rate
            # A three-decimal UI display may round an NTSC rate. The
            # exact track clock, never that hint, drives the trim and output.
            and (math.isclose(float(rate), s["fps"], abs_tol=1e-6)
                 or round(float(rate), 3) == s["fps"])
            and (track.width, track.height) == (s["width"], s["height"]),
            "Reload the source to check resolution and frame rate.",
        )
        _require(
            track.codec_context.color_trc not in (8, 16, 18)
            and track.codec_context.color_primaries not in (9, 12),
            "Use an SDR viewing copy.",
        )
        origin = track.start_time or 0
        start, count = s["start"], s["count"]
        if start:
            src.seek(int(start / rate / track.time_base) + origin, stream=track)
        with av.open(str(dest), "w", format="matroska") as out:
            output = out.add_stream("ffv1", rate=rate)
            output.width, output.height, output.pix_fmt = (
                track.width,
                track.height,
                "bgr0",
            )
            written = 0
            for frame in src.decode(track):
                _require(
                    frame.pts is not None
                    and (frame.width, frame.height) == (s["width"], s["height"])
                    and not getattr(frame, "rotation", 0),
                    "Use an unrotated clip with constant dimensions.",
                )
                index = (frame.pts - origin) * track.time_base * rate
                if round(index) < start:
                    continue
                _require(
                    # Matroska can quantise PTS to milliseconds. Permit only
                    # one container tick, and never a displaced frame.
                    abs(index - start - written) <= min(track.time_base * rate, Fraction(1, 4)),
                    "Use a constant-frame-rate clip.",
                )
                clean = av.VideoFrame.from_ndarray(
                    frame.to_ndarray(format="rgb24"), format="rgb24"
                )
                for packet in output.encode(clean):
                    out.mux(packet)
                written += 1
                if written == count:
                    break
            _require(
                written == count,
                "The selected range extends past the last readable frame.",
            )
            for packet in output.encode():
                out.mux(packet)
        return bool(src.streams.audio), rate


def compile_switchlight(graph, root, workdir):
    s = _selection(graph)
    path = switchlight_media(graph, root)[s["source"]]
    folder = Path(workdir)
    folder.mkdir(parents=True, exist_ok=True)
    files = {_CLIP: folder / "switchlight.mkv"}
    try:
        has_audio, rate = _frames(path, files[_CLIP], s)
        if has_audio:
            # The local queue persists this WAV for delivery and recovery, never for upload.
            mix = folder / "switchlight_mix.wav"
            subprocess.run(
                [
                    _ffmpeg(),
                    "-nostdin",
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-format_whitelist",
                    _FORMATS,
                    "-ss",
                    f"{float(s['start'] / rate):.12f}",
                    "-i",
                    str(path),
                    "-map",
                    "0:a:0",
                    "-t",
                    f"{float(s['count'] / rate):.12f}",
                    "-map_metadata",
                    "-1",
                    "-c:a",
                    "pcm_s24le",
                    str(mix),
                ],
                check=True,
                timeout=180,
                capture_output=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            _require(
                mix.stat().st_size > 128,
                "No audio was decoded in the selected interval.",
            )
            files[_MIX] = mix
    except (OSError, subprocess.SubprocessError, av.error.FFmpegError) as exc:
        raise ValueError(
            "Could not prepare these frames. Check the source, FFmpeg and disk space."
        ) from exc
    return _workflow(dict(s, fps=float(rate))), files
