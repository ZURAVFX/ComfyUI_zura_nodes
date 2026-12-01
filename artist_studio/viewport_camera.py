"""Single-pass LTX video guided by a blockout and a live-action look."""
import math

import av

from .ltx25 import STAGE1_SIGMAS, VIEWPORT_MODELS


def uses_footage(config):
    return (config.get("workflow_mode") == "viewport" and config.get("engine") == "local"
            and bool(config.get("viewport_footage_id")))


def build_graph(project, check_asset, *, take_name=None):
    config = project["config"]
    blockout = project["source"]
    footage = project.get("viewport_footage")
    if not footage or footage.get("id") != config.get("viewport_footage_id"):
        raise ValueError("Add the original footage alongside the viewport render.")
    check_asset(footage)
    with av.open(str(check_asset(blockout))) as media:
        stream = media.streams.video[0]
        source_width, source_height = stream.width, stream.height
        available = (float(stream.duration * stream.time_base) if stream.duration else
                     float((media.duration or 0) / av.time_base))
    full = config["length_mode"] == "original"
    start = 0.0 if full else config["start"]
    seconds = available if full else min(config["duration"], available - start)
    frames = math.ceil(seconds * 24 - 1e-6)
    if not 1 <= frames <= 360:
        raise ValueError("Choose a viewport selection between one frame and 15 seconds.")
    padded_frames = frames + (1 - frames) % 8
    edge = config["resolution"]
    scale = edge / max(source_width, source_height)
    width, height = (max(32, round(size * scale / 32) * 32)
                     for size in (source_width, source_height))
    graph = {}

    def node(key, kind, title, **inputs):
        graph[key] = {"class_type": kind, "inputs": inputs, "_meta": {"title": title}}
        return [key, 0]

    def fit(key, image, title, crop):
        return node(key, "ImageScale", title, image=image, width=width, height=height,
                    upscale_method="lanczos", crop=crop)

    source = node("viewport", "LoadVideo", "Viewport render", file=blockout["file"])
    cut = node("viewport_cut", "GenjSelectClip", "Select camera move", video=source,
               start_seconds=start, duration_seconds=max(0.1, seconds), long_edge=edge,
               use_original_length=full, round_up=True)
    layout = cut
    if padded_frames != frames:
        layout = node("pad", "GenjLTXFramePad", "Pad camera guide for LTX", video=cut)
    layout = node("viewport_frames", "GetVideoComponents", "Read blockout frames", video=layout)
    layout = fit("layout", layout, "Size camera guide", "disabled")
    original = node("original", "LoadVideo", "Original footage", file=footage["file"])
    look_time = min(0.25, max(0.0, float(footage["duration"]) - 0.125))
    look = node("look_cut", "GenjSelectClip", "Select appearance sample", video=original,
                start_seconds=look_time, duration_seconds=0.125, long_edge=edge)
    look = node("look_frames", "GetVideoComponents", "Read appearance sample", video=look)
    look = node("look_still", "ImageFromBatch", "Extract appearance frame", image=look,
                batch_index=0, length=1)
    look = fit("fit_look", look, "Size appearance frame", "center")

    clip = node("encoder", "CLIPLoader", "Load LTX text encoder",
                clip_name="gemma4-12b-with-proj-ltx-2.5-nvfp4.safetensors", type="ltxv", device="default")
    direction = ("Follow the viewport guide for camera position, movement and framing. "
                 "Match the live-action reference for the subject, clothing, materials and lighting. "
                 "Restore natural anatomy and complete surfaces where the blockout has holes, grey patches or broken geometry.")
    positive = node("positive", "CLIPTextEncode", "Encode shot direction", clip=clip,
                    text=" ".join(filter(None, (config["prompt"].strip(), direction))))
    negative = node("negative", "CLIPTextEncode", "Encode negative prompt", clip=clip,
                    text="grey mesh, scan artifacts, warped hands, holes, subtitles, invented text")
    conditioning = node("conditioning", "LTXVConditioning", "Set native 24 fps",
                        positive=positive, negative=negative, frame_rate=24.0)
    model = node("model", "UNETLoader", "Load LTX 2.5 distilled",
                 unet_name=VIEWPORT_MODELS["model"], weight_dtype="default")
    adapter = node("adapter", "LTXICLoRALoaderModelOnly", "Load Layout-to-Render LoRA",
                   model=model, lora_name=VIEWPORT_MODELS["union"], strength_model=1.0)
    vae = node("vae", "VAELoader", "Load LTX video VAE", vae_name=VIEWPORT_MODELS["video_vae"])
    latent = node("empty", "EmptyLTXVLatentVideo", "Set render dimensions", width=width,
                  height=height, length=padded_frames, batch_size=1)
    guide = dict(vae=vae, strength=1.0, latent_downscale_factor=["adapter", 1],
                 crop="disabled", use_tiled_encode=False, tile_size=256, tile_overlap=64)
    camera = node("camera_path", "LTXAddVideoICLoRAGuide", "Guide framing and movement",
                  positive=conditioning, negative=["conditioning", 1], latent=latent,
                  image=layout, frame_idx=0, **guide)
    appearance = node("appearance", "LTXAddVideoICLoRAGuide", "Guide appearance without fixing an opening frame",
                      positive=camera, negative=["camera_path", 1], latent=["camera_path", 2],
                      image=look, frame_idx=-1, **guide)
    guider = node("guider", "CFGGuider", "Combine motion and appearance guides", model=adapter,
                  positive=appearance, negative=["appearance", 1], cfg=1.0)
    noise = node("noise", "RandomNoise", "Set render seed", noise_seed=config["seed"])
    sampler = node("sampler", "KSamplerSelect", "Select LTX sampler", sampler_name="euler_ancestral")
    sigmas = node("sigmas", "ManualSigmas", "Set distilled sampling schedule", sigmas=STAGE1_SIGMAS)
    sample = node("sample", "SamplerCustomAdvanced", "Render the shot", noise=noise, guider=guider,
                  sampler=sampler, sigmas=sigmas, latent_image=["appearance", 2])
    node("crop", "LTXVCropGuides", "Remove guide frames", positive=appearance,
         negative=["appearance", 1], latent=sample)
    decoded = node("decode", "VAEDecodeTiled", "Decode rendered frames", samples=["crop", 2],
                   vae=vae, tile_size=256, overlap=64, temporal_size=128, temporal_overlap=8)
    video = node("video", "CreateVideo", "Assemble rendered video", images=decoded,
                 fps=24.0, bit_depth=8, color_space="sRGB", codec="none")

    details = ["viewport_cut", 1]
    if footage.get("has_audio") and start < float(footage["duration"]):
        audio = node("soundtrack", "LoadAudio", "Read original soundtrack", audio=footage["file"])
        node("select_audio", "GenjApplyReferenceAudio", "Use original soundtrack",
             video=cut, clip_details=details, audio=audio, audio_start_seconds=start)
        details = ["select_audio", 1]
    node("save", "GenjRestoreSoundtrack", "Save ProRes 4444 and browser preview", video=video,
         clip_details=details, take_name=take_name or "studio_" + project["id"] + "_viewport_camera")
    return graph
