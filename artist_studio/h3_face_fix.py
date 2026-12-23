"""Zura-owned tracking crop and compositing for the native Face Fix graph."""
from math import ceil
from pathlib import Path

import torch
import torch.nn.functional as F

from .alpha_video import _source
from .interpolation import ZuraInterpolationSource, ZuraSaveInterpolation

CATEGORY = "Zura Studio/video"
CROP = 768
MAX_FRAMES = 120


def repair_strength(face_height, raster_height):
    """Distance fade inspired by PixelAI Labs' H3 Face Fix."""
    t = min(1., max(0., (face_height * 1080 / raster_height - 110) / 70))
    return 1 - t * t * (3 - 2 * t)


def _local_source(source_path):
    import folder_paths
    path = _source(source_path)
    roots = (Path(getattr(folder_paths, f"get_{kind}_directory")()).resolve()
             for kind in ("input", "output", "temp"))
    if not any(path.is_relative_to(root) for root in roots):
        raise ValueError("Choose a video from the ComfyUI input, output or temp folder.")
    return path


class ZuraFaceFixSource(ZuraInterpolationSource):
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"source_path": ("STRING", {"default": ""}),
                             "start_frame": ("INT", {"default": 0, "min": 0}),
                             "frame_count": ("INT", {"default": 48, "min": 5, "max": MAX_FRAMES})}}

    @classmethod
    def IS_CHANGED(cls, source_path, **_):
        try:
            return super().IS_CHANGED(str(_local_source(source_path)))
        except (ValueError, OSError):
            return float("nan")

    def read(self, source_path, start_frame, frame_count):
        def timing(rate):
            if type(frame_count) is not int or not 5 <= frame_count <= MAX_FRAMES:
                raise ValueError("Face Fix works on a single shot of 5 to 120 frames.")
            if not 1 <= rate <= 120:
                raise ValueError("Choose a source clip between 1 and 120 fps.")
            return frame_count, frame_count, rate

        return self.read_range(str(_local_source(source_path)), start_frame, frame_count, timing, 1, "Face Fix")


def _resize(batch, height, width, *, mask=False):
    return F.interpolate(batch, size=(height, width), mode="bilinear", align_corners=False,
                         antialias=not mask)


def _box(mask, previous):
    height, width = mask.shape
    hit = mask > .5
    rows = hit.any(dim=1).nonzero().flatten()
    cols = hit.any(dim=0).nonzero().flatten()
    if not len(rows) or not len(cols):
        return None, previous, 0.
    x0, x1 = int(cols[0]), int(cols[-1]) + 1
    y0, y1 = int(rows[0]), int(rows[-1]) + 1
    face = y1 - y0
    strength = repair_strength(face, height) if face >= 8 and x1-x0 >= 8 else 0.
    target = ((x0+x1)/2, (y0+y1)/2, min(height, width, max(24, round(max(face, x1-x0)*2.5))))
    # Smooth jitter without letting the current matte leave the crop.
    if previous and abs(target[0]-previous[0]) < target[2]/2 and abs(target[1]-previous[1]) < target[2]/2:
        centre_x, centre_y, side = (a*.65 + b*.35 for a,b in zip(target, previous))
    else:
        centre_x, centre_y, side = target
    side = min(height, width, max(round(side), min(min(height,width), max(face,x1-x0)+4)))
    def place(centre, lo, hi, limit):
        lower, upper = max(0, hi-side), min(lo, limit-side)
        return max(lower, min(upper, round(centre-side/2))) if lower <= upper else max(0,min(limit-side,round(centre-side/2)))
    x, y = place(centre_x,x0,x1,width), place(centre_y,y0,y1,height)
    return (x,y,side), (centre_x,centre_y,side), strength


