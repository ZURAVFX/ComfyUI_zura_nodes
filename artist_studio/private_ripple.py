"""Closed private Add/Replace recipes. Cropping, masks and final compositing stay local."""

import json
import re

from .director_cloud_api import CloudError
from .director_shared_jobs import register_shared_routes
from .plate_worker_manifest import H3
from .private_plate import PrivatePlateJobs, pack_guide
from .shared_frames import _integer
from .shared_plate import _SDR, _deliver, _originals, _plate
from .shared_ripple import _workflow as ltx_graph

_FIELDS = {
    "engine",
    "source",
    "startFrame",
    "frameCount",
    "sequenceFps",
    "width",
    "height",
    "anchors",
    "prompt",
    "seed",
    "sourceColour",
    "plateAction",
    "plateH3Fill",
    "plateH3Reference",
    "plateH3ReferenceFrame",
    "plateH3LockSurface",
    "mask",
    "maskProject",
    "maskRevision",
    "rippleStrength",
}
_H3_PROMPT = (
    "Edit propagation: each edited frame shows exactly how that moment of the video should look after the "
    "edit. Apply the same changes to every frame of the clip, before, between and after the edited frames, "
    "so the edit stays consistent through the whole video. Keep the guide video's motion, timing, camera "
    "movement, composition and all unedited content unchanged."
)
_LTX_PROMPT = (
    "Use the reference video for motion, timing, camera movement, composition, and unchanged scene content, "
    "while consistently propagating the visual edit established in the first frame throughout the video."
)


def _require(ok, message="Review the private Add or Replace settings."):
    if not ok:
        raise ValueError(message)


def _plan(c):
    _require(type(c) is dict and c.keys() == _FIELDS)
    _require(c["engine"] in ("h3", "ltx") and c["plateAction"] in ("paint", "replace"))
    h3, masked = c["engine"] == "h3", c["plateH3Fill"]
    addition = masked and c["plateAction"] == "paint"
    _require(type(masked) is bool and type(c["plateH3LockSurface"]) is bool)
    _require(not c["plateH3LockSurface"] or addition)
    start, count, fps = c["startFrame"], c["frameCount"], c["sequenceFps"]
    _require(_integer(start, 0, 2**31 - 1) and _integer(count, 1, 993 if h3 else 985))
    _require(type(fps) in (int, float) and 1 <= fps <= 120)
    _require(_integer(c["seed"], 0, 2**53 - 1) and c["sourceColour"] in (*_SDR, "auto"))
    _require(
        isinstance(c["source"], str)
        and c["source"].strip()
        and isinstance(c["prompt"], str)
        and len(c["prompt"]) <= 12000
    )
    _require(type(c["rippleStrength"]) in (int, float) and 0.1 <= c["rippleStrength"] <= 2)
    grid = 32 if h3 else 64
    _require(
        all(_integer(c[k], 64, 4096) and c[k] % grid == 0 for k in ("width", "height")),
        f"Choose a working canvas on the {grid}-pixel grid.",
    )
    padded = (count + 6) // 8 * 8 + (1 if h3 else 9)
    _require(c["width"] * c["height"] * padded <= 160_000_000, "Trim the clip or reduce the processing size.")
    anchors = c["anchors"]
    mask, project, rev = c["mask"], c["maskProject"], c["maskRevision"]
    reference, frame = c["plateH3Reference"], c["plateH3ReferenceFrame"]
    _require(
        isinstance(anchors, list) and all(x is None or isinstance(x, str) for x in (mask, project, reference))
    )
    if masked:
        _require(h3 and not anchors and bool(mask) != bool(project), "Select one H3 edit mask.")
        if project:
            _require(re.fullmatch("[0-9a-f]{16,32}", project) and _integer(rev, 0, 2**53 - 1))
        else:
            _require(rev is None)
        if reference:
            _require(
                _integer(frame, start, start + count - 1), "Place the reference within the selected range."
            )
            anchors = [{"frame": frame, "file": reference, "colour_space": "srgb_display"}]
        else:
            _require(not addition and frame is None and c["prompt"].strip(), "Add an edited reference frame.")
    else:
        _require(not any((mask, project, reference)) and rev is None and frame is None)
        _require(1 <= len(anchors) <= (16 if h3 else 1))
    for a in anchors:
        _require(type(a) is dict and {"frame", "file"} <= a.keys() <= {"frame", "file", "colour_space"})
        _require(
            isinstance(a["file"], str) and a["file"].strip() and _integer(a["frame"], start, start + count - 1)
        )
        _require(a.get("colour_space") in (*_SDR, None, ""), "Use an SDR edited frame.")
        _require(h3 or a["frame"] == start, "Use the first selected frame for LTX Ripple.")
    _require(len({a["frame"] for a in anchors}) == len(anchors), "Use a different frame for each edit.")
    anchors = sorted(
        ({**a, "strength": 1, "colour_space": a.get("colour_space") or "srgb_display"} for a in anchors),
        key=lambda a: a["frame"],
    )
    return {
        "source": c["source"],
        "colour": c["sourceColour"],
        "start": start,
        "count": count,
        "fps": fps,
        "width": c["width"],
        "height": c["height"],
        "mode": "targeted" if masked else "full",
        "mask": mask,
        "project": project,
        "revision": rev,
        "anchors": anchors,
        "grow": 0,
        "feather": 0,
        "addition": addition,
        "intent": c["plateAction"],
        "seed": c["seed"],
        "strength": c["rippleStrength"],
        "prompt": c["prompt"].strip(),
    }


