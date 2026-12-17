# Director cloud rendering

Open **Video → Director**, choose H3 or LTX 2.5, then choose **Cloud**. Studio keeps the model, timeline and prompt. Use **Full timeline** when your shot contains timed cues. **Check deployment** runs the local checks without sending your shot.

- [Studio cloud routes](STUDIO_CLOUD_ROUTES.md) explains when to use a hosted model.
- [Set up a private Director worker](DEPLOY_DIRECTOR.md) covers the Comfy Build, nodes, model files and costs.
- The [build generator](https://github.com/ZURAVFX/ComfyUI_zura_nodes/blob/main/tools/deploy/director/prepare.py) and [export test](https://github.com/ZURAVFX/ComfyUI_zura_nodes/blob/main/tools/deploy/director/check-export.json) are in the GitHub source checkout.

For ordinary hosted shots, sign in through ComfyUI. A private worker needs its own server-side configuration. Never paste an API key into a prompt, workflow or support request.
