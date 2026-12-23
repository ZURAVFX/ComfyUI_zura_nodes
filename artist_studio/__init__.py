import hashlib
import json
import math
import re
import shutil
import subprocess
from fractions import Fraction
from pathlib import Path

import av
import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image

import folder_paths
from comfy_api.latest import InputImpl, Types


CATEGORY = "Zura/Artist Studio"


def ffmpeg(*args):
    executable = shutil.which("ffmpeg")
    if executable is None:
        import sys
        if sys.platform == "darwin" and __package__:
            from .h3_cloud_media import find_ffmpeg
            executable = find_ffmpeg()
    if executable is None:
        raise RuntimeError("Install FFmpeg and add it to PATH, then restart ComfyUI.")
    result = subprocess.run([executable, "-hide_banner", "-loglevel", "error", "-y", *map(str, args)], capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(result.stderr[-2000:])


def root():
    path = Path(folder_paths.get_output_directory()) / "genj"
    path.mkdir(parents=True, exist_ok=True)
    return path


def digest_file(path):
    if not globals().get("__package__"):
        # Standalone adapter consumers have no package context or shared cache.
        h = hashlib.sha256()
        with Path(path).open("rb") as stream:
            for block in iter(lambda: stream.read(8 * 1024 * 1024), b""):
                h.update(block)
        return h.hexdigest()
    from .file_cache import digest_file as cached_digest
    return cached_digest(path)


def source_path(video):
    value = video.get_stream_source()
    if isinstance(value, str):
        return Path(value)
    path = root() / "scratch" / (hashlib.sha256(value.getbuffer()).hexdigest() + ".mp4")
    path.parent.mkdir(exist_ok=True)
    if not path.exists():
        path.write_bytes(value.getbuffer())
    return path


def encode_frames(path, frames, fps=24):
    h, w = frames.shape[1:3]
    with av.open(str(path), "w") as container:
        stream = container.add_stream("libx264", rate=Fraction(str(fps)))
        stream.width, stream.height = w, h
        stream.pix_fmt = "yuv420p"
        stream.options = {"crf": "16", "preset": "fast"}
        for i, tensor in enumerate(frames):
            data = (tensor.detach().cpu().clamp(0, 1).numpy() * 255).round().astype(np.uint8)
            frame = av.VideoFrame.from_ndarray(data, format="rgb24")
            frame.pts, frame.time_base = i, 1 / Fraction(str(fps))
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)


def fit_audio(audio, seconds):
    """Native AUDIO, including a valid silence tensor for silent source videos."""
    if audio is None:
        audio = {"sample_rate": 48000, "waveform": torch.zeros(1, 2, round(seconds * 48000))}
    rate = int(audio["sample_rate"])
    waveform = audio["waveform"].detach().cpu().float()
    if rate <= 0 or waveform.ndim != 3 or waveform.shape[0] != 1 or not torch.isfinite(waveform).all():
        raise ValueError("Choose one valid reference audio track.")
    samples = round(seconds * rate)
    return {"sample_rate": rate, "waveform": F.pad(waveform[..., :samples],
            (0, max(0, samples - waveform.shape[-1])))}


def reference_audio(details, audio, start):
    rate = int(audio["sample_rate"])
    if not np.isfinite(start) or start < 0 or start * rate >= audio["waveform"].shape[-1]:
        raise ValueError("The audio start must be within the reference track.")
    selected = fit_audio({**audio, "waveform": audio["waveform"][..., round(start * rate):]}, details["duration"])
    key = hashlib.sha256(selected["waveform"].numpy().tobytes() + str(rate).encode()).hexdigest()
    path = root() / "reference_audio" / (key + ".wav")
    path.parent.mkdir(exist_ok=True)
    if not path.exists():
        raw = path.with_suffix(".f32")
        selected["waveform"][0].numpy().T.copy().tofile(raw)
        try:
            ffmpeg("-f", "f32le", "-ar", rate, "-ac", selected["waveform"].shape[1], "-i", raw,
                   "-c:a", "pcm_f32le", path)
        finally:
            raw.unlink(missing_ok=True)
    return selected, {**details, "audio_source": str(path), "audio_hash": digest_file(path),
                      "audio_mode": "reference", "has_audio": True}


class GenjApplyReferenceAudio:
    """Thin adapter; native LoadAudio stays visible and editable in graph view."""
    CATEGORY = CATEGORY
    FUNCTION = "apply"
    RETURN_TYPES = ("VIDEO", "GENJ_CLIP")
    RETURN_NAMES = ("video_with_reference_audio", "clip_details")

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"video": ("VIDEO",), "clip_details": ("GENJ_CLIP",),
                "audio_start_seconds": ("FLOAT", {"default": 0, "min": 0, "max": 86400, "step": .1})},
                "optional": {"audio": ("AUDIO",)}}

    def apply(self, video, clip_details, audio_start_seconds=0, audio=None):
        components = video.get_components()
        details = dict(clip_details)
        if audio is not None:
            audio, details = reference_audio(details, audio, audio_start_seconds)
        else:
            audio = fit_audio(components.audio, details["duration"])
        return InputImpl.VideoFromComponents(Types.VideoComponents(images=components.images,
            audio=audio, frame_rate=components.frame_rate)), details


def verify_review(review_id):
    if not re.fullmatch(r"shot_[a-f0-9]{16}", review_id):
        raise ValueError("Prepare and review the shot in Zura Studio before generating.")
    directory = root() / "reviews" / review_id
    manifest = json.loads((directory / "review.json").read_text(encoding="utf-8"))
    for name, expected in manifest["files"].items():
        if digest_file(directory / name) != expected:
            raise ValueError("This review has changed. Prepare the shot and inspect the new review.")
    if digest_file(manifest["clip"]["source"]) != manifest["clip"]["source_hash"]:
        raise ValueError("The original source changed. Prepare and review the shot again before generation.")
    if manifest["clip"].get("audio_source") and digest_file(manifest["clip"]["audio_source"]) != manifest["clip"]["audio_hash"]:
        raise ValueError("The reference audio changed. Prepare the shot again.")
    return directory, manifest


