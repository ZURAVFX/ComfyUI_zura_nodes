"""Rebuild native image recipes before opening or transferring any reference."""

import json
import math
from pathlib import Path

from .director_cloud_graph import _media_name
from .director_shared_jobs import recipe

_KLEIN = ("flux-2-klein-9b", "qwen_3_8b_fp4mixed", "flux2-vae", "flux2", 4)
_FLUX3 = (
    "flux3-image-klein-int8-convrot",
    "qwen3vl_4b_int8_convrot",
    "flux2-vae",
    "flux3",
    10,
)
_MODELS = {
    "zimage": ("z_image_turbo_bf16", "qwen_3_4b", "ae", "lumina2", 0),
    "flux2bf16": _KLEIN,
    "flux2": ("flux-2-klein-9b-fp8", *_KLEIN[1:]),
    "flux2devedit": (
        "flux2-dev-nvfp4",
        "mistral_3_small_flux2_fp8",
        "flux2-vae",
        "flux2",
        4,
    ),
    "flux3": _FLUX3,
    "flux3bf16": ("flux3-image-klein-bf16", *_FLUX3[1:]),
    "qwen2511": (
        "qwen_image_edit_2511_int8_convrot",
        "qwen_2.5_vl_7b_fp8_scaled",
        "qwen_image_vae",
        "qwen_image",
        3,
    ),
    "qwen21edit": (
        "qwen_image_2.1_int8_convrot",
        "qwen3vl_8b_int8_convrot",
        "qwen_image_2.1_vae_bf16",
        "qwen_image",
        10,
    ),
    "ph3edit": (
        "minimax_h3_fl2va_pruned_int8_convrot",
        "p-h3-image_text_encoder_int8_convrot",
        "p-h3-image_vae_int8_convrot",
        "minimax",
        8,
    ),
}
_EDIT = {
    "klein9b": "flux2",
    "klein9bbf16": "flux2bf16",
    "flux3edit": "flux3",
    "flux3editbf16": "flux3bf16",
}
_MODELS.update({key: _MODELS[target] for key, target in _EDIT.items()})
_PANORAMA_ADAPTER = "flux-2-klein-9B-360-erp-outpaint-lora_V1.safetensors"
_QWEN_PANORAMA_ADAPTER = "Gogodr__qwen-image-21-edit-pano360-lora__pano360_qwen21_edit_v1.safetensors"


def _size(fields, grid=1, pixels=16 * 1024**2, limit=16384):
    width, height = fields.get("width"), fields.get("height")
    if (
        not all(
            type(n) is int and (256 if grid > 1 else 1) <= n <= limit and n % grid == 0
            for n in (width, height)
        )
        or width * height > pixels
    ):
        raise ValueError("Choose dimensions within this image model’s size limits.")
    return width, height


def _clean(graph):
    if not isinstance(graph, dict) or not 10 <= len(graph) <= 64:
        raise ValueError("Choose a Studio image recipe.")
    clean = {}
    for name, node in graph.items():
        if (
            not isinstance(node, dict)
            or set(node) - {"inputs", "class_type", "_meta"}
            or not isinstance(node.get("inputs"), dict)
            or not isinstance(node.get("_meta", {}), dict)
            or set(node.get("_meta", {})) - {"title"}
            or not isinstance(node.get("_meta", {}).get("title", ""), str)
        ):
            raise ValueError("Unexpected image workflow fields.")
        clean[name] = {"class_type": node.get("class_type"), "inputs": node["inputs"]}
    return clean


