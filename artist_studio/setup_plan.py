"""Read-only Studio setup. Never touch model folders, credentials or the network."""
from pathlib import Path
from stat import S_ISREG
from threading import Lock
from types import SimpleNamespace

from . import model_downloads as native

# Only recipes whose graph lookup semantics have been checked are exposed here.
COMPOSITES = {
    # Raw viewport uses the layout LoRA and the NVFP4 text graph. DWPose
    # control, opening-frame generation and manual pose are distinct routes.
    "ltx_viewport": ["ltx25_core", "ltx25_layout", "ltx25_text_encoder"],
    "ltx_frames_two_stage": ["ltx25_core", "ltx25_text_int8"],
    "h3_reference_fast": ["h3_reference_core"],
    "h3_viewport_union_quality": ["h3_reference_core", "h3_control"],
    "h3_viewport_union_fast": ["h3_reference_core", "h3_control"],
    "h3_viewport_union_full": ["h3_reference_core_full", "h3_control"],
    "h3_camera_video": ["h3_reference_core", "h3_crossview"],
    "h3_camera_video_full": ["h3_reference_core_full", "h3_crossview"],
}
BASENAME_PROFILES = frozenset({
    "h3_plate_fill_full", "h3_ripple_full", "h3_ripple_fill", "h3_ripple_fill_full",
    "ltx_alpha", "ltx_ripple", "h3_ripple", "h3_plate_fill", "interpolation_film", "ltx_paint_vfx",
    "relayvsr_x2", "relayvsr_x2_bf16", "seedvr2_7b_x2",
    "ltx25_latent_x2", "ltx25_tiled_x2", "ltx25_hdr_refine_x2",
})
PROFILES = frozenset({
    *BASENAME_PROFILES,
    *COMPOSITES,
    "flux3_klein", "flux3_klein_bf16", "flux2_klein_9b", "flux2_klein_9b_bf16",
    "qwen2511", "qwen21", "zimage_turbo", "flux2_dev", "ph3_image_edit",
    "h3_camera_still", "h3_frames", "h3_extend_turbo", "h3_extend_quality",
    "h3_reference_core_full", "h3_first_last_full", "h3_first_last", "h3_reference_core", "h3_control", "h3_crossview",
    "wan21_relight", "audio_stems", "ltx_director", "hdr_sdr", "hdr_native",
})
ALIASES = {
    "interpolation": "interpolation_film", "paint_vfx": "ltx_paint_vfx",
    "relight:h3": "h3_ripple", "relight:ltx": "ltx_ripple",
    "flux2": "flux2_klein_9b", "klein9b": "flux2_klein_9b",
    "flux2bf16": "flux2_klein_9b_bf16", "klein9bbf16": "flux2_klein_9b_bf16",
    "flux3": "flux3_klein", "flux3edit": "flux3_klein",
    "flux3bf16": "flux3_klein_bf16", "flux3editbf16": "flux3_klein_bf16",
    "zimage": "zimage_turbo", "ph3edit": "ph3_image_edit", "qwen21edit": "qwen21",
    "flux2devedit": "flux2_dev", "director:h3": "h3_first_last", "director:ltx": "ltx_director",
    "alpha": "ltx_alpha", "relight:wan21": "wan21_relight", "audio:gabox_fv4": "audio_stems",
    "plate:add": "ltx_ripple", "plate:replace": "ltx_ripple",
    "plate:ltx_full": "paintout_full", "plate:ltx_masked": "paintout_targeted",
}
# No guessed downloads for providers, graph imports, or ambiguous selections.
UNRESOLVED = frozenset("""
    chatgpt chatgptedit gemini geminiedit openai_flare openai_flareedit openai_sunburst openai_sunburstedit
    swap plate environment_swap viewport camera relight switchlight switch_x face_fix watermark passes
    upscale extend_length outpaint hdr director frames references nvidia_rtx h3_regenerate_ic
    viewport:h3 viewport:ltx switchlight:graph_import
""".split())
_scan = Lock()


def _hdr_manifest(profile):
    from .hdr_readiness import readiness
    mode = profile.split("_")[1]
    rows = readiness(mode, "hlg_video", lambda *_: None, {})["files"]
    needed = {(row["folder"], row["filename"]) for row in rows}
    ids = []
    files = []
    for key in ("ltx25_core", "ltx25_full_vae", "ltx25_sdr_hdr", "ltx25_refine", "ltx25_text_encoder"):
        pack = native.CATALOG[key]
        for item in pack["files"]:
            if (item["folder"], item["filename"]) in needed:
                if key not in ids:
                    ids.append(key)
                files.append(dict(item, gated=item.get("gated", pack["gated"])))
    if not files or {(f["folder"], f["filename"]) for f in files} != needed:
        raise ValueError("An HDR graph requirement has no verified model source.")
    return ids, dict(name="SDR to HDR" if mode == "sdr" else "Native HDR",
                     gated=any(f["gated"] for f in files), files=files,
                     license_url=native.CATALOG["ltx25_core"]["license_url"])