def _fingerprint(c):
    # Include edits for unmasked Ripple too. Remove's "full" path has no anchors.
    from ..paintout.paintout import resolve_input
    from .director_cloud_graph import shot_fingerprint

    p = _plan(c)
    edits = {a["file"]: resolve_input(a["file"]) for a in p["anchors"]}
    _require(
        all(path.is_file() and path.stat().st_nlink == 1 for path in edits.values()),
        "Choose regular edited frame files.",
    )
    return shot_fingerprint(c, edits, _originals(p))


def _prepare_plate(p):
    if p["mode"] != "targeted":
        return _plate(p)
    from ..paintout.paintout import ZuraPaintoutCrop

    loader, mask = ZuraPaintoutCrop, p["mask"]
    if p["project"]:
        from ..paintout.editor_store import ZuraPaintoutEditorCrop, mask_descriptor

        loader, mask = ZuraPaintoutEditorCrop, mask_descriptor(p["project"], p["revision"])
    return loader().prepare(
        plate_path=p["source"],
        mask_path=mask,
        colour_space=p["colour"],
        start_frame=p["start"],
        frame_count=p["count"],
        sequence_fps=p["fps"],
        context_pixels=128,
        max_crop_side=max(128, p["width"], p["height"]) if p["addition"] else 768,
        repair_grow=0,
        feather_pixels=0,
        processing_mode="SDR (sRGB)",
        framing_mode="Smart crop (experimental)" if p["addition"] else "Full frame (stretch to working size)",
        # Smart crop derives the actual raster from the mask. Its preset fields use a 64 px grid.
        render_width=(p["width"] + 63) // 64 * 64 if p["addition"] else p["width"],
        render_height=(p["height"] + 63) // 64 * 64 if p["addition"] else p["height"],
        mask_black_floor=0.04,
    )[2]


