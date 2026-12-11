"""Single file boundary for Paintout readers and the workstation picker."""
from collections import OrderedDict
from pathlib import Path
from threading import RLock
import os
import re

VIDEO_EXTENSIONS = frozenset({".mov", ".mp4", ".mxf", ".mkv", ".avi", ".webm"})
IMAGE_EXTENSIONS = frozenset({".exr", ".png", ".tif", ".tiff", ".jpg", ".jpeg", ".webp"})
AUDIO_EXTENSIONS = frozenset({'.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg', '.opus', '.aif', '.aiff', '.ac3'})
_MEDIA_EXTENSIONS = VIDEO_EXTENSIONS | IMAGE_EXTENSIONS
# Reject playlist/manifest demuxers; a supported suffix alone is not a format check.
LOCAL_VIDEO_INPUT = ("-protocol_whitelist", "file,pipe", "-format_whitelist",
                     "mov,matroska,webm,avi,mxf,asf,mpeg,mpegvideo")
LOCAL_AUDIO_INPUT = (*LOCAL_VIDEO_INPUT[:-1], LOCAL_VIDEO_INPUT[-1] + ",wav,mp3,aac,flac,ogg,aiff,ac3")
_SELECTIONS = OrderedDict()
_LOCK = RLock()
_MAX_SELECTIONS = 256


def _absolute(raw):
    path = Path(raw).expanduser()
    if not path.is_absolute() or ".." in path.parts or any(":" in s for s in path.parts[1:]):
        raise ValueError("Choose a supported local file with the file picker.")
    return path


def _media_type(path, *, allow_audio=False):
    if path.is_dir():
        return "sequence"
    extensions = _MEDIA_EXTENSIONS | AUDIO_EXTENSIONS if allow_audio else _MEDIA_EXTENSIONS
    if path.suffix.lower() in extensions and path.is_file():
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


def _project_media_root(folders, candidate):
    """Accept owned project images/masks without opening the rest of the user directory."""
    getter = getattr(folders, "get_user_directory", None)
    if getter is None:
        return None
    home = Path(os.path.abspath(getter()))
    relative_root = Path("zura/paintout/projects")
    lexical, real = home / relative_root, home.resolve() / relative_root
    if lexical.resolve() != real:
        return None
    for base in (lexical, real):
        if _within(candidate, base):
            parts = candidate.relative_to(base).parts
            if len(parts) >= 3 and re.fullmatch(r"[0-9a-f]{16,32}", parts[0]):
                project = real / parts[0]
                return project if project.resolve() == project else None
    return None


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


def resolve_media(raw, *, allow_relative=False, allow_audio=False):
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
    project = None if managed or grants else _project_media_root(folder_paths, candidate)
    if not managed and not grants and project is None:
        raise ValueError("Use the local file picker again or place the media in ComfyUI input.")
    try:
        resolved = candidate.resolve(strict=True)
    except OSError as exc:
        raise ValueError("The selected media is not available.") from exc
    # A selection authorises only its real path, not aliases substituted later.
    if (not any(_within(resolved, directory) for directory in managed) and
            not any(_selected_path(resolved, selected, kind) for selected, kind in grants) and
            not (project is not None and _within(resolved, project) and
                 resolved.suffix.lower() in IMAGE_EXTENSIONS and resolved.is_file())):
        raise ValueError("The selected media is outside the authorised folder.")
    _media_type(resolved, allow_audio=allow_audio)
    return resolved
