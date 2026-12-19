"""Compile the local H3 Director storyboard into nodes on standard Comfy Cloud."""
from __future__ import annotations

import copy
import json
import math
from pathlib import Path

from PIL import Image

from .director_cloud_graph import describe_graph, director_media
from . import director_shared_media as media


_FILE_INPUT = {"LoadImage": "image", "LoadAudio": "audio", "VHS_LoadVideoFFmpeg": "video"}


def _plan(inputs):
    # The installed pack's own prompt compiler only reads metadata, never model weights.
    plan = media._director_module().plan
    timeline = json.loads(inputs["timeline_data"])
    start, duration, fps = inputs["start_frame"], inputs["duration_frames"], inputs["frame_rate"]
    if type(start) is not int or start < 0 or type(duration) is not int or not 1 <= duration <= 362 or fps != 24:
        raise ValueError("Use a valid H3 Director timeline of up to 362 native frames.")
    width, height = inputs["custom_width"], inputs["custom_height"]
    if (not all(type(x) is int and 256 <= x <= 4096 and x % 32 == 0 for x in (width, height))
            or width * height > 8_388_608 or inputs.get("resize_method") != "stretch to fit"
            or inputs.get("img_compression", 0) or inputs.get("divisible_by", 32) != 32):
        raise ValueError("Use the Studio Director canvas and resize settings for this cloud shot.")
    if timeline.get("retakeMode") or inputs.get("override_audio") or inputs.get("inpaint_audio"):
        raise ValueError("This cloud route accepts the standard Studio Director timeline.")
    result = plan.plan_timeline(
        timeline, start, duration, fps, global_prompt=inputs.get("global_prompt", ""),
        use_custom_motion=inputs["use_custom_motion"], use_custom_audio=inputs["use_custom_audio"],
        override_audio=False,
    )
    if result.get("lock_audio_segs") or result.get("retake"):
        raise ValueError("This cloud route cannot reproduce a locked audio latent or a Director retake.")
    if result["length"] != duration:
        raise ValueError("Rebuild this timeline on the H3 sampling grid before uploading it.")
    if result["ref_mode_on"] != ("model_ref2va" in inputs):
        raise ValueError("The Director checkpoint and reference mode must agree.")
    pictures = sum(seg["type"] == "image" for seg in timeline["segments"])
    if result["ref_mode_on"]:
        if (len(result["ref_image_slots"]) != pictures
                or len(result["ref_video_segs"]) != len(timeline["motionSegments"])
                or len(result["ref_audio_segs"]) != len(timeline["audioSegments"])):
            raise ValueError("The H3 reference limit would drop a cue. Use timed guides for this timeline.")
    else:
        roles = [event["role"] for event in result["events"]]
        if (len(roles) != pictures or len(set(roles)) != len(roles)
                or set(roles) - {"first", "last"}):
            raise ValueError("Use timed H3 guides to keep every intermediate image.")
    return result


def _check_timed_media(workflow, inputs, plan):
    """Keep the local sampler wires intact. A motion row by itself is not a timed guide."""
    timeline = json.loads(inputs["timeline_data"])
    if timeline["audioSegments"] and not any(
            ["director", 3] in node["inputs"].values() for node in workflow.values()):
        raise ValueError("The Director audio mix is disconnected. Rebuild the shot before rendering.")
    if plan["ref_mode_on"]:
        return
    guided = []
    for node in workflow.values():
        if node["class_type"] != "MiniMaxH3AddGuide" or "image" not in node["inputs"]:
            continue
        # Follow only the native frame-selection and resize chain, never a delivery-only loader.
        link = node["inputs"]["image"]
        while isinstance(link, list):
            source = workflow.get(link[0], {})
            kind = source.get("class_type")
            if kind == "VHS_LoadVideoFFmpeg":
                guided.append(source["inputs"]["video"])
                break
            if kind not in ("ImageScale", "GetImagesFromBatchIndexed", "ImageFromBatch"):
                break
            link = source["inputs"].get("images" if kind == "GetImagesFromBatchIndexed" else "image")
    for seg in timeline["motionSegments"]:
        if seg.get("videoStrength", 1) > 0 and seg["videoFile"] not in guided:
            raise ValueError("A motion cue has no timed H3 guide. Rebuild this shot in Director.")


