# Zura · ChatGPT Image

1. Restart ComfyUI and add **Zura · ChatGPT Image** under **Zura/Image**.
2. Click **Sign in to ChatGPT**. Studio opens the default browser on the computer running ComfyUI. Finish signing in there and wait for **Connected**. Choose **Cancel connection** to stop checking.
3. Enter a prompt, optionally connect reference images and choose a requested size. Connect the image output to Preview Image or Save Image, then queue. Generation makes direct requests using your ChatGPT website session, with no browser window.

This optional website connector uses your ChatGPT website allowance. It requires a [prepared client](docs/IMAGE_STUDIO.md) and a supported default browser. Opening sign-in does not generate an image.

If the provider rejects the Studio connection, the Image workspace offers **Copy prompt** and **Import result**. Paste the prompt in the website tab and attach any references there. For an edit, **Save main image** downloads your current input. Drop a full-frame result with the same aspect ratio into the return panel to add it as a layer. Studio applies the active selection locally. Importing a result does not set your connection status to Connected.

Supported browser connections

Studio checks the operating system’s HTTPS browser preference each time you click Sign in or Reconnect.

- **Chrome, Microsoft Edge, Brave, Vivaldi, Chromium and Opera**, when installed: Zura opens a dedicated sign-in window in that browser. Sign in once there, even if your everyday browser window is already signed in. The separate profile avoids the browser protections that prevent reading an everyday Chrome or Edge session. Zura does not disable those protections.
- **Safari on macOS**: uses your existing normal Safari session. If macOS blocks access, the UI explains how to allow Full Disk Access for the app that starts ComfyUI, or you can change your system default browser. Private browsing is not supported.
- **Firefox on Windows, macOS and Linux**: uses the default profile outside private windows and containers.

Connect on the computer running ComfyUI. If you change your default browser or switch accounts, choose Reconnect. Sign in again after restarting ComfyUI.

The client uses the explicit `OpenaiChat` provider from [gpt4free](https://github.com/xtekky/gpt4free/tree/91d9c82150b8d5032a0400591872cfc816cfa9af); it does not select other services.

Each of the eight reference sockets accepts an image batch. Provider upload limits still apply. Size is requested in the prompt; `actual_size` reports the real returned dimensions. Connection means the web session was accepted, not a promise of available image quota. Every generation validates the explicitly connected session again. If it expires, reconnect using the sign-in button. Website changes or account challenges can break this unofficial integration.

Verified locally on 30 October 2026: direct generation and a reference-image edit, with the edited full-size image downloaded successfully.
