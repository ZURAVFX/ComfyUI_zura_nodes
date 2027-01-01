"""Zura nodes (ComfyUI_zura_nodes) · artist controls for ComfyUI workflows.

Nodes:
- Zura Load Video: uploaded local file -> trimmed 24 fps VIDEO + decoded frames.
- Zura Mask: takes any VIDEO wire; replacement-area masks (whole character /
  whole head / face only), user-controlled blockify, pose/face conditioning,
  mask preview video and the replacement mask itself.
- Zura Wan 2.2 Looped Chunks Sampler: native WanAnimateToVideo loop with cut
  handling and built-in original-audio assembly.
- Zura Wan 2.2 Turbo Switch: lazy base/accelerated model selector.
- Zura Klein Look Presets and Optional Image Edit: scene and lighting controls.
- Zura multicam: camera planning, H3 takes, and optional Klein/Wan relight.
- Zura H3 Single Angle: a selected camera still, performance video, and original audio.
- Zura LongCat Voice: local voice cloning and text-to-speech with WAV export.
"""
from __future__ import annotations

import asyncio
from pathlib import Path

import folder_paths
from .model_folders import load_saved_folders
load_saved_folders(folder_paths)
from aiohttp import web
from server import PromptServer

# Account-session dependencies are loaded lazily when the artist connects.
from .chatgpt_image import NODE_CLASS_MAPPINGS as CHATGPT_IMAGE_NODES, NODE_DISPLAY_NAME_MAPPINGS as CHATGPT_IMAGE_NAMES
from .gemini_image import NODE_CLASS_MAPPINGS as GEMINI_IMAGE_NODES, NODE_DISPLAY_NAME_MAPPINGS as GEMINI_IMAGE_NAMES

from .longcat import NODE_CLASS_MAPPINGS as LONGCAT_NODES, NODE_DISPLAY_NAME_MAPPINGS as LONGCAT_NAMES
from .qwen_voice_design import NODE_CLASS_MAPPINGS as QWEN_DESIGN_NODES, NODE_DISPLAY_NAME_MAPPINGS as QWEN_DESIGN_NAMES
from .driving_clip import NODE_CLASS_MAPPINGS as DRIVING_NODES, NODE_DISPLAY_NAME_MAPPINGS as DRIVING_NAMES
from .mask_performer import NODE_CLASS_MAPPINGS as MASK_NODES, NODE_DISPLAY_NAME_MAPPINGS as MASK_NAMES
from .render import NODE_CLASS_MAPPINGS as RENDER_NODES, NODE_DISPLAY_NAME_MAPPINGS as RENDER_NAMES
from .speed import NODE_CLASS_MAPPINGS as SPEED_NODES, NODE_DISPLAY_NAME_MAPPINGS as SPEED_NAMES
from .klein_look import NODE_CLASS_MAPPINGS as KLEIN_NODES, NODE_DISPLAY_NAME_MAPPINGS as KLEIN_NAMES
from .multicam_v3 import NODE_CLASS_MAPPINGS as MULTICAM_NODES, NODE_DISPLAY_NAME_MAPPINGS as MULTICAM_NAMES
from .multicam_v4_clean import NODE_CLASS_MAPPINGS as CLEAN_NODES, NODE_DISPLAY_NAME_MAPPINGS as CLEAN_NAMES
from .idv2v_control import NODE_CLASS_MAPPINGS as CONTROL_NODES, NODE_DISPLAY_NAME_MAPPINGS as CONTROL_NAMES
from .h3_single_angle import NODE_CLASS_MAPPINGS as SINGLE_ANGLE_NODES, NODE_DISPLAY_NAME_MAPPINGS as SINGLE_ANGLE_NAMES

from .artist_studio.director_cloud_graph import ZuraDirectorTimelineAssets