def _graph(c, p):
    if c["engine"] == "ltx":
        graph = ltx_graph({**p, "prompt": _LTX_PROMPT + "\n" + p["prompt"]}, p)
        graph["source"] = {"class_type": "ZuraPlateGuideFile", "inputs": {}}
        return graph

    graph = {}

    def add(key, kind, **inputs):
        graph[key] = {"class_type": kind, "inputs": inputs}
        return [key, 0]

    source = add("source", "ZuraPlateGuideFile")
    masked, addition = c["plateH3Fill"], p["addition"]
    ripple = not addition and bool(p["anchors"])
    edits = add("edits", "ZuraPlateGuideFile") if p["anchors"] else None
    model = add("model", "UNETLoader", unet_name=H3[0], weight_dtype="default")
    if ripple:
        model = add("lora", "LoraLoaderModelOnly", model=model, lora_name=H3[3], strength_model=p["strength"])
    model = add("shift", "MiniMaxH3SigmaShift", model=model, shift_video=12, shift_audio=3)
    model = add("attention", "ModelAttentionBackend", model=model, attention="comfy kitchen attention")
    model = add(
        "sparse",
        "BlockSparseAttention",
        model=model,
        selection="vsa",
        start_percent=0,
        end_percent=1,
        dense_blocks="",
        min_tokens=12288,
        extra_tokens=0,
        sink_conditioning="exact_kv_and_rows",
        verbose=False,
        **{"selection.keep_percent": 10},
    )
    clip = add("text", "CLIPLoader", clip_name=H3[1], type="minimax", device="default")
    vae = add("video_vae", "VAELoader", vae_name=H3[2] if ripple else H3[4])
    schedule_model = model
    if masked:
        patch = add("patch", "ModelPatchLoader", name=H3[6])
        add("mask", "ZuraPlateGuideFile")
        model = add(
            "inpaint",
            "MiniMaxH3FunControlNetApply",
            model=model,
            model_patch=patch,
            vae=vae,
            strength=0.45 if ripple else 1,
            start_percent=0,
            end_percent=1,
            source_video=source,
            mask=["mask", 1],
        )
        if not ripple:
            schedule_model = model
    if ripple:
        guide = add(
            "ripple_guide",
            "ZuraRippleWorkerInputs",
            source=source,
            edits=edits,
            frames=json.dumps([a["frame"] - p["start"] for a in p["anchors"]]),
            start=p["start"],
            count=p["count"],
            fps=p["fps"],
        )
        positive = add(
            "apply",
            "WN_RippleApply",
            clip=clip,
            vae=vae,
            ripple=guide,
            edited_images=["ripple_guide", 1],
            prompt=_H3_PROMPT + ("\n" + p["prompt"] if p["prompt"] else ""),
        )
        latent = ["apply", 1]
    else:
        prompt = (
            ("Use <Image 1> as the visual reference. " if edits else "")
            + (p["prompt"] or "Continue the reference edit throughout the shot.")
            + " Preserve the original framing, camera movement, lighting and unmasked content."
        )
        audio = add("audio_vae", "VAELoader", vae_name=H3[5])
        positive = add(
            "conditioning",
            "MiniMaxH3ReferenceToVideo",
            clip=clip,
            vae=vae,
            audio_vae=audio,
            width=p["width"],
            height=p["height"],
            length=5 + 17 * ((max(0, p["count"] - 5) + 16) // 17),
            ref_image_size="match",
            prompt=prompt,
            **({"ref_images.ref_image_0": edits} if edits else {}),
        )
        latent = ["conditioning", 1]
        if addition:
            positive = add(
                "anchor",
                "MiniMaxH3AddGuide",
                positive=positive,
                latent=latent,
                vae=vae,
                image=edits,
                frame_idx=p["anchors"][0]["frame"] - p["start"],
            )
    noise = add("noise", "RandomNoise", noise_seed=p["seed"])
    sampler = add("sampler", "KSamplerSelect", sampler_name="euler")
    sigmas = add("sigmas", "BasicScheduler", model=schedule_model, scheduler="simple", steps=8, denoise=1)
    guider = add("guider", "BasicGuider", model=model, conditioning=positive)
    sampled = add(
        "sample",
        "SamplerCustomAdvanced",
        noise=noise,
        guider=guider,
        sampler=sampler,
        sigmas=sigmas,
        latent_image=latent,
    )
    image = add("decode", "VAEDecode", samples=sampled, vae=vae)
    image = add("trim", "ImageFromBatch", image=image, batch_index=0, length=p["count"])
    video = add(
        "video",
        "CreateVideo",
        images=image,
        fps=p["fps"],
        bit_depth=10,
        color_space="sRGB",
        codec="none",
        chroma_subsampling="444",
    )
    add(
        "save",
        "SaveVideo",
        video=video,
        filename_prefix="zura/plate/h3",
        format="mov",
        **{"format.codec": "prores"},
    )
    return graph


def describe_private_ripple(c, root=None):
    p = _plan(c)
    graph = _graph(c, p)
    models = {
        v
        for node in graph.values()
        for k, v in node["inputs"].items()
        if k in ("unet_name", "lora_name", "clip_name", "vae_name", "name")
    }
    return {
        "engine": c["engine"],
        "models": sorted(models),
        "nodes": sorted({n["class_type"] for n in graph.values()}),
        "nodeCount": len(graph),
        "frames": p["count"],
        "fps": p["fps"],
        "width": p["width"],
        "height": p["height"],
    }


class PrivateRippleJobs(PrivatePlateJobs):
    async def client(self, refresh=False):
        try:
            return self.settings.check(engine="h3")
        except CloudError:
            return self.settings.check(engine="ltx")

    async def review(self, graph, quality=None):
        report = await super().review(graph, quality)
        # Smart crop dimensions come from the selected mask, not the canvas preset.
        staged = self.reviews[report["fingerprint"]]["workflow"]["source"]["inputs"]
        report.update(width=staged["width"], height=staged["height"])
        return report

    def _describe(self, graph):
        return describe_private_ripple(graph)

    def _originals(self, graph):
        return _fingerprint(graph)

    def _compile(self, graph, folder):
        import torch

        from ..paintout.paintout import ZuraPaintoutAnchors

        p = _plan(graph)
        original = self._originals(graph)
        plate = _prepare_plate(p)
        height, width = plate["padded"]
        if p["addition"]:
            p.update(width=width, height=height)
        _require((width, height) == (p["width"], p["height"]), "Review the current working dimensions.")
        _require(
            width * height * len(plate["_work_images"]) <= 160_000_000,
            "Reduce the working size or trim this clip.",
        )
        workflow = _graph(graph, p)
        files = {}
        anchors = ZuraPaintoutAnchors().load(plate, json.dumps(p["anchors"]))[0] if p["anchors"] else []
        if graph["engine"] == "ltx":
            from ..paintout.ripple import ZuraRippleGuide

            source = ZuraRippleGuide().prepare(plate, anchors)[0]
        else:
            source = plate["_work_images"]
            if anchors:
                pack_guide(workflow, files, folder, "edits", torch.cat([a[1] for a in anchors]))
            if graph["plateH3Fill"]:
                pack_guide(workflow, files, folder, "mask", plate["_work_mask"])
        pack_guide(workflow, files, folder, "source", source)
        _require(self._originals(graph) == original, "Your edit changed. Review the new selection.")
        return workflow, files, original

    def _deliver(self, path, record):
        c = record["plate"]
        p = _plan(c)
        options = {
            "output_name": "ZURA STUDIO/plate",
            "match_context": False,
            "preserve_source_sdr": c["plateH3Fill"],
        }
        if p["addition"]:
            options["preserve_add_surrounds"] = True
            if c["plateH3LockSurface"]:
                options["addition_surface_frame"] = c["plateH3ReferenceFrame"]
        return _deliver(
            path,
            {**record, "plate": p},
            originals=lambda _: self._originals(c),
            plate_factory=_prepare_plate,
            save_options=options,
            delivery_size_from_plate=p["addition"],
        )


def register(routes):
    register_shared_routes(
        routes, PrivateRippleJobs, "/zura/studio/ripple/private", "ripple_private_v1", describe_private_ripple
    )
