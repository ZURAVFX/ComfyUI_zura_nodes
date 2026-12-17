"""Allowlisted, user-initiated downloads for Studio model packages.

URLs, sizes and SHA-256 are pinned to publisher revisions. Callers choose a
catalogue ID, never a URL or destination; no downloads start during discovery.
"""
from __future__ import annotations

try:
    from ..model_folders import default_models_dir, preferred_category_roots
except ImportError:  # Standalone catalogue tests and tools.
    from model_folders import default_models_dir, preferred_category_roots

import asyncio
import hashlib
import errno
import os
import re
from pathlib import Path
import shutil
import threading
import uuid

FLUX2 = "black-forest-labs/FLUX.2-klein-9b-fp8"
FLUX3 = "black-forest-labs/flux-3-image-klein-comfy"
SHARED = "Comfy-Org/flux2-klein-9B"

def _file(folder, name, repo, revision, path, size, sha):
    return dict(folder=folder, filename=name, repo=repo, revision=revision,
                remote_path=path, size_bytes=size, sha256=sha)

CATALOG = {
    "interpolation_film": dict(name="FILM frame interpolation", gated=False,
        license_url="https://huggingface.co/Comfy-Org/Frame-Interpolation",
        note="FILM weights for the native Frame Interpolation nodes.",
        files=[_file("frame_interpolation", "film_net_fp16.safetensors", "Comfy-Org/Frame-Interpolation",
                     "aa7009be4d1471ea0bac91d6fe4d7e4b637cbbfc", "frame_interpolation/film_net_fp16.safetensors",
                     68_882_302, "f226e51375dc839d4b40e5c3d63da560dd1ea1c962364ec78f5adf2d05db05c0")]),
    "depth_anything_3_small": dict(name="Depth Anything 3 · Small", gated=False,
        license_url="https://huggingface.co/Comfy-Org/Depth-Anything-3",
        note="Multi-view depth model for Extract passes.",
        files=[_file("geometry_estimation", "depth_anything_3_small.safetensors", "Comfy-Org/Depth-Anything-3",
                     "8265be070134dc7459217308cdc03109bde199b0", "geometry_estimation/depth_anything_3_small.safetensors",
                     137254980, "9c0a53d157c5b315d4c82908a43d93eeaa3a9ac3de9d15c2b4242ef46b5508ad")]),
    "panorama_geometry": dict(name="Camera angle · MoGe 3 geometry", gated=False,
        license_url="https://huggingface.co/Comfy-Org/MoGe",
        note="Geometry model for Change camera angle. Studio also checks the Panorama extension and H3 render models for this mode.",
        files=[_file("geometry_estimation", "moge_3_vitg_fp16.safetensors", "Comfy-Org/MoGe", "1484985258ba7ef45c314144fcf0e90924ffbf44", "geometry_estimation/moge_3_vitg_fp16.safetensors", 2501605198, "a587e42936ae7080b419df4c047b0f0b075d3492418f76ce81fb0779925a1fe6")]),
    "openjutsu_h3": dict(name="OpenJutsu · H3 character replacement", gated=False,
        license_url="https://huggingface.co/Comfy-Org/MiniMax-H3",
        note="Requires the separate h3_character_swap node pack. Review the licences for all component repositories before downloading.",
        files=[
            _file("diffusion_models", "minimax_h3_ref2va_pruned_int8_convrot.safetensors", "Comfy-Org/MiniMax-H3", "1c41cfca8ebba91d0af792a05c5761fb2c3a7975", "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors", 20970379616, "9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779"),
            _file("text_encoders", "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "Comfy-Org/MiniMax-H3", "1c41cfca8ebba91d0af792a05c5761fb2c3a7975", "text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", 15687142551, "35a88d51044231fe332301d7a62aa81e3f2cba62febeb446e2c1e3e0ef76f2c6"),
            _file("vae", "minimax_h3_video_vae_fp16.safetensors", "Comfy-Org/MiniMax-H3", "1c41cfca8ebba91d0af792a05c5761fb2c3a7975", "vae/minimax_h3_video_vae_fp16.safetensors", 5207808496, "7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522"),
            _file("vae", "minimax_h3_audio_vae_fp32.safetensors", "Comfy-Org/MiniMax-H3", "1c41cfca8ebba91d0af792a05c5761fb2c3a7975", "vae/minimax_h3_audio_vae_fp32.safetensors", 605254808, "8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48"),
            _file("checkpoints", "sam3.1_multiplex_fp16.safetensors", "Comfy-Org/sam3.1", "7bb8374780a725b4353ed31f3a9395c9742b5621", "checkpoints/sam3.1_multiplex_fp16.safetensors", 1745546848, "9ba99c92703c2e8b4f47de2d34a539bb8e18923049e238b780d70dbe6368eb03"),
            _file("loras", "h3_character_swap_v1.5.safetensors", "akatz-ai/MiniMax-H3-Character-Swap-LoRA", "d06323b7c8e70e97cdab48b78a1e05f786c8cba9", "h3_character_swap_v1.5.safetensors", 155110792, "8f2c3c3eba161df8d0c6099598b4730f641f5ce01e04cd16d2427cff8a35218f"),
            _file("loras", "minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors", "lightx2v/Minimax-h3-Turbo", "3ec17a324ced54151364f24f8b5fb6bf7e26414f", "minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors", 1956193000, "08cfe946033af7d27719b964b6e0a0e50c32138daabbd6ce4137e23df6bf9980"),
        ]),
    "wan_animate_2": dict(name="Wan Animate 2 · distilled", gated=False,
        license_url="https://huggingface.co/Comfy-Org/Wan-Animate-2",
        note="This installs the model, text encoder, vision encoder and VAE. Pose preprocessing nodes are installed separately.",
        files=[
            _file("diffusion_models", "wan_animate_2_distill_int8_convrot.safetensors", "Comfy-Org/Wan-Animate-2", "e7181fe1896b7f2ce34120d1a3663413548240d7", "diffusion_models/wan_animate_2_distill_int8_convrot.safetensors", 16653175528, "d2e566ecac3f164cb1a6b63dc7d868d6678c9affa49fbceb3abe4f9458f89c8a"),
            _file("text_encoders", "umt5_xxl_fp8_e4m3fn_scaled.safetensors", "Comfy-Org/Wan-Animate-2", "e7181fe1896b7f2ce34120d1a3663413548240d7", "text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", 6735906897, "c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68"),
            _file("clip_vision", "clip_vision_h.safetensors", "Comfy-Org/Wan-Animate-2", "e7181fe1896b7f2ce34120d1a3663413548240d7", "clip_vision/clip_vision_h.safetensors", 1264219396, "64a7ef761bfccbadbaa3da77366aac4185a6c58fa5de5f589b42a65bcc21f161"),
            _file("vae", "Wan2_1_VAE_bf16.safetensors", "Comfy-Org/Wan-Animate-2", "e7181fe1896b7f2ce34120d1a3663413548240d7", "vae/Wan2_1_VAE_bf16.safetensors", 253806278, "1ab9a32cc2c740f6e39d80d367ce5dcc28db8c71b79b28670546b8973e9d75f9"),
        ]),
    "ltx25_core": dict(name="LTX 2.5 · core files", gated=True,
        license_url="https://huggingface.co/Lightricks/LTX-2.5",
        note="Core model, VAEs and upscaler only. Your chosen workflow may also require its specific text encoder, LoRAs and custom nodes; check the workflow's setup list.",
        files=[
            _file("diffusion_models", "ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors", "Lightricks/LTX-2.5", "49b093a39c19169a8a81721dcc541e07e945232f", "diffusion_models/ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors", 21504034224, "c4279eeff115cbeaca494bd2183e7d768c38fe85a184dc6afbb7159157c44334"),
            _file("vae", "ltx-2.5-video-vae-conv-bf16.safetensors", "Lightricks/LTX-2.5", "49b093a39c19169a8a81721dcc541e07e945232f", "vae/ltx-2.5-video-vae-conv-bf16.safetensors", 1452269922, "685b06ee3d9b2039647698fc4ea33175112462fc374e2777312c907897dfce8d"),
            _file("vae", "ltx-2.5-audio-vae-bf16.safetensors", "Lightricks/LTX-2.5", "49b093a39c19169a8a81721dcc541e07e945232f", "vae/ltx-2.5-audio-vae-bf16.safetensors", 364866540, "c52733d37f6a7fb7949c3dc0fb468c6cb2169e4d836983a73babb9f0d54837a5"),
            _file("latent_upscale_models", "ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors", "Lightricks/LTX-2.5", "49b093a39c19169a8a81721dcc541e07e945232f", "latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors", 995778752, "eb5a71fe4068ee87ccdb1c3aa635e547ca76bd2d30ae20ae889f2c325c0677e8"),
        ]),
    "flux2_klein_9b": dict(name="FLUX.2 Klein 9B", gated=True,
        license_url="https://huggingface.co/black-forest-labs/FLUX.2-klein-9b-fp8",
        files=[
            _file("diffusion_models", "flux-2-klein-9b-fp8.safetensors", FLUX2, "902d9d510b51533e07729f19211414a3648b77d2", "flux-2-klein-9b-fp8.safetensors", 9433061528, "865ba09f5b4c3cbd3468a4bd3acb9fcb2f8740c54317482f0bcd4ed1d3655cee"),
            _file("text_encoders", "qwen_3_8b_fp4mixed.safetensors", SHARED, "1138ce884c8e977cdacacbe779784fec4426bb3f", "split_files/text_encoders/qwen_3_8b_fp4mixed.safetensors", 6802593327, "bbf16f981d98e16d080c566134814c4e9f6aadd0d0e1383c60bc44ba939d760d"),
            _file("vae", "flux2-vae.safetensors", SHARED, "1138ce884c8e977cdacacbe779784fec4426bb3f", "split_files/vae/flux2-vae.safetensors", 336211292, "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3"),
        ]),
    "flux2_klein_9b_bf16": dict(name="FLUX.2 Klein 9B · BF16 test weights", gated=True,
        license_url="https://huggingface.co/black-forest-labs/FLUX.2-klein-9B",
        note="BF16 diffusion weights for a local quality comparison. Studio reuses the already installed FP4 Qwen encoder and Flux 2 VAE, so only diffusion-weight precision changes. About 18.2 GB; expect slower loading and CPU offload on 16 GB GPUs.",
        files=[_file("diffusion_models", "flux-2-klein-9b.safetensors", "black-forest-labs/FLUX.2-klein-9B", "92196c8e11f7b6cf2b7493e037d8c5345c559216", "flux-2-klein-9b.safetensors", 18157185168, "0975d6b77b5f510b99547d6724a208e36527df654e8f6134f59ece3f9f30da58")]),
    "flux3_klein": dict(name="FLUX.3 Image Klein", gated=True,
        license_url="https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy",
        files=[
            _file("diffusion_models", "flux3-image-klein-int8-convrot.safetensors", FLUX3, "feef60b0aaf63a4773ace96636ebbcf43b881312", "diffusion_models/flux3-image-klein-int8-convrot.safetensors", 5827874779, "847d8933548afd93df4af2cac2498e70891bf28d9dae06d695f536992e168fe2"),
            _file("text_encoders", "qwen3vl_4b_int8_convrot.safetensors", FLUX3, "feef60b0aaf63a4773ace96636ebbcf43b881312", "text_encoders/qwen3vl_4b_int8_convrot.safetensors", 4858559240, "32de113cbf8282b02cbff0794b637b9d6676da09314a1db5a30bcea9bf4ee01c"),
            _file("vae", "flux2-vae.safetensors", SHARED, "1138ce884c8e977cdacacbe779784fec4426bb3f", "split_files/vae/flux2-vae.safetensors", 336211292, "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3"),
            _file("text_encoders", "qwen3.5_9b_flux3_prompt_upsampler_w4a8.safetensors", FLUX3, "9d36114cf7a2e03a45c28f5cc4987d20ebfdb6c1", "text_encoders/qwen3.5_9b_flux3_prompt_upsampler_w4a8.safetensors", 6724090780, "e5d85a7421d197bf5a12474511936ecabce19a833252f16e9310a983194a4458"),
        ]),
    "flux3_klein_bf16": dict(name="FLUX.3 Image Klein · BF16 test weights", gated=True,
        license_url="https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy",
        note="BF16 diffusion weights for a local quality comparison. Studio reuses the already installed INT8 Qwen VL encoder and Flux 2 VAE, so only diffusion-weight precision changes. About 11.1 GB; expect slower loading and CPU offload on 16 GB GPUs.",
        files=[_file("diffusion_models", "flux3-image-klein-bf16.safetensors", FLUX3, "9d36114cf7a2e03a45c28f5cc4987d20ebfdb6c1", "diffusion_models/flux3-image-klein-bf16.safetensors", 11097404512, "c3e9813cdd049c831c836b2e9db61150e49a93fc1a4c63b256494642fee0bd7c")]),
}

CATALOG.update({
    "wan22_first_last": dict(name="Wan 2.2 · first and last frame", gated=False,
        license_url="https://huggingface.co/Comfy-Org/Wan-2.2",
        note="The high- and low-noise FP8 models, matching four-step adapters, Wan VAE and shared text encoder used by this endpoint workflow. Review the source licences before downloading.",
        files=[
            _file("diffusion_models", "WAN\\wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors", "Comfy-Org/Wan-2.2", "ee6f4a40737a995bf5818954cfce6d59443b0f04", "split_files/diffusion_models/wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors", 14294742832, "6122e79d55e0f235698d11d657f3b196c5273c830da00b2b013c5a048d5e6a42"),
            _file("diffusion_models", "WAN\\wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors", "Comfy-Org/Wan-2.2", "ee6f4a40737a995bf5818954cfce6d59443b0f04", "split_files/diffusion_models/wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors", 14294742832, "5471a457b6ac404202a5fbe6c11595a3d5641fc766b00f38763f72303fffc21e"),
            CATALOG["wan_animate_2"]["files"][1],
            _file("vae", "wan_2.1_vae.safetensors", "Comfy-Org/Wan-2.1", "123acf1cc74bccbb9bfff8ac1ee72edc08c2341d", "split_files/vae/wan_2.1_vae.safetensors", 253815318, "2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b"),
            _file("loras", "wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors", "Comfy-Org/Wan-2.2", "ee6f4a40737a995bf5818954cfce6d59443b0f04", "split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors", 1226977424, "d176c808d6fc461999b68e321efcb7501b20b8c3797523ed0df14f7d1deff11e"),
            _file("loras", "wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors", "Comfy-Org/Wan-2.2", "ee6f4a40737a995bf5818954cfce6d59443b0f04", "split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors", 1226977424, "024f21de095bc8fad9809ded3e9e49a2e170dcf27075da8145ba7d60d8aab7f9"),
        ]),
    "sam31": dict(name="SAM 3.1 · person and object selection", gated=False,
        license_url="https://huggingface.co/Comfy-Org/sam3.1",
        note="Selection checkpoint used by masked workflows. Downloading it separately does not install the OpenJutsu H3 models.",
        files=[CATALOG["openjutsu_h3"]["files"][4]]),
    "wan22_style": dict(name="Wan 2.2 Animate · relight and realism adapters", gated=False,
        license_url="https://huggingface.co/vrgamedevgirl84/Wan14BT2VFusioniX",
        note="The exact two adapters used by the Wan 2.2 character workflow. Kijai's conversion repository does not state a licence; review both sources and their upstream terms.",
        files=[
            _file("loras", "WanAnimate_relight_lora_fp16_resized_from_128_to_dynamic_22.safetensors", "Kijai/WanVideo_comfy", "8260d429d19fd7a72304cad059160b95d843913f", "LoRAs/Wan22_relight/WanAnimate_relight_lora_fp16_resized_from_128_to_dynamic_22.safetensors", 272805784, "5e723593ee0b4f6202061ae9d84edd3661de8ee9afa237b5dd29db623e203df0"),
            _file("loras", "Wan14B_RealismBoost.safetensors", "vrgamedevgirl84/Wan14BT2VFusioniX", "b9793a1f84727f2f69bdffecc2f50f0abfa746a6", "OtherLoRa's/Wan14B_RealismBoost.safetensors", 306848616, "1cd2217d7df8f2e4de76f8a890174cced33d551cffb58d42f6d6f7f7a6d1c654"),
        ]),
    "zimage_turbo": dict(name="Z-Image Turbo · native BF16 recipe", gated=False,
        license_url="https://huggingface.co/Comfy-Org/Z-Image-Turbo",
        note="Includes the diffusion model, Qwen text encoder and VAE for Studio's existing image recipe. Requires ComfyUI offloading on 16 GB systems. No reference-image support in this recipe.",
        files=[
            _file("diffusion_models", "z_image_turbo_bf16.safetensors", "Comfy-Org/Z-Image-Turbo", "6fc90a3b1b653e935a0d175e260736de25b84df5", "split_files/diffusion_models/z_image_turbo_bf16.safetensors", 12309866400, "2407613050b809ffdff18a4ac99af83ea6b95443ecebdf80e064a79c825574a6"),
            _file("text_encoders", "qwen_3_4b.safetensors", "Comfy-Org/Z-Image-Turbo", "6fc90a3b1b653e935a0d175e260736de25b84df5", "split_files/text_encoders/qwen_3_4b.safetensors", 8044982048, "6c671498573ac2f7a5501502ccce8d2b08ea6ca2f661c458e708f36b36edfc5a"),
            _file("vae", "ae.safetensors", "Comfy-Org/Z-Image-Turbo", "6fc90a3b1b653e935a0d175e260736de25b84df5", "split_files/vae/ae.safetensors", 335304388, "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38"),
        ]),
    "fasth3_draft": dict(name="FastH3 · reference video draft", gated=False,
        license_url="https://huggingface.co/FastVideo/FastH3-Omni-Comfy",
        note="Experimental faster draft. Includes the shared MiniMax H3 encoder and VAEs; install the SelfLift node pack separately. Review all source repositories and upstream licences.",
        files=[
            _file("diffusion_models", "fasth3_omniref_8step_pruned_int8_convrot.safetensors", "FastVideo/FastH3-Omni-Comfy", "82eff2a6eee6c962846879f4bab52610a4df24d3", "diffusion_models/fasth3_omniref_8step_pruned_int8_convrot.safetensors", 22213723064, "851b2dc9670ed864b7f1e951ac9da047d83b1c04ded9bfcc1a9e5bba0ee33f80"),
            _file("latent_upscale_models", "minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors", "LBH-123-AI/Minimax_h3_latent_Upscaler", "3f941d5d182014dd5c0a5e16330420ee2d4aa0c6", "minimax_h3_latent_upscaler_3d_conv_v1/minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors", 690592992, "4f57821f5837f32f7142b67d815606dbd7550f194e5c769f7d6c3f83b146a5e6"),
            CATALOG["openjutsu_h3"]["files"][1],
            _file("vae", "minimax_h3_video_vae_int8_convrot.safetensors", "FastVideo/FastH3-Omni-Comfy", "82eff2a6eee6c962846879f4bab52610a4df24d3", "vae/minimax_h3_video_vae_int8_convrot.safetensors", 2811065184, "52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e"),
            CATALOG["openjutsu_h3"]["files"][3],
        ]),
    "flux2_dev": dict(name="FLUX.2 dev · NVFP4 image editing", gated=False,
        license_url="https://huggingface.co/black-forest-labs/FLUX.2-dev-NVFP4",
        note="Preview 20-step full FLUX.2 dev editing recipe. Includes the Mistral encoder and VAE. Requires substantial system RAM and offloading on 16 GB GPUs; review the upstream licence.",
        files=[
            _file("diffusion_models", "flux2-dev-nvfp4.safetensors", "black-forest-labs/FLUX.2-dev-NVFP4", "142b87e70bc3006937b7093d89ff287b5f59f071", "flux2-dev-nvfp4.safetensors", 21035602376, "be024af73a82d193b1c5aca4d2f7cd1a3fb361f4b621bb214b9ee422b1e04a5e"),
            _file("text_encoders", "mistral_3_small_flux2_fp8.safetensors", "Comfy-Org/flux2-dev", "9630c1b4b6e690497ae0c19bb6b1b35d4ebedcb7", "split_files/text_encoders/mistral_3_small_flux2_fp8.safetensors", 18034640095, "e3467b7d912a234fb929cdf215dc08efdb011810b44bc21081c4234cc75b370e"),
            _file("vae", "flux2-vae.safetensors", "Comfy-Org/flux2-dev", "9630c1b4b6e690497ae0c19bb6b1b35d4ebedcb7", "split_files/vae/flux2-vae.safetensors", 336213556, "d64f3a68e1cc4f9f4e29b6e0da38a0204fe9a49f2d4053f0ec1fa1ca02f9c4b5"),
        ]),
    "qwen21": dict(name="Qwen Image 2.1 · INT8 starting frame", gated=False,
        license_url="https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE",
        note="Experimental 40-step image-editing and starting-frame recipe. Comfy's repository identifies a Qwen research licence; review its terms and hardware needs before downloading.",
        files=[
            _file("diffusion_models", "qwen_image_2.1_int8_convrot.safetensors", "Comfy-Org/Qwen-Image-2.1", "aacf31a6d48e707f352ecba714cee0680da3479b", "diffusion_models/qwen_image_2.1_int8_convrot.safetensors", 7256783064, "cb74113cb03faecd79611b01fd7fd642f0aa60d6f0b95086abee214d75eaa57d"),
            _file("text_encoders", "qwen3vl_8b_int8_convrot.safetensors", "Comfy-Org/Qwen-Image-2.1", "aacf31a6d48e707f352ecba714cee0680da3479b", "text_encoders/qwen3vl_8b_int8_convrot.safetensors", 9350798360, "8bfd0f6e12abf2d2d697ecc888e5e90b0d6741d6708f05799f53afa560452e8f"),
            _file("vae", "qwen_image_2.1_vae_bf16.safetensors", "Comfy-Org/Qwen-Image-2.1", "aacf31a6d48e707f352ecba714cee0680da3479b", "vae/qwen_image_2.1_vae_bf16.safetensors", 675509688, "bb21f7473051e1ac368515dd3f2e15cd44d7a11748ee8823e1ddca3e4876b7c9"),
        ]),
    "qwen2511": dict(name="Qwen Image Edit 2511 · INT8", gated=False,
        license_url="https://huggingface.co/Qwen/Qwen-Image-Edit-2511",
        note="Includes the exact INT8 model, text encoder, VAE and four-step Lightning adapter used by Studio. The INT8 mirror does not state a licence; review its terms and the upstream licences before use.",
        files=[
            _file("diffusion_models", "qwen_image_edit_2511_int8_convrot.safetensors", "gree9515/Qwen-Image-Edit-2511-ConvRot", "9d56e8e9c4e7fca83fdd808c3b55a36c8b29eea8", "qwen_image_edit_2511_int8_convrot.safetensors", 20499083824, "11b5af5ac601821d73930c84846c9a158e67177356daf927ce1c8d10f3963829"),
            _file("text_encoders", "qwen_2.5_vl_7b_fp8_scaled.safetensors", "Comfy-Org/Qwen-Image_ComfyUI", "1f12b17be14c89b026c51a91d67c32f84bb047bc", "split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors", 9384670680, "cb5636d852a0ea6a9075ab1bef496c0db7aef13c02350571e388aea959c5c0b4"),
            _file("vae", "qwen_image_vae.safetensors", "Comfy-Org/Qwen-Image_ComfyUI", "1f12b17be14c89b026c51a91d67c32f84bb047bc", "split_files/vae/qwen_image_vae.safetensors", 253806246, "a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f"),
            _file("loras", "Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors", "lightx2v/Qwen-Image-Edit-2511-Lightning", "107d238d68b8387e32843d0b4a2e24ceb0d3ad86", "Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors", 849608296, "22226e8d05d354bb356627d428809f5afd7819399b077238a2b70a82883a904f"),
        ]),
    "h3_head_adapters": dict(name="H3 head swap · additional adapters", gated=False,
        license_url="https://huggingface.co/Jojocodex/minimax-h3-Camera-Motion-lora",
        note="Four-step turbo and camera-motion adapters used by the approved head swap recipe. Its other models, TaoMate adapter and node packs are separate; review every source and upstream terms.",
        files=[
            _file("loras", "minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors", "Comfy-Org/MiniMax-H3", "912b6e38b2092ec4d2e86d24183e0d59ea059d48", "loras/minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors", 1956192992, "c396a9a06f58399e9df9754b18299818d84a2ddd371724ba48fe4a41221437dc"),
            _file("loras", "camera_motion_h3_lora_v1_1000_pruned.safetensors", "Jojocodex/minimax-h3-Camera-Motion-lora", "fac88d6196ca84f3cee014ec79c71dc73572ab0a", "camera_motion_h3_lora_v1_1000_pruned.safetensors", 155109488, "c126738c887804ace3a4be4a3156fcca70517613c7a7ece4e5938d372419186b"),
        ]),
    "h3_taomate": dict(name="H3 head swap · TaoMate adapter", gated=False,
        license_url="https://huggingface.co/Kijai/MiniMax-H3_comfy",
        note="Exact reduced-rank TaoMate adapter used by the approved head-swap recipe. The conversion repository does not state a licence; review its terms and the upstream model licences before use.",
        files=[_file("loras", "minimax_h3_taomate_3step_lora_avg_rank_19_bf16.safetensors", "Kijai/MiniMax-H3_comfy", "4c24460ce97e4c4b01acfe7ebcb7e01e1a86a234", "loras/minimax_h3_taomate_3step_lora_avg_rank_19_bf16.safetensors", 181697688, "de9663d974a884b477556748239c6f28239f7ca1825be270f98f023ff5dab6a7")]),
    "wan21_relight": dict(name="Wan 2.1 · relight", gated=False,
        license_url="https://huggingface.co/Kijai/Wan_ID_V2V_comfy",
        note="Includes the exact ID-V2V model and LightX2V adapter used by relight, plus shared encoders and VAE. Review each source and upstream licence; custom nodes are separate.",
        files=[
            _file("diffusion_models", "wan_2.1_idv2v_int8_convrot.safetensors", "Kijai/Wan_ID_V2V_comfy", "72a0683760887daf321a15ffe1d0ffe186ec9fbe", "wan_2.1_idv2v_int8_convrot.safetensors", 20207009176, "c9e2e90ff33dc3b03b3d23f2ff87738dd8994581f7d1f0d2f790c3b4dc808565"),
            *CATALOG["wan_animate_2"]["files"][1:],
            _file("loras", "lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors", "Kijai/WanVideo_comfy", "8260d429d19fd7a72304cad059160b95d843913f", "Lightx2v/lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors", 738005744, "85c4a61c30e0497aa44b91d93a893b624708461a56fe5485183b28fa07e2dfb3"),
        ]),
    "h3_dmd_ref2va": dict(name="MiniMax H3 · Ref2VA eight-step adapter", gated=False,
        license_url="https://huggingface.co/RunningHubAI/rh-minimax-h3-dmd-ref2va-8step-turbo-pruned.safetensors-lora",
        note="Publisher says to follow the original project or upstream licence. Review its terms and the MiniMax H3 licence before use. H3 base files are separate.",
        files=[_file("loras", "minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors", "RunningHubAI/rh-minimax-h3-dmd-ref2va-8step-turbo-pruned.safetensors-lora", "6148d2ca231f5b86acc3016d337c25717b203f5c", "minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors", 2285989092, "693f41129785f31a820d32100b698cdcc42182c27c291f37f47d1ca5f38f5c20")]),
    "wan22_pose": dict(name="Wan 2.2 Animate · pose models", gated=False,
        license_url="https://huggingface.co/Wan-AI/Wan2.2-Animate-14B",
        note="YOLO and ViTPose models for the Wan Animate preprocessing nodes. Install ComfyUI-WanAnimatePreprocess first; review the source terms for both models.",
        files=[
            _file("detection", "yolov10m.onnx", "Wan-AI/Wan2.2-Animate-14B", "cb93a225fbaf1ca100f54e79da8f994995b689b3", "process_checkpoint/det/yolov10m.onnx", 61659339, "89b526498a6d55f869a6ab52e3a2eb20ad45b3711c1f7de3dd9ca0b399dfd6d7"),
            _file("detection", "vitpose-l-wholebody.onnx", "JunkyByte/easy_ViTPose", "e83805274e89428969355ec4afffcbc413e79188", "onnx/wholebody/vitpose-l-wholebody.onnx", 1234579166, "89bdf6692d9224dbd5004dcef23a9ba2d54c5776212b359d5a5b5068ac14fd08"),
        ]),
    "h3_birefnet": dict(name="H3 head swap · background removal", gated=False,
        license_url="https://huggingface.co/Comfy-Org/BiRefNet",
        note="BiRefNet used by the head-swap workflow; H3 models, acceleration adapters and other dependencies are separate.",
        files=[_file("background_removal", "birefnet.safetensors", "Comfy-Org/BiRefNet", "884af709e9b795d89dafbf97f29c8d6a2386f5c6", "background_removal/birefnet.safetensors", 444473596, "9ab37426bf4de0567af6b5d21b16151357149139362e6e8992021b8ce356a154")]),
    "h3_head_acceleration": dict(name="H3 head swap · acceleration", gated=False,
        license_url="https://huggingface.co/alibaba-pai/MiniMax-H3-Acc-LoRAs",
        note="Eight-step FL2VA acceleration adapter used by H3 head swap. Review the MiniMax H3 Community License and install the other required models separately.",
        files=[_file("loras", "MiniMax-H3-FL2VA-Acc-8Step.safetensors", "alibaba-pai/MiniMax-H3-Acc-LoRAs", "335001fb9e5455d68a0caa18ec2e319072150328", "MiniMax-H3-FL2VA-Acc-8Step.safetensors", 1372450680, "0b29be7042d883970eb0c20774a9ba03d95669ed80a721bb4d21be8ea0d0a196")]),
    "wan22_animate_core": dict(name="Wan 2.2 Animate · core files", gated=False,
        license_url="https://huggingface.co/Kijai/WanVideo_comfy_fp8_scaled",
        note="Wan 2.2 Animate model and shared text, vision and VAE files. Pose detectors, acceleration and other workflow-specific adapters and nodes must currently be installed separately.",
        files=[
            _file("diffusion_models", "Wan2_2-Animate-14B_fp8_scaled_e4m3fn_KJ_v2.safetensors", "Kijai/WanVideo_comfy_fp8_scaled", "033a4e487f60220b3d6e469599a6aebc46e13cee", "Wan22Animate/Wan2_2-Animate-14B_fp8_scaled_e4m3fn_KJ_v2.safetensors", 17317143060, "b1cd5a67e968e5bb38fcf84dab58f2fb551e0889fd463acb2a657259a70bbbf6"),
            *CATALOG["wan_animate_2"]["files"][1:],
        ]),
    "h3_int8_vae": dict(name="MiniMax H3 · compact video VAE", gated=False,
        license_url="https://huggingface.co/Comfy-Org/MiniMax-H3",
        note="INT8 video VAE used by H3 camera and guided workflows. The H3 model, text and audio encoders are separate.",
        files=[_file("vae", "minimax_h3_video_vae_int8_convrot.safetensors", "Comfy-Org/MiniMax-H3", "912b6e38b2092ec4d2e86d24183e0d59ea059d48", "vae/minimax_h3_video_vae_int8_convrot.safetensors", 2811065184, "52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e")]),
    "h3_control": dict(name="MiniMax H3 · motion guidance", gated=False,
        license_url="https://huggingface.co/Comfy-Org/MiniMax-H3",
        note="H3 union control model. The base H3 model and workflow-specific preprocessing nodes are separate.",
        files=[_file("model_patches", "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors", "Comfy-Org/MiniMax-H3", "912b6e38b2092ec4d2e86d24183e0d59ea059d48", "model_patches/minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors", 4531220608, "890af58bb350f0c2f6c409b1c67ea8f4196654297d037769b72de1e6f504c612")]),
    "h3_crossview": dict(name="MiniMax H3 · CrossView camera adapter", gated=False,
        license_url="https://huggingface.co/Cseti/MiniMax-H3_Ref2VA-LoRA-CrossView-Warp_v1",
        note="Camera render adapter. Change camera angle also uses MoGe 3 geometry, Panorama and H3; its mode setup selects all required files. Review the MiniMax H3 licence.",
        files=[_file("loras", "MiniMax-H3_Ref2VA-LoRA-CrossView-Warp_v1_3500.safetensors", "Cseti/MiniMax-H3_Ref2VA-LoRA-CrossView-Warp_v1", "94dc2a07c5a3f7e10b7c1d053cc700762d15c35d", "MiniMax-H3_Ref2VA-LoRA-CrossView-Warp_v1_3500.safetensors", 596452584, "aab492964261f6611ced672c70866ce9d64bab66fbd28fd39d26bcd09c852f91")]),
    "ltx_control": dict(name="LTX · motion guidance adapter", gated=False,
        license_url="https://huggingface.co/Lightricks/LTX-2.3-22b-IC-LoRA-Union-Control",
        note="Official LTX 2.3 motion-control adapter used by the LTX 2.5 guided recipe. The LTX 2.5 core, text encoder and pose preprocessing nodes are separate.",
        files=[_file("loras", "ltx-2.3-22b-ic-lora-union-control-ref0.5.safetensors", "Lightricks/LTX-2.3-22b-IC-LoRA-Union-Control", "20a580c8606c06a0988d40375a61309e0fe5893d", "ltx-2.3-22b-ic-lora-union-control-ref0.5.safetensors", 654465352, "a1b888a87f661d27f08b394ae559e8e1050be33900bcc36a5cdf659e48f88d18")]),
    "ltx25_layout": dict(name="LTX 2.5 · layout adapter", gated=True,
        license_url="https://huggingface.co/Lightricks/LTX-2.5-22b-IC-LoRA-Layout-To-Render",
        note="Official layout-to-render adapter. Accept its terms on Hugging Face; this file does not by itself qualify the viewport workflow for Studio.",
        files=[_file("loras", "ltx-2.5-22b-ic-lora-layout-to-render-1.0.safetensors", "Lightricks/LTX-2.5-22b-IC-LoRA-Layout-To-Render", "bd765d5592f0ae78457162852a353b6a375cb00f", "ltx-2.5-22b-ic-lora-layout-to-render-1.0.safetensors", 1308787439, "77567d81d71b4df558d622dffc0ec218ba1e22c69b2932f6fa12f34772697eae")]),
    "ltx25_text_encoder": dict(name="LTX 2.5 · Gemma text encoder", gated=False,
        license_url="https://huggingface.co/Deadshot699/ltx-2.5-gemma4-12b-comfy-nvfp4",
        note="Community NVFP4 quantisation of the LTX 2.5 Gemma encoder. Native NVFP4 targets NVIDIA Blackwell; other hardware uses a fallback. Review the LTX and Gemma terms.",
        files=[_file("text_encoders", "gemma4-12b-with-proj-ltx-2.5-nvfp4.safetensors", "Deadshot699/ltx-2.5-gemma4-12b-comfy-nvfp4", "ce5ba740cdde9dd3f7c631fd0b0edcf035fb3920", "text_encoders/gemma4-12b-with-proj-ltx-2.5-nvfp4.safetensors", 10595300646, "17328e50aeeaeb9f7278709211e8c17ec2a848b3ff6ae6f9d6caf8da17a238e4")]),
    "ltx25_outpaint": dict(name="LTX · canvas outpaint adapter", gated=False,
        license_url="https://huggingface.co/oumoumad/LTX-2.3-22b-IC-LoRA-Outpaint",
        note="Community LTX 2.3 adapter used by the LTX 2.5 canvas-expansion workflow. LTX 2.5 core and its text encoder are separate.",
        files=[_file("loras", "ltx-2.3-22b-ic-lora-outpaint.safetensors", "oumoumad/LTX-2.3-22b-IC-LoRA-Outpaint", "b747e10700e7460f90d0cb1ceb061f69c719431a", "ltx-2.3-22b-ic-lora-outpaint.safetensors", 1308756416, "32c5d3e0649aa4e89b192319f3c79460dfd2319d2859ca11fa6f88e983a81665")]),
    "ltx25_in_outpaint": dict(name="LTX · masked in/outpaint adapter", gated=True,
        license_url="https://huggingface.co/Lightricks/LTX-2.3-22b-IC-LoRA-In-Outpainting",
        note="Official LTX 2.3 adapter used for already-black LTX 2.5 input. Accept its terms on Hugging Face; LTX 2.5 core and its text encoder are separate.",
        files=[_file("loras", "ltx-2.3-22b-ic-lora-in-outpainting-0.9.safetensors", "Lightricks/LTX-2.3-22b-IC-LoRA-In-Outpainting", "8becd61405133263d9e580be41a92e8f827b01ed", "ltx-2.3-22b-ic-lora-in-outpainting-0.9.safetensors", 1308778338, "73dd0841c0d4f0eb26fb1f017781b841b2752021944ac5ecefe57917f6dae6b5")]),
    "flux2_klein_start": dict(name="FLUX.2 Klein 9B · video starting frame", gated=True,
        license_url="https://huggingface.co/black-forest-labs/FLUX.2-klein-9b-fp8",
        note="Starting-frame workflow files; its text encoder and VAE differ from the image workspace. Review each source's terms.",
        files=[
            CATALOG["flux2_klein_9b"]["files"][0],
            _file("text_encoders", "qwen_3_8b_fp8mixed.safetensors", SHARED, "1138ce884c8e977cdacacbe779784fec4426bb3f", "split_files/text_encoders/qwen_3_8b_fp8mixed.safetensors", 8664848742, "abad16806e0cbabc54e0325d6565847443fe396d5f0be38bb3cd3fe75a1201d6"),
            _file("vae", "full_encoder_small_decoder.safetensors", "black-forest-labs/FLUX.2-small-decoder", "a3efc24f613ef42d9428af62fdbd6f5fd8856c4a", "full_encoder_small_decoder.safetensors", 249519092, "ea4273f02d1fafbf8e1d1c2cf6018ed8748652eb0bf34f2dd91171f16f15ab62"),
        ]),
    "ltx25_full_vae": dict(name="LTX 2.5 · full video VAE", gated=True,
        license_url="https://huggingface.co/Lightricks/LTX-2.5",
        note="Full video VAE used by the native HDR workflow. The LTX 2.5 core model and workflow-specific files are also required.",
        files=[_file("vae", "ltx-2.5-video-vae-bf16.safetensors", "Lightricks/LTX-2.5", "49b093a39c19169a8a81721dcc541e07e945232f", "vae/ltx-2.5-video-vae-bf16.safetensors", 1472223346, "847e14ca7f3355debca0cea4eaa24ac0fbcdf0061da054ac89ca638a869ddba3")]),
    "ltx25_refine": dict(name="LTX 2.5 · HDR detail adapter", gated=True,
        license_url="https://huggingface.co/Lightricks/LTX-2.5-22b-IC-LoRA-Refine-Details",
        note="Native HDR detail adapter. Also install the full VAE and the other files required by the HDR workflow.",
        files=[_file("loras", "ltx-2.5-22b-ic-lora-refine-details-1.0.safetensors", "Lightricks/LTX-2.5-22b-IC-LoRA-Refine-Details", "4912c478b35dd96b6cdcc5f7c7ff9d72c2c57929", "ltx-2.5-22b-ic-lora-refine-details-1.0.safetensors", 1308787534, "771a84f70e143af89867fc714ebbf7bd6edcaa4974c0360cba4a2d292a99f0e6")]),
    "ltx25_sdr_hdr": dict(name="LTX 2.5 · SDR to HDR adapter", gated=True,
        license_url="https://huggingface.co/Lightricks/LTX-2.5-22b-IC-LoRA-SDR-To-HDR",
        note="SDR-to-HDR adapter and its conditioning. LTX 2.5 core and other workflow dependencies are separate.",
        files=[
            _file("loras", "ltx-2.5-22b-ic-lora-sdr-to-hdr-1.0.safetensors", "Lightricks/LTX-2.5-22b-IC-LoRA-SDR-To-HDR", "c7578ebddb54f4210e534e4d8cad698a5a520692", "ltx-2.5-22b-ic-lora-sdr-to-hdr-1.0.safetensors", 1308787472, "0b39eac09672c18d0d10f401d5e71a68a73225f1169df826b092b7e5ef489675"),
            _file("embeddings", "ltx-2.5-22b-ic-lora-sdr-to-hdr-scene-emb.safetensors", "Lightricks/LTX-2.5-22b-IC-LoRA-SDR-To-HDR", "c7578ebddb54f4210e534e4d8cad698a5a520692", "ltx-2.5-22b-ic-lora-sdr-to-hdr-scene-emb.safetensors", 12614165, "63c03987a1984f6d4b3d3440c15deee66b0310c01950496329f983f5dc8c88bd"),
        ]),
})

CATALOG.update({
    "h3_reference_core": dict(name="MiniMax H3 · reference video", gated=False,
        license_url="https://huggingface.co/Comfy-Org/MiniMax-H3",
        note="Reference-video model, text encoder and video/audio VAEs. The eight-step adapter is offered separately when the normal fast preset needs it. Review the MiniMax H3 terms.",
        files=[CATALOG["openjutsu_h3"]["files"][0], CATALOG["openjutsu_h3"]["files"][1],
               CATALOG["h3_int8_vae"]["files"][0], CATALOG["openjutsu_h3"]["files"][3]]),
    "h3_first_last": dict(name="MiniMax H3 · first and last frame", gated=False,
        license_url="https://huggingface.co/Comfy-Org/MiniMax-H3",
        note="The H3 first/last-frame model, its eight-step adapter, text encoder and video/audio VAEs. Review the MiniMax H3 terms; custom nodes may be separate.",
        files=[
            _file("diffusion_models", "minimax_h3_fl2va_pruned_int8_convrot.safetensors", "Comfy-Org/MiniMax-H3", "912b6e38b2092ec4d2e86d24183e0d59ea059d48", "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors", 20970379616, "e889202c41dafb67b10d67b97f0d8541508036a6090af23425a5c2615d03c47a"),
            CATALOG["openjutsu_h3"]["files"][1], CATALOG["h3_int8_vae"]["files"][0], CATALOG["openjutsu_h3"]["files"][3],
            _file("loras", "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors", "Comfy-Org/MiniMax-H3", "912b6e38b2092ec4d2e86d24183e0d59ea059d48", "loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors", 1956193000, "2339acdf19bfe123f46b971ea35d367a84adb85de43627e1eceafa5a5b2b111e"),
        ]),
    "ltx25_text_int8": dict(name="LTX 2.5 · INT8 Gemma encoder", gated=True,
        license_url="https://huggingface.co/Lightricks/LTX-2.5",
        note="Official INT8 Gemma encoder used by LTX first/last-frame and paintout. Accept the model terms; the LTX model and workflow adapters are separate.",
        files=[_file("text_encoders", "gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors", "Lightricks/LTX-2.5", "49b093a39c19169a8a81721dcc541e07e945232f", "text_encoders/gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors", 15372969374, "6ce688a0aa98a5fa36a9f1e6c3f42152a498cc2b53ee8c15674c64244f91487f")]),
    "ltx25_clean_plate": dict(name="LTX 2.5 · clean plate adapter", gated=True,
        license_url="https://huggingface.co/Lightricks/LTX-2.5-22b-IC-LoRA-Clean-Plate",
        note="Adapter for the full-scene clean-plate workflow. Accept its source terms; the LTX model, encoder and VAEs are separate.",
        files=[_file("loras", "ltx-2.5-22b-ic-lora-clean-plate-1.0.safetensors", "Lightricks/LTX-2.5-22b-IC-LoRA-Clean-Plate", "5cdacad3ee33574ecb11120b873dec320de79b37", "ltx-2.5-22b-ic-lora-clean-plate-1.0.safetensors", 327318439, "27f4f7ba552d3bf7273dd817291123a5934f17e7698ca9cd8945b079a5358393")]),
})

# Full packages keep a fresh installation usable in one action. Installed
# shared files are recognised by inspect() and never downloaded again.
# Additional official LTX 2.5 adapters for use with their publisher workflows.
for package_id, (name, repo, revision, filename, size, digest) in {
    "ltx25_ingredients": ("Ingredients", "Lightricks/LTX-2.5-22b-IC-LoRA-Ingredients",
        "e7ab724d46630b9f8b974c7ed807826ab040f4e6", "ltx-2.5-22b-ic-lora-ingredients-0.9.safetensors",
        1308787472, "ff873a5beada3c579a8137c7c53343916f78bcc9a529ba910143073fe8715e95"),
    "ltx25_day_to_night": ("Day to night", "Lightricks/LTX-2.5-22b-IC-LoRA-Day-To-Night",
        "efacd584eb2275c1cbf82c3d80093c428d4382cd", "ltx-2.5-22b-ic-lora-day-to-night-0.9.safetensors",
        327318440, "2212838ea446628a07eddb57734427b2150e9cf159b19360cda28365a30b275b"),
    "ltx25_water_simulation": ("Water simulation", "Lightricks/LTX-2.5-22b-IC-LoRA-Water-Simulation",
        "9e390ae5224c8416dc5e627e445c10fa9fca3ab6", "ltx-2.5-22b-ic-lora-water-simulation-0.9.safetensors",
        906080568, "58c244d24a4381858749e66fae9fd1b91aec6b546f83f3f81a7a10b4934a7857"),
    "ltx25_colorization": ("Colourisation", "Lightricks/LTX-2.5-22b-IC-LoRA-Colorization",
        "aaf4c3059b2845219601c269de54b9c79090dbc7", "ltx-2.5-22b-ic-lora-colorization-0.9.safetensors",
        906080571, "0fe109f249778531442ddca35251e1eed0e44c98a7d7f4344e353b878ed98b6f"),
    "ltx25_restore": ("Restore", "Lightricks/LTX-2.5-22b-IC-LoRA-Restore",
        "edcc59233ba034620962fd0fd554a37abaf64c23", "ltx-2.5-22b-ic-lora-restore-1.0.safetensors",
        1711643914, "357728bc704b3f56e59c5f09cf0540ef3b3fb88a93bbd0b050dbfacd5e05c8b0"),
    "ltx25_deblur": ("Deblur", "Lightricks/LTX-2.5-22b-IC-LoRA-Deblur",
        "3cb83280c7559fbfd85a499a888f16728f548090", "ltx-2.5-22b-ic-lora-deblur-0.9.safetensors",
        906080571, "62dce32f671429c0ca98fdba997cabb9925fcfe79bbf788c5aa62a3a4c4a5a93"),
    "ltx25_decompression": ("Decompression", "Lightricks/LTX-2.5-22b-IC-LoRA-Decompression",
        "34d894589c9ae0e4e62646c8d3e24fe95862a033", "ltx-2.5-22b-ic-lora-decompression-0.9.safetensors",
        906080571, "dd42b8fb53e2fb004bc36479ce4f1ea977ec5ba2160aba51e0fbfdcce00db0b1"),
    "ltx25_pixel_x2": ("Pixel spatial upscaler 2×", "Lightricks/LTX-2.5-22b-IC-LoRA-Pixel-Spatial-Upscaler",
        "0d85601add8298d431507144d370c9aa00ac7863", "ltx-2.5-22b-ic-lora-pixel-spatial-upscaler-x2-1.0.safetensors",
        327322640, "984851b769ea2bcb4c9e0a239a7676239e42c6a6001ddc69943b41ff0b283c1d"),
    "ltx25_slow_motion": ("Slow motion control", "Lightricks/LTX-2.5-22b-LoRA-Slow-Motion-Control",
        "68f4fab435f82f6bfdd404f2ea398b773db076d7", "ltx-2.5-22b-lora-slow-motion-control-1.0.safetensors",
        654474448, "59d2b02bec69cdaf7d06ae297b9408c6a210919de0020938fa455e8df49cfad3"),
    "ltx25_cinemagraph": ("Cinemagraph", "Lightricks/LTX-2.5-22b-LoRA-Cinemagraph",
        "88ce4c6a22b152164188e9933421e60df71f3f27", "ltx-2.5-22b-lora-cinemagraph-0.9.safetensors",
        201462650, "fcd06225e1646080cbb21958a25c9f339ee484519e798bfb00c9b91022cfccfa"),
}.items():
    CATALOG[package_id] = dict(
        name=f"LTX 2.5 · {name}", gated=True,
        license_url=f"https://huggingface.co/{repo}",
        note="Optional adapter for the publisher's matching workflow.",
        files=[_file("loras", filename, repo, revision, filename, size, digest)],
    )

CATALOG["ltx25_distillation"] = dict(
    name="LTX 2.5 · Distillation adapter 450", gated=True,
    license_url="https://huggingface.co/Lightricks/LTX-2.5",
    note="Official distillation adapter for workflows using the LTX 2.5 dev transformer.",
    files=[_file("loras", "ltx-2.5-22b-distilled-lora-450-bf16.safetensors", "Lightricks/LTX-2.5",
        "69ecadd4932572caf956135d41cbcdbd697aa442", "loras/ltx-2.5-22b-distilled-lora-450-bf16.safetensors",
        8899889568, "86370bbf79a9eb4edaa158907e2b48a5188fe4c5dc8ce30c7eb8f2f131a9bbf5")],
)

CATALOG["ltx25_temporal_x2"] = dict(
    name="LTX 2.5 · Latent temporal upscaler 2×", gated=True,
    license_url="https://huggingface.co/Lightricks/LTX-2.5",
    note="Optional temporal-upscaling model for the publisher's matching workflow.",
    files=[_file("latent_upscale_models", "ltx-2.5-latent-temporal-upscaler-x2-bf16-1.0.safetensors", "Lightricks/LTX-2.5",
        "69ecadd4932572caf956135d41cbcdbd697aa442", "latent_upscale_models/ltx-2.5-latent-temporal-upscaler-x2-bf16-1.0.safetensors",
        261944000, "2bc3300f2b3c3c1834d72164fbf13a3b9fd73e5a741e8a2c3f4035f89a75c3fe")],
)

CATALOG["flux2_klein_9b_bf16"]["files"] += CATALOG["flux2_klein_9b"]["files"][1:]
CATALOG["flux3_klein_bf16"]["files"] += CATALOG["flux3_klein"]["files"][1:]
CATALOG["ph3_image_edit"] = dict(
    name="P-H3 Image · edit", gated=False,
    license_url="https://huggingface.co/PrunaAI/P-H3-Image-Comfy",
    note="Native eight-step P-H3 image editing, including its prompt upsampler. Reuses the H3 first/last-frame diffusion model. Requires a recent ComfyUI with PH3ImageConditioning; large images can need RAM offloading on 16 GB GPUs. Review the P-H3 and MiniMax H3 licences.",
    files=[
        CATALOG["h3_first_last"]["files"][0],
        _file("loras", "p-h3-image_lora_bf16.safetensors", "PrunaAI/P-H3-Image-Comfy", "44a0fb73f299da1bb715bdb5ff59ce3fd3c6f543", "loras/p-h3-image_lora_bf16.safetensors", 1956195360, "0e9013ae2873e3415dcb7bb59a9677293bdbdb6f663e138a79bb9bdced00ea61"),
        _file("text_encoders", "p-h3-image_text_encoder_int8_convrot.safetensors", "PrunaAI/P-H3-Image-Comfy", "44a0fb73f299da1bb715bdb5ff59ce3fd3c6f543", "text_encoders/p-h3-image_text_encoder_int8_convrot.safetensors", 5120870504, "fb42c9ff0597e61729475d0b48b69b591ffe06d0b442a79dde22b14fadbe1c0f"),
        _file("text_encoders", "p-h3-image_prompt_upsampler_w4a8.safetensors", "PrunaAI/P-H3-Image-Comfy", "44a0fb73f299da1bb715bdb5ff59ce3fd3c6f543", "text_encoders/p-h3-image_prompt_upsampler_w4a8.safetensors", 6724096116, "74b206c0e3133aa0d1983fd8658c1526a53863cdcca5184538388e927f4e989b"),
        _file("vae", "p-h3-image_vae_int8_convrot.safetensors", "PrunaAI/P-H3-Image-Comfy", "44a0fb73f299da1bb715bdb5ff59ce3fd3c6f543", "vae/p-h3-image_vae_int8_convrot.safetensors", 3146996440, "583e0d43354b6b833aa9a0815a5fac831b1ef6d0c19a7eaa0616980a3dab5ffe"),
    ])

# Complete Ripple packages are kept in the main Studio installer so a newly
# installed user can set up either engine from the active workspace in one go.
# File entries are shared with existing packages for consistent reuse.
CATALOG["h3_ripple"] = dict(
    name="H3 Ripple · video edits", gated=False,
    license_url="https://huggingface.co/WepeNerd/H3_Ripple",
    note="H3 video model, text encoder, video VAE and Ripple adapters. The separate ComfyUI-WepeNerd extension is also required. Review the MiniMax H3 and Ripple licences.",
    files=[
        CATALOG["h3_first_last"]["files"][0],
        CATALOG["openjutsu_h3"]["files"][1],
        CATALOG["openjutsu_h3"]["files"][2],
        _file("loras", "pika_h3_flex_fl2va_v1_bf16.safetensors", "Comfy-Org/MiniMax-H3", "54472221d27c695fca9621b0c3ed52f06c4af707", "loras/pika_h3_flex_fl2va_v1_bf16.safetensors", 1956172304, "cc5453aeecd6189468409003fe4cf1b57e52ff3a830a0a154b87decbe07358b7"),
        _file("loras", "minimax_H3_Ripple-v1.safetensors", "WepeNerd/H3_Ripple", "101969829e55a3510dcd496dfa638bc2de04138a", "minimax_H3_Ripple-v1.safetensors", 298280360, "557eee935073acf8e507f228c1763bfe7379b1aae03bb3da0770a20a62fc6232"),
    ])

CATALOG["h3_plate_fill"] = dict(
    name="MiniMax H3 · masked video edits", gated=False,
    license_url="https://huggingface.co/Comfy-Org/MiniMax-H3",
    note="MiniMax H3 reference model, inpainting ControlNet and fast adapter for Add, Remove and Replace.",
    files=[*CATALOG["h3_reference_core"]["files"], *CATALOG["h3_control"]["files"],
           _file("loras", "minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors",
                 "Comfy-Org/MiniMax-H3", "4b53a35191437de05370da548e59aeabe2a5a09a",
                 "loras/minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors", 1956193000,
                 "5b9ab5ade15d0775676d01a907268a69a1468dc6033b3b0d3ded5502f3ebb84c")],
)

CATALOG["ltx_ripple"] = dict(
    name="LTX 2.5 Ripple · video edits", gated=True,
    license_url="https://huggingface.co/Lightricks/LTX-2.5",
    note="LTX 2.5, its Gemma encoder and VAEs, plus the first-frame Ripple adapter. Accept the LTX model terms on Hugging Face; review the Ripple adapter licence separately.",
    files=[
        CATALOG["ltx25_core"]["files"][0],
        CATALOG["ltx25_text_int8"]["files"][0],
        CATALOG["ltx25_core"]["files"][1],
        CATALOG["ltx25_core"]["files"][2],
        {**_file("loras", "LTX25_Ripple_v11.safetensors", "WepeNerd/LTX-Ripple", "76abac5ede8a3415b9d1cd803843a38ecb351600", "LTX25_Ripple_v11.safetensors", 654443392, "bde543610144e5bba78782fb0ac18daa663fc087c2212244b8116deb1925ee2a"), "gated": False},
    ])

CATALOG["h3_extend_quality"] = {
    **CATALOG["h3_reference_core"],
    "name": "MiniMax H3 · Extend length (Quality)",
    "note": "Local reference model, text encoder and video/audio VAEs for clip continuation.",
}
CATALOG["h3_extend_turbo"] = {
    **CATALOG["h3_extend_quality"],
    "name": "MiniMax H3 · Extend length (Turbo)",
    "note": "Local clip continuation setup with the Turbo adapter.",
    "files": [*CATALOG["h3_reference_core"]["files"], CATALOG["h3_first_last"]["files"][4]],
}

CATALOG["relayvsr_x2"] = dict(
    name="RelayVSR · 2× INT8", gated=False,
    license_url="https://huggingface.co/Comfy-Org/RelayVSR",
    note="Matched 2× diffusion model and Flash decoder. Requires ComfyUI with Relay VSR support.",
    files=[
        _file("diffusion_models", "relayvsr_x2_lightx2v_int8_convrot.safetensors", "Comfy-Org/RelayVSR",
              "202c35eb0a5bb64b7017d5a09ea9acea87b7a081", "diffusion_models/relayvsr_x2_lightx2v_int8_convrot.safetensors",
              5163295248, "240e75e0c17cf2845d559b25254a230ff7458f81449d7a8c5e7e3fb8275c7b3c"),
        _file("vae", "relayvsr_flash_vae_x2_fp32.safetensors", "Comfy-Org/RelayVSR",
              "202c35eb0a5bb64b7017d5a09ea9acea87b7a081", "vae/relayvsr_flash_vae_x2_fp32.safetensors",
              127759464, "b5bb0339acb5b52545911ea29a51b4c5b805776a779222b5a14591571f42e21c"),
    ],
)

CATALOG["relayvsr_x2_bf16"] = dict(
    name="RelayVSR · 2× BF16", gated=False,
    license_url="https://huggingface.co/lightx2v/RelayVSR_X2",
    note="Original LightX2V BF16 weights and the shared 2× Flash decoder. Uses more memory than INT8.",
    files=[
        _file("diffusion_models", "relayvsr_lightx2v_bf16_original.safetensors", "lightx2v/RelayVSR_X2",
              "bdaba6f33b6ec0b7f8a7d0c32c871e2539d1193b", "wan_x2.safetensors",
              10127172392, "12c0469ee5cdeb7adc180eb8704d074fa078f73332ee08827fc1ed932132cb4d"),
        CATALOG["relayvsr_x2"]["files"][1],
    ])

CATALOG["seedvr2_7b_x2"] = dict(
    name="SeedVR2 7B INT8 · 2× video upscale", gated=False,
    license_url="https://huggingface.co/Comfy-Org/SeedVR2",
    note="SeedVR2 7B INT8 diffusion model and its matching FP16 video VAE. Requires ComfyUI with native SeedVR2 support.",
    files=[
        _file("diffusion_models", "seedvr2_7b_int8_convrot.safetensors", "Comfy-Org/SeedVR2",
              "df48879708206a403d2a61acd55578c2e80fd233", "diffusion_models/seedvr2_7b_int8_convrot.safetensors",
              8334897976, "5aa0d25fc9d35e449b659d0c9a5dcb22e2a4fa04032101b95a39da42b32c1be6"),
        _file("vae", "seedvr2_ema_vae_fp16.safetensors", "Comfy-Org/SeedVR2",
              "df48879708206a403d2a61acd55578c2e80fd233", "vae/seedvr2_ema_vae_fp16.safetensors",
              501324814, "20678548f420d98d26f11442d3528f8b8c94e57ee046ef93dbb7633da8612ca1"),
    ],
)

CATALOG["ltx25_latent_x2"] = dict(
    name="LTX 2.5 · Latent 2×", gated=True,
    license_url=CATALOG["ltx25_core"]["license_url"],
    note="Spatial upscaler and matching video VAE. Accept the LTX 2.5 terms on Hugging Face.",
    files=[CATALOG["ltx25_core"]["files"][index] for index in (1, 3)],
)

CATALOG["ltx25_tiled_x2"] = dict(
    name="LTX 2.5 · Refine (SDR)", gated=True,
    license_url=CATALOG["ltx25_refine"]["license_url"],
    note="Accept the LTX 2.5 and Refine Details terms. Requires the Lightricks ComfyUI-LTXVideo extension.",
    files=[CATALOG["ltx25_core"]["files"][0], CATALOG["ltx25_full_vae"]["files"][0],
           CATALOG["ltx25_text_int8"]["files"][0], CATALOG["ltx25_refine"]["files"][0]],
)

CATALOG["ltx25_hdr_refine_x2"] = dict(
    name="LTX 2.5 · Refine (HDR)", gated=True,
    license_url=CATALOG["ltx25_refine"]["license_url"],
    note="Two-stage native HDR refinement. Accept the LTX 2.5 and Refine Details terms. Requires ComfyUI-LTXVideo.",
    files=[*CATALOG["ltx25_tiled_x2"]["files"], CATALOG["ltx25_core"]["files"][3]],
)

CATALOG["ltx_alpha"] = dict(
    name="LTX 2.5 · extract alpha", gated=True,
    license_url="https://huggingface.co/Lightricks/LTX-2.5-22b-IC-LoRA-Alpha-Gen",
    note="Complete files for Extract alpha. Accept the LTX 2.5 and Alpha Gen terms on Hugging Face. Existing shared LTX models are reused.",
    files=[
        CATALOG["ltx25_core"]["files"][0],
        CATALOG["ltx25_text_int8"]["files"][0],
        CATALOG["ltx25_core"]["files"][1],
        CATALOG["ltx25_core"]["files"][2],
        _file("loras", "ltx-2.5-22b-ic-lora-alpha-gen-0.9.safetensors", "Lightricks/LTX-2.5-22b-IC-LoRA-Alpha-Gen", "4cc554f7f8dd858b50e80f1d37d70ce0103f5c94", "ltx-2.5-22b-ic-lora-alpha-gen-0.9.safetensors", 1308787472, "d9e143f979e0756f0c83d772e6a8890f4c6b933db1f7d93fc06e25c179f3fd36"),
    ])


# Official retrained synthetic-only adapter; shared LTX files remain deduplicated.
CATALOG['ltx_paint_vfx'] = dict(
    name='Paint VFX · LTX 2.5 painted fluid', gated=True,
    license_url='https://huggingface.co/AInVFX/ainvfx-fluid',
    note='Painted keyframes become smoke, fire, explosions or liquid with the painted-frame adapter. Uses the LTX-2.x Community License. Existing shared LTX 2.5 files are reused. This produces SDR RGB video; alpha and HDR conversion are separate operations.',
    files=[CATALOG['ltx25_core']['files'][0], CATALOG['ltx25_text_int8']['files'][0],
           CATALOG['ltx25_core']['files'][1], CATALOG['ltx25_core']['files'][2],
           {**_file('loras', 'ainvfx-fluid.safetensors', 'AInVFX/ainvfx-fluid',
                    '6acb88df82c38a1f288a8f94fbd8b70eb5f975fb', 'ltx-2.5/ainvfx-fluid.safetensors',
                    654446320, '167b4ccfd3ed5e95c7973a0233f8fbd8edb5e9182ecb3998bd972661c861ebaa'), 'gated': False}])

CATALOG['ltx25_camera'] = dict(name='Camera angle · shared scene and LTX 2.5', gated=True,
    license_url='https://huggingface.co/Lightricks/LTX-2.5',
    note='Joint DA3 camera reconstruction and native LTX 2.5 rendering. CrossView v2 is a 2.3-trained adapter with matching 2.5 tensor dimensions; camera quality must be reviewed on your shots.',
    files=[*CATALOG['ltx25_core']['files'], CATALOG['ltx25_text_int8']['files'][0],
        {**_file('geometry_estimation','depth_anything_3_base.safetensors','Comfy-Org/Depth-Anything-3','657708b0ec5f218cbf14bff0bb2cb8c58ea3fe33','geometry_estimation/depth_anything_3_base.safetensors',541524124,'418c0d2ea857e2d1215fa51baa46833f499a62eb2400ec63d337aa20d326414f'),'gated':False},
        {**_file('loras','LTX2.3-22B_IC-LoRA-CrossView-Warp_v2_6000.safetensors','Cseti/LTX2.3-22B_IC-LoRA-CrossView-Warp_v2','17a34a4664586131340d68f73c4aa3152ed27efc','LTX2.3-22B_IC-LoRA-CrossView-Warp_v2_6000.safetensors',327287384,'e9796a6e14a8f8fadf0eda6c0ccc6c300c02bd5457fe9a0d4b91ffec39badda3'),'gated':False}])

CATALOG['panorama_hdri'] = dict(name='Panorama / HDRI · Klein 9B 360 adapter',gated=False,
    license_url='https://huggingface.co/nomadoor/flux-2-klein-9B-360-erp-outpaint-lora',
    note='Seamless SDR panorama generation with the matching FLUX.2 Klein 9B model. Real HDR sources and artist-added lights are preserved in float EXR export by the HDRI builder.',
    files=[_file('loras','flux-2-klein-9B-360-erp-outpaint-lora_V1.safetensors','nomadoor/flux-2-klein-9B-360-erp-outpaint-lora','64b1a5d1e2dea2d9173a5ea46e09645672e2acfb','flux-2-klein-9B-360-erp-outpaint-lora_V1.safetensors',82867136,'204e8b96027f7f329a9327bad763bd2461f7bb0ed3e09e1c6d0a7b9f7ee1a148')])

CATALOG["switchx_face_refine"] = dict(name="SwitchX · face refinement", gated=False,
        license_url="https://huggingface.co/opencv/face_detection_yunet/blob/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/LICENSE",
        note="YuNet face landmarks for the optional SwitchX source-performance pass.",
        files=[_file("detection", "face_detection_yunet_2023mar.onnx", "opencv/face_detection_yunet",
                     "3cc26e7f1014a5ee5d74a42acee58bafc9d0a310", "face_detection_yunet_2023mar.onnx",
                     232_589, "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4")])


# Existing installations can use either exact published Flux VAE layout.
# Keep the selected pack's download URL, size and digest unchanged.
from functools import lru_cache

_FLUX_VAE_LAYOUTS = {
    (f["size_bytes"], f["sha256"])
    for name in ("flux2_klein_9b", "flux2_dev")
    for f in CATALOG[name]["files"]
    if f["folder"] == "vae" and f["filename"] == "flux2-vae.safetensors"
}


def _file_identity(stat):
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


@lru_cache(maxsize=32)
def _hash_flux_vae(path, identity):
    # A first scan runs in a worker. Polls of an unchanged file only stat it.
    with path.open("rb") as stream:
        # On Windows fstat and path.stat can report different ctimes.
        if _file_identity(os.fstat(stream.fileno()))[:4] != identity[:4]:
            raise ValueError("The VAE changed before verification; check again.")
        sha = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(chunk)
        # On Windows fstat and path.stat can report different ctimes.
        if _file_identity(os.fstat(stream.fileno()))[:4] != identity[:4]:
            raise ValueError("The VAE changed during verification; check again.")
    return sha.hexdigest()


def _flux_vae_verified(path):
    try:
        snapshot = path.stat()
        if snapshot.st_size not in {size for size, _ in _FLUX_VAE_LAYOUTS}:
            return False
        identity = _file_identity(snapshot)
        digest = _hash_flux_vae(path, identity)
        return _file_identity(path.stat()) == identity and (snapshot.st_size, digest) in _FLUX_VAE_LAYOUTS
    except OSError as exc:
        raise ValueError("Cannot verify existing Flux VAE. Check access; no file was replaced.") from exc


# Existing files only. The download recipe remains pinned to Comfy-Org.
_H3_VAE_NAME = "minimax_h3_video_vae_int8_convrot.safetensors"
_H3_DIRECTOR_PINS = {
    (2811065184, "52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e"):
        ("Comfy-Org/MiniMax-H3", "912b6e38b2092ec4d2e86d24183e0d59ea059d48", "Comfy-Org INT8"),
    (3171670912, "9bb2d96f218c76babd85e0611b85ca8fb330a90546c01a0005e8a58a59593410"):
        ("Kijai/MiniMax-H3-experimental", "43680538b2fc75274b1852b41b1e9cc7956b5dfb", "Kijai INT8 (experimental)"),
}


def _director_receipt(roots, filenames):
    # Match installedVideoModel: exact enum first, otherwise one nested enum.
    # Physical aliases of one file are safe; never bless a shadowed second file.
    names = {str(n).replace(chr(92), "/") for n in (filenames or {}).get("vae", ())
             if str(n).replace(chr(92), "/").split("/")[-1] == _H3_VAE_NAME}
    if any((Path(root) / _H3_VAE_NAME).is_file() for root in roots):
        names = {_H3_VAE_NAME}
    if len(names) != 1:
        return None
    name = next(iter(names))
    if Path(name).is_absolute() or ".." in Path(name).parts:
        return None
    try:
        files = [Path(root) / name for root in roots if (Path(root) / name).is_file()]
        if not files or any(not path.samefile(files[0]) for path in files[1:]):
            return None
        path = files[0]
        identity = _file_identity(path.stat())
        if not any(identity[2] == size for size, _ in _H3_DIRECTOR_PINS):
            return None
        # Shared stat-keyed digest cache, never a filename or size-only approval.
        digest = _hash_flux_vae(path, identity)
        pin = _H3_DIRECTOR_PINS.get((identity[2], digest))
        if not pin or _file_identity(path.stat()) != identity:
            return None
        return dict(loader_name=name, size_bytes=identity[2], sha256=digest,
                    repo=pin[0], revision=pin[1], label=pin[2])
    except (OSError, ValueError):
        return None


def _download_metadata(item, recipe):
    from urllib.parse import quote
    browser_url = ('https://huggingface.co/' + item['repo'] + '/resolve/' + item['revision'] + '/' + quote(item['remote_path'], safe='/') + '?download=true') if all(item.get(key) for key in ('repo', 'revision', 'remote_path')) else None
    return {**item, 'gated': item.get('gated', recipe['gated']), 'model_card': 'https://huggingface.co/' + item['repo'] if item.get('repo') else None, 'browser_url': browser_url}


def inspect(model_id, locations, filenames=None):
    """Return required files and exact remaining bytes, including shared files."""
    if model_id not in CATALOG:
        raise ValueError("This model has no verified download recipe yet.")
    recipe = CATALOG[model_id]
    files = []
    for item in recipe['files']:
        relative = Path(*item['filename'].replace('\\', '/').split('/'))
        roots = locations.get(item['folder'], [])
        if not roots:
            raise ValueError("ComfyUI has no configured model folder for " + item['folder'])
        candidates = [Path(root) / relative for root in roots
                      if (Path(root) / relative).is_file()]
        if not candidates and filenames:
            leaf = item['filename'].replace('\\', '/').rsplit('/', 1)[-1]
            candidates = [Path(root) / name for name in filenames.get(item['folder'], ())
                          if name.replace('\\', '/').rsplit('/', 1)[-1] == leaf
                          for root in roots if (Path(root) / name).is_file()]
        # A broken copy in an earlier search root must not hide a usable copy
        # in a later root. Never overwrite either copy during installation.
        existing = next((path for path in candidates if path.stat().st_size == item['size_bytes']),
                        candidates[0] if candidates else None)
        incomplete = bool(existing and existing.stat().st_size != item['size_bytes'])
        if (existing and item['folder'] == 'vae' and item['filename'] == 'flux2-vae.safetensors'
                and (item['size_bytes'], item['sha256']) in _FLUX_VAE_LAYOUTS):
            # Even a second good copy cannot overrule an ambiguous first search root.
            incomplete = not all(_flux_vae_verified(candidate) for candidate in candidates)
        details = {}
        if model_id == "h3_first_last" and item["folder"] == "vae" and item["filename"] == _H3_VAE_NAME:
            receipt = _director_receipt(roots, filenames) if existing else None
            details["director_vae"] = receipt
            incomplete = bool(existing and not receipt)
        files.append({**_download_metadata(item, recipe), **details,
                      'installed': bool(existing) and not incomplete, 'incomplete': incomplete,
                      'destination': str(existing or (Path(roots[0]) / relative))})
    return dict(id=model_id, name=recipe['name'], gated=recipe['gated'], note=recipe.get('note', ''),
                license_url=recipe['license_url'], files=files,
                remaining_bytes=sum(f['size_bytes'] for f in files if not f['installed']))


def _rename_noreplace(source, destination):
    """Atomically publish without replacing an existing file on Windows or Linux.

    Windows' os.rename refuses an existing destination. Linux renameat2 with
    RENAME_NOREPLACE provides the same guarantee, including on filesystems
    which do not implement hard links. Other POSIX platforms must use hard links
    until they offer an equivalent verified atomic operation.
    """
    if os.name == 'nt':
        os.rename(source, destination)
        return
    import ctypes
    libc = ctypes.CDLL(None, use_errno=True)
    rename = getattr(libc, 'renameat2', None)
    if rename is None:
        raise OSError(errno.ENOTSUP, 'Atomic no-overwrite rename is unavailable')
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(-100, os.fsencode(source), -100, os.fsencode(destination), 1):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), str(destination))


