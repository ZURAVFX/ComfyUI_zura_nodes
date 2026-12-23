# Local and Cloud in Zura Studio

Open Studio on the computer running ComfyUI. Pick a task and choose **Local** or **Cloud**. Local uses your installed models. Cloud keeps the local draft and shows the controls the selected service accepts. Review the model, media, range and cost before confirming. Changing the switch alone never starts a render.

## Which connection do I need?

- **Hosted models** use your ComfyUI sign-in and Comfy Credits. Enable partner nodes in ComfyUI. Studio checks the installed model interface and price before offering a paid render. An estimate is not a spending limit.
- **Shared Cloud** uses the [Comfy CLI connection](DIRECTOR_COMFY_CLOUD.md#connect-once) on the machine running ComfyUI. Check the workspace matches the one you want to charge. The shared queue bills for execution time. The final cost is unknown before rendering. Some recipes need a specific model imported into the Cloud Model Library.
- **Private worker** uses a separately configured deployment. GPU and storage charges can apply, including storage while idle. See [private Plate setup](DEPLOY_PLATE.md) and [Director workers](DEPLOY_DIRECTOR.md). Selecting a worker never provisions it.
- Browser sign-ins and the direct OpenAI API use their own accounts. Comfy Credits apply only to the routes labelled for them.

If a submission loses its connection, keep its receipt and check the original job in ComfyUI or Comfy Cloud history. Recovery looks up the existing request. Stopping tracking does not cancel work. Keep the original inputs available for local delivery.

## Timing and tracking

For a tracked edit, compare the source and the saved master at the start, middle and end of the trim. The browser preview can be smaller than the master. The same frame count and rate do not guarantee that a model has preserved the camera, face, grain or lettering.

Studio preserves the source frame clock for same-duration partner edits, even on silent clips. If the service changes cadence, Studio samples the nearest available frames without blending. This can repeat or skip images. The original soundtrack is trimmed locally for these edits. Unexplained changes in duration or framing stop delivery. Use a constant-frame-rate source and keep it available until delivery finishes.

SwitchX and Viewport can work internally at 24 fps. Their source-matched SDR deliveries return to the original clock. Interpolation, extension, reframing and upscaling deliberately change timing or geometry according to the selected operation. A generated camera move cannot preserve the original tracking data.

## Add, Remove and Replace

Choose **Video > Add, remove & replace**. Choose the operation and confirm the clip range. You can edit a frame locally or with Cloud and save it before rendering the video. For Cloud frame edits Studio sends the whole frame, including any painted guide and chosen references. The local compositor applies your selection and feather. Use Local for Smart Crop.

For Local **Replace**, H3 Keyframes can preserve the surrounding plate. After confirming your trim, choose **Replace area** and import a matching mask or use the current project mask. Whole frame remains available. Inspect the edge and contact shadow throughout the shot.

For **Add** or **Replace**, choose Cloud and then a method.

| Method | When to use it | What goes to Cloud |
| --- | --- | --- |
| Runway Aleph 2 | Up to five edited frames anywhere in a 2–30 second clip at up to 30 fps | Silent trim, prompt and full-size SDR edits timed in seconds |
| LTX Shot Edit | Up to ten edited frames in a clip of at most 241 frames at 20–30 fps and up to 1080p | Silent trim, prompt and full-size edits at exact frame indices |
| Shared LTX Ripple | A single edit at the start of the trim, with the Ripple v11 adapter in your Cloud library | Prepared silent guide and native LTX workflow |
| Private worker | H3 timed or masked work, or LTX first-frame propagation using Studio's own recipe | Prepared float32 guides and the reviewed workflow |

The timeline uses source frames. With a trim starting at frame 20, an edit at frame 38 is guide frame 18. At 24 fps Aleph receives 0.75 seconds. Timing tells the model where to apply a guide. The generated image can vary and hosted edits can affect the whole frame. Review shows which edits will be sent. Audio is restored locally.

For **Remove**, select a targeted repair or a full clean plate. Tracking, mask corrections and final compositing stay local. Shared uses 8-bit guides. Targeted repair offers Cloud stock Obscura or the pinned Studio Obscura v1 adapter. The full clean plate requires the LTX 2.5 Clean Plate adapter. A private worker accepts lossless float32 guides. Legacy H3 Remove projects retain their local workflow.

## Other workspaces

| Studio task | Cloud option | Difference to check |
| --- | --- | --- |
| Create or edit an image | Shared Z-Image, FLUX, Qwen and P-H3 recipes | The catalogue checks the exact files. Unavailable models stay labelled. Local handles layers, custom LoRAs and HDR delivery. |
| Panorama and HDRI | Shared SDR panorama guide using compatible image models | Qwen Image 2.1 Edit offers Pano360 when available. After a Cloud render, **Balance wrap** smooths the join locally without spending credits. **Use original wrap** restores the original. Local Klein **Repair wrap** adds a second render pass and may require importing the panorama adapter. Lighting and EXR export run locally. |
| Character replacement | MiniMax H3 Max Recast, MAGI-2 or Viggle Remix V4 | Recast takes up to four people, 5–30 seconds and no shot over 15 seconds. MAGI-2 recreates a 4–30 second performance from the clip and photos. Check that the wardrobe follows your reference. Reserve Viggle for single-person drafts. In our tests the character jittered against a stable background. Use Local for precise masks. |
| Environment Swap and SwitchX | Beeble SwitchX | Automatic subject selection, optional look image and up to 240 frames. For tracked shots, use Local with a keep matte. An unmasked render can change the performance. |
| Change camera angle | MiniMax H3 Max Camera | Animate an orbit from one selected frame. The result has a new performance. Use Local for tracked camera reprojection. |
| Relight | Runway Aleph 2, LTX Shot Edit and shared LTX Ripple | Choose H3 or LTX in Relight for timed Cloud lighting frames. From Wan the hosted route uses one relit opening frame. Local H3 offers eight or ten steps. |
| Face Fix | HitPaw Portrait Restore | The full selected shot goes to HitPaw. **Protect surrounding plate** checks for a single track before submission and blends the face into the original locally. Clips under one second are billed with a final-frame hold, removed on delivery. Use Local for reference portraits and **Preserve expression**. |
| Watermark removal | Bria Video Eraser | Full-length matching mask video, 20–30 fps, clips up to 5.1 seconds. Bria may shorten the result. |
| Extract alpha | LTX Alpha Gen | Up to 145 frames and 10 seconds, subject to the pixel budget. Studio applies the matte to the source locally. |
| Extract passes | Single roto, normals or Depth Anything 3 Base relative depth pass | Use Local for combined passes, metric depth or image sequences. |
| SwitchLight passes | Shared NormalCrafter | Normals only. Local opens the editable graph. Select **Clip has no audio** before opening a silent clip. |
| Frame interpolation | Shared FILM or RIFE | The selected multiplier and frame rate determine duration. Sound stays local. |
| Upscale video | LTX Upscale | Fit within 1080p, 4K or 8K. Choose MP4 or ProRes. The clip is sent silently and Studio restores the source timing and sound. |
| Extend length | MiniMax H3 Max Extend | The selected video and sound go to the provider. The result includes the original portion rendered again plus 1–15 new seconds. |
| Frame extension | MiniMax H3 Max Reframe | Automatic placement in the chosen aspect ratio. Use Local for manual placement and protection. |
| Convert to HDR | LTX SDR to HDR | 10-bit BT.2020 HLG with locally restored sound. Native HDR inputs and float EXR exports require Local. |
| Paint VFX | Shared LTX 2.5 | Import the exact AInVFX fluid adapter. Sparse painted controls retain their frame positions. For a static background still, choose **Lock background** on a new take to save a separate local composite. Check fine spray and motion at the matte boundary. |
| Reference to video | Shared H3 Ref2VA | Standard uses 20 steps. Turbo needs the eight-step adapter. Cloud uses the ordered pictures and trimmed motion and audio references you review. Local OmniRef remains a separate choice. |
| Separate stems | ByteDance Seed Audio 1.5 | Uploads MP3 audio of 2 seconds to 6 minutes and returns vocals, effects and music as WAVs. For new Cloud jobs, **Create dialogue + backing** uses the original mix locally and keeps all three stems. Check both music and effects for ambience. Local Gabox FV4 separates vocals and instrumental. |
| Director | [Shared timeline](DIRECTOR_COMFY_CLOUD.md), hosted endpoint shots or private worker | Review the full cues, model and optional precision settings. |
| First & last frame | Shared H3, Wan or LTX plus hosted H3 and LTX | Use Local for extra LoRAs, HDR and unsupported guide or multi-stage settings. Wan is silent. |
| Viewport to Render | H3 direct or LTX Layout to Render | Use Local for depth and precision controls. |

New Cloud routes require the current Zura frontend and backend together. Availability varies with the installed partner nodes, account and model library. The After Effects handoff retains its own local frame and colour contracts. No paid render is part of installation.

## LTX Viewport with Comfy Credits

1. Open **Video → Viewport to Render**. Choose **LTX 2.5 → Comfy Credits** and sign in to ComfyUI.
2. Add the video layout and a finished version of its first frame. Up to three additional stills can guide other frames. Use opaque SDR images. Match additional stills to the layout aspect ratio within 1%. Comfy may centre-crop the first image.
3. Choose 720p or 1080p. Studio prepares a 24 fps clip between 2 and 360 frames, with a short side of at least 512 pixels. Choose a shorter range or smaller supported size if the encoded clip exceeds the upload limit.
4. Select **Check price**. Studio asks before sending the selected clip, stills and prompt to Comfy Router. Source audio stays on the computer. A second confirmation approves generation. A published price range is an estimate. It does not cap the charge.
5. Studio checks the returned size, frame count and rate before saving ProRes and a browser preview. It restores the selected source soundtrack when available. Keep the original project and inputs available for **Recover video** if a download fails. Check Comfy usage before requesting another render.

Use Local for a separate original footage reference, pose guidance, HDR, extra LoRAs or a different finished-frame position. Local LTX also requires ComfyUI-LTXVideo and Video Helper Suite. The hosted option requires FFmpeg, partner nodes enabled and a signed-in account. It does not provision a deployment. Guide positions refer to the 24 fps model timeline.

## Verification

Local and paid Cloud renders were compared on a generated product advert and portrait performance. Add, Remove and Replace each delivered 48 frames at 24 fps after conforming. These short examples do not establish tracking accuracy on other shots. Check text and identity especially closely in Paint VFX and character work. Private worker profiles have only been validated offline. The earlier measurements below apply only to Director.

A paired 101-frame Director shot at 512 × 288 and 24 fps used the same synthetic source, direction, timed motion guide, sound cue and seed on local RTX 4080 and shared Cloud. Both engines delivered 101-frame ProRes 4444 files with the same 185,587 PCM samples per channel after local soundtrack restoration. Mean absolute RGB differences across all frames were 0.32 for H3 and 1.26 for LTX on a 0–255 scale. Shared receipt times from submission to saved result were about 19 and 14 seconds, compared with 31 and 33 seconds in the local API proxy. These measurements exclude preflight and input uploads. This is one small test per engine, not a guarantee of faster delivery or better image quality.

The additional frame and image routes passed workflow comparison and live catalogue checks. Higher-precision choices cost more memory and can take longer. Check the actual output before committing to long or high-resolution shots.

## Integration and regression checks

Use `studioRenderRoute(creative)` in Setup to describe the current selection. It returns `{id, label, detail}` or `null` for an unknown route. Use `studioRouteId(creative)` to look up the full release entry. A configured endpoint alone never proves node or model availability. Route descriptions cannot submit jobs, retrieve credentials, change a draft or mark a workflow ready.

Run `node tests/test_studio_render_routes.mjs` from the repository. To include both read-only integration checks, set `STUDIO_ROUTE_MATRIX` to the audit JSON file and `STUDIO_ROUTE_CHECK_PORT` to the local review port. The optional server test only reads `/object_info` on loopback and rejects redirects. It never accesses an account or sends media.
