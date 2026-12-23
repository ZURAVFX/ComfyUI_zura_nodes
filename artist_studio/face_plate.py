"""CPU-only, single-face protection for HitPaw. No detector downloads."""

from fractions import Fraction
from itertools import islice
from pathlib import Path

import av
import cv2 as cv
import numpy as np

from ..paintout.media_access import LOCAL_VIDEO_INPUT
from .alpha_video import _check_cancelled


class UncertainFace(ValueError):
    pass


class SourceFaceTrack:
    def __init__(self):
        import skimage
        from skimage.feature import Cascade

        # Explicit package file only. skimage.data can try to fetch missing data.
        xml = Path(skimage.__file__).parent / "data" / "lbpcascade_frontalface_opencv.xml"
        if not xml.is_file():
            raise UncertainFace("The bundled face detector is unavailable.")
        self.detector = Cascade(str(xml))
        self.last = self.face = None
        self.age = 0

    def _detect(self, gray):
        h, w = gray.shape
        # Bound the scan while keeping small full-body faces detectable.
        scale = min(1.0, 720.0 / h, 1280.0 / w)
        small = cv.resize(gray, (round(w * scale), round(h * scale)), interpolation=cv.INTER_AREA)
        limit = round(180 * small.shape[0] / 1080)
        if limit < 24:
            raise UncertainFace("The image is too small to track a face reliably.")
        candidates = []
        for mirrored in (False, True):
            hits = self.detector.detect_multi_scale(
                cv.flip(small, 1) if mirrored else small,
                scale_factor=1.12,
                step_ratio=1.12,
                min_size=(24, 24),
                max_size=(limit, limit),
                min_neighbor_number=8,
                intersection_score_threshold=0.5,
            )
            boxes = []
            for hit in hits:
                side = hit["width"]
                x = hit["c"] + side / 2
                if mirrored:
                    x = small.shape[1] - x
                boxes.append(np.array([x, hit["r"] + side / 2, side], np.float32) / scale)
            candidates.append(boxes)
        matches = [
            (a + b) / 2
            for a in candidates[0]
            for b in candidates[1]
            if np.linalg.norm(a[:2] - b[:2]) < 0.22 * a[2] and abs(a[2] - b[2]) < 0.22 * a[2]
        ]
        if len(matches) != 1:
            raise UncertainFace("Use a single clear, small frontal face.")
        return matches[0]

    def _advance(self, gray):
        x, y, side = self.face
        track_area = np.zeros_like(gray)
        cv.ellipse(
            track_area, (round(x), round(y)), (round(side * 0.43), round(side * 0.53)), 0, 0, 360, 255, -1
        )
        features = cv.goodFeaturesToTrack(
            self.last,
            maxCorners=60,
            qualityLevel=0.01,
            minDistance=max(2.0, side / 12),
            mask=track_area,
            blockSize=3,
        )
        if features is None or len(features) < 5:
            raise UncertainFace("Too few stable facial features.")
        settings = {"winSize": (15, 15), "maxLevel": 2}
        moved, ok, err = cv.calcOpticalFlowPyrLK(self.last, gray, features, None, **settings)
        back, again, _ = cv.calcOpticalFlowPyrLK(gray, self.last, moved, None, **settings)
        good = (
            ((ok * again).ravel() != 0)
            & (np.linalg.norm((back - features)[:, 0], axis=1) < 1.0)
            & (err.ravel() < 24)
        )
        if good.sum() < max(5, len(features) * 0.5):
            raise UncertainFace("Lost the face track. Use a single continuous shot.")
        motion = (moved - features)[good, 0]
        centre = np.median(motion, axis=0)
        if (
            np.linalg.norm(centre) > 0.5 * side
            or np.median(np.linalg.norm(motion - centre, axis=1)) > 0.08 * side
        ):
            raise UncertainFace("The face moved too far between frames.")
        return self.face + np.array([*centre, 0.0], np.float32)

    def update(self, rgb, *, final=False):
        gray = cv.cvtColor(rgb, cv.COLOR_RGB2GRAY)
        if self.face is None:
            face = self._detect(gray)
        else:
            face = self._advance(gray)
            if self.age % 10 == 0 or final:
                corrected = self._detect(gray)
                if (
                    np.linalg.norm(corrected[:2] - face[:2]) > 0.25 * face[2]
                    or abs(corrected[2] - face[2]) > 0.25 * face[2]
                ):
                    raise UncertainFace("The face track could not be confirmed.")
                face = 0.7 * face + 0.3 * corrected
        x, y, s = face
        if x < s * 0.5 or y < s * 0.58 or x + s * 0.5 > gray.shape[1] or y + s * 0.58 > gray.shape[0]:
            raise UncertainFace("The face is cropped by the edge of the frame.")
        self.last, self.face = gray, face
        self.age += 1
        return face.copy()


