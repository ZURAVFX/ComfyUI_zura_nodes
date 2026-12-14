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


def similarity(source, target):
    """Fit translation, rotation and uniform scale by least squares."""
    moving = source - source.mean(axis=0)
    fixed = target - target.mean(axis=0)
    energy = np.square(moving).sum()
    if energy < 1e-6:
        raise ValueError("The face landmarks could not be aligned.")
    a = (moving * fixed).sum() / energy
    b = (moving[:, 0] @ fixed[:, 1] - moving[:, 1] @ fixed[:, 0]) / energy
    linear = np.array([[a, -b], [b, a]])
    matrix = np.eye(3)
    matrix[:2, :2] = linear
    matrix[:2, 2] = target.mean(axis=0) - linear @ source.mean(axis=0)
    return matrix


class FaceTrack:
    """Follow upper-face texture continuously from a single detected pose."""

    def __init__(self):
        self.face = self.gray = self.points = None
        self.pose = np.eye(3)
        self.missed = 0

    def update(self, detector, rgb):
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        if self.face is None:
            height, width = gray.shape
            detector.setInputSize((width, height))
            _, faces = detector.detect(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
            if faces is None:
                return False
            self.face = max(faces, key=lambda row: row[2] * row[3]).copy()
        else:
            motion = self.motion(gray)
            if motion is None:
                self.missed += 1
                if self.missed >= 3:
                    return False
            else:
                self.pose = motion @ self.pose
                self.missed = 0
        if self.gray is not None and not self.missed:
            self.correct_drift(detector, rgb)
        self.gray = gray
        self.points = self.features(gray)
        return True

    def correct_drift(self, detector, rgb):
        landmarks = self.face[4:10].reshape(3, 2)
        center = landmarks.mean(axis=0)
        predicted = self.pose[:2, :2] @ center + self.pose[:2, 2]
        radius = max(self.face[2:4]) * np.linalg.norm(self.pose[:2, 0])
        left, top = np.maximum(np.floor(predicted - radius).astype(int), 0)
        right, bottom = np.minimum(np.ceil(predicted + radius).astype(int), [rgb.shape[1], rgb.shape[0]])
        if min(right - left, bottom - top) < 32:
            return
        detector.setInputSize((right - left, bottom - top))
        _, faces = detector.detect(cv2.cvtColor(rgb[top:bottom, left:right], cv2.COLOR_RGB2BGR))
        if faces is None:
            return
        candidates = faces[:, 4:10].reshape(-1, 3, 2) + [left, top]
        distances = np.linalg.norm(candidates.mean(axis=1) - predicted, axis=1)
        nearest = int(distances.argmin())
        if distances[nearest] > radius * .18:
            return
        observed = similarity(landmarks, candidates[nearest])
        current_scale = np.linalg.norm(self.pose[:2, 0])
        if not .75 < np.linalg.norm(observed[:2, 0]) / current_scale < 1.34:
            return
        # Landmarks are a low-frequency drift check. Optical flow carries frame-to-frame motion.
        change = .08 * (observed[:2, :2] - self.pose[:2, :2])
        limit = .0035 * current_scale
        self.pose[:2, :2] += change.clip(-limit, limit)
        delta = (.08 * (candidates[nearest].mean(axis=0) - predicted)).clip(-.4, .4)
        self.pose[:2, 2] = predicted + delta - self.pose[:2, :2] @ center

    def features(self, gray):
        x, y, width, height = self.face[:4]
        center = self.pose @ [x + width * .5, y + height * .36, 1]
        scale = np.linalg.norm(self.pose[:2, 0])
        rx, ry = width * .53 * scale, height * .28 * scale
        left, right = max(0, int(center[0] - rx)), min(gray.shape[1], int(center[0] + rx) + 1)
        top, bottom = max(0, int(center[1] - ry)), min(gray.shape[0], int(center[1] + ry) + 1)
        crop = gray[top:bottom, left:right]
        if min(crop.shape) < 5:
            return None
        mask = np.zeros(crop.shape, dtype=np.uint8)
        cv2.ellipse(mask, (round(center[0] - left), round(center[1] - top)),
                    (round(rx), round(ry)), 0, 0, 360, 255, -1)
        corners = cv2.goodFeaturesToTrack(crop, 64, .012, 4, mask=mask, blockSize=5)
        if corners is None:
            return None
        return corners + np.array([left, top], dtype=np.float32)

    def motion(self, gray):
        if self.points is None or len(self.points) < 8:
            return None
        # Crop both frames at the same coordinates before estimating subpixel motion.
        points = self.points[:, 0]
        pad = int(max(self.face[2:4]) * .55) + 20
        left, top = np.maximum(np.floor(points.min(axis=0)).astype(int) - pad, 0)
        right, bottom = np.minimum(np.ceil(points.max(axis=0)).astype(int) + pad,
                                   [gray.shape[1], gray.shape[0]])
        previous = self.gray[top:bottom, left:right]
        current = gray[top:bottom, left:right]
        local = self.points - np.array([left, top], dtype=np.float32)
        criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 24, .01)
        following, status, _ = cv2.calcOpticalFlowPyrLK(
            previous, current, local, None, winSize=(21, 21), maxLevel=2, criteria=criteria)
        if following is None or status is None:
            return None
        back, reverse, _ = cv2.calcOpticalFlowPyrLK(
            current, previous, following, None, winSize=(21, 21), maxLevel=2, criteria=criteria)
        if back is None or reverse is None:
            return None
        keep = (status.ravel() != 0) & (reverse.ravel() != 0)
        keep &= np.linalg.norm((back - local)[:, 0], axis=1) < 1.25
        if keep.sum() < 6:
            return None
        before, after = local[keep, 0], following[keep, 0]
        _, inliers = cv2.estimateAffinePartial2D(before, after, method=cv2.RANSAC,
                                                 ransacReprojThreshold=1.5)
        displacement = after - before
        median = np.median(displacement, axis=0)
        if np.linalg.norm(median) > .22 * max(self.face[2:4]):
            return None
        motion = np.eye(3)
        motion[:2, 2] = median
        if inliers is not None and inliers.sum() >= max(7, len(before) * .55):
            good = inliers.ravel() != 0
            origin = np.array([left, top])
            rigid = similarity(before[good] + origin, after[good] + origin)
            scale = np.linalg.norm(rigid[:2, 0])
            angle = abs(np.arctan2(rigid[1, 0], rigid[0, 0]))
            if .94 < scale < 1.06 and angle < .12:
                # Regularise small changes in roll/scale against the consensus translation.
                motion = .25 * motion + .75 * rigid
        return motion