def _publish_verified(source, destination):
    """Publish only a completed file; never expose a partial or overwrite."""
    try:
        os.link(source, destination)
    except FileExistsError:
        raise
    except OSError:
        _rename_noreplace(source, destination)


def _check_publish_supported(directory, job_id):
    """Test the exact target filesystem before a potentially multi-GB download."""
    source = directory / ('.zura-' + job_id + '.probe')
    destination = directory / ('.zura-' + job_id + '.probe-installed')
    try:
        with source.open('xb'):
            pass
        _publish_verified(source, destination)
    except OSError as exc:
        raise RuntimeError('This model folder does not support safe, atomic installation. Choose another ComfyUI model folder.') from exc
    finally:
        source.unlink(missing_ok=True)
        destination.unlink(missing_ok=True)

class DownloadManager:
    """One explicit job at a time; streamed, cancellable and verified on disk."""
    def __init__(self, locations):
        self.locations = locations
        self._lock = threading.Lock()
        self._jobs = {}
        self._active = None

    def status(self, job_id):
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise ValueError('Unknown model download.')
            return {key: value for key, value in job.items() if key != 'cancel'}

    def active(self):
        """Expose the active job for reconnecting; never starts a download."""
        with self._lock:
            job = self._jobs.get(self._active)
            if not job or job['phase'] in ('done', 'failed', 'cancelled'):
                return None
            return {key: value for key, value in job.items() if key != 'cancel'}

    def cancel(self, job_id):
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise ValueError('Unknown model download.')
            job['cancel'].set()

    def start(self, model_id, file_keys=None, token=None):
        ids = [model_id] if isinstance(model_id, str) else model_id
        if not isinstance(ids, list) or not ids or len(ids) > len(CATALOG) or any(not isinstance(value, str) or value not in CATALOG for value in ids):
            raise ValueError('Choose model packages from the download list.')
        if token is not None and (not isinstance(token, str) or len(token) > 512 or not re.fullmatch(r'hf_[A-Za-z0-9]+', token)):
            raise ValueError('Enter a valid Hugging Face read token or leave it empty.')
        unique = {}
        for identity in dict.fromkeys(ids):
            for item in inspect(identity, self.locations, getattr(self, 'filenames', None))['files']:
                unique[(item['folder'] + '/' + item['filename']).replace('\\', '/').lower()] = item
        if file_keys is not None:
            if not isinstance(file_keys, list) or not file_keys or any(not isinstance(key, str) or key not in unique for key in file_keys):
                raise ValueError('Choose files from the selected model packages.')
            unique = {key: unique[key] for key in dict.fromkeys(file_keys)}
        recipe = {'files': list(unique.values()), 'remaining_bytes': sum(item['size_bytes'] for item in unique.values() if not item['installed'])}
        incomplete = next((item for item in recipe['files'] if item['incomplete']), None)
        if incomplete:
            raise ValueError('An existing model file differs from this download: ' + incomplete['filename'] + '. It may be another version or incomplete. Check it before moving it; it will not be overwritten.')
        with self._lock:
            if self._active is not None:
                raise ValueError('Another model download is already running.')
            job_id = uuid.uuid4().hex
            self._jobs[job_id] = dict(id=job_id, model_id=ids[0], model_ids=list(dict.fromkeys(ids)), phase='queued',
                done_bytes=0, total_bytes=recipe['remaining_bytes'], current_file='',
                error='', auth_required=False, cancel=threading.Event())
            self._active = job_id
        threading.Thread(target=self._run, args=(job_id, recipe, token), daemon=True).start()
        return job_id

    def _run(self, job_id, recipe, token=None):
        import requests
        try:
            if not token:
                try:
                    from ..model_access import credential
                    token = credential()
                except ImportError:  # Direct module loading in catalogue tools.
                    try:
                        from huggingface_hub import get_token
                        token = get_token()
                    except (ImportError, OSError):
                        token = None
            for item in recipe['files']:
                if item['installed']:
                    continue
                with self._lock:
                    job = self._jobs[job_id]
                    if job['cancel'].is_set():
                        job['phase'] = 'cancelled'
                        return
                    job.update(phase='downloading', current_file=item['filename'])
                destination = Path(item['destination'])
                destination.parent.mkdir(parents=True, exist_ok=True)
                _check_publish_supported(destination.parent, job_id)
                if shutil.disk_usage(destination.parent).free < item['size_bytes']:
                    raise RuntimeError('Not enough free disk space for ' + item['filename'])
                temporary = destination.parent / ('.zura-' + job_id + '.part')
                url = 'https://huggingface.co/' + item['repo'] + '/resolve/' + item['revision'] + '/' + item['remote_path']
                try:
                    digest = hashlib.sha256()
                    count = 0
                    headers = {'Authorization': 'Bearer ' + token} if token else {}
                    with requests.get(url, headers=headers, stream=True, timeout=(15, 60)) as response:
                        if response.status_code in (401, 403) or 'text/html' in getattr(response, 'headers', {}).get('Content-Type', '').lower():
                            with self._lock:
                                self._jobs[job_id].update(auth_required=True, access_repo=item['repo'], access_reason='terms_or_permissions' if token else 'connect')
                            raise RuntimeError('Hugging Face access is required. Connect your account, open the model terms and accept or request access, then retry missing models. Or download in your browser and install the file.')
                        response.raise_for_status()
                        with temporary.open('xb') as output:
                            for chunk in response.iter_content(chunk_size=1024*1024):
                                if self._jobs[job_id]['cancel'].is_set():
                                    with self._lock:
                                        self._jobs[job_id]['phase'] = 'cancelled'
                                    return
                                if not chunk:
                                    continue
                                count += len(chunk)
                                if count > item['size_bytes']:
                                    raise RuntimeError('Download size did not match the expected model file.')
                                output.write(chunk)
                                digest.update(chunk)
                                with self._lock:
                                    self._jobs[job_id]['done_bytes'] += len(chunk)
                    if count != item['size_bytes'] or digest.hexdigest() != item['sha256']:
                        raise RuntimeError('Download failed its size or integrity check.')
                    # Hard link or exclusive rename publishes a verified file
                    # atomically and refuses to replace a concurrent install.
                    # Serialize the final cancellation check with publication:
                    # a cancel accepted before this point must not install the
                    # just-downloaded file.
                    with self._lock:
                        if self._jobs[job_id]['cancel'].is_set():
                            self._jobs[job_id]['phase'] = 'cancelled'
                            return
                        _publish_verified(temporary, destination)
                finally:
                    temporary.unlink(missing_ok=True)
            with self._lock:
                job = self._jobs[job_id]
                job.update(phase='cancelled' if job['cancel'].is_set() else 'done', current_file='')
            getattr(self, 'on_installed', lambda: None)()
        except Exception as exc:
            with self._lock:
                # Avoid exposing request URLs, tokens or machine paths to the UI.
                message = str(exc) if isinstance(exc, RuntimeError) else 'Download failed. Check the connection and try again.'
                self._jobs[job_id].update(phase='failed', error=message)
        finally:
            with self._lock:
                self._active = None


