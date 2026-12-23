"""Build one source-video-conditioned H3 graph for a whole Studio shot."""

import asyncio
import re

from aiohttp import web

from .h3_quality import h3_steps

from .switch_x_graph import (
    CONTROL, FAST_NATIVE_REFERENCE_SIDE, FAST_REFERENCE_SIDE, FAST_RENDER_SIDE,
    context_budget, context_windows, generation_graph, megapixel_size, model_length,
)
from .switch_x_media import STILLS, active_picture, canvas, input_path, native_count, opened, source_info
from .switch_x_refinement import face_model_path


def processing_size(width, height, config):
    if config.get("method") == "environment" or config.get("environmentSwap"):
        refs = config.get("refs") or []
        # Before this choice existed the first appearance reference set the
        # framing. Preserve that interpretation for previously queued graphs.
        if refs and config.get("mainRatio", "reference") == "reference":
            width, height, _, _ = source_info(input_path(refs[0]))
        gw, gh = megapixel_size(width, height, config.get("mainMegapixels", .60))
        return max(gw, gh), gw, gh
    scale = config.get("scale", "legacy")
    if scale == "legacy":
        side = int(config.get("side", 1024))
        if side not in (512, 768, 1024, 1280, 1920, 3840):
            raise ValueError("Choose a supported H3 processing resolution.")
    else:
        scale = float(scale)
        if not 0.25 <= scale <= 1:
            raise ValueError("Choose a processing resolution between 25% and 100%.")
        side = max(32, round(max(width, height) * scale))
    if config.get("segmented") and config.get("fasterSegments"):
        side = min(side, FAST_RENDER_SIDE)
    _, _, gw, gh = canvas(width, height, side)
    if max(gw, gh) > 4096 or gw * gh > 8_388_608:
        raise ValueError("This size exceeds the H3 canvas. Choose a lower processing resolution.")
    return side, gw, gh


def native_output_size(width, height, side):
    scale = min(1, side / max(width, height))
    return tuple(max(2, 2 * round(size * scale / 2)) for size in (width, height))


