# Zura SwitchX

Choose **Video → Zura SwitchX** in Zura Studio. Use it for a new location, a lighting change, or an edit to a performer, prop or part of the set.

![Zura SwitchX displaying a glazed vase test shot](media/zura-switchx.webp)

## Render a shot

1. Add source footage. Choose **Native Ref2VA** for the standard MiniMax video-reference workflow. Add up to four appearance images in selection order. Refer to them as `<Picture 1>` through `<Picture 4>` and to the source as `<Video 1>`.
2. For a regional edit, choose **Mask-guided Ref2VA** and add a matte. Select **Keep and relight** when white covers the material to preserve. Select **Replace** when white marks the subject or object to change. **Embedded alpha** reads the actual alpha channel. A still matte also works.
3. Open **Selection** and scrub the shot to check coverage. Green shows a keep selection and amber shows a replacement. The source and animated matte must have the same dimensions and frame count. A paired matte follows the source by frame index.
4. Describe the action and lighting. In the masked workflow an edited reference can be pinned to a numbered source frame. Frame zero is the opening. A registered opening image helps establish the new composition before the camera moves.
5. For a longer shot, enable **Segment render** and choose a context length. In native mode, **Use first reference for appearance** anchors the opening to your first image and takes the performance from the source video. SwitchX trims shared black borders from the motion reference when it can identify them. With the appearance anchor enabled, it also uses stable background detail to correct small vertical framing drift.

   For a new scene with the same performer, enable **Refine face from source**. Install **SwitchX · face refinement** from Studio Model Downloads first. This optional CPU pass follows the original and generated head motion continuously. It aligns the original eyes, blinks and mouth and matches the skin tone over time. It works with silent footage. Use a clear single-performer shot with a visible face. If tracking is lost, SwitchX stops the export and reports the affected frame.
6. Choose **Source audio**, **Choose audio** or **Silent**, then **Generate shot**. A selected recording conditions the H3 performance and supplies the soundtrack. Review the spoken section for lip sync.
7. Compare the result with the source at the same playhead position. **Save master** downloads the full render. **Graph view** opens the editable ComfyUI graph.

## Render a SwitchX shot on Google Colab

Open standalone Zura Studio on the workstation running ComfyUI. Select **Video → Zura SwitchX**. **Render on Colab** sends the current Native Ref2VA or Mask-guided Ref2VA graph and the media it references to your Google account. A prepared GPU runtime can use your Colab compute units even while idle. **Generate shot** runs the local workflow. Colab support is in preview. Local transfer and rendering checks have passed, and an authenticated Colab GPU run is still pending.

### Connect your account

- On **Windows**, start your default WSL Linux distribution. If it already has the Google Colab CLI, the helper uses that installation. To install the CLI through the helper, have `uv` available inside WSL. Double-click `Setup_SwitchX_Colab_Windows.cmd` in the Zura Nodes folder and follow Google's sign-in instructions in the terminal.
- On **Linux or macOS**, run `uv tool install --python 3.12 google-colab-cli`, then run `python artist_studio/colab_transport.py setup` from the Zura Nodes folder.
- Use the Google account that owns your runtime. Prepare a **dedicated, single-use** session through your Colab CLI before starting ComfyUI. Use a name in the form switchx- followed by 32 lowercase hexadecimal digits. Do not point this at a session shared with another user or job. Studio will stop it at the end of the job.
- On that remote session, prepare /content/switchx-runtime/ComfyUI with the fixed ComfyUI revision named COMFY_COMMIT in [the worker](../artist_studio/switchx_colab_worker.py). Put ZURAVFX/ComfyUI_zura_nodes at ZURA_COMMIT under its custom_nodes/ComfyUI_zura_nodes folder. For depth guidance also prepare Fannovel16/comfyui_controlnet_aux at DEPTH_PACK_COMMIT under custom_nodes/comfyui_controlnet_aux. Check out those exact revisions. Rebuild sessions prepared for earlier versions. The current worker requires ComfyUI v0.49.3 and the Zura v1.8.0 runtime for source-rate video and audio delivery. For **Keep and relight**, the worker applies the verified 1.8.1 mask update in a temporary copy of that runtime. The prepared checkout stays unchanged.
- On the remote session, install FFmpeg and create /content/switchx-runtime/python with Python's venv module. Using that environment's Python, install the requirements.txt of the above checkouts. After setup succeeds, create an empty installed marker at /content/switchx-runtime/installed. Also create installed-depth there when the depth dependencies are installed. These are explicit operator steps; the node does not run package installers or Git fetches during renders. Mount Google Drive only if you intend to reuse its model cache.
- On the workstation running ComfyUI, set SWITCHX_COLAB_SESSION to the exact name of the prepared session before launching ComfyUI. Select **Check connection** in SwitchX to check account access without allocating another runtime. It does not verify the remote installation.

