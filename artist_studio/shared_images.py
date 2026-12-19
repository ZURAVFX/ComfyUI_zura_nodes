"""Native shared Cloud for the two matching, prompt-only Studio image recipes."""

import asyncio
import os
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from time import monotonic

from PIL import Image

from .director_cloud_api import CloudError
from .director_cloud_graph import shot_fingerprint
from .director_cloud_jobs import job_id, public
from .director_shared_api import ORIGIN
from .director_shared_jobs import SharedJobs, recipe, verify_catalogue

_MODELS = {
    "zimage": ("z_image_turbo_bf16.safetensors", "qwen_3_4b.safetensors", "ae.safetensors", "lumina2"),
    "flux2bf16": (
        "flux-2-klein-9b.safetensors",
        "qwen_3_8b_fp4mixed.safetensors",
        "flux2-vae.safetensors",
        "flux2",
    ),
}


def _size(fields, grid):
    width, height = fields.get("width"), fields.get("height")
    if (
        not all(type(n) is int and 256 <= n <= 8192 and n % grid == 0 for n in (width, height))
        or width * height > 8_388_608
    ):
        raise ValueError("Choose a supported image size up to 8 megapixels.")
    return width, height


def compile_image(graph):
    """Reconstruct the known graph, accepting no arbitrary nodes or local paths."""
    if not isinstance(graph, dict) or not 10 <= len(graph) <= 14:
        raise ValueError("Use a plain Studio image prompt without references, edits or LoRAs.")
    clean = {}
    for name, node in graph.items():
        if (
            not isinstance(node, dict)
            or set(node) - {"inputs", "class_type", "_meta"}
            or not isinstance(node.get("inputs"), dict)
            or not isinstance(node.get("_meta", {}), dict)
            or set(node.get("_meta", {})) - {"title"}
            or not isinstance(node.get("_meta", {}).get("title", ""), str)
        ):
            raise ValueError("Unexpected image workflow fields.")
        clean[name] = {"class_type": node.get("class_type"), "inputs": node["inputs"]}

    def fields(name):
        return clean.get(name, {}).get("inputs", {})

    model = next(
        (key for key, bundle in _MODELS.items() if fields("model").get("unet_name") == bundle[0]), None
    )
    if not model:
        raise ValueError("Shared images require Z-Image Turbo or FLUX.2 Klein 9B BF16.")
    unet, text, vae, kind = _MODELS[model]
    prompt = fields("prompt").get("text")
    seed = fields("sample").get("seed") if model == "zimage" else fields("noise").get("noise_seed")
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 65536:
        raise ValueError("Enter an image prompt up to 65,536 characters.")
    if type(seed) is not int or not 0 <= seed <= 2**53 - 1:
        raise ValueError("Choose a non-negative whole seed.")
    width, height = _size(fields("size"), 16)
    expected = {}

    def node(key, cls, **inputs):
        expected[key] = {"class_type": cls, "inputs": inputs}
        return [key, 0]

    base = node("model", "UNETLoader", unet_name=unet, weight_dtype="default")
    encoder = node("text", "CLIPLoader", clip_name=text, type=kind, device="default")
    decoder = node("vae", "VAELoader", vae_name=vae)
    positive = node("prompt", "CLIPTextEncode", clip=encoder, text=prompt)
    negative = node("negative", "ConditioningZeroOut", conditioning=positive)
    latent = node(
        "size",
        "EmptySD3LatentImage" if model == "zimage" else "EmptyFlux2LatentImage",
        width=width,
        height=height,
        batch_size=1,
    )
    if model == "zimage":
        sampling = node("sampling", "ModelSamplingAuraFlow", model=base, shift=3)
        samples = node(
            "sample",
            "KSampler",
            model=sampling,
            positive=positive,
            negative=negative,
            latent_image=latent,
            seed=seed,
            steps=9,
            cfg=1,
            sampler_name="euler",
            scheduler="simple",
            denoise=1,
        )
    else:
        noise = node("noise", "RandomNoise", noise_seed=seed)
        guider = node("guider", "BasicGuider", model=base, conditioning=positive)
        sampler = node("sampler", "KSamplerSelect", sampler_name="euler")
        schedule = node("schedule", "Flux2Scheduler", steps=4, width=width, height=height)
        samples = node(
            "sample",
            "SamplerCustomAdvanced",
            noise=noise,
            guider=guider,
            sampler=sampler,
            sigmas=schedule,
            latent_image=latent,
        )
    image = node("decode", "VAEDecode", samples=samples, vae=decoder)
    if "delivery_size" in clean:
        width, height = _size(fields("delivery_size"), 1)
        image = node(
            "delivery_size",
            "ImageScale",
            image=image,
            upscale_method="lanczos",
            width=width,
            height=height,
            crop="center",
        )
    node("save", "SaveImage", images=image, filename_prefix="zura_images/" + model)
    # Canonical JSON distinguishes True from 1 and false links from integer output slots.
    if recipe(clean, {}) != recipe(expected, {}):
        raise ValueError("The shared recipe does not match this Studio image. Use Local for these settings.")
    report = {
        "model": model,
        "engine": model,
        "width": width,
        "height": height,
        "seed": seed,
        "nodeCount": len(expected),
        "sharedNodeCount": len(expected),
        "mediaCount": 0,
        "sharedMediaCount": 0,
        "bytes": 0,
        "sharedBytes": 0,
    }
    return expected, report


