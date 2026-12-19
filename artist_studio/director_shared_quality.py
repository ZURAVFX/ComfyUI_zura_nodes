"""Optional sampling choices for compiled, shared Comfy Cloud Director graphs."""

_LTX_DISTILLED = "ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors"
_LTX_BF16 = "ltx-2.5-22b-distilled-transformer-bf16.safetensors"
_LTX_TEXT = "gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors"
_LTX_TEXT_BF16 = "gemma4-12b-with-proj-ltx-2.5-bf16.safetensors"
_H3_VAE = "minimax_h3_video_vae_int8_convrot.safetensors"
_H3_FP16 = "minimax_h3_video_vae_fp16.safetensors"
_H3_TURBO = {
    "minimax_h3_fl2va_pruned_int8_convrot.safetensors": "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
    "minimax_h3_ref2va_pruned_int8_convrot.safetensors": "minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors",
}


def apply_quality(workflow, engine, quality=None):
    """Change only requested settings. Call before resolving any adapter aliases."""
    if quality is None:
        quality = {}
    if engine not in ("h3", "ltx") or not isinstance(quality, dict) or quality.keys() - {"precision", "speed"}:
        raise ValueError("Choose a supported Director quality setting.")
    precision, speed = quality.get("precision", "match"), quality.get("speed", "match")
    if precision not in ("match", "high") or speed not in ("match", "quality"):
        raise ValueError("Choose a supported Director precision and speed.")
    if precision == speed == "match":
        return workflow

    def inputs(key, kind):
        node = workflow.get(key)
        if not isinstance(node, dict) or node.get("class_type") != kind or not isinstance(node.get("inputs"), dict):
            raise ValueError("Use the standard Director graph to change quality.")
        return node["inputs"]

    model = inputs("model", "UNETLoader")
    name = model.get("unet_name")
    if engine == "ltx":
        if speed != "match":
            raise ValueError("LTX 2.5 Director uses a distilled model with no separate Turbo LoRA to remove.")
        text = inputs("text", "CLIPLoader")
        if name != _LTX_DISTILLED or text.get("clip_name") != _LTX_TEXT:
            raise ValueError("Use the standard LTX 2.5 distilled model to select BF16.")
        text["clip_name"] = _LTX_TEXT_BF16
        workflow["text"]["_meta"] = {"title": "LTX 2.5 text encoder BF16"}
        model["unet_name"] = _LTX_BF16
        workflow["model"]["_meta"] = {"title": "LTX 2.5 distilled BF16"}
        return workflow

    if name not in _H3_TURBO:
        raise ValueError("Choose a supported H3 Director model.")
    vae = inputs("video_vae", "VAELoader")
    if precision == "high" and vae.get("vae_name") != _H3_VAE:
        raise ValueError("Use the standard H3 video VAE to select FP16.")
    if speed == "quality":
        turbo = inputs("turbo", "LoraLoaderModelOnly")
        schedule = inputs("scheduler", "BasicScheduler")
        shift = inputs("cloud_shift", "MiniMaxH3SigmaShift")
        sampler = inputs("sampler", "KSamplerSelect")
        inputs("guider", "BasicGuider")
        # MiniMax H3 Director's native non-Turbo RenderSettings use 20 steps,
        # res_multistep and simple scheduling with video/audio shifts of 12/3.
        # Bypass only the known speed adapter, never an arbitrary guide adapter.
        downstream = inputs("attention", "ModelAttentionBackend") if "attention" in workflow else shift
        if (turbo.get("model") != ["model", 0] or turbo.get("lora_name") != _H3_TURBO[name]
                or downstream.get("model") != ["turbo", 0]
                or ("attention" in workflow and shift.get("model") != ["attention", 0])
                or (shift.get("shift_video"), shift.get("shift_audio")) != (12, 3)
                or schedule.get("model") != ["cloud_shift", 0]
                or schedule.get("denoise") != 1
                or sampler.get("sampler_name") != "res_multistep"
                or sum(v == ["turbo", 0] for node in workflow.values() for v in node["inputs"].values()) != 1):
            raise ValueError("Use the standard H3 Director sampling chain to switch off Turbo.")
        downstream["model"] = ["model", 0]
        del workflow["turbo"]
        schedule.update(steps=20, scheduler="simple")
    if precision == "high":
        vae["vae_name"] = _H3_FP16
        workflow["video_vae"]["_meta"] = {"title": "H3 video VAE FP16"}
    return workflow
