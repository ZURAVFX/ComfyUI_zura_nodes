# Studio cloud routes

Studio can run a locally assembled workflow, call a specific hosted model, or prepare a workflow for a compatible cloud worker. Each option supports different inputs. **An installed API node alone does not mean Studio can reproduce the shot.**

## Choosing a route

- **Director, full timeline**. Keep Local for frame-specific video, image, direction and sound cues. Use a configured deployment only after the worker checks pass. The worker needs the exact models, custom nodes, media handling and codecs used in the graph. A successful local check still needs a real cloud render and an output comparison.
- **Director, simpler shots**. H3 and LTX 2.5 each have their own hosted text and still-image inputs. Review the selected model, duration, rate, frame size and cost before sending anything. A standalone audio-to-video node cannot represent a timeline containing several timed audio edits.
- **First and last frame**. H3 and LTX 2.5 can send compatible endpoint stills through Comfy Credits after review. This path needs no custom deployment. Keep Wan on Local. Check the model-specific frame size and duration before rendering.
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

| Coverage | Count | Review status |
| --- | ---: | --- |
| Director variants | 2 | H3 and LTX 2.5 have native partner graph adapters. Full timeline deployment requires a matching worker. |
| Viewport H3 and LTX | 2 | Router adapters for direct H3 shots and LTX Layout to Render. |
| First and last frame | 1 | H3 and LTX 2.5 have native partner adapters. Wan remains local. |
| Potential partner mappings | 16 | Related API classes registered. Studio has no verified same-recipe Credits mapping for these entries. |
| Other blocked or separate routes | 30 | Local recipes, independent providers or graph-only workflows. |
| Parent selectors | 4 | Check the selected engine or operation for Director, Viewport, Relight and Plate. |

The review server exposed 402 API node classes at inspection. The catalogue checks 17 distinct relevant classes, including the native H3 and LTX Director nodes. It checks their declared owner, API marker, input schema presence and output type. It deliberately excludes near matches such as a different Qwen generation. Nine installed LTX classes cover text, image, audio, alpha, HDR, reframing, upscaling, compositing and shot edits. Only the selected computation's own graph builder may establish supported parameters, sign-in, media safety and pricing.

For deployment, 39 IDs require separate compatibility work, two Director IDs have an adapter, ten provider or graph-only IDs are blocked and four are parent selectors. These counts do not indicate worker readiness, account authorisation or production qualification.

## Integration and regression checks

Use `studioRenderRoute(creative)` in Setup to describe the current selection. It returns `{id, label, detail}` or `null` for an unknown route. Use `studioRouteId(creative)` to look up the full release entry. A configured endpoint alone never proves node or model availability. Route descriptions cannot submit jobs, retrieve credentials, change a draft or mark a workflow ready.

Run `node tests/test_studio_render_routes.mjs` from the repository. To include both read-only integration checks, set `STUDIO_ROUTE_MATRIX` to the audit JSON file and `STUDIO_ROUTE_CHECK_PORT` to the local review port. The optional server test only reads `/object_info` on loopback and rejects redirects. It never accesses an account or sends media.
