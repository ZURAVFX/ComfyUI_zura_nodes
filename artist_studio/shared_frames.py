"""Recognise only the native Studio SDR endpoint graphs on the shared queue.

The browser builds the same sampler graph used locally. Check every input and
link against that recipe *before* reading media, then change only the stock
model paths and the delivery node. Never upload arbitrary graph attachments.
"""

import re
from pathlib import Path

from PIL import Image

_MODELS = {
    "h3": (
        "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
        "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
        "minimax_h3_video_vae_int8_convrot.safetensors",
        "minimax_h3_audio_vae_fp32.safetensors",
    ),
    "ltx": (
        "ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors",
        "gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors",
        "ltx-2.5-video-vae-conv-bf16.safetensors",
        "ltx-2.5-audio-vae-bf16.safetensors",
    ),
}
_PREFIX = {"wan": "zura/first_last/wan", "h3": "zura/first_last/result", "ltx": "zura/first_last/ltx/result"}
_MODEL_KEY = {
    "UNETLoader": "unet_name",
    "CLIPLoader": "clip_name",
    "LoraLoaderModelOnly": "lora_name",
    "VAELoader": "vae_name",
}
_SIGMAS = "1.0,0.99375,0.9875,0.98125,0.975,0.909375,0.725,0.421875,0.0"


def _require(ok, message="Use an unmodified First & Last Frame SDR recipe for Shared Cloud."):
    if not ok:
        raise ValueError(message)


def _same(actual, expected):
    # Python's ordinary equality would also accept False as a node port zero.
    if type(actual) is not type(expected):
        return False
    if isinstance(expected, dict):
        return actual.keys() == expected.keys() and all(_same(actual[k], v) for k, v in expected.items())
    if isinstance(expected, list):
        return len(actual) == len(expected) and all(_same(a, b) for a, b in zip(actual, expected))
    return actual == expected


def _integer(value, low, high):
    return type(value) is int and low <= value <= high


