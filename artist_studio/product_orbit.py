"""Centred, short product arcs from a single joint DA3 solve."""
import math

import numpy as np
import torch


def _normalise(depth):
    import cv2
    height, width = depth.shape
    centre = depth[height * 4 // 10:height * 6 // 10, width * 45 // 100:width * 55 // 100]
    if not np.isfinite(depth).all() or (depth <= 0).any():
        raise ValueError('Invalid product depth. Choose a clear, continuous shot.')
    # A small central patch anchors the rigid subject. Relative inverse
    # depth makes the move independent of DA3's absolute distance scale.
    inverse = np.clip(np.median(centre) / depth, .38, 1.4)
    return cv2.bilateralFilter(inverse, 7, .04, 3)


def _overscan(depths, half_arc, focal):
    # Fit one constant crop to the whole move. Varying it frame by frame
    # would turn the arc into a zoom and cause scale pumping.
    sine, cosine = math.sin(half_arc), math.cos(half_arc)
    edge = .5 / focal
    far = min(float(depth.min()) for depth in depths)
    near = max(float(depth.max()) for depth in depths)
    bound = cosine + sine * edge + (1 - cosine) * near
    return bound / (cosine - sine * max(1 - far, near - 1) / edge)


def _limit_slope(field, axis, slope):
    # At an occluding edge a hard jump in depth leaves unobserved pixels.
    # Extend the foreground's motion smoothly onto the neighbouring plate
    # instead of stretching the label or inserting a second product edge.
    values = np.moveaxis(field, axis, -1)
    ramp = np.arange(values.shape[-1], dtype=np.float32) * slope
    values = np.maximum.accumulate(values + ramp, axis=-1) - ramp
    values = np.maximum.accumulate((values - ramp)[..., ::-1], axis=-1)[..., ::-1] + ramp
    return np.moveaxis(values, -1, axis)


def _reproject(frame, inverse, angle, crop, focal):
    import cv2
    height, width = frame.shape[:2]
    f = width * focal
    cx, cy = (width - 1) / 2, (height - 1) / 2
    x = (np.arange(width, dtype=np.float32)[None, :] - cx) / (f * crop)
    y = (np.arange(height, dtype=np.float32)[:, None] - cy) / (f * crop)
    sine, cosine = math.sin(angle), math.cos(angle)
    # Solve the inverse projection on the depth grid, then sample the
    # original RGB once. This avoids resampling the label at the DA3 size.
    h, w = inverse.shape
    radius = abs(sine) * w * focal
    if radius > .05:
        shifted = _limit_slope(inverse * radius, 1, .46)
        shifted = _limit_slope(shifted, 0, .8)
        inverse = cv2.GaussianBlur(shifted, (0, 0), max(.1, radius * .11)) / radius
    u = np.broadcast_to(x * f + cx, (height, width)).copy()
    v = np.broadcast_to(y * f + cy, (height, width)).copy()
    for _ in range(6):
        sample = cv2.remap(inverse, (u + .5) * (w / width) - .5, (v + .5) * (h / height) - .5,
                           cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        world = (x * (cosine + (1 - cosine) * sample) + sine * (1 - sample)) / (cosine - x * sine)
        v = y * (cosine + (1 - cosine) * sample + sine * world) * f + cy
        u = world * f + cx
    return cv2.remap(frame, u, v, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


class ZuraProductOrbit:
    """Reproject a centred product without regenerating its visible artwork."""

    @classmethod
    def INPUT_TYPES(cls):
        return {'required': {'images': ('IMAGE',), 'geometry': ('DA3_GEOMETRY',),
                             'arc': ('FLOAT', {'default': 6., 'min': -8., 'max': 8., 'step': 1.})}}

    RETURN_TYPES = ('IMAGE',)
    FUNCTION = 'render'
    CATEGORY = 'Zura/Camera'

    def render(self, images, geometry, arc):
        import cv2
        if not math.isfinite(arc) or abs(arc) > 8:
            raise ValueError('Use a product orbit between −8° and 8°.')
        count, height, width, _ = images.shape
        samples = min(5, count)
        if (count < 2 or geometry.get('mode') != 'multiview'
                or getattr(geometry.get('depth'), 'ndim', None) != 3 or len(geometry['depth']) != samples):
            raise ValueError('Prepare the product views from the same source range.')
        if arc == 0:
            return (images,)
        depths = [_normalise(d.detach().cpu().float().numpy()) for d in geometry['depth']]
        # A fixed virtual lens keeps this approximate move independent of
        # noisy per-view estimates, including on reflective glass.
        focal = .88
        crop = _overscan(depths, abs(math.radians(arc)) / 2, focal)
        positions = [round(i * (count - 1) / (samples - 1)) for i in range(samples)]
        output = torch.empty((count, height, width, 3), device='cpu', dtype=torch.float32)
        for i, frame in enumerate(images):
            j = max(0, int(np.searchsorted(positions, i)) - 1)
            weight = float(i - positions[j]) / (positions[j + 1] - positions[j])
            depth = cv2.addWeighted(depths[j], 1 - weight, depths[j + 1], weight, 0)
            t = i / (count - 1)
            angle = math.radians(arc) * (t * t * (3 - 2 * t) - .5)
            projected = _reproject(frame[..., :3].detach().cpu().float().numpy(), depth, angle, crop, focal)
            output[i].copy_(torch.from_numpy(projected.clip(0, 1)))
        return (output,)
