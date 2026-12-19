# Zura · Gemini Image

1. Restart ComfyUI and add **Zura · Gemini Image** under **Zura/Image**.
2. Click **Sign in to Gemini**. Studio opens the default browser on the computer running ComfyUI. Finish signing in there and wait for **Connected**. Choose **Cancel connection** to stop checking.
3. Enter a prompt, optionally connect reference images and choose a requested size. Connect the image output to Preview Image or Save Image, then queue. Generation makes direct requests using your Gemini website session, with no browser window.

This optional website connector uses your Gemini website allowance. It requires a [prepared client](docs/IMAGE_STUDIO.md) and a supported default browser. Opening sign-in does not generate an image.

If the provider rejects the Studio connection, the Image workspace offers **Copy prompt** and **Import result**. Paste the prompt in the website tab and attach any references there. For an edit, **Save main image** downloads your current input. Drop a full-frame result with the same aspect ratio into the return panel to add it as a layer. Studio applies the active selection locally. Importing a result does not set your connection status to Connected.

Supported browser connections

Studio checks the operating system’s HTTPS browser preference each time you click Sign in or Reconnect.

- **Chrome, Microsoft Edge, Brave, Vivaldi, Chromium and Opera**, when installed: Zura opens a dedicated sign-in window in that browser. Sign in once there, even if your everyday browser window is already signed in. The separate profile avoids the browser protections that prevent reading an everyday Chrome or Edge session. Zura does not disable those protections.
- **Safari on macOS**: uses your existing normal Safari session. If macOS blocks access, the UI explains how to allow Full Disk Access for the app that starts ComfyUI, or you can change your system default browser. Private browsing is not supported.
- **Firefox on Windows, macOS and Linux**: uses the default profile outside private windows and containers.

Connect on the computer running ComfyUI. If you change your default browser or switch accounts, choose Reconnect. Sign in again after restarting ComfyUI.

Refreshed Gemini session data stays under the local ZuraNodes/sessions/gemini directory. Cache filenames are hashed so cookies do not appear in filenames.

Each of the eight reference sockets accepts an image batch. Provider upload limits still apply. Size is requested in the prompt; `actual_size` reports the real returned dimensions. Only generated image assets are accepted, and the client downloads the full-size result. Connection means the web session was accepted, not a promise of available image quota. Every generation validates the explicitly connected session again. If it expires, reconnect using the sign-in button. This unofficial integration can break when Google changes its website or session handling.

The node consumes generated assets directly from the response stream. Once an image arrives, unrelated trailing response frames do not discard it. The stream watchdog uses the node's requested timeout. If a stream fails after identifying the new conversation, the node can retrieve the image from that same conversation. It does not resubmit the generation request automatically or search other chats for a replacement image. Quota, temporary service failures, response-format failures and authentication failures have separate messages.

Verified locally on 30 October 2026: real image generation and a reference-image edit using the existing Firefox sign-in. A reference request also timed out during verification; generation latency depends on Google's service. Timeouts stop the local request and report the stage. Check the conversation before retrying, as a server-side generation may still finish.
