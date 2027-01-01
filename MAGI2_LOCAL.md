# Local MAGI-2 in Zura Studio

Choose **MAGI-2 · Local** in **Reference to Video** or **Viewport to Render**. Use **Install** beside the model to download the missing files and prepare the runtime. Both modes use eight fixed steps and the MAGI-2 refiner for silent 1080p video at 25 fps.

**MAGI-2 licence** · The [MAGI Model Community License](https://huggingface.co/sand-ai/MAGI-2/blob/main/LICENSE) applies to the optional MAGI-2 model, including its use restrictions, Annex 1, Section III on commercial use and Section V.2 on model training. Commercial use, including internal evaluation or training at a for-profit organisation, requires prior written authorisation from Sand AI. See [MAGI-2 setup and terms](MAGI2_LOCAL.md).

Contact opensource@sand.ai for permission. Training or improving other AI models using MAGI-2 or its output requires specific approval. Studio's licence covers Studio code only. See the [full agreement](licenses/MAGI-2/LICENSE) and [notice](licenses/MAGI-2/NOTICE).

## Installation

1. [Install or update Zura Studio](INSTALL_STUDIO.md). Restart ComfyUI and refresh the browser.
2. Open Video and pick either mode above. Choose MAGI-2 · Local and click Install. Studio shows the remaining download and progress. Keep ComfyUI running until the install finishes.
3. Add your references and prompt, then choose Generate locally. Both modes share a single installation.

Use Windows x64 with an NVIDIA GPU and a CUDA 13 compatible driver. The tested configuration used a 16 GB RTX 4080 and 64 GB of RAM. A fresh download is about 146 GB. Allow 144 GB on your selected Studio model drive and 10 GiB on your Windows user drive. Leave additional space for your footage, temporary files and results.

Studio saves model files in the magi2 folder on the selected model drive. It prepares a separate Python runtime under %LOCALAPPDATA%/ZuraStudio/MAGI2. The installer fetches pinned files directly from upstream servers, checks their SHA-256 digests and leaves the host Python environment alone. Compatible existing fixed installations are recognised. Cancel an install from the usual download panel. Retrying reuses completed weights. An interrupted runtime is prepared again.

## Rendering

- Reference to video accepts up to four stills and one optional 9:16 or 16:9 video. Set the window under Advanced settings. Without a video select duration and orientation in the MAGI-2 settings. Use @Image1 and @Video1 in the prompt.
- Viewport to Render requires a 9:16 or 16:9 viewport video and at least one look image. A supplied finished image is an appearance reference, not a hard frame lock.
- Both modes use eight fixed Euler steps, Spark, a five-dimensional video latent at 384 × 672 or 672 × 384, the one-step MAGI-2 refiner and a centre crop to 1080 × 1920 or 1920 × 1080. Output is silent SDR H.264 at 25 fps. Select 2–15 seconds. Duration rounds to a whole output frame. No HDR, custom LoRAs, soundtrack or AE frame contract in this preset.
- Results appear in Studio and ComfyUI/output/genj/final. Cancelling stops the isolated local process.

## Components

The preset uses QTIP 1.5 Mix, Qwen W4A8, DMD2 v3, Wan 2.2 VAE, TurboVAED, EAR VAE and the INT8 refiner with its one-step adapter. The Studio package contains the preset and integration code. It downloads the model and its runtime only on request. The worker runs offline in a separate process and closes after each job.

The local integration modifies the downloaded MAGI-2-ComfyUI files listed in [the fixed preset](artist_studio/magi2_assets/fixed.json) and records the changes beside the installation in ZURA_CHANGES.md. It adds fast_turbo.py, fast_windows.py and magi2_viewport.py for Windows acceleration and viewport guidance. See the [runtime sources](artist_studio/magi2_assets/portable.json) and [model sources](artist_studio/magi2_assets/weights.json).
