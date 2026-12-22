"""Bounded Alpha Gen sections. Only the predicted matte crosses a section edge.

Comfy runs the model, IC-LoRA, sampler and VAE as ordinary graph nodes. One
private, seekable float plane per source frame replaces a growing IMAGE batch.
"""
from __future__ import annotations

import math
from pathlib import Path
import shutil
import tempfile

import numpy as np
import torch

CATEGORY = "Zura Studio/video"
# Bound the source/decode batches even on hosts with a very large RAM cache.
# One 50% portrait section covers 641 frames, with smaller model windows inside.
PIXEL_BUDGET = 336_000_000
MAX_SECTION = 1201
OVERLAP = 25


def section_plan(count, width, height, fusion, pixel_budget=PIXEL_BUDGET):
    """Balance sections, preserving the VAE's eight-frame phase and a real tail."""
    capacity = ((pixel_budget // (width * height) - 1) // 8) * 8 + 1
    limit = max(49, min(MAX_SECTION if fusion else 81, capacity))
    if count <= limit:
        return [(0, count)]
    stride = limit - OVERLAP
    sections = math.ceil((count - OVERLAP) / stride)
    # Split whole eight-frame units equally. Only the final section needs padding.
    units = math.ceil((count - OVERLAP) / 8)
    starts = [8 * (i * units // sections) for i in range(sections)]
    return [(start, (starts[i+1] + OVERLAP if i+1 < sections else count) - start)
            for i, start in enumerate(starts)]


def join_weights(errors):
    """Prefer a quiet central transition, ignoring both unreliable endpoints."""
    # Errors compare two predictions of the SAME frame. Never interpolate in time.
    costs = np.convolve(errors, [1, 2, 3, 2, 1], mode="same") / 9
    x = np.arange(len(errors))
    mid = (len(errors) - 1) / 2
    centre = min(range(8, len(errors)-7), key=lambda i: costs[i] + .003 * ((i-mid)/5)**2)
    # A narrow transition avoids a long translucent double matte on disagreement.
    radius = 3 if costs[centre] > .045 else 7
    t = np.clip((x-centre+radius)/(2*radius), 0., 1.)
    return t*t*(3-2*t), centre, float(costs[centre])


class MatteSequence:
    def __init__(self, info, sections, file):
        self.info, self.sections, self.file = info, sections, file
        self.index = self.written = 0
        self.h, self.w = info["working_height"], info["working_width"]
        self.frame_bytes = self.h * self.w * 4
        self.review = []

    def close(self):
        self.file.close()

    def read(self, index):
        if not 0 <= index < self.written:
            raise ValueError("The preceding alpha section is missing.")
        self.file.seek(index * self.frame_bytes)
        data = self.file.read(self.frame_bytes)
        if len(data) != self.frame_bytes:
            raise ValueError("The staged alpha matte is incomplete.")
        return np.frombuffer(data, dtype="<f4").reshape(self.h, self.w)

    def __getitem__(self, key):
        # final_alpha_frames reads exactly one cropped plane at a time.
        index, *crop = key
        return torch.from_numpy(self.read(index).copy())[..., None][tuple(crop)]

    def stage(self, images, index, reference=None):
        from .alpha_video import _check_cancelled, _pin
        if index != self.index or index >= len(self.sections):
            raise ValueError("Alpha sections must finish in source order.")
        start, count = self.sections[index]
        if _pin(Path(self.info["source_path"])) != self.info["source_pin"]:
            raise ValueError("The source changed while generating alpha.")
        padded = max(9, math.ceil((count-1)/8)*8+1)
        if images.ndim != 4 or tuple(images.shape[:3]) != (padded, self.h, self.w) or images.shape[3] not in (1, 3, 4):
            raise ValueError("The decoded matte does not match this alpha section.")
        overlap = self.written - start
        if overlap != (OVERLAP if index else 0):
            raise ValueError("Alpha section coverage is incomplete.")

        def raw_plane(i):
            _check_cancelled()
            a = images[i, :, :, :3].detach().to(device="cpu", dtype=torch.float32).numpy().mean(axis=-1)
            if not np.isfinite(a).all():
                raise ValueError("The generated matte contains invalid pixels.")
            return np.clip(a, 0., 1., out=a)

        hold = None
        if reference is not None:
            from .alpha_stability import BackgroundHold
            if reference.shape[:3] != images.shape[:3] or reference.shape[-1] != 3:
                raise ValueError("The stability reference must match the source section.")

            def colour(i):
                return reference[i].detach().to(device="cpu", dtype=torch.float32).numpy()

            indices = np.linspace(0, count-1, min(count, 25), dtype=int)
            hold = BackgroundHold((colour(i), raw_plane(i)) for i in indices)

        def plane(i):
            matte = raw_plane(i)
            return hold.apply(colour(i), matte) if hold is not None else matte

        if overlap:
            errors = []
            for i in range(overlap):
                old, new = self.read(start+i)[::4, ::4], plane(i)[::4, ::4]
                # Normalise by foreground area so small subjects still matter.
                errors.append(float(np.abs(old-new).sum()/max(np.maximum(old,new).sum(), 1.0)))
            weights, centre, mismatch = join_weights(errors)
            if mismatch > .12:
                self.review.append(self.info["start_frame"] + start + centre)
        for i in range(count):
            if i < overlap and weights[i] == 0:
                continue
            a = plane(i)
            if i < overlap and weights[i] < 1:
                a = self.read(start+i) * np.float32(1-weights[i]) + a * np.float32(weights[i])
            self.file.seek((start+i) * self.frame_bytes)
            self.file.write(np.ascontiguousarray(a, dtype="<f4").tobytes())
        self.file.flush()
        self.written = start + count
        self.index += 1


class ZuraAlphaPlan:
    CATEGORY = CATEGORY
    FUNCTION = "plan"
    RETURN_TYPES = ("ZURA_ALPHA_SEQUENCE", "INT")
    RETURN_NAMES = ("sequence", "sections")

    @classmethod
    def INPUT_TYPES(cls):
        from .alpha_video import ZuraAlphaVideoInput
        fields = ZuraAlphaVideoInput.INPUT_TYPES()
        fields["required"]["frame_count"] = ("INT", {"default": 161, "min": 1, "max": 2147483647})
        fields["required"]["fusion"] = ("BOOLEAN", {"default": True})
        return fields

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")  # A spool is owned by one prompt only.

    def plan(self, source_path, start_frame, frame_count, processing_scale, fusion, original_source=""):
        import folder_paths
        from .alpha_video import _source, _pin, probe_source, processing_geometry, _bind_original
        path = _source(source_path)
        pin = _pin(path)
        info = probe_source(path)
        if (type(start_frame) is not int or start_frame < 0 or type(frame_count) is not int
                or frame_count < 1 or start_frame + frame_count > info["source_frames"]):
            raise ValueError("Choose a range within the source video.")
        cw, ch, w, h = processing_geometry(info["width"], info["height"], processing_scale)
        info.update(source_pin=pin, start_frame=start_frame, frame_count=frame_count, processing_scale=processing_scale,
                    content_width=cw, content_height=ch, working_width=w, working_height=h)
        _bind_original(info, original_source)
        tmp = Path(folder_paths.get_temp_directory())
        tmp.mkdir(exist_ok=True, parents=True)
        output = Path(folder_paths.get_output_directory())
        # Check the exact minimum for the FLOAT master plus staging before sampling.
        staging = w*h*frame_count*4
        master = info["width"]*info["height"]*frame_count*4
        shared = tmp.stat().st_dev == output.stat().st_dev
        if (shutil.disk_usage(tmp).free < staging + 64*1024**2 or
                shutil.disk_usage(output).free < master + (staging if shared else 0) + 64*1024**2):
            raise ValueError("Not enough disk space for this matte. Free space or shorten the selected range.")
        # Keep room for the RGB input, decoded output, VAE buffers and model.
        try:
            import psutil
            budget = min(PIXEL_BUDGET, psutil.virtual_memory().total // 200)
        except ImportError:
            budget = PIXEL_BUDGET // 4
        sections = section_plan(frame_count, w, h, fusion, budget)
        spool = tempfile.TemporaryFile(dir=tmp, prefix="zura-alpha-")
        return MatteSequence(info, sections, spool), len(sections)


class ZuraAlphaSection:
    CATEGORY = CATEGORY
    FUNCTION = "prepare"
    RETURN_TYPES = ("IMAGE", "IMAGE", "INT", "INT", "INT", "FLOAT", "BOOLEAN")
    RETURN_NAMES = ("images", "previous_matte", "width", "height", "frames", "fps", "first_section")

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"sequence": ("ZURA_ALPHA_SEQUENCE",), "index": ("INT", {"default": 0, "min": 0})}}

    def prepare(self, sequence, index):
        from .alpha_video import _pin, ZuraAlphaVideoInput
        info = sequence.info
        if index != sequence.index or not 0 <= index < len(sequence.sections) or _pin(Path(info["source_path"])) != info["source_pin"]:
            raise ValueError("The alpha sequence or its source changed. Start the run again.")
        start, count = sequence.sections[index]
        images, _, w, h, frames, fps = ZuraAlphaVideoInput()._decode(
            info["source_path"], info["start_frame"]+start, count, info["processing_scale"], metadata=info)
        anchor = torch.from_numpy(sequence.read(start).copy())[None, :, :, None].expand(-1, -1, -1, 3).contiguous() if index else torch.zeros((1, h, w, 3))
        return images, anchor, w, h, frames, fps, index == 0


class ZuraAlphaStage:
    CATEGORY = CATEGORY
    FUNCTION = "stage"
    RETURN_TYPES = ("ZURA_ALPHA_SEQUENCE",)

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {**ZuraAlphaSection.INPUT_TYPES()["required"], "images": ("IMAGE",)},
                "optional": {"reference": ("IMAGE",)}}

    def stage(self, sequence, index, images, reference=None):
        try:
            sequence.stage(images, index, reference)
            return (sequence,)
        except BaseException:
            sequence.close()
            raise


class ZuraAlphaFinish:
    CATEGORY = CATEGORY
    FUNCTION = "save"
    RETURN_TYPES = ()
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"sequence": ("ZURA_ALPHA_SEQUENCE",),
                             "filename_prefix": ("STRING", {"default": "ZURA STUDIO/alpha"})}}

    def save(self, sequence, filename_prefix="ZURA STUDIO/alpha"):
        from .alpha_video import _pin, ZuraAlphaVideoOutput
        info = sequence.info
        source = Path(info["source_path"])
        try:
            if (sequence.index != len(sequence.sections) or sequence.written != info["frame_count"]
                    or _pin(source) != info["source_pin"]):
                raise ValueError("The full alpha range was not completed or the source changed.")
            result = ZuraAlphaVideoOutput()._deliver(sequence, info, source, filename_prefix)
            if sequence.review:
                result["ui"]["alpha_review_frames"] = sequence.review
            return result
        finally:
            sequence.close()


ALPHA_SECTION_NODES = {cls.__name__: cls for cls in (ZuraAlphaPlan, ZuraAlphaSection, ZuraAlphaStage, ZuraAlphaFinish)}
ALPHA_SECTION_NAMES = {"ZuraAlphaPlan": "Plan long alpha range", "ZuraAlphaSection": "Read alpha section and previous matte",
                       "ZuraAlphaStage": "Merge overlapping mattes", "ZuraAlphaFinish": "Save complete alpha range"}