def _manifest(profile):
    if profile in ("hdr_sdr", "hdr_native"):
        return _hdr_manifest(profile)
    if profile in COMPOSITES:
        ids = list(COMPOSITES[profile])
        packs = [native.CATALOG[k] for k in ids]
        files = [dict(f, gated=f.get("gated", pack["gated"])) for pack in packs for f in pack["files"]]
        return ids, dict(packs[0], name=profile.replace("_", " ").title(),
                         files=files, gated=any(f["gated"] for f in files))
    if profile == "h3_frames":
        return ["h3_first_last"], native.CATALOG["h3_first_last"]
    if profile == "h3_camera_still":
        pack = native.CATALOG["flux3_klein"]
        keep = {"flux3-image-klein-int8-convrot.safetensors", "qwen3vl_4b_int8_convrot.safetensors",
                "flux2-vae.safetensors"}
        files = [item for item in pack["files"] if item["filename"] in keep]
        if {f["filename"] for f in files} != keep:
            raise ValueError("The camera opening frame needs a new recipe check.")
        return ["flux3_klein"], dict(pack, name="Camera opening frame", files=files)
    if profile == "ltx_director":
        ids = ["ltx25_core", "ltx25_text_int8"]
        core, text = [native.CATALOG[key] for key in ids]
        files = [dict(f, gated=f.get("gated", pack["gated"]))
                 for pack in (core, text) for f in pack["files"]
                 if f["folder"] != "latent_upscale_models"]
        return ids, dict(core, name="LTX Director", files=files, gated=any(f["gated"] for f in files))
    return [profile], native.CATALOG[profile]


def _loader_name(profile, name, names):
    exact_first = profile in ("h3_first_last", "h3_first_last_full", "h3_extend_turbo", "h3_extend_quality") or profile.startswith("paintout_")
    if not exact_first and profile not in BASENAME_PROFILES:
        return name
    if exact_first and name in names:
        return name
    # The Alpha and Ripple graphs take the first matching basename. Do not
    # assume the enumeration order is stable across refreshes if ambiguous.
    def norm(s):
        return s.casefold() if profile in ("ltx_alpha", "h3_ripple") else s
    matches = [n for n in names if norm(n.replace("\\", "/").split("/")[-1]) == norm(name)]
    if not matches and profile == "seedvr2_7b_x2" and name == "seedvr2_ema_vae_fp16.safetensors":
        matches = [n for n in names if n.replace(chr(92), "/").split("/")[-1] == "ema_vae_fp16.safetensors"]
    if len(matches) > 1:
        raise ValueError("Ambiguous loader choice")
    selected = matches[0] if matches else name
    path = Path(selected.replace("\\", "/"))
    if path.anchor or ".." in path.parts:
        raise ValueError("Invalid model path")
    return selected


def _resolve(profile, item, roots, names, destinations):
    """Use the loader's actual search order, not the preferred download order."""
    name = item["filename"]
    size, digest = item["size_bytes"], item["sha256"]
    pins = {(size, digest)}
    if (item["folder"], name) == ("vae", "flux2-vae.safetensors") and pins <= native._FLUX_VAE_LAYOUTS:
        pins = native._FLUX_VAE_LAYOUTS
    if not roots or not destinations:
        return "unverified", "Choose a registered model folder, then check again.", None
    try:
        selected = _loader_name(profile, name, names)
    except ValueError:
        return "unverified", "Check for duplicate or invalid model paths, then retry.", None
    for root in roots:
        path = Path(root) / selected.replace("\\", "/")
        try:
            stat = path.stat()
        except FileNotFoundError:
            if path.is_symlink():
                return "unverified", "Repair the broken model link and check again.", path
            continue
        if selected not in names or not S_ISREG(stat.st_mode):
            return "unverified", "ComfyUI cannot select this file. Refresh the model list.", path
        if (profile in ("h3_first_last", "h3_first_last_full") and item["folder"] == "vae" and name == native._H3_VAE_NAME):
            receipt = native._director_receipt(roots, {"vae": names})
            if not receipt:
                return "unverified", "Check for conflicting or unsupported Director video decoders.", path
            item["director_vae"] = receipt
            item["_verified_identity"] = native._file_identity(stat)
            return "ready", "", path
        if stat.st_size not in {s for s, _ in pins}:
            return "unverified", "The first matching file has an unexpected size. Check it before retrying.", path
        identity = native._file_identity(stat)
        sha = native._hash_flux_vae(path, identity)
        if native._file_identity(path.stat()) != identity:
            return "unverified", "File changed during verification. Recheck when the copy finishes.", path
        if (stat.st_size, sha) not in pins:
            return "unverified", "The first matching file failed verification. It will not be replaced.", path
        item["_verified_identity"] = identity
        return "ready", "", path

    if selected != name:
        return "unverified", "Selected model is no longer present. Refresh the model list.", None
    if any(str(n).replace("\\", "/").split("/")[-1].casefold() == name.casefold() for n in names):
        return "unverified", "Found a nested or differently named copy. Register its parent as a model folder or check the filename.", None
    target = Path(destinations[0]) / name
    if target.parent not in map(Path, roots):
        return "unverified", "The download folder is not in the loader's search path. Check model folders.", target
    return "missing", "", target