class GenjSelectClip:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "video": ("VIDEO",),
            "start_seconds": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 86400.0, "step": 0.1}),
            "duration_seconds": ("FLOAT", {"default": 4.0, "min": 0.1, "max": 150.0, "step": 0.1}),
            "long_edge": ("INT", {"default": 768, "min": 256, "max": 1920, "step": 64}),
        }, "optional": {"audio": ("AUDIO",), "audio_start_seconds": ("FLOAT", {"default": 0, "min": 0, "max": 86400, "step": .1}),
                        "use_original_length": ("BOOLEAN", {"default": False, "tooltip": "Use the whole source video from the beginning."}),
                        "round_up": ("BOOLEAN", {"default": False, "tooltip": "Hold the last frame when the selected interval ends between output frames."})}}

    RETURN_TYPES = ("VIDEO", "GENJ_CLIP", "STRING")
    RETURN_NAMES = ("selected_clip", "clip_details", "clip_summary")
    FUNCTION = "select"
    CATEGORY = CATEGORY

    def select(self, video, start_seconds, duration_seconds, long_edge, audio=None, audio_start_seconds=0, use_original_length=False, round_up=False):
        source = source_path(video)
        with av.open(str(source)) as c:
            stream = c.streams.video[0]
            available = float(stream.duration * stream.time_base) if stream.duration else float(c.duration / av.time_base)
            width, height = video.get_dimensions()
            has_audio = bool(c.streams.audio)
            audio_codec_name = c.streams.audio[0].codec_context.name if has_audio else None
        if use_original_length:
            start_seconds, duration_seconds = 0.0, available
        if start_seconds >= available:
            raise ValueError("The start time is beyond the end of this video.")
        selected_duration = min(duration_seconds, available - start_seconds)
        # A complete source need not end on a 24 fps boundary. Round up and
        # hold the final decoded frame so the end of the original isn't lost.
        frames = max(1, math.ceil(selected_duration * 24 - 1e-6) if use_original_length or round_up
                     else int(selected_duration * 24 + 1e-6))
        duration = frames / 24
        scale = min(1.0, long_edge / max(width, height))
        # SAM and review videos need even codec dimensions, not a diffusion
        # model's 64-pixel grid. At 512px that grid turned 16:9 into 2:1,
        # distorting the camera geometry before the opening look was created.
        w, h = max(2, round(width * scale / 2) * 2), max(2, round(height * scale / 2) * 2)
        details = {"source": str(source), "source_hash": digest_file(source), "start": start_seconds,
                   "duration": duration, "selected_duration": selected_duration, "frames": frames, "fps": 24, "width": w, "height": h,
                   "full_source": start_seconds == 0 and abs(duration - available) <= 1 / 24, "has_audio": has_audio}
        if audio is not None:
            _, details = reference_audio(details, audio, audio_start_seconds)
        # Include the selection algorithm version so previously cached files
        # with a missing final frame are never reused after this fix.
        key = hashlib.sha256((json.dumps(details, sort_keys=True) + "|selection-v4").encode()).hexdigest()[:16]
        path = root() / "clips" / (key + ".mp4")
        path.parent.mkdir(exist_ok=True)
        if not path.exists():
            # ProRes MOV commonly carries PCM, which is not reliably accepted
            # in our intermediate MP4 container. Preserve AAC when possible;
            # convert other source codecs to AAC for broad compatibility.
            audio_codec = ["-c:a", "copy"] if details["full_source"] and audio_codec_name == "aac" and audio is None else ["-c:a", "aac", "-b:a", "256k"]
            if selected_duration < duration - 1e-6:
                audio_codec = ["-c:a", "aac", "-b:a", "256k", "-af",
                               f"atrim=duration={selected_duration:.9f},asetpts=PTS-STARTPTS,apad"]
            second = (["-i", details["audio_source"]] if audio is not None else
                      [] if has_audio else ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"])
            ffmpeg("-ss", start_seconds, "-i", source, *second, "-t", duration, "-map", "0:v:0", "-map", "1:a:0" if second else "0:a:0",
                   # Some sources (notably 23.976 fps) end one frame short
                   # after seeking and resampling. Hold the last frame only
                   # when needed; -frames:v keeps the requested exact count.
                   "-vf", f"setpts=PTS-STARTPTS,fps=24,scale={w}:{h}:flags=lanczos,tpad=stop_mode=clone:stop=1", "-frames:v", frames,
                   "-c:v", "libx264", "-crf", 16, "-pix_fmt", "yuv420p", *audio_codec, "-movflags", "+faststart", path)
        # Never advertise a duration the prepared clip cannot actually supply.
        # MP4 stores the frame count in its video stream; decode as a fallback
        # if the container does not provide it.
        with av.open(str(path)) as prepared:
            prepared_stream = prepared.streams.video[0]
            actual_frames = prepared_stream.frames or sum(1 for _ in prepared.decode(video=0))
            if actual_frames != frames:
                raise ValueError(f"The selected clip produced {actual_frames} of {frames} requested frames. "
                                 "Try a slightly shorter selection or re-encode the source.")
        details["selected_path"] = str(path)
        return (InputImpl.VideoFromFile(str(path)), details, f"{duration:.3f}s from {start_seconds:.3f}s | {frames} frames | {w} x {h} | 24 fps")


class GenjChoosePerformer:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"masks": ("MASK",), "performer": ("INT", {"default": -1, "min": -1, "max": 63,
                "tooltip": "-1 selects the largest central detection. Otherwise use a zero-based detection index."})},
                "optional": {"position": (["auto", "centre", "left", "right"], {"default": "auto"})}}

    RETURN_TYPES = ("MASK", "STRING")
    RETURN_NAMES = ("initial_performer_mask", "selection")
    FUNCTION = "choose"
    CATEGORY = CATEGORY

    def choose(self, masks, performer, position="auto"):
        areas = masks.sum(dim=(-1, -2))
        valid = areas > 1
        if not bool(valid.any()):
            raise ValueError("No performer detected. Try 'person', lower the detection threshold, or select a clearer opening frame.")
        if performer == -1:
            h, w = masks.shape[-2:]
            ys = torch.arange(h, device=masks.device, dtype=masks.dtype)[None, :, None]
            xs = torch.arange(w, device=masks.device, dtype=masks.dtype)[None, None, :]
            cx = (masks * xs).sum((-1, -2)) / areas.clamp_min(1)
            cy = (masks * ys).sum((-1, -2)) / areas.clamp_min(1)
            distance = ((cx / w - 0.5) ** 2 + (cy / h - 0.5) ** 2)
            score = areas / (1 + 4 * distance)
            if position == "centre":
                score = -(cx / w - 0.5).abs()
            elif position == "left":
                score = -cx / w
            elif position == "right":
                score = cx / w
            score[~valid] = -float("inf")
            performer = int(score.argmax())
        if performer >= len(masks):
            raise ValueError(f"Detected {len(masks)} objects. Select an index from 0 to {len(masks) - 1}.")
        if performer < 0 or not bool(valid[performer]):
            raise ValueError("The selected detection is empty. Select a visible performer.")
        return (masks[performer:performer + 1], f"Tracking detection {performer} of {len(masks)}")