def _validated(graph):
    _require(isinstance(graph, dict) and 10 <= len(graph) <= 40)
    for key, node in graph.items():
        _require(
            isinstance(key, str)
            and isinstance(node, dict)
            and not node.keys() - {"class_type", "inputs", "_meta"}
        )
        _require(isinstance(node.get("inputs"), dict) and isinstance(node.get("class_type"), str))
        meta = node.get("_meta", {})
        _require(
            isinstance(meta, dict) and not meta.keys() - {"title"} and isinstance(meta.get("title", ""), str)
        )

    checked = {}

    def read(key, field):
        _require(key in graph and field in graph[key]["inputs"])
        return graph[key]["inputs"][field]

    def require_node(key, kind, **inputs):
        _require(
            key in graph and graph[key]["class_type"] == kind and _same(graph[key]["inputs"], inputs),
            f"Use the standard First & Last Frame settings for {key}.",
        )
        checked[key] = {"class_type": kind, "inputs": inputs}
        return [key, 0]

    def attention(key, model):
        if key not in graph:
            return model
        method = read(key, "attention")
        _require(method in ("comfy kitchen attention", "pytorch attention"))
        return require_node(key, "ModelAttentionBackend", model=model, attention=method)

    prefix = read("save", "filename_prefix")
    engine = next((name for name, value in _PREFIX.items() if value == prefix), None)
    _require(engine is not None)
    native = "empty_video" if engine == "ltx" else "endpoints"
    width, height, frames = (read(native, key) for key in ("width", "height", "length"))
    grid = 16 if engine == "wan" else 32
    _require(
        all(_integer(n, 256, 4096) and n % grid == 0 for n in (width, height)) and width * height <= 8_388_608,
        "Choose a supported processing size for this engine.",
    )
    minimum, maximum, step = {"h3": (22, 362, 17), "ltx": (9, 361, 8), "wan": (9, 361, 4)}[engine]
    _require(
        _integer(frames, minimum, maximum) and (frames - minimum) % step == 0,
        "Use the engine's native frame grid.",
    )
    prompt = read("endpoints", "prompt") if engine == "h3" else read("positive", "text")
    _require(isinstance(prompt, str) and bool(prompt.strip()), "Describe your shot first.")
    seed = read("high_sample", "noise_seed") if engine == "wan" else read("noise", "noise_seed")
    _require(_integer(seed, 0, 2**53 - 1), "Choose a valid seed.")

    restore = "restore_output" in graph
    ow, oh = (read("restore_output", key) for key in ("width", "height")) if restore else (width, height)
    _require(_integer(ow, 2, width) and _integer(oh, 2, height) and not (ow % 2 or oh % 2))
    crop = read("fit_first", "crop")
    _require(crop in ("center", "disabled") and (not restore or crop == "disabled"))
    last = "last" in graph
    for key in ("first", "last") if last else ("first",):
        path = read(key, "image")
        _require(
            isinstance(path, str)
            and re.fullmatch(r"zura_frames/[^/:\\\[\]\x00-\x1f]+\.(?i:png|jpe?g|webp)", path)
            and not re.match(
                r"(?i)zura_frames/(?:con|prn|aux|nul|conin[$]|conout[$]|(?:com|lpt)[1-9¹²³]) *[.]", path
            ),
            "Re-add a PNG, JPEG or WebP in First & Last Frame.",
        )
        image = require_node(key, "LoadImage", image=path)
        if key == "last" and crop == "disabled":
            image = require_node(
                "source_last",
                "ImageScale",
                image=image,
                upscale_method="lanczos",
                width=ow,
                height=oh,
                crop="center",
            )
        require_node(
            "fit_" + key,
            "ImageScale",
            image=image,
            upscale_method="lanczos",
            width=width,
            height=height,
            crop=crop,
        )

    if engine == "wan":
        _wan(require_node, read, attention, graph, width, height, frames, prompt, seed, last)
        sound = {}
    else:
        model, text, video_vae, audio_vae = _MODELS[engine]
        link = require_node("model", "UNETLoader", unet_name=model, weight_dtype="default")
        if engine == "h3":
            link = require_node(
                "turbo",
                "LoraLoaderModelOnly",
                model=link,
                lora_name="minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
                strength_model=1,
            )
        link = attention("attention", link)
        require_node(
            "text", "CLIPLoader", clip_name=text, type="minimax" if engine == "h3" else "ltxv", device="default"
        )
        require_node("video_vae", "VAELoader", vae_name=video_vae)
        require_node("audio_vae", "VAELoader", vae_name=audio_vae)
        require_node("noise", "RandomNoise", noise_seed=seed)
        if engine == "h3":
            _h3(require_node, read, link, width, height, frames, prompt, last)
        else:
            _ltx(require_node, link, width, height, frames, prompt, last)
        sound = {"audio": ["decode_audio", 0]}

    images = ["decode", 0]
    if restore:
        images = require_node(
            "restore_output",
            "ImageScale",
            image=images,
            upscale_method="lanczos",
            width=ow,
            height=oh,
            crop="disabled",
        )
    require_node(
        "video", "CreateVideo", images=images, **sound, fps=24, bit_depth=8, color_space="sRGB", codec="none"
    )
    require_node("save", "ZuraSaveProRes4444", video=["video", 0], filename_prefix=prefix)
    _require(
        checked.keys() == graph.keys(),
        "Use Local for additional nodes, custom adapters or a reference soundtrack.",
    )
    delivery = {"frames": frames, "fps": 24, "width": ow, "height": oh, "silent": engine == "wan"}
    return engine, checked, delivery


