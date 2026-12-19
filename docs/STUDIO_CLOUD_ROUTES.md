# Studio cloud routes

Studio can run a locally assembled workflow, call a specific hosted model, or prepare a workflow for a compatible cloud worker. Each option supports different inputs. **An installed API node alone does not mean Studio can reproduce the shot.**

## Choosing a route

- **Create image**. Select Z-Image Turbo or FLUX.2 Klein 9B BF16 for prompt-only shared generation. Studio matches the local graph, seed and output size. Edits, references, LoRAs and HDR require their own local workflows.

- **Director, full timeline**. Use [Shared timeline](DIRECTOR_COMFY_CLOUD.md) for supported H3 and LTX 2.5 image, motion, direction and sound cues. Review the files and credit use before submission. A private worker is optional.
- **Director, simpler shots**. H3 and LTX 2.5 each have their own hosted text and still-image inputs. Review the selected model, duration, rate, frame size and cost before sending anything. A standalone audio-to-video node cannot represent a timeline containing several timed audio edits.
- **First and last frame**. Choose Shared Cloud for native H3, LTX 2.5 or Wan 2.2 with plain SDR endpoint images. Wan is silent. Use Local for audio guides, extra LoRAs, HDR, fast or two-stage variants. Hosted H3 and LTX are separate provider recipes with their own timing and resolution limits.
- **Viewport to Render** supports direct H3 reference shots and LTX Layout to Render through Comfy Router. Use Local for H3 depth and clay guides. The hosted LTX route can use a clay layout with a finished look.
- **Other workflows**. Treat a graph handoff as a compatibility check until the target environment has run that exact recipe. A remote service with a similar name can have different controls, prices and outputs. Never swap a model or drop timeline or delivery settings to clear a blocker.
- **External accounts**. Studio's browser connectors and direct OpenAI API options use their own accounts. This includes a starting image created by those providers for a local video. Seedance uses separate paid draft and final stages when selected. SwitchX has an experimental Google Colab path. Neither replaces the selected local engine automatically.

## LTX Viewport with Comfy Credits

1. Open **Video → Viewport to Render**. Choose **LTX 2.5 → Comfy Credits** and sign in to ComfyUI.
2. Add the video layout and a finished version of its first frame. Up to three additional stills can guide other frames. Use opaque SDR images. Match additional stills to the layout aspect ratio within 1%. Comfy may centre-crop the first image.
3. Choose 720p or 1080p. Studio prepares a 24 fps clip between 2 and 360 frames, with a short side of at least 512 pixels. Choose a shorter range or smaller supported size if the encoded clip exceeds the upload limit.
4. Select **Check price**. Studio asks before sending the selected clip, stills and prompt to Comfy Router. Source audio stays on the computer. A second confirmation approves generation. A published price range is an estimate. It does not cap the charge.
5. Studio checks the returned size, frame count and rate before saving ProRes and a browser preview. It restores the selected source soundtrack when available. Keep the original project and inputs available for **Recover video** if a download fails. Check Comfy usage before requesting another render.

Use Local for a separate original footage reference, pose guidance, HDR, extra LoRAs or a different finished-frame position. Local LTX also requires ComfyUI-LTXVideo and Video Helper Suite. The hosted option requires FFmpeg, partner nodes enabled and a signed-in account. It does not provision a deployment. Live pricing was checked with synthetic inputs. Paid LTX Viewport delivery remains unverified.

## Coverage

The review catalogue tracks **55 release IDs**, including parent workflows and their variants. The machine-readable list is in [studio_render_routes.js](../web/studio_render_routes.js). Each row includes a route type, a Credits assessment, a deployment assessment, a reason and any relevant partner class names.

| Workspace | Shared Cloud | Other hosted routes |
| --- | --- | --- |
| Director | H3 and LTX 2.5 timelines | H3 and LTX prompt or endpoint shots |
| First & Last Frame | H3, LTX 2.5, Wan 2.2 | Hosted H3 and LTX endpoint shots |
| Create image | Z-Image Turbo and FLUX.2 Klein 9B BF16 | Separate website or API providers use their own accounts |
| Viewport to Render | Local graphs for precise controls | H3 Flexible camera and LTX Layout to Render |

The shared route requires a [one-time connection](DIRECTOR_COMFY_CLOUD.md#connect-once). The cloud catalogue is checked again before sending media. The same recipe can produce different pixels across hardware. Network transfers, model loading and the queue all affect elapsed time.

## Release verification

A paired 101-frame Director shot at 512 × 288 and 24 fps used the same synthetic source, direction, timed motion guide, sound cue and seed on local RTX 4080 and shared Cloud. Both engines delivered 101-frame ProRes 4444 files with the same 185,587 PCM samples per channel after local soundtrack restoration. Mean absolute RGB differences across all frames were 0.32 for H3 and 1.26 for LTX on a 0–255 scale. Shared receipt times from submission to saved result were about 19 and 14 seconds, compared with 31 and 33 seconds in the local API proxy. These measurements exclude preflight and input uploads. This is one small test per engine, not a guarantee of faster delivery or better image quality.

The additional frame and image routes passed workflow comparison and live catalogue checks. Higher-precision choices cost more memory and can take longer. Check the actual output before committing to long or high-resolution shots.

## Integration and regression checks

Use `studioRenderRoute(creative)` in Setup to describe the current selection. It returns `{id, label, detail}` or `null` for an unknown route. Use `studioRouteId(creative)` to look up the full release entry. A configured endpoint alone never proves node or model availability. Route descriptions cannot submit jobs, retrieve credentials, change a draft or mark a workflow ready.

Run `node tests/test_studio_render_routes.mjs` from the repository. To include both read-only integration checks, set `STUDIO_ROUTE_MATRIX` to the audit JSON file and `STUDIO_ROUTE_CHECK_PORT` to the local review port. The optional server test only reads `/object_info` on loopback and rejects redirects. It never accesses an account or sends media.