class GenjColourDepth:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"depth": ("IMAGE",)}}

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("coloured_depth",)
    FUNCTION = "colour"
    CATEGORY = CATEGORY

    def colour(self, depth):
        value = depth[..., :3].mean(-1)
        red = (1.5 - (4 * value - 3).abs()).clamp(0, 1)
        green = (1.5 - (4 * value - 2).abs()).clamp(0, 1)
        blue = (1.5 - (4 * value - 1).abs()).clamp(0, 1)
        return (torch.stack((red, green, blue), dim=-1),)


class GenjVoiceGuidance:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"original_audio": ("AUDIO",), "pitch_vocals": ("BOOLEAN", {"default": False}),
                             "semitones": ("FLOAT", {"default": 3.0, "min": -12.0, "max": 12.0, "step": 0.5})},
                "optional": {"isolated_vocals": ("AUDIO", {"lazy": True})}}

    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "pitch"
    CATEGORY = CATEGORY

    def check_lazy_status(self, original_audio, pitch_vocals, semitones, isolated_vocals=None):
        return ["isolated_vocals"] if pitch_vocals and isolated_vocals is None else []

    def pitch(self, original_audio, pitch_vocals, semitones, isolated_vocals=None):
        if not pitch_vocals:
            return (original_audio,)
        if isolated_vocals is None:
            raise ValueError("Connect isolated vocals before enabling Pitch Vocals. This keeps music out of the pitch shift.")
        rate = isolated_vocals["sample_rate"]
        waveform = isolated_vocals["waveform"][0].detach().cpu().float().numpy()
        scratch = root() / "scratch"
        scratch.mkdir(exist_ok=True)
        key = hashlib.sha256(waveform.tobytes() + str((rate, semitones)).encode()).hexdigest()[:16]
        raw, changed = scratch / (key + ".f32"), scratch / (key + "_pitched.f32")
        waveform.T.tofile(raw)
        ffmpeg("-f", "f32le", "-ar", rate, "-ac", waveform.shape[0], "-i", raw,
               "-af", f"rubberband=pitch={2 ** (semitones / 12)}", "-f", "f32le", changed)
        data = np.fromfile(changed, np.float32).reshape(-1, waveform.shape[0]).T.copy()
        length = round(original_audio["waveform"].shape[-1] * rate / original_audio["sample_rate"])
        data = np.pad(data[:, :length], ((0, 0), (0, max(0, length - data.shape[-1]))))
        return ({"waveform": torch.from_numpy(data).unsqueeze(0), "sample_rate": rate},)


