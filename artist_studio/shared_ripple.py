"""Prepare only the reviewed LTX Ripple guide for the shared Comfy queue.

The source and edited still stay on this computer. Only a silent RGB guide,
with the edit prepended and the final selected frame held, is uploaded.
"""

import json
import subprocess
from fractions import Fraction
from pathlib import Path

import av
import numpy as np
from PIL import Image

from .shared_frames import _MODELS
from .shared_ltx_adapter import resolve_adapter

_LORA = "LTX25_Ripple_v11.safetensors"
_REPO = "WepeNerd/LTX-Ripple"
_REVISION = "76abac5ede8a3415b9d1cd803843a38ecb351600"
_GUIDE = "prepared:ripple.mkv"
_SDR = ("srgb_display", "rec709_oetf", "rec709_gamma24")
_FIELDS = {
    "source",
    "edit",
    "start",
    "count",
    "fps",
    "width",
    "height",
    "sourceWidth",
    "sourceHeight",
    "restore",
    "sourceColour",
    "editColour",
    "prompt",
    "seed",
    "strength",
    "intent",
}


def _require(test, message="Use the standard LTX 2.5 Ripple settings for Cloud."):
    if not test:
        raise ValueError(message)


def _validated(graph):
    _require(type(graph) is dict and graph.keys() == {"ripple"})
    spec = graph["ripple"]
    _require(type(spec) is dict and spec.keys() == _FIELDS)
    _require(spec["intent"] in ("relight", "edit", "paint", "replace"))
    _require(spec["sourceColour"] in _SDR and spec["editColour"] in _SDR, "Use SDR footage and an SDR edit.")
    _require(type(spec["restore"]) is bool)
    for key in ("source", "edit"):
        name = spec[key]
        _require(isinstance(name, str) and 0 < len(name) <= 4096 and "\x00" not in name)
    for key, low, high in (("count", 1, 985), ("start", 0, 2**31 - 1), ("seed", 0, 2**53 - 1)):
        _require(type(spec[key]) is int and low <= spec[key] <= high)
    for key, low, high in (("fps", 1, 120), ("strength", 0.1, 2)):
        _require(type(spec[key]) in (int, float) and low <= spec[key] <= high)
    _require(isinstance(spec["prompt"], str) and len(spec["prompt"]) <= 12500)
    for w, h, grid in (("width", "height", 64), ("sourceWidth", "sourceHeight", 2)):
        _require(
            all(type(spec[k]) is int and grid <= spec[k] <= 8192 and spec[k] % grid == 0 for k in (w, h))
            and spec[w] * spec[h] <= (8_388_608 if grid == 64 else 33_554_432),
            "Use even source dimensions and a working size up to 8.39 MP on the 64-pixel grid.",
        )
    _require(max(spec["width"], spec["height"]) <= 4096)
    return spec


def ripple_delivery(graph):
    s = _validated(graph)
    return {
        "frames": s["count"],
        "fps": s["fps"],
        "silent": True,
        "width": s["sourceWidth" if s["restore"] else "width"],
        "height": s["sourceHeight" if s["restore"] else "height"],
    }


def ripple_media(graph, root):
    from ..paintout.media_access import VIDEO_EXTENSIONS, resolve_media

    s = _validated(graph)
    files = {}
    for key, suffixes, limit in (
        ("source", VIDEO_EXTENSIONS, 16 * 1024**3),
        ("edit", {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".webp"}, 100 * 1024**2),
    ):
        name = Path(s[key])
        _require(
            name.is_absolute() and name.suffix.lower() in suffixes and ".." not in name.parts,
            "Select a video and an edited PNG, JPEG, TIFF or WebP in Studio.",
        )
        path = resolve_media(name)
        _require(
            path == name
            and path.is_file()
            and path.stat().st_nlink == 1
            and 0 < path.stat().st_size <= limit,
            "Choose a regular Studio video up to 16 GB and an edited image up to 100 MB.",
        )
        # Never use a name from the browser as a staging or remote path.
        files[key] = path
    return files