def build(config):
    if config.get("method") == "environment":
        config = {**config, "method": "native", "environmentSwap": True, "segmented": True,
                  "fasterSegments": False, "refineSourceFace": False, "openingLook": True}
    source = config["source"]
    path = input_path(source)
    w, h, source_frames, source_rate = source_info(path)
    masked = config.get("method", "masked") == "masked"
    segmented = config.get("segmented", False)
    if not masked and not segmented:
        raise ValueError("Enable segmented rendering for the native SwitchX graph.")
    if masked:
        mask_file = input_path(config["matte"])
        mw, mh, mcount, mask_rate = source_info(mask_file)
        if (mw, mh) != (w, h) or mask_file.suffix.lower() not in STILLS and (
            mcount != source_frames or mask_rate != source_rate
        ):
            raise ValueError("Match the source dimensions, frame count and frame rate, or use a single still matte.")
    if source_frames < 1 or source_frames / source_rate > 20.05:
        raise ValueError("Choose a shot up to 20 seconds long.")
    rate = source_rate if masked else 24
    total = source_frames if masked else native_count(source_frames, source_rate)
    if total < 1:
        raise ValueError("Choose a longer source clip.")
    side, gw, gh = processing_size(w, h, config)
    guidance = float(config.get("structureStrength", 0.96))
    if not 0 <= guidance <= 1:
        raise ValueError("Source detail strength must be between zero and one.")
    refs = config.get("refs", [])
    for ref in refs:
        input_path(ref)
    pins = config.get("pinnedFrames", {}) if masked else {}
    if not isinstance(pins, dict) or any(
        path not in refs or type(number) is not int or not 0 <= number < total
        for path, number in pins.items()
    ):
        raise ValueError(f"Pin each look to a source frame between 0 and {total - 1}.")
    seed = int(config.get("seed", 42))
    steps = h3_steps(config.get("steps"))
    if len(set(pins.values())) != len(pins):
        raise ValueError("Pin one appearance reference per source frame.")
    instruction = config.get("prompt", "").strip()
    if not instruction and refs:
        instruction = ("Use the references to change the scene around the filmed performance." if masked
                       else "Edit <Video 1> using the supplied location and appearance references.")
    if not instruction:
        raise ValueError("Describe the requested change or choose a reference image.")
    audio_file = config.get("selectedAudio")
    if audio_file:
        input_path(audio_file)
    if not masked:
        graph = native_context_graph(config, path, refs, instruction, gw, gh, side,
                                     total, source_frames, seed, steps, audio_file)
        if not config.get("environmentSwap") and not config.get("fasterSegments"):
            width, height = native_output_size(w, h, side)
            if (width, height) != (gw, gh):
                graph["restore_size"] = {"class_type": "ImageScale", "inputs": {
                    "image": ["decode", 0], "width": width, "height": height,
                    "upscale_method": "bicubic", "crop": "disabled"}}
                graph["finish"]["inputs"].update(images=["restore_size", 0], generated_canvas=True)
        return graph
    keep = ({"keep_matte": config["matte"], "keep_channel": config.get("maskChannel", "luma")}
            if config.get("whiteMeans", "keep") == "keep" else {})
    if segmented:
        faster_segments = config.get("fasterSegments", False)
        windows = list(context_windows(
            total, rate, float(config.get("segmentSeconds", 2)), reduce_padding=faster_segments,
        ))
        reference_side = min(FAST_REFERENCE_SIDE, side) if faster_segments else 0
        graph = {}
        shared = {"model", "turbo", "attention", "shift", "vae", "audio_vae",
                  "text", "noise", "sampler", "schedule", "control_weights", "source_audio"}
        shared.update(f"ref_{i}" for i in range(len(refs)))
        previous = None
        for index, (start, count, prefix) in enumerate(windows, 1):
            window = window_graph(config, refs, instruction, gw, gh, side, start, count,
                                  rate, seed, steps, guidance, pins, masked, audio_file, True, reference_side)
            node_ids = {key: key if key in shared else f"segment_{index}_{key}" for key in window}
            for key, node in window.items():
                if key in shared and key in graph:
                    continue
                inputs = {name: [node_ids[value[0]], value[1]] if isinstance(value, list) else value
                          for name, value in node["inputs"].items()}
                graph[node_ids[key]] = {**node, "inputs": inputs}
            guider = graph[node_ids["guide"]]["inputs"]
            if previous:
                anchor = f"segment_{index}_continuity"
                graph[anchor] = {"class_type": "MiniMaxH3AddGuide", "inputs": {
                    "positive": guider["conditioning"], "latent": [node_ids["scene"], 1],
                    "vae": ["vae", 0], "image": [previous, 1], "frame_idx": 0,
                }}
                guider["conditioning"] = [anchor, 0]
                sample = graph[node_ids["sample"]]["inputs"]
                lock = f"segment_{index}_lock_prefix"
                graph[lock] = {"class_type": "ZuraSwitchXLockPrefix", "inputs": {
                    "latent": sample["latent_image"], "continuity": [anchor, 0],
                }}
                sample["latent_image"] = [lock, 0]
            graph[node_ids["sample"]]["_meta"] = {"title": f"Render segment {index} of {len(windows)}"}
            segment = f"segment_{index}_store"
            graph[segment] = {"class_type": "ZuraSwitchXStoreSegment", "inputs": {
                "images": [node_ids["decode"], 0], "discard": prefix, "count": count - prefix,
                **({"previous": [previous, 0], "colour_reference": [previous, 1]} if previous else {}),
            }}
            previous = segment
        graph["finish"] = {"class_type": "ZuraSwitchXDeliverSegments", "inputs": {
            "segments": [previous, 0], "source": source, "side": side, "native": not masked,
            "lossless": bool(config.get("lossless", False)), "audio_file": audio_file or "",
            "source_resolution": bool(faster_segments),
            **keep,
        }}
        return graph

    graph = window_graph(config, refs, instruction, gw, gh, side, 0, total, rate,
                         seed, steps, guidance, pins, masked, audio_file, False)
    graph["finish"] = {
        "class_type": "ZuraSwitchXDeliver",
        "inputs": {"images": ["decode", 0], "source": source, "side": side,
                   "lossless": bool(config.get("lossless", False)), **keep},
    }
    if "selectedAudio" in config:
        graph["finish"]["inputs"]["audio_file"] = audio_file or ""
        graph["finish"]["inputs"]["mute"] = not bool(audio_file)
    return graph


