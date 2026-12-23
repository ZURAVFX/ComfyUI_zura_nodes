# Face Fix in Zura Studio

Open **Video → Face Fix** and load a finished SDR clip. Choose a continuous shot of 5–120 frames. Shorten the trim if the video is large.

## Local

Add a clear portrait of the same person and choose **Fix face**. Track 0 selects the first face found by SAM 3.1. Choose another track to restore a different person. Compare **Source** and **Repaired** in motion, especially during blinks, speech and smiles.

The default repair uses your portrait as the only identity reference. Choose a sharp close-up with a similar angle, lighting and expression. A neutral portrait can flatten a smile or change a blink. Cropping a tiny face from the shot provides little new detail.

Turn on **Preserve expression** for speech, smiles or blinks that the portrait changes. MiniMax H3 also receives the tracked face crop as a performance reference. Studio blends more of the source back wherever the repair changes an expression or loses detail. This can make the repair very subtle. The frame count in the report tells you how many frames were processed, not how much detail improved.

**Quality** starts at 10 steps with LightX2V Turbo. Choose up to 15 steps or move the slider to Full for 40 steps without Turbo. Local rendering requires the H3 Ref2VA weights, compatible H3 video and audio VAEs, the H3 text encoder and the SAM 3.1 multiplex checkpoint. Studio lists any missing files.

Very small faces may show only subtle changes. A face just 30 pixels wide has limited room for new detail. A larger source or a closer shot can help. The repair scales with the face size relative to the video height. At 1080p it runs at full strength up to 110 pixels of face height, fading to zero at 180 pixels. Frames without a face mask are left alone.

Studio saves an MP4 at the original frame size and rate with the selected soundtrack when present. Pixels outside the mask pass unchanged to the encoder. MP4 compression can still alter them in the saved file.

## Cloud

[HitPaw Portrait Restore](STUDIO_CLOUD_ROUTES.md) receives the full selected shot. It uses its own restoration model and does not take the local reference portrait. **Protect surrounding plate** checks for one front-facing face track and blends that face into the original shot locally. Review the upload and cost before submitting.

## Credits

The distance fade and workflow are inspired by [PixelAI Labs’ MIT-licensed H3 Face Fix](https://github.com/Pixelailabs/ComfyUI-H3-FaceFix-PixelAILabs). The Zura implementation uses its own crop/composite code and relies on ComfyUI’s native SAM 3.1 tracking instead of the separate H3 FaceRefine pack.
