"""Read-only resolution of a published LTX adapter in the signed-in workspace."""

import re

from .director_cloud_api import CloudError


async def resolve_adapter(client, info, kind, repo, revision, filename, size, sha256):
    name = filename.rsplit("/", 1)[-1]
    field = info.get(kind, {}).get("input", {}).get("required", {}).get("lora_name", [])
    options = (
        field[0]
        if field and isinstance(field[0], list)
        else (field[1].get("options") if len(field) > 1 and isinstance(field[1], dict) else [])
    )
    if isinstance(options, list) and name in options:
        return name
    offset = 0
    for _ in range(10):
        page = await client._json(
            "GET",
            "/api/assets",
            params={
                "include_tags": "models,loras",
                "name_contains": name,
                "limit": 100,
                "offset": offset,
            },
        )
        if not isinstance(page, dict) or not isinstance(page.get("assets"), list):
            raise CloudError("Check the Comfy Cloud model library and try again.")
        for asset in page["assets"]:
            if not isinstance(asset, dict) or asset.get("size") != size:
                continue
            meta, path = asset.get("metadata"), asset.get("loader_path")
            pinned = isinstance(meta, dict) and (
                meta.get("repo_id"),
                meta.get("revision"),
                meta.get("filepath"),
            ) == (repo, revision, filename)
            if not pinned and asset.get("hash") not in (sha256, sha256 + ".safetensors"):
                continue
            if isinstance(path, str) and re.fullmatch(r"(?:[A-Za-z0-9_.-]+__)?" + re.escape(name), path):
                return path
        if not page.get("has_more") or not page["assets"]:
            break
        offset += len(page["assets"])
    raise CloudError(
        f"Import {name} into the loras folder in your Comfy Cloud Model Library, then review again. "
        f"Model link: https://huggingface.co/{repo}/resolve/{revision}/{filename}"
    )
