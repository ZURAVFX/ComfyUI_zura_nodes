"""Studio Remove. Only the fixed SDR LTX recipe and selected working pixels leave this machine."""

import asyncio
import json
import re
from fractions import Fraction
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from time import monotonic

from .director_cloud_api import CloudError
from .director_cloud_graph import shot_fingerprint
from .director_cloud_jobs import job_id, public
from .director_shared_api import ORIGIN
from .director_shared_graph import bind_shared_media
from .director_shared_jobs import (
    SharedJobs,
    recipe,
    register_shared_routes,
    verify_catalogue,
)

_STOCK = "ltx23-obscura_remova.safetensors"
_ADAPTERS = {
    "full": "ltx-2.5-22b-ic-lora-clean-plate-1.0.safetensors",
    "targeted": "LTX23_Obscura_Remova_v1.safetensors",
}
_SDR = ("srgb_display", "rec709_oetf", "rec709_gamma24")


def _integer(n, low, high):
    return type(n) is int and low <= n <= high


def describe_plate(plan, root=None):
    keys = {
        "stock",
        "mode",
        "source",
        "start",
        "count",
        "width",
        "height",
        "fps",
        "colour",
        "seed",
        "prompt",
        "grow",
        "feather",
        "block",
        "anchors",
        "mask",
        "project",
        "revision",
    }
    if not isinstance(plan, dict) or set(plan) != keys or plan["mode"] not in ("targeted", "full"):
        raise ValueError("Choose a Studio Remove recipe.")
    if type(plan["stock"]) is not bool or (plan["stock"] and plan["mode"] != "targeted"):
        raise ValueError("The stock Obscura adapter is available only for masked removal.")
    w, h, n = plan["width"], plan["height"], plan["count"]
    if (
        not _integer(w, 64, 4096)
        or not _integer(h, 64, 4096)
        or w % 64
        or h % 64
        or not _integer(n, 1, 993)
        or not _integer(plan["start"], 0, 100000)
        or type(plan["fps"]) not in (float, int)
        or not 1 <= plan["fps"] <= 120
        or plan["colour"] not in (*_SDR, "auto")
        or not _integer(plan["seed"], 0, 2**53 - 1)
        or not isinstance(plan["source"], str)
        or not plan["source"]
        or not isinstance(plan["prompt"], str)
        or not 1 <= len(plan["prompt"].strip()) <= 32000
    ):
        raise ValueError("Check the SDR source, prompt, seed, processing size and clip range.")
    padded = ((n + 6) // 8) * 8 + 1
    if w * h * padded > 160_000_000:
        raise ValueError("Trim the shot or reduce processing resolution for local Cloud preparation.")
    anchors = plan["anchors"]
    if not isinstance(anchors, list) or len(anchors) > 64:
        raise ValueError("Use up to 64 clean frames.")
    if not all(isinstance(plan[k], str) for k in ("mask", "project")):
        raise ValueError("Check the mask source.")
    if plan["mode"] == "targeted":
        if (
            not anchors
            or not all(_integer(plan[k], 0, 256) for k in ("grow", "feather"))
            or not (_integer(plan["block"], 8, 512) or _integer(plan["block"], 0, 0))
        ):
            raise ValueError("Check the clean frames, mask size and feather.")
        if plan["project"]:
            if (
                not re.fullmatch("[a-f0-9]{16,32}", plan["project"])
                or not _integer(plan["revision"], 0, 2**53 - 1)
                or plan["mask"]
            ):
                raise ValueError("Review the current mask revision.")
        elif not isinstance(plan["mask"], str) or not plan["mask"]:
            raise ValueError("Select a removal mask.")
        for a in anchors:
            if (
                not isinstance(a, dict)
                or not {"frame", "strength", "file"} <= a.keys()
                or a.keys() - {"frame", "strength", "file", "enabled", "colour_space"}
                or not isinstance(a["file"], str)
                or a.get("enabled", True) is not True
                or not _integer(a["frame"], -1, 100992)
                or type(a["strength"]) not in (int, float)
                or not 0 < a["strength"] <= 1
            ):
                raise ValueError("Check each clean frame and strength.")
    elif (
        anchors
        or plan["mask"]
        or plan["project"]
        or plan["revision"] is not None
        or any(not _integer(plan[k], 0, 0) for k in ("grow", "feather", "block"))
    ):
        raise ValueError("Full clean plates do not accept masks or clean frames.")
    return {
        "mode": plan["mode"],
        "width": w,
        "height": h,
        "frames": n,
        "padded": padded,
        "fps": plan["fps"],
        "mediaCount": 1 + int(bool(anchors)) + len(anchors),
        "seed": plan["seed"],
    }


def _workflow(plan, adapter):
    """Mirror buildPaintoutRepairGraph. The desktop supplies Take and performs Uncrop."""
    report = describe_plate(plan)
    n = report["padded"]
    targeted = plan["mode"] == "targeted"
    graph = {}

    def node(key, kind, **inputs):
        graph[key] = {"class_type": kind, "inputs": inputs}
        return [key, 0]

    def video(key):
        return node(
            key,
            "VHS_LoadVideoFFmpeg",
            video=key + ".mov",
            force_rate=0,
            custom_width=0,
            custom_height=0,
            frame_load_cap=n,
            start_time=0,
            format="None",
        )

    source = video("source")
    model = node(
        "model",
        "UNETLoader",
        unet_name="ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors",
        weight_dtype="default",
    )
    lora = node(
        "lora",
        "LoraLoaderModelOnly" if targeted else "LTXICLoRALoaderModelOnly",
        model=model,
        lora_name=adapter,
        strength_model=1.25 if targeted else 1,
    )
    text = node(
        "text",
        "CLIPLoader",
        clip_name="gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors",
        type="ltxv",
        device="default",
    )
    positive = node("positive", "CLIPTextEncode", clip=text, text=plan["prompt"])
    negative = node(
        "negative",
        "CLIPTextEncode",
        clip=text,
        text=(
            "blurry, low resolution, ugly, garbled mess, compression artifacts, glitch, stop motion, still image, pixelated, robotic voice, oversaturated"
            if targeted
            else "people, person, pedestrian, human, cyclist, car, taxi, vehicle, bicycle, ghosting, blurry, distorted, jitter"
        ),
    )
    vae = node("video_vae", "VAELoader", vae_name="ltx-2.5-video-vae-conv-bf16.safetensors")
    fp32 = node("float_vae", "LTXVVAEForceFloat32", vae=vae)
    audio_vae = node("audio_vae", "VAELoader", vae_name="ltx-2.5-audio-vae-bf16.safetensors")
    cond = node(
        "conditioning",
        "LTXVConditioning",
        positive=positive,
        negative=negative,
        frame_rate=plan["fps"],
    )
    latent = node(
        "latent",
        "EmptyLTXVLatentVideo",
        width=plan["width"],
        height=plan["height"],
        length=n,
        batch_size=1,
    )
    extra = {}
    if targeted:
        mask = node("mask", "ImageToMask", image=video("mask_video"), channel="red")
        mask = node("grow_mask", "GrowMask", mask=mask, expand=32, tapered_corners=True)
        if plan["block"]:
            mask = node(
                "block_mask",
                "BlockifyMask",
                masks=mask,
                block_size=plan["block"],
                device="gpu",
            )
        extra["attention_mask"] = node("invert_mask", "InvertMask", mask=mask)
    common = {
        "vae": fp32,
        "latent_downscale_factor": 1,
        "crop": "disabled",
        "use_tiled_encode": False,
        "tile_size": 256,
        "tile_overlap": 64,
    }
    node(
        "guide",
        "LTXAddVideoICLoRAGuideAdvanced",
        positive=cond,
        negative=["conditioning", 1],
        latent=latent,
        image=source,
        frame_idx=0,
        strength=1,
        attention_strength=1,
        use_streaming=False,
        tile_frames=97,
        **common,
        **extra,
    )
    last = "guide"
    for i, (index, strength) in enumerate(_positions(plan)):
        image = node(f"clean_{i}", "LoadImage", image=f"clean_{i}.png")
        key = f"anchor_{i}"
        node(
            key,
            "LTXAddVideoICLoRAGuide",
            positive=[last, 0],
            negative=[last, 1],
            latent=[last, 2],
            image=image,
            frame_idx=index,
            strength=strength,
            **common,
        )
        last = key
    audio = node(
        "audio",
        "LTXVEmptyLatentAudio",
        audio_vae=audio_vae,
        frames_number=n,
        frame_rate=plan["fps"],
        batch_size=1,
    )
    combined = node("combine", "LTXVConcatAVLatent", video_latent=[last, 2], audio_latent=audio)
    sample = node(
        "sample",
        "KSampler",
        model=lora,
        positive=[last, 0],
        negative=[last, 1],
        latent_image=combined,
        seed=plan["seed"],
        steps=8,
        cfg=1,
        sampler_name="euler_ancestral",
        scheduler="linear_quadratic",
        denoise=1,
    )
    separate = node("separate", "LTXVSeparateAVLatent", av_latent=sample)
    node(
        "crop_guides",
        "LTXVCropGuides",
        positive=[last, 0],
        negative=[last, 1],
        latent=separate,
    )
    decode = node(
        "decode",
        "VAEDecodeTiled",
        samples=["crop_guides", 2],
        vae=fp32,
        tile_size=512,
        overlap=64,
        temporal_size=128,
        temporal_overlap=32,
    )
    trimmed = node("trim", "ImageFromBatch", image=decode, batch_index=0, length=plan["count"])
    output = node(
        "video",
        "CreateVideo",
        images=trimmed,
        fps=plan["fps"],
        bit_depth=10,
        chroma_subsampling="444",
    )
    node(
        "save",
        "SaveVideo",
        video=output,
        filename_prefix="zura/plate/result",
        format="mov",
        **{"format.codec": "prores"},
    )
    return graph


def _positions(plan):
    rows = sorted(
        (
            a["frame"] - plan["start"] if a["frame"] != -1 else plan["count"] - 1,
            a["strength"],
        )
        for a in plan["anchors"]
    )
    if len({f for f, _ in rows}) != len(rows) or any(not 0 <= f < plan["count"] for f, _ in rows):
        raise ValueError("Choose distinct clean frames inside the selected clip.")
    return rows


def _options(info, node, key):
    field = info.get(node, {}).get("input", {}).get("required", {}).get(key, [])
    if field and isinstance(field[0], list):
        return field[0]
    if field and field[0] == "COMFY_DYNAMICCOMBO_V3":
        return [row["key"] for row in field[1]["options"]]
    return field[1].get("options", []) if len(field) > 1 else []


async def _adapter(client, info, mode, stock):
    name = _ADAPTERS[mode]
    loader = "LTXICLoRALoaderModelOnly" if mode == "full" else "LoraLoaderModelOnly"
    if stock:
        if mode != "targeted" or _STOCK not in _options(info, loader, "lora_name"):
            raise CloudError("Stock Obscura is unavailable. Choose the Studio adapter or Local.")
        return _STOCK
    if name in _options(info, loader, "lora_name"):
        return name
    from ..paintout.model_downloads import CATALOG

    model = next(row for row in CATALOG[mode]["files"] if row["filename"] == name)
    result = await client._json(
        "GET",
        "/api/assets",
        params={"include_tags": "models,loras", "name_contains": name, "limit": 100},
    )
    for asset in result.get("assets", []):
        meta = asset.get("metadata") or {}
        pinned = (meta.get("repo_id"), meta.get("revision"), meta.get("filepath"))
        if (
            asset.get("size") == model["size_bytes"]
            and (
                asset.get("hash") == model["sha256"] + ".safetensors"
                or pinned == (model["repo"], model["revision"], name)
            )
            and re.fullmatch(r"[a-zA-Z0-9_.-]+[.]safetensors", asset.get("loader_path") or "")
        ):
            return asset["loader_path"]
    url = f"https://huggingface.co/{model['repo']}/resolve/{model['revision']}/{name}"
    alternative = " Or choose Cloud stock Obscura in Layers & settings." if mode == "targeted" else ""
    raise CloudError(
        f"Import the approved {name} into loras in the Comfy Cloud Model Library, then review again. {url}{alternative}"
    )


def _verify(graph, info):
    # An account-specific LoRA may not be in the global schema. _adapter already validated it.
    verify_catalogue({k: v for k, v in graph.items() if k != "lora"}, info)
    for node in graph.values():
        kind = node["class_type"]
        schema = info.get(kind)
        if not schema or schema.get("api_node"):
            raise CloudError(f"Cloud cannot run {kind}. Use Local.")
        for field in schema["input"]["required"]:
            if field == "codec" and "format.codec" in node["inputs"]:
                continue
            if field not in node["inputs"]:
                raise CloudError(f"Cloud requires a different {kind} recipe. Use Local.")
            if field in ("lora_name", "image", "video") or isinstance(node["inputs"][field], list):
                continue
            options = _options(info, kind, field)
            if (options or field in ("unet_name", "clip_name", "vae_name")) and node["inputs"][
                field
            ] not in options:
                raise CloudError(f"Cloud does not list the required {kind} setting for {field}. Use Local.")


def _originals(plan):
    from ..paintout import paintout as pp

    originals = {}
    start, count = plan["start"], plan["count"]

    def collect(desc):
        if desc["kind"] == "video":
            paths = [desc["path"]]
        else:
            paths = desc["files"] if desc["count"] == 1 else desc["files"][start : start + count]
            paths = paths + desc.get("protection_files", [])[start : start + count]
        for path in paths:
            file = pp.resolve_input(path)
            if not file.is_file() or file.stat().st_nlink != 1:
                raise ValueError("Select regular media files for this plate.")
            originals[str(file)] = file

    source = pp.describe(plan["source"])
    if (
        pp.selected_space(source, plan["colour"]) not in _SDR
        or source["count"] < start + count
        or abs(source.get("fps", plan["fps"]) - plan["fps"]) > 0.00001
    ):
        raise ValueError("Reload the SDR clip and check its frame rate and trim.")
    collect(source)
    if plan["mode"] == "targeted":
        from ..paintout.editor_store import mask_descriptor

        collect(
            mask_descriptor(plan["project"], plan["revision"]) if plan["project"] else pp.describe(plan["mask"])
        )
        for item in plan["anchors"]:
            collect(pp.describe(item["file"]))
    return shot_fingerprint(plan, originals, ORIGIN)


def _plate(plan):
    from ..paintout import paintout as pp

    loader, args = pp.ZuraPaintoutFullFrame, {}
    if plan["project"]:
        from ..paintout.editor_store import ZuraPaintoutEditorCrop, mask_descriptor

        loader = ZuraPaintoutEditorCrop
        args["mask_path"] = mask_descriptor(plan["project"], plan["revision"])
    elif plan["mask"]:
        loader, args["mask_path"] = pp.ZuraPaintoutCrop, plan["mask"]
    return loader().prepare(
        plate_path=plan["source"],
        colour_space=plan["colour"],
        start_frame=plan["start"],
        frame_count=plan["count"],
        sequence_fps=plan["fps"],
        context_pixels=128,
        max_crop_side=768,
        repair_grow=plan["grow"],
        feather_pixels=plan["feather"],
        processing_mode="SDR (sRGB)",
        framing_mode="Full frame (stretch to working size)",
        render_width=plan["width"],
        render_height=plan["height"],
        **args,
    )[2]


def _movie(path, frames, fps):
    """PNG in MOV preserves RGB and binary masks. No audio or metadata from the source."""
    import av
    import numpy as np

    with av.open(str(path), "w") as movie:
        video = movie.add_stream("png", rate=Fraction(str(fps)).limit_denominator(100000))
        video.width, video.height = frames.shape[2], frames.shape[1]
        video.pix_fmt = "rgb24"
        for pixels in frames:
            a = np.rint(pixels.numpy().clip(0, 1) * 255).astype(np.uint8)
            if a.ndim == 2:
                a = np.repeat(a[..., None], 3, axis=-1)
            movie.mux(video.encode(av.VideoFrame.from_ndarray(a, format="rgb24")))
        movie.mux(video.encode())


def _prepare(plan, folder):
    from PIL import Image

    from ..paintout.paintout import ZuraPaintoutAnchors

    source = _originals(plan)
    plate = _plate(plan)
    files = {"source.mov": folder / "source.mov"}
    _movie(files["source.mov"], plate["_work_images"], plan["fps"])
    if plan["mode"] == "targeted":
        files["mask_video.mov"] = folder / "mask_video.mov"
        _movie(files["mask_video.mov"], plate["_work_mask"], plan["fps"])
        anchors, _ = ZuraPaintoutAnchors().load(plate, json.dumps(plan["anchors"]))
        if [(f, s) for f, _, s in anchors] != _positions(plan):
            raise ValueError("Check the timing of your clean frames.")
        for index, (_, image, _) in enumerate(anchors):
            name = f"clean_{index}.png"
            files[name] = folder / name
            Image.fromarray(image[0].clamp(0, 1).mul(255).round().byte().numpy()).save(files[name])
    if source != _originals(plan):
        raise ValueError("The plate changed during preparation. Review again.")
    return files, source


def _deliver(
    path, record, *, originals=None, plate_factory=None, save_options=None, delivery_size_from_plate=False
):
    import av
    import folder_paths
    import torch

    from ..paintout.paintout import ZuraPaintoutUncrop
    from .hdr_prores import inspect_prores4444, make_sdr_preview

    plan = record["plate"]
    if (originals or _originals)(plan) != record["source"]:
        raise ValueError("The original footage or mask changed. Restore the reviewed files before recovery.")

    def delivery_plate():
        plate = (plate_factory or _plate)(plan)
        plate.pop("_work_images", None)
        plate.pop("_work_mask", None)
        return plate

    plate = delivery_plate() if delivery_size_from_plate else None
    height, width = plate["padded"] if plate is not None else (plan["height"], plan["width"])
    inspect_prores4444(path)
    with av.open(str(path)) as src:
        video = src.streams.video[0]
        if (
            video.frames != plan["count"]
            or (video.width, video.height) != (width, height)
            or not video.average_rate
            or abs(float(video.average_rate) - plan["fps"]) > 0.001
        ):
            raise ValueError("Cloud output size, rate or frame count differs from the reviewed plate.")
        decoded = torch.empty((plan["count"], video.height, video.width, 3), dtype=torch.float32)
        count = 0
        # Check cadence against the worker's own clock before conforming to the
        # source. A correct average rate can hide a short frame beside a long one.
        first_time = None
        for frame in src.decode(video=0):
            if count >= plan["count"] or (frame.width, frame.height) != (
                video.width,
                video.height,
            ):
                raise ValueError("Unexpected frame in the Cloud plate.")
            if frame.pts is None or not frame.time_base:
                raise ValueError("The Cloud plate is missing frame timestamps.")
            timestamp = frame.pts * frame.time_base
            if first_time is None:
                first_time = timestamp
            if abs(timestamp - first_time - count / video.average_rate) > frame.time_base:
                raise ValueError("The Cloud plate has uneven frame timing. Check the worker export.")
            decoded[count] = torch.from_numpy(frame.to_ndarray(format="rgb48le")).float() / 65535
            count += 1
        if count != plan["count"]:
            raise ValueError("The downloaded plate is incomplete.")
    options = {
        "output_name": "paintout/studio",
        "precision": "float32",
        "match_context": plan.get("mode") == "targeted",
        "export_format": "SDR video",
        "motion_preview": False,
        **(save_options or {}),
    }
    result = ZuraPaintoutUncrop().save(decoded, plate if plate is not None else delivery_plate(), **options)
    output = result["ui"]
    master = next(
        (f for f in output.get("images", []) if f["filename"].lower().endswith(".mov")),
        None,
    )
    if not master:
        raise ValueError("The local master could not be saved.")
    movie = Path(folder_paths.get_output_directory()) / master["subfolder"] / master["filename"]
    preview = make_sdr_preview(movie)
    output["images"].append({"filename": preview.name, "subfolder": master["subfolder"], "type": "output"})
    return {k: output.get(k, []) for k in ("images", "zura_exports", "text")}


class SharedPlateJobs(SharedJobs):
    async def review(self, graph, quality=None):
        if quality:
            raise ValueError("Use the standard Studio Remove settings.")
        report = describe_plate(graph)
        self.root.mkdir(parents=True, exist_ok=True)
        temp = TemporaryDirectory(dir=self.root, prefix="review-")
        try:
            async with self.compiling, await self.client(True) as client:
                principal = await client.principal()
                info = await client._json("GET", "/api/object_info")
                adapter = await _adapter(client, info, graph["mode"], graph["stock"])
                workflow = _workflow(graph, adapter)
                _verify(workflow, info)
                files, source = await asyncio.to_thread(_prepare, graph, Path(temp.name))
                digest = await asyncio.to_thread(shot_fingerprint, workflow, files, principal)
            if len(self.reviews) >= 3:
                self.expire(next(iter(self.reviews)))
            ticket = token_hex(32)
            self.reviews[ticket] = {
                "temp": temp,
                "expires": monotonic() + 300,
                "workflow": workflow,
                "files": files,
                "source": source,
                "identity": recipe(graph, {}),
                "principal": principal,
                "digest": digest,
            }
            asyncio.get_running_loop().call_later(300, self.expire, ticket)
            return dict(
                report,
                configured=True,
                adapter=adapter,
                fingerprint=ticket,
                sharedMediaCount=len(files),
                sharedBytes=sum(p.stat().st_size for p in files.values()),
            )
        except BaseException:
            temp.cleanup()
            raise

    async def begin(self, identity, body):
        job_id(identity)
        if body.get("confirmUpload") is not True or body.get("confirmSpend") is not True:
            raise ValueError("Review the upload and confirm the credit charge.")
        token = body.get("fingerprint")
        review = self.reviews.pop(token, None) if isinstance(token, str) else None
        if not review:
            raise ValueError("Review expired or already used. Check your existing jobs.")
        try:
            graph = body["graph"]
            if (
                review["expires"] < monotonic()
                or recipe(graph, body.get("quality", {})) != review["identity"]
                or (self.root / (identity + ".json")).exists()
            ):
                raise ValueError(
                    "The plate changed or this job already exists. Check history before reviewing again."
                )
            record = self.persist(
                {
                    "id": identity,
                    "endpoint": review.get("endpoint", ORIGIN),
                    "principal": review["principal"],
                    "approved": review["digest"],
                    "source": review["source"],
                    "plate": graph,
                    "status": "preparing",
                    "message": "Checking the reviewed plate.",
                }
            )
            self.staged[identity] = (review, graph)
            self.schedule(record)
            return public(record)
        except BaseException:
            review["temp"].cleanup()
            raise

    async def stage(self, identity, record, client):
        if identity not in self.staged:
            raise ValueError("Studio restarted before upload. Review the plate again.")
        review, graph = self.staged[identity]
        workflow, files = review["workflow"], review["files"]
        if (
            await asyncio.to_thread(_originals, graph) != review["source"]
            or await asyncio.to_thread(shot_fingerprint, workflow, files, record["principal"])
            != record["approved"]
        ):
            raise ValueError("The plate or mask changed. Review again before uploading.")
        handles = {}
        for index, (key, path) in enumerate(files.items()):
            if self.canceled_before_submit(identity):
                return
            self.change(identity, message=f"Uploading plate input {index + 1} of {len(files)}.")
            handles[key] = await client.upload(path, f"{identity}-{index}{path.suffix}")
        return bind_shared_media(workflow, handles)

    def _deliver(self, path, record):
        return _deliver(path, record)

    async def refresh_result(self, client, identity, remote):
        result = await client.status(remote)
        state = result.get("status")
        if state in ("failed", "expired", "canceled"):
            self.change(
                identity,
                status="canceled" if state == "canceled" else "failed",
                message=(result.get("error") or {}).get("message") or f"Cloud plate {state}.",
            )
            return
        if state in ("queued", "running", "canceling"):
            if state == "queued" and self.read(identity).get("cancel_requested"):
                state = "canceling"
            self.change(
                identity,
                status=state,
                message=f"Cloud plate {state}.",
                progress=(result.get("progress") or {}).get("value"),
            )
            return
        if state != "succeeded":
            raise CloudError("Unrecognised Cloud job state.")
        files = [
            f
            for f in result.get("outputs", [])
            if f.get("node_id") == "save" and str(f.get("name")).lower().endswith(".mov")
        ]
        try:
            if len(files) != 1:
                raise ValueError("Expected one Cloud plate.")
            self.change(
                identity,
                message="Restoring the original size, matte and audio locally.",
            )
            with TemporaryDirectory(dir=self.root) as temp:
                path = Path(temp) / "result.mov"
                await client.download(files[0], path)
                output = await asyncio.to_thread(self._deliver, path, self.read(identity))
        except (ValueError, OSError, RuntimeError) as exc:
            reason = str(exc) if type(exc) is ValueError else "Check storage and the original media."
            self.change(
                identity,
                status="unknown",
                canRecover=True,
                manualRecovery=False,
                message=f"Cloud rendering finished. {reason} Retry recovery without another render.",
            )
            return
        self.change(
            identity,
            status="succeeded",
            file=output,
            progress=1,
            message="Plate saved locally.",
        )

    def change(self, identity, **values):
        if values.get("status") in ("failed", "succeeded", "canceled"):
            values.update(plate=None)
        return super().change(identity, **values)


def register(routes):
    from .private_plate import PrivatePlateJobs, describe_private

    register_shared_routes(
        routes, PrivatePlateJobs, "/zura/studio/plate/private", "plate_private_v1", describe_private
    )
    register_shared_routes(
        routes,
        SharedPlateJobs,
        "/zura/studio/plate/shared",
        "plate_shared_v1",
        describe_plate,
    )
