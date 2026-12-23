"""Track and refine a fixed portrait crop of a generated video plate."""

from contextlib import closing
from fractions import Fraction
from math import ceil, floor
from pathlib import Path
import re

import cv2
import numpy as np
import torch
from comfy_api.latest import io

from .switch_x_graph import CONTROL, MAX_PIXELS, context_windows, generation_graph, megapixel_size, model_length
from .switch_x_media import active_picture, canvas, fit, opened, rgb, source_info, input_path
from .switch_x_nodes import SEGMENTS, render_master, stored_frames, switch_assets


CATEGORY = "Zura/Subject Detail Pass"
DIRECTORY = "Zura SwitchX"
SAM = "sam3.1_multiplex_fp16.safetensors"


def generated_plate(filename):
    import folder_paths

    if not isinstance(filename, str) or not re.fullmatch(r"Switch-X-[0-9a-f]{12}\.(?:mov|mkv)", filename):
        raise ValueError("Choose a generated Environment Swap wide pass.")
    root = Path(folder_paths.get_output_directory()).resolve()
    directory = (root / DIRECTORY).resolve()
    path = (directory / filename).resolve()
    if not directory.is_relative_to(root) or path.parent != directory or not path.is_file():
        raise ValueError("The generated wide pass is no longer available.")
    return path


def plate_signature(path):
    info = path.stat()
    return f"{info.st_size}:{info.st_mtime_ns}"


def tracked_crop(masks, width, height):
    """One crop for the entire shot, with space for feathering."""
    if masks.ndim != 3 or not len(masks):
        raise ValueError("No performer track was returned.")
    mh, mw = masks.shape[-2:]
    bounds = []
    for mask in masks:
        binary = np.asarray(mask.detach().cpu() >= 0.5, dtype=np.uint8)
        count, _, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
        if count <= 1:
            continue
        person = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        if stats[person, cv2.CC_STAT_AREA] < binary.size * .006:
            continue
        x, y, w, h, _ = stats[person]
        bounds.append((int(x), int(y), int(x+w), int(y+h)))
    found = len(bounds)
    if found < ceil(len(masks) * .88):
        raise ValueError("The performer track drops out. Choose a shot with one visible subject.")
    lefts, tops, rights, bottoms = zip(*bounds)
    padding = max(12, round(max(width, height) / 30))
    left = max(0, int(min(lefts) * width / mw) - padding)
    top = max(0, int(min(tops) * height / mh) - padding)
    right = min(width, ceil(max(rights) * width / mw) + padding)
    bottom = min(height, ceil(max(bottoms) * height / mh) + padding)
    return [left, top, right - left, bottom - top], padding, found


def validate_crop(rect, width, height):
    if (not isinstance(rect, (list, tuple)) or len(rect) != 4
            or any(type(v) is not int for v in rect)):
        raise ValueError("Review the automatic crop before refining the subject.")
    x, y, w, h = rect
    if x < 0 or y < 0 or w < 2 or h < 2 or x + w > width or y + h > height:
        raise ValueError("The reviewed crop is outside the generated wide pass.")
    return x, y, w, h


def plate_frames(path, start, count):
    from comfy.model_management import throw_exception_if_processing_interrupted

    with opened(path) as clip:
        for index, frame in enumerate(clip.decode(video=0)):
            throw_exception_if_processing_interrupted()
            if index < start:
                continue
            if index == start + count:
                return
            yield frame


class TrackingPlate:
    CATEGORY = CATEGORY
    FUNCTION = "read"
    RETURN_TYPES = ("IMAGE",)

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"plate": ("STRING",)}}

    def read(self, plate):
        path = generated_plate(plate)
        w, h, count, _ = source_info(path)
        scale = min(1., 640 / max(w, h))
        tw, th = max(2, round(w * scale)), max(2, round(h * scale))
        frames = torch.empty((count, th, tw, 3), dtype=torch.float32)
        read = 0
        for frame in plate_frames(path, 0, count):
            pixels = cv2.resize(frame.to_ndarray(format="rgb24"), (tw, th), interpolation=cv2.INTER_AREA)
            frames[read].copy_(torch.from_numpy(pixels)).div_(255)
            read += 1
        if read != count:
            raise ValueError("The generated wide pass ended before tracking finished.")
        return (frames,)