NODE_CLASS_MAPPINGS = {"ZuraDirectorTimelineAssets": ZuraDirectorTimelineAssets}
NODE_CLASS_MAPPINGS.update(DRIVING_NODES)
NODE_CLASS_MAPPINGS.update(MASK_NODES)
NODE_CLASS_MAPPINGS.update(RENDER_NODES)
NODE_CLASS_MAPPINGS.update(SPEED_NODES)
NODE_CLASS_MAPPINGS.update(KLEIN_NODES)
NODE_CLASS_MAPPINGS.update(MULTICAM_NODES)
NODE_CLASS_MAPPINGS.update(CLEAN_NODES)
NODE_CLASS_MAPPINGS.update(CONTROL_NODES)
NODE_CLASS_MAPPINGS.update(SINGLE_ANGLE_NODES)
NODE_CLASS_MAPPINGS.update(LONGCAT_NODES)
NODE_CLASS_MAPPINGS.update(QWEN_DESIGN_NODES)

NODE_DISPLAY_NAME_MAPPINGS = {"ZuraDirectorTimelineAssets": "Resolve Director timeline media"}
NODE_DISPLAY_NAME_MAPPINGS.update(DRIVING_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(MASK_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(RENDER_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(SPEED_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(KLEIN_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(MULTICAM_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(CLEAN_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(CONTROL_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(SINGLE_ANGLE_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(LONGCAT_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(QWEN_DESIGN_NAMES)

WEB_DIRECTORY = "./web"
PACKAGE_ROOT = Path(__file__).resolve().parent
__version__ = "1.9.0"


def _register_routes():
    """Register UI routes only after ComfyUI has created PromptServer.instance."""
    server = getattr(PromptServer, "instance", None)
    if server is None:
        return

    @server.routes.post('/zura/video_candidates')
    async def zura_video_candidates(request):
        from .media_source import discover_video, require_same_origin
        require_same_origin(request)
        data = await request.json()
        keyword = str(data.get('keyword', '')).strip()[:160]
        hint = str(data.get('hint', 'live dance')).strip()[:160]
        views = max(0, min(int(data.get('minimum_views', 10000)), 1000000000))
        youtube_mode = str(data.get('youtube_mode', 'Any YouTube video'))
        shorts_only = youtube_mode == 'YouTube Shorts only (vertical)'
        duration = float(data.get('duration', 10))
        try:
            _, receipt = await asyncio.to_thread(discover_video, keyword, hint, 0, views, shorts_only)
            receipt['context'] = [keyword, hint, views, youtube_mode, duration]
            return web.json_response(receipt)
        except Exception as exc:
            return web.json_response({'error': str(exc)}, status=400)

    @server.routes.post('/zura/preview_video')
    async def zura_preview_video(request):
        from .media_source import preview_clip, require_same_origin
        require_same_origin(request)
        data = await request.json()
        try:
            result = await asyncio.to_thread(
                preview_clip, str(data.get('url', '')), float(data.get('start', 0)),
                bool(data.get('automatic', True)),
                str(data.get('youtube_mode', 'Any YouTube video')) == 'YouTube Shorts only (vertical)',
                float(data.get('duration', 10)), int(data.get('source_max_side', 1280)))
            return web.json_response(result)
        except Exception as exc:
            return web.json_response({'error': str(exc)}, status=400)


_register_routes()

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]

# Shared character-replacement interface and native Wan preparation adapters.
from .wan_artist import NODE_CLASS_MAPPINGS as WAN_ARTIST_NODES, NODE_DISPLAY_NAME_MAPPINGS as WAN_ARTIST_NAMES
from .wan_artist import ZuraWanLoadMappedPreparation
from .wan_preparation_windows import ZuraWanLoadWindowPreparation
from .bounded_video_audio import ZuraApplyBoundedReferenceAudio
from .wan_preparation_parts import ZuraWanPreparationWindow, ZuraWanCarryPoseWindow, ZuraWanSavePreparationPart
from .wan_preparation_runtime import ZuraWanMergePreparation
from .artist_studio.wan_graph_guard import ZuraWanGraphQueueGuard
from .render import ZuraWan22StreamedSampler
from .artist_studio import NODE_CLASS_MAPPINGS as STUDIO_NODES, NODE_DISPLAY_NAME_MAPPINGS as STUDIO_NAMES
from .studio_mask_cleanup import NODE_CLASS_MAPPINGS as MASK_CLEANUP_NODES, NODE_DISPLAY_NAME_MAPPINGS as MASK_CLEANUP_NAMES
from .video_latent_data import NODE_CLASS_MAPPINGS as VIDEO_DATA_NODES, NODE_DISPLAY_NAME_MAPPINGS as VIDEO_DATA_NAMES
from .h3_reference_data import NODE_CLASS_MAPPINGS as H3_REFERENCE_DATA_NODES, NODE_DISPLAY_NAME_MAPPINGS as H3_REFERENCE_DATA_NAMES
from .h3_control_data import NODE_CLASS_MAPPINGS as H3_CONTROL_DATA_NODES, NODE_DISPLAY_NAME_MAPPINGS as H3_CONTROL_DATA_NAMES
from .h3_start_frame import NODE_CLASS_MAPPINGS as H3_START_NODES, NODE_DISPLAY_NAME_MAPPINGS as H3_START_NAMES
NODE_CLASS_MAPPINGS.update(H3_START_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(H3_START_NAMES)
NODE_CLASS_MAPPINGS.update(WAN_ARTIST_NODES)
NODE_CLASS_MAPPINGS.update(STUDIO_NODES)
NODE_CLASS_MAPPINGS.update(MASK_CLEANUP_NODES)
NODE_CLASS_MAPPINGS.update(VIDEO_DATA_NODES)
NODE_CLASS_MAPPINGS.update(H3_REFERENCE_DATA_NODES)
NODE_CLASS_MAPPINGS.update(H3_CONTROL_DATA_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(WAN_ARTIST_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(STUDIO_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(MASK_CLEANUP_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(VIDEO_DATA_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(H3_REFERENCE_DATA_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(H3_CONTROL_DATA_NAMES)
NODE_CLASS_MAPPINGS.update({
    "ZuraWanLoadMappedPreparation": ZuraWanLoadMappedPreparation,
    "ZuraWanLoadWindowPreparation": ZuraWanLoadWindowPreparation,
    "ZuraApplyBoundedReferenceAudio": ZuraApplyBoundedReferenceAudio,
    "ZuraWan22StreamedSampler": ZuraWan22StreamedSampler,
    "ZuraWanPreparationWindow": ZuraWanPreparationWindow,
    "ZuraWanCarryPoseWindow": ZuraWanCarryPoseWindow,
    "ZuraWanSavePreparationPart": ZuraWanSavePreparationPart,
    "ZuraWanMergePreparation": ZuraWanMergePreparation,
    "ZuraWanGraphQueueGuard": ZuraWanGraphQueueGuard,
})
NODE_DISPLAY_NAME_MAPPINGS.update({
    "ZuraWanLoadMappedPreparation": "Zura · Load File-Backed Wan Motion",
    "ZuraWanLoadWindowPreparation": "Zura · Load Wan Motion in Sections",
    "ZuraApplyBoundedReferenceAudio": "Zura · Reference Audio for Video",
    "ZuraWan22StreamedSampler": "Zura · Wan Video Render",
    "ZuraWanPreparationWindow": "Zura · Prepare Motion Section",
    "ZuraWanCarryPoseWindow": "Zura · Continue Motion Preparation",
    "ZuraWanSavePreparationPart": "Zura · Save Motion Section",
    "ZuraWanMergePreparation": "Zura · Finish Motion Preparation",
    "ZuraWanGraphQueueGuard": "Zura · Check Motion Section",
})
for _name in STUDIO_NODES:
    _display_name = NODE_DISPLAY_NAME_MAPPINGS.get(_name, _name)
    NODE_DISPLAY_NAME_MAPPINGS[_name] = _display_name if _display_name.startswith("Zura · ") else "Zura · " + _display_name


from .dialogue_signals import NODE_CLASS_MAPPINGS as DIALOGUE_SIGNALS
for _dialogue_name, _dialogue_class in DIALOGUE_SIGNALS.items():
    NODE_CLASS_MAPPINGS.setdefault(_dialogue_name, _dialogue_class)
from .dialogue_edit import NODE_CLASS_MAPPINGS as DIALOGUE_NODES, NODE_DISPLAY_NAME_MAPPINGS as DIALOGUE_NAMES
from .dialogue_edit import register_routes as register_dialogue_routes
NODE_CLASS_MAPPINGS.update(DIALOGUE_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(DIALOGUE_NAMES)
from .audio_dialogue import NODE_CLASS_MAPPINGS as AUDIO_DIALOGUE_NODES, NODE_DISPLAY_NAME_MAPPINGS as AUDIO_DIALOGUE_NAMES
from .audio_dialogue import register_routes as register_audio_dialogue_routes
NODE_CLASS_MAPPINGS.update(AUDIO_DIALOGUE_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(AUDIO_DIALOGUE_NAMES)
if getattr(PromptServer, "instance", None) is not None:
    register_dialogue_routes(PromptServer.instance)
    register_audio_dialogue_routes(PromptServer.instance)

from .audio_stems import NODE_CLASS_MAPPINGS as STEM_NODES, NODE_DISPLAY_NAME_MAPPINGS as STEM_NAMES
from .audio_stems import register_routes as register_stem_routes
NODE_CLASS_MAPPINGS.update(STEM_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(STEM_NAMES)
if getattr(PromptServer, "instance", None) is not None:
    register_stem_routes(PromptServer.instance)

# Paintout nodes retain their standalone IDs so saved workflows remain compatible.
from .paintout import NODE_CLASS_MAPPINGS as PAINTOUT_NODES, NODE_DISPLAY_NAME_MAPPINGS as PAINTOUT_NAMES
NODE_CLASS_MAPPINGS.update(PAINTOUT_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(PAINTOUT_NAMES)

# HDR frame preparation is a small native graph utility. It does not imply
# every Studio workflow supports HDR inference.
from .artist_studio.hdr_prepare import NODE_CLASS_MAPPINGS as HDR_PREPARE_NODES, NODE_DISPLAY_NAME_MAPPINGS as HDR_PREPARE_NAMES
NODE_CLASS_MAPPINGS.update(HDR_PREPARE_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(HDR_PREPARE_NAMES)
from .artist_studio.hdr_preview_colour import NODE_CLASS_MAPPINGS as HDR_PREVIEW_NODES, NODE_DISPLAY_NAME_MAPPINGS as HDR_PREVIEW_NAMES
NODE_CLASS_MAPPINGS.update(HDR_PREVIEW_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(HDR_PREVIEW_NAMES)
from .artist_studio.hdr_detail import NODE_CLASS_MAPPINGS as HDR_DETAIL_NODES, NODE_DISPLAY_NAME_MAPPINGS as HDR_DETAIL_NAMES
NODE_CLASS_MAPPINGS.update(HDR_DETAIL_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(HDR_DETAIL_NAMES)
from .artist_studio.hdr_source import NODE_CLASS_MAPPINGS as HDR_SOURCE_NODES, NODE_DISPLAY_NAME_MAPPINGS as HDR_SOURCE_NAMES
from .artist_studio.hdr_package import NODE_CLASS_MAPPINGS as HDR_PACKAGE_NODES, NODE_DISPLAY_NAME_MAPPINGS as HDR_PACKAGE_NAMES
NODE_CLASS_MAPPINGS.update(HDR_SOURCE_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(HDR_SOURCE_NAMES)
from .artist_studio.hdr_native_source import NODE_CLASS_MAPPINGS as HDR_NATIVE_NODES, NODE_DISPLAY_NAME_MAPPINGS as HDR_NATIVE_NAMES
NODE_CLASS_MAPPINGS.update(HDR_NATIVE_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(HDR_NATIVE_NAMES)
from .artist_studio.hdr_chunk_comfy import NODE_CLASS_MAPPINGS as HDR_CHUNK_NODES, NODE_DISPLAY_NAME_MAPPINGS as HDR_CHUNK_NAMES
NODE_CLASS_MAPPINGS.update(HDR_CHUNK_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(HDR_CHUNK_NAMES)
NODE_CLASS_MAPPINGS.update(HDR_PACKAGE_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(HDR_PACKAGE_NAMES)
from .artist_studio.hdr_exact_video import NODE_CLASS_MAPPINGS as HDR_EXACT_NODES, NODE_DISPLAY_NAME_MAPPINGS as HDR_EXACT_NAMES
NODE_CLASS_MAPPINGS.update(HDR_EXACT_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(HDR_EXACT_NAMES)

# Optional UI launchers; no permanent canvas controls.
from .studio_launchers import NODE_CLASS_MAPPINGS as STUDIO_LAUNCHERS, NODE_DISPLAY_NAME_MAPPINGS as STUDIO_LAUNCHER_NAMES
NODE_CLASS_MAPPINGS.update(STUDIO_LAUNCHERS)
NODE_DISPLAY_NAME_MAPPINGS.update(STUDIO_LAUNCHER_NAMES)

# Canvas preparation is a thin adapter; sampling remains in native LTX nodes.
from .artist_studio.ltx_outpaint import NODE_CLASS_MAPPINGS as OUTPAINT_CANVAS_NODES, NODE_DISPLAY_NAME_MAPPINGS as OUTPAINT_CANVAS_NAMES
NODE_CLASS_MAPPINGS.update(OUTPAINT_CANVAS_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(OUTPAINT_CANVAS_NAMES)
from .artist_studio.outpaint_studio import NODE_CLASS_MAPPINGS as OUTPAINT_STUDIO_NODES, NODE_DISPLAY_NAME_MAPPINGS as OUTPAINT_STUDIO_NAMES
NODE_CLASS_MAPPINGS.update(OUTPAINT_STUDIO_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(OUTPAINT_STUDIO_NAMES)

# Source-space mask preparation for the optional native crop-and-stitch path.
from .artist_studio.image_edit_area import NODE_CLASS_MAPPINGS as IMAGE_EDIT_AREA_NODES, NODE_DISPLAY_NAME_MAPPINGS as IMAGE_EDIT_AREA_NAMES
NODE_CLASS_MAPPINGS.update(IMAGE_EDIT_AREA_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(IMAGE_EDIT_AREA_NAMES)

# Sparse painted controls; the fluid model, LoRA loading and sampler stay native.
from .artist_studio.paint_vfx import NODE_CLASS_MAPPINGS as PAINT_VFX_NODES, NODE_DISPLAY_NAME_MAPPINGS as PAINT_VFX_NAMES
NODE_CLASS_MAPPINGS.update(PAINT_VFX_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(PAINT_VFX_NAMES)

# Alpha inference remains native LTX; these adapters preserve source timing and RGBA delivery.
from .artist_studio.alpha_video import NODE_CLASS_MAPPINGS as ALPHA_VIDEO_NODES, NODE_DISPLAY_NAME_MAPPINGS as ALPHA_VIDEO_NAMES
NODE_CLASS_MAPPINGS.update(ALPHA_VIDEO_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(ALPHA_VIDEO_NAMES)
from .artist_studio.extract_passes import NODE_CLASS_MAPPINGS as EXTRACT_PASSES_NODES, NODE_DISPLAY_NAME_MAPPINGS as EXTRACT_PASSES_NAMES
NODE_CLASS_MAPPINGS.update(EXTRACT_PASSES_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(EXTRACT_PASSES_NAMES)
from .artist_studio.interpolation import NODE_CLASS_MAPPINGS as INTERPOLATION_NODES, NODE_DISPLAY_NAME_MAPPINGS as INTERPOLATION_NAMES
NODE_CLASS_MAPPINGS.update(INTERPOLATION_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(INTERPOLATION_NAMES)

# Crop delivery adapters; subtitle sampling uses the native two-stage LTX graph.
from .paintout.subtitle_crop import NODE_CLASS_MAPPINGS as SUBTITLE_CROP_NODES, NODE_DISPLAY_NAME_MAPPINGS as SUBTITLE_CROP_NAMES
NODE_CLASS_MAPPINGS.update(SUBTITLE_CROP_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(SUBTITLE_CROP_NAMES)

# Explicit developer node only. Approved Studio routes stay unchanged until
# native Animate 2 spatial conditioning has passed visual comparison.
from .wan_animate2_mask import NODE_CLASS_MAPPINGS as ANIMATE2_MASK_NODES, NODE_DISPLAY_NAME_MAPPINGS as ANIMATE2_MASK_NAMES
NODE_CLASS_MAPPINGS.update(ANIMATE2_MASK_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(ANIMATE2_MASK_NAMES)

# Browser account image generation, shared by nodes and the Image workspace.
NODE_CLASS_MAPPINGS.update(CHATGPT_IMAGE_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(CHATGPT_IMAGE_NAMES)
NODE_CLASS_MAPPINGS.update(GEMINI_IMAGE_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(GEMINI_IMAGE_NAMES)
from . import openai_image
from .image_guidance import ZuraImageGuidance
NODE_CLASS_MAPPINGS.update(openai_image.NODE_CLASS_MAPPINGS)
NODE_DISPLAY_NAME_MAPPINGS.update(openai_image.NODE_DISPLAY_NAME_MAPPINGS)
NODE_CLASS_MAPPINGS["ZuraImageGuidance"] = ZuraImageGuidance
NODE_DISPLAY_NAME_MAPPINGS["ZuraImageGuidance"] = "Zura · Image Guidance Painter"
if getattr(PromptServer, 'instance', None) is not None:
    from .browser_image_routes import register as register_browser_image_routes
    register_browser_image_routes(PromptServer.instance.routes)
    openai_image.register_credentials(PromptServer.instance.routes)
# Keep the legacy batch loader when it is installed; do not register a competing ID.
_legacy_comfylink = PACKAGE_ROOT.parent / "comfylink_ae" / "__init__.py"
if not _legacy_comfylink.is_file():
    from .comfylink.nodes import NODE_CLASS_MAPPINGS as COMFYLINK_NODES, NODE_DISPLAY_NAME_MAPPINGS as COMFYLINK_NAMES
    for _name, _node in COMFYLINK_NODES.items():
        NODE_CLASS_MAPPINGS.setdefault(_name, _node)
    for _name, _label in COMFYLINK_NAMES.items():
        NODE_DISPLAY_NAME_MAPPINGS.setdefault(_name, _label)

# These distinct IDs coexist with the legacy eight-bit batch loader.
from .comfylink.float_nodes import NODE_CLASS_MAPPINGS as COMFYLINK_FLOAT_NODES, NODE_DISPLAY_NAME_MAPPINGS as COMFYLINK_FLOAT_NAMES
NODE_CLASS_MAPPINGS.update(COMFYLINK_FLOAT_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(COMFYLINK_FLOAT_NAMES)
from .comfylink.ltx_colour import NODE_CLASS_MAPPINGS as COMFYLINK_LTX_NODES, NODE_DISPLAY_NAME_MAPPINGS as COMFYLINK_LTX_NAMES
NODE_CLASS_MAPPINGS.update(COMFYLINK_LTX_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(COMFYLINK_LTX_NAMES)
from .comfylink.frame_nodes import ZuraComfyLinkMatchFrames, ZuraComfyLinkRateAudio
NODE_CLASS_MAPPINGS["ZuraComfyLinkRateAudio"] = ZuraComfyLinkRateAudio
NODE_DISPLAY_NAME_MAPPINGS["ZuraComfyLinkRateAudio"] = "Zura ComfyLink Restore Audio Timing"
NODE_CLASS_MAPPINGS["ZuraComfyLinkMatchFrames"] = ZuraComfyLinkMatchFrames
NODE_DISPLAY_NAME_MAPPINGS["ZuraComfyLinkMatchFrames"] = "Zura ComfyLink Match Frames"
from .artist_studio.qwen_edit_canvas import ZuraQwenEditLatent
NODE_CLASS_MAPPINGS["ZuraQwenEditLatent"] = ZuraQwenEditLatent
NODE_DISPLAY_NAME_MAPPINGS["ZuraQwenEditLatent"] = "Qwen Edit Reference Canvas"

if getattr(PromptServer, "instance", None) is not None:
    from .comfylink.routes import register as register_comfylink_routes
    register_comfylink_routes(PromptServer.instance, __version__)

from .h3_reference_media import NODE_CLASS_MAPPINGS as H3_REFERENCE_MEDIA_NODES, NODE_DISPLAY_NAME_MAPPINGS as H3_REFERENCE_MEDIA_NAMES
NODE_CLASS_MAPPINGS.update(H3_REFERENCE_MEDIA_NODES)
NODE_DISPLAY_NAME_MAPPINGS.update(H3_REFERENCE_MEDIA_NAMES)


from .artist_studio.switch_x_nodes import NODE_CLASS_MAPPINGS as SWITCH_X_NODES
NODE_CLASS_MAPPINGS.update(SWITCH_X_NODES)
from .artist_studio.subject_detail import NODE_CLASS_MAPPINGS as SUBJECT_DETAIL_NODES
NODE_CLASS_MAPPINGS.update(SUBJECT_DETAIL_NODES)
from .artist_studio.video_credit_source import ZuraVideoCreditSource, ZuraVideoCreditAlphaOutput, ZuraVideoCreditUpscaleOutput
from .artist_studio.partner_media import PARTNER_NODES
from .artist_studio.plate_guide_file import ZuraPlateGuideFile
NODE_CLASS_MAPPINGS["ZuraPlateGuideFile"] = ZuraPlateGuideFile
NODE_CLASS_MAPPINGS.update(PARTNER_NODES)
from .artist_studio.magi2_local import ZuraMagi2Local
NODE_CLASS_MAPPINGS["ZuraMagi2Local"] = ZuraMagi2Local
NODE_DISPLAY_NAME_MAPPINGS["ZuraMagi2Local"] = "Zura Studio · MAGI-2 Local (8 fixed)"
NODE_CLASS_MAPPINGS.update(ZuraVideoCreditSource=ZuraVideoCreditSource, ZuraVideoCreditAlphaOutput=ZuraVideoCreditAlphaOutput,
                           ZuraVideoCreditUpscaleOutput=ZuraVideoCreditUpscaleOutput)
if getattr(PromptServer, "instance", None) is not None:
    from .artist_studio.switch_x_routes import register as register_switch_x
    register_switch_x(PromptServer.instance.routes)
    from .artist_studio.switchx_colab_jobs import register as register_switchx_colab
    register_switchx_colab(PromptServer.instance.routes)
    from .artist_studio.paint_vfx_finish import register as register_paint_vfx_finish
    register_paint_vfx_finish(PromptServer.instance)
    # Director Credits use the native ComfyUI partner-node queue only.