def describe_ripple(graph, root):
    files = ripple_media(graph, root)
    return {
        "engine": "ltx",
        "models": [*_MODELS["ltx"], _LORA],
        "nodes": ["ripple"],
        "nodeCount": 1,
        "mediaCount": len(files),
        "bytes": sum(p.stat().st_size for p in files.values()),
    }


async def prepare_ripple_models(workflow, client, info):
    """Accept a stock loader or a workspace import of this exact published adapter."""
    workflow["lora"]["inputs"]["lora_name"] = await resolve_adapter(
        client,
        info,
        "LoraLoaderModelOnly",
        _REPO,
        _REVISION,
        _LORA,
        654443392,
        "bde543610144e5bba78782fb0ac18daa663fc087c2212244b8116deb1925ee2a",
    )


def _length(s):
    # The local ZuraRippleGuide prepends the edit, pads source to 8n+1,
    # and includes another seven holds to keep the last source frame.
    return (s["count"] + 6) // 8 * 8 + 9


def _workflow(s, delivery):
    g = {}

    def add(key, kind, **inputs):
        g[key] = {"class_type": kind, "inputs": inputs}
        return [key, 0]

    model, text, vae, audio = _MODELS["ltx"]
    source = add(
        "source",
        "VHS_LoadVideoFFmpeg",
        video=_GUIDE,
        force_rate=0,
        custom_width=0,
        custom_height=0,
        frame_load_cap=0,
        start_time=0,
        format="None",
    )
    base = add("model", "UNETLoader", unet_name=model, weight_dtype="default")
    lora = add("lora", "LoraLoaderModelOnly", model=base, lora_name=_LORA, strength_model=s["strength"])
    model = add("attention", "ModelAttentionBackend", model=lora, attention="pytorch attention")
    clip = add("text", "CLIPLoader", clip_name=text, type="ltxv", device="default")
    positive = add("positive", "CLIPTextEncode", clip=clip, text=s["prompt"])
    negative = add(
        "negative",
        "CLIPTextEncode",
        clip=clip,
        text="blurry, low resolution, ugly, garbled mess, "
        "compression artifacts, glitch, stop motion, still image, pixelated, robotic voice, oversaturated",
    )
    vae = add("video_vae", "VAELoader", vae_name=vae)
    audio = add("audio_vae", "VAELoader", vae_name=audio)
    rate = 24 if s["intent"] == "relight" else s["fps"]
    cond = add("conditioning", "LTXVConditioning", positive=positive, negative=negative, frame_rate=rate)
    latent = add(
        "latent",
        "EmptyLTXVLatentVideo",
        width=s["width"],
        height=s["height"],
        length=_length(s),
        batch_size=1,
    )
    guide = add(
        "guide",
        "LTXAddVideoICLoRAGuide",
        positive=cond,
        negative=["conditioning", 1],
        vae=vae,
        latent=latent,
        image=source,
        frame_idx=0,
        strength=1,
        latent_downscale_factor=1,
        crop="disabled",
        use_tiled_encode=False,
        tile_size=256,
        tile_overlap=64,
    )
    audio = add(
        "audio",
        "LTXVEmptyLatentAudio",
        frames_number=_length(s),
        frame_rate=rate,
        batch_size=1,
        audio_vae=audio,
    )
    av_latent = add("combine", "LTXVConcatAVLatent", video_latent=["guide", 2], audio_latent=audio)
    guider = add("guider", "CFGGuider", model=model, positive=guide, negative=["guide", 1], cfg=1)
    noise = add("noise", "RandomNoise", noise_seed=s["seed"])
    sampler = add("sampler", "KSamplerSelect", sampler_name="euler")
    sigmas = add("sigmas", "BasicScheduler", model=model, scheduler="simple", steps=8, denoise=1)
    sample = add(
        "sample",
        "SamplerCustomAdvanced",
        noise=noise,
        guider=guider,
        sampler=sampler,
        sigmas=sigmas,
        latent_image=av_latent,
    )
    separate = add("separate", "LTXVSeparateAVLatent", av_latent=sample)
    add("crop_guides", "LTXVCropGuides", positive=guide, negative=["guide", 1], latent=separate)
    decode = add("decode", "VAEDecode", samples=["crop_guides", 2], vae=vae)
    images = add("align", "ImageFromBatch", image=decode, batch_index=1, length=s["count"])
    if (s["width"], s["height"]) != (delivery["width"], delivery["height"]):
        images = add(
            "restore_output",
            "ImageScale",
            image=images,
            width=delivery["width"],
            height=delivery["height"],
            upscale_method="lanczos",
            crop="disabled",
        )
    video = add(
        "video",
        "CreateVideo",
        images=images,
        fps=s["fps"],
        bit_depth=10,
        color_space="sRGB",
        codec="none",
        chroma_subsampling="444",
    )
    add(
        "save",
        "SaveVideo",
        video=video,
        filename_prefix="zura/ripple/" + s["intent"],
        format="mov",
        **{"format.codec": "prores"},
    )
    return g