def _wan(node, read, attention, graph, width, height, frames, prompt, seed, last):
    text = node(
        "text", "CLIPLoader", clip_name="umt5_xxl_fp8_e4m3fn_scaled.safetensors", type="wan", device="default"
    )
    positive = node("positive", "CLIPTextEncode", clip=text, text=prompt)
    negative = read("negative", "text")
    _require(isinstance(negative, str))
    neg = node("negative", "CLIPTextEncode", clip=text, text=negative)
    vae = node("vae", "VAELoader", vae_name="wan_2.1_vae.safetensors")
    end = {"end_image": ["fit_last", 0]} if last else {}
    node(
        "endpoints",
        "WanFirstLastFrameToVideo",
        positive=positive,
        negative=neg,
        vae=vae,
        width=width,
        height=height,
        length=frames,
        batch_size=1,
        start_image=["fit_first", 0],
        **end,
    )
    dtype = read("high_model", "weight_dtype")
    _require(dtype in ("default", "fp8_e4m3fn_fast"))
    for stage in ("high", "low"):
        model_id = stage + "_model"
        file = f"wan2.2_i2v_{stage}_noise_14B_fp8_scaled.safetensors"
        selected = read(model_id, "unet_name")
        _require(selected in (file, "WAN\\" + file, "WAN/" + file))
        model = node(model_id, "UNETLoader", unet_name=selected, weight_dtype=dtype)
        turbo = node(
            stage + "_turbo",
            "LoraLoaderModelOnly",
            model=model,
            lora_name=f"wan2.2_i2v_lightx2v_4steps_lora_v1_{stage}_noise.safetensors",
            strength_model=1,
        )
        shifted = node(stage + "_shift", "ModelSamplingSD3", model=turbo, shift=5)
        high = stage == "high"
        enabled = "enable" if high else "disable"
        node(
            stage + "_sample",
            "KSamplerAdvanced",
            model=attention(stage + "_attention", shifted),
            add_noise=enabled,
            noise_seed=seed,
            steps=4,
            cfg=1,
            sampler_name="euler",
            scheduler="simple",
            positive=["endpoints", 0],
            negative=["endpoints", 1],
            latent_image=["endpoints", 2] if high else ["high_sample", 0],
            start_at_step=0 if high else 2,
            end_at_step=2 if high else 4,
            return_with_leftover_noise=enabled,
        )
    decode = graph.get("decode", {}).get("class_type")
    _require(decode in ("VAEDecode", "VAEDecodeTiled"))
    tiles = (
        {"tile_size": 512, "overlap": 64, "temporal_size": 64, "temporal_overlap": 8}
        if decode == "VAEDecodeTiled"
        else {}
    )
    node("decode", decode, samples=["low_sample", 0], vae=vae, **tiles)


def _sample(node, latent, sigmas, sampler):
    node("sampler", "KSamplerSelect", sampler_name=sampler)
    return node(
        "sample",
        "SamplerCustomAdvanced",
        noise=["noise", 0],
        guider=["guider", 0],
        sampler=["sampler", 0],
        sigmas=sigmas,
        latent_image=latent,
    )


def _h3(node, read, model, width, height, frames, prompt, last):
    end = {"last_frame": ["fit_last", 0]} if last else {}
    positive = node(
        "endpoints",
        "MiniMaxH3ImageToVideo",
        clip=["text", 0],
        vae=["video_vae", 0],
        prompt=prompt,
        width=width,
        height=height,
        length=frames,
        first_frame=["fit_first", 0],
        **end,
    )
    node("guider", "BasicGuider", model=model, conditioning=positive)
    steps = read("scheduler", "steps")
    _require(_integer(steps, 4, 40), "Choose 4 to 40 H3 sampling steps.")
    sigmas = node("scheduler", "BasicScheduler", model=model, scheduler="simple", steps=steps, denoise=1)
    samples = _sample(node, ["endpoints", 1], sigmas, "res_multistep")
    node("decode", "VAEDecode", samples=samples, vae=["video_vae", 0])
    node("decode_audio", "VAEDecodeAudio", samples=samples, vae=["audio_vae", 0])


