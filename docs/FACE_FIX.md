# Face Fix in Zura Studio

Open **Video → Face Fix**, load the finished SDR video, add a clear reference portrait of the same person, then click **Fix face**. Select 5–120 frames from one continuous shot; long or high-resolution shots may need shorter trims. Face track 0 is the first SAM track. Use another track number to restore a different person. The result can be compared with the source and saved as an MP4, at the original frame size and rate, with the selected original soundtrack (or no audio if the source is silent).

The graph uses native ComfyUI SAM 3.1 and MiniMax H3 nodes. Zura Nodes handles crop tracking geometry, H3 temporal padding, the resolution-relative size fade, and the composite. At 1080p the repair is full strength up to a 110 px face height, and fades to zero at 180 px. A frame with no face mask is not painted. Outside the face mask, source pixels feed straight into the video encoder; the saved MP4 is re-encoded, so it is not a pixel-identical copy. Leave hard cuts out of each run to avoid carrying an identity across shots.

This uses the installed H3 ref2va model, compatible H3 video and audio VAEs, H3 text encoder, eight-step ref2va LoRA, and the SAM 3.1 multiplex checkpoint. The Studio model check lists missing items. Face Fix does not install or call other ComfyUI node packs, download model weights automatically, or use a cloud API. The optional VOSR2 polishing stage in the reference graph is not included.

The distance fade and workflow are inspired by [PixelAI Labs’ MIT-licensed H3 Face Fix](https://github.com/Pixelailabs/ComfyUI-H3-FaceFix-PixelAILabs). The Zura implementation uses its own crop/composite code and relies on ComfyUI’s native SAM 3.1 tracking instead of the separate H3 FaceRefine pack.