class ZuraFaceFixCrop:
    CATEGORY = CATEGORY
    FUNCTION = "prepare"
    RETURN_TYPES = ("IMAGE", "MASK", "ZURA_FACE_FIX_TRANSFORM", "INT")
    RETURN_NAMES = ("crops", "face masks", "tracked region", "padded frames")

    @classmethod
    def INPUT_TYPES(cls):
        return {"required":{"images":("IMAGE",),"masks":("MASK",)}}

    def prepare(self, images, masks):
        from comfy.model_management import throw_exception_if_processing_interrupted

        if images.ndim != 4 or images.shape[-1] != 3 or not 5 <= len(images) <= MAX_FRAMES:
            raise ValueError("Connect the selected Face Fix source frames.")
        if masks.shape != images.shape[:3]:
            raise ValueError("The face track must match every selected source frame.")
        masks = masks.to(device=images.device, dtype=torch.float32)
        padded = 5 + 17 * max(0, ceil((len(images)-5)/17))
        crops = images.new_zeros((padded,CROP,CROP,3))
        mattes = masks.new_zeros((padded,CROP,CROP))
        boxes, strengths, previous = [], [], None
        for i,(frame,mask) in enumerate(zip(images,masks)):
            throw_exception_if_processing_interrupted()
            box,previous,strength = _box(mask,previous)
            boxes.append(box)
            strengths.append(strength)
            if box is None:
                # Keep temporal context while ensuring this frame cannot be pasted.
                if i:
                    crops[i] = crops[i-1]
                continue
            x,y,side = box
            crops[i] = _resize(frame[y:y+side,x:x+side].permute(2,0,1)[None],CROP,CROP)[0].permute(1,2,0)
            mattes[i] = _resize(mask[None,None,y:y+side,x:x+side],CROP,CROP,mask=True)[0,0]
        crops[len(images):] = crops[len(images)-1]
        mattes[len(images):] = mattes[len(images)-1]
        return crops, mattes, (tuple(boxes),tuple(strengths)), padded


class ZuraFaceFixFreezeAudio:
    CATEGORY = CATEGORY
    FUNCTION = "freeze"
    RETURN_TYPES = ("LATENT",)

    @classmethod
    def INPUT_TYPES(cls):
        return {"required":{"latent":("LATENT",)}}

    def freeze(self, latent):
        from comfy.nested_tensor import NestedTensor
        samples, mask = latent.get("samples"), latent.get("noise_mask")
        if not isinstance(samples,NestedTensor) or not isinstance(mask,NestedTensor) or len(samples.tensors)!=2 or len(mask.tensors)!=2:
            raise ValueError("Connect a masked MiniMax H3 video/audio latent.")
        return ({**latent,"noise_mask":NestedTensor((mask.tensors[0],torch.zeros_like(samples.tensors[1])))},)