class GenjSaveReview:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"clip_details": ("GENJ_CLIP",), "source_frames": ("IMAGE",),
                             "mask": ("MASK",), "guide_frames": ("IMAGE",), "guidance_audio": ("AUDIO",)},
                "optional": {"performer_mask": ("MASK",), "tracking_coverage": ("GENJ_TRACK_COVERAGE",)}}

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("shot_id",)
    FUNCTION = "save"
    CATEGORY = CATEGORY
    OUTPUT_NODE = True

    def save(self, clip_details, source_frames, mask, guide_frames, guidance_audio, performer_mask=None, tracking_coverage=None):
        count, h, w = source_frames.shape[:3]
        if tracking_coverage is not None:
            if not isinstance(tracking_coverage, dict) or tracking_coverage.get("frames") != count:
                raise ValueError("Tracking coverage must match every source frame.")
            clip_details = dict(clip_details, tracking_coverage=tracking_coverage)
        if len(mask) != count or len(guide_frames) != count:
            raise ValueError("Source, mask and guidance must have the same number of frames.")
        mask = F.interpolate(mask[:, None].float(), size=(h, w), mode="nearest")[:, 0]
        mask = (mask >= 0.5).float()
        if not bool(mask.any()):
            raise ValueError("The performer mask is empty. Repair it before generation.")
        genuine_mask_bits = None
        if performer_mask is not None:
            if (performer_mask.ndim != 3 or len(performer_mask) != count
                    or performer_mask.shape[1] <= 0 or performer_mask.shape[2] <= 0):
                raise ValueError("The genuine performer mask must have one 2D mask for every source frame.")
            if not bool(torch.isfinite(performer_mask).all()):
                raise ValueError("The genuine performer mask contains invalid values. Prepare the mask again.")
            genuine_mask_bits = (performer_mask.detach().float() >= 0.5).contiguous()
            if not bool(genuine_mask_bits.any()):
                raise ValueError("The genuine performer mask is empty. Repair it before generation.")
            performer_mask = F.interpolate(genuine_mask_bits[:, None].float(), size=(h, w), mode="nearest")[:, 0]
            performer_mask = (performer_mask >= 0.5).float()
            if not bool(performer_mask.any()):
                raise ValueError("The genuine performer mask is empty. Repair it before generation.")
        key = hashlib.sha256(json.dumps(clip_details, sort_keys=True).encode())
        for frames in (mask, guide_frames):
            for frame in frames:
                key.update(frame.detach().cpu().numpy().tobytes())
        # Keep the historical shot identity byte-for-byte when this optional
        # input is absent. Text-removal reviews bind the separately saved,
        # original binary genuine mask so it cannot be confused with another mask.
        if performer_mask is not None:
            key.update(b"genuine-performer-mask-v1")
            key.update(str(tuple(genuine_mask_bits.shape)).encode())
            for frame in genuine_mask_bits:
                key.update(frame.detach().cpu().numpy().tobytes())
        key.update(guidance_audio["waveform"].detach().cpu().numpy().tobytes())
        key.update(str(guidance_audio["sample_rate"]).encode())
        shot_id = "shot_" + key.hexdigest()[:16]
        directory = root() / "reviews" / shot_id
        directory.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(clip_details["selected_path"], directory / "source.mp4")
        encode_frames(directory / "mask.mp4", mask[..., None].repeat(1, 1, 1, 3))
        if performer_mask is not None:
            encode_frames(directory / "performer_mask.mp4", performer_mask[..., None].repeat(1, 1, 1, 3))
        guide_video = InputImpl.VideoFromComponents(Types.VideoComponents(images=guide_frames, audio=guidance_audio, frame_rate=Fraction(24)))
        guide_video.save_to(str(directory / "guide.mp4"))
        tint = torch.tensor([1.0, 0.35, 0.1], device=source_frames.device)
        overlay = source_frames * (1 - mask[..., None] * 0.5) + tint * mask[..., None] * 0.5
        encode_frames(directory / "mask_review.mp4", overlay)
        first = (source_frames[0].detach().cpu().clamp(0, 1).numpy() * 255).round().astype(np.uint8)
        Image.fromarray(first).save(directory / "opening_frame.png")
        filenames = ["source.mp4", "mask.mp4", "guide.mp4", "mask_review.mp4", "opening_frame.png"]
        if performer_mask is not None:
            filenames.append("performer_mask.mp4")
        files = {name: digest_file(directory / name) for name in filenames}
        manifest = {"shot_id": shot_id, "clip": clip_details, "files": files}
        (directory / "review.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        text = f"{shot_id}\nMask ready. Review the full mask and guidance previews in Zura Studio, then choose Use this mask. Zura Studio links this shot automatically."
        previews = [{"filename": name, "subfolder": f"genj/reviews/{shot_id}", "type": "output", "format": "video/mp4"}
                    for name in ["mask_review.mp4", "guide.mp4"]]
        return {"ui": {"text": [text], "gifs": previews}, "result": (shot_id,)}


class GenjLoadReviewedShot:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"shot_id": ("STRING", {"default": "", "multiline": False}),
                             "approved_shot_id": ("STRING", {"default": "", "multiline": False,
                             "tooltip": "Studio fills this automatically after review. Standalone graphs must use matching reviewed and approved IDs."})},
                "optional": {"render_long_edge": ("INT", {"default": 0, "min": 0, "max": 4096,
                    "tooltip": "0 uses the reviewed preview. Higher values reread the original footage and resize the approved mask."}),
                    "output_scale": ("INT", {"default": 1, "min": 1, "max": 2}),
                    "preview_seconds": ("FLOAT", {"default": 0, "min": 0, "max": 30}),
                    "preserve_source_timing": ("BOOLEAN", {"default": False,
                        "tooltip": "Reload original frames at their source rate. Enabled by Wan 2.1 Relight."}),
                    "model_fps": ("INT", {"default": 0, "min": 0, "max": 120,
                        "tooltip": "Reinterpret the same ordered source frames at this model rate. 0 retains the source clock."}),
                    "preserve_aspect": ("BOOLEAN", {"default": False,
                        "tooltip": "Keep source proportions before the downstream model resize."})}}

    RETURN_TYPES = ("VIDEO", "VIDEO", "VIDEO", "GENJ_CLIP", "VIDEO")
    RETURN_NAMES = ("source_clip", "performer_mask", "seedance_guide", "clip_details", "genuine_performer_mask")
    FUNCTION = "load"
    CATEGORY = CATEGORY

    @classmethod
    def IS_CHANGED(cls, shot_id, approved_shot_id, render_long_edge=0, output_scale=1, preview_seconds=0, preserve_aspect=False, preserve_source_timing=False, model_fps=0):
        if shot_id and shot_id == approved_shot_id:
            directory, manifest = verify_review(shot_id)
            source_hash = digest_file(manifest["clip"]["source"]) if render_long_edge else ""
            return digest_file(directory / "review.json") + source_hash + str((render_long_edge, output_scale, preview_seconds, preserve_aspect, preserve_source_timing, model_fps))
        return float("nan")

    def load(self, shot_id, approved_shot_id, render_long_edge=0, output_scale=1, preview_seconds=0, preserve_aspect=False, preserve_source_timing=False, model_fps=0):
        if not shot_id or shot_id != approved_shot_id:
            raise ValueError("Approve the reviewed mask in Zura Studio before generation. Standalone graphs require matching reviewed and approved shot IDs.")
        directory, manifest = verify_review(shot_id)
        details = {**manifest["clip"], "review_shot_id": shot_id}
        has_genuine_mask = "performer_mask.mp4" in manifest.get("files", {})
        genuine_mask = directory / ("performer_mask.mp4" if has_genuine_mask else "mask.mp4")
        if preserve_source_timing:
            from .source_timing import reload_review
            paths = reload_review(directory, details, render_long_edge, output_scale,
                                  preserve_aspect, preview_seconds, ffmpeg, model_fps)
            return tuple(value if index == 3 else InputImpl.VideoFromFile(str(value))
                         for index, value in enumerate(paths))
        if render_long_edge:
            source = Path(details["source"])
            if digest_file(source) != details["source_hash"]:
                raise ValueError("The original source changed after mask approval. Prepare the shot again.")
            if not 256 <= render_long_edge <= 4096:
                raise ValueError("Choose a render size between 256 and 4096 pixels.")
            with av.open(str(source)) as c:
                stream = c.streams.video[0]
                sw, sh = stream.width, stream.height
            scale = render_long_edge / max(sw, sh)
            if output_scale not in (1, 2):
                raise ValueError("Unsupported output scale.")
            grid = 2 if preserve_aspect else 64
            minimum = 2 if preserve_aspect else 64
            w, h = max(minimum, round(sw * scale / output_scale / grid) * grid), max(minimum, round(sh * scale / output_scale / grid) * grid)
            target_w, target_h = max(2, round(sw * scale / 2) * 2), max(2, round(sh * scale / 2) * 2)
            if preview_seconds:
                details["frames"] = min(details["frames"], max(1, int(preview_seconds * 24)))
                details["duration"] = details["frames"] / 24
                details["full_source"] = False
            # Version the cache when changing frame selection so older short
            # renders are not reused for a reviewed shot.
            cache = directory / f"render_audio_v3_{render_long_edge}_x{output_scale}_{details['frames']}f{'_aspect' if preserve_aspect else ''}"
            cache.mkdir(exist_ok=True)
            high_source, high_mask = cache / "source.mp4", cache / "mask.mp4"
            if not high_source.exists():
                # The reviewed clip already contains the selected reference or silence.
                # Reread full-resolution RGB, but preserve that exact audio selection.
                ffmpeg("-ss", details["start"], "-i", source, "-i", directory / "source.mp4",
                       "-t", details["duration"], "-map", "0:v:0", "-map", "1:a:0",
                       "-vf", f"setpts=PTS-STARTPTS,fps=24,scale={w}:{h}:flags=lanczos,tpad=stop_mode=clone:stop=1", "-frames:v", details["frames"],
                       "-c:v", "libx264", "-crf", 16, "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "256k", high_source)
            with av.open(str(high_source)) as prepared:
                stream = prepared.streams.video[0]
                actual_frames = stream.frames or sum(1 for _ in prepared.decode(video=0))
                if actual_frames != details["frames"]:
                    raise ValueError(f"The full-resolution source has {actual_frames} of {details['frames']} requested frames. Prepare the shot again or select a shorter section.")
            if not high_mask.exists():
                ffmpeg("-i", directory / "mask.mp4", "-vf", "fps=24",
                       "-frames:v", details["frames"], "-an", "-c:v", "libx264", "-crf", 0, "-pix_fmt", "yuv420p", high_mask)
            if preview_seconds:
                preview_mask = cache / "genuine_performer_mask.mp4"
                if not preview_mask.exists():
                    ffmpeg("-i", genuine_mask, "-vf", "fps=24", "-frames:v", details["frames"], "-an",
                           "-c:v", "libx264", "-crf", 0, "-pix_fmt", "yuv420p", preview_mask)
                genuine_mask = preview_mask
            details.update(width=w, height=h, export_width=target_w, export_height=target_h,
                           render_long_edge=render_long_edge, selected_path=str(high_source))
            guide = directory / "guide.mp4"
            if preview_seconds:
                guide = cache / "guide.mp4"
                if not guide.exists():
                    ffmpeg("-i", directory / "guide.mp4", "-t", details["duration"], "-frames:v", details["frames"],
                           "-c:v", "libx264", "-crf", 16, "-c:a", "aac", guide)
            return (InputImpl.VideoFromFile(str(high_source)), InputImpl.VideoFromFile(str(high_mask)),
                    InputImpl.VideoFromFile(str(guide)), details, InputImpl.VideoFromFile(str(genuine_mask)))
        return (*(InputImpl.VideoFromFile(str(directory / name)) for name in ["source.mp4", "mask.mp4", "guide.mp4"]),
                details, InputImpl.VideoFromFile(str(genuine_mask)))


class GenjLTXFramePad:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"video": ("VIDEO",)}}

    RETURN_TYPES = ("VIDEO",)
    FUNCTION = "pad"
    CATEGORY = CATEGORY

    def pad(self, video):
        components = video.get_components()
        images = components.images
        extra = (1 - len(images)) % 8
        if not extra and components.audio is not None:
            return (video,)
        if extra:
            images = torch.cat((images, images[-1:].expand(extra, -1, -1, -1)), dim=0)
        audio = fit_audio(components.audio, len(images) / float(components.frame_rate))
        return (InputImpl.VideoFromComponents(Types.VideoComponents(images=images, audio=audio, frame_rate=components.frame_rate)),)


