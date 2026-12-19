"""Run the Studio LTX 2.5 Director graph on shared Comfy Cloud nodes.

The shared LTXDirector has different output ports and cannot open local names
inside timeline JSON. Keep its prompt relay, expose visual cues as graph inputs,
and mix the soundtrack in the same 44.1 kHz sample space as the desktop node.
"""
from __future__ import annotations

import copy
import json
import math
from collections import Counter
from pathlib import Path

import av
import numpy as np
from scipy.io import wavfile

from .director_cloud_graph import describe_graph, director_media
from .director_shared_media import prepare_director_anchor


_RATE = 44100
_LOADERS = {"LoadImage": "image", "LoadAudio": "audio", "VHS_LoadVideoFFmpeg": "video"}


def _audio_blocks(path):
    # Pass a stream so a filename is never interpreted as an FFmpeg URL.
    with path.open("rb") as stream, av.open(stream, options={"protocol_whitelist": "pipe"}) as source:
        if not source.streams.audio:
            raise ValueError("An LTX sound cue has no audio track.")
        resampler = av.AudioResampler(format="fltp", layout="stereo", rate=_RATE)
        for frame in source.decode(audio=0):
            for block in resampler.resample(frame):
                yield block.to_ndarray()
        for block in resampler.resample(None):
            yield block.to_ndarray()


def _mix_audio(segments, files, origin, frames, dest):
    # Studio has already retimed audio to fractional 24 fps indices. Rounding
    # to native frames here would move edits at 25, 30, 50 and 60 fps.
    mix = np.zeros((2, math.ceil(frames / 24 * _RATE)), dtype=np.float32)
    for seg in segments:
        start, length, trim = seg["start"] - origin, seg["length"], seg.get("trimStart", 0)
        if not (0 <= start < frames and 0 < length <= frames and 0 <= trim < 1e9):
            raise ValueError("Check the LTX sound cue range and trim.")
        offset = int(start / 24 * _RATE)
        first = int(trim / 24 * _RATE)
        take = min(int(max(1, length) / 24 * _RATE), mix.shape[1] - offset)
        # Stream only as far as the selected end. Do not upload the rest of
        # the source track or normalise overlapping cues independently.
        cursor = written = 0
        try:
            for samples in _audio_blocks(files[seg["audioFile"]]):
                skip = max(0, first - cursor)
                cursor += samples.shape[1]
                chunk = samples[:, skip:skip + take - written]
                if chunk.size:
                    pos = offset + written
                    mix[:, pos:pos + chunk.shape[1]] += chunk
                    written += chunk.shape[1]
                if written == take:
                    break
        except (av.error.FFmpegError, OSError) as exc:
            raise ValueError("Could not read an LTX sound cue. Check its source file.") from exc
        if not written:
            raise ValueError("An LTX sound cue is empty after trimming.")
    if not np.isfinite(mix).all():
        raise ValueError("Invalid samples in the LTX soundtrack.")
    wavfile.write(dest, _RATE, np.ascontiguousarray(mix.T))
    return dest


def _check_plate_guides(graph, images, motion):
    # Reading a plate solely for final compositing is not visual conditioning.
    # A video can feed several LTXVAddGuide nodes, but a repeated use of the
    # same source still needs its own trim/loader for each separate cue.
    sources = {}
    for node in graph.values():
        if node["class_type"] != "LTXVAddGuide":
            continue
        link = node["inputs"]["image"]
        while isinstance(link, list):
            parent = graph[link[0]]
            kind = parent["class_type"]
            if kind in ("VHS_LoadVideoFFmpeg", "LoadImage"):
                sources[link[0]] = parent["inputs"][_LOADERS[kind]]
                break
            if kind not in ("ImageScale", "ImageFromBatch", "GetImagesFromBatchIndexed"):
                break
            link = parent["inputs"]["images" if kind == "GetImagesFromBatchIndexed" else "image"]
    # A prompt boundary may split a held still into several timeline rows.
    visual = {s["imageFile"] for s in images if s.get("guideStrength", 1) > 0}
    videos = Counter(s["videoFile"] for s in motion if s.get("videoStrength", 1) > 0)
    if visual.difference(sources.values()) or videos - Counter(sources.values()):
        raise ValueError("An LTX visual cue is missing its timed plate loader.")


