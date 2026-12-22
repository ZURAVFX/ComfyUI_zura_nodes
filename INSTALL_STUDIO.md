# Install or update Zura Studio

Zura Studio comes with **Zura Nodes** for ComfyUI. Keep one copy in the ComfyUI installation you actually open. You can start with a supported hosted workflow without downloading a local video model.

## Start with ComfyUI Manager

1. Open **Manager → Install Custom Nodes**, search for **Zura Nodes** and check that the publisher is **ZURAVFX**. Choose **Install**, or **Update** if it is already installed.
2. Wait for any running jobs to finish. Restart that ComfyUI instance and refresh the window.
3. Click **Zura Studio** on the graph or use **Zura → Open Zura Studio**. Choose Image, Video or Audio and a workflow.
4. Open **Setup**. Check the active folders and missing nodes before downloading anything. For supported hosted shots, choose the cloud option and use the normal Comfy sign-in. [Compare render routes](docs/STUDIO_CLOUD_ROUTES.md).

**Already have Studio?** Update the same pack through the same channel. Back up any local edits first. Keep models, input, output and user folders. If you installed from Git, update the existing checkout with a fast-forward and install any changed requirements in the same environment. Avoid adding a second ZIP beside a Git or Manager installation.

## Shared Cloud

Choose **Shared Cloud** on a supported shot or **Cloud → Shared timeline** in Director. Shared jobs use your Comfy Cloud workspace and credits. Follow the [one-time connection steps](docs/DIRECTOR_COMFY_CLOUD.md#connect-once) on the computer running ComfyUI. Hosted models use the normal Comfy sign-in and have separate controls. No private deployment is required for shared jobs.

## Windows setup if Manager does not offer the release

1. Download **Zura-Studio-Setup-Windows-1.7.0.zip** from [the official GitHub release](https://github.com/ZURAVFX/ComfyUI_zura_nodes/releases/tag/v1.7.0). Choose **Extract All** in Downloads. Keep the setup folder beside the launcher.
2. Close ComfyUI after your queue finishes. Double-click **Install Zura Studio.cmd** and choose your trusted **ComfyUI** folder or its Windows portable parent folder. You can also drag that folder onto the launcher.
3. Check the folder, Python and proposed changes. Type **Y** and press Enter to continue. If Python packages are missing, setup uses the selected environment's pip and needs internet access. Setup does not download models or start cloud services.
4. Start ComfyUI, refresh your browser and choose **Zura Studio → Setup**.

If ComfyUI Desktop keeps your data and backend in different folders, use Manager. This helper supports one local Python environment in `.venv`, `venv` or a portable Python folder. It can upgrade an unchanged official 1.4.0 through 1.6.1 ZIP. It leaves Git, Manager, linked or edited copies alone. If you use one of those, update through your original installation method. If Windows blocks the launcher, use Manager or the manual steps below.

For an upgrade, setup shows the backup location beside `custom_nodes`. To roll back, close ComfyUI, move the new pack out of `custom_nodes`, then move the backup back into `custom_nodes` under the previous pack name. The backup covers the node files only. Python package changes are separate.

## Manual installation

Download **ComfyUI_zura_nodes-1.7.0.zip** from [GitHub Releases](https://github.com/ZURAVFX/ComfyUI_zura_nodes/releases/tag/v1.7.0). Extract the ZIP into `ComfyUI/custom_nodes`. The ZIP already contains the `ComfyUI_zura_nodes` folder. Check that `requirements.txt` is directly inside that folder.

For Windows portable, open Command Prompt in the portable folder and run

```bat
python_embeded\python.exe -m pip install -r ComfyUI\custom_nodes\ComfyUI_zura_nodes\requirements.txt
```

For a virtual environment, open a terminal in the ComfyUI folder. On Windows with a local `.venv`, run

```bat
.venv\Scripts\python.exe -m pip install -r custom_nodes\ComfyUI_zura_nodes\requirements.txt
```

On macOS or Linux with a local `.venv`, run

```sh
.venv/bin/python -m pip install -r custom_nodes/ComfyUI_zura_nodes/requirements.txt
```

If your environment has a different name, use its Python executable. Restart ComfyUI and refresh the browser.

## If Studio does not appear

- Check the startup log for a failed import. A missing Python package usually means requirements were installed into a different Python environment.
- Confirm the installed folder contains both `__init__.py` and `requirements.txt` directly inside it. Remove any extra directory level from the extracted ZIP.
- If a node pack is already installed, enable it in this ComfyUI instance and restart before trying another download.
- For a painted edit area, enable Smart Image Crop and Stitch. Whole-image edits can run without that extension.
- For video work, make sure FFmpeg and FFprobe are available. For local Director with a video cue, enable Video Helper Suite and KJNodes. LTX Director uses WhatDreamsCost-ComfyUI. H3 Director uses the MiniMax H3 Director extension. Studio checks the actual loaded nodes.

## SwitchLight passes

**Video → SwitchLight passes** opens an editable ComfyUI graph in a separate tab. The normals pass needs [ComfyUI-NormalCrafterWrapper](https://github.com/AIWarper/ComfyUI-NormalCrafterWrapper), its model files and [Video Helper Suite](https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite). Studio identifies missing active nodes before opening the graph. **Open for inspection** lets you see the wiring without installing or running anything. A first run of the wrapper can download weights. Check the model terms and storage before running it.

Select your source in **Load Video FFmpeg**. The template loads up to 200 frames by default. Check that limit before running longer footage. The original audio and loaded frame rate connect directly to each video output. Depth and roto groups remain bypassed. **Back to Zura Studio** returns to the editor.

## Video Helper Suite warning

If ComfyUI warns about Unbatch disconnecting links between workflows, save all open workflows and update Video Helper Suite through Manager when an approved version with the [MatchType fix](https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite/commit/02dfc5ee26ceaaabd4c4dbff53e2075e258a626f) is available. Restart the affected ComfyUI instance and refresh the window. Zura does not suppress this warning or change other extensions during installation.

## Install models for your selected mode

Choose the mode you want to use. Its setup card shows the files still needed and the download size. Select **Install missing models** to install that selection. Studio reuses existing files and shared models; selecting a mode does not start a download.

**Change camera angle** now includes MoGe 3 geometry and the complete H3 render requirements. In **Setup details**, follow any Panorama extension or ComfyUI update instructions. Install extensions through ComfyUI Manager, restart ComfyUI, then select **Check setup**. The render button stays disabled until the required files and nodes are available.

For gated files, Studio checks access before downloading. Sign in with Hugging Face, open each listed publisher page and accept its terms or request access yourself. Use the same account in Studio. Return and select **Continue download**; an approval that is still pending must be granted by the publisher first. Browser downloads and **Install downloaded file** remain available. Read tokens are an advanced fallback.

Use **Use existing models or change folder** to reuse another model collection or choose a download drive. Camera geometry belongs in its `geometry_estimation` subfolder. Existing files with a different size are reported and never overwritten automatically.

## Create a character replacement

1. Add your source video and character references. Choose the clip interval.
2. Describe the look under **Describe your starting image**, then select **Create starting frame**. Source tracking and image creation run automatically with progress for each stage.
3. Review the image. Choose **Edit image** and **Regenerate image** to revise it, or **Use image & continue** to approve it. Approval opens the next stage without starting a video render.
4. Add optional video direction under **Direct your video**. Choose video resolution, sampling and audio, then select **Generate video**. Use **Cancel run** to stop.

A finished frame skips image generation. H3 **Head & face** uses the portrait directly; H3 viewport shots can use image references, original footage, or both. These routes show their own controls.

Wan Animate 2 is the separate **Character + background** engine choice. It regenerates the complete frame, without a spatial mask. See [its setup and limitations](docs/WAN_ANIMATE2.md); this local integration is not an artist-approved quality result yet.

For lighting changes, choose **Relight**: create and approve a Klein lighting image, then render with the supplied Wan 2.1 chained recipe. H3 is not required for this route.

For instruction-based still-image edits, open **Image > Edit image** and choose **Qwen Image Edit 2511** or **FLUX Klein 9B**. See [image editing](docs/IMAGE_EDIT.md) for the source/reference order, limits and validation status.

## Choose an engine and download its weights

Choose your workflow and model in Studio. When supported model files are missing, **Install missing models** shows their combined download size and installs the required model, text encoders, VAEs and adapters in one job. Shared files are counted once and existing files are reused. Download progress and cancellation stay beside the workflow controls.

Under **Use existing models or change folder**, add existing models folders on the computer running ComfyUI. Studio searches all their category subfolders. Choose **Download new models to** to select the destination for missing files, including the normal ComfyUI folders. Your folders and destination are remembered after restart. Removing a saved folder stops searching it; no model files are deleted. Other configured ComfyUI model folders remain searchable.

**Details** lists files, publisher terms and any required node extensions. Gated models may require accepting the publisher's terms and supplying a Hugging Face read token. Files outside the verified download catalogue still show manual setup guidance.

Download only the engine you plan to try first. Put every file under the matching `ComfyUI/models/` folder shown here. Names must match exactly. These are the versions the current Studio graphs request; do not rename other model variants to make them appear installed.

**Shared Studio files** used for masking, starting-image previews and optional audio separation:

- `checkpoints/sam3.1_multiplex_fp16.safetensors` from [Comfy-Org SAM 3.1](https://huggingface.co/Comfy-Org/sam3.1/blob/main/sam3.1_multiplex_fp16.safetensors).
- `diffusion_models/flux-2-klein-9b-fp8.safetensors` from [Black Forest Labs](https://huggingface.co/black-forest-labs/FLUX.2-klein-9b-fp8/blob/main/flux-2-klein-9b-fp8.safetensors); `text_encoders/qwen_3_8b_fp8mixed.safetensors` from [Comfy-Org](https://huggingface.co/Comfy-Org/vae-text-encorder-for-flux-klein-9b/blob/main/split_files/text_encoders/qwen_3_8b_fp8mixed.safetensors); and `vae/full_encoder_small_decoder.safetensors` from the [official FLUX.2 small decoder files](https://huggingface.co/black-forest-labs/FLUX.2-small-decoder/tree/main). The BFL model requires accepting its non-commercial terms.
- Optional source separation uses `diffusion_models/MelBandRoformer_fp16.safetensors` from [MelBand RoFormer](https://huggingface.co/bleedheart/melband_reformers/tree/main).

**LTX 2.5** files:

- Official Lightricks files: [`ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors`](https://huggingface.co/Lightricks/LTX-2.5/blob/main/diffusion_models/ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors), [`ltx-2.5-video-vae-conv-bf16.safetensors`](https://huggingface.co/Lightricks/LTX-2.5/blob/main/vae/ltx-2.5-video-vae-conv-bf16.safetensors), [`ltx-2.5-audio-vae-bf16.safetensors`](https://huggingface.co/Lightricks/LTX-2.5/blob/main/vae/ltx-2.5-audio-vae-bf16.safetensors), [`ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors`](https://huggingface.co/Lightricks/LTX-2.5/blob/main/latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors), and [`ltx-2.3-22b-ic-lora-union-control-ref0.5.safetensors`](https://huggingface.co/Lightricks/LTX-2.5/blob/main/loras/ltx-2.3-22b-ic-lora-union-control-ref0.5.safetensors).
- `text_encoders/gemma4-12b-with-proj-ltx-2.5-nvfp4.safetensors` is a community conversion by [DmitryDB](https://huggingface.co/DmitryDB/LTX-2.5-ComfyUI-Quants/blob/main/text_encoders/gemma4-12b-with-proj-ltx-2.5-nvfp4.safetensors), not an official Lightricks quantisation.
- Install [comfyui_controlnet_aux](https://github.com/Fannovel16/comfyui_controlnet_aux) for body-motion guidance; its included detector files are `ckpts/yzd-v/DWPose/yolox_l.onnx` and `ckpts/hr16/DWPose-TorchScript-BatchSize5/dw-ll_ucoco_384_bs5.torchscript.pt`.

Add the files for the LTX route you intend to use:

- **Additional official LTX 2.5 downloads:** Studio’s **Models** panel includes Ingredients, Day to Night, Water Simulation, Colourisation, Restore, Deblur, Decompression, Pixel Spatial Upscaler, Slow Motion Control, Cinemagraph, the 450 distillation LoRA and the temporal upscaler. Use each with its matching publisher workflow. Accept the terms for each model you choose. Clean Plate already supplies the [full-scene paintout workflow](docs/paintout-studio/MODEL_DOWNLOADS.md).
- **Object swap / masked editing:** `vae/ltx-2.5-video-vae-bf16.safetensors` from the [official LTX 2.5 DiffVAE files](https://huggingface.co/Lightricks/LTX-2.5/blob/main/vae/ltx-2.5-video-vae-bf16.safetensors), plus `loras/ltx-2.3-22b-ic-lora-in-outpainting-0.9.safetensors` from the [official In-Outpainting adapter](https://huggingface.co/Lightricks/LTX-2.3-22b-IC-LoRA-In-Outpainting). This route requests the DiffVAE; the similarly named ConvVAE above does not replace it.
- **Viewport to final (experimental):** `loras/ltx-2.5-22b-ic-lora-layout-to-render-1.0.safetensors` from the [official Layout-to-Render adapter](https://huggingface.co/Lightricks/LTX-2.5-22b-IC-LoRA-Layout-To-Render). This route uses the ConvVAE above and raw blockout frames. It does not need the Union adapter or DWPose detectors. H3 remains the recommended viewport engine.

These adapter repositories can require access approval. Sign in to Hugging Face, review and accept their displayed terms if you agree, then download the exact named file to `models/loras/`.

**Local H3 video in 1.6.0**

Choose your H3 mode, open Setup and install missing models. Studio shares one [FastH3 OmniRef INT8 checkpoint](https://huggingface.co/FastVideo/FastH3-Omni-Comfy/tree/main/diffusion_models) across local generation modes. For manual installation put `fasth3_omniref_8step_pruned_int8_convrot.safetensors` in `models/diffusion_models`. The file is 22.21 GB. Keep prior weights for saved workflows that explicitly load them. The release ZIP contains no weights.

Use a ComfyUI build with native H3 and VSA in Block Sparse Attention. The local checks used ComfyUI 0.48.1 with Comfy Kitchen 0.2.43. Start with eight steps. Progressive draft still needs SelfLift and its upscaler. Review the [MiniMax H3 terms](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE) and obtain separate rights where applicable.

Shared components include [`qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`](https://huggingface.co/Comfy-Org/MiniMax-H3/blob/main/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors), [`minimax_h3_video_vae_int8_convrot.safetensors`](https://huggingface.co/Comfy-Org/MiniMax-H3/blob/main/vae/minimax_h3_video_vae_int8_convrot.safetensors), [`minimax_h3_audio_vae_fp32.safetensors`](https://huggingface.co/Comfy-Org/MiniMax-H3/blob/main/vae/minimax_h3_audio_vae_fp32.safetensors), and [`minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors`](https://huggingface.co/Comfy-Org/MiniMax-H3/blob/main/model_patches/minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors).

**Motion transfer, Object swap and Relight** also require [comfyui_controlnet_aux](https://github.com/Fannovel16/comfyui_controlnet_aux) for `DepthAnythingV2Preprocessor`. Its first use can download `depth_anything_v2_vitl.pth` into that pack's checkpoint cache; allow internet access and time for this download. H3 **Viewport to final** uses ComfyUI-KJNodes for its frame-range node. **Follow viewport camera** for clay guides and the optional **Use Blender depth pass** toggle both need the H3 FunControl Union 2.0 model in `models/model_patches/`. **Flexible camera** uses the base H3 viewport models. Studio's model checklist shows the files for the selected guide.

**Wan 2.2 Animate** files:

- `diffusion_models/Wan2_2-Animate-14B_fp8_scaled_e4m3fn_KJ_v2.safetensors` from [Kijai's Wan Animate model](https://huggingface.co/Kijai/WanVideo_comfy_fp8_scaled/blob/main/Wan22Animate/Wan2_2-Animate-14B_fp8_scaled_e4m3fn_KJ_v2.safetensors); `vae/Wan2_1_VAE_bf16.safetensors` from [Kijai](https://huggingface.co/Kijai/WanVideo_comfy/blob/main/Wan2_1_VAE_bf16.safetensors); and the [`WanAnimate_relight_lora_fp16_resized_from_128_to_dynamic_22.safetensors`](https://huggingface.co/Kijai/WanVideo_comfy/blob/main/LoRAs/Wan22_relight/WanAnimate_relight_lora_fp16_resized_from_128_to_dynamic_22.safetensors) and [`lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors`](https://huggingface.co/Kijai/WanVideo_comfy/blob/main/Lightx2v/lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors) LoRAs.
- `text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors` from [Comfy-Org](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/blob/main/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors) and `clip_vision/clip_vision_h.safetensors` from [Comfy-Org](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/blob/main/split_files/clip_vision/clip_vision_h.safetensors).
- `loras/Wan14B_RealismBoost.safetensors` from its [model author](https://huggingface.co/anthonyluu/Wan14B_RealismBoost/blob/main/Wan14B_RealismBoost.safetensors).
- `detection/vitpose-l-wholebody.onnx` from [JunkyByte ViTPose](https://huggingface.co/JunkyByte/easy_ViTPose/blob/main/onnx/wholebody/vitpose-l-wholebody.onnx) and `detection/yolov10m.onnx` from [Wan-AI](https://huggingface.co/Wan-AI/Wan2.2-Animate-14B/blob/main/process_checkpoint/det/yolov10m.onnx). Follow [ComfyUI-WanAnimatePreprocess instructions](https://github.com/kijai/ComfyUI-WanAnimatePreprocess) for their folder placement.

Some official model pages are gated. Sign in, review and accept the displayed licence or terms, then download only if you agree. Check file sizes and available disk space first; several individual weights are tens of gigabytes. Converted weights are labelled above and have their own licence terms.

Install the native dependencies through Manager when prompted: current ComfyUI, [ComfyUI-VideoHelperSuite](https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite), [ComfyUI-KJNodes](https://github.com/kijai/ComfyUI-KJNodes), [ComfyUI-WanAnimatePreprocess](https://github.com/kijai/ComfyUI-WanAnimatePreprocess), [comfyui_controlnet_aux](https://github.com/Fannovel16/comfyui_controlnet_aux), [ComfyUI-essentials](https://github.com/cubiq/ComfyUI_essentials) and [ComfyUI-MelBandRoFormer](https://github.com/kijai/ComfyUI-MelBandRoFormer). H3's optional **Remove on-screen text** also needs [ArtVenture](https://github.com/sipherxyz/comfyui-art-venture); its first use may download a LaMa inpainting weight. Video import/export needs FFmpeg available on your system. Restart after installing nodes or adding models.

## Optional features

Core video generation works without the optional speech and enhancement setups. Run only the helper for a feature you choose. The helpers do not install Python packages; if a download helper reports a missing package, it prints the manual command for the same ComfyUI Python environment. Its `--help` and `--check` options are read-only.

- `Setup_Wan_Speech_Windows.cmd` checks and downloads Wan's optional audio-driven performance guide. If `huggingface_hub` is missing, install it manually in the ComfyUI Python environment as the helper directs, then rerun.
- `Setup_Speech_Windows.cmd` checks and downloads optional LatentSync or MuseTalk model files. It requires `diffusers`, `transformers`, `huggingface_hub`, `safetensors`, `accelerate` and `einops` in the ComfyUI Python environment; if any are missing, the helper prints the manual install command and stops.
- `Setup_H3_Enhancement_Windows.cmd` installs the separate model for H3 Enhanced 1080p.
- `Setup_LongCat_Windows.cmd` sets up local LongCat voice generation; it uses a separate Python environment and downloads its own model.

These helpers are not run when the pack is installed. Read the prompts and licence terms before accepting any additional model download. H3 Native 1080p is memory intensive and has not completed the tested 16 GB GPU qualification.

## What to try first

Begin with a continuous, single-shot clip of up to five seconds and the lowest resolution that suits your review. H3 supports up to five seconds. LTX supports up to five seconds for regular shots and up to fifteen seconds in Viewport to final. Wan can process longer clips in sections; inspect joins and detail across sections. Camera changes while replacing an environment and masked LTX speech remain experimental. Generated models can alter scene details and do not guarantee exact camera or performance retention. See [tested limits](ARTIST_STUDIO_VALIDATION.md) before planning a longer or more complex shot.


## H3 Head & face

Choose Character performance, MiniMax H3, then Head & face. Upload a source video with audio and a portrait or character sheet as your first reference. Choose a clip up to two seconds. The portrait is used directly, without starting-image generation. This route keeps the source body and background through crop compositing. Use Full character for replacement dialogue or silent footage.

Studio lists each missing model and native node in About this workflow. Exact model/adapter names and strengths are listed in [the head-swap recipe](docs/H3_HEAD_SWAP_DEV.md). In addition to the H3 encoders/VAEs and SAM checkpoint, it requires NKD Basic Tools and Sigmas Curve nodes, MaskVidExperiments subject crop/uncrop, DW pose preprocessing, the LayerStyle batch-padding node and Comfy core background removal/Kitchen attention. Install missing node packs through Manager and restart; do not substitute similarly named weights.

## Optional FastH3 draft

Normal H3 remains the default. For faster image-reference drafts, select **Video > Reference to video > FastH3 · draft** beside the model selector. This requires separate FastH3 weights, the latent upscaler and SelfLift. Follow the [FastH3 setup and measured quality trade-offs](docs/FASTH3_DRAFT.md) before enabling it.
