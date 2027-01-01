# Zura Nodes for ComfyUI

Video, image and audio tools with a guided **Zura Studio** interface and editable native ComfyUI graphs.

**MAGI-2 licence** · The [MAGI Model Community License](https://huggingface.co/sand-ai/MAGI-2/blob/main/LICENSE) applies to the optional MAGI-2 model, including its use restrictions, Annex 1, Section III on commercial use and Section V.2 on model training. Commercial use, including internal evaluation or training at a for-profit organisation, requires prior written authorisation from Sand AI. See [MAGI-2 setup and terms](MAGI2_LOCAL.md).

**Cloud preview on this branch** adds a Local / Cloud choice across Studio. In **Video > Add, remove & replace**, choose Add or Replace and select **Cloud > Runway Aleph 2** for up to five timed edits, or **LTX Shot Edit** for up to ten. [Compare routes, models and limits](docs/STUDIO_CLOUD_ROUTES.md) before rendering with Comfy Credits.

[Zura Nodes product page](https://zuravfx.com/products/zura-nodes/)

**New here?** [Install or update Studio](INSTALL_STUDIO.md) with ComfyUI Manager. If Manager does not show the current version, [get the Windows setup ZIP or the manual package](https://github.com/ZURAVFX/ComfyUI_zura_nodes/releases/latest). Open **Zura Studio → Setup** to check what your workflow needs.

For first-frame object edits, choose **Video > Add, remove & replace > Replace**. See the [Ripple guide](docs/RIPPLE_OBJECT_REPLACEMENT.md) for masking, image review and model setup.

- **Video:** character replacement, camera changes, reference-to-video, relighting and speech replacement.
- **Extract alpha:** automatic LTX video matting with transparent ProRes 4444 and 16-bit matte exports. See the [alpha guide](docs/LTX_ALPHA.md).
- **Paintout:** tracked masks, painted clean frames, targeted removal and full-scene clean plates.
- **Image:** starting frames and image editing with source/reference controls.
- **Audio:** local speech, voice cloning, voice design, dialogue edits and [local stem separation](docs/AUDIO_STEMS.md).

Model weights are separate downloads. Available routes and tested limits vary by model; see the [approved workflows](docs/APPROVED_WORKFLOWS.md) and [validation history](ARTIST_STUDIO_VALIDATION.md).

The Image workspace supports FLUX.2 Klein 9B and Flux 3 Klein for both creation
and editing. ChatGPT Image and Gemini Image are also available through your
browser account, with no Zura or paid API credits. Website plan limits apply.
See [browser image setup](docs/STUDIO_BROWSER_IMAGES.md).

For native ComfyUI graphs, **Zura · ChatGPT Image (API Key)** provides direct API-key
access to Sunburst, Flare and other GPT Image models with exact output sizes.
See [OpenAI Image API setup](docs/OPENAI_IMAGE_API.md).

**Studio mode:** [Face Fix](docs/FACE_FIX.md) restores small faces in finished clips using a reference portrait and keeps the source soundtrack.

## Zura SwitchX

Choose **Video → Zura SwitchX** to change the setting, lighting or a selected object. Native Ref2VA follows a source clip and up to four images. Mask-guided Ref2VA accepts a keep or replace matte and preserves the source timeline. [Guide and worked example](docs/SWITCHX.md)

## Frame interpolation

Open **Video → Finish footage → Frame interpolation**. Add an SDR,
constant-frame-rate video and select a frame range. The native FILM model
generates in-between frames. **Multiplied FPS** keeps the selected duration.
**Source FPS** plays the same frames in slow motion and stretches the audio
to match. Both options deliver an MP4 at source dimensions.

Choose 2× to 16×. Multiplied output is limited to 120 fps. Shorten the range
or lower the multiplier if the frame memory limit is reached. Set up FILM
through the model panel if the weights are missing.

## Install and open

Install **Zura Nodes**, published by **ZURAVFX**, through ComfyUI Manager when an approved Registry version is available. Otherwise, use the official [GitHub release](https://github.com/ZURAVFX/ComfyUI_zura_nodes/releases/latest).

Follow the [installation and model guide](INSTALL_STUDIO.md) to install Python requirements into ComfyUI's environment and download the models for your chosen task. Restart ComfyUI and refresh the browser.

Click **Zura Studio** at the bottom-right of the graph, or open it through the **Zura** menu, command search or the optional **Open Zura Studio** node. For paintout, choose **Video > Paintout / clean plate** inside Studio. On the default local address:

- [Zura Studio](http://127.0.0.1:8188/?zura=1)
- [Paintout inside Zura Studio](http://127.0.0.1:8188/?zura=1&workspace=paintout)

Use your own ComfyUI host and port if they differ.

## Current release

The current public GitHub release is **[Zura Studio 1.9.0](https://github.com/ZURAVFX/ComfyUI_zura_nodes/releases/tag/v1.9.0)**. Use the [latest release](https://github.com/ZURAVFX/ComfyUI_zura_nodes/releases/latest) for the most recent notes and downloads, or follow the [installation guide](INSTALL_STUDIO.md).

**1.9.0** adds local MAGI-2 for Windows x64 with NVIDIA CUDA. Choose **MAGI-2 · Local** in **Reference to Video** or **Viewport to Render**. Use **Install** beside the model to download the missing files and prepare the runtime. Both modes use eight fixed steps and the MAGI-2 refiner for silent 1080p video at 25 fps.

**1.8.2** strengthens local media, stored project and generated-image download boundaries. The native workflows and model choices are unchanged.

**1.8.1** improves SwitchX jawline stability, Face Fix and H3 video quality. [Read the release notes](CHANGELOG.md) for model changes and upgrade guidance.

Choose Local or Cloud in Studio. Keep your local draft while you review the selected model, media and cost before submitting a paid job. Hosted models use your ComfyUI sign-in. [Shared Cloud](docs/DIRECTOR_COMFY_CLOUD.md) uses your connected Comfy Cloud workspace. [Compare models and limits](docs/STUDIO_CLOUD_ROUTES.md) or [install the update](INSTALL_STUDIO.md).

Zura Studio remains free to open and use normally, without a ComfyLink licence. The separate native ComfyLink After Effects plug-in is optional and is not bundled here. Existing [Relight](docs/RELIGHT_MODELS.md), [Director](docs/DIRECTOR_STUDIO.md), [Paintout](PAINTOUT.md), [alpha extraction](docs/LTX_ALPHA.md), [Ripple editing](docs/RIPPLE_STUDIO.md) and [painted image edits](docs/IMAGE_EDIT_AREA.md) remain available.

Earlier updates added complete camera-angle model setup, including MoGe 3, and checks gated-model access before large downloads. Choose a mode to see its missing files and extension guidance. Restart ComfyUI and refresh Studio after updating. See the [model setup notes](docs/STUDIO_1348_VALIDATION.md).

The [GitHub release](https://github.com/ZURAVFX/ComfyUI_zura_nodes/releases/latest) is available separately. Registry submission does not mean approval or immediate availability through Manager.

Paintout lives in **Studio > Video > Paintout / clean plate**. The standalone contest application is retired; its masks, layered clean-frame repairs, saved projects, model setup and SDR/HDR routes are already integrated. Existing Paintout links, commands and saved launcher nodes still open the integrated workspace. Disable an earlier standalone Zura Paintout installation to avoid duplicate nodes and routes. See the [consolidation notes](docs/PAINTOUT_CONSOLIDATION.md).

Read the [testing notes](PAINTOUT_STUDIO_TESTING.md), [model setup](docs/paintout-studio/MODEL_DOWNLOADS.md) and [manual checks](docs/paintout-studio/MANUAL_TESTING.md). Representative shot quality and a fresh-machine installation still need feedback. Version changes are recorded in the [changelog](CHANGELOG.md).

## Workflows

Open **Browse Templates > Zura Nodes**. Templates are grouped as Audio, Video, Image, Utility and Reference. The [template catalogue](TEMPLATES.md) lists each example and its setup requirements.

Examples include Wan character replacement, H3 camera changes, LTX paintout, LongCat dialogue editing, Qwen voice design, Gemma prompt enhancement and the original SAM3/H3 reference workflows. Their layouts and model selections remain editable.

Examples use placeholder media. Personal reference images, videos, voice recordings and model weights are not bundled.

## Guides

| Task | Guide |
| --- | --- |
| Install and select model files | [Installation](INSTALL_STUDIO.md) |
| Use the guided interface and Graph view | [Zura Studio](ARTIST_STUDIO.md) |
| Use an optional After Effects session | [ComfyLink Studio](docs/COMFYLINK_STUDIO.md) |
| Direct LTX or H3 with a shared timeline | [Director](docs/DIRECTOR_STUDIO.md) |
| Use standalone nodes and Wan continuation | [Node and workflow guide](docs/NODE_GUIDE.md) |
| Mask, remove objects and create clean plates | [Paintout](PAINTOUT.md) |
| Replace words in audio or video | [Dialogue editing](DIALOGUE_EDITING.md) |
| Clone a voice or generate speech | [LongCat](LONGCAT.md) |
| Design a voice with Qwen | [Voice design](VOICE_DESIGN.md) |
| Set up H3 attention options | [H3 speed comparisons](H3_SPEED.md) |
| Find detailed technical and historical notes | [Documentation index](docs/README.md) |

## Updates and development

Install available updates through ComfyUI Manager, or update your Git checkout, then restart ComfyUI and refresh the browser. Registry publication makes an update discoverable; users control when it is installed.

See [contributing and checks](CONTRIBUTING.md) for the repository layout and local validation, and [releasing](RELEASING.md) for GitHub-to-Registry publishing.

## Licence

Original Zura code is **AGPL-3.0-only**. The ComfyLink adapter includes MIT-licensed files with their original notices; see [the adapter guide](docs/COMFYLINK.md) and [MIT licence](comfylink/MIT-LICENSE.txt). See [LICENSE](LICENSE), [third-party notices](THIRD_PARTY_NOTICES.md) and the bundled licences for upstream components. Model weights retain their own licences.


### Local media and model storage

Paintout reads files from the configured ComfyUI input, output and temp
directories. On Windows, the Studio's native file picker can also approve a
specific external clip, still, or frame-sequence folder. External selections
last for the current ComfyUI process; reselect them after restarting. If you
are connecting from another computer, upload the media through Studio or use
ComfyUI input rather than typing absolute paths on the server.

Configure shared model folders from the ComfyUI workstation. Separate stems
uses the fixed FV4 checkpoint inside the configured ComfyUI models directory
and writes its WAV tracks inside the configured output directory. Use a
regular file for the checkpoint rather than a link out of its folder.