def text_cache_path(cache_key):
    if not re.fullmatch(r"[a-f0-9]{64}", cache_key):
        raise ValueError("Invalid local prompt cache key.")
    directory = root() / "text_cache"
    directory.mkdir(exist_ok=True)
    return directory / (cache_key + ".pt")


class GenjSaveTextConditioning:
    """Thin tensor adapter. Text encoding remains in native CLIPTextEncode."""
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"positive": ("CONDITIONING",), "negative": ("CONDITIONING",),
                             "cache_key": ("STRING", {"default": ""})}}
    RETURN_TYPES = ("STRING",)
    FUNCTION = "save"
    CATEGORY = CATEGORY
    OUTPUT_NODE = True

    def save(self, positive, negative, cache_key):
        def cpu(value):
            if isinstance(value, torch.Tensor): return value.detach().cpu()
            if isinstance(value, dict): return {k: cpu(v) for k, v in value.items()}
            if isinstance(value, (list, tuple)): return [cpu(v) for v in value]
            if value is None or isinstance(value, (str, bool, int, float)): return value
            raise ValueError("The native encoder returned an unsupported cache value.")
        path = text_cache_path(cache_key)
        temporary = path.with_suffix(".tmp")
        torch.save({"positive": cpu(positive), "negative": cpu(negative)}, temporary)
        temporary.replace(path)
        return {"ui": {"text": ["Local video prompt ready."]}, "result": (cache_key,)}


class GenjLoadTextConditioning:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"cache_key": ("STRING", {"default": ""})}}
    RETURN_TYPES = ("CONDITIONING", "CONDITIONING")
    RETURN_NAMES = ("positive", "negative")
    FUNCTION = "load"
    CATEGORY = CATEGORY

    @classmethod
    def IS_CHANGED(cls, cache_key):
        return digest_file(text_cache_path(cache_key))

    def load(self, cache_key):
        # weights_only excludes arbitrary pickle code from this local tensor cache.
        data = torch.load(text_cache_path(cache_key), map_location="cpu", weights_only=True)
        return data["positive"], data["negative"]


class GenjApproveDraft:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"draft_task_id": ("STRING", {"default": ""}),
                             "accepted_draft_id": ("STRING", {"default": ""}), "clip_details": ("GENJ_CLIP",)}}

    RETURN_TYPES = ("STRING",)
    FUNCTION = "approve"
    CATEGORY = CATEGORY

    def approve(self, draft_task_id, accepted_draft_id, clip_details):
        if not draft_task_id.strip() or draft_task_id != accepted_draft_id:
            raise ValueError("Watch the draft first, then paste its task ID into both fields to authorise the separately billed 1080p final.")
        record = root() / "drafts" / (hashlib.sha256(draft_task_id.encode()).hexdigest() + ".json")
        if not record.exists() or json.loads(record.read_text(encoding="utf8"))["shot_id"] != clip_details["review_shot_id"]:
            raise ValueError("This draft does not belong to the approved shot. Use the source shot ID recorded when the draft completed.")
        return (draft_task_id,)


