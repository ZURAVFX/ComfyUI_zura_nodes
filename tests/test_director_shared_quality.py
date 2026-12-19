"""Check shared quality changes without accessing a cloud account."""
from copy import deepcopy
from pathlib import Path
import runpy
import unittest

apply_quality = runpy.run_path(str(Path(__file__).resolve().parents[1] /
                                  "artist_studio/director_shared_quality.py"))["apply_quality"]


def node(kind, **fields):
    return {"class_type": kind, "inputs": fields}


def h3():
    return {
        "model": node("UNETLoader", unet_name="minimax_h3_fl2va_pruned_int8_convrot.safetensors"),
        "turbo": node("LoraLoaderModelOnly", model=["model", 0],
                      lora_name="minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors"),
        "attention": node("ModelAttentionBackend", model=["turbo", 0]),
        "cloud_shift": node("MiniMaxH3SigmaShift", model=["attention", 0], shift_video=12, shift_audio=3),
        "video_vae": node("VAELoader", vae_name="minimax_h3_video_vae_int8_convrot.safetensors"),
        "scheduler": node("BasicScheduler", model=["cloud_shift", 0], scheduler="simple", steps=8, denoise=1),
        "sampler": node("KSamplerSelect", sampler_name="res_multistep"),
        "guider": node("BasicGuider", model=["cloud_shift", 0], conditioning=["motion", 0]),
        "motion": node("MiniMaxH3AddGuide", frame_idx=70),
    }


class DirectorSharedQuality(unittest.TestCase):
    def test_match_and_precision_keep_sampling_and_guides(self):
        g = h3()
        self.assertEqual(apply_quality(g, "h3", {}), h3())
        self.assertIs(apply_quality(g, "h3", {"precision": "high"}), g)
        self.assertEqual(g.pop("video_vae")["inputs"]["vae_name"], "minimax_h3_video_vae_fp16.safetensors")
        self.assertEqual(g, {k: v for k, v in h3().items() if k != "video_vae"})

    def test_disable_turbo_with_and_without_attention_patch(self):
        for attention in (True, False):
            g = h3()
            if not attention:
                g["cloud_shift"]["inputs"]["model"] = g.pop("attention")["inputs"]["model"]
            apply_quality(g, "h3", {"speed": "quality", "precision": "high"})
            self.assertNotIn("turbo", g)
            self.assertEqual(g["scheduler"]["inputs"]["steps"], 20)
            self.assertEqual(g["attention" if attention else "cloud_shift"]["inputs"]["model"], ["model", 0])
            self.assertEqual(g["motion"], h3()["motion"])

    def test_unknown_lora_never_bypassed(self):
        g = h3()
        g["turbo"]["inputs"]["lora_name"] = "custom.safetensors"
        before = deepcopy(g)
        with self.assertRaises(ValueError):
            apply_quality(g, "h3", {"speed": "quality", "precision": "high"})
        self.assertEqual(g, before)

    def test_ltx_precision_keeps_distillation(self):
        g = {
            "model": node("UNETLoader", unet_name="ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors"),
            "text": node("CLIPLoader", clip_name="gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors"),
        }
        for bad in ({"speed": "quality"}, {"other": True}, {"speed": "turbo"}, {"precision": "guess"}, []):
            with self.assertRaises(ValueError):
                apply_quality(g, "ltx", bad)
        apply_quality(g, "ltx", {"precision": "high"})
        self.assertEqual(g["text"]["inputs"]["clip_name"], "gemma4-12b-with-proj-ltx-2.5-bf16.safetensors")
        self.assertEqual(g["model"]["inputs"]["unet_name"], "ltx-2.5-22b-distilled-transformer-bf16.safetensors")


if __name__ == "__main__":
    unittest.main()
