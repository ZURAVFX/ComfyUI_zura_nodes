"""Stage the CPU-side media inputs for H3 Director's standard Comfy Cloud graph."""
import json
import sys
from pathlib import Path

import av
import numpy as np
from PIL import Image
from scipy.io import wavfile


def _director_module():
    from nodes import NODE_CLASS_MAPPINGS

    director = NODE_CLASS_MAPPINGS.get("MiniMaxH3DirectorCS")
    module = sys.modules.get(getattr(director, "__module__", ""))
    if not all(hasattr(module, name) for name in ("media", "plan", "refprep")):
        raise ValueError("Install the MiniMax H3 Director node pack locally to prepare this shot's media.")
    return module


def prepare_director_anchor(path: Path, dest: Path) -> Path:
    # The native timeline uses the first unrotated PIL frame and drops alpha.
    # Strip EXIF from this intermediate so the worker's LoadImage does the same.
    with Image.open(path) as source:
        rgb = source.convert("RGB")
        rgb.info.clear()
        rgb.save(dest, format="PNG")
    return dest


def _write_audio(audio, dest):
    if audio is None:
        raise ValueError("A Director audio cue is empty. Check its source and trim.")
    pcm = audio["waveform"][0].detach().cpu().numpy().T
    if pcm.ndim != 2 or not pcm.size or not np.isfinite(pcm).all():
        raise ValueError("Director could not prepare this audio cue.")
    # Packed, floating-point PCM preserves fractional samples and sums above 1.
    wavfile.write(dest, int(audio["sample_rate"]), np.ascontiguousarray(pcm, dtype=np.float32))
    return dest


def prepare_director_audio(inputs: dict, dest: Path) -> Path:
    """Render the same stereo mix that the local Director sends to the audio guide."""
    duration = inputs["duration_frames"]
    if type(duration) is not int or not 1 <= duration <= 362 or inputs["frame_rate"] != 24:
        raise ValueError("The H3 Director audio window is outside its supported range.")
    module = _director_module()
    # The native mixer skips unreadable tracks. Surface a bad source before the
    # workstation sends an unexpectedly silent soundtrack to a paid worker.
    timeline = json.loads(inputs["timeline_data"])
    for filename in dict.fromkeys(segment["audioFile"] for segment in timeline.get("audioSegments", [])):
        path = module.media.resolve_input_path(filename)
        if not path:
            raise ValueError("A Director audio source has been moved or deleted.")
        with av.open(path) as source:
            if not source.streams.audio or next(source.decode(audio=0), None) is None:
                raise ValueError("A Director audio cue doesn't contain readable sound.")
    mix = module.media.build_combined_audio(inputs["timeline_data"], inputs["start_frame"], duration,
                                          inputs["frame_rate"], override_audio=False)
    return _write_audio(mix, dest)


def prepare_director_reference_audio(seg: dict, fps: float, dest: Path) -> Path:
    """Crop an individual Ref2VA audio reference with the Director's native decoder."""
    return _write_audio(_director_module().media.load_audio_segment(seg, fps), dest)


def prepare_director_reference_video(seg: dict, planner_output: dict, dest: Path) -> Path:
    """Decode the source trim at H3's clock, then retain its native 17k+5 window."""
    director = _director_module()
    plan = director.plan
    fps, start = planner_output["fps"], planner_output["win_start"]
    end = start + planner_output["duration_frames"]
    offset = max(0, start - seg["start"]) if plan.overlaps(seg, start, end) else 0
    trim = seg.get("trimStart", 0) + offset
    seconds = min(plan.REF_VIDEO_MAX_SEC, (seg["length"] - offset) / fps)
    edge = int(seg.get("refSize") or plan.REF_VIDEO_SHORT_EDGE)
    frames = director.media.load_video_tensor(
        seg["videoFile"], trim / fps, seconds, max_short_edge=edge,
        max_pixels=int(edge * edge * plan.REF_VIDEO_ASPECT_BUDGET),
    )
    if len(frames) < 5:
        raise ValueError("An H3 motion reference needs at least five readable frames after trimming.")
    chunk = director.refprep.chunk_frames(planner_output["length"])
    count = director.refprep.grid_frames(len(frames), chunk)
    height, width = frames.shape[1:3]
    core = director.core()
    cw, ch = core.adapt_canvas(width, height)
    if width * height < cw * ch:
        grid = core.CANVAS_MULTIPLE
        cw = max(grid, round(width / grid) * grid)
        ch = max(grid, round(height / grid) * grid)
    # Core samples the reference at 2 fps for the text encoder. When Director's
    # extra Qwen resize would change that view, core alone cannot encode it faithfully.
    sampled = len(range(0, count, core.FPS // 2))
    if director.refprep.qwen_video_size(sampled, ch, cw) != (ch, cw):
        raise ValueError("Shorten the H3 motion reference or adjust its resolution so shared Cloud can match Director's reference encoding.")
    # FFV1 keeps all 16 RGB bits in transit. The worker's VHS loader reads RGBA64.
    with av.open(str(dest), mode="w", format="matroska") as container:
        stream = container.add_stream("ffv1", rate=24)
        stream.height, stream.width = frames.shape[1:3]
        stream.pix_fmt = "gbrp16le"
        for tensor in frames[:count]:
            pixels = tensor.detach().cpu().numpy()
            rgb = np.rint(np.clip(pixels, 0, 1) * 65535).astype(np.uint16)
            frame = av.VideoFrame.from_ndarray(np.ascontiguousarray(rgb), format="rgb48le")
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    return dest