def native_context_graph(config, path, refs, instruction, width, height, side,
                         total, source_frames, seed, steps, audio_file):
    faster = config.get("fasterSegments", False)
    refine_source_face = bool(config.get("refineSourceFace"))
    # The Colab worker provisions its own YuNet model before executing this graph.
    if refine_source_face and config.get("renderTarget") != "colab":
        face_model_path()
    budget = context_budget(24, float(config.get("segmentSeconds", 2)), reduce_padding=faster)
    opening_look = bool(refs and config.get("openingLook"))
    has_source_tag = re.search(r"<Video\s+1>", instruction, re.IGNORECASE)
    if opening_look:
        reference = "the source video" if has_source_tag else "<Video 1>"
        instruction = (
            "Animate <Picture 1> as the full-frame shot. Preserve its subject, framing, set, "
            f"furniture, and lighting throughout. Use {reference} to match the speaker's gesture, "
            "expression, head movement, and timing. " + instruction
        )
    elif not has_source_tag:
        # Match the single-window Ref2VA recipe when the artist only describes the new scene.
        instruction = (
            "Match the performance, screen direction, movement timing and camera framing of <Video 1>. "
            + instruction
        )
    # The moving reference conditions every context window, so give it a compact canvas.
    reference_side = min(FAST_NATIVE_REFERENCE_SIDE, side) if faster else 0
    graph = window_graph(config, refs, instruction, width, height, side, 0, total,
                         24, seed, steps, 0, {}, False, audio_file, True, reference_side)
    source = config["source"]
    if opening_look:
        crop = active_picture(path, source_frames)
        if crop:
            graph["plates"]["inputs"]["active_picture"] = ",".join(map(str, crop))
        graph["opening_look"] = {"class_type": "ZuraSwitchXLookFrame", "inputs": {
            "image": ["ref_0", 0], "source": source, "frame": 0, "side": side,
            "crop_to_fit": True,
        }}
        graph["opening_anchor"] = {"class_type": "MiniMaxH3AddGuide", "inputs": {
            "positive": graph["guide"]["inputs"]["conditioning"], "latent": ["scene", 1],
            "vae": ["vae", 0], "image": ["opening_look", 0], "frame_idx": 0,
        }}
        graph["guide"]["inputs"]["conditioning"] = ["opening_anchor", 0]
    context_length = model_length(max(22, budget))
    # Share a full H3 chunk so subjects have time to carry their motion through a window change.
    context_overlap = 22 if context_length >= 39 else 5
    graph["windowed_model"] = {"class_type": "MiniMaxH3ContextWindows", "inputs": {
        "model": ["shift", 0], "context_length": context_length,
        "context_overlap": context_overlap, "fuse_method": "pyramid", "freenoise": True,
        "split_conds_to_windows": False,
    }}
    graph["guide"]["inputs"]["model"] = ["windowed_model", 0]
    graph["sample"]["_meta"] = {"title": "Denoise the continuous shot"}
    graph["finish"] = {"class_type": "ZuraSwitchXDeliver", "inputs": {
        "images": ["decode", 0], "source": source, "side": side, "native": True,
        "source_resolution": bool(faster), "lossless": bool(config.get("lossless", False)),
        "audio_file": audio_file or "", "mute": not bool(audio_file),
        "lock_opening_geometry": opening_look and not config.get("environmentSwap", False),
        "refine_source_face": refine_source_face,
        **({"generated_canvas": True, "stabilise_framing": bool(config.get("stabiliseFraming", True))}
           if config.get("environmentSwap") else {}),
    }, "_meta": {"title": "Refine source face and export" if refine_source_face else "Export shot"}}
    return graph


