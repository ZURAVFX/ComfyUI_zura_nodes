# Private workers for Add, Remove and Replace

Use a private Plate worker when a shot needs Studio’s own guide processing or adapter weights. Studio prepares the selected frames, masks and edited references locally. The worker receives the sampling workflow, prompt, settings and the prepared pixels. These pixels can contain the entire visible shot. Studio retains the original soundtrack and composites the returned ProRes 4444 clip locally.

| Worker profile | Supported SDR workflows | Pinned model files | Model storage |
|---|---|---:|---:|
| `ltx` | LTX 2.5 first-frame Add and Replace, targeted Remove with clean frames, full clean plate | 7 | 40.00 GB |
| `h3` | H3 timed Add and Replace, masked Add and Replace | 9 | 73.04 GB |
| `both` | All of the above | 16 | 113.04 GB |

H3 workers use LightX2V Turbo at 10 steps. Rebuild the H3 or combined worker and verify its new inventory before accepting H3 jobs. The previous inventory is incompatible. LTX-only workers are unchanged.

The figures count model bytes only. Compute and storage may both incur charges.

The H3 and LTX single-engine profiles each passed a four-frame export check and rendered synthetic 320 × 192 plates on temporary private Comfy deployments. H3 ran timed replacement with two edits, masked Add and masked Replace over 22 frames each. LTX used a first-frame edit, targeted removal and full clean plate over 17 frames each. The combined profile was checked offline only. These tests do not provide a permanent endpoint or verify your deployment.

For tracking, use the master delivered by Studio. The native worker export can round 24000/1001 to 23.976 fps. Studio uses the source clock when it writes the master and preview.

## Prepare a local candidate

Run from the [source checkout](https://github.com/ZURAVFX/ComfyUI_zura_nodes) with a new destination outside ComfyUI. Use a Python environment with Comfy CLI and Build support. CLI 1.20.0 validated the local specs.

```sh
python tools/deploy/plate/prepare.py ../plate-candidate --engine both
comfy build validate ../plate-candidate/comfy-build.yaml
```

The generator uses the model records shipped with Studio and Paintout. It writes the build specification, a minimal local custom node pack, file hashes, an export check and a disabled inventory template. These commands do not sign in, transfer models, upload media, provision a deployment or run a job.

The candidate pins ComfyUI v0.49.3. LTX uses pinned ComfyUI-LTXVideo and KJNodes revisions. H3 uses a pinned ComfyUI-WepeNerd revision. The custom pack registers only the guide reader, LTX guide memory control and H3 timed edit adapter needed for the chosen engines. The pack excludes Studio routes, project storage, credentials, UI files, installers and model binaries.

## Verify the actual deployment

1. Review the model sources, licence terms, gated model access and costs before authorising any upload, release or deployment. Keep secrets out of build files. Check storage costs even when compute has scaled down.
2. After an authorised deployment, compare the live release, worker digest, model hashes, endpoint and compute settings with the local candidate. The read-only checker below uses the signed-in workspace. It can write a disabled draft when the checks pass. If the synced build is in the candidate folder, omit `--linked`.

   ```sh
   python tools/deploy/director/check_worker.py ../plate-candidate --plate --linked ../synced-plate-build --deployment dep-EXAMPLE --draft ../plate-review.json
   ```

3. Verify the installed classes and hashes on the worker. Confirm native `SaveVideo` supports ProRes MOV with 4:4:4 colour. Run `check-export.json` only after authorising compute charges. Verify the returned four-frame MOV. Also test synthetic source footage, a mask, timed edited frames, fractional frame rates, local audio restoration and interruption recovery for each intended workflow. Confirm the worker accepts the reviewed `.zplate` guide parts and preserves their filenames. A codec check alone cannot establish this.
4. Keep the inventory outside the checkout. Record the actual HTTPS deployment origin, loaded classes, model names and SHA-256 values, and the provider’s real scaling settings. Studio requires zero minimum workers, one maximum and an idle timeout of 30 to 120 seconds. Editing the inventory does not change the deployment. Set `prores` and `verified` to true only after the corresponding checks pass. Recheck after any worker change.

## Connect Studio

Set the following environment variables for the local ComfyUI service. Supply `COMFY_CLOUD_API_KEY` privately to the service. The browser does not need the key.

| Engine | HTTPS deployment origin | Absolute verified inventory path |
|---|---|---|
| H3 | `ZURA_PLATE_H3_DEPLOYMENT_URL` | `ZURA_PLATE_H3_WORKER_INVENTORY` |
| LTX | `ZURA_PLATE_LTX_DEPLOYMENT_URL` | `ZURA_PLATE_LTX_WORKER_INVENTORY` |

For a combined worker, set both pairs to the same deployment and inventory. Restart ComfyUI after configuring the service. Studio checks the selected recipe against the operator’s inventory before processing media. Review the destination, range and upload size before approving the render. Keep the selected source files, masks and edited frames unchanged until final delivery. If delivery is interrupted, recover the original job before considering another submission.
