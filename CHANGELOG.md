# Release notes

## 1.9.0 | Local MAGI-2

Choose **MAGI-2 · Local** in **Reference to Video** or **Viewport to Render**. Use **Install** beside the model to download the missing files and prepare the runtime. Both modes use eight fixed steps and the MAGI-2 refiner for silent 1080p video at 25 fps.

**MAGI-2 licence** · The [MAGI Model Community License](https://huggingface.co/sand-ai/MAGI-2/blob/main/LICENSE) applies to the optional MAGI-2 model, including its use restrictions, Annex 1, Section III on commercial use and Section V.2 on model training. Commercial use, including internal evaluation or training at a for-profit organisation, requires prior written authorisation from Sand AI. See [MAGI-2 setup and terms](MAGI2_LOCAL.md).

## 1.8.3 | Graph View and video trims

- Graph View now opens your edited settings in Face Fix, Extract alpha, Extract passes and Frame interpolation. Restore the original settings to inspect the submitted graph again.
- Face Fix now sets its initial trim and frame limit from the source resolution. A 3840 × 2160 clip starts with up to 30 frames.
- The video reader now keeps decoded frames in a writable buffer, removing a PyTorch warning in Frame interpolation and Face Fix.

## 1.8.2 | Media and project reliability

- Strengthen local media and stored project validation.
- Validate generated image downloads before fetching, including redirects.
- Retain the existing workflow IDs, model choices and artist controls.

## 1.8.1 | SwitchX, Face Fix and H3 video quality

- SwitchX uses the source matte at delivery resolution to steady edges around the jaw and neck in Keep and Relight.
- Face Fix uses a stronger portrait reference by default. Choose Preserve expression for a gentler correction.
- Local H3 video uses LightX2V Turbo at 10 to 15 steps. Move the quality slider to Full for 40 steps with Turbo off. The private Director H3 preset is unchanged.
- Extend Length matches the new segment more closely to the original shot. Check the join for exposure changes before delivery.
- Choose MAGI-2 or H3 Max Recast for new Cloud character replacements. Viggle Remix V4 is no longer offered for new jobs. Existing jobs can still be recovered.
- Use Change Camera Angle for people and centred subjects. Large moves can distort outlines and lettering.

If you run your own [Plate workers](docs/DEPLOY_PLATE.md), rebuild H3 and combined deployments with the updated LightX2V model inventory. Users of hosted models do not need to deploy workers.

## 1.8.0 | Cloud rendering across Studio

- Add reviewed Comfy Credits routes to image generation, edits, audio separation and the remaining video workspaces. Preserve local drafts when switching render location.
- Add Runway Aleph 2 and LTX Shot Edit to Add, Replace and Relight. Edited frames use their positions relative to the selected trim.
- Choose MiniMax H3 Max Recast, MAGI-2 or Viggle Remix V4 for character replacement.
- Match same-duration video edits to the source frame rate and frame count. Check tracking and lettering before delivery, especially when the model changes frame rate.
- Add shared rendering for clean plates, targeted repairs, H3 references, Ripple, Paint VFX, normals, relative depth and interpolation. Add optional [private Plate workers](docs/DEPLOY_PLATE.md) for custom H3 and LTX workflows.
- Include price and transfer reviews, local media checks, receipt recovery and synthetic regression coverage. See [Cloud routes](docs/STUDIO_CLOUD_ROUTES.md) for model imports, differences and verification limits.

## 1.7.0 | Long clips in Extract alpha

- Generate a matte for the full video or a selected range in a single local job. Long clips use overlapping windows with temporal fusion on supported installations.
- Larger ranges carry the previous matte into the next section. Studio checks the overlap and flags joins worth reviewing.
- Use **Stabilise background** to reduce stationary objects fading into the matte in locked-off shots.
- Link a local video on Windows to work directly from disk, including files over 2 GB.
- Update ComfyUI for native loop support. The existing Alpha Gen 0.9 weights still apply. [Read the guide](docs/LTX_ALPHA.md).

## 1.6.1 | Extract alpha video import

- Drop a video onto Add video or the Extract alpha viewer. Studio handles the file without passing it to the graph editor.
- Loading now shows the current step, clip size and elapsed time. Studio avoids competing reads from shared drives and lets you cancel or retry a stalled import.
- On Windows, paused previews and timeline seeks no longer hold up other files served by ComfyUI.

## 1.6.0 | FastH3 OmniRef for local video

- Local H3 video defaults to the eight-step OmniRef INT8 checkpoint. Standard local generation uses Euler, a simple schedule and native video sparse attention.
- Setup shares the checkpoint across local H3 video modes. Camera, character and Ripple effects retain their task-specific inputs.
- Use Setup to install the new checkpoint. Update ComfyUI if Block Sparse Attention lacks VSA. Your existing weights stay in place.
- Fixed OpenJutsu resolution selection and removed the external padding dependency from camera and head graphs.
- Hosted models, dedicated image and upscale models, and saved standalone workflows keep their own requirements.


## 1.5.1 — Local setup and FLUX references
- New ComfyUI profiles start at Home; existing drafts and last workspace are kept.
- Setup refreshes after a model folder change and reports missing requirements without showing a false ready state. Saving a folder no longer replaces another tab’s changes.
- FLUX Create and Edit check their reference nodes before enabling image inputs and distinguish missing references from available text-only generation.
- Paid rendering, native After Effects handoff and H3 Extend behavior are unchanged from 1.5.0.

## 1.5.0 - 19 December 2026

- Render H3 and LTX 2.5 Director shots on shared Comfy Cloud with timed stills, direction, motion guides and audio. The standard queue uses Comfy Credits per job. A private deployment is optional.
- Run standard SDR First & Last Frame recipes on shared Cloud with H3, LTX 2.5 or Wan 2.2. Use the same prompt, endpoint stills, seed and timing as Local. Wan delivers silent video.
- Added shared text-to-image for Z-Image Turbo and FLUX.2 Klein 9B BF16. References, edits and custom LoRAs still require a compatible local workflow.
- Review the upload and spend before submitting. Recover a stalled result using its original receipt. A retry does not start another paid render.
- H3 Director changes from 8 to 20 steps when Turbo is off. Shared options include H3 FP16 video decoding and LTX BF16 transformer and text encoding.
- Reset each layer slider separately. Fixed image layer checks on ComfyUI servers that prefix requests with /api.
- Website sign-in uses the system browser. Gemini account checks now stop on rejection. When a website refuses its connector, Studio offers a manual result import.

## 1.4.9 - 17 December 2026

- Frame Extension keeps the selected frame count and rate in SDR renders. Expanded canvases, black-area fills, exported graphs and joined sections no longer append duplicate end frames. Model padding stays inside the generation step.
- Short SDR clips use uncompressed audio during preparation. Joined clips flush the final audio packet. Previously saved padded jobs retain their original delivery checks.
- Verified two 24-frame shots and a two-section 126-frame shot at 24000/1001 fps on an RTX 4080.

## 1.4.8 - 17 December 2026

- Fixed a ProRes export failure on fractional-rate video. ComfyUI could pass an oversized time base to FFmpeg after upscaling or assembling a video, causing a broken pipe at the last step. Studio now recovers a supported frame rate while preserving valid source clocks.
- Tested RelayVSR INT8 and BF16, SeedVR2, LTX latent upscale and LTX refinement on a 24000/1001 fps source with stereo audio. Each result kept the original frame count and rate.

## 1.4.7 - 17 December 2026

- Fixed the disabled Setup button after opening Paint VFX. It now follows canvas loading, saving and model checks. A failed check clears the old availability result.
- Paint VFX uses the shared Setup panel when available and keeps the original model controls as a fallback.

## 1.4.6 - 17 December 2026

- Fixed a Video Helper Suite restore error when opening SwitchLight passes.
- The SwitchLight template now sends audio and frame rate directly to each output. It no longer needs KayTool or the rgthree bypass control. Depth and roto remain bypassed.
- Studio identifies missing active node packs before opening the graph. You can stay in Studio or open a separate tab for inspection.

## 1.4.5 - 17 December 2026

- Fixed the first click on Generate video after typing a prompt. Saving the prompt could disable the button before the click reached it. Studio now takes the current prompt on the first click. Cloud jobs still require review and approval.

## 1.4.4 - 17 December 2026

- Viewport to Render now offers LTX Layout to Render through Comfy Credits. Add a viewport video, a finished first frame and up to three extra stills. The source soundtrack stays local.
- Review the upload and estimated price separately. When Comfy cannot quote the shot, Studio checks the published LTX rate and labels the range as an estimate. Completed paid jobs can be recovered from their original receipt.
- LTX Viewport now labels the render action correctly after accepting a finished frame. The previous button could still say Review finished frame when the next click would generate video.
- Both local LTX Viewport workflows rendered in testing. The cloud pricing request passed. A paid LTX Layout to Render result remains unverified.

## 1.4.3 - 17 December 2026

- In Director, Cloud opens the hosted H3 or LTX model for compatible prompts and endpoint stills. Timed directions, video, sound and custom guide strengths stay on the full timeline.
- When a hosted model needs a different duration, Studio offers an explicit timing adjustment. It asks before moving a last-frame still. H3 no longer silently rounds partial seconds.
- Full timeline review now checks the worker inventory without requiring the same models and node packs on your local computer. A verified private deployment is still required for rendering.
- LTX cloud sizes follow the shot orientation in Director and First & Last Frame. First & Last Frame prevents incompatible long-duration and resolution combinations.

## 1.4.2 - 17 December 2026

- Director can now use separate H3 and LTX deployments. Existing shared configurations keep working. Switching engines checks the selected deployment, and recovery stays with the original job.
- Fixed a ProRes export issue that could cut off the last audio packet. Rebuild existing Director workers to apply the audio fix there.
- Director can recover results with signed asset IDs and an unknown download size. It still rejects empty and incomplete downloads when a size is supplied.
- Local tests ran both engines with a 101-frame timeline. A compatible Comfy deployment is still required for full cloud timelines. Selecting Cloud does not provision one.

## 1.4.1 - 17 December 2026

- Viewport to Render shows a compact Clip length editor for still images. Video sources retain the trim timeline and precise start and duration fields.

- Viewport to Render can receive H3 results from Comfy’s signed partner storage. Studio still checks the destination before downloading. It never forwards your account token to the video host.
- If a paid Viewport render finished but the download failed, reopen the original project and choose **Recover video**. Studio checks the saved receipt without quoting, uploading references or buying another render.
- First & Last Frame and Director now show the delivered frame count and running time when ComfyUI supplies that information. Some providers include an extra frame. Studio preserves both the original result and your requested settings.

## 1.4.0 - 17 December 2026

- Open **Setup** to check the current ComfyUI instance, model folders, missing files, node packs and sign-in. Credits workflows check the account and hosted inputs independently of local model files.
- Choose **Local** or **Cloud** in Director. Compatible H3 and LTX 2.5 shots can use hosted models. Timed video, direction and sound cues require a matching full workflow deployment. The model and timeline stay in place when switching routes.
- Use hosted H3 or LTX 2.5 with compatible first and last frames. Review media and cost before sending. Direct H3 Viewport to Render checks reference compatibility and asks separately before transfer and payment.
- Undo and redo Director edits, read frame numbers on the timeline and inspect the current graph in its own tab. Fixed clipped controls at compact window sizes.
- Separate source, processing and output sizes for image edits. Keep unverified layer intermediates out of the delivery folder. Reopening Graph View now checks the current inputs.
- Render full or masked LTX clean plates and keep existing projects readable. Working RGB ProRes is labelled separately from HDR delivery.
- Includes updated Studio components and cloud workflow checks. Existing projects and models stay local. No deployment starts during installation.

## 1.3.95 - 11 December 2026

- Restrict local Studio and Paintout media access to ComfyUI folders and files explicitly selected on the host.
- Protect configured model folders and local audio output paths. Audio stem separation stays local.
- Website session connections are local-only and reuse an explicitly prepared Python environment. They no longer install Python packages when connecting.
- The optional SwitchX Colab preview uses a manually prepared single-use GPU session. The local Generate shot workflow is unchanged.

## 1.3.94 - 8 December 2026

- Restore flexible appearance inputs in H3 Viewport to final. Use images, original footage, or both, with an optional Blender depth toggle for the viewport guide. Existing saved shots keep their media and settings.

## 1.3.93 - 8 December 2026

- Add **Audio → Separate stems** to Zura Studio. The local Gabox FV4 workflow uses overlap 8 by default and outputs separate vocal and instrumental WAVs.
- The optional checkpoint is user-supplied, integrity-checked and loaded with PyTorch’s weights-only loader. No model weights or source audio are bundled.

## 1.3.92 - 8 December 2026

- New H3 Viewport to final shots use original footage for appearance and Blender Z depth, Mist or clay video for camera control. They default to the full guide duration and render without still references or pinned frames.
- Added Blender export instructions beside the camera guide picker. Saved viewport shots retain their prior settings.

## 1.3.91 - 7 December 2026

- Add **Render on Colab** as a preview in standalone Zura SwitchX for Native Ref2VA and Mask-guided Ref2VA SDR shots. Local **Generate shot** remains available alongside it.
- Retain the Viewport camera, reference upload, direct render and recovery improvements from v1.3.90.

## 1.3.90 - 7 December 2026

- Add **Follow viewport camera** for H3 viewport videos. It follows a shaded or clay viewport export for framing and motion when the Union 2.0 patch is ready. Existing shots retain their selected guide.
- Keep the H3 look-reference picker available after uploads and start a direct native render on the first Generate click.
- Recover completed Windows ProRes results, keep new takes recoverable after ComfyUI restarts, and reconnect Studio polling after temporary connection loss.

## 1.3.89 - 6 December 2026

- Add **Environment Swap** to Studio Video. Render a wide MiniMax H3 plate with an independent megapixel control and automatic framing stabilisation for locked shots.
- Add the optional **Subject Detail Pass** with its own megapixel control, automatic crop tracking, synchronised face and pose guides, and dialogue conditioning. The finish blends the generated detail with the generated wide plate.
- Add **Render refined HDR** to run the wide render, subject refinement and Studio HDR reconstruction in one job sequence. Keep the generated SDR masters available alongside the HDR delivery.

## 1.3.87 - 4 December 2026

- Keep the unqualified LTX Layout-to-Render viewport package out of the Studio picker. This patch carries the continuous SwitchX and LTX 2.5 catalogue updates from 1.3.86 into the Registry release.

## 1.3.86 - 4 December 2026

- Add optional SwitchX segment rendering, configurable context length and a 1% processing-resolution slider. Faster segments uses a smaller H3 canvas and delivers at the source size.
- Anchor Native Ref2VA to the first appearance reference when requested. Native context windows share one denoising timeline and use a single decode. Mask-guided segments lock their overlap during denoising and match colour before a straight cut.
- Add optional official LTX 2.5 adapters and temporal upscaling weights to Studio’s model catalogue. Verified existing Clean Plate and other model files against current publisher checksums.

## 1.3.85 - 1 December 2026

- Add **Frame interpolation** under **Video → Finish footage**. FILM generates 2× to 16× locally. Multiplied FPS keeps the selected duration and audio speed. Source FPS produces slow motion with matching audio and the source raster.
- Add opt-in OpenAI API key settings across Studio image workflows. GPT Image 2.6 Flare and Sunburst stay hidden until enabled. Both use the configured OpenAI project credits.
- Keep the standalone ChatGPT Image node's Windows key storage, linked width and height, and centre-crop delivery. Add an explicit Resize option.
- Integrate MiniMax H3 Add, Remove and Replace with Lock to surface, Extract passes, the H3 viewport guide and attachment previews, and the latest adaptive and tiled Wan Relight pipeline.

## 1.3.84 - 27 November 2026

- Use overlapping spatial tiles for Wan 2.1 Relight when a full-raster VAE decode needs more GPU memory than the graph budgets. Each tile keeps the whole sampling window, including the 41-frame window at 1080p on a 24 GiB GPU.

- On one 4.4-second portrait shot on an RTX 4090, four tiled decodes took about 16–17 seconds each. End-to-end time was 10m 50s, down from 27m 4s with the same 41-frame sampling windows.

## 1.3.83 - 27 November 2026

- Update the Studio regression check to expect adaptive Wan 2.1 Relight sections. This patch carries the hardware-aware window selection from 1.3.82 into the Registry release.

## 1.3.82 - 27 November 2026

- Size Wan 2.1 Relight sections automatically using the processing raster and the ComfyUI device's dedicated GPU memory. A 24 GiB GPU uses 41-frame sections at 1080p and up to 81 at 720p.
- Report the section count from the queued graph so Studio progress reflects the selected window.

## 1.3.81 - 25 November 2026

- Deliver exact custom dimensions from the ChatGPT Image node. When the model needs a different working size, the node stretches the result back to the requested width and height without cropping. Matching edit references, masks and markup are resized together.

## 1.3.80 - 24 November 2026

- Verify exact source cadence in the Wan Relight and native ProRes 4444 export paths before publishing to the Registry.

## 1.3.79 - 24 November 2026

- Preserve the source frame rate exactly in Wan Relight and native ProRes 4444 exports, including camera and editing exports with high-precision fractional frame rates.

## 1.3.78 - 22 November 2026

- Preview uploaded lighting frames and render with them in Studio Relight. Studio fits uploads to the source framing and shows when it centre-crops an image.
- Choose the processing resolution separately from the delivery raster. Return at source resolution is enabled by default. Relight restores the source frame rate and verifies the delivered frame count and clock.
- Match lighting across overlapping Wan 2.1 sections. The frame 57 brightness step measured under two levels after the fix, down from eleven on the tested shot.
- Align SwitchX upload and render controls. Add Studio's SDR and HDR output choices and source-relative processing resolution.
- Remove the old material colour from SwitchX replacement guidance. The revised amber vase example includes a lossless master and the exact render graph.

## 1.3.77 - 22 November 2026

- Include Zura SwitchX in the complete video menu regression check used by the Registry release workflow. This patch carries the SwitchX mode and example introduced in 1.3.76.

## 1.3.76 - 22 November 2026

- Add Zura SwitchX as its own video mode. Use native MiniMax H3 Ref2VA for a reference-driven scene edit, or use a tracked matte to keep and relight a selection or replace it.
- Reuse approved Character Replacement selections. Review luminance or embedded-alpha mattes on the source, scrub individual frames and set a replacement margin.
- Drive a single H3 generation with the source soundtrack or an uploaded recording. Open the submitted graph for inspection and save the master from Studio.

## 1.3.75 - 20 November 2026

- Generate and edit images with your OpenAI API key in native ComfyUI graphs. Choose Sunburst, Flare or another GPT Image model from the picker, request supported native sizes, connect up to 16 references and see an estimated image output cost before queuing.
- Draw edit masks, coloured markup and markup transparency on a reference frame with Image Guidance Painter. The drawing is saved with the workflow.
- Preserve straight alpha on the ChatGPT image output so native Save Image writes transparent PNGs with the original edge pixels.

## 1.3.74 - 20 November 2026

- Keep Studio routes available on hosts that do not provide a ComfyUI prompt queue.

## 1.3.73 - 20 November 2026

- Preview motion during supported MiniMax H3, Wan and LTX sampling runs.
- Preview and compare one frame before processing an entire clip. Compare finished upscales and refinements with the source.
- Add NVIDIA RTX upscaling and a RelayVSR BF16 option, plus clearer upscale progress, model setup and downloads.
- Extend clips with local MiniMax H3, or refine SDR and HDR footage with LTX at source size or 2×.
- Keep installed models available while other models download.


## 1.3.72 - 19 November 2026

- Update the Studio navigation release check for the new Upscale entry.

## 1.3.71 - 19 November 2026

- Keep both 2× models available in standalone Studio and preserve the existing After Effects workflow list.

## 1.3.70 - 19 November 2026

- Upscale video 2× in Studio with Relay VSR or SeedVR2 7B INT8. Process the whole clip or a frame range, compare against the source, and export a ProRes master or MP4 preview. Setup checks for the selected model and downloads missing weights.

## 1.3.69 - 19 November 2026

- Show the result of Check setup in H3 Ripple. List missing requirements next to the model controls and offer to install WepeNerd through ComfyUI Manager where supported.
- Show imported frame review in Add and Replace. Accept the edited frame from the video controls, or open the keyframe editor when the shot still needs one.

## 1.3.68 - 18 November 2026

- Open the submitted ComfyUI graph from Studio, including during a run. Return to the same Studio session without submitting another render.
- Review generated Add and Replace frames as draft layers. Adjust feathering, mask expansion, opacity and brightness before saving. Open frame editing, source-frame export and external edits from timeline thumbnails.
- Restore paint swatches and tool labels, keep zoom tied to the selected media, and show browser-playable previews for locally selected ProRes footage.
- Trim and play footage directly in Frame Extension and generate from the main preview. Keep the LTX output in SDR and HDR without the extra source-edge blend.
- Skip redundant source decoding and compositing in full-frame Paintout delivery while retaining the original output dimensions, cadence, audio and mask exports.
- Improve still and HDRI exports, HDR cancellation and progress, manual frame import, static mask editing, model setup, and After Effects hand-off. Preserve full viewport duration during H3 delivery.

## 1.3.67 - 16 November 2026

- Restore AE clocks in the native soundtrack exporter using frame-preserving input reinterpretation. Avoid incompatible output frame-rate/passthrough options in current FFmpeg while retaining the exact source frame count and audio timing.
- Read explicit MOV colour-range declarations when a decoder does not propagate them onto ProRes frames. Keep unknown or contradictory range declarations rejected, preserve encoded media and alpha, and verify the portable path with real ProRes fixtures.
- Includes all Studio, ProRes delivery and ComfyLink improvements from 1.3.66.

## 1.3.66 - 16 November 2026

- Make Studio feel consistent across workflows with shared brush sizing and palettes, prompt controls and precise keyboard input. Keep one progress indicator, make repair stages navigable and keep trim/source actions compact.
- Separate Character Replacement mask review, reference-frame review and video generation. Let artists edit the subject prompt or supply a mask video; prepare the mask before requesting a character reference.
- Keep the original ordered frames while reinterpreting AE footage at a supported model rate, then restore the exact original rational frame rate and audio timing on return. Trim model padding without dropping source frames.
- Fix 12-bit ProRes source timing discovery, native HDR Paintout source interpretation and sequence timing. Keep the retained float source separate from its numeric SDR model copy.
- Deliver ProRes 4444 MOV video masters and actual PNG/EXR stills, with MP4s for browser viewing. Expose repair masks and frame archives beside final Paintout and Alpha outputs.
- Simplify model installation and account access, remove the unused global colour-transform UI and Source options panel, preserve completed takes when a new HDR submission fails, and prevent hidden old takes from being returned to AE.
- Include the latest shared AE host, model recipes, image layers, camera/editor fixes and startup/preview ownership corrections. GPU acceptance remains workflow/model specific; browser, controller, media-clock and file-delivery regressions are checked separately.

## 1.3.65 - 13 November 2026

- Accept PyAV 19's exact AVRational clocks alongside earlier Fraction clocks when decoding 10-bit SDR masters. Keep missing, floating-point, non-positive and irregular timestamps rejected; preserve rational frame rates and decode precision.
- Add direct clock-contract tests and retain the real 10-bit video round-trip test in both repository and Registry checks. Version 1.3.64's Registry submission stopped at this compatibility regression before publication.

## 1.3.64 - 13 November 2026

- Keep Input SDR/HDR and Output SDR/HDR controls available across Studio workspaces. Retain original high-depth sources while preparing separate SDR model inputs for verified ACEScg, linear Rec.709 and ACEScct AE sources. Honour proven sRGB and BT.709 video transfer declarations on working-space return.
- Import ordinary images, high-depth EXRs and ProRes movies through the shared media picker. Preserve original precision and bytes, prepare the selected frame or interval, and keep native HDR assets separate from clipped model copies.
- Restore image edits to their captured canvas and align model grids upwards without cropping. Carry dimensions through AE still-image adapters, fix model discovery, and compare source/result images using matching view geometry.
- Use PyTorch attention for LTX Ripple, Replace and LTX Relight so edited-frame guidance propagates through the shot. Other engines retain their attention settings.
- Keep Add placement inside the painted area and use mode-specific Add, Remove and Replace instructions. Wait for editor styles and canvas measurements before revealing the workbench. Retain the original mask, tracking and clean-frame removal flow within the shared Add / Remove / Replace workbench. Consolidate the retired Paintout launcher into Studio and preserve its saved links and nodes.
- Preserve source detail and chroma during SDR-to-HDR conversion using the LTX lighting prediction. Deliver the final master in linear ACEScg, with FLOAT EXR storage, matching HLG/preview colour handling and explicit opt-outs for creative native HDR/outpaint routes.
- Provide immediate display-only OCIO view changes, additional display transforms and right-click access. Display changes do not modify generated masters.
- Keep AE shots, cancellation, replacement shots and ordinary Studio drafts separate. Preserve rational clocks and exact delivered frame counts; Camera's LTX route now accepts source cadence and applies its native internal frame grid while retaining its existing 120-source-frame cap. Restore legacy aliases for the public Studio helpers.
- CPU graph, media, colour, source-contract and compatibility regressions cover these changes. Scoped AE image tests verified one-frame delivery and exact generated RGB; one-frame and nine-frame HDR conversions also completed. Full GPU/AE acceptance across all Studio modes, alpha, long 4K HDR shots and optional model variants remains incomplete. ComfyLink's separate paid native plug-in is not included in this public package.

## 1.3.63 - 12 November 2026

- Combine Paint, Remove and Replace in one canvas-first workbench with the existing Paintout removal recipe, LTX/H3 edited-frame propagation, thumbnail keyframes and an editable layer stack. Add drawn image guides, reversible layer visibility/opacity/order, retained edit attempts and inline frame editing.
- Fix workspace visibility, stretched action buttons, crushed prompts, premature empty timelines and completion-state controls. Preserve model download access and expose retry, new-edit and cancellation actions. Check 13 sections at three desktop window sizes without AI generation.
- Add an embedded 360-degree panorama composer to Image, optional panorama guidance and FLOAT EXR environment export. Generated SDR panoramas remain distinct from native HDR sources.
- Replace independent camera depth solves with overlapping DA3 multiview preparation, shared scene geometry and an LTX 2.5 dual-guide camera recipe. Geometry and graph checks pass; the new final camera-render quality is not yet qualified.
- Include scoped ComfyLink Desktop handoff, OCIO source previews and bounded Windows FLOAT frame staging. Keep display transforms separate from masters and retain the 14 adapters, isolated drafts and exact frame contracts. Actual 8/32-bit current-frame AE replacement was checked on an opaque 32-bpc OCIO project with normal timing; this does not qualify every Studio model, alpha workflow, arbitrary EXR channel/part or long HDR render. The separate private AE plug-in is not bundled.
- Defer optional staging imports until needed so loopback discovery works independently of the Comfy runtime and does not initialise NumPy within test-isolation scopes.

## 1.3.62 - 11 November 2026

- Raise the bounded ComfyLink whole-shot FLOAT RGBA allowance to 16 GiB. Keep the existing per-frame raster limits, exact frame count, rational timing, alpha association and finite float values.
- Stream source validation, native FLOAT EXR caching and result conversion one frame at a time. Check free disk space before source staging and reserve memory headroom for large inputs. Explicit in-memory frame batches use a separate available-RAM check and preallocation rather than a second full stacked copy.
- Preserve bounded OCIO configuration and working-space identities without guessing an encoding from their names. Native AE return with an unverified OCIO input mapping remains unsupported. The separate AE client can stop after its first colour inspection, retaining the actual identity for diagnosis without changing project colour settings.
- Qualify a synthetic 3840 × 2160, 101-frame shot at 25 fps through actual raw FLOAT files, FLOAT EXRs and a raw return. All 101 frame hashes match, with no repeated frames, trimming or resizing. The local disk test transferred 13.4 GB each way and measured a peak process working set of 1.87 GiB. This is numeric transport qualification, not live AE import, OCIO mapping or model-render qualification. Existing model and saver limits still apply.

## 1.3.61 - 11 November 2026

- Add an optional ComfyLink After Effects session to the existing Studio, with 14 native mode adapters, a compact session strip and immediate Leave control. Keep AE drafts separate from ordinary Studio and other tabs. Normal Studio remains available without a ComfyLink licence; the separate AE extension is not bundled.
- Bind the local bridge to its ComfyUI instance and active session, authenticate source and result transfers, consume the launch credential from the URL fragment and clean up expired or departed sessions. Preserve selected original masters separately from previews.
- Carry the requested AE source interval through supported native graphs. Generate the model's required frame grid internally, then trim delivery to the requested frame count and check received media dimensions, count and rational frame rate. Main character/viewport and authored Director routes require 24 fps; unsupported routes fail explicitly. Image return requires one source frame. HDR frame extension in an AE session remains unsupported.
- Add high-depth frame load/save nodes and an explicit scene-linear Rec.709/ACEScg to LTX ACEScct colour bridge. Raw FLOAT transport retains finite negative, over-one and alpha samples; downstream model processing can still alter them. The LTX model's ACEScct domain remains bounded to [0, 1], with rejection by default and explicit clamping as an option. Custom ICC conversion remains unsupported.
- Add selectable FLOAT (32-bit) EXR storage to native HDR delivery paths, with the existing HALF (16-bit) default preserved for ordinary Studio. The separate high-depth save node defaults to FLOAT. Verify CPU transport, graph construction, session boundaries and real OpenImageIO EXR storage/readback. Full live GPU, After Effects import and shot-quality qualification across the mode matrix remains outstanding.

## 1.3.60 - 9 November 2026

- Restore a reviewed Wan lighting image to the original source dimensions before transferring it to LTX or H3 Relight. This accepts smaller working images without cropping or asking for another generation.
- Include the shared Relight model selector, independent lighting drafts, recovered image-return fix and all preceding Studio updates.

## 1.3.59 - 9 November 2026

- Keep the currently visible Relight or ordinary edit workspace active when recovering an earlier image-edit return after a refresh. Restore the pending image to its own saved draft without switching the visible mode.
- Include the Wan 2.1, LTX 2.5 and MiniMax H3 Relight choices from 1.3.58, together with the preceding visual navigation, Director and still-scene camera updates.

## 1.3.58 - 8 November 2026

- Add LTX 2.5 and MiniMax H3 to Relight alongside the existing Wan 2.1 workflow. Keep the workspace and image return path labelled Relight.
- Use edited lighting frames on a visual timeline for LTX/H3. LTX uses one selected visual lighting reference; H3 supports multiple timed frames. Preserve all lighting frames when switching models.
- Carry source footage, trim, prompt and the reviewed lighting image between Wan and the timeline models. Retain source dimensions, frame rate, selected frame count and audio through the existing delivery nodes.
- Save Relight separately from ordinary video edits. Reuse the shared model installer and browser image editors, and retain the selected engine when starting a new Relight shot.
- Verify routing, separate drafts, image return, frame preservation, native graph builders and owned-job handling with controller and graph tests. This integration reuses the proven renderers; a new Relight GPU quality comparison remains outstanding.

## 1.3.57 - 8 November 2026

- Complete Registry publication of the 1.3.56 UI, Director, source-dimensions and revised still-scene camera changes. Keep the camera tooltip explicit that moving objects are not reconstructed in 3D.
- Pass all 178 local publish-workflow regression suites after the final camera changes.

## 1.3.56 - 8 November 2026

- Move the main mode picker beside Image / Video for a consistent position across workspaces and stages. Add grouped visual choices, descriptions, search, keyboard navigation and a matching image-mode picker. Keep browser selection and account sign-in together.
- Add the native LTX 2.5 and MiniMax H3 Director workspace with image, direction and sound tracks. Drag clips to move them, drag either edge to change duration, retain timelines across engines and reopening, and cancel a drag with Escape.
- Use the first/last-frame audio conditioning methods in Director, freeze supplied LTX audio during sampling and save the original timeline soundtrack. Read uploaded audio duration instead of imposing a two-second clip. Verify source trimming and non-zero timeline offsets in short LTX and H3 renders.
- Add Match image 1 and aspect-preserving megapixel scaling to first/last-frame video, with model-grid processing and requested output-size restoration.
- Add optional Stable scene geometry to Change camera angle, holding both MoGe geometry and the first selected image still, with a separate timeline-following source-video pane and original moving performance/audio references for generation. Add source-aspect, megapixel and custom resolution controls up to an 8.39 MP software budget. Larger camera renders still need GPU qualification. Keep per-frame geometry as the default. Moving occlusions and the new option's final quality still need artist comparison.
- Check navigation, saved state, cancellation, native graphs, accessible controls and responsive layouts. Director smoke renders verify execution and soundtrack placement, not generation quality.

## 1.3.55 - 8 November 2026

- Keep Paintout's painted selection after generating a clean frame. **Try again** creates an independent alternative from the same base plate with a new seed; it does not stack failed attempts. Choose a saved result, or use **Paint another area** to build another repair on the chosen image.
- Save and restore each result's matching paint layers, selection and retry inputs, including after reopening the project. Recover selections cleared by older builds and reject empty selections before submitting a model job.
- Keep direct Paintout entry on the removal recipe when reopening retired inpaint/Ripple drafts, preserving their footage, masks and guide frames. Keep clean frames at their original source frame IDs.
- Bring Paintout's separate Flux 3 clean-frame graph in line with the official image-aware prompt expansion and alpha-16 sampling already used by Image and Ripple. Include the pinned prompt upsampler in Paintout's model downloads.
- Verify repeated attempts, saved-result selection, layered repairs, import snapshots and draft recovery with controller tests, native graph validation and CPU frame/composite checks. Two 1920 × 1080 clean-frame inference tests completed successfully; generated colour and edge blending still need artist review.

## 1.3.54 - 8 November 2026

- Add **Video > Extract alpha** using the official LTX 2.5 Alpha Gen adapter, empty prompts and a single eight-step stage. Include one-click model setup with the existing Hugging Face browser sign-in flow.
- Preserve source dimensions, rational frame rate, selected frame count and audio in transparent ProRes 4444 delivery. Also save a grayscale matte video, checkerboard preview and 16-bit PNG matte sequence. Processing scale presets reduce inference resolution without changing the delivered raster.
- Keep alpha preview space available during processing, expose familiar trimming, share the workflow selector and Start over controls, and recover saved jobs and results after reopening Studio.
- Correct Flux 3 image generation and editing to use the official image-aware prompt upsampler and alpha-16 sampling shift. Retain full, ordered appearance references and include the upsampler in model setup.
- Verify alpha with CPU media tests, graph and UI regressions, measured responsive layouts and short live inference. A same-seed Flux 3 painted character test now applies the replacement and preserves the walking pose; blend quality still needs artist review. P-H3 continues to struggle with this pose-transfer example, including at 4 MP.

## 1.3.53 - 8 November 2026

- Show completed image edits and images selected from History by clearing the source-view and comparison state as well as closing the paint overlay. Keep the painted selection for further edits.
- Process small painted crops at approximately 1 MP in Auto, while retaining larger native crops within model limits. Restore the final image to the original source dimensions.
- Use CFG 1 for Qwen Image Edit 2511's four-step Lightning recipe, matching ComfyUI's supplied blueprint.
- Show the number of additional reference images beside the paint control.
- Cover result activation, source preservation, Auto crop sizing and Ripple handoff with regression tests. Local Flux 3 and Qwen shot tests confirmed rendering and compositing; replacement quality remains prompt- and model-dependent. Prompts are sent unchanged.

## 1.3.52 - 8 November 2026

- Fix OpenJutsu setup when the finished starting image is supplied as the character image and no separate reference list is present.
- Make Ripple's paint-area editor visible and clearly actionable, and keep it beside the main image before optional references.
- Show the finished image after a painted edit completes, while keeping its paint mask available to reopen.
- Verify the OpenJutsu fix with a live Studio render and add regression coverage for the UI fixes.

## 1.3.51 - 7 November 2026

- Add a dedicated Ripple editing timeline with H3 and LTX, thumbnail keyframes, shared image/video prompts, external image editing and source-matched resolution, frame rate, frame count and audio delivery.
- Preserve edited frames and trim settings when switching Ripple engines. LTX uses one selected edited image as a whole-clip visual reference; H3 supports timed anchors. Adding a keyframe uses the current playhead. Edited thumbnails open a large preview with keyboard dismissal and reduced-motion support.
- Expose **Paint edit area** beside the main image and references in Image editing and Ripple. Native crop-and-stitch processing restores the edit at the original image dimensions and preserves pixels outside the painted selection. Smart Image Crop and Stitch is required for painted edits.
- Integrate P-H3 Image editing with its dedicated image adapter and complete model package. Add full BF16 Klein test options and their shared dependencies. Generation quality and memory use vary by model and still need separate shot testing.
- Add LTX 2.5 crop-based subtitle repair with Zarxrax as the visually approved default and JoyFox as an alternative. Keep source dimensions, timing and audio; short SDR tests completed, with broader shot coverage still outstanding.
- Protect Paintout preview space, fix stale image/model/download responses, and make optional attention acceleration fall back cleanly where unsupported. The old Inpaint picker entry opens Ripple; existing masked-Inpaint data and backend support remain available.
- Package and documentation checks, CPU regressions, frontend tests and isolated browser interaction checks cover this update. No new AI quality generations were run for the final Ripple UI fixes. Non-start LTX visual references still need render-quality comparison; they are not guaranteed timed anchors.

- Start ChatGPT and Gemini sign-in with the system's default supported browser, including Firefox, rather than a fixed Chrome-first order. Preserve explicitly selected browsers for reconnection.
- Read Windows HTTP/HTTPS associations, macOS web handlers and Linux desktop browser settings without opening a browser or reading account data. Keep installed-browser fallbacks when detection is unavailable.

## 1.3.50 - 5 November 2026

- Unify Image and Video layouts, workspace controls and Start over placement. Keep previews usable during setup and generation, with progress below the image.
- Keep dropdowns inside the window, simplify model setup controls and remove repeated headings and unnecessary nested scrolling.
- Add Qwen Image 2.1 and full FLUX.2 dev as local image-edit previews with model downloads and compatible LoRA selection. Generation-quality testing is still outstanding for these new options.
- Correct FLUX.2 Klein 9B edit conditioning. Removed main images and cleared results stay cleared when switching modes.
- Keep Ripple's prompt and mask between stages, expose its processing resolution and retain workflow switching during trimming. Restore multi-frame wording in Paintout.
- Remove ProPainter from Watermark removal and migrate saved selections to LTX. Expand shared resolution controls up to 8.35 MP where supported.
- Validate UI layouts in isolated browser fixtures across four window sizes, including 75 popup checks, plus targeted UI, recipe, download and LoRA regressions. No new GPU generations were run for this release. See the [UI audit](docs/UI_COHESION_AUDIT_2026-11-05.md).


## 1.3.49

- ChatGPT and Gemini sign-in now offer an installed-browser selector in Studio and in their standalone nodes. Chrome, Edge, Brave, Vivaldi, Chromium and Opera use a dedicated sign-in window; Safari uses its macOS session; Firefox works across Windows, macOS and Linux.
- The selected browser opens and supplies the session. Zura no longer opens a default browser while silently checking Firefox.
- Pending sign-ins can be cancelled. Browser switches and cancelled attempts cannot restore an older account connection.
- Safari permission errors explain the macOS setting and offer another browser. Provider cookies stay scoped and outside workflows, logs and status responses.


## 1.3.48 - 5 November 2026

- Add model setup directly to Change camera angle, including the missing MoGe 3 download and all six H3 render files. Only missing files for the chosen mode are downloaded; existing files are reused.
- Check every node in the camera geometry, preview and render graphs before marking setup ready. Explain Panorama installation and ComfyUI updates with a Check setup action after restarting.
- Check access to all selected gated files before beginning large downloads. Show the relevant publisher terms, browser sign-in, account switching and retry controls across Image, Video, HDR and Paintout tools. Publisher approval is still required.
- Keep setup tied to the selected mode, prevent stale catalogue responses from restoring another mode, and cancel a pending install intent when the mode changes during an access check.
- Include geometry models in shared-folder discovery and refresh readiness after completed, cancelled or failed downloads.
- See [setup instructions and validation](docs/STUDIO_1348_VALIDATION.md). GPU output quality and existing experimental-mode limits are unchanged.

## 1.3.47 - 3 November 2026

- Keep edit-source and generated images inside their preview instead of allowing large images to push the controls off-screen.
- Align Image and Video preview widths, toolbar grouping and responsive prompt sizing. Protect attachment/action rows from shrinking and remove conflicting Watermark and Frame Extension page-scrolling rules.
- Keep model management in the top bar, with workflow installation controls shown when models are missing.
- Raise first/last-frame SDR and H3 reference-video resolution controls to an 8.35 MP slider range within the shared 4096-pixel-side / 8,388,608-pixel canvas budget. Actual model and GPU limits still apply; native HDR retains separate limits.
- Preserve decimal megapixel selections and show the actual sampling resolution for LTX Fast and two-stage modes.
- Correct LTX starting-image conditioning to the official in-place I2V approach and use Euler for the refinement pass.
- Rename H3's unanchored Start option to Reference only and explain choosing Picture 1 to preserve its initial composition. This does not guarantee exact text rendering.
- See [validation and remaining limits](docs/STUDIO_1347_VALIDATION.md). The revised layout has code/DOM checks but no final visual sign-off.

## 1.3.46 - 3 November 2026

- Add shared browser sign-in for gated Hugging Face model downloads, with automatic retry, cancellation and a popup-blocked fallback. Read tokens remain an advanced option. Publisher approval is still required.
- Let users select missing starting-image generators and see the matching installation requirements. Keep generation disabled until setup is ready.
- Fix overlapping model-catalogue refreshes and stop abandoned sign-in requests when setup panels close or rebuild.
- Keep HDR trimming visible in the composer, improve download controls in light mode and prevent unrelated workspaces from showing the previous video model's readiness label.
- Improve floating-menu keyboard navigation and add accessible progress labels.
- Validated with 95 frontend suites and 30 backend/model-installation tests, without AI generations. Real-account OAuth approval/download and visual browser sign-off remain pending; see the UI audit.

## 1.3.45 - 3 November 2026

- Fix the shared Start over action in Watermark removal. Save the previous project, clear the clip, masks, optional guide and result, and return to the first step. Add Back to video and protect active renders from accidental resets.
- Keep the watermark preview large while generating. Move progress beneath the picture so stage details never cover the footage.
- Use Blender-style camera navigation in Change camera angle: middle mouse to orbit, Shift + middle mouse to pan, wheel or Ctrl + middle mouse to dolly, Home to frame the scene and I to key all camera properties. Retain native camera interpolation, Undo, locking and the source-view reset.

## 1.3.44 - 3 November 2026

- Share a validated Hugging Face connection across all Studio model installers. Offer optional local credential storage, clear model terms links and retry of missing files after connecting.
- Add token-free browser download and verified streamed import to Image, Video, HDR and the integrated Paintout tools. Reuse the chosen models folder, keep original downloads and reject incorrect or incomplete files without overwriting installed models.
- Fix Watermark removal getting stuck with an empty optional first-frame guide. Choosing Use reference now opens the image picker; cancelling keeps the guide off.
- Use ComfyUI workflow readiness for the model setup banner, so installed models do not trigger contradictory missing-download warnings. Keep genuinely missing extensions and model files separate.

## 1.3.43 - 3 November 2026

- Make the Watermark removal model label a dropdown in the main toolbar. Switch between LTX 2.5 Quality and ProPainter Light without losing source footage, mask layers or the current step.
- Keep the model selector locked during a render and mark ProPainter as SDR-only for HDR footage. Remove the duplicate repair-model selector from Settings.


## 1.3.42 - 3 November 2026

- Improve Watermark removal with clearer static mask layers and an optional clean first-frame guide for Quality mode, including crop and HDR colour handling. Keep guided Paintout separate.
- Share one-click model installation across Image, Video, Paintout and Watermark removal. Show missing download sizes, reuse configured model folders and let users choose a destination from multiple saved folders.
- Offer browser download and verified local import for gated Watermark/Paintout models, without requiring an API token. Publisher sign-in and licence acceptance still apply.
- Distinguish missing extensions from missing model files. Replace the disabled Models ready action with Back to workflow, and avoid opening downloads for extension-only setup.
- Keep the mode selector beside the model across workspaces and stages. Fix the clipped Models menu and model-install button contrast.
- Retain Ripple object replacement, the approved original full-resolution LTX 2.5 SDR outpaint recipe and original-rate Wan 2.1 Relight delivery.

## 1.3.41 - 1 November 2026

- Add Video > Object replacement · Ripple with a guided first-frame mask, replacement-image creation or import, explicit review and original-frame-rate/audio delivery. Reuse Paintout selection tools and expose the Ripple model download package. This mode is SDR and first-frame only; video propagation is maskless and surrounding details may change.
- Keep the Studio-wide interface polish and the approved original full-resolution LTX 2.5 SDR outpaint recipe from 1.3.40.
- Restore legacy route aliases for the new outpaint first-frame and source-info endpoints so existing Studio projects and the Registry compatibility checks remain supported.

## 1.3.40 - 1 November 2026

- Apply the approved Studio interface polish across Image, Video, HDR conversion, Paintout, frame extension, camera controls and shared settings. Use neutral surfaces, consistent Manrope typography, clearer control groups, larger multiline prompts and matching focus and selection states in both themes.
- Give Image editing a dedicated Main image attachment and a separate References disclosure using the Video attachment layout. Keep model, resolution and Settings together below the prompt, with History, Compare and More beside the canvas. Preserve reference order when replacing or removing the main image.
- Include the signed-off original full-resolution SDR outpaint recipe on LTX 2.5. Keep HDR processing separate. Include the latest outpaint delivery, retry and optional first-frame guidance improvements.
- Keep experimental Ripple object replacement outside this stable release. Existing preview routes retain their labels and limitations.

## 1.3.39 - 1 November 2026

- Preserve the original frame rate and selected frame count in Wan 2.1 Relight, including fractional rates such as 29.97. Reload original source frames instead of the 24 fps review proxy, keep the original soundtrack aligned and remove internal model-padding frames from delivery.
- Add ChatGPT and Gemini browser sign-in image generation and editing, including the starting-image stages of video workflows such as Relight. Reuse the existing account nodes, show sign-in beside the prompt and explain website allowance and reference uploads. No paid developer API key is required.
- Keep the original video frame as Image 1 when generating or retrying a starting image. Request its proportions and exact target dimensions, then restore the source dimensions without stretching. Provider output sizes remain best effort.
- Add Image Auto sizing, larger resolution controls, optional Image 1 comparison, image saving and a configurable delivery folder under ZURA STUDIO. Skip unnecessary starting-image processing when a finished frame is supplied.
- Fix completed H3 output recovery when the model pads the frame count, and show clearer image-generation and section progress.
- Include the Panorama camera workspace, simpler camera keyframes, uploaded-source preview, shared reset/navigation and LTX two-stage preview improvements. Existing experimental routes retain their preview labels and restrictions.
- Keep the standalone Paintout contest release separate. New browser starting-image routes have CPU and UI regression coverage; actual provider generation and visual sign-off remain separate checks.

## 1.3.38 - 31 October 2026

- Add the approved Wan Animate 2 full-character masked preview, with a clear Keep original background or Replace character + background choice. Keep native model conditioning, expand and fill block masks, and lock source latents during sampling. No final RGB composite is used.
- Reuse the reviewed source and selection, preserve original audio, hold the final frame to the model grid and export without stretching. The masked route has a real 49-frame Studio GPU integration test; inspect edges and occlusions on new shots.
- Include the current OpenJutsu character workflows, integrated Paintout tools, LTX delivery controls and Studio media, progress and resolution fixes. Experimental features retain their preview labels and restrictions.
- Preserve the public Wan 2.1 Relight fixes and the separately pinned standalone Paintout release workflow.
- Put the displayed canvas image into Image 1 automatically when choosing Edit image, preserving additional references and avoiding duplicate uploads.
- Give prompts more multiline writing space across image, video, paintout and frame extension, with resizing, keyboard focus and improved wrapping on smaller screens.

## 1.3.37 - 30 October 2026

- Fix Wan 2.1 Relight being blocked by the H3 five-second limit and correct the model and resolution labels. Existing relight projects use Wan 2.1 for their next action; running jobs are not changed.
- Use the first frame for a supplied relight image, matching the Wan 2.1 workflow. Verify longer section joins on your own footage.

## 1.3.35 - 27 October 2026

- Add optional FastH3 draft beside normal H3 in Reference to video. Normal H3 remains the default; draft mode clearly warns about softer detail and possible framing/camera changes.
- Use the tested INT8 FastH3 Omni, native Kitchen/VSA attention and SelfLift progressive sampler for image-reference drafts of 56–124 frames (2.33–5.17 seconds). Check optional dependencies independently so normal H3 remains available.
- Show low- and full-resolution sampling phases separately. Reject unsupported audio/video references and first-frame guides with a clear explanation rather than silently changing the input.
- Add live megapixel sizing and editable custom dimensions across Studio image/video controls, respecting each model's grid and pixel budget. Keep relight image and video resolutions independent.
- Allow frame-range and dimension numbers to be selected and replaced before validation, retaining Paintout setup recovery.
- Preserve the Paintout workspace, masking and import fixes from 1.3.32–1.3.34.

Repository maintenance included in this release:

- Simplify the README and add indexed guides and contributor checks.
- Archive the 1.3.24 candidate, label dated scope evidence and correct stale installation/testing version labels.
- Remove the obsolete metadata template; verify runtime dependency manifests match.
- Share package checks between release and repository CI, update GitHub Actions and exclude authoring files from Registry archives.
- Update the PostCSS build dependency to 8.5.31, clear its reported advisories and check frontend builds in CI.

## 1.3.34 - 26 October 2026 (testing release)

- Fix Clean frames showing an unexpanded mask after the authoritative preview arrived with no guide selected. Preview requests now use the displayed expansion value.
- Reject stale decoded mask previews after changing expansion.
- Simplify masking: keep selection, preview and tracking visible; collapse precise range, direction and combine settings under Advanced tracking options. Repair/add-mask actions appear after a mask exists.
- Restore native text selection and editing shortcuts in cleanup instructions and other mask-panel fields, isolated from graph input handling.

## 1.3.33 - 26 October 2026 (testing release)

- Restore visible Zura Studio and Paintout Studio buttons on the graph. Menu commands and optional launcher nodes remain available.
- Fix Add footage and image-sequence import being blocked by a project save before any source is selected. Existing edits are still saved before replacing footage.
- Add regression coverage for first import, cancellation, failed saves and visible launchers.

## 1.3.32 - 26 October 2026 (testing release)

- Integrate the updated Paintout tool into Zura Studio Video > Paintout / clean plate, sharing its working page and controller with the separate contest showcase entry point.
- Add separate Paintout Studio with a guided mask / clean frames / render workspace, interactive trim, hard per-frame painting, custom mask-video import, independent tracking segments and clean-frame masks.
- Show accepted clean-frame mask expansion immediately; preserve separate raw seeds when adding masks and repairing tracking.
- Add menu commands and optional Open Zura Studio / Open Paintout Studio nodes. Remove permanent canvas launch buttons. Existing Studio stays separate.
- Stretch plate, guides and masks to the nearest larger supported 64-pixel processing grid and restore exact source dimensions, rational frame rate and selected frame count. Include model setup and manual-testing notes.
- Testing build: representative shot quality and fresh-machine setup still need artist feedback. Submitted to Comfy Registry for processing; approval and Manager availability remain external checks.


## 1.3.31 - 25 October 2026

- Add guided Studio Paintout / clean plate with source-frame scrubbing, full-resolution paint exports, compact painted-anchor cards and editable original frame numbers.
- Fix FFmpeg 7 dropping high-frame-rate source frames before generation. Expose processing presets, megapixel budgets, custom dimensions and source-resolution padding without resizing. Saved output retains source dimensions.
- Present completed paintout clips in the main viewer and restore them when reopened. Show owned-job submission, queue position, real preparation/export frame counts, sampling steps, stage timing, cancellation and final file/audio saving.
- Add native H3 Reference to Video with image/video/audio inputs, explicit vocal direction and optional Picture 1 first-frame anchoring. Extend native first/last-frame options to Wan 2.2 and LTX 2.5, with supported lengths up to 15 seconds.
- Restore Flux 3 Klein starting-image selection; add independent Klein 9B and Qwen editing options, source-bound regeneration and optional finished lighting images. Add original-versus-modified image comparisons and align previews with the compact composer.
- Include live sample handling, clearer workflow/popover controls and saved reference inputs. Experimental image routes and new GPU quality validation remain documented rather than implied to be artist-approved.


## 1.3.30 - 25 October 2026

- Integrate the LTX 2.5 targeted Obscura anchor paintout and official full-scene Clean Plate workflows into Zura Nodes, preserving existing paintout node IDs.
- Add Windows file browsing, separate video/image-sequence choices, sequence-only frame-rate controls, and painted-frame cards with thumbnails, frame indices and strengths.
- Add matched SDR/HDR working conversions, float32 VAE execution, original-plate compositing, EXR/HLG/SDR delivery, trimmed source audio and motion previews.
- Include two portable example graphs and their model/setup guide in the reviewed template catalogue and Registry package. No media or model weights are bundled.
- Retain the tested INT8, eight-step Euler sampler and memory-bounded native guide-attention path. Smart cropping remains experimental.

## 1.3.29 - 23 October 2026

- Rebuild the prompt composer around left-aligned video/reference attachments, one writing surface and a bottom row for the real model, resolution, clip length, audio and advanced controls. Replace the cramped workflow grid with one selector. Controls and history open over the full-size viewer; light/dark preferences remain saved.
- Add First & last frame using the approved H3 FL2VA INT8 / Turbo 8-step / Kitchen / res_multistep-simple recipe. A first frame is required; the last frame is optional. Audio reference is an explicit switch; switching off retains the upload locally while removing it from the graph and generating native H3 audio. Native 24 fps lengths preserve the last keyframe when supplied. First-only and first/last audio variants pass live ComfyUI schema validation; integration GPU render approval is pending.
- Fix first-frame-only generation being blocked by a mandatory-last-frame check. Add resolution presets and saved custom dimensions, visible setup/input blockers, optional-last-frame removal and direct workflow navigation that preserves drafts. Explicit page visibility prevents inactive workspaces covering navigation.
- Keep one shared workflow selector immediately beside the model in every video composer, including First & last frame. Remove the separate Back to video control. Add standard shapes with a megapixel picker and visible 32-pixel snapping for custom sizes and saved drafts, fixing Generate being blocked by a saved 720px side. Both endpoint images now scale proportionally and crop centrally before H3 encoding, preventing stretched first frames.
- Make first and last frames compact thumbnail tiles with individual corner X controls. Removing either frame keeps the other inputs and settings; ready-state status text is hidden to keep the composer compact.
- Give the current image, video or live sample the main central canvas. Takes, history, view choices and trimming open from the viewer toolbar. Keep a compact prompt and one primary action beneath the canvas, with no document scrolling.
- Keep the approved starting image visible during video generation and after a stopped job. Stopped progress is hidden; recovery messages can be dismissed.
- Replace H3 relight video with the artist-supplied Wan 2.1 chained recipe. Saved H3 relight selections migrate when edited; active jobs are never resubmitted. Klein creates the lighting image for review; H3 models are not required.
- Add Image > Edit image with Qwen Image Edit 2511 (INT8, Lightning 4-step) and FLUX Klein 9B (FP8, native four-step schedule and reference KV cache). Image 1 is the source; later images are references. Both graphs pass live local schema validation; new GPU render approval is pending.
- Accept current and legacy ComfyUI model-option schemas when checking installed models.
- Guide image-to-video generation through Create image, Approve image, then Direct video. Image approval opens video controls without starting a render. Regeneration returns to image review and retains the separate video direction.
- Fix Wan relight's reviewed-source loader receiving a preparation hash instead of the approved shot ID. Source and lighting-image approval checks remain enforced.

## 1.3.28 - 22 October 2026

- Add Wan 2.1 Chained Relight as an alternate to H3. Build and review the lighting frame first, then run the artist-supplied four-step recipe in 81-frame sections at 720p, preserving the source soundtrack. H3 remains available for short relights.
- Simplify the Studio entry point into Image and Video workspaces with the Artify-inspired canvas layout, saved dark/light themes, precise image sizing, native references, prompt-first generation and clearable history.
- Improve Wan relight setup reporting, fixed-recipe controls, graph export and memory handoff from H3 to Wan 2.1. Keep the approved source workflow’s private media and local filenames out of the release.

## Unreleased - Image / Video Studio

- Add saved dark/light appearances using neutral surfaces and Artify-inspired lime accents.
- Add exact image width/height, swap, dimension validation and a memory notice above the tested size.
- Add drag-and-drop native reference conditioning, numbered thumbnails, removal, reordering and explicit per-model limits.
- Add Clear history and Undo without deleting output or reference files.

- Add a simple Image / Video home screen and a charcoal, canvas-first workspace inspired by the supplied Artify reference, retaining Zura's logo and violet accent.
- Add native Flux 3 Klein INT8, Flux 2 Klein 4B FP8 and Z-Image Turbo image generation, each rendered and inspected locally at 1024px on a 16 GB RTX 4080.
- Keep a persistent image prompt and Generate button, local output gallery, downloads, reusable prompts/seeds, targeted cancellation and recovery of an active run.
- Preserve all approved video recipes while moving the primary action beside the prompt and collapsing generation settings and trimming into clear disclosures.
- Add DOM coverage for workspace switching, model readiness, duplicate submission prevention, targeted cancellation, history and failure recovery.

## 1.3.27 - 19 October 2026

- Add a source filmstrip with draggable trim handles, frame-level keyboard adjustments and optional precise timing. Submit the selected range once when a drag ends.
- Keep a main prompt composer at the bottom of the desktop workspace for every generation route, with separate image/video text and a camera prompt that remains visible with uploaded stills.
- Show the changed camera still directly without requiring a mask-review record, and add fullscreen viewing for camera stills and video results.
- Fix Studio jumping downwards and exposing blank space below its panels. Desktop navigation now scrolls only the relevant panel, with focus prevented from scrolling the outer shell.
- Keep the desktop header and stage controls in place, retain mobile page scrolling and clear an old outer scroll offset when reopening Studio on desktop.
- Add navigation regression coverage for panel scrolling, focus, mobile behaviour and desktop reopening.

## 1.3.26 - 19 October 2026

- Integrate the artist-approved H3 CrossView camera recipe: Ref2VA INT8, matching 8-step Turbo adapter, CrossView LoRA at 0.8 and the approved still as the image guide and locked first frame.
- Guide camera changes through Source, Camera still, Review & render and Result. Keep one camera prompt, optional Person / Room references and one clear approval action.
- Fix camera-still regeneration and require an updated still after changing the camera direction. Preserve original performance and audio, with no mask or geometry-warp pass.
- Qualify a two-second 768 × 448, 24 fps local render and add graph-contract and interface regression coverage. Takes up to five seconds remain available but need review for drift.

## 1.3.25 - 18 October 2026

- Reduce Studio handoff overhead with bounded file and project-record caches, responsive graph preparation, and adaptive Comfy memory handoffs.
- Clarify progress across model loading, preparation and sampling, with current-stage estimates.
- Add a preview-only guided H3 camera-angle workflow with still review and original-audio preservation. Angle retention remains experimental.
- Keep the private H3 character-swap experiment and all private test media out of the public release.

## 1.3.24 - 18 October 2026

- Simplified character flow: source and references → starting frame → video settings → result. Tracking and image generation share one action; frame regeneration and selection review remain available.
- Added the separate Wan Animate 2 full-frame character/background integration with setup checks and native distilled sampling. Its local quality/speed remain unqualified.
- Restore approved Wan, H3 and LTX character-performance routes, including original audio, uploaded replacement dialogue and silent footage. Keep rejected viewport routes and unqualified object/lighting modes out of Studio.
- Add the artist-approved H3 Head & face recipe: direct portrait, original audio, eight-step Kitchen sampling and tracked crop compositing, up to two seconds.
- Fix the upload lock caused by rebuilding model-status elements during rendering. Keep busy-state cleanup, responsive large-file uploads, source thumbnails and explicit errors.
- Improve editable graph routing and preserve the current workflow when imports fail. Retain cancellation, reset, progress and source/render comparison.
- Correct H3 temporal padding so head-swap exports keep every selected frame and the original soundtrack.

## Earlier Studio development notes

- Add H3 Relight with a generated lighting frame for review, plus scene transformation with original people protected during sampling.
- Offer H3 viewport references directly alongside generated or supplied finished frames. Correct replacement-audio routing, enhanced-delivery sizing and reference-grid padding.
- Keep candidate visual qualification and known camera-retention limitations documented separately from CPU test results.

- Add a visible H3 sampling-step control, saved with each shot and passed to both native H3 schedulers. Preserve legacy 8/40 defaults and label custom counts unbenchmarked.


- Rebuild Studio around source/look, real preview and shot-settings panels with the user-approved navy/violet styling.
- Make oversized original-length recovery actionable without queuing a render, and expose Cancel run beside live progress.
- Preserve visible native image loaders and their exact file paths when opening an editable graph.
- Explain H3 Fast 8-step versus Detailed 40-step costs, retaining reference detail and explicit quality choices.


- Show native sampling steps, stage progress, elapsed time and measured stage estimates; unknown loading stages remain indeterminate.
- Simplify Studio controls and keep progress below the preview on mobile.
- Add local CPU subject checks and manual People / Objects overrides. Explicit LTX objects use Canny guidance; Wan Animate explains its human-performance requirement.


- Recommend H3 for Viewport to final and select it when entering that mode.
- Remove Wan from viewport choices after the whole-scene quality review;
  preserve its motion-transfer, swap and speech routes.
- Mark LTX viewport quality experimental. Match the official ancestral
  refinement sampler and full-canvas guide encoding, with fresh cache keys.
- H3's viewport example is artist-approved. Wan and LTX's earlier viewport
  integration renders were rejected; successful execution was not approval.
## 1.3.24

- Correct face-crop overlay alignment at every graph zoom. Keep crop drawing active until the artist chooses the mouth tool; preserve the old crop after an accidental click and restore it on cancelled drags. Refuse drawing on an unloaded or out-of-reference video frame.
- Video speech editing now recognises source words with local Parakeet and fills the full phrase automatically. Original selections and changed words have separate visual highlights. Existing drafts survive delayed transcription, refreshes and reference changes.
- Split the first node into Clip and face / Select words views. Added draggable reference IN/OUT, a word waveform zoomed to the reference, and click, drag, Shift-click and keyboard transcript selection. No sampling settings or native graph ports changed.
- Draw the mouth oval directly on the video; reset its size relative to the face crop. Reject dot-sized masks and reference frames outside the effective processing clip before sampling, instead of silently clamping the tracking anchor.
- Qualified CPU tests, live native graph export/reload and neutral selection tracking. Generation quality remains model-dependent; this release does not claim a new voice or lip-sync model qualification.

## 1.3.23

- Keep a confirmed mouth placement when redrawing its face crop. Show the replaced area and guide placement on the actual lips. Reject the old automatic crop guess before sampling.
- Move replacement IN and OUT together, retaining the original selection duration without retiming. Describe original timestamps as an initial selection rather than automatic speech alignment.
- State the experimental LTX 2.5 / Dub-It 2.3 compatibility in the artist controls. A neutral tracked INT8 GPU regression test changed the spoken word and final mouth poses; voice identity across other clips remains unqualified.

## 1.3.22

- Fit portrait and landscape face crops automatically inside the selected detail size. Preserve face proportions with native-resolution padding and remove it before compositing.
- Add 1280 and 1536 pixel detail options alongside 768 and 1024. These are longest-edge limits; the finished video retains its original dimensions.
- Bound long context ranges around the selected words automatically, with valid 8n+1 frame padding and a 241-frame local limit. Keep every selected frame and the original playback speed.
- Display the effective context and padded frame count in the source editor. Preparation was checked on the reported clip at all four detail settings; larger GPU renders remain unqualified.

## 1.3.19

- Save the four-stage LongCat editor with manual IN/OUT selection as the default.
- Clear the example actor dialogue and test cuts from the tracked LTX INT8 template.
- Both dialogue templates remain available through ComfyUI Browse Templates.

## 1.3.18

- Fix OUT handles at the end of audio: a half-millisecond rounding tolerance snaps to the final sample.
- Keep larger out-of-range selections invalid, and pass sample-aligned cuts from the selection editor to the final blend.


## 1.3.17

- Select the original and replacement sections together on two labelled waveforms.
- Separate final audio node with highlighted insert, playback, Download WAV and Update final audio.
- Reuse the retained LongCat take for cut and blend changes; hide stale final previews.
- Refuse final export when automatic selection fails, and retain the combined editor for older workflows.


## 1.3.16

- Adds a direct Download WAV action for successfully blended audio.
- Hides original-reference trim controls when only the additional recording is used.
- Clarifies that changing the take requires Run and shows immediate feedback.
- Recognises the standard Windows Parakeet runtime when LOCALAPPDATA is absent, with clearer launch errors.

## 1.3.13

- Adds **Viewport to final** for turning a grey 3D blockout into a finished
  scene, with an optional mask to limit the changed area.
- Routes the source through each engine's own guidance: LTX 2.5 uses its raw
  layout adapter, MiniMax H3 uses the source as a reference video, and Wan 2.2
  prepares pose guidance.
- LTX preserves the exact selected duration by padding the guide for sampling
  and trimming the decoded result back to the source frame count.
- Supports up to fifteen seconds for LTX Viewport to final. Other LTX Studio
  routes and MiniMax H3 remain limited to five seconds; Wan processes longer
  clips in sections.
- Does not add a blanket Canny or depth pass. In the tested LTX scene, depth
  guidance softened the image and shifted details. The raw layout route stays
  the default; Canny has not been qualified.

Install or update **Zura Nodes** through ComfyUI Manager by searching for
**Zura Nodes** from **ZURAVFX**, then restart ComfyUI. Model weights are separate
downloads. See [the Studio install guide](INSTALL_STUDIO.md) for the exact files
and setup steps.

The three local viewport routes completed five-second, 720p integration runs.
The exact viewport outputs still need separate artist review; they are not
included with the package. No private source media or audio is included.
