# Third-party notices

Zura Nodes' original code is licensed under AGPL-3.0-only. Copyright (c) 2026 ZURAVFX.

## KJNodes BlockifyMask

The `_blockify_internal` implementation in `mask_performer.py` is adapted from
the BlockifyMask implementation in [ComfyUI-KJNodes](https://github.com/kijai/ComfyUI-KJNodes),
by kijai and contributors. Reference source: `nodes/mask_nodes.py`, commit
`996b010ae4613ae0743121ace5975830dcf8e6af`.

The adaptation runs a bounding-box block grid on CPU, removes the upstream node
UI/device-selection wrapper, and integrates the result into Zura's performer
masking pipeline. This modified version is distributed as part of Zura Nodes
on 17 September 2026.

This component remains under GNU GPL version 3; its licence text is included in
`licenses/KJNodes-GPL-3.0.txt`. The combined work is distributed subject to the
GPLv3/AGPLv3 combination provisions in section 13 of those licences. No upstream
endorsement is implied.

## Runtime dependencies and model weights

- [Ultralytics](https://github.com/ultralytics/ultralytics) is a separately installed
  dependency under AGPL-3.0, with separate enterprise licensing available from
  its authors. Its package and model weights are not bundled here.
- [ComfyUI-WanAnimatePreprocess](https://github.com/kijai/ComfyUI-WanAnimatePreprocess)
  is a separately installed node pack used for pose and face conditioning.
- [ComfyUI](https://github.com/Comfy-Org/ComfyUI) provides the host, native video
  APIs and WanAnimateToVideo sampler conditioning.
- [rgthree-comfy](https://github.com/rgthree/rgthree-comfy) provides the Power Lora
  Loader used by the example workflow.

All downloaded model weights and third-party packages retain their respective
licences. No model weights or example source media are included in this release.

## LongCat speech runtime

[LongCat-AudioDiT](https://github.com/meituan-longcat/LongCat-AudioDiT) code and
[LongCat-AudioDiT-3.5B](https://huggingface.co/meituan-longcat/LongCat-AudioDiT-3.5B)
weights are provided separately by Meituan under MIT licences. They are downloaded
only by the explicit setup command; upstream notices are retained. Model dependencies
run in an isolated interpreter. This does not change the Zura Nodes licence.

## Qwen VoiceDesign

Qwen3-TTS source and the Qwen3-TTS-12Hz-1.7B-VoiceDesign weights are separately
installed under Apache-2.0. Neither is bundled in Zura Nodes. The explicit installer
pins qwen-tts 0.1.1 and model revision 5ecdb67327fd37bb2e042aab12ff7391903235d3.
Retain upstream notices when redistributing those separate components.
Sources: https://github.com/QwenLM/Qwen3-TTS and
https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign
The existing Zura Nodes licence is unchanged.

## Artist Studio

The character-replacement sequence is inspired by [Genjustsu Open Source Workflow](https://github.com/sirioberati/Genjustsu-Open-Source-Workflow) and uses ComfyUI native inference nodes. Artist Studio orchestration and Zura data adapters are distributed as part of Zura Nodes under its existing licence. ComfyUI-LTXVideo, ComfyUI-KJNodes, WanAnimatePreprocess, controlnet_aux and MelBandRoFormer remain separately installed dependencies. Native workflows and model weights retain their upstream terms; weights, source media and credentials are not bundled.

## Optional speech and graph layout

Wan's native reference-speech route uses separately installed
[InfiniteTalk](https://github.com/MeiGen-AI/InfiniteTalk), Wan 2.1 I2V, Lightx2v
and Tencent wav2vec2 weights through
[ComfyUI-WanVideoWrapper](https://github.com/kijai/ComfyUI-WanVideoWrapper).
Native face preprocessing uses
[WanAnimatePreprocess](https://github.com/kijai/ComfyUI-WanAnimatePreprocess),
with KJNodes and VideoHelperSuite for resizing and video export. None of their
source code or weights is bundled by this addition. The explicit
`setup_wan_speech.py` command pins and verifies separately downloaded model
files; each upstream component retains its own terms and notices.

The separately downloaded [MuseTalk 1.5](https://github.com/TMElyralab/MuseTalk)
weights and published latent/audio interface are used for local mouth animation.
MuseTalk code and models are offered under MIT; its SD VAE and Whisper dependencies
retain their own upstream terms. No speech weights or private media are bundled.

The isolated LatentSync inference components are copied from
[ByteDance LatentSync](https://github.com/bytedance/LatentSync), revision
`a229c3948406bc2cf6eaf4873e662e70c6a04746`, under Apache-2.0. The audio encoder
and mel transforms derive from OpenAI Whisper under MIT. Original notices,
licences and modifications are recorded in `artist_studio/latentsync_vendor`.
The optional setup separately downloads the published LatentSync 1.6 checkpoint,
pinned to revision `c42c7e6c8e9c213626389fa7d9a3c444b8536353`.
No InsightFace model or new face detector is used by the shipped adapter;
it uses the existing native WanAnimatePreprocess landmarks.

The unmodified elkjs 0.12.0 layout distribution is included at
`web/vendor/elk.bundled.js` under Eclipse Public License 2.0. Its licence is
retained in `web/vendor/ELK-LICENSE.md`. Corresponding source is available at
https://github.com/kieler/elkjs/tree/v0.12.0 . Zura graph code calls ELK only to
calculate layout; native ComfyUI creates and serialises the workflow objects.

## H3 delivery enhancement

The optional **Enhanced 1080p** delivery uses Philip Hofmann's
[2xNomosUni ESRGAN multijpg model](https://github.com/Phhofm/models/releases/tag/2xNomosUni_esrgan_multijpg),
released under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Its weights are separately downloaded by the explicit setup command and are
not bundled. The model itself is unmodified. Zura uses the native ComfyUI
upscaler and Lanczos resize on each frame, with separately installed
[VideoHelperSuite](https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite)
for streaming. The resulting video is enhanced from a 720p H3 render.


## Studio UI components

- daisyUI 5.7.50, MIT, https://github.com/saadeghi/daisyui. Licence: licenses/daisyui-LICENSE.txt.
- Web Awesome 3.14.0, MIT, https://github.com/shoelace-style/webawesome. Licence: licenses/webawesome-LICENSE.md.
- Tailwind CSS 4.3.3, MIT; compiled component CSS only, no global reset.
- Web Awesome bundle transitive licence notices are retained in web/vendor/studio-components.js.LEGAL.txt.

Only the generated local CSS/JavaScript is needed at runtime. Rebuild using
`npm ci` and `npm run build` in tools/studio-ui. End users do not need Node.

Paintout Studio uses the packaged Lucide icons under the ISC licence. See `web/paintout_studio/assets/icons/Lucide-LICENSE.txt` and `PAINTOUT_THIRD_PARTY_NOTICES.md`.
# OpenJutsu experimental recipe

`artist_studio/graphs/OpenJutsu_Experimental.json` is adapted from
Comfy-Org/comfy-openjutsu, revision `70ec62df0eda7c58697ea3ac2050588513651583`,
under the MIT licence. Its licence is preserved in the adjacent
`OpenJutsu_LICENSE` file. The optional Akatz `h3_character_swap` runtime is a
separate GPL-3.0 dependency and is not vendored here. See
`docs/OPENJUTSU_EXPERIMENT.md` for pinned provenance and local test limitations.

## Optional browser image clients

The ChatGPT and Gemini adapters use separately installed website clients in an
isolated runtime. Their implementation is not bundled in this package:

- gpt4free, revision `91d9c82150b8d5032a0400591872cfc816cfa9af`,
  https://github.com/xtekky/gpt4free/tree/91d9c82150b8d5032a0400591872cfc816cfa9af.
- Gemini-API (`gemini-webapi` 2.1.1), https://github.com/HanaokaYuzu/Gemini-API.

Website accounts and provider terms apply. See `CHATGPT_IMAGE.md` and
`GEMINI_IMAGE.md` for connection scope and runtime details.

## Studio interface craft

The Studio polish follows the Unslop guidance by Damir Sokolovsky
([@heydamir](https://x.com/heydamir)), adapted for Zura Studio.
Guidance: https://github.com/heydamir/unslop, licensed under
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/).
The implementation retains Zura branding, the bundled Manrope typeface and
existing workflow controls.

## OCIO display preview

The display-only preview and its sRGB default are informed by
[AInVFX Paint a Plate](https://github.com/AInVFX/ainvfx-paintaplate),
licensed under Apache 2.0. Its licence is included in
`licenses/AInVFX-PaintAPlate-Apache-2.0.txt`. The preview uses OpenColorIO;
the display transform is not applied to source files or exported masters.

## Flux 3 prompt upsampling instructions

The unchanged text-to-image and image-editing prompt instructions in `web/flux3_prompt_upsampling.json` (shared by the browser and Python starting-frame recipes) are from [Black Forest Labs Flux 3](https://github.com/black-forest-labs/flux-3-image-klein/blob/bfc8889a4497f846416f253a3972a1941ac698b9/src/flux3/pup_prompts.json), copyright 2026 Black Forest Labs, Inc., licensed under Apache 2.0. The full licence is included in `licenses/flux3-prompts-LICENSE.txt`. Studio adapts the surrounding graph to its ordered source and reference images.

## MAGI-2

Copyright © 2026 SANDAI PTE. LIMITED. All rights reserved.

**MAGI-2 licence** · The [MAGI Model Community License](https://huggingface.co/sand-ai/MAGI-2/blob/main/LICENSE) applies to the optional MAGI-2 model, including its use restrictions, Annex 1, Section III on commercial use and Section V.2 on model training. Commercial use, including internal evaluation or training at a for-profit organisation, requires prior written authorisation from Sand AI. See [MAGI-2 setup and terms](MAGI2_LOCAL.md).

[Agreement](licenses/MAGI-2/LICENSE) · [Notice](licenses/MAGI-2/NOTICE)
