"""Reviewed native image generation and edits on shared Comfy Cloud."""

import asyncio
import os
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from time import monotonic

from aiohttp import web
from PIL import Image, ImageOps

from .director_cloud_api import CloudError
from .director_cloud_graph import shot_fingerprint
from .director_cloud_jobs import job_id, public
from .director_cloud_routes import local_request
from .director_shared_api import ORIGIN, SharedClient, credentials
from .director_shared_jobs import SharedJobs, recipe, verify_catalogue
from .shared_image_graph import _MODELS, _PANORAMA_ADAPTER, _QWEN_PANORAMA_ADAPTER, compile_image


def describe_image(graph, root=None):
    return compile_image(graph)[1]


def _available(info, kind, field, value):
    schema = info.get(kind) or {}
    if schema.get("api_node"):
        return False
    spec = schema.get("input", {}).get("required", {}).get(field, [])
    options = (
        spec[0]
        if spec and isinstance(spec[0], list)
        else (spec[1].get("options", []) if len(spec) > 1 and isinstance(spec[1], dict) else [])
    )
    return isinstance(options, list) and value in options


def _catalogue(info):
    """Return only Studio IDs. Private model names never leave the server."""
    ready = []
    for key, (unet, text, vae, kind, _) in _MODELS.items():
        required = [
            ("UNETLoader", "unet_name", unet + ".safetensors"),
            ("CLIPLoader", "clip_name", text + ".safetensors"),
            ("CLIPLoader", "type", kind),
            ("VAELoader", "vae_name", vae + ".safetensors"),
        ]
        if kind == "flux3":
            required.append(("CLIPLoader", "clip_name", "qwen3.5_9b_flux3_prompt_upsampler_w4a8.safetensors"))
        if key == "ph3edit":
            required.extend(
                [
                    ("CLIPLoader", "clip_name", "p-h3-image_prompt_upsampler_w4a8.safetensors"),
                    ("LoraLoaderBypassModelOnly", "lora_name", "p-h3-image_lora_bf16.safetensors"),
                ]
            )
        if key == "qwen2511":
            required.append(
                (
                    "LoraLoaderModelOnly",
                    "lora_name",
                    "Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors",
                )
            )
        if all(_available(info, *item) for item in required):
            ready.append(key)
    return {
        "configured": True,
        "models": ready,
        "panoramaAdapter": _available(info, "LoraLoaderModelOnly", "lora_name", _PANORAMA_ADAPTER),
        "qwenPanoramaAdapter": "qwen21edit" in ready
        and _available(info, "LoraLoaderModelOnly", "lora_name", _QWEN_PANORAMA_ADAPTER),
    }


def _verify_models(workflow, info):
    verify_catalogue(workflow, info)
    loaders = {
        "UNETLoader": ("unet_name",),
        "CLIPLoader": ("clip_name", "type"),
        "VAELoader": ("vae_name",),
        "LoraLoaderModelOnly": ("lora_name",),
        "LoraLoaderBypassModelOnly": ("lora_name",),
    }
    for node in workflow.values():
        kind = node["class_type"]
        for field in loaders.get(kind, ()):
            if not _available(info, kind, field, node["inputs"][field]):
                raise CloudError("Missing from the shared model library: " + node["inputs"][field])