def face_weight(face, inverse, xx, yy):
    x = inverse[0, 0] * xx + inverse[0, 1] * yy + inverse[0, 2]
    y = inverse[1, 0] * xx + inverse[1, 1] * yy + inverse[1, 2]
    fx, fy, fw, fh = face[:4]
    radius = np.hypot((x - fx - .50 * fw) / (.49 * fw), (y - fy - .51 * fh) / (.47 * fh))
    return np.clip((1 - radius) / .27, 0, 1)


class SourceFaceRefinement:
    def __init__(self, model):
        self.detector = cv2.FaceDetectorYN.create(str(model), "", (320, 320), .72, .3, 12)
        self.original = FaceTrack()
        self.generated = FaceTrack()
        self.anchor = self.colour = None

    def apply(self, frame, source_rgb, index):
        scale = 255 / 65535 if frame.dtype == np.uint16 else 255
        target = cv2.convertScaleAbs(frame, alpha=scale)
        if not self.original.update(self.detector, source_rgb) or not self.generated.update(self.detector, target):
            raise ValueError(f"Face refinement lost a clear performer on frame {index + 1}.")
        if self.anchor is None:
            self.anchor = similarity(self.original.face[4:10].reshape(3, 2),
                                     self.generated.face[4:10].reshape(3, 2))
        return self.composite(frame, source_rgb)

    def composite(self, frame, source):
        height, width = frame.shape[:2]
        x, y, w, h = self.generated.face[:4]
        corners = np.array([[x, y, 1], [x + w, y, 1], [x, y + h, 1], [x + w, y + h, 1]])
        points = corners @ self.generated.pose[:2].T
        left, top = np.maximum(np.floor(points.min(axis=0)).astype(int), 0)
        right, bottom = np.minimum(np.ceil(points.max(axis=0)).astype(int), [width, height])
        if min(right - left, bottom - top) < 12:
            raise ValueError("The tracked face is outside the generated frame or too small to refine.")
        transform = self.generated.pose @ self.anchor @ np.linalg.inv(self.original.pose)
        warp = transform[:2].copy()
        warp[:, 2] -= [left, top]
        warped = cv2.warpAffine(source, warp, (right - left, bottom - top),
                                flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        yy, xx = np.mgrid[top:bottom, left:right].astype(np.float32)
        weight = np.minimum(
            face_weight(self.original.face, np.linalg.inv(self.generated.pose @ self.anchor), xx, yy),
            face_weight(self.generated.face, np.linalg.inv(self.generated.pose), xx, yy),
        )
        weight = weight * weight * (3 - 2 * weight)
        region = frame[top:bottom, left:right].astype(np.float32)
        peak = 65535 if frame.dtype == np.uint16 else 1
        region /= peak
        samples = weight > .7
        if not samples.any():
            raise ValueError("The tracked faces no longer line up.")
        source_lab = cv2.cvtColor(warped.astype(np.float32) / 255, cv2.COLOR_RGB2Lab)
        target_lab = cv2.cvtColor(region.clip(0, 1), cv2.COLOR_RGB2Lab)
        source_stats = np.percentile(source_lab[samples], [20, 50, 80], axis=0)
        target_stats = np.percentile(target_lab[samples], [20, 50, 80], axis=0)
        gain = np.clip((target_stats[2, 0] - target_stats[0, 0]) /
                       max(source_stats[2, 0] - source_stats[0, 0], 1), .75, 1.25)
        offset = target_stats[1] - source_stats[1] * [gain, 1, 1]
        offset[1:] = np.clip(offset[1:], -12, 12)
        colour = np.array([gain, *offset])
        self.colour = colour if self.colour is None else .15 * colour + .85 * self.colour
        source_lab[..., 0] *= self.colour[0]
        source_lab += self.colour[1:]
        matched = cv2.cvtColor(source_lab, cv2.COLOR_Lab2RGB)
        combined = (region + weight[..., None] * (matched - region)).clip(0, 1)
        result = frame.copy()
        result[top:bottom, left:right] = (np.rint(combined * peak).astype(np.uint16)
                                          if frame.dtype == np.uint16 else combined)
        return result
