"""Fit a requested aspect and megapixel target to a model's raster limits."""

from math import ceil, floor, isfinite, log, sqrt


def resolution_size(ratio, megapixels, *, step, min_dimension, max_dimension, max_pixels):
    """Match the flexible ratio picker in web/source_model_resolution.js."""
    if not (isfinite(ratio) and ratio > 0 and isfinite(megapixels) and megapixels > 0):
        raise ValueError("Choose a valid image size.")
    if not all(isinstance(n, int) and n > 0 for n in (step, min_dimension, max_dimension, max_pixels)):
        raise ValueError("Choose valid model raster limits.")
    minimum = ceil(min_dimension / step)
    maximum = max_dimension // step
    budget = max_pixels // (step * step)
    if maximum < minimum or budget < minimum ** 2:
        raise ValueError("The selected size is smaller than the model grid.")

    portrait = ratio < 1
    aspect = 1 / ratio if portrait else ratio
    feasible_aspect = min(aspect, maximum / minimum)
    target = max(minimum ** 2, min(
        megapixels * 1e6 / (step * step), budget, maximum ** 2 / feasible_aspect,
    ))
    tolerance = max(0.03, min(0.16, 1.25 / sqrt(target / feasible_aspect)))
    low_area, high_area = target * (1 - tolerance), min(budget, target * (1 + tolerance))
    best = None
    for long in range(minimum, min(maximum, budget // minimum) + 1):
        short_limit = min(long, budget // long)
        low = max(minimum, ceil(low_area / long))
        high = min(short_limit, floor(high_area / long))
        if low <= high:
            ideal = max(low, min(high, long / aspect))
        else:
            ideal = max(minimum, min(short_limit, target / long))
        for short in range(floor(ideal), ceil(ideal) + 1):
            area = long * short
            outside = max(0, low_area - area, area - high_area)
            error = abs(log((long / short) / aspect))
            distance = abs(area - target)
            if (best is None or outside < best[0] or outside == best[0] and
                    (error < best[1] - 1e-12 or abs(error - best[1]) <= 1e-12 and distance < best[2])):
                best = outside, error, distance
                axes = long * step, short * step
    return axes[::-1] if portrait else axes
