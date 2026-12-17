"""Studio profiles for LTX Remove; the native Paintout catalog owns every pin."""
from ..paintout.model_downloads import CATALOG
from .setup_plan import _plan

_PROFILES = {
    "paintout_" + scope + suffix: ids
    for scope in ("full", "targeted")
    for suffix, ids in (("", [scope]), ("_hdr", [scope + "_hdr"]),
                        ("_sdr_hdr", [scope, "hdr_conversion"]))
}
_PROFILES["paintout_hdr_conversion"] = ["hdr_conversion"]


def paintout_plan(profile, folders):
    if profile not in _PROFILES:
        raise ValueError("Choose a supported Remove setup profile.")
    ids = list(_PROFILES[profile])
    files = [item for package in ids for item in CATALOG[package]["files"]]
    # Resume still loads the transformer through ZuraPaintoutHDRPrepare.
    # hdr_conversion contains only add-ons because the repair normally ran first.
    if profile == "paintout_hdr_conversion":
        files += [item for item in CATALOG["full"]["files"] if item["folder"] == "diffusion_models"]
    recipe = {**CATALOG[ids[0]], "files": files, "gated": any(item["gated"] for item in files)}
    if len(ids) > 1:
        recipe["name"] += " + HDR conversion"
    result = _plan(profile, folders, manifest=(ids, recipe))
    # The Paintout manager owns the active job and rechecks the whole package.
    # Never forward Studio file_keys or a synthetic profile to its endpoint.
    result["active"] = None
    if profile == "paintout_hdr_conversion" and any(
            row["folder"] == "diffusion_models" and not row["installed"] for row in result["files"]):
        result.update(state="unverified", install=None, reason="Restore the original repair model before resuming HDR.")
    if result["install"]:
        result["install"] = {"path": "/zura/paintout/model-downloads", "model_ids": ids}
    return result
