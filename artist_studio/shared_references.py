"""Check Studio Ref2VA recipes and prepare only the reviewed media windows."""

import math
import re
from pathlib import Path

import av
import numpy as np
from PIL import Image, ImageOps
from scipy.io import wavfile

from .shared_frames import _integer, _same, _sample

_MODELS = (
    "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
    "minimax_h3_video_vae_int8_convrot.safetensors",
    "minimax_h3_audio_vae_fp32.safetensors",
)
_TURBO = "minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors"
_SUFFIX = {"image": "png|jpe?g|webp", "video": "mp4|mov|webm|mkv", "audio": "wav|mp3|m4a|flac|ogg"}
_LIMIT = 512 * 1024**2


def _check(ok, message="Use a standard Reference to video Cloud recipe."):
    if not ok:
        raise ValueError(message)


def _number(value, low, high):
    return type(value) in (int, float) and low <= value <= high


def _asset(name, kind):
    folder = r"zura_references/[^/:\\\[\]\x00-\x1f]+"
    if kind != "image":
        folder = rf"(?:{folder}|genj_studio/[a-f0-9]{{32}}/reference)"
    _check(
        isinstance(name, str)
        and re.fullmatch(rf"{folder}\.(?i:{_SUFFIX[kind]})", name)
        and not re.match(
            r"(?i)zura_references/(?:con|prn|aux|nul|conin[$]|conout[$]|(?:com|lpt)[1-9¹²³]) *[.]", name
        ),
        "Add your references again from Reference to video.",
    )
    return name