class CropReview:
    CATEGORY = CATEGORY
    FUNCTION = "review"
    OUTPUT_NODE = True
    RETURN_TYPES = ()

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"plate": ("STRING",), "masks": ("MASK",)}}

    def review(self, plate, masks):
        path = generated_plate(plate)
        width, height, count, _ = source_info(path)
        if len(masks) != count:
            raise ValueError("The performer track must cover the generated wide pass.")
        rect, padding, tracked = tracked_crop(masks, width, height)
        return {"ui": {"review": [{"plate": plate, "signature": plate_signature(path), "rect": rect,
                                 "width": width, "height": height, "frames": count,
                                 "padding": padding, "tracked": tracked}]}}


class DetailCrop:
    CATEGORY = CATEGORY
    FUNCTION = "read"
    RETURN_TYPES = ("IMAGE", "MASK", "IMAGE")
    RETURN_NAMES = ("generated crop", "refinement region", "crop reference")

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"plate": ("STRING",), "rect": ("STRING",), "start": ("INT", {"min": 0}),
                             "count": ("INT", {"min": 1}), "width": ("INT", {"min": 32}),
                             "height": ("INT", {"min": 32})}}

    def read(self, plate, rect, start, count, width, height):
        path = generated_plate(plate)
        pw, ph, total, _ = source_info(path)
        x, y, w, h = validate_crop([int(v) for v in rect.split(",")], pw, ph)
        if start + count > total:
            raise ValueError("The selected crop interval is outside the wide pass.")
        if width % 32 or height % 32 or max(width, height) > 4096 or width * height > MAX_PIXELS:
            raise ValueError("Choose a detail resolution on the H3 grid.")
        padded = model_length(count)
        scale = min(1., 640 / max(w, h))
        rw, rh = max(2, round(w * scale)), max(2, round(h * scale))
        images = torch.empty((padded, height, width, 3), dtype=torch.float32)
        refs = torch.empty((padded, rh, rw, 3), dtype=torch.float32)
        read = 0
        for frame in plate_frames(path, start, count):
            cropped = rgb(frame)[y:y+h, x:x+w]
            images[read].copy_(torch.from_numpy(cv2.resize(cropped, (width, height), interpolation=cv2.INTER_CUBIC).clip(0, 1)))
            refs[read].copy_(torch.from_numpy(cv2.resize(cropped, (rw, rh), interpolation=cv2.INTER_AREA)))
            read += 1
        if read != count:
            raise ValueError("The wide pass ended before the crop was decoded.")
        images[count:] = images[count - 1]
        refs[count:] = refs[count - 1]
        # Protect the edge in latent space before the two AI passes are feathered.
        border = max(4, round(min(width, height) * .045))
        left, right = (border if x else 0), (width-border if x+w < pw else width)
        top, bottom = (border if y else 0), (height-border if y+h < ph else height)
        edit = torch.zeros((1, height, width), dtype=torch.float32)
        edit[:, top:bottom, left:right] = 1
        return images, edit.expand(padded, -1, -1), refs