def describe_image(graph, root=None):
    return compile_image(graph)[1]


def _verify_models(workflow, info):
    verify_catalogue(workflow, info)
    for key, field in (("model", "unet_name"), ("text", "clip_name"), ("text", "type"), ("vae", "vae_name")):
        node = workflow[key]
        spec = info[node["class_type"]]["input"]["required"].get(field, [])
        options = (
            spec[0]
            if spec and isinstance(spec[0], list)
            else (spec[1].get("options", []) if len(spec) > 1 and isinstance(spec[1], dict) else [])
        )
        if node["inputs"][field] not in options:
            raise CloudError("Shared Cloud does not list the exact model or text encoder. Choose Local.")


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
        if png.mode == "RGBA" and png.getchannel("A").getextrema() != (255, 255):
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
        if len(self.reviews) >= 12:
            self.reviews.pop(next(iter(self.reviews)))
        ticket = token_hex(32)
        self.reviews[ticket] = (monotonic() + 300, principal, shot_fingerprint(workflow, {}, principal))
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
        _, principal, digest = review
        workflow, report = compile_image(body["graph"])
        if body.get("quality") or shot_fingerprint(workflow, {}, principal) != digest:
            raise ValueError("The image settings changed. Review them again.")
        if (self.root / (identity + ".json")).exists():
            raise ValueError("This image already has a receipt. Check history.")
        record = self.persist(
            {
                "id": identity,
                "endpoint": ORIGIN,
                "principal": principal,
                "approved": digest,
                "graph": workflow,
                "width": report["width"],
                "height": report["height"],
                "status": "preparing",
                "message": "Checking the reviewed image.",
            }
        )
        self.schedule(record)
        return public(record)

    async def stage(self, identity, record, client):
        # The inherited connection also checks the live principal on every request.
        workflow, _ = compile_image(record["graph"])
        if shot_fingerprint(workflow, {}, record["principal"]) != record["approved"]:
            raise ValueError("The reviewed image changed. Review it again.")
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
            if item.get("node_id") == "save" and str(item.get("name", "")).lower().endswith(".png")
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
        self.change(identity, status="succeeded", file=file, progress=1, message="Cloud image saved.")


def register(routes):
    from .director_shared_jobs import register_shared_routes

    register_shared_routes(
        routes, SharedImageJobs, "/zura/studio/image/shared", "image_shared_v1", describe_image
    )
