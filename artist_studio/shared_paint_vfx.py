"""Compile the independent SDR Paint VFX recipe into stock shared-queue nodes."""

import hashlib
import json
import re
from pathlib import Path

import av
import numpy as np

from . import paint_vfx
from .shared_frames import _MODELS, _SIGMAS
from .shared_ltx_adapter import resolve_adapter

_ADAPTER = "ainvfx-fluid.safetensors"
_GUIDE = "prepared:paint_control.mkv"


def _settings(graph):
    if type(graph) is not dict or graph.keys() != {"paint_control"}:
        raise ValueError("Use the Studio Paint VFX recipe.")
    s = graph["paint_control"]
    if type(s) is not dict or s.keys() != {"width", "height", "frames", "fps", "seed", "prompt", "keys"}:
        raise ValueError("Use the standard Paint VFX controls.")
    paint_vfx._geometry(s["width"], s["height"], s["frames"])
    if (
        type(s["fps"]) is not int
        or s["fps"] not in paint_vfx.SUPPORTED_RATES
        or type(s["seed"]) is not int
        or not 0 <= s["seed"] < 2**53
        or not isinstance(s["prompt"], str)
        or not s["prompt"].startswith("ainvfxfluid, ")
        or not s["prompt"][len("ainvfxfluid, ") :].strip()
        or len(s["prompt"]) > 12500
    ):
        raise ValueError("Check the Paint VFX frame rate, seed and prompt.")
    if type(s["keys"]) is not list or not 2 <= len(s["keys"]) <= paint_vfx.MAX_KEYS:
        raise ValueError("Use two to 33 painted keyframes.")
    slots = set(paint_vfx.key_slots(s["frames"]))
    seen = set()
    for key in s["keys"]:
        if (
            type(key) is not dict
            or key.keys() != {"frame", "image"}
            or type(key["frame"]) is not int
            or key["frame"] not in slots
            or key["frame"] in seen
            or not isinstance(key["image"], str)
            or not re.fullmatch(
                r"zura_paint_vfx/key_"
                + str(key["frame"])
                + r"_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.png",
                key["image"],
            )
        ):
            raise ValueError("Save each painted keyframe again in Paint VFX before uploading.")
        seen.add(key["frame"])
    if not {0, s["frames"] - 1} <= seen:
        raise ValueError("Paint the first and last frames.")
    return s


def paint_delivery(graph):
    s = _settings(graph)
    # Persist only the identity of this take's keys in the local Cloud receipt.
    return {key: s[key] for key in ("width", "height", "fps", "frames")} | {
        "silent": False, "paint_keys": paint_key_digest(s["keys"])
    }