def compile_shared_graph(graph, input_root, work_dir):
    """Return an API-format workflow and only the files its native loaders consume."""
    if describe_graph(graph, input_root)["engine"] != "h3":
        raise ValueError("Use the H3 timeline compiler only for H3 Director shots.")
    source_files = director_media(graph, input_root)
    workflow = copy.deepcopy(graph)
    inputs = workflow.pop("director")["inputs"]
    plan = _plan(inputs)
    _check_timed_media(workflow, inputs, plan)
    width, height = inputs["custom_width"], inputs["custom_height"]
    work_dir = Path(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    files = dict(source_files)

    def add(node_id, kind, **kwargs):
        if node_id in workflow:
            raise ValueError("Unexpected duplicate node in the Director graph.")
        workflow[node_id] = {"class_type": kind, "inputs": kwargs}
        return [node_id, 0]

    def prepared(path):
        key = "prepared:" + path.name  # ':' cannot occur in a validated input filename.
        files[key] = path
        return key

    def anchor(event, identifier, fit):
        if event["kind"] != "image":
            raise ValueError("The cloud Director anchor must be a still image.")
        original = event["seg"]["imageFile"]
        path = media.prepare_director_anchor(source_files[original], work_dir / (identifier + ".png"))
        if plan["ref_mode_on"] and not fit:
            # The reference node fits an image to the sampling area before both its VAE
            # and text encoder see it. Director alone raises very small text-encoder
            # references to H3's 65,536-pixel minimum. Keep those two streams in sync.
            with Image.open(path) as picture:
                w, h = picture.size
            scale = min(1.0, math.sqrt(width * height / (w * h)))
            w, h = (max(32, round(edge * scale / 32) * 32) for edge in (w, h))
            if media._director_module().refprep.qwen_image_size(h, w) != (h, w):
                raise ValueError("Use a larger reference picture for this shot. Shared H3 needs at least "
                                 "65,536 pixels after resizing to preserve Director's reference conditioning.")
        frame = add(identifier, "LoadImage", image=prepared(path))
        if fit:
            frame = add(identifier + "_fit", "ImageScale", image=frame, width=width, height=height,
                        upscale_method="bilinear", crop="disabled")
        return frame

    conditioning = {"clip": inputs["clip"], "vae": inputs["vae"], "prompt": plan["prompt"],
                    "width": width, "height": height, "length": plan["length"]}
    if plan["ref_mode_on"]:
        kind = "MiniMaxH3ReferenceToVideo"
        conditioning.update(audio_vae=inputs["audio_vae"], ref_image_size=inputs["ref_image_size"])
        for i, slot in enumerate(plan["ref_image_slots"]):
            if slot["source"] != "timeline":
                raise ValueError("Use images on the Studio timeline for shared Cloud references.")
            conditioning[f"ref_images.ref_image_{i}"] = anchor(slot["event"], f"cloud_picture_{i}", slot.get("keyframe"))
        for i, seg in enumerate(plan["ref_video_segs"]):
            name = f"cloud_motion_{i}"
            local = {**seg, "videoFile": str(source_files[seg["videoFile"]])}
            path = media.prepare_director_reference_video(local, plan, work_dir / (name + ".mkv"))
            conditioning[f"ref_videos.ref_video_{i}"] = add(name, "VHS_LoadVideoFFmpeg", video=prepared(path),
                force_rate=0, custom_width=0, custom_height=0, format="None", start_time=0, frame_load_cap=0)
        for i, seg in enumerate(plan["ref_audio_segs"]):
            name = f"cloud_sound_{i}"
            local = {**seg, "audioFile": str(source_files[seg["audioFile"]])}
            path = media.prepare_director_reference_audio(local, plan["fps"], work_dir / (name + ".wav"))
            conditioning[f"ref_audios.ref_audio_{i}"] = add(name, "LoadAudio", audio=prepared(path))
    else:
        kind = "MiniMaxH3ImageToVideo"
        for index, event in enumerate(plan["events"]):
            if event["role"] in {"first", "last"}:
                conditioning[event["role"] + "_frame"] = anchor(event, f"cloud_anchor_{index}", True)

    condition = add("cloud_condition", kind, **conditioning)
    model = add("cloud_shift", "MiniMaxH3SigmaShift", model=inputs.get("model_ref2va", inputs.get("model")),
                shift_video=inputs["shift_video"], shift_audio=inputs["shift_audio"])
    replacements = {0: model, 1: condition, 2: ["cloud_condition", 1]}
    if any(["director", 3] in node["inputs"].values() for node in workflow.values()):
        # Native Director normally resolves against the live Comfy input folder.
        # Use only the checked snapshot during preparation, even if a new take
        # has since overwritten a same-named file in that live folder.
        timeline = json.loads(inputs["timeline_data"])
        for seg in timeline["audioSegments"]:
            seg["audioFile"] = str(source_files[seg["audioFile"]])
        local = {**inputs, "timeline_data": json.dumps(timeline)}
        path = media.prepare_director_audio(local, work_dir / "cloud_mix.wav")
        replacements[3] = add("cloud_mix", "LoadAudio", audio=prepared(path))

    for node in workflow.values():
        for field, value in node["inputs"].items():
            if isinstance(value, list) and value[0] == "director":
                if value[1] not in replacements:
                    raise ValueError("Unexpected Director graph output.")
                node["inputs"][field] = replacements[value[1]]

    workflow["video"]["inputs"].update(bit_depth=10, chroma_subsampling="444")
    workflow["save"] = {"class_type": "SaveVideo", "inputs": {
        "video": ["video", 0], "filename_prefix": "zura/director/h3/result",
        "format": "mov", "format.codec": "prores",
    }}
    needed = {}
    for node in workflow.values():
        field = _FILE_INPUT.get(node["class_type"])
        if field:
            key = node["inputs"][field]
            needed[key] = files[key]
    return workflow, needed


def bind_shared_media(workflow, handle_by_key):
    """Resolve native loaders to the staged input filenames returned by shared Cloud."""
    bound = copy.deepcopy(workflow)
    used = set()
    for node in bound.values():
        field = _FILE_INPUT.get(node["class_type"])
        if not field:
            continue
        key = node["inputs"][field]
        handle = handle_by_key.get(key)
        if not isinstance(handle, str) or not handle:
            raise ValueError("A Director timeline upload is missing its cloud input filename.")
        node["inputs"][field] = handle
        used.add(key)
    if used != set(handle_by_key):
        raise ValueError("The uploaded assets do not match this Director shot.")
    return bound