def feather_mask(w, h, rect, canvas_size, padding):
    x, y = rect[:2]
    pw, ph = canvas_size
    xx, yy = np.meshgrid(np.arange(w), np.arange(h))
    fields = [np.full((h, w), min(w, h))]
    if x:
        fields.append(xx)
    if x+w < pw:
        fields.append(w-1-xx)
    if y:
        fields.append(yy)
    if y+h < ph:
        fields.append(h-1-yy)
    distance = np.minimum.reduce(fields)
    feather = max(3, min(padding, min(w, h)//5))
    t = np.clip(distance / feather, 0, 1).astype(np.float32)
    return (t*t*(3-2*t))[..., None]


def blend_generated(plate, segments, rect, padding):
    pw, ph, count, _ = source_info(plate)
    x, y, w, h = validate_crop(rect, pw, ph)
    alpha = feather_mask(w, h, rect, (pw, ph), padding)
    band = (alpha[..., 0] > .13) & (alpha[..., 0] < .78)
    colour = None
    region = np.s_[y:y+h, x:x+w]
    dims = canvas(pw, ph, max(pw, ph))
    with closing(stored_frames(segments)) as generated:
        for source in plate_frames(plate, 0, count):
            item = next(generated, None)
            if item is None:
                raise ValueError("The secondary render ended before the wide pass.")
            wide = source.to_ndarray(format="rgb48le")
            child = cv2.resize(item, (w, h), interpolation=cv2.INTER_LANCZOS4).astype(np.float32) / 65535.
            parent = wide[region].astype(np.float32) / 65535.
            if band.any():
                offset = np.median((parent-child)[band], axis=0).clip(-.04, .04)
                colour = offset if colour is None else .8*colour + .2*offset
                child = (child+colour).clip(0, 1)
            wide[region] = np.rint((parent*(1-alpha) + child*alpha)*65535).astype(np.uint16)
            yield wide if dims == (pw, ph, pw, ph) else fit(wide, dims)
        if next(generated, None) is not None:
            raise ValueError("The secondary render has more frames than the wide pass.")


class SubjectDetailDeliver(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id="ZuraSubjectDetailDeliver", category=CATEGORY, is_output_node=True,
                         inputs=[SEGMENTS.Input("segments"), io.String.Input("plate"), io.String.Input("rect"),
                                 io.Int.Input("padding", min=1)], outputs=[])

    @classmethod
    def execute(cls, segments, plate, rect, padding):
        path = generated_plate(plate)
        w, h, _, _ = source_info(path)
        box = validate_crop([int(v) for v in rect.split(",")], w, h)
        with closing(blend_generated(path, segments, box, padding)) as frames:
            master, proxy = render_master(path, frames, max(w, h), path.parent, path.suffix == ".mkv")
        return io.NodeOutput(ui=switch_assets(master, proxy))


def review_graph(plate):
    import folder_paths

    generated_plate(plate)
    if not folder_paths.get_full_path("checkpoints", SAM):
        raise ValueError("Install the SAM 3.1 Multiplex checkpoint in Studio Model Downloads to track the performer.")
    return {
        "plate": {"class_type": "ZuraSubjectDetailTrackingPlate", "inputs": {"plate": plate}},
        "sam": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": SAM}},
        "person": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["sam", 1], "text": "person"}},
        "track": {"class_type": "SAM3_VideoTrack", "inputs": {"images": ["plate", 0], "model": ["sam", 0],
                   "conditioning": ["person", 0], "detection_threshold": .42, "max_objects": 1, "detect_interval": 30},
                  "_meta": {"title": "Track the performer throughout the wide pass"}},
        "masks": {"class_type": "SAM3_TrackToMask", "inputs": {"track_data": ["track", 0], "object_indices": "0"}},
        "review": {"class_type": "ZuraSubjectDetailCropReview", "inputs": {"plate": plate, "masks": ["masks", 0]}},
    }


def timed_guide(file, frames, label, fps=Fraction(24)):
    path = input_path(file)
    width, height, count, rate = source_info(path)
    if int(count * fps / rate + Fraction(1, 2)) != frames:
        raise ValueError(f"Match the {label} to the wide pass timing.")
    return path, width, height, count


