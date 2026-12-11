# Image Studio

Open Zura Studio and choose **Image** or **Video**. Switching workspaces keeps
the current video shot and image prompt. Studio opens directly in Video.

Use the header Light mode / Dark mode toggle to change appearance. The choice is saved in this browser and shared across the Studio workspaces.

In the header **Settings → OpenAI image API**, save your project key and enable
GPT Image 2.6 to show **Flare** and **Sunburst**. The model names are marked
**API key**. These models use your OpenAI project credits and send prompts and
references to OpenAI. The same toggle applies to image creation and editing,
panoramas, frame edits and video starting images. Studio shares the existing
OpenAI node's key store. On Windows, you can remember the key using Windows
credential protection. The toggle applies to the running, loopback-only
ComfyUI session. Removing the key or disabling the toggle hides both models.

For images, choose a model and use Auto sizing to keep Image 1 dimensions. For an explicit size, choose a shape, use the megapixel slider (up to 8.5 MP), or enter width and height (256–8192 pixels per side in increments of 16). This is a UI sizing range, not a guarantee that every model or GPU supports every size. Swap exchanges the dimensions. Sizes above the tested 1 MP range display a memory notice; they are not guaranteed to fit every 16 GB setup. Dimensions are saved with the prompt and restored by Reuse prompt. Write a prompt, then select **Generate
image**. Results save in `ComfyUI/output/zura_images`. Download opens the saved
PNG; Reuse prompt restores its model, shape, prompt and seed. More → New prompt clears
only the image prompt. The last 30 result links and an active run are remembered
in this browser. The PNG files remain on disk even if browser storage is cleared.

Local generation uses native ComfyUI nodes and its existing queue, model cache and
memory offloading. No extra inference service, repeated VRAM purge, paid API or
background model download is involved. Cancel targets the image job, leaving
other ComfyUI jobs alone. Requires current ComfyUI with Flux 3 and targeted
interruption support (qualified against 0.41.3).

Choose **Custom** for exact delivered pixels. For an edit, choose **Exact
width and height** under **Output size**. Studio fits the result to that
raster after generation. **Original resolution** preserves the source size
while the megapixel slider sets working detail. Panorama generation keeps a
2:1 aspect ratio.

## Optional website sessions

Local models and official API-key models do not need this step. Browser
connections are available only when you open ComfyUI on the same machine.
Zura Nodes does not install a session library when you click Connect. An
existing prepared client is reused. For a new client, use the same major and
minor Python version as ComfyUI and create a virtual environment in the
appropriate location below. This setup is separate from ComfyUI's Python
environment.

- On Windows, the base folder is %LOCALAPPDATA%/ZuraNodes/runtimes; on macOS
  and Linux it is ~/.local/share/ZuraNodes/runtimes.
- For Gemini, use the folder gemini-webapi-2.1.1-pyXY and install
  gemini-webapi==2.1.1 in its virtual environment.
- For ChatGPT, use the folder g4f-91d9c821-pyXY. This is an optional third-party
  client, not the official OpenAI API. Install the pinned source and
  dependencies in that environment with the included
  browser-session-chatgpt-requirements.txt file.
- XY is the Python version without the dot, for example 312 for Python 3.12.
  Use the new environment's Python, not ComfyUI's Python, to install the
  requirements with pip. After a successful install, create an empty
  .zura-ready file next to its pyvenv.cfg and reconnect in Studio.

## Image editing controls

Choose **Edit image**. The first input becomes **Main image** and appears in the canvas. Click that attachment to replace it, or its × to remove it. **References** opens the separate appearance references. Removing the main image never promotes a reference into its place. Image 1 always means the main image.

Model, resolution and Settings sit together below the prompt. **Compare** switches to the Image 1 / result slider after a result is available. **View main image** returns to the editable plate. Scroll to zoom and drag to inspect it. The canvas header keeps History, Compare and More together.

## Qualified recipes

All three completed and were visually checked at 1024 × 1024 on an RTX 4080
16 GB, with 64 GB system RAM, on 19 October 2026. These are single-run smoke
tests, not universal timing or VRAM guarantees. Loading/offloading, other apps,
prompt length and image shape affect speed. Preset shapes use approximately
the same pixel budget. Custom dimensions up to 2048 per side are available; these larger sizes have not been performance-qualified. Batch outputs are not exposed.

| Model | Installed recipe | Steps | Observed execution time |
| --- | --- | --- | --- |
| Flux 3 Klein | INT8 convrot; Qwen3-VL 4B INT8; Flux 2 VAE | 16 | 7.3 s |
| Flux 2 Klein 4B | FP8; Qwen3 4B; Flux 2 VAE | 4 | 5.1 s |
| Z-Image Turbo | BF16; Qwen3 4B; AE VAE; AuraFlow shift 3 | 9 | 40.0 s |

All use Euler/simple, CFG 1, one image. Drag PNG, JPEG or WebP files onto the reference strip beside the prompt, or
select Reference images. You can also paste a copied image with Ctrl+V (Cmd+V on macOS) anywhere inside the Image workspace, including while the prompt is focused. Normal text pasting is unchanged. Flux 3 Klein supports up to 10 references; Flux 2 Klein
supports 4. Z-Image Turbo remains text-only. Switching to an incompatible model
retains the references and blocks generation until the mismatch is resolved.
Thumbnails are numbered in conditioning order, with remove and move-earlier
controls. Refer to Image 1, Image 2, etc. in the prompt. Reuse prompt restores
the references as well as the original dimensions and seed.

Reference images use native LoadImage / ReferenceMultiLatent nodes, with each
reference capped at 1 MP and a combined 2 MP preparation budget. Above two
references, the UI discloses this resize. The originals remain unchanged.
Two-reference Flux 3 and four-reference Flux 2 edits were rendered and visually
checked at 768 × 512: red upholstery replaced the teal upholstery in the supplied
train views. Ten-reference Flux 3 performance has not been qualified.

More → Clear history empties the image gallery and saves that choice across reloads.
It does not delete output files or reference uploads. Undo clear restores the
previous gallery during the current session. A run already in progress can
still add its new result after the history is cleared.

Reference limits follow the [Flux 3 model card](https://huggingface.co/black-forest-labs/flux-3-image-klein)
and [BFL's Klein guide](https://help.bfl.ai/articles/7592221790-how-do-i-generate-quickly-with-flux-2-klein).

Model readiness is checked against ComfyUI's actual node and filename catalogue.
Missing models stay disabled with the missing files and official setup link
under **Models & setup**. No account or licence is accepted automatically.

Sources:
- [Flux 3 Klein Comfy weights](https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy)
- [Flux 2 Klein 4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B)
- [Z-Image Turbo Comfy weights](https://huggingface.co/Comfy-Org/z_image_turbo)

## Video workspace

Approved video recipes are unchanged. The existing primary stage action now
sits beside the persistent prompt. Frame prompt and Motion prompt remain
separate. Model, quality and audio controls live under **Generation settings**.
Open **Trim footage** for the existing draggable timeline and precision fields.
The composer remains below the preview instead of scrolling with the gallery.

Native Graph view remains available for both images and videos.

## Validation limits

Native recipe and DOM interaction tests pass. The current changes still need a
live visual check in the installed Comfy Desktop window at the user's display
size before this overhaul is treated as visually approved.
