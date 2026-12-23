# Director worker for Comfy Deploy

Director can submit the same native H3 or LTX sampling graph to a matching private worker. This is separate from the hosted model endpoints in Comfy Credits. The worker needs both the timeline extension for the selected engine and the Studio code that resolves uploaded files inside cue data. Identical inputs and graph settings cannot guarantee identical pixels across GPU types.

## Prepare and check a candidate locally

From the Zura Nodes checkout, choose a **new directory outside ComfyUI**. The generator refuses to overwrite an existing directory. These commands need no account and send no media.

```sh
python tools/deploy/director/prepare.py ../director-candidate --engine both --h3-vae kijai
comfy build validate ../director-candidate/comfy-build.yaml
```

Use a Comfy CLI that includes Build. The local checks used 1.30.0. Select one of the following profiles to match the intended backend.

| Profile | Flags | Weights |
|---|---|---|
| Both engines, installed Kijai INT8 decoder | `--engine both --h3-vae kijai` | 11 files, 104.34 GB |
| H3 only | `--engine h3 --h3-vae kijai` | 7 files |
| LTX 2.5 only | `--engine ltx` | 4 files, 38.69 GB |

Use `--h3-vae comfy-org` only when the source graph uses the Comfy-Org INT8 decoder. The two INT8 files have the same filename and different hashes. The Kijai file is 3,171,670,912 bytes. The Comfy-Org file is 2,811,065,184 bytes. Neither option selects an FP16 decoder. The reported sizes cover model bytes only.

The generated folder contains a Comfy Build spec, a minimal custom node pack, a receipt with source hashes, an unverified inventory template and a four-frame export check. The pack registers only `ZuraDirectorTimelineAssets` and `ZuraSaveProRes4444`. It includes no API routes, local media, credentials or model binaries. Run the generator again in a fresh folder after any worker code change.

## What the worker needs

The spec pins ComfyUI v0.49.1, KJNodes 1.4.4 for indexed frame selection and VideoHelperSuite 1.7.9 for video decoding. H3 adds minimaxh3-director 1.0.1, FL2VA, Ref2VA and their matching adapters. LTX adds WhatDreamsCost-ComfyUI 2.0.5 for LTXDirector and LTXDirectorGuide. The installed core supplies the LTX audio, conditioning and sampler nodes. The worker needs FFmpeg on PATH with ProRes 4444 and H.264 encoding. The deployment image and model access must be checked on the actual worker.

On this workstation, the KJNodes checkout has an unrelated local change to model optimisation. The generated spec uses its upstream commit. The required indexed image selector resides in a separate file. ComfyUI warns about a VideoHelperSuite interaction with Unbatch. The Director graph does not use Unbatch.

## Before any upload or billable test