def _validated(graph):
    """Rebuild every node before opening any paths. Strip all UI metadata."""
    _check(isinstance(graph, dict) and 15 <= len(graph) <= 70)
    for item in graph.values():
        _check(isinstance(item, dict) and not item.keys() - {"class_type", "inputs", "_meta"})
        meta = item.get("_meta", {})
        _check(
            isinstance(meta, dict) and not meta.keys() - {"title"} and isinstance(meta.get("title", ""), str)
        )
        _check(isinstance(item.get("inputs"), dict))
    checked, sources = {}, {}

    def read(key, field):
        _check(key in graph and field in graph[key]["inputs"])
        return graph[key]["inputs"][field]

    def node(key, kind, **inputs):
        _check(
            key in graph and graph[key].get("class_type") == kind and _same(graph[key]["inputs"], inputs),
            f"Use the standard Reference to video settings for {key}.",
        )
        checked[key] = {"class_type": kind, "inputs": inputs}
        return [key, 0]

    def load(key, kind):
        field = "file" if kind == "video" else kind
        path = _asset(read(key, field), kind)
        sources[path] = kind
        return node(key, "Load" + kind.title(), **{field: path})

    width, height, frames, prompt, size = (
        read("references", k) for k in ("width", "height", "length", "prompt", "ref_image_size")
    )
    _check(all(_integer(n, 256, 4096) and n % 32 == 0 for n in (width, height)) and width * height <= 8388608)
    _check(_integer(frames, 5, 362) and (frames - 5) % 17 == 0)
    _check(size in ("match", "max") and isinstance(prompt, str) and prompt.strip() and len(prompt) <= 12000)
    seed = read("noise", "noise_seed")
    _check(_integer(seed, 0, 2**53 - 1))
    model = node("model", "UNETLoader", unet_name=_MODELS[0], weight_dtype="default")
    turbo = "turbo" in graph
    if turbo:
        model = node("turbo", "LoraLoaderModelOnly", model=model, lora_name=_TURBO, strength_model=1)
    model = node("attention", "ModelAttentionBackend", model=model, attention="comfy kitchen attention")
    model = node("shift", "MiniMaxH3SigmaShift", model=model, shift_video=12, shift_audio=3)
    clip = node("text", "CLIPLoader", clip_name=_MODELS[1], type="minimax", device="default")
    vae = node("video_vae", "VAELoader", vae_name=_MODELS[2])
    audio_vae = node("audio_vae", "VAELoader", vae_name=_MODELS[3])

    refs, sounds, pictures = {}, {}, []
    for i in range(1, 10):
        if f"image_{i}" not in graph:
            break
        picture = load(f"image_{i}", "image")
        pictures.append(picture)
        refs[f"ref_images.ref_image_{i - 1}"] = picture
    for i in range(1, 4):
        if f"video_{i}" not in graph:
            break
        video = load(f"video_{i}", "video")
        key = f"video_window_{i}"
        start, seconds = read(key, "start_time"), read(key, "duration")
        _check(_number(start, 0, 86400) and _number(seconds, 5 / 24 - 1e-6, 15))
        window = node(
            key, "Video Slice", video=video, start_time=start, duration=seconds, strict_duration=False
        )
        components = node(f"components_{i}", "GetVideoComponents", video=window)
        paired = {}
        if f"video_audio_{i}" in graph:
            audio = load(f"video_audio_{i}", "audio")
            sounds[audio[0]] = start
            trimmed = node(
                f"video_audio_window_{i}", "TrimAudioDuration", audio=audio, start_index=start, duration=seconds
            )
            paired["audio"] = node(f"video_audio_guard_{i}", "H3ReferenceAudio", audio=trimmed, max_seconds=15)
            refs[f"ref_video_audios.ref_video_audio_{i - 1}"] = [f"reference_video_{i}", 1]
        refs[f"ref_videos.ref_video_{i - 1}"] = node(
            f"reference_video_{i}",
            "H3ReferenceVideo",
            frames=components,
            start_seconds=0,
            seconds=seconds,
            source_fps=[components[0], 2],
            **paired,
        )
    for i in range(1, 4):
        if f"audio_{i}" not in graph:
            break
        audio = load(f"audio_{i}", "audio")
        sounds[audio[0]] = 0
        seconds = read(f"audio_guard_{i}", "max_seconds")
        _check(_number(seconds, 0.5, 10))
        refs[f"ref_audios.ref_audio_{i - 1}"] = node(
            f"audio_guard_{i}",
            "H3ReferenceAudio",
            audio=audio,
            max_seconds=seconds,
        )
    _check(refs, "Add a picture, motion or sound reference.")
    positive = node(
        "references",
        "MiniMaxH3ReferenceToVideo",
        clip=clip,
        vae=vae,
        audio_vae=audio_vae,
        prompt=prompt,
        width=width,
        height=height,
        length=frames,
        ref_image_size=size,
        **refs,
    )
    latent = ["references", 1]
    if "fit_first" in graph:
        picture, crop = read("fit_first", "image"), read("fit_first", "crop")
        _check(any(_same(picture, p) for p in pictures) and crop in ("center", "disabled"))
        _check("restore_size" not in graph or crop == "disabled")
        fitted = node(
            "fit_first",
            "ImageScale",
            image=picture,
            width=width,
            height=height,
            upscale_method="lanczos",
            crop=crop,
        )
        positive = node(
            "first_guide",
            "MiniMaxH3AddGuide",
            positive=positive,
            latent=latent,
            vae=vae,
            image=fitted,
            frame_idx=0,
        )
    followed = None
    if "vocal_window" in graph:
        link = read("vocal_window", "audio")
        _check(any(_same(link, [key, 0]) for key in sounds))
        # JSON serialises a whole-second JavaScript duration as an integer.
        duration = frames // 24 if frames % 24 == 0 else frames / 24
        selected = node(
            "vocal_window", "TrimAudioDuration", audio=link, start_index=sounds[link[0]], duration=duration
        )
        stereo = node("vocal_stereo", "H3ReferenceAudio", audio=selected, max_seconds=max(0.5, duration))
        silence = node("vocal_silence", "EmptyAudio", duration=duration, sample_rate=48000, channels=2)
        padded = node("vocal_tail", "AudioConcat", audio1=stereo, audio2=silence, direction="after")
        followed = node("followed_audio", "TrimAudioDuration", audio=padded, start_index=0, duration=duration)
        positive = node(
            "vocal_guide",
            "MiniMaxH3AddGuide",
            positive=positive,
            latent=latent,
            audio_vae=audio_vae,
            audio=followed,
            frame_idx=0,
        )
    schedule = node(
        "scheduler", "BasicScheduler", model=model, scheduler="simple", steps=8 if turbo else 20, denoise=1
    )
    node("guider", "BasicGuider", model=model, conditioning=positive)
    node("noise", "RandomNoise", noise_seed=seed)
    samples = _sample(node, latent, schedule, "res_multistep")
    images = node("decode", "VAEDecode", samples=samples, vae=vae)
    if "restore_size" in graph:
        ow, oh = (read("restore_size", k) for k in ("width", "height"))
        _check(_integer(ow, 2, width) and _integer(oh, 2, height) and not (ow % 2 or oh % 2))
        width, height = ow, oh
        images = node(
            "restore_size",
            "ImageScale",
            image=images,
            width=width,
            height=height,
            upscale_method="lanczos",
            crop="disabled",
        )
    audio = followed or node("decode_audio", "VAEDecodeAudio", samples=samples, vae=audio_vae)
    node(
        "video",
        "CreateVideo",
        images=images,
        audio=audio,
        fps=24,
        bit_depth=8,
        color_space="sRGB",
        codec="none",
    )
    node("save", "ZuraSaveProRes4444", video=["video", 0], filename_prefix="zura/reference/h3")
    _check(checked.keys() == graph.keys())
    return checked, sources, {"frames": frames, "fps": 24, "width": width, "height": height, "silent": False}


