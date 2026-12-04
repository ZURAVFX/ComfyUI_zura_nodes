# Zura SwitchX

Choose **Video → Zura SwitchX** in Zura Studio. Use it for a new location, a lighting change, or an edit to a performer, prop or part of the set.

![Zura SwitchX displaying a glazed vase test shot](media/zura-switchx.webp)

## Render a shot

1. Add source footage. Choose **Native Ref2VA** for the standard MiniMax video-reference workflow. Add up to four appearance images in selection order. Refer to them as `<Picture 1>` through `<Picture 4>` and to the source as `<Video 1>`.
2. For a regional edit, choose **Mask-guided Ref2VA** and add a matte. Select **Keep and relight** when white covers the material to preserve. Select **Replace** when white marks the subject or object to change. **Embedded alpha** reads the actual alpha channel. A still matte also works.
3. Open **Selection** and scrub the shot to check coverage. Green shows a keep selection and amber shows a replacement. The source and animated matte must have the same dimensions and frame count. A paired matte follows the source by frame index.
4. Describe the action and lighting. In the masked workflow an edited reference can be pinned to a numbered source frame. Frame zero is the opening. A registered opening image helps establish the new composition before the camera moves.
5. For a longer shot, enable **Segment render** and choose a context length. In native mode, **Use first reference for appearance** anchors the opening to your first image and takes the performance from the source video. SwitchX trims shared black borders from the motion reference when it can identify them. With the appearance anchor enabled, it also uses stable background detail to correct small vertical framing drift.

   For a new scene with the same performer, enable **Refine face from source**. Install **SwitchX · face refinement** from Studio Model Downloads first. This optional CPU pass aligns the original eyes, blinks and mouth to the generated head and matches the local colour. It works with silent footage. Use a clear single-performer shot with a visible face. If tracking is lost, SwitchX stops the export and reports the affected frame.
6. Choose **Source audio**, **Choose audio** or **Silent**, then **Generate shot**. A selected recording conditions the H3 performance and supplies the soundtrack. Review the spoken section for lip sync.
7. Compare the result with the source at the same playhead position. **Save master** downloads the full render. **Graph view** opens the editable ComfyUI graph.

## Reuse a Character Replacement selection

With an approved Character Replacement project active, open Zura SwitchX, choose Mask-guided Ref2VA and select **Use reviewed selection**. This imports the exact reviewed clip and its frame-matched mask. The import uses the separate original selection when the review contains one. Older reviews carry their saved matte, including any margin baked into it. For original-resolution work, upload the camera master and a matching full-resolution matte.

Replacement margin expands the area H3 can regenerate around an object. Set it to zero for the exact supplied silhouette. The keep operation uses the supplied selection without expansion.

## Rendering and limits

SwitchX can render the shot in one pass or in overlapping segments. Native Ref2VA uses overlapping H3 context windows on a shared latent timeline and decodes the shot once. Mask-guided rendering locks shared frames during denoising and matches colour at equal timestamps before making a straight cut. Both workflows support segmented shots up to 20 seconds. Native Ref2VA renders at 24 fps. Mask-guided delivery restores the original raster, frame count and timestamps.

The **Processing resolution** slider runs from 25% to 100% in 1% increments. H3 aligns dimensions and context lengths to its model grid. **Faster segments** limits the processing canvas to a 1280 px long edge, uses smaller video references and exports at the source resolution. Studio shows the processing and export dimensions before generation.

Mask-guided rendering uses Character Replacement’s source-latent protection and soundtrack lock. **Source detail** controls how strongly protected structure guides denoising. Source depth guidance uses Depth Anything V2 and H3 Fun ControlNet. White-replace masks also use H3 Fun ControlNet. Choose SDR or use Studio’s HDR delivery from the generated master.

Use the installed H3 Ref2VA transformer, H3 text encoder and both H3 VAEs. Eight-step Turbo uses its Ref2VA adapter. ProRes export requires FFmpeg. Fine edges, fast motion, occlusion and complex camera moves are shot-dependent. Review the output before using it as a final VFX plate.

The revised vase example includes the teal source footage, a white-replace matte, the amber opening reference, the submitted API graph, a preview and a lossless RGB master. Its graph removes the original glaze colour from the selected pixels before H3 encodes the shot. The 24 px replacement margin gives H3 room to render the contact shadow. [Download the revised example](https://github.com/ZURAVFX/ComfyUI_zura_nodes/releases/download/v1.3.78/Zura-SwitchX-amber-vase-revised.zip).

Model references: [MiniMax H3](https://huggingface.co/MiniMaxAI/MiniMax-H3) and [H3 Fun ControlNet Union 2.0](https://huggingface.co/alibaba-pai/MiniMax-H3-Fun-Controlnet-Union-2.0).