class GenjRecordDraft:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"draft_task_id": ("STRING", {"forceInput": True}), "clip_details": ("GENJ_CLIP",)}}

    RETURN_TYPES = ("STRING",)
    FUNCTION = "record"
    CATEGORY = CATEGORY
    OUTPUT_NODE = True

    def record(self, draft_task_id, clip_details):
        if not draft_task_id.strip():
            raise ValueError("Seedance did not return a draft task ID.")
        folder = root() / "drafts"
        folder.mkdir(exist_ok=True)
        record = {"draft_task_id": draft_task_id, "shot_id": clip_details["review_shot_id"]}
        path = folder / (hashlib.sha256(draft_task_id.encode()).hexdigest() + ".json")
        path.write_text(json.dumps(record, indent=2), encoding="utf8")
        return {"ui": {"text": [f"Draft task ID: {draft_task_id}\nSource shot: {record['shot_id']}\nInspect the draft before authorising a final render."]}, "result": (draft_task_id,)}


class GenjHoldImages:
    """Hold the last control image instead of padding model input with grey."""
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"images": ("IMAGE",), "length": ("INT", {"default": 81, "min": 1, "max": 10000})}}
    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "hold"
    CATEGORY = CATEGORY
    def hold(self, images, length):
        if not isinstance(images, torch.Tensor) or images.ndim != 4 or not len(images) or type(length) is not int or not 1 <= length <= 10000:
            raise ValueError("Choose a valid image sequence and target length.")
        if len(images) >= length:
            return (images[:length],)
        return (torch.cat((images, images[-1:].expand(length - len(images), -1, -1, -1)), dim=0),)


class GenjHoldToModelLength:
    """Extend a finished image batch to a model-supported length with its last frame."""
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"images": ("IMAGE",), "stride": ([4, 8, 17],)}, "optional": {"remainder": ("INT", {"default": 1, "min": 0, "max": 16})}}
    RETURN_TYPES = ("IMAGE", "INT")
    RETURN_NAMES = ("images", "frame_count")
    FUNCTION = "hold"
    CATEGORY = CATEGORY
    def hold(self, images, stride, remainder=1):
        if not isinstance(images, torch.Tensor) or images.ndim != 4 or not len(images) or stride not in (4, 8, 17) or not 0 <= remainder < stride:
            raise ValueError("Choose a valid image sequence and model frame stride.")
        target = len(images) + (remainder - len(images)) % stride
        return GenjHoldImages().hold(images, target)[0], target


class GenjPadAudioToFrames:
    """Keep a soundtrack aligned with a held final video frame."""
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"audio": ("AUDIO",), "frames": ("INT", {"default": 25, "min": 1}),
                             "fps": ("FLOAT", {"default": 24., "min": 1., "max": 120.})}}
    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "pad"
    CATEGORY = CATEGORY
    def pad(self, audio, frames, fps):
        if not isinstance(audio, dict) or not isinstance(audio.get("waveform"), torch.Tensor):
            raise ValueError("A valid soundtrack is required.")
        wave, rate = audio["waveform"], audio.get("sample_rate")
        if type(rate) is not int or rate <= 0 or type(frames) is not int or frames < 1 or not isinstance(fps, (int, float)) or isinstance(fps, bool) or not math.isfinite(fps) or fps <= 0:
            raise ValueError("Choose a valid frame count, sample rate and frame rate.")
        samples = round(frames / fps * rate)
        if wave.shape[-1] < samples:
            wave = F.pad(wave, (0, samples - wave.shape[-1]))
        else:
            wave = wave[..., :samples]
        return ({**audio, "waveform": wave},)