### Check the connection

For a model-free check, run `python tools/test_switchx_colab_live.py` locally. Add `--live` only with a separate, single-use CPU session. The live check transfers a synthetic clip, verifies six returned frames at 6 fps and stops that session. It does not test GPU inference. Prepare a separate GPU session for the shot.

### Run the first shot

1. Add a short SDR clip, a reference image and a prompt. For a masked edit, add the matching matte. Start with a two-second clip and the default 10-step LightX2V Turbo setting.
2. Select **Render on Colab**. The workstation packages the shot. Studio uses the prepared session and fetches only the selected model weights. Use an A100 or another compatible CUDA GPU for that session. Turbo uses 10–15 steps and about 42 GB of model files. Full uses 40 steps and about 40 GB without the adapter. Replacing a masked region adds roughly 4.5 GB of ControlNet weights. Model setup uses part of the allocated runtime.
3. Keep ComfyUI running while the job uploads, renders and downloads. You can close the workspace and reopen it in the same browser to see the job again. **Cancel run** requests cancellation and runtime release.
4. Review the returned preview in SwitchX and select **Save master**. The master is also stored under `ComfyUI/output/switchx_colab/<job-id>/`. The workstation requests release of that job's runtime after the download.

This first integration supports standalone SwitchX SDR renders. Use the existing local render action for AE sessions, HDR output and Environment Swap. A normal Native Ref2VA clip supports up to 15 seconds. Segmented and mask-guided shots support up to 20 seconds. Available accelerator capacity, VRAM and the account balance can affect whether a particular render completes. A local source and a running ComfyUI instance are required throughout.

Google's CLI installation and platform details are in the [Colab CLI guide](https://github.com/googlecolab/google-colab-cli).

## Environment Swap

Choose **Video → Environment Swap**, add the performance clip, and put the approved environment still first among the reference images. **Main plate** sets the generated master size in megapixels. Studio uses the first reference's proportions, or the video's proportions when working from a prompt alone.

**Stabilise framing** in **Render settings** corrects small scale and position drift before the detail pass. Studio tracks the background and uses one small crop to keep the edges filled. Turn it off for deliberate camera moves.

Enable **Subject Detail Pass** to track one performer across the generated wide pass. Studio adds padding and shows the fixed crop on the wide preview. Scrub through the shot to check coverage, set **Detail resolution** independently, then select **Render detail pass**. The megapixel setting changes how many pixels H3 renders inside the crop. The crop bounds and delivered wide dimensions stay fixed. Both sliders show the pixel dimensions on the H3 grid once Studio knows the plate or crop proportions.

The detail render uses the generated crop for its appearance and the original clip as a performance guide. Studio matches colour at the edge and feathers the two generated layers together. You can compare the wide and refined results. Automatic crop detection uses the SAM 3.1 Multiplex checkpoint from Studio Model Downloads.

Open **Performance guides** to add a synchronised close-up of the original face. An optional pose video can guide head position and hand movement when its framing matches the wide pass. Studio uses the dialogue selected for the wide render to guide mouth timing in the detail pass. Guide videos must cover the same interval as the performance.

