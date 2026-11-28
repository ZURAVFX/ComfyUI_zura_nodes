"""Ground motion for a rigid H3 addition."""

from itertools import islice

import cv2
import numpy as np


def _gray(image, size):
    pixels = np.rint(np.clip(image, 0, 1) * 255).astype(np.uint8)
    gray = cv2.cvtColor(pixels, cv2.COLOR_RGB2GRAY)
    return cv2.resize(gray, size, interpolation=cv2.INTER_AREA) if gray.shape[::-1] != size else gray


def _project(transform, point):
    projected = transform @ np.array((*point, 1.))
    return projected[:2] / projected[2]


def _ground_step(previous, current, contact, radius, forecast):
    height, width = previous.shape
    x, y = contact
    mask = np.zeros((height, width), dtype=np.uint8)
    left, right = max(0, round(x - radius)), min(width, round(x + radius) + 1)
    top, bottom = max(0, round(y - radius * .45)), min(height, round(y + radius * .6) + 1)
    if min(right - left, bottom - top) < 24:
        raise ValueError('The contact point moved outside the trackable surface.')
    mask[top:bottom, left:right] = 255
    points = cv2.goodFeaturesToTrack(previous, maxCorners=220, qualityLevel=.008,
                                    minDistance=5, mask=mask, blockSize=5)
    if points is None or len(points) < 12:
        raise ValueError('The surface has too little visible texture to track.')
    options = dict(winSize=(27, 27), maxLevel=3)
    tracked, forward, _ = cv2.calcOpticalFlowPyrLK(previous, current, points, None, **options)
    if tracked is None:
        raise ValueError('The surface track was lost.')
    returned, backward, _ = cv2.calcOpticalFlowPyrLK(current, previous, tracked, None, **options)
    if returned is None:
        raise ValueError('The surface track was lost.')
    error = np.linalg.norm((points - returned).reshape(-1, 2), axis=1)
    valid = forward.ravel().astype(bool) & backward.ravel().astype(bool) & (error < 1.4)
    if np.count_nonzero(valid) < 12:
        raise ValueError('The surface track was lost.')
    if forecast is not None:
        predicted = cv2.perspectiveTransform(points, forecast)
        stable = valid & (np.linalg.norm((predicted - tracked).reshape(-1, 2), axis=1) < 3)
        if np.count_nonzero(stable) >= 12:
            transform, inliers = cv2.findHomography(points[stable], tracked[stable], cv2.RANSAC, 2.)
            if transform is not None and np.count_nonzero(inliers) >= 12 and inliers.mean() >= .6:
                return transform
    transform, inliers = cv2.findHomography(points[valid], tracked[valid], cv2.RANSAC, 2.)
    if transform is not None and np.count_nonzero(inliers) >= 12 and inliers.mean() >= .5:
        return transform
    raise ValueError('The surface track was lost.')


class AdditionSurface:
    def __init__(self, generated, matte, offset, source_size):
        self.source_size = source_size
        self.offset = np.asarray(offset, dtype=np.float64)
        self.premultiplied = generated * matte[..., None]
        self.matte = matte

        y, x = np.where(matte >= .5)
        if not len(y):
            raise ValueError('No solid addition was found in the edited frame to track.')
        bottom = np.quantile(y, .96)
        self.contact = self.offset + (float(np.median(x[y >= bottom])), float(bottom))
        self.radius = round(np.clip(min(matte.shape) * .5, 96, 420))

    def track(self, source_frames, anchor, count):
        """Follow the same ground in both directions from the edited frame."""
        width, height = self.source_size
        scale = min(1., 1280 / max(width, height))
        size = (round(width * scale), round(height * scale))
        scale = np.asarray((size[0] / width, size[1] / height))
        origin = self.contact * scale
        images = (_gray(image, size) for image in source_frames)
        earlier = list(islice(images, anchor))
        reference = next(images, None)
        if len(earlier) != anchor or reference is None:
            raise ValueError('The edited frame could not be decoded for surface tracking.')
        motion = [None] * count
        motion[anchor] = np.eye(2, 3, dtype=np.float64)
        for sequence, indices in ((reversed(earlier), range(anchor - 1, -1, -1)),
                                  (images, range(anchor + 1, count))):
            previous = reference
            cumulative = np.eye(3)
            step = None
            for image, index in zip(sequence, indices, strict=True):
                contact = _project(cumulative, origin)
                radius = self.radius * min(scale)
                try:
                    next_step = _ground_step(previous, image, contact, radius, step)
                except ValueError:
                    try:
                        next_step = _ground_step(previous, image, contact, radius * 1.6, step)
                    except ValueError as error:
                        raise ValueError(f'{error} Clip frame {index + 1}. Try a shorter range or choose another reference frame.') from error
                step = next_step
                cumulative = step @ cumulative
                target = _project(cumulative, origin)
                across = _project(cumulative, origin + (24 * scale[0], 0))
                dx, dy = (across - target) / scale / 24
                if not np.isfinite((dx, dy, *target)).all() or not .1 <= np.hypot(dx, dy) <= 10:
                    raise ValueError(f'The surface perspective changed too far at clip frame {index + 1}.')
                # The ground supplies position and local scale. Use a
                # similarity to keep the added object upright and in proportion.
                linear = np.array(((dx, -dy), (dy, dx)))
                motion[index] = np.column_stack((linear, target / scale - linear @ self.contact))
                previous = image
        return motion

    def composite(self, source, transform, protection):
        placement = transform.copy()
        placement[:, 2] += placement[:, :2] @ self.offset
        matte = cv2.warpAffine(self.matte, placement, self.source_size, flags=cv2.INTER_LINEAR)
        foreground = cv2.warpAffine(self.premultiplied, placement, self.source_size, flags=cv2.INTER_LINEAR)
        held = protection > .001
        matte[held] = 0
        foreground[held] = 0
        return source * (1 - matte[..., None]) + foreground, matte