def _probe(path, spec):
    from ..paintout.media_access import LOCAL_VIDEO_INPUT
    from ..paintout.media_tools import find_media_tool

    probe = subprocess.run(
        [
            find_media_tool("ffprobe"),
            "-v",
            "error",
            *LOCAL_VIDEO_INPUT,
            "-show_entries",
            (
                "stream=codec_type,width,height,color_transfer,color_primaries,avg_frame_rate,r_frame_rate:"
                "stream_tags=rotate:stream_side_data=rotation:format_tags=comment"
            ),
            "-of",
            "json",
            str(path),
        ],
        check=True,
        capture_output=True,
        timeout=45,
    )
    details = json.loads(probe.stdout)
    streams = details.get("streams", [])
    video = next((v for v in streams if v.get("codec_type") == "video"), {})
    _require(
        (video.get("width"), video.get("height")) == (spec["sourceWidth"], spec["sourceHeight"]),
        "The original dimensions changed. Reload the video before reviewing.",
    )
    _require(
        video.get("color_transfer") not in ("smpte2084", "arib-std-b67", "linear")
        and video.get("color_primaries") not in ("bt2020", "smpte432")
        and details.get("format", {}).get("tags", {}).get("comment", "")
        not in ("Zura working RGB: acescct", "Zura working RGB: acescg", "Zura working RGB: linear_rec709"),
        "Use an SDR original for Cloud Ripple.",
    )
    rotations = [
        video.get("tags", {}).get("rotate", 0),
        *(s.get("rotation", 0) for s in video.get("side_data_list", [])),
    ]
    _require(not any(float(r) % 360 for r in rotations), "Bake the rotation into the original video first.")
    _require(
        abs(float(Fraction(video["avg_frame_rate"])) - spec["fps"]) < 0.000001
        and abs(float(Fraction(video["r_frame_rate"])) - spec["fps"]) <= 0.02,
        "Reload the original constant-frame-rate clip and check the timing.",
    )
    return any(v.get("codec_type") == "audio" for v in streams)


