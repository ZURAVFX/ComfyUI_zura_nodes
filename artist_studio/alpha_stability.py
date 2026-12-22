"""Suppress sustained matte drift on a stationary background.

This is an optional holdout, not object recognition. Only consider sizeable
regions that start as background, gain opacity on multiple later frames and
keep the same underlying colour. Never copy RGB or average adjacent frames.
"""
import cv2
import numpy as np


def _colour(rgb):
    return cv2.GaussianBlur(rgb, (0, 0), 1.4)


class BackgroundHold:
    def __init__(self, samples):
        samples = iter(samples)
        first, alpha = next(samples)
        self.ref = _colour(first)
        self.base = alpha.copy()
        self.regions = []
        if (alpha > .6).mean() < .01:
            return  # An empty or translucent first frame cannot anchor a subject.
        votes = np.zeros(alpha.shape, np.uint8)
        evidence_samples = []
        for rgb, matte in samples:
            matched = (self.distance(rgb) < .045) & (matte - alpha > .33) & (alpha < .08)
            votes += matched
            evidence_samples.append(matched)
        evidence = (votes >= 2).astype(np.uint8)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
        evidence = cv2.morphologyEx(evidence, cv2.MORPH_CLOSE, kernel)
        _, ids, stats, _ = cv2.connectedComponentsWithStats(evidence)
        for label in np.flatnonzero(stats[1:, 4] >= max(64, evidence.size * .0015)) + 1:
            # Each observation must support the region as a whole. A moving
            # sleeve can cross many pixels without ever matching a static patch.
            x, y, w, h, _ = stats[label]
            if stats[label, 4] > evidence.size * .25:
                continue
            box = np.s_[max(0, y-32):y+h+32, max(0, x-32):x+w+32]
            area = ids[box] == label
            if sum(matched[box][area].mean() > .68 for matched in evidence_samples) < 2:
                continue
            footprint = cv2.dilate(area.astype(np.uint8), kernel, iterations=4)
            weight = cv2.GaussianBlur(footprint.astype(np.float32), (0, 0), 3)
            self.regions.append((box, area, weight))

    def distance(self, rgb):
        return cv2.blur(cv2.absdiff(_colour(rgb), self.ref).mean(-1), (11, 11))

    def apply(self, rgb, alpha):
        if not self.regions:
            return alpha
        difference = self.distance(rgb)
        region = np.zeros_like(alpha)
        for box, area, weight in self.regions:
            coverage = (difference[box][area] < .055).mean()
            if coverage > .6:
                np.maximum(region[box], weight * min((coverage - .6)/.22, 1.), out=region[box])
        # Release the holdout wherever the source changes, including occlusions.
        same = np.clip((.08 - difference)/.033, 0, 1)
        weight = cv2.GaussianBlur(same * region, (0, 0), 1)
        return alpha - np.maximum(alpha-self.base, 0) * np.clip(weight, 0, 1)