def _prepare(workflow, report, root, folder, principal):
    """Match LoadImage's oriented RGB pixels. Never send file names, EXIF or embedded workflows."""
    files = {}
    for index in range(1, report["mediaCount"] + 1):
        key = f"reference_{index}"
        source = root / workflow[key]["inputs"]["image"]
        try:
            if (
                source.resolve() != source
                or not source.is_relative_to(root)
                or source.is_symlink()
                or not source.is_file()
                or source.stat().st_nlink != 1
                or not 0 < source.stat().st_size <= 64 * 1024**2
            ):
                raise ValueError("Use a regular input image up to 64 MB.")
            report["bytes"] += source.stat().st_size
            with Image.open(source, formats=["PNG", "JPEG", "WEBP"]) as image:
                if (
                    getattr(image, "n_frames", 1) != 1
                    or max(image.size) > 16384
                    or image.width * image.height > 32 * 1024**2
                    or image.mode not in ("RGB", "RGBA", "L", "P")
                ):
                    raise ValueError("Use a single SDR still within 32 MP for each reference.")
                if (
                    "transparency" in image.info
                    or image.mode == "RGBA"
                    and image.getchannel("A").getextrema() != (255, 255)
                ):
                    raise ValueError("Flatten transparent references before using Cloud.")
                rgb = ImageOps.exif_transpose(image).convert("RGB")
                if (
                    index == 1
                    and report["model"] == "qwen21edit"
                    and "custom_image_lora_1" in workflow
                    and rgb.width != rgb.height * 2
                ):
                    raise ValueError("Use a 2:1 panorama guide with Pano360.")
                rgb.info.clear()
                target = folder / f"{key}.png"
                rgb.save(target, compress_level=1)
                files[key] = target
                report["sharedBytes"] += target.stat().st_size
                if report["sharedBytes"] > 256 * 1024**2:
                    raise ValueError("Choose smaller references. The prepared images exceed 256 MB.")
        except (
            OSError,
            RuntimeError,
            SyntaxError,
            Image.DecompressionBombError,
        ) as exc:
            raise ValueError(f"Image {index} is missing or unreadable. Add it again.") from exc
    return files, shot_fingerprint(workflow, files, principal)


def _verify_png(path, record):
    with Image.open(path, formats=["PNG"]) as png:
        if (
            png.size != (record["width"], record["height"])
            or png.mode not in ("RGB", "RGBA")
            or getattr(png, "n_frames", 1) != 1
            or "transparency" in png.info
        ):
            raise ValueError("Expected a single SDR image at the reviewed size.")
        png.verify()
    with Image.open(path, formats=["PNG"]) as png:
        png.load()
        if png.mode == "RGBA":
            # Qwen Image 2.1 decodes a native alpha channel, even on photographic edits.
            # Preserve it just as Local does, but reject an entirely invisible result.
            alpha = png.getchannel("A").getextrema()
            if alpha[1] == 0 or (record.get("model") != "qwen21edit" and alpha[0] != 255):
                raise ValueError("Unexpected transparency in the shared PNG.")