def paint_key_digest(keys):
    return hashlib.sha256(json.dumps(keys, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def paint_media(graph, root):
    s = _settings(graph)
    root = Path(root).resolve()
    files = {key["image"]: paint_vfx._path(key["image"], root) for key in s["keys"]}
    total = 0
    for path in files.values():
        stat = path.stat()
        total += stat.st_size
        if (
            stat.st_nlink != 1
            or not 0 < stat.st_size <= paint_vfx.MAX_SOURCE_BYTES
            or total > paint_vfx.MAX_KEY_BYTES
        ):
            raise ValueError("Use regular painted frames up to 64 MB each and 128 MB in total.")
    return files


def describe_paint(graph, root):
    files = paint_media(graph, root)
    return {
        "engine": "ltx",
        "models": [*_MODELS["ltx"], _ADAPTER],
        "nodes": ["paint_control"],
        "nodeCount": 1,
        "mediaCount": len(files),
        "bytes": sum(p.stat().st_size for p in files.values()),
    }


async def prepare_paint_model(workflow, client, info):
    workflow["adapter"]["inputs"]["lora_name"] = await resolve_adapter(
        client,
        info,
        "LTXICLoRALoaderModelOnly",
        "AInVFX/ainvfx-fluid",
        "6acb88df82c38a1f288a8f94fbd8b70eb5f975fb",
        "ltx-2.5/" + _ADAPTER,
        654446320,
        "167b4ccfd3ed5e95c7973a0233f8fbd8edb5e9182ecb3998bd972661c861ebaa",
    )


def _encode(s, root, output):
    width, height, frames = s["width"], s["height"], s["frames"]
    checked = paint_vfx._keys(width, height, frames, json.dumps(s["keys"]), Path(root).resolve())
    keys = {index: data for index, _, data in checked}
    black = np.zeros((height, width, 3), dtype=np.uint8)
    # Reuse the local node's sRGB normalisation and nearest-neighbour scaling.
    # Store one silent, metadata-free control video, never the original files.
    with av.open(str(output), mode="w", format="matroska") as dest:
        stream = dest.add_stream("ffv1", rate=s["fps"])
        stream.width, stream.height, stream.pix_fmt = width, height, "bgr0"
        for i in range(frames):
            pixels = black
            if i in keys:
                pixels = np.rint(paint_vfx._pixels(keys[i], width, height) * 255).astype(np.uint8)
            for packet in stream.encode(av.VideoFrame.from_ndarray(pixels, format="rgb24")):
                dest.mux(packet)
        for packet in stream.encode():
            dest.mux(packet)


def compile_paint(graph, root, workdir):
    s = _settings(graph)
    folder = Path(workdir)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / "paint_control.mkv"
    _encode(s, root, path)
    g = {}

    def add(key, kind, **inputs):
        g[key] = {"class_type": kind, "inputs": inputs}
        return [key, 0]

    frames, fps = s["frames"], s["fps"]
    model, text, vae, audio = _MODELS["ltx"]
    source = add(
        "control",
        "VHS_LoadVideoFFmpeg",
        video=_GUIDE,
        force_rate=0,
        custom_width=0,
        custom_height=0,
        frame_load_cap=frames,
        start_time=0,
        format="None",
    )
    base = add("model", "UNETLoader", unet_name=model, weight_dtype="default")
    fluid = add("adapter", "LTXICLoRALoaderModelOnly", model=base, lora_name=_ADAPTER, strength_model=1)
    model = add("attention", "ModelAttentionBackend", model=fluid, attention="comfy kitchen attention")
    clip = add("text", "CLIPLoader", clip_name=text, type="ltxv", device="default")
    vae = add("video_vae", "VAELoader", vae_name=vae)
    audio_vae = add("audio_vae", "VAELoader", vae_name=audio)
    positive = add("positive", "CLIPTextEncode", clip=clip, text=s["prompt"])
    negative = add("negative", "CLIPTextEncode", clip=clip, text="blurry, low quality, distorted, watermark")
    cond = add("conditioning", "LTXVConditioning", positive=positive, negative=negative, frame_rate=fps)
    latent = add(
        "empty_video",
        "EmptyLTXVLatentVideo",
        width=s["width"],
        height=s["height"],
        length=frames,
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
        latent_downscale_factor=["adapter", 1],
        crop="disabled",
        use_tiled_encode=False,
        tile_size=256,
        tile_overlap=64,
        use_streaming=False,
        tile_frames=97,
    )
    audio = add(
        "empty_audio",
        "LTXVEmptyLatentAudio",
        frames_number=frames,
        frame_rate=fps,
        batch_size=1,
        audio_vae=audio_vae,
    )
    av_latent = add("av_latent", "LTXVConcatAVLatent", video_latent=["guide", 2], audio_latent=audio)
    guider = add("guider", "CFGGuider", model=model, positive=guide, negative=["guide", 1], cfg=1)
    sigmas = add("sigmas", "ManualSigmas", sigmas=_SIGMAS)
    sampler = add("sampler", "KSamplerSelect", sampler_name="euler_ancestral")
    noise = add("noise", "RandomNoise", noise_seed=s["seed"])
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
    images = add(
        "decode",
        "VAEDecodeTiled",
        samples=["crop_guides", 2],
        vae=vae,
        tile_size=512,
        overlap=64,
        temporal_size=128,
        temporal_overlap=32,
    )
    soundtrack = add("decode_audio", "LTXVAudioVAEDecode", samples=["separate", 1], audio_vae=audio_vae)
    video = add(
        "video",
        "CreateVideo",
        images=images,
        audio=soundtrack,
        fps=fps,
        bit_depth=10,
        color_space="sRGB",
        codec="none",
        chroma_subsampling="444",
    )
    add(
        "save",
        "SaveVideo",
        video=video,
        filename_prefix="zura/paint_vfx/result",
        format="mov",
        **{"format.codec": "prores"},
    )
    return g, {_GUIDE: path}
