"""Local MiniMax H3 masked environment generation for Switch X Remake."""

from math import ceil, isfinite, sqrt

DIFFUSION = "minimax_h3_ref2va_pruned_int8_convrot.safetensors"
TEXT = "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"
VIDEO_VAE = "minimax_h3_video_vae_int8_convrot.safetensors"
AUDIO_VAE = "minimax_h3_audio_vae_fp32.safetensors"
TURBO = "minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors"
CONTROL = "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors"
MAX_PIXELS = 8_388_608


def megapixel_size(width, height, value):
    """Resolve the same 32-pixel raster grid used by Studio's video selectors."""
    mp = float(value)
    if not isfinite(mp) or not 0.25 <= mp <= 8.35:
        raise ValueError("Choose a resolution between 0.25 and 8.35 MP.")
    scale = sqrt(mp * 1_000_000 / (width * height))
    snapped = [max(256, min(4096, int(size * scale / 32 + 0.5) * 32)) for size in (width, height)]
    while snapped[0] * snapped[1] > MAX_PIXELS:
        axis = int(snapped[1] > snapped[0])
        snapped[axis] -= 32
    return tuple(snapped)


def model_length(count):
    return 5 + 17 * max(0, ceil((count - 5) / 17))


# Five frames are the shortest video guide H3 can carry across a boundary.
OVERLAP_FRAMES = 5
FAST_RENDER_SIDE = 1280
FAST_REFERENCE_SIDE = 960
FAST_NATIVE_REFERENCE_SIDE = 640


def context_budget(rate, seconds, *, reduce_padding=False):
    if not isfinite(seconds) or not 0.5 <= seconds <= 8:
        raise ValueError("Choose a segment length from 0.5 to 8 seconds.")
    budget = max(OVERLAP_FRAMES + 1, round(seconds * rate))
    if reduce_padding and budget >= 22:
        # H3 allocates video tokens in 17-frame groups after the initial five.
        budget = 5 + 17 * ((budget - 5) // 17)
    return budget


def context_windows(total, rate, seconds, *, reduce_padding=False):
    """Return (source start, source count, repeated prefix) for each pass."""
    budget = context_budget(rate, seconds, reduce_padding=reduce_padding)
    start, prefix = 0, 0
    while start < total:
        count = min(budget, total - start)
        yield start, count, prefix
        if start + count == total:
            break
        start += count - OVERLAP_FRAMES
        prefix = OVERLAP_FRAMES


def generation_graph(refs, prompt, width, height, count, seed=42, steps=8, guidance=1.0, *, masked=True):
    """Source and matte are frame-indexed, aspect-fitted model guides."""
    if refs and not prompt.strip():
        prompt = "Transform the surrounding scene and its light using the supplied reference images. Preserve the original performance and camera motion."
    if not prompt.strip() or len(refs) > 4:
        raise ValueError("Describe the scene and choose up to four reference images.")
    if count < 1 or model_length(count) > 3600:
        raise ValueError("The source exceeds the native H3 latent length.")
    graph = {}

    def add(key, kind, **inputs):
        graph[key] = {"class_type": kind, "inputs": inputs}
        return [key, 0]

    model = add("model", "UNETLoader", unet_name=DIFFUSION, weight_dtype="default")
    if steps == 8:
        model = add(
            "turbo", "LoraLoaderModelOnly", model=model, lora_name=TURBO, strength_model=1.0
        )
    model = add(
        "attention", "ModelAttentionBackend", model=model, attention="comfy kitchen attention"
    )
    model = add("shift", "MiniMaxH3SigmaShift", model=model, shift_video=12.0, shift_audio=6.0)
    vae = add("vae", "VAELoader", vae_name=VIDEO_VAE)
    if masked:
        source_latent = add("source_latent", "VAEEncode", pixels=["plates", 0], vae=vae)
        model = add(
            "structure",
            "ZuraH3SourceStructure",
            model=model,
            source=source_latent,
            replace=["plates", 1],
            strength=guidance,
        )
    images = {
        f"ref_images.ref_image_{i}": add(f"ref_{i}", "LoadImage", image=f)
        for i, f in enumerate(refs)
    }
    positive = add(
        "scene",
        "MiniMaxH3ReferenceToVideo",
        clip=add("text", "CLIPLoader", clip_name=TEXT, type="minimax", device="default"),
        vae=vae,
        audio_vae=add("audio_vae", "VAELoader", vae_name=AUDIO_VAE),
        prompt=prompt,
        width=width,
        height=height,
        ref_image_size="match",
        length=model_length(count),
        **{"ref_videos.ref_video_0": ["plates", 2 if masked else 0]},
        **images,
    )
    samples = add(
        "sample",
        "SamplerCustomAdvanced",
        latent_image=["scene", 1],
        noise=add("noise", "RandomNoise", noise_seed=seed),
        guider=add("guide", "BasicGuider", model=model, conditioning=positive),
        sampler=add("sampler", "KSamplerSelect", sampler_name="res_multistep"),
        sigmas=add(
            "schedule",
            "BasicScheduler",
            model=["shift", 0],
            scheduler="simple" if steps == 8 else "beta",
            steps=steps,
            denoise=1.0,
        ),
    )
    add("decode", "VAEDecode", samples=samples, vae=vae)
    return graph
