"""Correct small scale and position drift in locked-off generated footage."""

import cv2
import numpy as np


def framing_warps(frames, check_cancelled=None):
    """Find a source transform per frame, or decline if the background breaks track."""
    frames = iter(frames)
    opening = next(frames, None)
    if opening is None:
        return None
    height, width = opening.shape[:2]
    ratio = min(1., 768 / max(width, height))
    sw, sh = round(width * ratio), round(height * ratio)
    if min(sw, sh) < 64:
        return None

    def grey(frame):
        resized = cv2.resize(frame, (sw, sh), interpolation=cv2.INTER_AREA)
        values = cv2.cvtColor(resized, cv2.COLOR_RGB2GRAY)
        if values.dtype != np.uint8:
            scale = 255. / 65535 if values.dtype == np.uint16 else 255.
            values = (values * scale).clip(0, 255).astype(np.uint8)
        return values

    reference = grey(opening)
    margin = 8
    regions = [(margin, sh*4//5, margin, sw*27//100), (sh//3, sh-margin, sw*3//4, sw-margin),
               (margin, sh*3//10, sw*27//100, sw//2)]
    patches = []
    for top, bottom, left, right in regions:
        points = cv2.goodFeaturesToTrack(reference[top:bottom, left:right], maxCorners=180,
                                        qualityLevel=.008, minDistance=5)
        if points is not None:
            patches.append(points + np.float32([left, top]))
    if not patches:
        return None
    features = np.concatenate(patches)
    if len(features) < 50:
        return None
    lk_options = {"winSize": (21, 21), "maxLevel": 3,
                  "criteria": (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 28, .01)}
    centre_small = np.array([(sw-1)/2, (sh-1)/2])
    pixels_per_sample = np.array([width / sw, height / sh])
    observations = [[1., 1., 0., 0.]]
    for frame in frames:
        if check_cancelled is not None:
            check_cancelled()
        target = grey(frame)
        positions, ok, _ = cv2.calcOpticalFlowPyrLK(reference, target, features, None, **lk_options)
        if positions is None:
            return None
        back, back_ok, _ = cv2.calcOpticalFlowPyrLK(target, reference, positions, None, **lk_options)
        if back is None:
            return None
        matched = (ok[:, 0] != 0) & (back_ok[:, 0] != 0)
        matched &= np.linalg.norm((features-back)[:, 0], axis=1) <= .85
        if matched.sum() < 50:
            return None
        source = features[matched, 0]
        affine, inliers = cv2.estimateAffine2D(source, positions[matched, 0],
                                               method=cv2.RANSAC, ransacReprojThreshold=.95)
        if affine is None or inliers.sum() < 40 or inliers.mean() < .65:
            return None
        span = np.ptp(source[inliers[:, 0] != 0], axis=0)
        sx, sy = affine[0, 0], affine[1, 1]
        offset = affine[:, :2] @ centre_small + affine[:, 2] - centre_small
        if (span[0] < sw*.5 or span[1] < sh*.45 or max(abs(affine[0, 1]), abs(affine[1, 0])) > .006
                or not (.975 <= sx <= 1.025 and .975 <= sy <= 1.025)
                or np.any(np.abs(offset) > np.array([sw, sh])*.0125)):
            return None
        observations.append([sx, sy, *(offset*pixels_per_sample)])

    if len(observations) < 3 or np.max(np.abs(np.asarray(observations)[:, 1]-1)) < .002:
        return None
    smooth = cv2.GaussianBlur(np.asarray(observations), (1, 5), sigmaX=.8, sigmaY=.8,
                              borderType=cv2.BORDER_REPLICATE)
    smooth += np.array([1., 1., 0., 0.]) - smooth[0]
    zoom, offsets = smooth[:, :2], smooth[:, 2:]
    half = (np.array([width, height])-1) / 2
    centres = half + offsets
    # One common crop keeps the cubic resampler inside the shot at every timestamp.
    margin = min(2., min(width, height) / 360)
    crop = min(1., float(np.min((np.minimum(centres, 2*half-centres)-margin)/(zoom*half))))
    if crop < .985:
        return None
    coefficients = zoom * crop
    affines = np.zeros((len(smooth), 2, 3), dtype=np.float32)
    affines[:, 0, 0], affines[:, 1, 1] = coefficients.T
    affines[:, :, 2] = centres - coefficients*half
    return affines


def apply_framing_warp(frame, matrix):
    return cv2.warpAffine(frame, matrix, (frame.shape[1], frame.shape[0]),
                          flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REFLECT_101)