class ZuraFaceFixStitch:
    CATEGORY = CATEGORY
    FUNCTION = "stitch"
    RETURN_TYPES = ("IMAGE", "STRING")
    RETURN_NAMES = ("repaired frames", "repair report")

    @classmethod
    def INPUT_TYPES(cls):
        return {"required":{"images":("IMAGE",),"masks":("MASK",),"transform":("ZURA_FACE_FIX_TRANSFORM",),
                            "repaired":("IMAGE",{"lazy":True})},
                "optional":{"preserve_expression":("BOOLEAN",{"default":False})}}

    def check_lazy_status(self, images, masks, transform, repaired, preserve_expression=False):
        return ["repaired"] if repaired is None and any(transform[1]) else []

    def stitch(self, images, masks, transform, repaired, preserve_expression=False):
        from comfy.model_management import throw_exception_if_processing_interrupted
        boxes, strengths = transform
        if len(boxes)!=len(images) or len(strengths)!=len(images) or masks.shape!=images.shape[:3]:
            raise ValueError("Face Fix received an invalid frame map.")
        if not any(strengths):
            return images, "No distant faces on this track. The source frames were kept."
        if repaired is None or repaired.ndim!=4 or repaired.shape[-1]!=3 or len(repaired)<len(images):
            raise ValueError("MiniMax H3 returned fewer face crops than the selected clip.")
        output = images.clone()
        for i,(box,strength) in enumerate(zip(boxes,strengths)):
            throw_exception_if_processing_interrupted()
            if not box or strength<=0:
                continue
            x,y,side = box
            dst = images[i,y:y+side,x:x+side].permute(2,0,1)
            patch = repaired[i].to(dst).permute(2,0,1)[None]
            if preserve_expression:
                # A strong reduction (often 768 to 100 pixels) needs a wider
                # reconstruction filter to retain the repaired eyes and lips.
                src = F.interpolate(patch, size=(side,side),mode="bicubic",
                                    align_corners=False,antialias=True)[0].clamp(0,1)
            else:
                src = _resize(patch,side,side)[0]
            support = masks[i:i+1,None,y:y+side,x:x+side].to(dst).clamp(0,1)
            # Feather inside the face, never extending into the untouched plate.
            pad = min(max(1,round(side*.025)),12)
            feather = F.avg_pool2d(support,2*pad+1,stride=1,padding=pad)[0] * support[0]
            mask = feather*strength
            if float(mask.sum()) > 0:
                # A bounded RGB offset keeps the rendered patch close to source exposure.
                offset = (((dst-src)*mask).sum((-2,-1),keepdim=True)/mask.sum()).clamp(-.08,.08)
                src = (src+offset).clamp(0,1)
            blended = dst.lerp(src,mask)
            if preserve_expression:
                # Keep the actor's motion where the repair disagrees with the
                # plate (e.g. a blink or smile). Pool spatially so individual
                # pixels of new texture can survive in otherwise aligned areas.
                error = (blended-dst).abs().mean(dim=0,keepdim=True)
                error = F.avg_pool2d(error,2*pad+1,stride=1,padding=pad,count_include_pad=False)
                # Half strength at a 5% neighbourhood difference, 1/17 at 10%.
                agreement = (1 + (error/.05).pow(4)).reciprocal()
                # A soft decoded crop can agree on exposure while erasing an
                # eye or closing a mouth. Measure local contrast in native
                # pixels after downsampling, before accepting new detail.
                def detail(rgb):
                    y = rgb[0:1]*.2126 + rgb[1:2]*.7152 + rgb[2:3]*.0722
                    fine = y - F.avg_pool2d(y,3,stride=1,padding=1,count_include_pad=False)
                    energy = F.avg_pool2d(fine.abs(),2*pad+1,stride=1,padding=pad,count_include_pad=False)
                    return fine, energy

                texture, source_detail = detail(dst)
                _, rendered_detail = detail(blended)
                loss = ((source_detail-rendered_detail)/(source_detail+.004)).clamp(0,1)
                blended = dst.lerp(blended,agreement*(1-loss).square())
                # Recover a bounded amount of the plate's luminance texture
                # where the repair softened it. Keep untouched pixels exact.
                recovery = texture.clamp(-.065,.065)*loss*mask*agreement
                low = -F.max_pool2d(-dst,3,stride=1,padding=1)
                high = F.max_pool2d(dst,3,stride=1,padding=1)
                blended = (blended+recovery).clamp(torch.minimum(low,blended),torch.maximum(high,blended))
            output[i,y:y+side,x:x+side] = blended.permute(1,2,0)
        repaired_count = sum(strength > 0 for strength in strengths)
        return output, f"Repaired {repaired_count} of {len(images)} frames."


class ZuraSaveFaceFix(ZuraSaveInterpolation):
    @classmethod
    def INPUT_TYPES(cls):
        spec = super().INPUT_TYPES()
        spec["required"]["filename_prefix"][1]["default"] = "ZURA STUDIO/face_fix/Face_Fix"
        spec["optional"] = {"report": ("STRING", {"default": ""})}
        return spec

    def save(self, images, selection, filename_prefix, report=""):
        result = self.save_range(images, selection, filename_prefix, "Face Fix")
        if report:
            result["ui"]["text"] = [report]
        return result


NODE_CLASS_MAPPINGS = {c.__name__:c for c in (ZuraFaceFixSource,ZuraFaceFixCrop,ZuraFaceFixFreezeAudio,
                                            ZuraFaceFixStitch,ZuraSaveFaceFix)}
NODE_DISPLAY_NAME_MAPPINGS = dict(zip(NODE_CLASS_MAPPINGS, ("Zura · Read Face Fix Range", "Zura · Crop Tracked Face",
    "Zura · Freeze Face Fix Audio Latent", "Zura · Blend Face Fix", "Zura · Save Face Fix")))