To finish in one run, enable **Subject Detail Pass**, set **Output** to **HDR**, and select **Render refined HDR**. Studio generates the wide plate, tracks and refines the subject, then runs HDR reconstruction on the refined shot. **Refine wide to HDR** starts with an existing wide pass. Studio keeps the generated SDR masters available while it delivers HDR in the format chosen in Output settings. Choose EXR to retain the full range of the ACEScg reconstruction. [Studio video delivery](VIDEO_DELIVERY.md)

## Reuse a Character Replacement selection

With an approved Character Replacement project active, open Zura SwitchX, choose Mask-guided Ref2VA and select **Use reviewed selection**. This imports the exact reviewed clip and its frame-matched mask. The import uses the separate original selection when the review contains one. Older reviews carry their saved matte, including any margin baked into it. For original-resolution work, upload the camera master and a matching full-resolution matte.

Replacement margin expands the area H3 can regenerate around an object. Set it to zero for the exact supplied silhouette. The keep operation uses the supplied selection without expansion.

## Rendering and limits

SwitchX can render the shot in one pass or in overlapping segments. Native Ref2VA uses overlapping H3 context windows on a shared latent timeline and decodes the shot once. A processing context of 39 frames or longer shares 22 frames between windows to carry motion across the join. This adds sampler work while keeping each window the same size. Mask-guided rendering locks shared frames during denoising and matches colour at equal timestamps before making a straight cut. Both workflows support segmented shots up to 20 seconds. Native Ref2VA and Environment Swap use 24 fps inside H3. Studio holds the last reference frame for model padding and removes the extra frames on export. The master returns to the source frame count and frame rate, including fractional rates. Studio uses the nearest frame without blending and keeps both endpoints. At other rates this can skip or repeat motion samples. Check the performance and tracking against the source before compositing. Mask-guided delivery restores the original raster, frame count and timestamps.

The **Processing resolution** slider runs from 25% to 100% in 1% increments. H3 aligns dimensions and context lengths to its model grid. **Faster segments** limits the processing canvas to a 1280 px long edge, uses smaller video references and exports at the source resolution. Studio shows the processing and export dimensions before generation.

Mask-guided rendering uses Character Replacement’s source-latent protection and soundtrack lock. **Source detail** controls how strongly protected structure guides denoising. Source depth guidance uses Depth Anything V2 and H3 Fun ControlNet. White-replace masks also use H3 Fun ControlNet. Choose SDR or use Studio’s HDR delivery from the generated master.

**Keep and relight** also uses the full-resolution matte during export. Along its edge, Studio keeps the filmed detail and matches the broad lighting of the generated subject. A narrow strip of the new background fills gaps left by the generated outline. This runs once after joining segments and keeps each source frame paired with its own matte. Check hair, jawlines and shoulders in motion. A drifting matte can still cause a moving edge. Use an animated matte when the subject moves. **Replace** and **Native Ref2VA** bypass this step.

Use the installed H3 Ref2VA transformer, H3 text encoder and both H3 VAEs. Turbo uses the LightX2V 768p adapter at 10–15 steps. Full uses 40 steps with the adapter disabled. ProRes export requires FFmpeg. Fine edges, fast motion, occlusion and complex camera moves are shot-dependent. Review the output before using it as a final VFX plate.

The revised vase example includes the teal source footage, a white-replace matte, the amber opening reference, the submitted API graph, a preview and a lossless RGB master. Its graph removes the original glaze colour from the selected pixels before H3 encodes the shot. The 24 px replacement margin gives H3 room to render the contact shadow. [Download the revised example](https://github.com/ZURAVFX/ComfyUI_zura_nodes/releases/download/v1.3.78/Zura-SwitchX-amber-vase-revised.zip).

Model references: [MiniMax H3](https://huggingface.co/MiniMaxAI/MiniMax-H3) and [H3 Fun ControlNet Union 2.0](https://huggingface.co/alibaba-pai/MiniMax-H3-Fun-Controlnet-Union-2.0).
