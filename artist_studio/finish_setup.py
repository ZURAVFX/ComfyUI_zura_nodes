"""Read-only setup checks. Model availability never grants licence or render approval."""
from importlib.metadata import PackageNotFoundError, version
from importlib.util import find_spec
from stat import S_ISREG

AUDIO_BYTES = 913_026_650  # verified against audio_stems.DIGEST
AUDIO_CLASSES = {"LoadAudio", "ZuraSplitAudioStems", "ZuraSaveAudioStems"}
AUDIO_MODULES = ("bs_roformer", "beartype", "einops", "librosa", "rotary_embedding_torch", "soundfile", "torch", "torchaudio")


def _nodes(result, required):
    import nodes
    missing = sorted(required.difference(nodes.NODE_CLASS_MAPPINGS))
    result = dict(result, missing_nodes=missing)
    if missing:
        result.update(state="unverified", install=None, reason="Missing ComfyUI nodes: " + ", ".join(missing))
    return result


def with_wan_nodes(result):
    from .wan21_relight import REQUIRED_NODES
    plan = _nodes(dict(result, scope="Wan 2.1 animation only. Supply a lighting frame or set up its image model separately."), REQUIRED_NODES)
    # Display names from ComfyUI's node registry. Not trusted install targets.
    packs = {
        "ComfyUI Execution Inversion": {"ForLoopOpen", "ForLoopClose"},
        "ComfyUI Essentials": {"SimpleMath+"},
        "ComfyUI Easy Use": {"easy int"},
        "ComfyUI KJNodes": {"ImageResizeKJv2", "PathchSageAttentionKJ", "GetImageSizeAndCount"},
    }
    plan["missing_packs"] = [name for name, classes in packs.items() if classes.intersection(plan["missing_nodes"])]
    if plan["missing_packs"]:
        plan["reason"] = "Check " + ", ".join(plan["missing_packs"]) + ". " + plan["reason"]
    return plan


def _checkpoint(path, validate):
    try:
        before = path.stat()
    except FileNotFoundError:
        if not path.is_symlink():
            return "missing", "With permission, put the original voc_fv4.ckpt in ComfyUI/models/audio_separation."
        return "unverified", "Repair the broken FV4 link."
    if S_ISREG(before.st_mode) and before.st_size == AUDIO_BYTES:
        if validate(str(path), before.st_size, before.st_mtime_ns) and path.stat() == before:
            return "ready", ""
    return "unverified", "The checkpoint does not match the original Gabox FV4 file. Nothing was replaced."


def audio_plan():
    from .. import audio_stems as stems
    try:
        state, reason = _checkpoint(stems.checkpoint_path(), stems._valid_checkpoint)
    except OSError:
        state, reason = "unverified", "Cannot read the FV4 checkpoint. Check access and try again."
    missing = [m for m in AUDIO_MODULES if find_spec(m) is None]
    try:
        pinned = version("bs-roformer") == "0.4.1"
    except PackageNotFoundError:
        pinned = False
    if not pinned:
        missing = ["bs-roformer==0.4.1", *(m for m in missing if m != "bs_roformer")]
    item = dict(folder="audio_separation", filename=stems.CHECKPOINT, size_bytes=AUDIO_BYTES,
                key="audio_separation/" + stems.CHECKPOINT, sha256=stems.DIGEST, state=state, reason=reason)
    if missing:
        reason = ("Check ComfyUI's Python environment: " + ", ".join(missing) + ". " + reason).strip()
        state = "unverified"
    return _nodes(dict(id="audio_stems", name="Separate stems · Gabox FV4", state=state, reason=reason,
                       files=[item], missing_dependencies=missing, manual=True, source=stems.MODEL_SOURCE,
                       remaining_bytes=0, active=None, install=None), AUDIO_CLASSES)