def window_graph(config, refs, instruction, gw, gh, side, start, count, rate,
                 seed, steps, guidance, pins, masked, audio_file, segmented, reference_side=0):
    graph = generation_graph(refs, instruction, gw, gh, count, seed, steps, guidance, masked=masked)
    source = config["source"]
    if not masked:
        graph["plates"] = {"class_type": "ZuraSwitchXNativeReference", "inputs": {
            "source": source, "start": start, "count": count,
            **({"reference_side": reference_side} if reference_side else {}),
        }}
        if audio_file:
            add_window_audio(graph, audio_file, start, count, rate)
            audio = ["audio_window", 0]
            graph["scene"]["inputs"]["ref_video_audios.ref_video_audio_0"] = audio
            graph["vocal_guide"] = {"class_type": "MiniMaxH3AddGuide", "inputs": {
                "positive": ["scene", 0], "latent": ["scene", 1], "audio_vae": ["audio_vae", 0],
                "audio": audio, "frame_idx": 0,
            }}
            graph["guide"]["inputs"]["conditioning"] = ["vocal_guide", 0]
        return graph

    role = config.get("whiteMeans", "keep")
    channel = config.get("maskChannel", "luma")
    if role not in ("keep", "replace") or channel not in ("luma", "alpha"):
        raise ValueError("Choose a valid matte meaning and channel.")
    graph["plates"] = {
        "class_type": "ZuraSwitchXGuide",
        "inputs": dict(
            source=source,
            matte=config["matte"],
            start=start,
            count=count,
            side=side,
            white_means=role,
            mask_channel=channel,
        ),
    }
    if reference_side:
        graph["plates"]["inputs"]["reference_side"] = reference_side
    graph["protected_latent"] = {
        "class_type": "ZuraSwitchXProtectedLatent",
        "inputs": {
            "latent": ["scene", 1],
            "source": ["source_latent", 0],
            "replace": ["plates", 1],
            "allow_relight": role == "keep",
        },
    }
    graph["sample"]["inputs"]["latent_image"] = ["protected_latent", 0]
    depth = config.get("depthGuide", False)
    if role == "replace" or depth:
        graph["control_weights"] = {"class_type": "ModelPatchLoader", "inputs": {"name": CONTROL}}
        graph["edit_region"] = {
            "class_type": "MiniMaxH3FunControlNetApply",
            "inputs": {
                "model": ["shift", 0],
                "model_patch": ["control_weights", 0],
                "vae": ["vae", 0],
                "strength": 0.85,
                "start_percent": 0.0,
                "end_percent": 0.9,
            },
        }
        graph["structure"]["inputs"]["model"] = ["edit_region", 0]
    if role == "replace":
        graph["plates"]["inputs"]["neutralize_replacement"] = True
        margin = int(config.get("replacementMargin", 8))
        if not 0 <= margin <= 128:
            raise ValueError("Choose an edit margin from 0 to 128 pixels.")
        edit = ["plates", 1]
        if margin:
            graph["edit_margin"] = {
                "class_type": "GrowMask",
                "inputs": {"mask": edit, "expand": margin, "tapered_corners": True},
            }
            edit = ["edit_margin", 0]
        graph["edit_region"]["inputs"].update(source_video=["plates", 0], mask=edit)
        graph["protected_latent"]["inputs"]["replace"] = edit
        graph["structure"]["inputs"]["replace"] = edit
    if depth:
        graph["depth"] = {
            "class_type": "DepthAnythingV2Preprocessor",
            "inputs": {
                "image": ["plates", 0],
                "ckpt_name": "depth_anything_v2_vitl.pth",
                "resolution": 512,
            },
        }
        graph["edit_region"]["inputs"]["control_video"] = ["depth", 0]
    positive = ["scene", 0]
    for path, number in sorted(pins.items(), key=lambda pair: pair[1]):
        if not start <= number < start + count:
            continue
        slot = refs.index(path)
        key = f"look_{slot}"
        graph[key] = {
            "class_type": "ZuraSwitchXLookFrame",
            "inputs": {
                "image": [f"ref_{slot}", 0],
                "source": source,
                "frame": number,
                "side": side,
            },
        }
        graph[key + "_pin"] = {
            "class_type": "MiniMaxH3AddGuide",
            "inputs": {
                "positive": positive,
                "vae": ["vae", 0],
                "latent": ["scene", 1],
                "image": [key, 0],
                "frame_idx": number - start,
            },
        }
        positive = [key + "_pin", 0]
    graph["guide"]["inputs"]["conditioning"] = positive
    if audio_file:
        if segmented:
            add_window_audio(graph, audio_file, start, count, rate)
            audio = ["audio_window", 0]
        else:
            graph["source_audio"] = {"class_type": "LoadAudio", "inputs": {"audio": audio_file}}
            graph["shot_audio"] = {"class_type": "TrimAudioDuration", "inputs": {
                "audio": ["source_audio", 0], "start_index": 0, "duration": float(count / rate),
            }}
            audio = ["shot_audio", 0]
        if rate != 24:
            graph["audio_clock"] = {
                "class_type": "ZuraComfyLinkRateAudio",
                "inputs": {"audio": audio, "speed": 24 / float(rate)},
            }
            audio = ["audio_clock", 0]
        graph["vocal_lock"] = {
            "class_type": "ZuraH3LockReferenceAudio",
            "inputs": {
                "latent": ["protected_latent", 0],
                "audio_vae": ["audio_vae", 0],
                "audio": audio,
            },
        }
        graph["sample"]["inputs"]["latent_image"] = ["vocal_lock", 0]
    return graph


