"""Resolve the eight-step Ref2VA LoRA in the signed-in shared Cloud workspace."""

import re

from .director_cloud_api import CloudError


_NAME = "minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors"
_REPO = "RunningHubAI/rh-minimax-h3-dmd-ref2va-8step-turbo-pruned.safetensors-lora"
_REVISION = "6148d2ca231f5b86acc3016d337c25717b203f5c"
_SOURCE = f"https://huggingface.co/{_REPO}/resolve/{_REVISION}/{_NAME}"
_SIZE = 2285989092
# Received for the pinned file from the Cloud model catalogue. Asset UUIDs vary by workspace.
_CATALOGUE_HASH = "c39cda318c209ce87b550b7c3f0009cbc70522b66b4e642bee308a067dcd54c3.safetensors"


def _exact_loader_path(asset):
    if not isinstance(asset, dict):
        return None
    metadata = asset.get("metadata")
    if not isinstance(metadata, dict):
        metadata = {}
    pinned_source = (metadata.get("repo_id"), metadata.get("revision"), metadata.get("filepath"))
    if asset.get("size") != _SIZE or (asset.get("hash") != _CATALOGUE_HASH and
                                      pinned_source != (_REPO, _REVISION, _NAME)):
        return None
    path = asset.get("loader_path")
    if isinstance(path, str) and re.fullmatch(r"[A-Za-z0-9_.-]+\.safetensors", path):
        return path
    return None


async def prepare_shared_models(workflow, client):
    """Bind the account's Ref2VA import before any shot media is sent. FL2VA uses stock models."""
    loaders = []
    for node in workflow.values():
        if node.get("class_type") != "LoraLoaderModelOnly":
            continue
        inputs = node["inputs"]
        name = inputs.get("lora_name")
        if isinstance(name, str) and (name == _NAME or name.endswith("__" + _NAME)):
            loaders.append(inputs)
    if not loaders:
        return

    offset = 0
    for _ in range(10):
        result = await client._json("GET", "/api/assets", params={
            "include_tags": "models,loras", "name_contains": _NAME, "limit": 100, "offset": offset,
        })
        assets = result.get("assets") if isinstance(result, dict) else None
        if not isinstance(assets, list):
            raise CloudError("Comfy Cloud returned an unreadable model library.")
        for asset in assets:
            path = _exact_loader_path(asset)
            if path:
                for inputs in loaders:
                    inputs["lora_name"] = path
                return
        if not assets or not result.get("has_more"):
            break
        offset += len(assets)
    else:
        raise CloudError("The Comfy Cloud model library did not finish listing H3 adapters. Check the model library and retry.")
    raise CloudError("For H3 motion references, import the eight-step Ref2VA LoRA in the Comfy "
                     f"Cloud Model Library, choose the loras folder, then retry. Model link: {_SOURCE}")
