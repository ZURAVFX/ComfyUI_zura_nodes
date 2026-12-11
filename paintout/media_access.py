"""Single file boundary for Paintout readers and the workstation picker."""
from collections import OrderedDict
from pathlib import Path
from threading import RLock
import os

VIDEO_EXTENSIONS = frozenset({".mov", ".mp4", ".mxf", ".mkv", ".avi", ".webm"})
IMAGE_EXTENSIONS = frozenset({".exr", ".png", ".tif", ".tiff", ".jpg", ".jpeg", ".webp"})
_MEDIA_EXTENSIONS = VIDEO_EXTENSIONS | IMAGE_EXTENSIONS
# Reject playlist/manifest demuxers; a supported suffix alone is not a format check.
LOCAL_VIDEO_INPUT = ("-protocol_whitelist", "file,pipe", "-format_whitelist",
                     "mov,matroska,webm,avi,mxf,asf,mpeg,mpegvideo")
_SELECTIONS = OrderedDict()
_LOCK = RLock()
_MAX_SELECTIONS = 256


def _absolute(raw):
    path = Path(raw).expanduser()
    if not path.is_absolute() or ".." in path.parts or any(":" in s for s in path.parts[1:]):
        raise ValueError("Choose a supported local file with the file picker.")
    return path


def _media_type(path):
    if path.is_dir():
        return "sequence"
    if path.suffix.lower() in _MEDIA_EXTENSIONS and path.is_file():
        return "file"
    raise ValueError("Choose a supported video, image, or frame sequence.")


def _comfy_roots(folders):
    roots = []
    for storage in ("input", "output", "temp"):
        getter = getattr(folders, f"get_{storage}_directory", None)
        if getter is not None:
            original = Path(os.path.abspath(getter()))
            roots.append((original, original.resolve()))
    return roots


def _within(path, directory):
    return path == directory or path.is_relative_to(directory)


def _selected_path(path, selected, kind):
    if path == selected:
        return True
    return kind == "sequence" and path.parent == selected and path.suffix.lower() in IMAGE_EXTENSIONS


def grant_native_selection(raw, *, sequence=False):
    """Only the server-owned OS chooser may authorise an external source."""
    path = _absolute(raw).resolve(strict=True)
    kind = _media_type(path)
    if (kind == "sequence") != sequence:
        raise ValueError("Choose the matching file or sequence folder.")
    with _LOCK:
        _SELECTIONS[path] = kind
        _SELECTIONS.move_to_end(path)
        while len(_SELECTIONS) > _MAX_SELECTIONS:
            _SELECTIONS.popitem(last=False)
    return path


def resolve_media(raw, *, allow_relative=False):
    """Reject unapproved paths before probing and recheck after resolving links."""
    import folder_paths
    if not isinstance(raw, (str, Path)) or not str(raw).strip():
        raise ValueError("Choose a supported local file or frame sequence.")
    candidate = Path(raw).expanduser()
    if allow_relative and not candidate.is_absolute():
        candidate = Path(folder_paths.get_input_directory()) / candidate
    candidate = _absolute(candidate)
    managed = [real for lexical, real in _comfy_roots(folder_paths)
               if _within(candidate, lexical) or _within(candidate, real)]
    with _LOCK:
        grants = [(selected, kind) for selected, kind in _SELECTIONS.items()
                  if _selected_path(candidate, selected, kind)]
    if not managed and not grants:
        raise ValueError("Use the local file picker again or place the media in ComfyUI input.")
    try:
        resolved = candidate.resolve(strict=True)
    except OSError as exc:
        raise ValueError("The selected media is not available.") from exc
    # A selection authorises only its real path, not aliases substituted later.
    if (not any(_within(resolved, directory) for directory in managed) and
            not any(_selected_path(resolved, selected, kind) for selected, kind in grants)):
        raise ValueError("The selected media is outside the authorised folder.")
    _media_type(resolved)
    return resolved
