"""Opening-frame geometry and source-performance face finishing for SwitchX."""

import cv2
import numpy as np


def face_model_path():
    import folder_paths

    from .model_downloads import inspect, preferred_category_roots

    roots = preferred_category_roots(folder_paths, "detection")
    if roots:
        model = inspect("switchx_face_refine", {"detection": roots})["files"][0]
        if model["installed"]:
            return model["destination"]
    raise ValueError("Install SwitchX · face refinement from Studio Model Downloads first.")


class OpeningGeometry:
    """Remove a centred vertical stretch when the side backgrounds still register."""

    def __init__(self):
        self.guide = self.side_mask = None
        self.estimate = np.eye(2, 3, dtype=np.float32)
        self.scale = 1.0

    def apply(self, frame):
        height, width = frame.shape[:2]
        ratio = min(1, 320 / max(width, height))
        size = (max(1, round(width * ratio)), max(1, round(height * ratio)))
        if min(size) < 32:
            return frame
        tiny = cv2.resize(frame, size, interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(tiny, cv2.COLOR_RGB2GRAY).astype(np.float32)
        if frame.dtype == np.uint16:
            gray /= 65535
        elif frame.dtype == np.uint8:
            gray /= 255
        if self.guide is None:
            self.guide = gray
            self.side_mask = np.full(gray.shape, 255, dtype=np.uint8)
            self.side_mask[:, size[0] * 35 // 100:size[0] * 70 // 100] = 0
            return frame
        try:
            confidence, matrix = cv2.findTransformECC(
                self.guide, gray, self.estimate.copy(), cv2.MOTION_AFFINE,
                (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 45, 1e-6),
                self.side_mask, 5,
            )
        except cv2.error:
            return frame
        self.estimate = matrix
        scale = float(matrix[1, 1])
        centred_shift = matrix[1, 2] + (scale - 1) * (gray.shape[0] - 1) / 2
        if (confidence < .995 or abs(matrix[0, 0] - 1) > .004
                or max(abs(matrix[0, 1]), abs(matrix[1, 0])) > .004
                or abs(matrix[0, 2]) > 1.5 or abs(centred_shift) > 1.5
                or not .96 <= scale <= 1.04):
            self.scale = 1.0
            return frame
        self.scale = .75 * scale + .25 * self.scale
        if abs(self.scale - 1) < .0015:
            return frame
        warp = np.array([[1, 0, 0], [0, self.scale, (1 - self.scale) * (height - 1) / 2]],
                        dtype=np.float32)
        return cv2.warpAffine(frame, warp, (width, height),
                              flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP,
                              borderMode=cv2.BORDER_REFLECT_101)


class FaceTrack:
    """Track one foreground face and avoid switching to a background person."""

    def __init__(self):
        self.face = self.gray = None
        self.missed = 0

    def update(self, detector, rgb):
        height, width = rgb.shape[:2]
        detector.setInputSize((width, height))
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        _, detections = detector.detect(bgr)
        if detections is not None:
            if self.face is None:
                face = max(detections, key=lambda row: row[2] * row[3])
            else:
                previous = self.face[:2] + self.face[2:4] * .5
                closest = min(detections, key=lambda row: np.linalg.norm(row[:2] + row[2:4] * .5 - previous))
                distance = np.linalg.norm(closest[:2] + closest[2:4] * .5 - previous)
                face = closest if distance < max(self.face[2:4]) * .6 else None
            if face is not None:
                self.face, self.gray, self.missed = face.copy(), gray, 0
                return self.face
        if self.gray is None or self.missed >= 3:
            return None
        points = self.face[4:14].reshape(-1, 1, 2)
        following, status, _ = cv2.calcOpticalFlowPyrLK(self.gray, gray, points, None)
        if following is None or status is None or not status.all():
            return None
        displacement = np.median(following.reshape(-1, 2) - points.reshape(-1, 2), axis=0)
        if np.linalg.norm(displacement) >= max(self.face[2:4]) * .25:
            return None
        self.face[:2] += displacement
        self.face[4:14] = following.reshape(-1)
        self.gray = gray
        self.missed += 1
        return self.face


def match_face(frame, source, target_face, source_face):
    """Place the original eye and mouth performance inside the generated face."""
    height, width = frame.shape[:2]
    x, y, w, h = target_face[:4]
    left, top = max(0, int(x - .25 * w)), max(0, int(y - .25 * h))
    right, bottom = min(width, int(np.ceil(x + 1.25 * w))), min(height, int(np.ceil(y + 1.25 * h)))
    if right - left < 12 or bottom - top < 12:
        raise ValueError("The face is too small to refine.")
    # Estimate pose from eyes and nose. Mouth landmarks remain free to follow the source.
    moving = source_face[4:10].reshape(3, 2)
    fixed = target_face[4:10].reshape(3, 2)
    transform, _ = cv2.estimateAffinePartial2D(moving, fixed, method=cv2.LMEDS)
    if transform is None:
        raise ValueError("The face landmarks could not be aligned.")
    transform[:, 2] -= [left, top]
    shape = (right - left, bottom - top)
    warped = cv2.warpAffine(source, transform, shape, flags=cv2.INTER_CUBIC,
                            borderMode=cv2.BORDER_REPLICATE)
    matrix = cv2.invertAffineTransform(transform)
    yy, xx = np.mgrid[:shape[1], :shape[0]].astype(np.float32)
    sx = matrix[0, 0] * xx + matrix[0, 1] * yy + matrix[0, 2]
    sy = matrix[1, 0] * xx + matrix[1, 1] * yy + matrix[1, 2]
    fx, fy, fw, fh = source_face[:4]
    radius = np.hypot((sx - fx - .50 * fw) / (.49 * fw), (sy - fy - .53 * fh) / (.49 * fh))
    weight = np.clip((1 - radius) / .20, 0, 1)
    weight = weight * weight * (3 - 2 * weight)
    region = frame[top:bottom, left:right].astype(np.float32)
    if frame.dtype == np.uint16:
        region /= 65535
    samples = weight > .6
    if samples.sum() == 0:
        raise ValueError("The tracked face lies outside the generated frame.")
    # Match the scene's local complexion and contrast while retaining source details.
    source_lab = cv2.cvtColor(warped.astype(np.float32) / 255, cv2.COLOR_RGB2Lab)
    target_lab = cv2.cvtColor(region.clip(0, 1), cv2.COLOR_RGB2Lab)
    source_stats = np.percentile(source_lab[samples], [20, 50, 80], axis=0)
    target_stats = np.percentile(target_lab[samples], [20, 50, 80], axis=0)
    gain = np.clip((target_stats[2, 0] - target_stats[0, 0]) /
                   max(source_stats[2, 0] - source_stats[0, 0], 1), .65, 1.30)
    source_lab[..., 0] = (source_lab[..., 0] - source_stats[1, 0]) * gain + target_stats[1, 0]
    source_lab[..., 1:] += np.clip(target_stats[1, 1:] - source_stats[1, 1:], -12, 12)
    matched = cv2.cvtColor(source_lab, cv2.COLOR_Lab2RGB)
    combined = (region + weight[..., None] * (matched - region)).clip(0, 1)
    result = frame.copy()
    result[top:bottom, left:right] = (np.rint(combined * 65535).astype(np.uint16)
                                      if frame.dtype == np.uint16 else combined)
    return result


class SourceFaceRefinement:
    def __init__(self, model):
        self.detector = cv2.FaceDetectorYN.create(str(model), "", (320, 320), .72, .3, 12)
        self.original = FaceTrack()
        self.generated = FaceTrack()

    def apply(self, frame, source_rgb, index):
        scale = 255 / 65535 if frame.dtype == np.uint16 else 255
        target = cv2.convertScaleAbs(frame, alpha=scale)
        source_face = self.original.update(self.detector, source_rgb)
        target_face = self.generated.update(self.detector, target)
        if source_face is None or target_face is None:
            raise ValueError(f"Face refinement lost a clear performer on frame {index + 1}.")
        return match_face(frame, source_rgb, target_face, source_face)
