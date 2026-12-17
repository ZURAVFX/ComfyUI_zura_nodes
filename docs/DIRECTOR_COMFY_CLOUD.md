# Director cloud rendering

Open **Video → Director**, choose H3 or LTX 2.5, then choose **Cloud**. Studio keeps the model, timeline and prompt. Use **Full timeline** when your shot contains timed cues. **Check deployment** runs the local checks without sending your shot.

Compatible prompts and full-strength endpoint stills open **Hosted H3** or **Hosted LTX 2.5** directly. You can still choose **Full timeline**. When a duration falls between supported lengths, Studio offers the nearest supported time it can use. For example, a 49-frame LTX shot at 24 fps can use **Use 2s hosted**. Accepting changes the timeline to 48 frames. If a last-frame still needs to move, Studio asks first. The provider can return an additional frame.

Keep **Full timeline** for exact timing, original video, sound, timed directions or custom strengths. The local check reads only the source files and uses the canonical worker recipe. It does not require a second installation of the worker's models on your computer. Local generation and opening the graph on a local ComfyUI still depend on local nodes.

- [Studio cloud routes](STUDIO_CLOUD_ROUTES.md) explains when to use a hosted model.
- [Set up a private Director worker](DEPLOY_DIRECTOR.md) covers the Comfy Build, nodes, model files and costs.
- The [build generator](https://github.com/ZURAVFX/ComfyUI_zura_nodes/blob/main/tools/deploy/director/prepare.py) and [export test](https://github.com/ZURAVFX/ComfyUI_zura_nodes/blob/main/tools/deploy/director/check-export.json) are in the GitHub source checkout.

For ordinary hosted shots, sign in through ComfyUI. A private worker needs its own server-side configuration. Never paste an API key into a prompt, workflow or support request.
