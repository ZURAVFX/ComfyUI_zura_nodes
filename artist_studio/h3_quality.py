"""Matched local MiniMax H3 video settings. Full sampling omits only Turbo."""
import math

H3_REF2VA = "minimax_h3_ref2va_pruned_int8_convrot.safetensors"
H3_FL2VA = "minimax_h3_fl2va_pruned_int8_convrot.safetensors"
H3_TURBO = "minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors"


def h3_steps(value=None):
    try:
        steps = float(value)
    except (ValueError, TypeError, OverflowError):
        return 10
    if steps == 40:
        return 40
    return min(15, max(10, math.floor(steps + .5))) if math.isfinite(steps) else 10


def h3_turbo_model(graph, base, steps):
    if h3_steps(steps) == 40:
        return base
    graph["turbo"] = dict(class_type="LoraLoaderModelOnly", inputs=dict(
        model=base, lora_name=H3_TURBO, strength_model=1.0))
    return ["turbo", 0]


def h3_quality_model(graph, base, steps):
    model = h3_turbo_model(graph, base, steps)
    graph["shift"] = dict(class_type="MiniMaxH3SigmaShift", inputs=dict(
        model=model, shift_video=12.0, shift_audio=3.0))
    return ["shift", 0]
