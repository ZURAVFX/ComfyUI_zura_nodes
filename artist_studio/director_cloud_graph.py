"""Validate native Director graphs and resolve the source media used on the local timeline."""
from __future__ import annotations

import copy
import hashlib
import json
import re
from pathlib import Path, PurePosixPath, PureWindowsPath


_NODES = {
    "MiniMaxH3DirectorCS", "UNETLoader", "CLIPLoader", "VAELoader", "LoraLoaderModelOnly",
    "ModelAttentionBackend", "MiniMaxH3AddGuide", "TrimAudioDuration", "BasicGuider",
    "BasicScheduler", "KSamplerSelect", "RandomNoise", "SamplerCustomAdvanced", "VAEDecode",
    "VAEDecodeAudio", "CreateVideo", "ZuraSaveProRes4444", "LoadImage", "ImageFromBatch",
    "ImageScale", "VHS_LoadVideoFFmpeg", "GetImagesFromBatchIndexed", "BatchImagesNode",
    "RepeatImageBatch", "LTXDirector", "LTXDirectorGuide", "LTXVAddGuide", "CLIPTextEncode",
    "LTXVAudioVAEEncode", "LTXVAudioVAEDecode", "SolidMask", "SetLatentNoiseMask",
    "LTXVConcatAVLatent", "CFGGuider", "ManualSigmas", "LTXVSeparateAVLatent",
    "LTXVCropGuides", "VAEDecodeTiled",
}
_MODEL_INPUTS = {
    "UNETLoader": ("unet_name", {
        "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
        "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    }),
    "LoraLoaderModelOnly": ("lora_name", {
        "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
        "minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors",
    }),
    "CLIPLoader": ("clip_name", {"qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"}),
    "VAELoader": ("vae_name", {"minimax_h3_video_vae_int8_convrot.safetensors", "minimax_h3_audio_vae_fp32.safetensors"}),
}
_LTX_MODELS = {
    "UNETLoader": ("unet_name", {"ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors"}),
    "CLIPLoader": ("clip_name", {"gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors"}),
    "VAELoader": ("vae_name", {"ltx-2.5-video-vae-conv-bf16.safetensors", "ltx-2.5-audio-vae-bf16.safetensors"}),
}
_ENGINES = {"MiniMaxH3DirectorCS": "h3", "LTXDirector": "ltx"}
_MAX_ASSETS = 128
_LOADERS = {"LoadImage": ("image", "image"), "VHS_LoadVideoFFmpeg": ("video", "video")}
_SUFFIXES = {
    "image": {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".exr", ".avif"},
    "audio": {".wav", ".wave", ".mp3", ".flac", ".ogg", ".opus", ".m4a", ".aac", ".aiff", ".aif", ".wma", ".webm"},
    "video": {".mp4", ".mov", ".m4v", ".mkv", ".webm", ".mxf", ".avi", ".mpg", ".mpeg", ".mts", ".m2ts", ".wmv"},
}
_TRACKS = {
    "segments": ("image", "imageFile", {"guideStrength", "isEndFrame"}),
    "audioSegments": ("audio", "audioFile", {"trimStart", "audioDurationFrames", "fileName"}),
    "motionSegments": ("video", "videoFile", {"trimStart", "videoStrength", "resampleMode", "fileName"}),
}
_TIMELINE_KEYS = {
    *_TRACKS, "mainTrackEnabled", "audioTrackEnabled", "motionTrackEnabled", "propHeight",
    "globalPropHeight", "showFilenames", "overrideAudio", "inpaint_audio", "global_prompt",
    "retake_global_prompt", "retakeMode", "retakeStart", "retakeLength", "retakePrompt",
    "retakeStrength", "retakeVideo", "normalStartFrame", "normalDurationFrames", "reference_mode",
}


def _media_name(value, kind):
    if (not isinstance(value, str) or not value or len(value) > 4096 or "\\" in value
            or ":" in value or PureWindowsPath(value).drive or any(ord(char) < 32 for char in value)
            or any(part in {"", ".", ".."} or part.endswith((" ", ".")) for part in value.split("/"))):
        raise ValueError("Director media must use a relative file inside ComfyUI's input folder.")
    if PurePosixPath(value).suffix.lower() not in _SUFFIXES[kind]:
        raise ValueError(f"Unsupported Director {kind} file type.")
    return value


def _timeline_media(data):
    if not isinstance(data, dict) or data.keys() - _TIMELINE_KEYS or data.get("retakeVideo") is not None:
        raise ValueError("Unsupported H3 Director cloud timeline.")
    for track, (kind, field, extra) in _TRACKS.items():
        rows = data.get(track)
        if not isinstance(rows, list):
            raise ValueError(f"Director timeline is missing {track}.")
        for row in rows:
            allowed = {"id", "start", "length", "type", "prompt", field} | extra
            if not isinstance(row, dict) or row.keys() - allowed or any(isinstance(v, (list, dict)) for v in row.values()):
                raise ValueError(f"Unsupported media row in Director {track}.")
            if track == "segments" and row.get("type") == "text" and field not in row:
                continue
            if row.get("type") != kind:
                raise ValueError(f"Unexpected cue type in Director {track}.")
            yield row, field, _media_name(row.get(field), kind)


def _inspect(graph):
    if not isinstance(graph, dict):
        raise ValueError("An H3 Director API graph is required.")
    director = graph.get("director")
    if not isinstance(director, dict) or director.get("class_type") not in _ENGINES or not 4 <= len(graph) <= 4096:
        raise ValueError("Select a native H3 or LTX Director shot.")
    engine = _ENGINES[director["class_type"]]
    model_inputs = _MODEL_INPUTS if engine == "h3" else _LTX_MODELS
    for node_id, expected in (("model", "UNETLoader"),
                              ("video", "CreateVideo"), ("save", "ZuraSaveProRes4444")):
        node = graph.get(node_id)
        if not isinstance(node, dict) or node.get("class_type") != expected:
            raise ValueError("A native Director output graph is required.")
    direct = []
    for node_id, node in graph.items():
        if not isinstance(node_id, str) or not isinstance(node, dict):
            raise ValueError("Invalid Director graph node.")
        kind, inputs = node.get("class_type"), node.get("inputs")
        if not isinstance(kind, str) or kind not in _NODES or not isinstance(inputs, dict):
            raise ValueError(f"Unsupported Director node {node_id}.")
        if kind in _ENGINES and node_id != "director":
            raise ValueError("Expected one H3 Director timeline.")
        if kind == "ZuraSaveProRes4444" and (node_id != "save" or inputs.get("video") != ["video", 0]
                                             or inputs.get("filename_prefix") != f"zura/director/{engine}/result"):
            raise ValueError("Unexpected Director output.")
        if kind == "LTXDirectorGuide" and inputs.get("ic_lora_name") != "None":
            raise ValueError("Only the native Director guide recipe can run on this worker.")
        if kind in _MODEL_INPUTS:
            if kind not in model_inputs:
                raise ValueError("A loader belongs to a different Director engine.")
            key, names = model_inputs[kind]
            if not isinstance(inputs.get(key), str) or inputs[key] not in names:
                raise ValueError(f"Unexpected {engine.upper()} Director model for {node_id}.")
        for value in inputs.values():
            if isinstance(value, dict) or (isinstance(value, list) and
                    (len(value) != 2 or not isinstance(value[0], str) or value[0] not in graph
                     or type(value[1]) is not int or value[1] < 0)):
                raise ValueError(f"Invalid Director node input on {node_id}.")
        if kind in _LOADERS:
            key, media_kind = _LOADERS[kind]
            direct.append((node_id, key, _media_name(inputs.get(key), media_kind)))
    raw = graph["director"]["inputs"].get("timeline_data")
    if not isinstance(raw, str):
        raise ValueError("Director timeline must be a JSON string.")
    timeline = json.loads(raw)
    return direct, timeline, list(_timeline_media(timeline))


def director_media(graph, input_root):
    """Return only the regular input files used in this shot, including timeline-only cues."""
    direct, _, timeline = _inspect(graph)
    root = Path(input_root).resolve()
    files = {}
    for _, _, relative in direct + timeline:
        if relative in files:
            continue
        source = root / relative
        path = source.resolve()
        if (not path.is_relative_to(root) or not path.is_file() or path != source or source.is_symlink()
                or source.stat().st_nlink != 1):
            raise ValueError(f"Director media is missing or outside ComfyUI's input folder: {relative}")
        files[relative] = path
    return files

def _embedded_names(rows):
    names = list(dict.fromkeys(name for _, _, name in rows))
    if len(names) > _MAX_ASSETS:
        raise ValueError("Too many distinct files in this Director shot.")
    return names


class ZuraDirectorTimelineAssets:
    """Apply v2 worker-resolved paths inside the Director node's JSON string.

    The worker resolves core/ASSET objects in node inputs, but cannot see
    inside serialized JSON. This node changes file references only. No media
    is opened here and no prompt text is searched or interpolated.
    """
    CATEGORY = "Zura/Director"
    RETURN_TYPES = ("STRING",)
    FUNCTION = "resolve"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"timeline": ("STRING", {})},
                "optional": {f"asset_{i}": ("STRING", {}) for i in range(_MAX_ASSETS)}}

    def resolve(self, timeline, **files):
        data = json.loads(timeline)
        rows = list(_timeline_media(data))
        names = _embedded_names(rows)
        if files.keys() != {f"asset_{i}" for i in range(len(names))}:
            raise ValueError("Incomplete Director timeline media on worker.")
        mapping = {name: files[f"asset_{i}"] for i, name in enumerate(names)}
        for row, field, name in rows:
            row[field] = _media_name(mapping[name], row["type"])
        return (json.dumps(data, ensure_ascii=False, separators=(",", ":")),)