def compile_shared_ltx(graph, input_root, work_dir):
    """Convert a validated native Studio shot to a shared workflow and upload map."""
    if describe_graph(graph, input_root)["engine"] != "ltx":
        raise ValueError("Choose an LTX 2.5 Director timeline.")
    files = director_media(graph, input_root)
    out = copy.deepcopy(graph)
    inputs = out["director"]["inputs"]
    timeline = json.loads(inputs["timeline_data"])
    origin, frames = inputs["start_frame"], inputs["duration_frames"]
    width, height = inputs["custom_width"], inputs["custom_height"]
    if (type(origin) is not int or origin < 0 or not 9 <= frames <= 361 or (frames - 1) % 8
            or width % 32 or height % 32 or inputs.get("resize_method") != "stretch to fit"
            or inputs.get("img_compression", 0) or inputs.get("divisible_by", 32) != 32):
        raise ValueError("Use Studio's native LTX 2.5 frame and canvas settings.")
    if (timeline.get("retakeMode") or timeline.get("overrideAudio") or timeline.get("inpaint_audio")
            or any(inputs.get(k) for k in ("inpaint_audio", "override_audio", "use_custom_audio"))):
        raise ValueError("LTX retakes and audio overrides require Local.")
    work = Path(work_dir)
    work.mkdir(parents=True, exist_ok=True)

    def add(name, kind, **values):
        if name in out:
            raise ValueError("Unexpected duplicate LTX Director node.")
        out[name] = {"class_type": kind, "inputs": values}
        return [name, 0]

    def replace(node_id, ports):
        for node in out.values():
            for key, value in node["inputs"].items():
                if isinstance(value, list) and value[0] == node_id:
                    if value[1] not in ports:
                        raise ValueError("Unsupported LTX Director output port.")
                    node["inputs"][key] = ports[value[1]].copy()

    segments = timeline["segments"]
    images = [s for s in segments if s["type"] == "image"]
    motion = timeline["motionSegments"]
    sounds = timeline["audioSegments"]
    prompts = [s.get("prompt", "").strip().replace("|", " / ") for s in segments]
    lengths = [s["length"] for s in segments]
    cursor = origin
    for seg in segments:
        if seg["start"] != cursor or type(seg["length"]) is not int or seg["length"] < 1:
            raise ValueError("LTX direction segments must cover the shot in timeline order.")
        cursor += seg["length"]
    if (cursor != origin + frames or " | ".join(prompts) != inputs["local_prompts"]
            or ",".join(map(str, lengths)) != inputs["segment_lengths"]):
        raise ValueError("LTX prompt timing does not match the Director timeline.")
    # Earlier Prompt Relay versions omit empty blocks. Match the local
    # multi-prompt fallback explicitly so gaps keep their time allocation.
    if len(prompts) > 1:
        fallback = inputs["global_prompt"].strip()
        if "|" in fallback and not all(prompts):
            raise ValueError("Remove the vertical bar from the global prompt to preserve cue timing.")
        prompts = [p or fallback for p in prompts]
    # Keep the cloud node's common prompt interface only. Its older timeline
    # reader has no window controls or motion output and cannot see local paths.
    relay = {key: inputs[key] for key in (
        "model", "clip", "global_prompt", "duration_frames", "duration_seconds",
        "segment_lengths", "epsilon", "frame_rate", "display_mode", "custom_width",
        "custom_height", "resize_method", "divisible_by", "img_compression",
    )}
    relay.update(local_prompts=" | ".join(prompts), guide_strength="", use_custom_audio=False,
                 timeline_data=json.dumps({"segments": [
                     {"type": "text", "start": seg["start"] - origin, "length": seg["length"], "prompt": p}
                     for seg, p in zip(segments, prompts)
                 ], "audioSegments": [], "motionSegments": []}, separators=(",", ":")))
    out["director"]["inputs"] = relay

    if "guide" in out:
        # The Studio graph already uses explicit LoadImage/VHS and LTXVAddGuide
        # nodes for plates. Only ordinary single-image cues use LTXDirectorGuide.
        guide = out.pop("guide")
        if guide["class_type"] != "LTXDirectorGuide" or motion or guide["inputs"].get("retake_mode"):
            raise ValueError("This LTX placement requires explicit timed plate guides.")
        pos, neg, latent = ["director", 1], ["negative", 0], ["director", 2]
        strengths = [float(s) for s in inputs["guide_strength"].split(",") if s.strip()]
        if len(strengths) != len(images):
            raise ValueError("Check LTX image guide strengths.")
        staged = {}
        for i, (seg, weight) in enumerate(zip(images, strengths)):
            if not 0 <= weight <= 1:
                raise ValueError("Check LTX image guide strength.")
            if not weight:
                continue
            name = "ltx_still_" + str(i)
            source = seg["imageFile"]
            if source not in staged:
                key = "prepared:" + name + ".png"
                files[key] = prepare_director_anchor(files[source], work / (name + ".png"))
                staged[source] = add(name, "LoadImage", image=key)
            image = add(name + "_fit", "ImageScale", image=staged[source], width=width, height=height,
                        upscale_method="bilinear", crop="disabled")
            key = name + "_guide"
            frame = seg["start"] - origin + (seg["length"] - 1 if seg.get("isEndFrame") else 0)
            pos = add(key, "LTXVAddGuide", positive=pos, negative=neg, latent=latent, image=image,
                      vae=["video_vae", 0], frame_idx=frame, strength=weight)
            neg, latent = [key, 1], [key, 2]
        replace("guide", {0: pos, 1: neg, 2: latent, 3: ["director", 0]})
    else:
        # Preserve all native guide frame indices, trimmed source windows,
        # delivery-rate conversions and locked original sections verbatim.
        _check_plate_guides(out, images, motion)

    ports = {i: ["director", i] for i in (0, 1, 2)}
    if sounds:
        if out.get("trim_audio", {}).get("inputs", {}).get("audio") != ["director", 7]:
            raise ValueError("The LTX soundtrack is not connected to the shot.")
        key = "prepared:ltx_mix.wav"
        files[key] = _mix_audio(sounds, files, origin, frames, work / "ltx_mix.wav")
        ports[7] = add("ltx_mix", "LoadAudio", audio=key)
    else:
        ports[3] = add("ltx_audio", "LTXVEmptyLatentAudio", frames_number=frames, frame_rate=24,
                       batch_size=1, audio_vae=["audio_vae", 0])
    replace("director", ports)
    out["video"]["inputs"].update(bit_depth=10, chroma_subsampling="444")
    out["save"] = {"class_type": "SaveVideo", "inputs": {
        "video": ["video", 0], "filename_prefix": "zura/director/ltx/result",
        "format": "mov", "format.codec": "prores",
    }}
    needed = {}
    for node in out.values():
        field = _LOADERS.get(node["class_type"])
        if field:
            key = node["inputs"][field]
            needed[key] = files[key]
    return out, needed
