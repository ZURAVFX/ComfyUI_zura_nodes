"""Keep the original plate texture around a generated addition."""

import cv2
import numpy as np
from scipy.ndimage import binary_fill_holes


def addition_matte(source, generated, selection):
    alpha = np.zeros_like(selection, dtype=np.float32)
    x, y, width, height = cv2.boundingRect((selection > .01).astype(np.uint8))
    if not width or not height:
        return alpha

    region = np.s_[y:y + height, x:x + width]
    mask = selection[region]
    short_side = min(width, height)
    # Compare low-frequency colour so shifted texture does not become part
    # of the edit. Estimate a colour bias from the inner edge of the selection.
    sigma = float(np.clip(short_side / 92, 1, 6))
    delta = cv2.GaussianBlur(generated[region] - source[region], (0, 0), sigma)
    inside = (mask > .01).astype(np.uint8)
    padded = cv2.copyMakeBorder(inside, 1, 1, 1, 1, cv2.BORDER_CONSTANT)
    distance = cv2.distanceTransform(padded, cv2.DIST_L2, 3)[1:-1, 1:-1]
    transition = float(np.clip(short_side / 16, 3, 32))
    edge = (distance >= 1) & (distance <= transition)
    enough_edge = np.count_nonzero(edge) >= 32
    if enough_edge:
        delta -= np.median(delta[edge], axis=0)

    evidence = np.abs(delta).max(axis=-1)
    noise = np.percentile(evidence[edge], 85) if enough_edge else 0
    floor = float(np.clip(noise + .013, .044, .12))
    foreground = np.clip((evidence - floor) / .055, 0, 1)
    core = (foreground > .7).astype(np.uint8)
    close_size = int(np.clip(short_side / 32, 3, 15)) | 1
    closed = cv2.morphologyEx(core, cv2.MORPH_CLOSE,
                             cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (close_size, close_size)))
    # A pale band can match the plate across the entire width of an opaque
    # object. Bridge short gaps between substantial parts of that object.
    _, labels, stats, _ = cv2.connectedComponentsWithStats(closed)
    large = stats[:, cv2.CC_STAT_AREA] >= max(12, np.count_nonzero(inside) // 1000)
    large[0] = False
    solid = large[labels].astype(np.uint8)
    gap = int(np.clip(short_side / 6, 3, 65)) | 1
    for shape in ((gap, 1), (1, gap)):
        closed |= cv2.morphologyEx(solid, cv2.MORPH_CLOSE, np.ones(shape, dtype=np.uint8))
    foreground = np.maximum(foreground, binary_fill_holes(closed))
    foreground = cv2.GaussianBlur(foreground, (0, 0), 1)
    boundary = np.clip(distance / transition, 0, 1)
    foreground = foreground * foreground * (3 - 2 * foreground)
    boundary = boundary * boundary * (3 - 2 * boundary)
    alpha[region] = mask * foreground * boundary
    return alpha