def plan(model_id, folders):
    model_id = ALIASES.get(model_id, model_id)
    if model_id in UNRESOLVED:
        return dict(id=model_id, name=model_id, state="unverified", files=[], install=None,
                    reason="No verified local model plan for this selection. Check mode requirements.",
                    remaining_bytes=0, manual=True)
    is_paintout = model_id.startswith("paintout_")
    if not is_paintout and model_id not in PROFILES:
        raise ValueError("Choose a supported Studio setup profile.")
    # One large integrity scan at a time. Returning a retryable state prevents
    # closed tabs and rapid mode changes from stacking disk work.
    if not _scan.acquire(blocking=False):
        return dict(id=model_id, state="checking", files=[], install=None, remaining_bytes=0)
    try:
        if is_paintout:
            from .paintout_setup import paintout_plan
            return paintout_plan(model_id, folders)
        if model_id == "audio_stems":
            from .finish_setup import audio_plan
            return audio_plan()
        result = _plan(model_id, folders)
        if model_id == "wan21_relight":
            from .finish_setup import with_wan_nodes
            return with_wan_nodes(result)
        return result
    finally:
        _scan.release()


def _plan(model_id, folders, manifest=None):
    ids, recipe = manifest or _manifest(model_id)
    # preferred_category_roots may call add_model_folder_path on a real module.
    # Pass a read-only view to mirror its destination without changing priority.
    view = SimpleNamespace(models_dir=getattr(folders, "models_dir", ""),
                           folder_names_and_paths=getattr(folders, "folder_names_and_paths", None),
                           get_folder_paths=folders.get_folder_paths)
    locations = {}
    rows = {}
    receipts = {}
    for source in recipe["files"]:
        item = dict(source)
        category = item["folder"]
        key = (category + "/" + item["filename"]).replace("\\", "/").lower()
        if key in rows:
            if any(rows[key][k] != item[k] for k in ("size_bytes", "sha256", "filename", "folder")):
                raise ValueError("Conflicting setup requirements.")
            continue
        try:
            if category not in locations:
                roots = tuple(dict.fromkeys(map(Path, folders.get_folder_paths(category))))
                destinations = native.preferred_category_roots(view, category, list(map(str, roots)))
                locations[category] = roots, set(folders.get_filename_list(category)), destinations
            state, reason, path = _resolve(model_id, item, *locations[category])
            if state == "ready":
                receipts[key] = (path, item.pop("_verified_identity"))
        except (KeyError, OSError, ValueError):
            state, reason, path = "unverified", "Could not verify this file. Check folder access and retry.", None
        rows[key] = dict(native._download_metadata(item, recipe), key=key, state=state, reason=reason,
                         installed=state == "ready", incomplete=state == "unverified",
                         destination=str(path) if path else "")
    # During long checks the artist may switch model roots or replace a file
    # already checked. Reject stale receipts, without reading the weights twice.
    for key, (path, identity) in receipts.items():
        row = rows[key]
        category = row["folder"]
        roots, names, _ = locations[category]
        try:
            current = tuple(dict.fromkeys(map(Path, folders.get_folder_paths(category))))
            selected = _loader_name(model_id, row["filename"], names)
            effective = next((r / selected for r in current if (r / selected).is_file()), None)
            if current == roots and effective == path and native._file_identity(path.stat()) == identity:
                continue
        except (OSError, KeyError, ValueError):
            pass
        row.pop("director_vae", None)
        row.update(state="unverified", installed=False, incomplete=True,
                   reason="The model or its search path changed during verification. Check again.")
    files = list(rows.values())
    missing = [f for f in files if f["state"] == "missing"]
    blocked = any(f["state"] == "unverified" for f in files)
    state = "unverified" if blocked else "missing" if missing else "ready"
    install = (dict(model_ids=ids, file_keys=[f["key"] for f in missing])
               if state == "missing" else None)
    return dict(id=model_id, name=recipe["name"], gated=recipe["gated"], license_url=recipe["license_url"],
                state=state, files=files, remaining_bytes=sum(f["size_bytes"] for f in missing), install=install)
