"""Frame-indexed SDR plate preparation and source-resolution relighting."""

from contextlib import ExitStack, contextmanager
from fractions import Fraction
from pathlib import Path

import av
import cv2
import numpy as np

STILLS = {".png", ".bmp", ".tif", ".tiff", ".jpg", ".jpeg", ".webp"}


def native_count(count, rate):
    """Number of real 24 fps frames before H3's final-frame padding."""
    return int(Fraction(count * 24, 1) / rate + Fraction(1, 2))


def sample_index(index, count, rate, target_count, target_rate):
    """Nearest presentation time, with both endpoints pinned to real frames."""
    if index == 0:
        return 0
    if index == target_count - 1:
        return count - 1
    return min(count - 1, int(index * Fraction(rate) / target_rate + Fraction(1, 2)))


def native_frames(frames, count, rate):
    """Return one unblended H3 sample per source timestamp, ignoring its padded tail."""
    real = native_count(count, rate)
    if real < 1:
        raise ValueError("Choose a longer source clip.")
    current = -1
    for index in range(count):
        target = sample_index(index, real, 24, count, rate)
        while current < target:
            frame = next(frames, None)
            if frame is None:
                raise ValueError("The H3 decode ended before the last source frame.")
            current += 1
        yield frame


def input_path(name):
    import folder_paths

    root = Path(folder_paths.get_input_directory()).resolve()
    path = (root / name).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError("Choose a file in the ComfyUI input directory.")
    return path


def opened(path):
    return av.open(
        str(path),
        options={
            "protocol_whitelist": "file,pipe",
            "format_whitelist": "mov,matroska,webm,avi,mxf,mp4,mpegts,gif,image2,png_pipe,jpeg_pipe,tiff_pipe,bmp_pipe,webp_pipe",
        },
    )


def source_info(path):
    with opened(path) as container:
        stream = container.streams.video[0]
        count = stream.frames or sum(1 for _ in container.decode(stream))
        if stream.codec_context.color_trc in (16, 18):
            raise ValueError("Convert HDR footage to an SDR working plate for H3.")
        if stream.sample_aspect_ratio not in (None, 0, 1):
            raise ValueError("Convert anamorphic footage to square pixels before generating.")
        return stream.width, stream.height, count, stream.average_rate or Fraction(24)


def active_picture(path, frames):
    """Find a baked black border shared by five positions across the shot."""
    samples = {round(i * (frames - 1) / 4) for i in range(5)}
    rows = columns = None
    with opened(path) as media:
        for index, frame in enumerate(media.decode(video=0)):
            if index not in samples:
                continue
            bright = frame.to_ndarray(format="gray") > 16
            y = bright.sum(axis=1) >= max(2, frame.width // 200)
            x = bright.sum(axis=0) >= max(2, frame.height // 200)
            rows = y if rows is None else rows | y
            columns = x if columns is None else columns | x
            if index == max(samples):
                break
    if rows is None or not rows.any() or not columns.any():
        return None
    top, bottom = np.flatnonzero(rows)[[0, -1]]
    left, right = np.flatnonzero(columns)[[0, -1]]
    right, bottom = right + 1, bottom + 1
    if right - left < len(columns) // 4 or bottom - top < len(rows) // 4:
        return None
    if max(left, top, len(columns) - right, len(rows) - bottom) < 8:
        return None
    return tuple(map(int, (left, top, right, bottom)))


@contextmanager
def paired_frames(source, matte, start=0, count=None):
    with ExitStack() as stack:
        plate = stack.enter_context(opened(source))
        alpha = stack.enter_context(opened(matte))
        source_frames = plate.decode(video=0)
        masks = alpha.decode(video=0)
        still = next(masks) if matte.suffix.lower() in STILLS else None

        def frames():
            # Character Replacement pairs an equal-length matte by source frame index.
            for index, frame in enumerate(source_frames):
                mask = still or next(masks, None)
                if mask is None or (frame.width, frame.height) != (mask.width, mask.height):
                    raise ValueError(
                        "Use a matte matching every source frame and its pixel dimensions."
                    )
                if index >= start:
                    if count is not None and index >= start + count:
                        return
                    yield frame, mask
            if still is None and next(masks, None) is not None:
                raise ValueError("The animated matte has more frames than the source.")

        yield frames()


def rgb(frame):
    return frame.to_ndarray(format="rgb48le").astype(np.float32) / 65535.0


def neutral_replacement_guide(image, selection):
    """Remove old material chroma before either H3 encoder sees the replacement."""
    luminance = image @ np.array((0.2126, 0.7152, 0.0722), dtype=np.float32)
    return image + selection[..., None] * (luminance[..., None] - image)


def alpha_image(frame, channel="luma"):
    from .character_mask import selection_luminance

    if channel == "alpha":
        if not any(component.is_alpha for component in frame.format.components):
            raise ValueError("This matte has no embedded alpha. Choose Black and white.")
        return frame.to_ndarray(format="rgba64le")[:, :, 3].astype(np.float32) / 65535
    if channel != "luma":
        raise ValueError("Choose Black and white or Embedded alpha.")
    # Decoding RGB expands video-range black and white, including limited-range mattes.
    return selection_luminance(rgb(frame))


def canvas(w, h, side):
    scale = min(1.0, side / max(w, h))
    fw, fh = max(1, round(w * scale)), max(1, round(h * scale))
    return fw, fh, ((fw + 31) // 32) * 32, ((fh + 31) // 32) * 32


def fit(image, dims):
    fw, fh, w, h = dims
    resized = cv2.resize(image, (fw, fh), interpolation=cv2.INTER_AREA)
    x, y = (w - fw) // 2, (h - fh) // 2
    return cv2.copyMakeBorder(resized, y, h - fh - y, x, w - fw - x, cv2.BORDER_REPLICATE)
