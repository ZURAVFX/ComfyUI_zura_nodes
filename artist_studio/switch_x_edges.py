"""Anchor a relit silhouette to the full-resolution source and its keep matte."""

import cv2
import numpy as np


def _smooth(t):
    t = t.clip(0, 1)
    return t * t * (3 - 2 * t)


def _field(values, confidence, radius):
    # Normalised convolution excludes the other side of the contour. Use a
    # small working grid for illumination only, never for the matte or detail.
    h, w = confidence.shape
    step = max(1, round(radius / 3))
    dims = max(1, w // step), max(1, h // step)
    data = np.dstack((values * confidence[..., None], confidence))
    data = cv2.resize(data, dims, interpolation=cv2.INTER_AREA)
    data = cv2.GaussianBlur(data, (0, 0), radius / step, borderType=cv2.BORDER_REPLICATE)
    data = cv2.resize(data, (w, h), interpolation=cv2.INTER_LINEAR)
    weight = data[..., 3:]
    return data[..., :3] / np.maximum(weight, 1e-5), _smooth(weight / .045)


def keep_contour(source, generated, alpha):
    """Float RGB input in display space. No previous or future picture is mixed in."""
    if source.shape != generated.shape or alpha.shape != source.shape[:2]:
        raise ValueError("The Keep matte and source must match the output raster.")
    inside = (alpha >= .5).astype(np.uint8)
    if not inside.any() or inside.all():
        return generated
    # Scale the transition with the source canvas. A one-pixel alpha contour
    # remains a one-pixel contour even if inference ran at reduced resolution.
    unit = max(.5, max(alpha.shape) / 640)
    distance = cv2.distanceTransform(inside, cv2.DIST_L2, 5)
    outside = cv2.distanceTransform(1 - inside, cv2.DIST_L2, 5)
    band = (1 - _smooth((distance - 14 * unit) / (14 * unit))) * (
        1 - _smooth((outside - 3 * unit) / (4 * unit)))
    # Work only on tiles touching the contour. Wide margins supply all samples
    # for the filters without allocating several full 4K float RGB buffers.
    result = generated.copy()
    h, w = alpha.shape
    margin = int(np.ceil(4 * 12 * unit)) + 8
    tile = max(384, 2 * margin)
    for y in range(0, h, tile):
        for x in range(0, w, tile):
            target = np.s_[y:y+tile, x:x+tile]
            if not band[target].any():
                continue
            top, left = max(0, y - margin), max(0, x - margin)
            area = np.s_[top:y+tile+margin, left:x+tile+margin]
            src, gen = source[area], generated[area]
            a = alpha[area].clip(0, 1)
            # Follow broad changes in illumination from the generated interior.
            # Its moving boundary is unreliable, so never sample it for colour.
            safe = _smooth((distance[area] / unit - 5) / 5) * _smooth((a - .9) * 10)
            delta, certainty = _field((gen - src).clip(-.24, .24), safe, 12 * unit)
            # Extend the clean exterior a few pixels underneath the source edge
            # so the displaced generated jaw cannot survive as a second edge.
            exterior = _smooth((outside[area] / unit - 3) / 2) * _smooth((.1 - a) * 10)
            bg, available = _field(gen, exterior, 4 * unit)
            old, _ = _field(src, exterior, 4 * unit)
            a = a[..., None]
            # The source already contains its original background at fractional
            # coverage. Subtract that contribution before placing the new one.
            premult = np.minimum(np.maximum(src - (1 - a) * old, 0), a)
            foreground = np.minimum(np.maximum(premult + a * delta * certainty, 0), a)
            fixed = foreground + (1 - a) * bg
            mix = band[area][..., None] * np.maximum(available, _smooth((a - .98) * 50))
            patch = gen + mix * (fixed - gen)
            result[target] = patch[y-top:y-top+tile, x-left:x-left+tile]
    return result
