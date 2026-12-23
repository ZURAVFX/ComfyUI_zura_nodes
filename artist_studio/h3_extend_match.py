"""Conservative join matching for decoded H3 continuations at the model's 24 fps."""
import cv2
import numpy as np
import torch


def _offsets(previous, last, frames):
    # Estimate the decoder's colour shift on stable midtones. Reject cuts,
    # large lighting shifts and shots with too little unchanged picture to measure.
    def tiles(frame):
        return cv2.resize(frame, (24, 16), interpolation=cv2.INTER_AREA)

    ref = tiles(last)
    stable = (np.abs(ref - tiles(previous)).max(2) < 3 / 255)
    stable &= (ref.min(2) > .035) & (ref.max(2) < .965)
    if stable.sum() < 64:
        return None
    delta = np.stack([(ref - tiles(f))[stable] for f in frames])
    shifts = np.median(delta, axis=1)
    spread = np.median(np.abs(delta - shifts[:, None]), axis=1)
    if (not np.isfinite(shifts).all() or np.abs(shifts).max() > 8 / 255
            or spread.max() > 3 / 255 or np.ptp(shifts, axis=0).max() > 4 / 255):
        return None
    # Settle once, then hold. Never chase subsequent changes in the lighting.
    return shifts[0], np.median(shifts[-3:], axis=0)


def _bridge(last, current, flow, xy, weight):
    # Align the last source frame to the current picture, never the reverse.
    # Forward/backward disagreement and large residuals exclude reveals.
    def gray(frame):
        return (cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY) * 255).round().astype(np.uint8)

    a, b = gray(last), gray(current)
    back = flow.calc(b, a, None)
    forward = flow.calc(a, b, None)
    # Avoid subpixel shimmer on locked-off backgrounds.
    coords = xy + back * np.clip((np.linalg.norm(back, axis=2, keepdims=True) - .12) * 4, 0, 1)
    aligned = cv2.remap(last, coords, None, cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REPLICATE)
    error = back + cv2.remap(forward, coords, None, cv2.INTER_LINEAR, borderValue=100)
    confidence = np.clip(1 - np.sum(error**2, axis=2), 0, 1)
    residual = aligned - current
    difference = cv2.GaussianBlur(np.abs(residual).max(2), (5, 5), 1)
    confidence *= np.clip((.095 - difference) / .06, 0, 1)
    mixed = current + residual * (weight * confidence[..., None])
    # Resampling can soften fine detail. Restore only the measured loss in
    # local contrast, limited to the surrounding pixel range.
    def detail(image):
        y = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
        fine = y - cv2.GaussianBlur(y, (5, 5), .8)
        texture = cv2.Laplacian(y, cv2.CV_32F)
        return fine, np.sqrt(cv2.boxFilter(texture**2, -1, (25, 25)))

    fine, strength = detail(mixed)
    _, source_strength = detail(last)
    gain = np.clip(1.5 * (source_strength / (strength + .001) - 1), 0, .30)
    lifted = mixed + (weight * confidence * gain * fine)[..., None]
    return np.clip(lifted, cv2.erode(mixed, None), cv2.dilate(mixed, None))


def match_join(original, decoded, tail, positions):
    """Modify only the owned output buffer, using source indices on H3's clock."""
    if len(original) < 2 or len(decoded) < 6 or min(tail.shape[1:3]) < 64:
        return
    height, width = tail.shape[1:3]

    def rgb(frame):
        return frame.detach().to(device='cpu', dtype=torch.float32).contiguous().numpy()

    def reference(frame):
        image = rgb(frame)
        if image.shape[:2] != (height, width):
            image = cv2.resize(image, (width, height), interpolation=cv2.INTER_AREA)
        return image

    last = reference(original[-1])
    offsets = _offsets(reference(original[-2]), last, (rgb(f) for f in decoded[:6]))
    if offsets is None:
        return
    first, settled = offsets
    if np.max(np.abs(first)) < 1 / 255:
        return
    flow = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    xy = np.stack(np.meshgrid(np.arange(width, dtype=np.float32),
                              np.arange(height, dtype=np.float32)), axis=-1)
    for j, i in enumerate(positions):
        if i >= 7:
            # Keep the rest on its current device and limit temporary allocations.
            shift = tail.new_tensor(settled)
            for batch in tail[j:].split(4):
                rolloff = torch.minimum(batch, 1 - batch).mul_(20).clamp_(0, 1)
                batch.addcmul_(shift, rolloff).clamp_(0, 1)
            break
        if j and positions[j - 1] == i:
            tail[j].copy_(tail[j - 1])
            continue
        shift = first + (settled - first) * min(i / 5, 1)
        current = rgb(tail[j])
        # Roll off near black and white to preserve the signal limits.
        current = current + shift * np.clip(np.minimum(current, 1 - current) * 20, 0, 1)
        t = (i + 1) / 8
        current = _bridge(last, current, flow, xy, 1 - t * t * (3 - 2 * t))
        tail[j].copy_(torch.from_numpy(current.clip(0, 1)))