class SharedImageJobs(SharedJobs):
    async def review(self, graph, quality=None):
        if quality:
            raise ValueError("Image sampling follows the selected local recipe.")
        workflow, report = compile_image(graph)
        async with self.compiling, await self.client(True) as client:
            principal = await client.principal()
            # Never upload the prompt when checking the catalogue or account.
            _verify_models(workflow, await client._json("GET", "/api/object_info"))
            with TemporaryDirectory() as temp:
                _, digest = await asyncio.to_thread(
                    _prepare, workflow, report, self.inputs, Path(temp), principal
                )
        if len(self.reviews) >= 12:
            self.reviews.pop(next(iter(self.reviews)))
        ticket = token_hex(32)
        self.reviews[ticket] = (
            monotonic() + 300,
            principal,
            recipe(workflow, {}),
            digest,
        )
        asyncio.get_running_loop().call_later(300, self.reviews.pop, ticket, None)
        return dict(report, configured=True, fingerprint=ticket)

    async def begin(self, identity, body):
        job_id(identity)
        if body.get("confirmUpload") is not True or body.get("confirmSpend") is not True:
            raise ValueError("Review the prompt and confirm the credit charge first.")
        token = body.get("fingerprint")
        review = self.reviews.pop(token, None) if isinstance(token, str) else None
        if not review or review[0] < monotonic():
            raise ValueError("This review is expired or already used. Check your history first.")
        _, principal, graph_id, digest = review
        workflow, report = compile_image(body["graph"])
        if body.get("quality") or recipe(workflow, {}) != graph_id:
            raise ValueError("The image settings changed. Review them again.")
        if (self.root / (identity + ".json")).exists():
            raise ValueError("This image already has a receipt. Check history.")
        record = self.persist(
            {
                "id": identity,
                "endpoint": ORIGIN,
                "principal": principal,
                "approved": digest,
                "model": report["model"],
                "graph": workflow,
                "outputNode": "save_layer" if report["layered"] else "save",
                "width": report["sourceWidth"] if report["layered"] else report["width"],
                "height": report["sourceHeight"] if report["layered"] else report["height"],
                "status": "preparing",
                "message": "Checking the reviewed image.",
            }
        )
        self.schedule(record)
        return public(record)

    async def stage(self, identity, record, client):
        # The inherited connection also checks the live principal on every request.
        workflow, report = compile_image(record["graph"])
        with TemporaryDirectory() as temp:
            files, digest = await asyncio.to_thread(
                _prepare, workflow, report, self.inputs, Path(temp), record["principal"]
            )
            if digest != record["approved"]:
                raise ValueError("This image or its references changed. Review again before sending.")
            for index, (key, path) in enumerate(files.items(), 1):
                if self.canceled_before_submit(identity):
                    return
                self.change(identity, message=f"Uploading image {index} of {len(files)}.")
                workflow[key]["inputs"]["image"] = await client.upload(path, f"{identity}-{index}.png")
        return workflow

    async def refresh_result(self, client, identity, remote):
        result = await client.status(remote)
        state = result.get("status")
        record = self.read(identity)
        if state in ("failed", "canceled", "expired"):
            self.change(
                identity,
                status="canceled" if state == "canceled" else "failed",
                message=(result.get("error") or {}).get("message") or f"Cloud image job {state}.",
            )
            return
        if state in ("queued", "running", "canceling"):
            if record.get("cancel_requested") and state == "queued":
                state = "canceling"
            self.change(
                identity,
                status=state,
                progress=(result.get("progress") or {}).get("value"),
                message={
                    "queued": "Waiting for a shared GPU.",
                    "canceling": "Checking cancellation.",
                    "running": "Generating your image on Comfy Cloud.",
                }[state],
            )
            return
        if state != "succeeded":
            raise CloudError("Unrecognised shared image job state.")
        files = [
            item
            for item in result.get("outputs", [])
            if item.get("node_id") == record.get("outputNode", "save")
            and str(item.get("name", "")).lower().endswith(".png")
        ]
        folder = self.outputs / "zura_images" / "shared" / identity
        path = folder / "result.png"
        try:
            if len(files) != 1 or folder.resolve() != folder:
                raise ValueError("Expected a single PNG in the local image output folder.")
            folder.mkdir(parents=True, exist_ok=True)
            with TemporaryDirectory(dir=folder) as temp:
                downloaded = Path(temp) / "result.png"
                await client.download(files[0], downloaded)
                await asyncio.to_thread(_verify_png, downloaded, record)
                os.replace(downloaded, path)
        except (ValueError, OSError, SyntaxError, Image.DecompressionBombError):
            self.change(
                identity,
                status="unknown",
                canRecover=True,
                manualRecovery=False,
                message="The image rendered, but the PNG could not be verified or saved. Retry recovery without another render.",
            )
            return
        file = {
            "filename": path.name,
            "subfolder": folder.relative_to(self.outputs).as_posix(),
            "type": "output",
        }
        self.change(
            identity,
            status="succeeded",
            file=file,
            progress=1,
            message="Cloud image saved.",
        )


def register(routes):
    from .director_shared_jobs import register_shared_routes

    @routes.get("/zura/studio/image/shared/models")
    async def image_models(request):
        local_request(request)
        try:
            async with SharedClient(await asyncio.to_thread(credentials)) as client:
                await client.principal()
                result = _catalogue(await client._json("GET", "/api/object_info"))
        except CloudError as exc:
            result = {"configured": False, "reason": str(exc)}
        return web.json_response(result, headers={"Cache-Control": "no-store"})

    register_shared_routes(
        routes,
        SharedImageJobs,
        "/zura/studio/image/shared",
        "image_shared_v1",
        describe_image,
    )