class GenjRestoreSoundtrack:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"video": ("VIDEO",), "clip_details": ("GENJ_CLIP",),
                             "take_name": ("STRING", {"default": "replacement", "multiline": False})},
                "optional": {"output_subfolder": (["final", "studio_intermediate"],),
                             "output_width": ("INT", {"default": 0, "min": 0, "max": 16384}),
                             "output_height": ("INT", {"default": 0, "min": 0, "max": 16384}),
                             "target_frames": ("INT", {"default": 0, "min": 0}),
                             "model_stride": ([0, 4, 8],),
                             "ae_frame_contract": ("STRING", {"default": ""})}}

    RETURN_TYPES = ("VIDEO",)
    FUNCTION = "restore"
    CATEGORY = CATEGORY
    OUTPUT_NODE = True

    def restore(self, video, clip_details, take_name, output_subfolder="final", output_width=0, output_height=0, target_frames=0, model_stride=0, ae_frame_contract=""):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", take_name):
            raise ValueError("Take name can contain letters, numbers, underscores and hyphens.")
        if output_subfolder not in ("final", "studio_intermediate"):
            raise ValueError("Choose a supported Studio output folder.")
        source = Path(clip_details["source"])
        if digest_file(source) != clip_details["source_hash"]:
            raise ValueError("The original source changed after review. Prepare and review the shot again.")
        if clip_details.get("model_fps") and not ae_frame_contract and output_subfolder == "final":
            import uuid
            from .hdr_prores import make_sdr_preview
            from .source_timing import save_relight_frames
            path = root() / "final" / f"{take_name}_{uuid.uuid4().hex[:12]}.mov"
            save_relight_frames(video, clip_details, path, output_width, output_height)
            viewing = make_sdr_preview(path)
            master = {"filename": path.name, "subfolder": "genj/final", "type": "output",
                      "format": "video/quicktime", "colour": {"encoding": "srgb_display", "sceneLinear": False},
                      "preview": {"filename": viewing.name, "subfolder": "genj/final", "type": "output"}}
            return {"ui": {"gifs": [master]}, "result": (InputImpl.VideoFromFile(str(path)),)}
        generated = source_path(video)
        fps = (Fraction(clip_details['fps_num'], clip_details['fps_den'])
               if clip_details.get('fps_num') and clip_details.get('fps_den')
               else Fraction(str(clip_details.get('fps', 24))))
        if not 0 < fps <= 240:
            raise ValueError('The selected video frame rate is invalid.')
        model_fps=fps
        contract=None
        with av.open(str(generated)) as c:
            vs = c.streams.video[0]
            duration = float(vs.duration * vs.time_base) if vs.duration else float(c.duration / av.time_base)
            if ae_frame_contract:
                from ..comfylink.frame_contract import validate_interval, normalise_frame_contract, contract_rate
                contract=normalise_frame_contract(json.loads(ae_frame_contract))
                validate_interval(contract,frames=clip_details['frames'],fps=fps,
                    width=output_width or vs.width,height=output_height or vs.height)
                generated_count=sum(1 for _ in c.decode(video=0))
                if generated_count < contract['frameCount']:
                    raise ValueError('The generated clip is shorter than the AE source. Missing frames cannot be repeated.')
                target_frames,model_stride=contract['frameCount'],0
                fps=contract_rate(contract)
        original_frames = clip_details["frames"]
        if type(target_frames) is not int or target_frames < 0 or (target_frames and not original_frames <= target_frames <= original_frames + 16):
            raise ValueError("The padded output must retain the selected clip and add at most sixteen held frames.")
        if model_stride not in (0, 4, 8) or (model_stride and target_frames):
            raise ValueError("Choose either a model frame stride or an explicit padded length.")
        final_frames = (original_frames + (1 - original_frames) % model_stride) if model_stride else (target_frames or original_frames)
        target_duration = float(final_frames / fps) if target_frames or model_stride else clip_details["duration"]
        required_duration = float(original_frames / fps) if model_stride else target_duration
        if contract is None and duration + float(1 / fps) < required_duration:
            raise ValueError(f"Generated video is too short ({duration:.3f}s for {target_duration:.3f}s). The source soundtrack will not be shortened to hide this.")
        destination = root() / output_subfolder
        destination.mkdir(exist_ok=True)
        professional = output_subfolder == "final"
        extension = ".mov" if professional else ".mp4"
        existing = list(destination.glob(take_name + "_*" + extension))
        number = max([int(p.stem.rsplit("_", 1)[1]) for p in existing if p.stem.rsplit("_", 1)[1].isdigit()], default=0) + 1
        path = destination / f"{take_name}_{number:05d}{extension}"
        external = clip_details.get("audio_source")
        if external and digest_file(external) != clip_details["audio_hash"]:
            raise ValueError("The reference audio changed after review.")
        soundtrack = external or source
        offset = 0 if external else clip_details["start"]
        with av.open(str(soundtrack)) as media:
            audio_codec_name = media.streams.audio[0].codec_context.name if media.streams.audio else None
        selected_audio_duration = min(float(clip_details.get("selected_duration", clip_details["duration"])), float(original_frames / fps))
        if not np.isfinite(selected_audio_duration) or selected_audio_duration <= 0:
            raise ValueError("The selected audio duration must be positive and finite.")
        extend_audio = bool(audio_codec_name) and (final_frames > original_frames or selected_audio_duration < target_duration - 1e-6)
        audio = ["-c:a", "copy"] if clip_details["full_source"] and not external and audio_codec_name == "aac" and not extend_audio else ["-c:a", "aac", "-b:a", "256k"]
        if professional:audio=["-c:a","pcm_s24le"]
        if contract is not None and fps!=model_fps:
            from ..comfylink.studio_rate import tempo_filter
            audio += ['-af',tempo_filter(fps/model_fps)+f',apad,atrim=duration={target_duration:.12f}']
        elif extend_audio:
            # Do not play later source audio underneath the held final frames.
            audio += ["-af", f"atrim=duration={selected_audio_duration:.9f},asetpts=PTS-STARTPTS,apad"]
        # Model decoding can end up one frame short after timebase rounding.
        # The duration check above still rejects larger shortages; holding just
        # one frame gives the selected soundtrack an exact frame-aligned end.
        vf = (f"fps={fps},trim=end_frame={original_frames},tpad=stop_mode=clone:stop={final_frames - original_frames + 1}"
              if model_stride else f"fps={fps},tpad=stop_mode=clone:stop=1")
        if contract is not None:
            vf=f"trim=end_frame={final_frames},setpts=N/({fps}*TB)"
        if output_width or output_height:
            if any(type(v) is not int or v < 2 or v > 16384 or v % 2 for v in (output_width, output_height)):
                raise ValueError("Output width and height must be even numbers from 2 to 16384.")
            vf += f",scale={output_width}:{output_height}:force_original_aspect_ratio=increase:flags=lanczos,crop={output_width}:{output_height}"
        elif clip_details.get("export_width") and clip_details.get("export_height"):
            vf += f",scale={clip_details['export_width']}:{clip_details['export_height']}:flags=lanczos"
        ffmpeg(*(["-r",str(fps)] if contract is not None else []),"-i", generated, "-ss", offset, "-i", soundtrack, "-map", "0:v:0", "-map", "1:a:0?",
               "-t", target_duration, "-vf", vf, "-frames:v", final_frames,
               *(["-fps_mode","passthrough"] if contract is not None else []),
               *(["-c:v","prores_ks","-profile:v","4","-pix_fmt","yuv444p10le","-tag:v","ap4h"] if professional else ["-c:v","libx264","-crf",16,"-pix_fmt","yuv420p"]), *audio, *(["-metadata","comment=Zura working RGB: srgb_display"] if professional else []), "-movflags", "+faststart+write_colr", path)
        preview = {"filename": path.name, "subfolder": "genj/" + output_subfolder,
                   "type": "output", "format": "video/quicktime" if professional else "video/mp4"}
        if professional:
            from .hdr_prores import make_sdr_preview
            viewing=make_sdr_preview(path);preview["preview"]={"filename":viewing.name,"subfolder":preview["subfolder"],"type":"output"}
            preview["colour"]={"encoding":"srgb_display","sceneLinear":False}
        return {"ui": {"gifs": [preview], "text": [f"Saved {path.name} with the selected soundtrack."]},
                "result": (InputImpl.VideoFromFile(str(path)),)}


NODE_CLASS_MAPPINGS = {cls.__name__: cls for cls in [GenjSelectClip, GenjChoosePerformer, GenjColourDepth,
    GenjVoiceGuidance, GenjSaveReview, GenjLoadReviewedShot, GenjLTXFramePad, GenjHoldImages, GenjHoldToModelLength, GenjPadAudioToFrames, GenjApproveDraft, GenjRecordDraft,
    GenjRestoreSoundtrack, GenjSaveTextConditioning, GenjLoadTextConditioning, GenjApplyReferenceAudio]}