def _default_models_root(folder_paths):
    return default_models_dir(folder_paths)


def _preferred_roots(folder_paths, folder, roots, base):
    return preferred_category_roots(folder_paths, folder, roots)


def folder_locations(folder_paths, folders):
    """Discover currently registered model categories without assuming import order."""
    locations = {}
    base = _default_models_root(folder_paths)
    for folder in folders:
        try:
            roots = folder_paths.get_folder_paths(folder)
        except KeyError:
            roots = []
        locations[folder] = _preferred_roots(folder_paths, folder, roots, base)
    return locations


def register(routes, response):
    """Register same-origin Studio endpoints; no network call until POST start."""
    import folder_paths
    from aiohttp import web
    from ..media_source import require_same_origin
    from ..model_folders import register as register_folders
    from ..model_access import register as register_access
    from ..model_file_import import register as register_import
    register_folders(routes, response)
    register_access(routes, response, CATALOG)
    folders = {item['folder'] for model in CATALOG.values() for item in model['files']}
    manager = DownloadManager(folder_locations(folder_paths, folders))
    manager.on_installed = lambda: getattr(folder_paths, 'filename_list_cache', {}).clear()

    def refresh_locations():
        manager.locations = folder_locations(folder_paths, folders)
        manager.filenames = {}
        for folder in folders:
            try:
                manager.filenames[folder] = folder_paths.get_filename_list(folder)
            except (KeyError, OSError):
                manager.filenames[folder] = []

    def import_item(model_id, filename):
        if model_id not in CATALOG or not any(item['filename'] == filename for item in CATALOG[model_id]['files']):
            raise ValueError('Choose a model file from the package list.')
        refresh_locations()
        return next(item for item in inspect(model_id, manager.locations, manager.filenames)['files'] if item['filename'] == filename)

    for base in ('/zura/studio/model-downloads', '/genj/studio/model-downloads'):
        register_import(routes, base, manager, import_item, _check_publish_supported, _publish_verified, response)

    @routes.get('/zura/studio/setup-plan/{model_id}')
    @routes.get('/genj/studio/setup-plan/{model_id}')
    @response
    async def setup_plan(request):
        require_same_origin(request)
        from .setup_plan import plan
        result = await asyncio.to_thread(plan, request.match_info["model_id"], folder_paths)
        if not result["id"].startswith("paintout_"):
            result.setdefault("active", manager.active())
        return web.json_response(result, headers={"Cache-Control": "no-store"})

    @routes.get('/zura/studio/model-downloads')
    @routes.get('/genj/studio/model-downloads')
    @response
    async def catalogue(request):
        require_same_origin(request)
        def collect():
            refresh_locations()
            results = []
            for name, recipe in CATALOG.items():
                try:
                    results.append(inspect(name, manager.locations, manager.filenames))
                except ValueError as exc:
                    results.append({'id': name, 'name': recipe['name'], 'error': str(exc), 'files': []})
            return results
        models = await asyncio.to_thread(collect)
        return web.json_response({'models': models, 'active': manager.active()})

    @routes.post('/zura/studio/model-downloads')
    @routes.post('/genj/studio/model-downloads')
    @response
    async def start(request):
        require_same_origin(request)
        data = await request.json()
        if not isinstance(data, dict) or set(data) - {'model_id', 'model_ids', 'file_keys', 'token'}:
            raise ValueError('Choose model packages from the download list.')
        await asyncio.to_thread(refresh_locations)
        identity = await asyncio.to_thread(manager.start, data.get('model_ids', data.get('model_id')), data.get('file_keys'), data.get('token'))
        return web.json_response({'id': identity})

    @routes.get('/zura/studio/model-downloads/{identity}')
    @routes.get('/genj/studio/model-downloads/{identity}')
    @response
    async def status(request):
        require_same_origin(request)
        return web.json_response(manager.status(request.match_info['identity']))

    @routes.post('/zura/studio/model-downloads/{identity}/cancel')
    @routes.post('/genj/studio/model-downloads/{identity}/cancel')
    @response
    async def cancel(request):
        require_same_origin(request)
        manager.cancel(request.match_info['identity'])
        return web.json_response({'ok': True})
