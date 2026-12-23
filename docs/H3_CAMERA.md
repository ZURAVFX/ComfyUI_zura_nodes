# H3 CrossView camera workflow

This two-pass recipe is separate from the [current Change camera angle controls](CAMERA_ANGLE.md). Start with two seconds at 768 × 448 and 24 fps. This recipe requires original audio and supports trims up to five seconds.

1. Choose the camera direction and optional identity or room references. Generate a camera still with FLUX 3 Klein INT8 at 16 Euler/simple steps and CFG 1, or upload a finished still to skip the image pass.
2. Review the still before rendering video. The approved view supplies the image guide and start-frame anchor. The source supplies RGB performance and audio. Check the result for identity, timing and viewpoint drift.

The video pass uses H3 Ref2VA INT8, Comfy Kitchen attention, video/audio shifts of 12/3 and CrossView Warp at 0.8 by default. Euler/simple sampling uses 10 to 15 steps with the Turbo adapter or 40 steps without it. The model receives 5 + 17n frames and the result is trimmed to the selected interval at 24 fps.

A previous two-second integration test delivered 48 frames with original audio. That test predates the current sampler settings. The updated recipe still needs a visual review.