def composite(source, provider, face):
    if source.shape != provider.shape or source.dtype != np.uint8 or provider.dtype != np.uint8:
        raise ValueError("Byte RGB frames must have matching rasters.")
    x, y, side = face
    h, w = source.shape[:2]
    x0, x1 = max(0, int(x - side)), min(w, int(x + side + 1))
    y0, y1 = max(0, int(y - side)), min(h, int(y + side + 1))
    patch = np.s_[y0:y1, x0:x1]
    src = source[patch].astype(np.float32)
    proposed = provider[patch].astype(np.float32)
    yy, xx = np.ogrid[y0:y1, x0:x1]
    r = np.hypot((xx - x) / (0.45 * side), (yy - y) / (0.56 * side))
    weight = np.clip((1 - r) / 0.36, 0, 1).astype(np.float32)
    weight = (weight**2 * (3 - 2 * weight))[..., None]
    # Avoid the service's global contrast and colour change. Keep only a small
    # part of the broad correction and locally consistent high-frequency detail.
    delta = proposed - src
    broad = cv.GaussianBlur(delta, (0, 0), max(1.0, side * 0.055))
    radius = max(1, round(side * 0.06))
    error = cv.blur(np.mean(np.abs(delta), axis=2), (2 * radius + 1,) * 2)
    agreement = 1 / (1 + (error / (0.05 * 255)) ** 4)
    detail = (delta - 0.8 * broad) * agreement[..., None]
    result = source.copy()
    result[patch] = np.rint(src + weight * detail).clip(0, 255).astype(np.uint8)
    return result


def _frames(path, start, count):
    options = dict(zip((key[1:] for key in LOCAL_VIDEO_INPUT[::2]), LOCAL_VIDEO_INPUT[1::2]))
    with path.open("rb") as stream, av.open(stream, options=options) as video:
        frames = video.decode(video=0)
        for index, frame in enumerate(islice(frames, start + count)):
            _check_cancelled()
            if index >= start:
                yield frame.to_ndarray(format="rgb24")


def track_source(path, info, start, count):
    """Run the full selection before a paid node can receive its VIDEO input."""
    if (
        type(start) is not int
        or start < 0
        or start > 7200
        or not 2 <= count <= 120
        or start + count > info["source_frames"]
        or info["width"] * info["height"] > 1920 * 1080
    ):
        raise ValueError("Choose up to 120 frames at HD or smaller, starting within the first 7,200 frames.")
    # Discover missing native components before the paid node can run.
    av.codec.Codec("ffv1", "w")
    tracker = SourceFaceTrack()
    track = []
    for i, frame in enumerate(_frames(path, start, count)):
        if frame.shape[:2] != (info["height"], info["width"]):
            raise UncertainFace("The source changed dimensions.")
        track.append(tuple(map(float, tracker.update(frame, final=i == count - 1))))
    if len(track) != count:
        raise UncertainFace("The source ended early.")
    return tuple(track)


def protect_video(original, provider, target, source, offered, selection):
    """Write only the agreed source ticks. A reviewed provider-only hold is discarded."""
    count, start = selection["frame_count"], selection["start_frame"]
    track = selection["face_plate_track"]
    rate = Fraction(source["fps_rational"])
    width, height = source["width"], source["height"]
    if (
        len(track) != count
        or not 2 <= count <= 120
        or width * height > 1920 * 1080
        or (offered["width"], offered["height"]) != (width, height)
        or abs(Fraction(offered["fps_rational"]) / rate - 1) > Fraction(1, 1000)
        or offered["source_frames"] not in (count, count + selection.get("face_fix_hold", 0))
    ):
        raise ValueError("Face Fix changed the source timing or framing.")
    with av.open(str(target), "w", format="matroska") as output:
        stream = output.add_stream("ffv1", rate=rate)
        stream.width, stream.height, stream.pix_fmt = width, height, "bgr0"
        stream.thread_count = 2
        pairs = zip(_frames(original, start, count), _frames(provider, 0, count), track, strict=True)
        for i, (plate, enhanced, box) in enumerate(pairs):
            if plate.shape != (height, width, 3):
                raise ValueError("The selected raster changed.")
            image = composite(plate, enhanced, box)
            frame = av.VideoFrame.from_ndarray(image, format="rgb24")
            frame.pts, frame.time_base = i, 1 / rate
            output.mux(stream.encode(frame))
        output.mux(stream.encode())