def reference_delivery(graph):
    return _validated(graph)[2]


def _files(sources, root):
    root = Path(root).resolve()
    files = {}
    for name, kind in sources.items():
        path = root / name
        try:
            limit = 50_000_000 if kind == "image" else _LIMIT
            _check(
                path.resolve() == path
                and not path.is_symlink()
                and path.is_file()
                and path.stat().st_nlink == 1
                and 0 < path.stat().st_size <= limit,
                "Use regular reference files up to 50 MB per image or 512 MB per clip.",
            )
        except (OSError, RuntimeError) as exc:
            raise ValueError("Re-add the missing reference.") from exc
        files[name] = path
    return files


def reference_media(graph, root):
    return _files(_validated(graph)[1], root)


def describe_references(graph, root):
    checked, sources, _ = _validated(graph)
    files = _files(sources, root)
    return {
        "engine": "h3",
        "models": sorted([*_MODELS, *([_TURBO] if "turbo" in checked else [])]),
        "nodes": sorted({node["class_type"] for node in checked.values()}),
        "nodeCount": len(checked),
        "mediaCount": len(files),
        "bytes": sum(p.stat().st_size for p in files.values()),
    }


# Keep all decoding file-backed and offline. Accept no external resource protocols.
_AV_OPTIONS = {"protocol_whitelist": "pipe", "format_whitelist": "mov,matroska,webm,mp3,flac,ogg,wav"}


def _picture(path, dest):
    with Image.open(path, formats=["PNG", "JPEG", "WEBP"]) as image:
        _check(
            image.width * image.height <= 64_000_000
            and max(image.size) <= 16384
            and getattr(image, "n_frames", 1) == 1,
            "Use one PNG, JPEG or WebP still up to 64 MP and 16,384 pixels per side.",
        )
        rgb = ImageOps.exif_transpose(image).convert("RGB")
        rgb.info.clear()
        rgb.save(dest, format="PNG")


def _sound(path, dest, start, duration, pad=False):
    # Trim before upload. The vocal guide has its own duration, independent of the context.
    rate = 48000
    first, length = round(start * rate), round(duration * rate)
    data = np.zeros((length, 2), dtype=np.float32)
    written = cursor = 0
    with path.open("rb") as stream, av.open(stream, options=_AV_OPTIONS) as source:
        _check(source.streams.audio, "Choose a file with an audio track.")
        track = source.streams.audio[0]
        channels = track.codec_context.channels
        _check(channels in (1, 2), "Choose a mono or stereo reference.")
        resampler = av.AudioResampler(format="fltp", layout="mono" if channels == 1 else "stereo", rate=rate)
        if start > 1:
            source.seek(int((start - 1) / track.time_base) + (track.start_time or 0), stream=track)
            cursor = None
        for frame in source.decode(track):
            if cursor is None:
                _check(frame.pts is not None, "The audio has no timing information.")
                cursor = round((frame.pts - (track.start_time or 0)) * track.time_base * rate)
            for block in resampler.resample(frame):
                samples = block.to_ndarray().T
                skip = max(0, first - cursor)
                cursor += len(samples)
                chunk = samples[skip : skip + length - written]
                data[written : written + len(chunk)] = chunk
                written += len(chunk)
            if written == length:
                break
        if written < length:
            for block in resampler.resample(None):
                samples = block.to_ndarray().T
                skip = max(0, first - cursor)
                chunk = samples[skip : skip + length - written]
                data[written : written + len(chunk)] = chunk
                written += len(chunk)
                cursor += len(samples)
    _check(written and np.isfinite(data).all(), "The selected audio interval is empty or unreadable.")
    wavfile.write(dest, rate, data if pad else data[:written])


