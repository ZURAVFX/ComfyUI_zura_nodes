"""Estimate a coarse RGB correction from frames at the same shot times."""

import torch.nn.functional as F


def colour_offsets(previous, incoming):
    """Return per-frame and median colour offsets on a small spatial grid."""
    height, width = incoming.shape[1:3]
    rows = max(1, min(6, height // 16))
    columns = max(1, min(6, width // 16))
    block = 8
    size = (rows * block, columns * block)
    before = F.adaptive_avg_pool2d(previous.movedim(-1, 1).float(), size)
    after = F.adaptive_avg_pool2d(incoming.movedim(-1, 1).float(), size)
    patches = (before - after).unfold(2, block, block).unfold(3, block, block)
    offsets = patches.flatten(-2).median(dim=-1).values
    return offsets, offsets.median(dim=0).values