1. Confirm model permissions, including the [LTX 2.5 access gate](https://huggingface.co/Lightricks/LTX-2.5), the actual MiniMax regional and usage terms, adapter licences and written approval for the intended cloud scope. A model hash verifies identity only. If the builder cannot resolve a gated model, stop and arrange authorised access to that exact revision. Keep tokens out of the build.
2. Review the generated node pack and price with the owner before authorising any build upload or deployment. The built-in **Deploy to Comfy API** action can inventory a graph. A snapshot alone omits the model files. The [Comfy deployment guide](https://docs.comfy.org/development/serverless/overview) covers Build versions and workers. Storage can incur charges until the deployment is deleted, including time when its workers are stopped.
3. After approval, release the verified candidate for Linux/NVIDIA. Check the actual release logs and model hashes. Verify the worker loads all required classes, including both Studio nodes. The synthetic `check-export.json` runs FFmpeg without model inference. On a hosted worker it can still incur GPU charges. Inspect both the four-frame ProRes MOV and the H.264 preview.
4. Test with synthetic image, video, direction and sound cues. Check placement at the first, intermediate and last frames, exact output length and rate, audio synchronisation and an interrupted submission. Repeat for each selected engine. A successful codec check alone cannot qualify an engine.
5. Store an operator-verified inventory outside the checkout. Start from `inventory.template.json`, replace the empty endpoint with the exact HTTPS deployment origin, and retain only classes and model filenames actually verified against this release. Check every retained `modelSha256` value. Record the actual deployment settings in `computeConfig` using `min: 0`, `max: 1` and `keepWarmSeconds: 60` for a one-minute cooldown. Studio accepts a verified cooldown from 30 to 120 seconds. Changing a file does not change the actual cloud workers. Update the inventory if you change the deployment. Set `prores` and `verified` to true only after the corresponding checks pass. The template starts with both false. Repeat the checks when the release changes.
6. Configure the local ComfyUI service using `COMFY_CLOUD_DEPLOYMENT_URL`, `COMFY_CLOUD_API_KEY` from its private secret store, and `ZURA_DIRECTOR_WORKER_INVENTORY` as the absolute path to that verified inventory. Do not include the key in a workflow, receipt or chat. Review the shot-specific upload and charge terms before submission.

## Check a saved build without starting a worker

Run this from the GitHub source checkout using the Python environment that contains Comfy CLI. The checker uses the CLI's signed-in workspace. It only reads Build releases and deployment records. It never starts a worker, submits a job or uploads the candidate.

```sh
python tools/deploy/director/check_worker.py ../director-candidate --linked ../original-build
```

Use the candidate directory generated by `prepare.py`. For `--linked`, select the folder containing the synced `comfy-build.yaml` from the original upload. If the same folder contains both, omit `--linked`. The synced spec records the worker digest and the cloud blob ID. A downloaded build without that information cannot prove which worker was uploaded.

The checker compares the core version, model files, hashes, sources, pinned extensions and local worker package against the release. It checks the deployed release when there is one matching deployment and the newest release otherwise. If several deployments match, choose the intended one with `--deployment dep-...`. The list is limited to 100 entries. A stopped deployment may still incur storage charges.

With a ready endpoint and matching settings, add `--draft ../director-review.json` to create a new inventory for review. The checker refuses to overwrite an existing file. It also refuses when Comfy does not report all three scaling values. In that case, check the actual limits in the console and follow the manual inventory steps above.

The draft keeps both `verified` and `prores` false. Confirm node loading, model identity and the actual ProRes and preview outputs on the worker before enabling it. A read-only check cannot prove a remote render works. Recheck after changing a release or its scaling settings. Exit 0 means that the reported deployment settings match, 1 means that the worker is missing or mismatched, and 2 means that the check could not be completed.

## Route H3 and LTX to separate deployments

For one worker that supports both engines, use the shared settings in step 6. To keep the engines on separate workers, configure these pairs on the local ComfyUI service. Both use the same private `COMFY_CLOUD_API_KEY`.

| Director engine | Deployment origin | Absolute inventory path |
| --- | --- | --- |
| MiniMax H3 | `ZURA_DIRECTOR_H3_DEPLOYMENT_URL` | `ZURA_DIRECTOR_H3_WORKER_INVENTORY` |
| LTX 2.5 | `ZURA_DIRECTOR_LTX_DEPLOYMENT_URL` | `ZURA_DIRECTOR_LTX_WORKER_INVENTORY` |

Restart ComfyUI after setting the variables. Switching engines in Director then selects the matching worker automatically. Each engine uses the shared settings only when both of its overrides are absent. An incomplete pair blocks that engine. With both pairs configured, the shared settings are optional.

Each inventory must match its own endpoint, models, nodes and scaling limits. Separate deployments can each incur storage charges even when stopped. Changing the destination requires a fresh review before upload. Existing jobs can only be checked or cancelled while their original endpoint remains configured.

## Verification and limits

The H3 (Kijai VAE) and LTX single-engine profiles each ran on a temporary private Comfy deployment. Both passed the four-frame export check and rendered a synthetic 512 × 288 timeline with image, motion and audio cues. Each ProRes 4444 master contained 101 frames at 24 fps. The one-second audio cue started at frame 24.

The combined profiles were checked offline only. The test deployments do not provide a permanent service. Verify your own deployment and maintain its inventory whenever the worker or model files change.
