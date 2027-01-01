"""Enabled Studio recipes, retaining model-specific preservation boundaries."""

UNAVAILABLE = ("This setup is not available in Studio. Choose character replacement "
               "with Wan or H3, performance recreation with LTX, or Viewport to final "
               "with H3 or LTX 2.5. Saved results are still available.")


def viewport_setup(config):
    return (config.get("workflow_mode") == "viewport"
            and config.get("edit_area") == "scene"
            and config.get("engine") in ("h3", "local")
            and not config.get("preserve_people")
            and not config.get("refine_lips")
            and (not config.get("audio_id") or
                 (config.get("engine") == "h3" and config.get("viewport_audio") == "reference"))
            and not config.get("lip_sync"))


def head_swap_setup(config):
    return (bool(config.get("h3_head_swap")) and config.get("engine") == "h3"
            and config.get("workflow_mode") == "swap" and config.get("scope") == "head"
            and config.get("edit_area") == "mask" and config.get("mask_method") == "auto"
            and not any(config.get(k) for k in ("audio_id", "lip_sync", "refine_lips", "preserve_people", "remove_text"))
            and config.get("delivery_mode", "native") == "native")


def camera_setup(config):
    return (config.get("workflow_mode") == "camera" and config.get("engine") == "h3"
            and config.get("edit_area") == "scene"
            and config.get("delivery_mode", "native") == "native"
            and not any(config.get(k) for k in
                        ("audio_id", "lip_sync", "refine_lips", "preserve_people", "remove_text", "h3_head_swap")))


def relight_setup(config):
    # Opening frames use Klein. "h3" is the legacy orchestration key;
    # the selected relight backend determines the video model independently.
    return (config.get("workflow_mode") == "relight" and config.get("engine") == "h3"
            and config.get("relight_engine", "h3") in ("h3", "wan21")
            and config.get("edit_area") == "scene"
            and not any(config.get(k) for k in
                        ("audio_id", "lip_sync", "refine_lips", "preserve_people", "h3_head_swap")))


def verified_setup(config, *, native_hdr_source=False):
    if config.get("engine") == "magi2_local":
        return (config.get("workflow_mode") == "viewport" and config.get("edit_area") == "scene"
                and not native_hdr_source and not any(config.get(k) for k in (
                    "ae_frame_contract", "custom_loras", "audio_id", "remove_text", "preserve_people",
                    "h3_head_swap", "refine_lips", "lip_sync", "viewport_footage_id")))
    if config.get("h3_character_method") == "openjutsu":
        return (config.get("engine") == "h3" and config.get("workflow_mode") == "swap"
                and config.get("scope") == "person" and config.get("mask_method") == "auto"
                and config.get("edit_area") == ("scene" if config.get("openjutsu_background") == "replace" else "mask")
                and not any(config.get(k) for k in ("audio_id", "lip_sync", "refine_lips", "preserve_people", "remove_text", "h3_head_swap")))
    if config.get("workflow_mode") == "relight":
        return relight_setup(config)
    if config.get("workflow_mode") == "camera":
        return camera_setup(config)
    if config.get("engine") == "wan2":
        route = ((config.get("workflow_mode") == "motion" and config.get("edit_area") == "scene")
                 or (config.get("workflow_mode") == "swap" and config.get("edit_area") == "mask"
                     and config.get("scope", "person") == "person" and config.get("mask_method", "auto") == "auto"))
        return (route and config.get("subject_mode", "auto") in ("auto", "people")
                and not any(config.get(k) for k in ("audio_id", "lip_sync", "refine_lips", "preserve_people", "remove_text", "h3_head_swap")))
    if config.get("h3_head_swap"):
        return head_swap_setup(config)
    if viewport_setup(config):
        return True
    if config.get("preserve_people") or config.get("refine_lips"):
        return False
    if (config.get("engine") == "local"
            and config.get("workflow_mode") == "motion"
            and config.get("edit_area") == "scene"
            and (config.get("subject_mode", "auto") in ("auto", "people")
                 or (config.get("subject_mode") == "objects" and native_hdr_source
                     and config.get("ltx_output") in ("hlg_video", "hlg_and_exr", "acescg_exr")
                     and __import__("os").environ.get("ZURA_LTX_HDR_PERFORMANCE", "0").strip() == "1"))):
        # The qualified Union/pose route regenerates the complete frame. It
        # must not be advertised or dispatched as precise masked inpainting.
        return True
    return (config.get("engine") in ("wan", "h3")
            and config.get("workflow_mode") == "swap"
            and config.get("edit_area") == "mask"
            and config.get("mask_method") == "auto"
            and config.get("scope") in ("person", "head")
            and config.get("subject_mode", "auto") in ("auto", "people"))


def require_verified_setup(config, stage=None, *, native_hdr_source=False):
    if not verified_setup(config, native_hdr_source=native_hdr_source):
        raise ValueError(UNAVAILABLE)
    if config.get("engine") == "magi2_local":
        if stage not in (None, "auto", "animate", "magi2_local"):
            raise ValueError("Use the local MAGI-2 viewport action.")
        return
    if stage == "magi2_local":
        raise ValueError("Select MAGI-2 in Viewport to Render.")
    stages = {"auto", "prepare", "approve", "design", "animate", "create_look"}
    if camera_setup(config):
        if stage is not None and stage not in ("auto", "design", "animate", "create_look", "h3"):
            raise ValueError("Create and review the camera frame, then generate the video.")
        return
    if config.get("workflow_mode") == "relight":
        if stage is not None and stage not in ("auto", "prepare", "approve", "design", "animate", "create_look", "wan21_relight"):
            raise ValueError("Choose the selected Relight video graph.")
        return
    if head_swap_setup(config):
        if stage is not None and stage not in ("auto", "animate", "h3"):
            raise ValueError("Head & face uses your portrait directly. Choose its H3 animation graph.")
        return
    if config.get("engine") == "wan2":
        stages.add("wan2")
        if stage is not None and stage not in stages:
            raise ValueError("Choose the Wan Animate 2 character replacement workflow.")
        return
    stages.update(({"h3"} if viewport_setup(config) else {"h3", "h3_enhance"}) if config["engine"] == "h3" else
                  {"background", "restyle"} if config["engine"] == "local" else
                  {"wan", "wan_speech"})
    if stage is not None and stage not in stages:
        raise ValueError("This stage is not available for the selected Studio task.")
