"""Source-aligned data passes and browser previews for compositing."""
from fractions import Fraction
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile

import numpy as np
import torch
import torch.nn.functional as F

from .alpha_video import CATEGORY, _progress, _run, _target_folder, _tool, _validate_info


class ZuraVideoPassFrames:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"images": ("IMAGE",), "info": ("ZURA_ALPHA_INFO",)}}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "crop"
    CATEGORY = CATEGORY

    def crop(self, images, info):
        _validate_info(info, images)
        return (images[:info["frame_count"], :info["content_height"], :info["content_width"]].contiguous(),)


class ZuraSaveVideoPass:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"info": ("ZURA_ALPHA_INFO",), "kind": (["depth", "normals", "roto"],),
                             "filename_prefix": ("STRING", {"default": "ZURA STUDIO/passes/pass"})},
                "optional": {"images": ("IMAGE",), "geometry": ("DA3_GEOMETRY",), "metric_depth": ("DEPTHPRO2_DEPTH",)}}

    RETURN_TYPES = ()
    FUNCTION = "save"
    OUTPUT_NODE = True
    CATEGORY = CATEGORY

    def save(self, info, kind, filename_prefix, images=None, geometry=None, metric_depth=None):
        from comfy.model_management import throw_exception_if_processing_interrupted
        if kind == "depth":
            if (geometry is None) == (metric_depth is None):
                raise ValueError("Connect one depth estimate.")
            depth = geometry["depth"] if metric_depth is None else metric_depth
            images = depth.unsqueeze(-1)
        count, width, height = (info[key] for key in ("frame_count", "width", "height"))
        channels = 3 if kind == "normals" else 1
        if images is None or images.ndim != 4 or len(images) != count or images.shape[-1] < channels:
            raise ValueError("The extracted pass does not match the selected video frames.")
        fps = str(Fraction(info["fps_rational"]))
        extension = "exr" if kind == "depth" else "png"
        pixel_format = {"depth": "grayf32le", "normals": "rgb48le", "roto": "gray16le"}[kind]
        output, target = _target_folder(filename_prefix)
        preview = target.with_suffix(".mp4")
        sequence = target.with_suffix(".zip")
        update = _progress(count + 2)
        if kind == "depth":
            stride = max(1, (images.numel() // count // 4096) ** .5)
            samples = images[::max(1, count // 16), ::int(stride), ::int(stride), 0].float().cpu().numpy()
            samples = samples[np.isfinite(samples)]
            near, far = np.percentile(samples, [2, 98]) if samples.size else (0, 1)
            far = max(float(far), float(near) + 1e-6)
        with tempfile.TemporaryDirectory(prefix=".passes_", dir=target.parent) as scratch:
            folder = Path(scratch)
            command = [_tool("ffmpeg"), "-v", "error", "-f", "rawvideo", "-pixel_format", pixel_format,
                       "-video_size", f"{width}x{height}", "-framerate", fps, "-i", "pipe:0",
                       "-start_number", "0", "-threads", "2"]
            if kind == "depth":
                command += ["-compression", "zip16", "-format", "float"]
            command += [str(folder / ("%06d." + extension))]
            with tempfile.TemporaryFile() as errors:
                with subprocess.Popen(command, stdin=subprocess.PIPE, stderr=errors) as encoder:
                    try:
                        for index, frame in enumerate(images):
                            throw_exception_if_processing_interrupted()
                            frame = frame[..., :channels].permute(2, 0, 1).unsqueeze(0).float().cpu()
                            if frame.shape[-2:] != (height, width):
                                mode = "nearest-exact" if kind == "depth" else "bilinear"
                                frame = F.interpolate(frame, (height, width), mode=mode)
                            values = frame[0].permute(1, 2, 0).numpy()
                            # Positive infinity represents sky in Apple's metric depth.
                            invalid = np.isnan(values) | np.isneginf(values) if metric_depth is not None else ~np.isfinite(values)
                            if invalid.any():
                                raise ValueError(f"The {kind} pass contains non-finite values.")
                            if kind == "depth":
                                encoded = values.astype("<f4", copy=False)
                                visual = 1 - np.clip((values[..., 0] - near) / (far - near), 0, 1)
                                from PIL import Image
                                Image.fromarray(np.rint(visual * 255).astype(np.uint8)).save(folder / f"preview_{index:06d}.png")
                            else:
                                encoded = np.rint(np.clip(values, 0, 1) * 65535).astype("<u2")
                            encoder.stdin.write(encoded.tobytes())
                            update(index + 1)
                        encoder.stdin.close()
                        if encoder.wait():
                            errors.seek(0)
                            raise RuntimeError(errors.read().decode("utf-8", "replace"))
                    except BaseException:
                        if encoder.poll() is None:
                            encoder.kill()
                        raise
            metadata = {"kind": kind, "fps": fps, "start_frame": info["start_frame"], "frames": count,
                        "width": width, "height": height, "data": True}
            if kind == "depth":
                metadata.update(units="metres" if metric_depth is not None else "relative", channel="Y", preview_near=float(near), preview_far=far)
            elif kind == "normals":
                metadata.update(encoding="model RGB normals")
            else:
                metadata.update(white_is_foreground=True)
            with zipfile.ZipFile(folder / "frames.zip", "w", zipfile.ZIP_STORED) as archive:
                for index in range(count):
                    throw_exception_if_processing_interrupted()
                    name = f"{index:06d}.{extension}"
                    archive.write(folder / name, name)
                archive.writestr("timing.json", json.dumps(metadata, indent=2))
            update(count + 1)
            pattern = "preview_%06d.png" if kind == "depth" else "%06d.png"
            _run([_tool("ffmpeg"), "-v", "error", "-framerate", fps, "-start_number", "0",
                  "-i", str(folder / pattern), "-an", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                  "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
                  str(folder / "preview.mp4")])
            throw_exception_if_processing_interrupted()
            (folder / "preview.mp4").replace(preview)
            (folder / "frames.zip").replace(sequence)
        update(count + 2)
        files = [{"filename": path.name, "subfolder": path.parent.relative_to(output).as_posix(),
                  "type": "output", "role": role} for role, path in (("preview", preview), ("sequence", sequence))]
        return {"ui": {"files": files}}


NODE_CLASS_MAPPINGS = {"ZuraVideoPassFrames": ZuraVideoPassFrames, "ZuraSaveVideoPass": ZuraSaveVideoPass}
NODE_DISPLAY_NAME_MAPPINGS = {"ZuraVideoPassFrames": "Extract pass source frames", "ZuraSaveVideoPass": "Save compositing pass"}
