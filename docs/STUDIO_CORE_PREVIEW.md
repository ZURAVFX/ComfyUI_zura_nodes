# Studio Core preview

Start an **isolated** ComfyUI host with this checkout as its only Zura Nodes
extension. Visit `/?zura=core` on that host. No installer, schema migration or
Registry publication is required. The default Studio entry and existing graph
node IDs remain available. Do not copy a user's input, private sessions,
settings or API keys into the test host. Switching profiles is not a separate
server or credential boundary.

## Scope

- Core shows Flux 3 Klein, GPT Image 2.6 Flare / Sunburst, Gemini, H3 Director,
  Add, Remove and Replace. Existing image nodes build the actual graph. A
  source changes create to edit; mark the pixels to change with the brush.
  Blend edge softens only inside the mask, measured in source pixels (0–64).
  At 0 the brush has its original boundary; no blend can spill outside it.
  This first editing path uses one SDR still and an optional mask, not an
  EXR, layered, alpha-preserving or multiple-reference editor.
- The original raster is retained for the final local composite. Flux works
  near 1 MP on large sources. Gemini prompts request at most 2048 px per edge.
  The Gemini and Flux paths use the brush for local compositing; the GPT path
  additionally sends a provider edit mask. All provider modes send the full
  source when rendering, not just painted pixels.
- A draft can be inspected without an account. Graph inspection writes newly
  selected source and brush PNGs to the local input directory, never a prompt.
  On a frontend without tracked tabs, start from a blank workflow. Running an
  exported graph manually in ComfyUI is separate from the Core confirmation
  and can incur provider costs.
- Core queues image jobs only on an explicit Generate/Edit action and requires
  an additional confirmation for provider jobs. Lost replies retain only
  correlation IDs. Check queue, history and provider state before clearing
  tracking. Clearing tracking does not cancel an existing job.
- The Flux setup panel distinguishes absent files from unexpected sizes. It
  does not verify identical-size files cryptographically. A different-size
  file blocks download and execution. Use a separate test folder for pinned
  files instead of replacing a working local model.
- Video adapts the current timeline and plate editors, not new inference
  engines. Core Director is local H3. Remove is the refined LTX route. Use
  Core modes to return. Existing workflow projects must not be converted in
  place. Video and image setup share node ownership guidance.

## Set up on a new computer

Pick a mode before importing media. The same checklist separates the ComfyUI
and third-party node requirements, model files and paths, and account status.
For a video mode, open its editor after checking the baseline. Use Check setup
inside the editor to return to the checklist without leaving your current draft.

1. Read the named requirements. Open ComfyUI Manager yourself, search for the
   exact pack, and review the source. Do not install flagged or unapproved
   releases. If no compatible approved version appears, that mode is blocked.
   There is no generic automatic custom-node installer.
2. Review the chosen package, licences and bytes still needed. Connect only
   where the publisher gates access. Signing in or accepting terms does not
   start a transfer. Use **Review download** and confirm it separately, or
   download a pinned file in your browser and choose **Import completed file**.
   Imports/downloads check pinned size and SHA-256 before publishing. Setup
   will not move, overwrite or assume a different-size existing file is usable.
3. You can reconnect to a download after refreshing the page; jobs started
   in this panel can be cancelled there. Studio keeps completed files but
   does not resume inside a cancelled/incomplete file. The Paintout downloader
   can resume a saved partial file if its source supports byte ranges.
4. If you installed new Python nodes, save workflows and restart ComfyUI
   after jobs finish; then choose **Check again**. Video also needs FFmpeg
   and ffprobe on the server. The editor rechecks the actual graph once
   footage, engine and timeline options are selected; the baseline check
   does not qualify every optional branch or establish GPU compatibility.

## Verification before any release

Run `node --test tests/test_studio_core_profile.mjs tests/test_studio_core_setup.mjs tests/test_studio_core_requirements.mjs tests/test_studio_core_video.mjs tests/test_director_recipes.mjs tests/test_ripple_studio_recipes.mjs tests/test_studio_graph_recovery.mjs`.
Set `STUDIO_TEST_CLEAN_PORT` to a disposable local ComfyUI port to also check real
node schemas. Those opt-in schema checks read only /object_info. Regenerate the
manifest with `node tools/studio-ui/build-manifest.mjs` after web changes.

Use a fresh browser profile. Verify first run, upload a synthetic still, paint a
small area and open its graph. Confirm the original workflow tab survives,
the source and brush are correctly connected, no prompt is queued, and
missing credentials prevent running. Switch between all four video routes.
Before declaring readiness, test a real signed-in provider job per model with
explicit consent, a clean gated model install and rollback, and GPU runs for
Flux, Add, Remove, Replace and Director. For Director verify the **rendered**
opening/closing image identity, midpoints, cuts, audio and trims on a second
workstation. Passing a graph-order test does not prove a model follows it.