def _motion(path, dest, start, seconds):
    # Match H3ReferenceVideo's 24 fps floor sampling without materialising an entire clip.
    with path.open("rb") as stream, av.open(stream, options=_AV_OPTIONS) as src:
        _check(src.streams.video, "Choose a file with readable video.")
        track = src.streams.video[0]
        fps = float(track.average_rate or track.base_rate or 0)
        _check(
            0 < fps <= 240 and 0 < track.width * track.height <= 8_388_608,
            "Use a motion clip up to 8.39 MP and 240 fps.",
        )
        origin = track.start_time or 0
        if start:
            src.seek(int(start / track.time_base) + origin, stream=track)
        count = index = 0
        limit = math.floor(seconds * 24 + 1e-6)
        with av.open(str(dest), "w", format="matroska") as out:
            video = out.add_stream("ffv1", rate=24)
            video.width, video.height, video.pix_fmt = track.width, track.height, "bgr0"
            for frame in src.decode(track):
                _check(
                    frame.pts is not None and (frame.width, frame.height) == (video.width, video.height),
                    "Use a constant-size, timestamped reference clip.",
                )
                timestamp = float((frame.pts - origin) * track.time_base)
                if timestamp < start - 1e-6:
                    continue
                if timestamp >= start + seconds - 1e-6:
                    break
                while count < limit and math.floor(count / 24 * fps) == index:
                    # Rebuild each frame, dropping source timestamps, metadata and any soundtrack.
                    rgb = av.VideoFrame.from_ndarray(frame.to_ndarray(format="rgb24"), format="rgb24")
                    for packet in video.encode(rgb):
                        out.mux(packet)
                    count += 1
                if count == limit:
                    break
                index += 1
                _check(dest.stat().st_size <= _LIMIT, "Shorten the motion clip to keep it under 512 MB.")
            _check(count >= 5, "Choose at least five readable frames after the motion start.")
            for packet in video.encode():
                out.mux(packet)
    _check(dest.stat().st_size <= _LIMIT, "Shorten the motion clip to keep it under 512 MB.")
    return count


def compile_references(graph, root, workdir):
    workflow, sources, _ = _validated(graph)
    files = _files(sources, root)
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    uploads = {}

    def prepared(dest):
        key = "prepared:" + dest.name
        uploads[key] = dest
        return key

    def sound(key, path, start, seconds, pad=False):
        dest = workdir / ("cloud_mix.wav" if pad else key + ".wav")
        _sound(path, dest, start, seconds, pad)
        workflow[key] = {"class_type": "LoadAudio", "inputs": {"audio": prepared(dest)}}

    try:
        if "vocal_window" in workflow:
            window = workflow["vocal_window"]["inputs"]
            path = files[workflow[window["audio"][0]]["inputs"]["audio"]]
            sound("followed_audio", path, window["start_index"], window["duration"], True)
            for key in ("vocal_window", "vocal_stereo", "vocal_silence", "vocal_tail"):
                del workflow[key]
        refs = workflow["references"]["inputs"]
        for i in range(1, 10):
            key = f"image_{i}"
            if key in workflow:
                dest = workdir / (key + ".png")
                _picture(files[workflow[key]["inputs"]["image"]], dest)
                workflow[key]["inputs"]["image"] = prepared(dest)
        for i in range(1, 4):
            if f"audio_{i}" in workflow:
                path = files[workflow.pop(f"audio_{i}")["inputs"]["audio"]]
                key = f"audio_guard_{i}"
                sound(key, path, 0, workflow[key]["inputs"]["max_seconds"])
            if f"video_{i}" not in workflow:
                continue
            path = files[workflow.pop(f"video_{i}")["inputs"]["file"]]
            window = workflow.pop(f"video_window_{i}")["inputs"]
            del workflow[f"components_{i}"]
            dest = workdir / f"video_{i}.mkv"
            count = _motion(path, dest, window["start_time"], window["duration"])
            workflow[f"reference_video_{i}"] = {
                "class_type": "VHS_LoadVideoFFmpeg",
                "inputs": {
                    "video": prepared(dest),
                    "force_rate": 0,
                    "custom_width": 0,
                    "custom_height": 0,
                    "format": "None",
                    "start_time": 0,
                    "frame_load_cap": 0,
                },
            }
            key = f"video_audio_{i}"
            if key in workflow:
                path = files[workflow[key]["inputs"]["audio"]]
                sound(key, path, window["start_time"], count / 24)
                refs[f"ref_video_audios.ref_video_audio_{i - 1}"] = [key, 0]
                del workflow[f"video_audio_guard_{i}"], workflow[f"video_audio_window_{i}"]
    except (OSError, av.error.FFmpegError, Image.DecompressionBombError) as exc:
        raise ValueError("A reference could not be prepared. Check its format and timing.") from exc
    workflow["video"]["inputs"].update(bit_depth=10, chroma_subsampling="444")
    workflow["save"] = {
        "class_type": "SaveVideo",
        "inputs": {
            "video": ["video", 0],
            "filename_prefix": "zura/reference/h3",
            "format": "mov",
            "format.codec": "prores",
        },
    }
    return workflow, uploads