def compile_image(graph):
    """Only the exact local graph, including ordered conditioning and source restoration."""
    clean = _clean(graph)

    def fields(name):
        return clean.get(name, {}).get("inputs", {})

    layered = "save_layer" in clean
    prefix = fields("save").get("filename_prefix")
    unet = fields("model").get("unet_name")
    model = next(
        (
            key
            for key, bundle in _MODELS.items()
            if unet == bundle[0] + ".safetensors"
            and (
                (layered and (key in _EDIT or key in ("ph3edit", "qwen2511", "qwen21edit", "flux2devedit")))
                or (not layered and isinstance(prefix, str) and prefix.endswith("/" + key))
            )
        ),
        None,
    )
    if not model:
        raise ValueError("Choose a supported native Studio image model.")
    _, text, vae, kind, maximum = _MODELS[model]
    count = sum(node["class_type"] == "LoadImage" for node in clean.values())
    editing = "output_size" in clean
    if count > maximum or (
        (editing or model in _EDIT or model in ("ph3edit", "qwen2511", "qwen21edit", "flux2devedit"))
        and not count
    ):
        raise ValueError("Check the image and reference count for this model.")
    seed = fields("noise").get("noise_seed") if kind in ("flux2", "minimax") else fields("sample").get("seed")
    prompt = (
        fields("expand_prompt").get("prompt")
        if kind in ("flux3", "minimax")
        else fields("prompt").get("prompt" if kind == "qwen_image" else "text")
    )
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 66000:
        raise ValueError("Enter an image prompt up to 65,536 characters.")
    if type(seed) is not int or not 0 <= seed <= 2**53 - 1:
        raise ValueError("Choose a non-negative whole seed.")
    width, height = _size(
        fields("source_size" if count else "size"),
        32 if model in ("ph3edit", "qwen21edit") else 16,
        (16 if model == "ph3edit" else 8) * 1024**2,
        4096 if model == "qwen21edit" else 8192,
    )
    expected = {}

    def node(key, cls, **inputs):
        expected[key] = {"class_type": cls, "inputs": inputs}
        return [key, 0]

    def scale(key, image, w=width, h=height, crop="disabled"):
        return node(
            key,
            "ImageScale",
            image=image,
            upscale_method="lanczos",
            width=w,
            height=h,
            crop=crop,
        )

    def encoder(key, name):
        return node(
            key,
            "CLIPLoader",
            clip_name=name + ".safetensors",
            type=kind,
            device="default",
        )

    base = node("model", "UNETLoader", unet_name=unet, weight_dtype="default")
    qwen_panorama = "custom_image_lora_1" in clean and model == "qwen21edit"
    if qwen_panorama and (width != height * 2 or not editing or layered):
        raise ValueError("Use a 2:1 panorama canvas for the Qwen 360° adapter.")
    if (
        "custom_image_lora_1" in clean
        and (qwen_panorama or model in ("flux2", "flux2bf16", "klein9b", "klein9bbf16"))
        and editing
        and not layered
    ):
        base = node(
            "custom_image_lora_1",
            "LoraLoaderModelOnly",
            model=base,
            lora_name=_QWEN_PANORAMA_ADAPTER if qwen_panorama else _PANORAMA_ADAPTER,
            strength_model=1 if qwen_panorama else 0.9,
        )
    clip = encoder("text", text)
    decoder = node("vae", "VAELoader", vae_name=vae + ".safetensors")
    images, batch = {}, {}
    if count:
        node("source_size_pixels", "GetImageSize", image=["source_size", 0])
    for i in range(1, count + 1):
        key = f"reference_{i}"
        name = _media_name(fields(key).get("image"), "image")
        if Path(name).suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
            raise ValueError("Choose a PNG, JPEG or WebP reference.")
        image = node(key, "LoadImage", image=name)
        if i == 1:
            image = scale("source_size", image)
        if kind in ("flux3", "minimax"):
            batch[f"images.image{i - 1}"] = image if i == 1 else scale(f"prompt_reference_{i}", image)
        if i > 1 and kind != "minimax":
            image = scale(
                f"reference_size_{i}" if model == "qwen21edit" else f"reference_working_{i}",
                image,
            )
        field = (
            f"image{i}"
            if model == "qwen2511"
            else f"images.image_{i}"
            if model in ("ph3edit", "qwen21edit")
            else f"images.image{i - 1}"
        )
        images[field] = image

    if batch:
        node("prompt_images", "BatchImagesNode", **batch)
    if model == "ph3edit":
        base = node(
            "image_adapter",
            "LoraLoaderBypassModelOnly",
            model=base,
            lora_name="p-h3-image_lora_bf16.safetensors",
            strength_model=1,
        )
        base = node("sampling", "MiniMaxH3SigmaShift", model=base, shift_video=1, shift_audio=1)
        expansion = encoder("prompt_encoder", "p-h3-image_prompt_upsampler_w4a8")
        expanded = node(
            "expand_prompt",
            "TextGenerate",
            clip=expansion,
            image=["prompt_images", 0],
            prompt=prompt,
            max_length=3072,
            sampling_mode="off",
            thinking=False,
            use_default_template=True,
            mtp="auto",
        )
        positive = node(
            "prompt",
            "PH3ImageConditioning",
            clip=clip,
            vae=decoder,
            prompt=expanded,
            width=width,
            height=height,
            **images,
        )
        latent = ["prompt", 1]
    elif model == "qwen21edit":
        base = node(
            "reference_cache",
            "QwenImage21Cache",
            model=base,
            device="cpu",
            dtype="default",
        )
        positive = node(
            "prompt",
            "TextEncodeQwenImage21",
            clip=clip,
            vae=decoder,
            prompt=prompt,
            negative_prompt="",
            resolution=0,
            **images,
        )
        negative, latent, steps = ["prompt", 1], ["prompt", 2], 40
    elif model == "qwen2511":
        base = node(
            "lightning",
            "LoraLoaderModelOnly",
            model=base,
            lora_name="Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors",
            strength_model=1,
        )
        base = node("sampling", "ModelSamplingAuraFlow", model=base, shift=3.1)
        base = node("cfg_norm", "CFGNorm", model=base, strength=1)
        positive = node("prompt", "TextEncodeQwenImageEditPlus", clip=clip, prompt=prompt, **images)
        negative = node("negative", "TextEncodeQwenImageEditPlus", clip=clip, prompt="", **images)
        for i, image in enumerate(images.values(), 1):
            encoded = node(
                "size" if i == 1 else f"reference_latent_{i}",
                "VAEEncode",
                pixels=image,
                vae=decoder,
            )
            positive = node(
                f"positive_reference_{i}",
                "ReferenceLatent",
                conditioning=positive,
                latent=encoded,
            )
            negative = node(
                f"negative_reference_{i}",
                "ReferenceLatent",
                conditioning=negative,
                latent=encoded,
            )
        latent, steps = ["size", 0], 4
    else:
        if kind == "flux3":
            expansion = encoder("prompt_encoder", "qwen3.5_9b_flux3_prompt_upsampler_w4a8")
            systems = json.loads(
                (Path(__file__).resolve().parents[1] / "web/flux3_prompt_upsampling.json").read_text(
                    encoding="utf8"
                )
            )
            sampling = {
                "temperature": 1,
                "top_k": 1,
                "top_p": 0.95,
                "min_p": 0,
                "repetition_penalty": 1,
                "seed": seed,
                "presence_penalty": 0,
            }
            prompt = node(
                "expand_prompt",
                "TextGenerate",
                clip=expansion,
                prompt=prompt,
                system_prompt=systems["i2i" if count else "t2i"],
                max_length=3584,
                sampling_mode="on",
                thinking=False,
                use_default_template=True,
                mtp="off",
                **({"image": ["prompt_images", 0]} if count else {}),
                **{"sampling_mode." + k: v for k, v in sampling.items()},
            )
            base = node(
                "sampling",
                "ModelSamplingFlux",
                model=base,
                max_shift=math.log(16),
                base_shift=math.log(16),
                width=width,
                height=height,
            )
            steps = 16
        elif model == "zimage":
            base = node("sampling", "ModelSamplingAuraFlow", model=base, shift=3)
            steps = 9
        positive = node("prompt", "CLIPTextEncode", clip=clip, text=prompt)
        negative = node("negative", "ConditioningZeroOut", conditioning=positive)
        if count:
            positive = node(
                "references",
                "ReferenceMultiLatent",
                positive=positive,
                negative=negative,
                vae=decoder,
                resolution="keep resolution",
                **images,
            )
            negative, latent = ["references", 1], ["references", 2]
        else:
            latent = node(
                "size",
                "EmptySD3LatentImage" if model == "zimage" else "EmptyFlux2LatentImage",
                width=width,
                height=height,
                batch_size=1,
            )
    if kind in ("flux2", "minimax"):
        if model == "flux2devedit":
            positive = node("guidance", "FluxGuidance", conditioning=positive, guidance=4)
        noise = node("noise", "RandomNoise", noise_seed=seed)
        guider = node("guider", "BasicGuider", model=base, conditioning=positive)
        sampler = node("sampler", "KSamplerSelect", sampler_name="euler")
        if model == "ph3edit":
            schedule = node(
                "schedule",
                "ManualSigmas",
                sigmas="1.0, 0.984753, 0.967905, 0.951688, 0.925372, 0.881923, 0.810083, 0.528718, 0.0",
            )
        else:
            schedule = node(
                "schedule",
                "Flux2Scheduler",
                steps=20 if model == "flux2devedit" else 4,
                width=width,
                height=height,
            )
        samples = node(
            "sample",
            "SamplerCustomAdvanced",
            noise=noise,
            guider=guider,
            sampler=sampler,
            sigmas=schedule,
            latent_image=latent,
        )
    else:
        samples = node(
            "sample",
            "KSampler",
            model=base,
            positive=positive,
            negative=negative,
            latent_image=latent,
            seed=seed,
            steps=steps,
            cfg=1,
            sampler_name="euler",
            scheduler="simple",
            denoise=1,
        )
    if model == "qwen21edit":
        decoded = node(
            "decode",
            "VAEDecodeTiled",
            samples=samples,
            vae=decoder,
            tile_size=512,
            overlap=64,
            temporal_size=64,
            temporal_overlap=8,
        )
    else:
        decoded = node("decode", "VAEDecode", samples=samples, vae=decoder)
    image = decoded
    if editing:
        width, height = _size(fields("output_size"))
        image = scale("output_size", decoded, width, height)
    if layered:
        node(
            "save_layer",
            "SaveImage",
            images=image,
            filename_prefix="zura_working_layers/source",
        )
    source = (width, height)
    if "delivery_size" in clean:
        width, height = _size(
            fields("delivery_size"),
            pixels=(16 if editing else 8) * 1024**2,
            limit=16384 if editing else 8192,
        )
        crop = "disabled" if editing and fields("delivery_size").get("crop") == "disabled" else "center"
        image = scale("delivery_size", decoded, width, height, crop)
    if qwen_panorama and (source[0] != source[1] * 2 or width != height * 2):
        raise ValueError("Keep the Qwen 360° panorama output at 2:1.")
    if layered:
        target = "zura_working_layers/intermediate"
    else:
        target = ("ZURA STUDIO/images/" if model in ("ph3edit", "qwen21edit") else "zura_images/") + model
    node("save", "SaveImage", images=image, filename_prefix=target)
    if recipe(clean, {}) != recipe(expected, {}):
        raise ValueError("The shared recipe does not match this Studio image. Use Local for these settings.")
    report = {
        "model": model,
        "engine": model,
        "width": width,
        "height": height,
        "seed": seed,
        "nodeCount": len(expected),
        "sharedNodeCount": len(expected),
        "mediaCount": count,
        "sharedMediaCount": count,
        "bytes": 0,
        "sharedBytes": 0,
        "layered": layered,
        "sourceWidth": source[0],
        "sourceHeight": source[1],
    }
    return expected, report