def _ltx(node, model, width, height, frames, prompt, last):
    positive = node("positive", "CLIPTextEncode", clip=["text", 0], text=prompt)
    negative = node("negative", "CLIPTextEncode", clip=["text", 0], text="")
    node("conditioning", "LTXVConditioning", positive=positive, negative=negative, frame_rate=24)
    video = node("empty_video", "EmptyLTXVLatentVideo", width=width, height=height, length=frames, batch_size=1)
    vae = ["video_vae", 0]
    first = node("preprocess_first", "LTXVPreprocess", image=["fit_first", 0], img_compression=18)
    latent = node(
        "guide_first", "LTXVImgToVideoInplace", vae=vae, image=first, latent=video, strength=0.7, bypass=False
    )
    pos, neg = ["conditioning", 0], ["conditioning", 1]
    if last:
        end = node("preprocess_last", "LTXVPreprocess", image=["fit_last", 0], img_compression=18)
        pos = node(
            "guide_last",
            "LTXVAddGuide",
            positive=pos,
            negative=neg,
            vae=vae,
            latent=latent,
            image=end,
            frame_idx=frames - 1,
            strength=1,
        )
        neg, latent = ["guide_last", 1], ["guide_last", 2]
    audio = node(
        "empty_audio",
        "LTXVEmptyLatentAudio",
        frames_number=frames,
        frame_rate=24,
        batch_size=1,
        audio_vae=["audio_vae", 0],
    )
    av = node("av_latent", "LTXVConcatAVLatent", video_latent=latent, audio_latent=audio)
    node("guider", "CFGGuider", model=model, positive=pos, negative=neg, cfg=1)
    sigmas = node("sigmas", "ManualSigmas", sigmas=_SIGMAS)
    samples = _sample(node, av, sigmas, "euler_ancestral")
    node("separate", "LTXVSeparateAVLatent", av_latent=samples)
    node("crop_guides", "LTXVCropGuides", positive=pos, negative=neg, latent=["separate", 0])
    node(
        "decode",
        "VAEDecodeTiled",
        samples=["crop_guides", 2],
        vae=vae,
        tile_size=512,
        overlap=64,
        temporal_size=128,
        temporal_overlap=32,
    )
    node("decode_audio", "LTXVAudioVAEDecode", samples=["separate", 1], audio_vae=["audio_vae", 0])


def _files(checked, root):
    root = Path(root).resolve()
    files = {}
    for key in ("first", "last"):
        if key not in checked:
            continue
        name = checked[key]["inputs"]["image"]
        if name in files:
            continue
        path = root / name
        try:
            _require(
                path.resolve() == path
                and not path.is_symlink()
                and path.is_file()
                and path.stat().st_nlink == 1
                and 0 < path.stat().st_size <= 50_000_000,
                "Use a regular First & Last Frame still up to 50 MB.",
            )
            with Image.open(path) as image:
                _require(
                    image.format in {"PNG", "JPEG", "WEBP"}
                    and image.width * image.height <= 64_000_000
                    and max(image.size) <= 16384
                    and getattr(image, "n_frames", 1) == 1,
                    "Use one PNG, JPEG or WebP still up to 64 MP and 16,384 pixels per side.",
                )
                image.verify()
        except (OSError, RuntimeError, SyntaxError, Image.DecompressionBombError) as exc:
            raise ValueError("One endpoint image is missing or unreadable. Add it again.") from exc
        files[name] = path
    return files


def frame_delivery(graph):
    return _validated(graph)[2]


def frame_media(graph, root):
    return _files(_validated(graph)[1], root)


def describe_frames(graph, root):
    engine, checked, _ = _validated(graph)
    files = _files(checked, root)
    models = {
        node["inputs"][_MODEL_KEY[node["class_type"]]].replace(chr(92), "/").split("/")[-1]
        for node in checked.values()
        if node["class_type"] in _MODEL_KEY
    }
    return {
        "engine": engine,
        "models": sorted(models),
        "nodes": sorted({n["class_type"] for n in checked.values()}),
        "nodeCount": len(checked),
        "mediaCount": len(files),
        "bytes": sum(p.stat().st_size for p in files.values()),
    }


def compile_frames(graph, root, workdir):
    """The staged input directory already contains the original stills."""
    engine, workflow, _ = _validated(graph)
    files = _files(workflow, root)
    if engine == "wan":
        for stage in ("high", "low"):
            inputs = workflow[stage + "_model"]["inputs"]
            inputs["unet_name"] = inputs["unet_name"].replace(chr(92), "/").split("/")[-1]
    workflow["video"]["inputs"].update(bit_depth=10, chroma_subsampling="444")
    workflow["save"] = {
        "class_type": "SaveVideo",
        "inputs": {
            "video": ["video", 0],
            "filename_prefix": _PREFIX[engine],
            "format": "mov",
            "format.codec": "prores",
        },
    }
    return workflow, files
