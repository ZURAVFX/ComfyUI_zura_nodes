"""Worker-side, lossless float32 transport for Studio's preprocessed Plate guides.

Each file is headerless little-endian float32, split at 128 MiB. The worker
accepts only fixed-size reviewed arrays, never a serialised Python object.
"""

import hashlib
import re
from pathlib import Path

_CHUNK = 128 * 1024**2
_MAX_PARTS = 16


class ZuraPlateGuideFile:
    CATEGORY = "Zura/Plate"
    FUNCTION = "load"
    RETURN_TYPES = ("IMAGE", "MASK")

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "frames": ("INT", {"min": 1, "max": 993}),
                "width": ("INT", {"min": 64, "max": 4096}),
                "height": ("INT", {"min": 64, "max": 4096}),
                "kind": (["image", "mask"],),
                "sha256": ("STRING", {}),
                "part_0": ("STRING", {}),
            },
            "optional": {f"part_{i}": ("STRING", {}) for i in range(1, _MAX_PARTS)},
        }

    def load(self, frames, width, height, kind, sha256, **parts):
        import folder_paths
        import numpy as np
        import torch

        if (
            not all(type(x) is int for x in (frames, width, height))
            or not 1 <= frames <= 993
            or not 64 <= min(width, height) <= max(width, height) <= 4096
            or width % 32
            or height % 32
            or frames * width * height > 160_000_000
            or kind not in ("image", "mask")
            or not re.fullmatch("[0-9a-f]{64}", sha256)
        ):
            raise ValueError("Invalid Plate guide size or type.")
        channels = 3 if kind == "image" else 1
        size = frames * width * height * channels * 4
        count = (size + _CHUNK - 1) // _CHUNK
        if count > _MAX_PARTS or set(parts) != {f"part_{n}" for n in range(count)}:
            raise ValueError("Missing or duplicate Plate guide parts.")
        root = Path(folder_paths.get_input_directory()).resolve()
        paths = []
        for index in range(count):
            name = parts[f"part_{index}"]
            if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}[.]zplate", name):
                raise ValueError("Invalid Plate guide name.")
            path = root / name
            if (
                path.resolve() != path
                or not path.is_file()
                or path.stat().st_nlink != 1
                or path.stat().st_size != min(size - index * _CHUNK, _CHUNK)
            ):
                raise ValueError("Invalid Plate guide file or length.")
            paths.append(path)
        tensor = np.empty((frames, height, width, channels), dtype="<f4")
        raw = memoryview(tensor).cast("B")
        digest = hashlib.sha256()
        for i, path in enumerate(paths):
            block = raw[i * _CHUNK : (i + 1) * _CHUNK]
            with path.open("rb") as source:
                if source.readinto(block) != len(block):
                    raise ValueError("Incomplete Plate guide.")
            digest.update(block)
        if digest.hexdigest() != sha256:
            raise ValueError("The uploaded Plate guide differs from the reviewed data.")
        values = torch.from_numpy(tensor)
        return values.expand(-1, -1, -1, 3), values[..., 0]
