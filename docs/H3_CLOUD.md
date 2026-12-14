# H3 cloud preview for Zura Studio

This test build adds a Local / Cloud switch to **Video → Viewport to final** and **Video → Director**. Local is the default. Cloud sends a single shot to MiniMax H3 through Comfy Router. ComfyUI still runs on the computer for editing, preparing references and saving the result. There is no H3 checkpoint or Director node pack to install for cloud generation.

## Set up a MacBook

1. Install ComfyUI and open its local folder. Quit ComfyUI before changing custom nodes. If Zura Nodes is already installed, move the existing folder outside `custom_nodes` as a backup. Keep only one copy active.
2. Unzip the test build into `ComfyUI/custom_nodes/`. Check that `ComfyUI_zura_nodes/requirements.txt` is one level below `custom_nodes`. This preview is based on 1.3.95 and is separate from the Registry build.
3. In ComfyUI's Python environment, run `python -m pip install -r custom_nodes/ComfyUI_zura_nodes/requirements.txt` from the ComfyUI folder. The normal Zura Nodes Python dependencies still apply.
4. Install FFmpeg with H.264 and ProRes support. With Homebrew, run `brew install ffmpeg`. The preview checks the normal PATH and both standard Homebrew bin folders on macOS.
5. Restart ComfyUI, reload the browser and sign in with a funded Comfy account that has Router estimates enabled. A local ComfyUI process can also read `COMFY_API_KEY` from its environment when opened through localhost or 127.0.0.1. Keep keys out of workflows and shared files. Use a trusted local installation.

## Render a shot

- For **Viewport to final**, choose MiniMax H3 and use direct references. Add a viewport image, or a video with appearance images or original footage. Choose **Flexible camera** for video. Clay, depth, exact finished frames, custom LoRAs and local enhancement require Local.
- For **Director**, choose MiniMax H3 Director. Set the duration, add media or direction cues and describe the shot. Cloud treats cue times as instructions. Use Local for exact frame control, custom strengths, Keep original, or partial and multiple soundtrack edits. Cloud accepts one soundtrack covering the full timeline.
- Select **Cloud** beside the render button, then **Check cloud price**. This sends the prompt and prepared references to Comfy for an estimate. Cancelling the price dialogue stops generation. **Render in cloud** authorises a paid request. Prices are estimates in US dollars and may differ from the final charge.
- Leave ComfyUI running and the Mac awake. The result appears in the same shot history. The ProRes 4444 master and MP4 preview are saved in `ComfyUI/output/zura/h3_cloud/`. The master is converted from the hosted MP4. Cancelling a job already running may still incur a charge. After a restart or an interrupted submission, check Comfy usage before starting another run.

## What carries over

Viewport uses the local recipe's prompt, appearance roles, camera reference order, clip selection and audio choice. Director reuses the timeline editor's cue ordering and prompt precedence. The cloud model interprets timing and reference strength differently from native sampling. It cannot guarantee matching pixels, motion, timing, speed or quality.

The hosted model generates 4–15 whole seconds at 768P or 2K. Shorter shots are generated at the four-second minimum. Studio trims to the requested frame count and restores the selected output size and frame rate. It uses the nearest supported aspect ratio and a 32-bit seed. Up to nine images and three videos are supported. Each video or audio reference must run at least 1.8 seconds, with up to 15 seconds total per media type. The complete encoded request must fit 100 MiB.

Studio checks the [published provider table](https://docs.comfy.org/development/comfy-router/providers) and compares valid quotes for the same [MiniMax H3 request](https://docs.comfy.org/development/comfy-router/models/minimax/minimax-h3/code). Restricted routes are excluded. It selects the lowest quoted amount or upper estimate. If only the default is available, there is no price comparison. If Router reports that the default H3 request cannot be priced in advance, Studio checks [Comfy’s published H3 rates](https://docs.comfy.org/tutorials/partner-nodes/pricing) and labels the estimate. Video references can produce a range. The upper figure is not a spending cap. Without a verified price or rate, Studio stops before submission. A failed render never triggers another paid request automatically.

To roll back, quit ComfyUI and replace this preview folder with the previous copy. Keep the ComfyUI input, output and user folders in place.
