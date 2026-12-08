# Separate vocals and instrumental in Zura Studio

In standalone Zura Studio within ComfyUI, choose **Audio → Separate stems**. Select a mono or stereo audio file up to 100 MB and 10 minutes. The default overlap is 8. A higher overlap reprocesses more of each chunk and takes longer. Preview and download the two floating-point WAVs when the run completes. Outputs preserve the source sample rate, channel count and length. The instrumental is the input minus the estimated vocal stem, not separately predicted drums, bass or effects.

## Optional local setup

- Use the Python environment that runs ComfyUI. Install `bs-roformer==0.4.1`. The tested host also has PyTorch, torchaudio, soundfile, and the runtime’s declared dependencies. Install into the Comfy environment, not system Python.
- Obtain the original [Gabox FV4 model](https://huggingface.co/GaboxR67/MelBandRoformers/blob/d80e1b4/melbandroformers/vocals/voc_fv4.ckpt) separately and use it only if you have the appropriate permission. The author repository did not display a model licence when checked; this feature does not supply rights or bundle the checkpoint.
- Put `voc_fv4.ckpt` in `ComfyUI/models/audio_separation/`. The node checks the pinned model SHA-256 and loads tensors with PyTorch’s weights-only loader. Do not rename other model versions to this filename.
- Restart ComfyUI after installing the optional Python runtime. Check setup in the Audio workspace. Uploaded media and the WAV files stay on the configured ComfyUI host. Model setup is separate; the workflow sends no audio to a cloud service.

FV4’s tensor architecture matches the [upstream separator's FV4 configuration](https://github.com/nomadkaraoke/python-audio-separator/releases/download/model-configs/config_mel_band_roformer_vocals_gabox.yaml) with a fixed compatibility mapping for the optional linear transformer slot, and a configurable default overlap of 8. The two-stem workflow and WAV output are not a benchmark against other tools.