def add_window_audio(graph, file, start, count, rate):
    graph["source_audio"] = {"class_type": "LoadAudio", "inputs": {"audio": file}}
    graph["audio_window"] = {"class_type": "ZuraSwitchXAudioWindow", "inputs": {
        "audio": ["source_audio", 0], "start": float(start / rate),
        "duration": float(model_length(count) / rate), "source_duration": float(count / rate),
    }}


def register(routes):
    from .switch_x_selection import preview_selection, reviewed_inputs
    from ..media_source import require_same_origin
    from .subject_detail import detail_graph, review_graph

    @routes.post("/zura/studio/switch-x/review")
    async def import_review(request):
        from ..media_source import require_same_origin

        require_same_origin(request)
        try:
            config = await request.json()
            result = await asyncio.to_thread(reviewed_inputs, config["project"])
            return web.json_response(result)
        except (ValueError, KeyError, OSError, TypeError) as exc:
            return web.json_response({"error": str(exc)}, status=400)

    @routes.get("/zura/studio/switch-x/selection")
    async def selection(request):
        try:
            body = await asyncio.to_thread(preview_selection, dict(request.query))
            return web.Response(
                body=body, content_type="image/jpeg", headers={"Cache-Control": "no-store"}
            )
        except (ValueError, KeyError, OSError, TypeError, StopIteration) as exc:
            return web.json_response({"error": str(exc)}, status=400)

    @routes.post("/zura/studio/switch-x/source")
    async def native_source(request):
        try:
            config = await request.json()
            path = input_path(config["source"])
            width, height, count, rate = await asyncio.to_thread(source_info, path)
            with opened(path) as media:
                has_audio = bool(media.streams.audio)
            side, gw, gh = await asyncio.to_thread(processing_size, width, height, config)
            ow, oh = ((gw, gh) if config.get("method") == "environment"
                      else native_output_size(width, height, side))
            return web.json_response(
                {
                    "width": gw,
                    "height": gh,
                    "sourceWidth": width,
                    "sourceHeight": height,
                      "outputWidth": ow,
                      "outputHeight": oh,
                    "frames": count,
                    "fps": float(rate),
                    "duration": float(count / rate),
                    "hasAudio": has_audio,
                    "fasterSegments": bool(config.get("segmented") and config.get("fasterSegments")),
                }
            )
        except (ValueError, KeyError, OSError, TypeError, IndexError) as exc:
            return web.json_response({"error": str(exc)}, status=400)

    @routes.post("/zura/studio/switch-x/graph")
    async def graph(request):
        try:
            config = await request.json()
            return web.json_response({"graph": await asyncio.to_thread(build, config)})
        except (ValueError, KeyError, OSError, TypeError, IndexError) as exc:
            return web.json_response({"error": str(exc)}, status=400)

    @routes.post("/zura/studio/switch-x/subject-detail/review")
    async def subject_review(request):
        require_same_origin(request)
        try:
            config = await request.json()
            return web.json_response({"graph": await asyncio.to_thread(review_graph, config["plate"])})
        except (ValueError, KeyError, OSError, TypeError) as exc:
            return web.json_response({"error": str(exc)}, status=400)

    @routes.post("/zura/studio/switch-x/subject-detail/graph")
    async def subject_graph(request):
        require_same_origin(request)
        try:
            config = await request.json()
            prompt, size = await asyncio.to_thread(detail_graph, config["review"], config["megapixels"],
                                                   config.get("seconds", 4.1), config.get("performance"),
                                                   config.get("face"), config.get("pose"), config.get("dialogue"),
                                                   steps=h3_steps(config.get("steps")))
            return web.json_response({"graph": prompt, **size})
        except (ValueError, KeyError, OSError, TypeError, IndexError) as exc:
            return web.json_response({"error": str(exc)}, status=400)