def detail_graph(review, megapixels, seconds=4.1, performance=None, face=None, pose=None, dialogue=None, *, steps=10):
    plate = review["plate"]
    path = generated_plate(plate)
    width, height, total, fps = source_info(path)
    if review["signature"] != plate_signature(path) or review["frames"] != total:
        raise ValueError("The generated wide pass changed. Track the subject again.")
    x, y, w, h = validate_crop(review["rect"], width, height)
    performance_crop = None
    if performance:
        source, _, _, frames = timed_guide(performance, total, "performance reference", fps)
        performance_crop = active_picture(source, frames)
    if face:
        timed_guide(face, total, "face reference", fps)
    pose_crop = None
    if pose:
        import folder_paths

        if not folder_paths.get_full_path("model_patches", CONTROL):
            raise ValueError("Install H3 Fun ControlNet Union to render with a pose guide.")
        _, pw, ph, _ = timed_guide(pose, total, "pose guide", fps)
        if abs((pw / ph) / (width / height) - 1) > .025:
            raise ValueError("Match the pose guide framing to the generated wide pass.")
        pose_crop = (floor(x * pw / width), floor(y * ph / height),
                     ceil((x+w) * pw / width), ceil((y+h) * ph / height))
    if dialogue:
        input_path(dialogue)
    dw, dh = megapixel_size(w, h, megapixels)
    requested = float(seconds)
    # Bound the amount of decoded RGB held per window as resolution increases.
    window_length = min(requested, max(.5, 96_000_000 / (dw * dh * float(fps))))
    windows = list(context_windows(total, fps, window_length))
    rect = f"{x},{y},{w},{h}"
    instructions = ("Refine <Video 1>, the generated crop. Keep its precise camera, pose, colour and timing. "
                    "Render natural face, glasses, hands, fingers and held-object details. Keep the perimeter aligned to the wide shot.")
    graph = {}
    if pose:
        graph["pose_patch"] = {"class_type": "ModelPatchLoader", "inputs": {"name": CONTROL}}
    if dialogue:
        graph["source_dialogue"] = {"class_type": "LoadAudio", "inputs": {"audio": dialogue}}
    shared = {"model", "turbo", "attention", "shift", "vae", "audio_vae", "text", "noise", "sampler", "schedule"}
    previous = None
    for index, (start, count, overlap) in enumerate(windows, 1):
        prompt = instructions if not performance else (
            "Regenerate the seated performer in the generated crop of <Video 2>. Use it for placement, framing, wardrobe, "
            "environment and lighting. Match the actual performer in <Video 1> at each timestamp for facial identity, eye line, "
            "blinks, mouth shape, head pose, hands and any held object. Keep the fixed camera and align the crop perimeter."
        )
        if face:
            prompt += (f" <Video {3 if performance else 2}> is the same performer's close-up. Match its facial proportions, "
                       "hairline, glasses and frame-by-frame eye, mouth and head movement.")
        if dialogue:
            prompt += " Match the original dialogue cadence."
        window = generation_graph([], prompt, dw, dh, count, steps=steps, masked=False)
        window["plates"] = {"class_type": "ZuraSubjectDetailCrop", "inputs": {"plate": plate, "rect": rect,
                            "start": start, "count": count, "width": dw, "height": dh}}
        window["scene"]["inputs"]["ref_videos.ref_video_0"] = ["plates", 2]
        if performance:
            window["performance"] = {"class_type": "ZuraSwitchXNativeReference", "inputs": {"source": performance,
                                      "start": start, "count": count, "reference_side": 672, "target_fps": str(fps),
                                      **({"active_picture": ",".join(map(str, performance_crop))} if performance_crop else {})}}
            window["scene"]["inputs"].update({"ref_videos.ref_video_0": ["performance", 0], "ref_videos.ref_video_1": ["plates", 2]})
        if face:
            window["expression"] = {"class_type": "ZuraSwitchXNativeReference", "inputs": {
                "source": face, "start": start, "count": count, "reference_side": 320, "target_fps": str(fps)}}
            window["scene"]["inputs"][f"ref_videos.ref_video_{2 if performance else 1}"] = ["expression", 0]
        window["encode"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["plates", 0], "vae": ["vae", 0]}}
        window["region"] = {"class_type": "ZuraH3PreserveBackground", "inputs": {"latent": ["scene", 1],
                            "source_latent": ["encode", 0], "mask": ["plates", 1], "protect_unedited_regions": True}}
        window["sample"]["inputs"]["latent_image"] = ["region", 0]
        window["sample"]["_meta"] = {"title": f"Render subject detail {index} of {len(windows)}"}
        window["schedule"]["inputs"]["denoise"] = .54 if face else .50
        ids = {key: key if key in shared else f"detail_{index}_{key}" for key in window}
        for key, node in window.items():
            if ids[key] not in graph:
                graph[ids[key]] = {**node, "inputs": {n: [ids[v[0]], v[1]] if isinstance(v, list) else v
                                                       for n, v in node["inputs"].items()}}
        guide = graph[ids["guide"]]["inputs"]
        if dialogue:
            audio = f"detail_{index}_voice_window"
            graph[audio] = {"class_type": "ZuraSwitchXAudioWindow", "inputs": {"audio": ["source_dialogue", 0],
                            "start": float(start/fps), "duration": float(model_length(count)/fps),
                            "source_duration": float(count/fps)}}
            if fps != 24:
                # The denoiser consumes one latent per plate frame at H3's
                # native clock. Only its conditioning audio changes speed.
                clock = f"detail_{index}_voice_clock"
                graph[clock] = {"class_type": "ZuraComfyLinkRateAudio", "inputs": {
                    "audio": [audio, 0], "speed": float(24/fps)}}
                audio = clock
            voice = f"detail_{index}_voice_guide"
            graph[voice] = {"class_type": "MiniMaxH3AddGuide", "inputs": {"positive": guide["conditioning"],
                            "latent": [ids["scene"], 1], "audio_vae": ["audio_vae", 0], "audio": [audio, 0], "frame_idx": 0}}
            guide["conditioning"] = [voice, 0]
        if pose:
            pose_id, motion = f"detail_{index}_pose", f"detail_{index}_motion"
            graph[pose_id] = {"class_type": "ZuraSwitchXNativeReference", "inputs": {"source": pose, "start": start,
                              "count": count, "target_fps": str(fps), "active_picture": ",".join(map(str, pose_crop))}}
            graph[motion] = {"class_type": "MiniMaxH3FunControlNetApply", "inputs": {"model": guide["model"], "vae": ["vae", 0],
                             "model_patch": ["pose_patch", 0], "control_video": [pose_id, 0],
                             "strength": .45, "start_percent": 0., "end_percent": .72}}
            guide["model"] = [motion, 0]
        if previous:
            anchor = f"detail_{index}_anchor"
            graph[anchor] = {"class_type": "MiniMaxH3AddGuide", "inputs": {"positive": guide["conditioning"],
                             "latent": [ids["scene"], 1], "vae": ["vae", 0], "image": [previous, 1], "frame_idx": 0}}
            guide["conditioning"] = [anchor, 0]
            lock = f"detail_{index}_lock"
            graph[lock] = {"class_type": "ZuraSwitchXLockPrefix", "inputs": {"latent": [ids["region"], 0], "continuity": [anchor, 0]}}
            graph[ids["sample"]]["inputs"]["latent_image"] = [lock, 0]
        store = f"detail_{index}_store"
        graph[store] = {"class_type": "ZuraSwitchXStoreSegment", "inputs": {
            "images": [ids["decode"], 0], "discard": overlap, "count": count-overlap,
            **({"previous": [previous, 0]} if previous else {}),
        }}
        previous = store
    graph["finish"] = {"class_type": "ZuraSubjectDetailDeliver", "inputs": {
        "segments": [previous, 0], "plate": plate, "rect": rect, "padding": max(1, min(int(review["padding"]), 256)),
    }, "_meta": {"title": "Feather the two generated passes and export"}}
    return graph, {"width": dw, "height": dh}


NODE_CLASS_MAPPINGS = {
    "ZuraSubjectDetailTrackingPlate": TrackingPlate,
    "ZuraSubjectDetailCropReview": CropReview,
    "ZuraSubjectDetailCrop": DetailCrop,
    "ZuraSubjectDetailDeliver": SubjectDetailDeliver,
}