NODE_DISPLAY_NAME_MAPPINGS = {"GenjSelectClip": "Choose Clip", "GenjChoosePerformer": "Choose Performer",
    "GenjColourDepth": "Colour Depth for Seedance", "GenjVoiceGuidance": "Voice Guidance",
    "GenjSaveReview": "Save Guidance Review", "GenjLoadReviewedShot": "Load Reviewed Shot",
    "GenjRestoreSoundtrack": "Zura · Save with Selected Audio", "GenjApplyReferenceAudio": "Zura · Reference Audio (Optional)", "GenjLTXFramePad": "LTX Frame Padding",
    "GenjApproveDraft": "Accept Draft for Final"}
NODE_DISPLAY_NAME_MAPPINGS["GenjRecordDraft"] = "Record Draft and Source Shot"
NODE_DISPLAY_NAME_MAPPINGS.update({"GenjSaveTextConditioning": "Cache Video Prompt",
    "GenjLoadTextConditioning": "Load Video Prompt"})

from .wan21_relight import GenjJoinRelightSections
NODE_CLASS_MAPPINGS["GenjJoinRelightSections"] = GenjJoinRelightSections
NODE_DISPLAY_NAME_MAPPINGS["GenjJoinRelightSections"] = "Match Relight Sections"

from .h3 import NODE_CLASS_MAPPINGS as H3_NODES, NODE_DISPLAY_NAME_MAPPINGS as H3_NAMES
NODE_CLASS_MAPPINGS.update(H3_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(H3_NAMES)
from .h3_window_nodes import (ZuraH3PrepareFullAudioTimeline, ZuraH3WindowInputs,
    ZuraSaveH3Continuation, ZuraLoadH3Continuation, ZuraApplyH3Continuation)
_H3_WINDOW_NODES = (ZuraH3PrepareFullAudioTimeline, ZuraH3WindowInputs,
    ZuraSaveH3Continuation, ZuraLoadH3Continuation, ZuraApplyH3Continuation)
NODE_CLASS_MAPPINGS.update({cls.__name__: cls for cls in _H3_WINDOW_NODES})

from .relayvsr import ZuraRelayVSRLoadBF16
NODE_CLASS_MAPPINGS['ZuraRelayVSRLoadBF16'] = ZuraRelayVSRLoadBF16

from .h3_extend import NODE_CLASS_MAPPINGS as H3_EXTEND_NODES
NODE_CLASS_MAPPINGS.update(H3_EXTEND_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update({
    "ZuraH3PrepareFullAudioTimeline": "Zura · Prepare Full H3 Audio",
    "ZuraH3WindowInputs": "Zura · Load H3 Motion Window",
    "ZuraSaveH3Continuation": "Zura · Save H3 Continuation",
    "ZuraLoadH3Continuation": "Zura · Load H3 Continuation",
    "ZuraApplyH3Continuation": "Zura · Apply H3 Continuation",
})
from .enhancement import NODE_CLASS_MAPPINGS as ENHANCEMENT_NODES, NODE_DISPLAY_NAME_MAPPINGS as ENHANCEMENT_NAMES
NODE_CLASS_MAPPINGS.update(ENHANCEMENT_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(ENHANCEMENT_NAMES)
from .text_removal import NODE_CLASS_MAPPINGS as TEXT_NODES, NODE_DISPLAY_NAME_MAPPINGS as TEXT_NAMES
NODE_CLASS_MAPPINGS.update(TEXT_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(TEXT_NAMES)
from .speech import NODE_CLASS_MAPPINGS as SPEECH_NODES, NODE_DISPLAY_NAME_MAPPINGS as SPEECH_NAMES
NODE_CLASS_MAPPINGS.update(SPEECH_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(SPEECH_NAMES)
from .voice import NODE_CLASS_MAPPINGS as VOICE_NODES, NODE_DISPLAY_NAME_MAPPINGS as VOICE_NAMES
NODE_CLASS_MAPPINGS.update(VOICE_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(VOICE_NAMES)
from .signals import NODE_CLASS_MAPPINGS as SIGNAL_NODES, NODE_DISPLAY_NAME_MAPPINGS as SIGNAL_NAMES
NODE_CLASS_MAPPINGS.update(SIGNAL_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(SIGNAL_NAMES)
from .mask_selection import NODE_CLASS_MAPPINGS as SELECTION_NODES, NODE_DISPLAY_NAME_MAPPINGS as SELECTION_NAMES
NODE_CLASS_MAPPINGS.update(SELECTION_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(SELECTION_NAMES)
from .cut_tracking import NODE_CLASS_MAPPINGS as TRACKING_NODES, NODE_DISPLAY_NAME_MAPPINGS as TRACKING_NAMES
NODE_CLASS_MAPPINGS.update(TRACKING_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(TRACKING_NAMES)

# The artist interface uses native inference nodes through ComfyUI's queue.
from .panorama_camera import ZuraPanoramaSaveGeometry, ZuraPanoramaLoadGeometry
from .product_orbit import ZuraProductOrbit
from .temporal_scene import ZuraCameraAlignViews, ZuraCameraPrepareViews, ZuraCameraBuildScene, ZuraCameraLoadScene, ZuraCameraPadFrames
NODE_CLASS_MAPPINGS.update({cls.__name__: cls for cls in (ZuraCameraAlignViews, ZuraCameraPrepareViews, ZuraCameraBuildScene, ZuraCameraLoadScene, ZuraCameraPadFrames)})
NODE_CLASS_MAPPINGS.update({cls.__name__: cls for cls in (ZuraPanoramaSaveGeometry, ZuraPanoramaLoadGeometry, ZuraProductOrbit)})
NODE_DISPLAY_NAME_MAPPINGS.update({
    'ZuraProductOrbit': 'Zura · Product Orbit',
    'ZuraPanoramaSaveGeometry': 'Zura · Cache Panorama Geometry',
    'ZuraPanoramaLoadGeometry': 'Zura · Reuse Panorama Geometry',
})
WEB_DIRECTORY = "./web"
from .studio import register
register()

from .character_mask import NODE_CLASS_MAPPINGS as CHARACTER_MASK_NODES, NODE_DISPLAY_NAME_MAPPINGS as CHARACTER_MASK_NAMES
NODE_CLASS_MAPPINGS.update(CHARACTER_MASK_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(CHARACTER_MASK_NAMES)

from .h3_face_fix import NODE_CLASS_MAPPINGS as FACE_FIX_NODES, NODE_DISPLAY_NAME_MAPPINGS as FACE_FIX_NAMES
NODE_CLASS_MAPPINGS.update(FACE_FIX_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(FACE_FIX_NAMES)
