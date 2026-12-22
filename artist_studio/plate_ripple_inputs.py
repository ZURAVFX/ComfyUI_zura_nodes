"""Reconstruct H3 motion and timed edit inputs from verified pixels on the worker."""

import json


class ZuraRippleWorkerInputs:
    CATEGORY = "Zura/Plate"
    FUNCTION = "prepare"
    RETURN_TYPES = ("WN_RIPPLE", "IMAGE")

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "source": ("IMAGE",),
                "edits": ("IMAGE",),
                "frames": ("STRING", {}),
                "start": ("INT", {"min": 0}),
                "count": ("INT", {"min": 1, "max": 993}),
                "fps": ("FLOAT", {"min": 1, "max": 120}),
            }
        }

    def prepare(self, source, edits, frames, start, count, fps):
        from ..paintout.ripple_studio import ZuraRippleH3Guide

        indices = json.loads(frames)
        if not isinstance(indices, list) or len(indices) != len(edits):
            raise ValueError("Edited frame positions and pixels do not match.")
        plate = {
            "_work_images": source,
            "start": start,
            "count": count,
            "fps": fps,
            "processing": "SDR (sRGB)",
            "space": "srgb_display",
            "framing_mode": "Full frame (stretch to working size)",
        }
        anchors = [(frame, edits[i : i + 1], 1) for i, frame in enumerate(indices)]
        return ZuraRippleH3Guide().prepare(plate, anchors)[:2]
