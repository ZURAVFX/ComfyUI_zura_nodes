# H3 rendering with Comfy Credits

Open Studio in a local ComfyUI window with partner nodes enabled. Choose **Local** for rendering on this machine. Choose **Comfy Credits** to use the signed-in Comfy account. Sign in from the render action or through **Setup**. The account dialogue belongs to ComfyUI. Studio keeps the current draft open.

## Director and First & Last Frame

Choose the model first. Director's **Cloud** option keeps H3 or LTX 2.5 selected. **Full timeline** uses a [private Director deployment](DEPLOY_DIRECTOR.md). Its local checks list cue positions, source media and required nodes. No files are uploaded until you approve the transfer and paid job.

For a prompt alone or compatible endpoint stills, choose the hosted model. H3 uses 24 fps and a duration of 5 to 15 seconds. Choose 480p or 720p. Billing depends on GPU time and the output duration can vary. LTX 2.5 offers Fast or Pro at the sizes and durations supported by the installed partner nodes. The price estimate uses the selected duration and the rate supplied by ComfyUI. Seed results may vary. First & Last Frame uses the hosted route directly for supported shots.

**Graph view** opens a separate editable workflow. Running a partner workflow directly in ComfyUI is a separate paid action.

## Viewport to Render

Choose MiniMax H3 and direct rendering. For a video, choose Flexible camera. Add the viewport and appearance references. Use Local for clay or depth control, locked frames, local LoRAs or enhancement. FFmpeg prepares the references and saves the returned media.

**Check price** opens a transfer confirmation. **Send and check price** sends the prompt and prepared references to Comfy Router. Review the estimate, generated and delivered sizes, duration and any published-rate fallback before approving the separate paid submission. Estimates are not spending caps. Shots under four seconds are generated at four seconds and trimmed. A ProRes conversion of a hosted clip does not restore lost source information.

## Recovery

If Studio shows **Recover video**, keep the same shot and Comfy account and select it. Studio retrieves the existing result and finishes the local export. This action cannot start another generation. An expired result or changed source may prevent recovery. Review usage before choosing to start a new paid shot.

The time and frame count in History come from the delivered file when available. A two-second LTX request at 24 fps may return 49 frames, including both endpoints. Check the delivered count before cutting the result into an exact frame range.

Keep ComfyUI running. An interrupted or cancelled request may still incur a charge. Check the queue, history and Comfy usage before clearing a pending receipt. Studio checks for an existing receipt without resending the paid request. If the account or project changes, review a fresh request.

## Verification status

The review build has passed local graph, sign-in UI, simulated submission and receipt recovery checks. Live account authentication, provider output, prices and billing still need an authorised test.