def _guide(s, source, edit, dest):
    # A bounded stream, including for long clips. Do not copy audio, container
    # metadata, timestamps or frames outside the trim to the prepared guide.
    size = s["sourceWidth"], s["sourceHeight"]
    target = s["width"], s["height"]
    x = np.arange(65536, dtype=np.float32) / 65535
    linear = np.where(x < 0.081, x / 4.5, ((x + 0.099) / 1.099) ** (1 / 0.45))

    def srgb(v):
        return np.rint(np.where(v <= 0.0031308, 12.92 * v, 1.055 * v ** (1 / 2.4) - 0.055) * 65535).astype(
            np.uint16
        )

    lut = {"rec709_oetf": srgb(linear), "rec709_gamma24": srgb(x**2.4)}
    with av.open(str(dest), mode="w", format="matroska") as out:
        stream = out.add_stream("ffv1", rate=24)
        stream.width, stream.height = target
        stream.pix_fmt = "gbrp16le"

        def encode(pixels):
            for packet in stream.encode(
                av.VideoFrame.from_ndarray(np.ascontiguousarray(pixels), format="rgb48le")
            ):
                out.mux(packet)

        def prepare(pixels, colour):
            if colour in lut:
                pixels = lut[colour][pixels]
            if size != target:
                # Match Comfy's full-frame Lanczos path, without cropping.
                im = Image.fromarray(np.rint(pixels / 257.0).astype(np.uint8))
                pixels = np.asarray(im.resize(target, Image.Resampling.LANCZOS), dtype=np.uint16) * 257
            return pixels

        with Image.open(edit) as image:
            _require(
                image.size == size
                and image.format in ("PNG", "JPEG", "TIFF", "WEBP")
                and getattr(image, "n_frames", 1) == 1
                and image.getexif().get(274, 1) == 1,
                "Use a single upright SDR edited frame matching the original video size.",
            )
            encode(prepare(np.asarray(image.convert("RGB"), dtype=np.uint16) * 257, s["editColour"]))

        count = 0
        with (
            source.open("rb") as f,
            av.open(
                f,
                options={
                    "protocol_whitelist": "pipe",
                    "format_whitelist": "mov,matroska,webm,avi,mxf,asf,mpeg,mpegvideo",
                },
            ) as video,
        ):
            for index, frame in enumerate(video.decode(video=0)):
                if index < s["start"]:
                    continue
                _require(
                    (frame.width, frame.height) == size, "The source dimensions change during this clip."
                )
                matrix = "ITU601" if frame.colorspace in (5, 6) else "ITU709"
                pixels = prepare(frame.to_ndarray(format="rgb48le", src_colorspace=matrix), s["sourceColour"])
                encode(pixels)
                count += 1
                if count == s["count"]:
                    break
        _require(count == s["count"], "The video ended before the selected Out point.")
        for _ in range(_length(s) - 1 - count):
            encode(pixels)
        for packet in stream.encode():
            out.mux(packet)


def compile_ripple(graph, root, workdir):
    from ..paintout.media_access import LOCAL_VIDEO_INPUT
    from ..paintout.media_tools import find_media_tool

    s = _validated(graph)
    source, edit = Path(root) / "source", Path(root) / "edit"
    folder = Path(workdir)
    folder.mkdir(parents=True, exist_ok=True)
    files = {_GUIDE: folder / "ripple.mkv"}
    try:
        has_audio = _probe(source, s)
        _guide(s, source, edit, files[_GUIDE])
        if has_audio:
            mix = folder / "ripple_mix.wav"
            subprocess.run(
                [
                    find_media_tool("ffmpeg"),
                    "-nostdin",
                    "-v",
                    "error",
                    *LOCAL_VIDEO_INPUT,
                    "-ss",
                    str(s["start"] / s["fps"]),
                    "-i",
                    str(source),
                    "-map",
                    "0:a:0",
                    "-t",
                    str(s["count"] / s["fps"]),
                    "-map_metadata",
                    "-1",
                    "-c:a",
                    "pcm_s24le",
                    str(mix),
                ],
                capture_output=True,
                check=True,
                timeout=180,
            )
            _require(
                mix.stat().st_size > 128, "No audio was decoded in this trim. Verify the source in Local."
            )
            files["local:ripple_mix.wav"] = mix
    except (OSError, subprocess.SubprocessError, ZeroDivisionError, av.FFmpegError) as exc:
        raise ValueError(
            "Could not prepare the selected clip. Check the original, edited frame and FFmpeg."
        ) from exc
    return _workflow(s, ripple_delivery(graph)), files