def bind_director_media(graph, handles):
    """Preserve local graph semantics. Only media names become v2 handles."""
    workflow = copy.deepcopy(graph)
    direct, data, rows = _inspect(workflow)
    if set(handles) != {name for _, _, name in direct + rows}:
        raise ValueError("The uploaded media do not match the Director shot.")
    for node, field, name in direct:
        workflow[node]["inputs"][field] = handles[name]
    if rows:
        helper = "zura_timeline_assets"
        if helper in graph:
            raise ValueError("Unexpected Director media helper in input.")
        fields = {f"asset_{i}": handles[name] for i, name in enumerate(_embedded_names(rows))}
        # Preserve repeated file references and display names. Do not send
        # local directories as opaque JSON when the worker only needs aliases.
        aliases = {name: f"asset-{i}{PurePosixPath(name).suffix}" for i, name in enumerate(_embedded_names(rows))}
        for row, field, name in rows:
            row[field] = aliases[name]
        fields["timeline"] = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        workflow[helper] = {"class_type": "ZuraDirectorTimelineAssets", "inputs": fields}
        workflow["director"]["inputs"]["timeline_data"] = [helper, 0]
    return workflow


def describe_graph(graph, inputs):
    media = director_media(graph, inputs)
    direct, _, rows = _inspect(graph)
    _embedded_names(rows)
    director = graph["director"]["inputs"]
    if type(director.get("duration_frames")) is not int or not 1 <= director["duration_frames"] <= 362:
        raise ValueError("Invalid native Director shot length.")
    if director.get("frame_rate") != 24:
        raise ValueError("The native Director sampling rate must be 24 fps.")
    for key in ("custom_width", "custom_height"):
        if type(director.get(key)) is not int or not 256 <= director[key] <= 4096:
            raise ValueError("Invalid Director canvas.")
    if director["custom_width"] * director["custom_height"] > 8_388_608:
        raise ValueError("The Director canvas is too large.")
    if not isinstance(director.get("global_prompt"), str) or not director["global_prompt"].strip():
        raise ValueError("Describe the shot first.")
    # Local Director uploads have two namespaces. Never accept a filename from
    # an unrelated workflow or an arbitrary file in ComfyUI's input folder.
    for name in media:
        if not re.fullmatch(r"(?:zura_director/[^/]+|genj_studio/[a-f0-9]{32}/reference\.[A-Za-z0-9]+)", name):
            raise ValueError("Re-add the media using Director before uploading.")
    # Prevent asset injection through a disconnected loader. Reject any
    # metadata other than the local editor's display titles.
    visited = set()
    active = set()

    def visit(key):
        if key in active:
            raise ValueError("Unexpected cycle in the Director workflow.")
        if key in visited:
            return
        active.add(key)
        node = graph[key]
        meta = node.get("_meta", {})
        if (node.keys() - {"class_type", "inputs", "_meta"} or not isinstance(meta, dict)
                or meta.keys() - {"title"} or not isinstance(meta.get("title", ""), str)):
            raise ValueError("Unexpected metadata in Director workflow.")
        for value in node["inputs"].values():
            if isinstance(value, list):
                visit(value[0])
        active.remove(key)
        visited.add(key)

    visit("save")
    if set(graph) != visited or not {"model", "director", "sample", "video"} <= visited:
        raise ValueError("Use a connected Director workflow without detached nodes.")
    nodes = {n["class_type"] for n in graph.values()}
    if rows:
        nodes.add("ZuraDirectorTimelineAssets")
    models = sorted({n["inputs"][_MODEL_INPUTS[n["class_type"]][0]]
                     for n in graph.values() if n["class_type"] in _MODEL_INPUTS})
    return {"engine": _ENGINES[graph["director"]["class_type"]], "models": models,
            "nodes": sorted(nodes), "nodeCount": len(graph),
            "mediaCount": len(media), "bytes": sum(p.stat().st_size for p in media.values())}


def shot_fingerprint(graph, media, endpoint):
    """Bind consent to the exact graph, endpoint and media bytes."""
    stamp = hashlib.sha256(json.dumps([endpoint, graph], sort_keys=True, allow_nan=False,
                                     separators=(",", ":")).encode())
    for name, path in sorted(media.items()):
        with path.open("rb") as stream:
            hasher = hashlib.sha256()
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                hasher.update(chunk)
            digest = hasher.hexdigest()
        stamp.update(json.dumps([name, digest]).encode())
    return stamp.hexdigest()
