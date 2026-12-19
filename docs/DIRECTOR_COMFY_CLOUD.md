# Director on shared Comfy Cloud

Choose **Video → Director → Cloud → Shared timeline**. Select MiniMax H3 or LTX 2.5 and choose **Review timeline**. Check the prompt, frame ranges, files, sampling and precision. **Upload and spend credits** starts one job. Cancel returns to the shot. For compatible prompts or endpoint images, the Cloud menu also offers a hosted model.

Shared timeline runs a graph on the existing Comfy Cloud subscription. It creates no private deployment and has no ongoing worker or deployment storage charge. Each job uses credits. The final charge depends on execution time. Review [Comfy Cloud usage](https://docs.comfy.org/development/deploy/cloud-usage) for plan limits. The optional **Private worker** choice has different charges, including storage even while stopped.

## Connect once

Use a local ComfyUI address on this computer. Shared timeline uses the Comfy CLI account on the machine running ComfyUI. This can differ from the account signed into the browser. Use the same workspace for the CLI and the credits you intend to spend. Check it with `comfy cloud status`. The normal hosted model option uses the browser's Comfy sign-in.

If your ComfyUI environment already contains comfy-cli 1.30, use `comfy cloud login` there. To isolate the CLI from ComfyUI dependencies, run the following in PowerShell from the ComfyUI directory when its environment is named .venv.

~~~powershell
python -m venv .venv/zura-cloud
& ./.venv/zura-cloud/Scripts/python.exe -m pip install comfy-cli==1.30.0
& ./.venv/zura-cloud/Scripts/comfy.exe cloud login
& ./.venv/zura-cloud/Scripts/comfy.exe cloud status
~~~

For a different CLI environment, set ZURA_COMFY_CLI_PYTHON to the absolute path of its Python executable and restart ComfyUI. A dedicated server-side COMFY_CLOUD_API_KEY takes precedence. Keep secrets out of prompts, screenshots, workflows and browser storage.

## What runs where

- The computer prepares cues, validates the graph and checks the shared catalogue. H3 uses the MiniMax H3 Director extension locally to plan the shot. Neither engine loads local diffusion weights for shared rendering.
- Review prepares local copies. Only after approval does Studio upload the workflow, prompt and required files. Some source files go in full even when a smaller range is used. Cloud inputs and results may remain in your Comfy workspace.
- Studio keeps the native 24 fps sampling clock and applies the timeline delivery settings. It preserves guide placement, including source locks and sound trims that the recipe supports. Guidance affects generation and cannot guarantee identical pixels. Review any unsupported shot warning before changing the shot.
- The returned ProRes file is downloaded to the ComfyUI output directory. For a supplied soundtrack Studio restores the locally mixed PCM track. Keep the computer and original inputs available during the job.
- Studio stores a receipt before submission. If disconnected, reopen Director to resume tracking. Check Cloud history before another submission when the result is uncertain. You can cancel a queued job in Studio. For a running shared job, use Comfy Cloud's controls for that job. Studio will not interrupt the whole workspace.
- With **Local** selected in First & Last Frame, compatible H3 and LTX SDR shots offer **Open in Shared Director**. The stills become timeline guides. Director uses its own recipe. A previous Director draft can be recovered in History.

## Speed and precision

| Engine | Standard | Optional |
|---|---|---|
| H3 | Turbo LoRA with 8 steps | Turning Turbo off removes that adapter and uses the native 20-step schedule. Shared rendering can also use an FP16 video VAE. The main model remains INT8. |
| LTX 2.5 | Distilled INT8 transformer and text encoder | BF16 loads the distilled transformer and text encoder at higher precision. Distillation is part of this model. There is no separate speed LoRA to disable. |

Use the standard settings to compare with the default local graph. Higher precision can require more memory, time and credits. Studio checks the shared catalogue and does not assume any particular GPU capacity.

[Private worker setup](DEPLOY_DIRECTOR.md) · [Other cloud routes](STUDIO_CLOUD_ROUTES.md)
