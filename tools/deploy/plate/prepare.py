"""Generate an offline private Plate worker candidate. Never deploy or sign in."""

import argparse
import hashlib
import importlib.util
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACK = "zura_plate_worker_v1"
_spec = importlib.util.spec_from_file_location(
    "plate_worker_manifest", ROOT / "artist_studio/plate_worker_manifest.py"
)
manifest = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(manifest)
_REPOS = {
    "ltx": [
        ("Lightricks/ComfyUI-LTXVideo", "220e1d45aa0469f518e982102fca4dca92a61862"),
        ("kijai/ComfyUI-KJNodes", "996b010ae4613ae0743121ace5975830dcf8e6af"),
    ],
    "h3": [("WepeNerd/ComfyUI-WepeNerd", "a333adf90a764eb0852a34fd31c5b13e68346860")],
}
_EXPORT = {
    "frames": {
        "class_type": "EmptyImage",
        "inputs": {"width": 128, "height": 72, "batch_size": 4, "color": 8421504},
    },
    "video": {
        "class_type": "CreateVideo",
        "inputs": {
            "images": ["frames", 0],
            "fps": 24,
            "bit_depth": 10,
            "chroma_subsampling": "444",
            "codec": "none",
            "color_space": "sRGB",
        },
    },
    "save": {
        "class_type": "SaveVideo",
        "inputs": {
            "video": ["video", 0],
            "filename_prefix": "zura/plate/check",
            "format": "mov",
            "format.codec": "prores",
        },
    },
}


def _local_files(engines):
    # Do not ship local routes, file selectors, upload credentials, installers or media.
    files = {
        "artist_studio/__init__.py": b"",
        "paintout/__init__.py": b"",
        "LICENSE": (ROOT / "LICENSE").read_bytes(),
    }
    classes = {"artist_studio.plate_guide_file": "ZuraPlateGuideFile"}
    if "ltx" in engines:
        classes["paintout.attention"] = "ZuraPaintoutGuideMemory"
    if "h3" in engines:
        classes["artist_studio.plate_ripple_inputs"] = "ZuraRippleWorkerInputs"
        files["paintout/ripple_studio.py"] = (ROOT / "paintout/ripple_studio.py").read_bytes()
    init = ""
    for module, name in classes.items():
        path = module.replace(".", "/") + ".py"
        files[path] = (ROOT / path).read_bytes()
        init += f"from .{module} import {name}\n"
    init += (
        "\nNODE_CLASS_MAPPINGS = {\n" + "".join(f"    '{name}': {name},\n" for name in classes.values()) + "}\n"
    )
    files["__init__.py"] = init.encode()
    return files


def prepare(dest, engine):
    engines = ("ltx", "h3") if engine == "both" else (engine,)
    nodes, models, required = [], [], set()
    total = 0
    for family in engines:
        required.update(manifest.classes(family))
        for name, row in sorted(manifest.catalogue(family).items()):
            rev, digest, path = row["revision"], row["sha256"], row["remote_path"]
            if (
                not re.fullmatch("[0-9a-f]{40}", rev)
                or not re.fullmatch("[0-9a-f]{64}", digest)
                or row["size_bytes"] <= 0
                or path.split("/")[-1] != name
            ):
                raise ValueError("Missing a pinned source for " + name)
            total += row["size_bytes"]
            models.append(
                {
                    "type": row["folder"],
                    "filename": name,
                    "sha256": digest,
                    "sourceUri": f"https://huggingface.co/{row['repo']}/resolve/{rev}/{path}",
                }
            )
        for repo, ref in _REPOS[family]:
            nodes.append(
                {"name": repo.split("/")[1], "repository": "https://github.com/" + repo, "gitRef": ref}
            )
    nodes.append({"name": PACK, "source": "local", "localPath": PACK})
    spec = {
        "schema": "comfy-build/1",
        "id": None,
        "name": "Zura Plate " + engine.upper(),
        "syncedRevision": None,
        "description": "Private Studio working-pixel processing for Add, Remove and Replace.",
        "definition": {
            "schema": "distribution-definition/0",
            "baseComfyVersion": "v0.49.3",
            "models": models,
            "customNodes": nodes,
        },
    }
    inventory = {
        "worker": PACK,
        "endpoint": "",
        "verified": False,
        "prores": False,
        "nodes": sorted(required),
        "models": [m["filename"] for m in models],
        "modelSha256": {m["filename"]: m["sha256"] for m in models},
        "computeConfig": {"min": None, "max": None, "keepWarmSeconds": None},
    }
    files = _local_files(engines)
    hashes = {file: hashlib.sha256(data).hexdigest() for file, data in files.items()}
    receipt = {"engine": engine, "modelCount": len(models), "modelBytes": total, "workerSha256": hashes}
    dest = Path(dest)
    dest.mkdir(exist_ok=False, parents=True)
    for file, data in files.items():
        target = dest / "custom_nodes" / PACK / file
        target.parent.mkdir(exist_ok=True, parents=True)
        target.write_bytes(data)
    for file, obj in [
        ("comfy-build.yaml", spec),
        ("inventory.template.json", inventory),
        ("build-receipt.json", receipt),
        ("check-export.json", _EXPORT),
    ]:
        (dest / file).write_bytes((json.dumps(obj, indent=2) + "\n").encode())
    return receipt


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--engine", choices=("ltx", "h3", "both"), required=True)
    args = parser.parse_args()
    print(json.dumps(prepare(args.destination, args.engine), indent=2))
