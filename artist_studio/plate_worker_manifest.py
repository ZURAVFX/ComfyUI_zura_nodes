"""Build-time and runtime pins for the private Plate worker. No Comfy imports."""

import ast
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
H3 = (
    "fasth3_omniref_8step_pruned_int8_convrot.safetensors",
    "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
    "minimax_h3_video_vae_fp16.safetensors",
    "minimax_H3_Ripple-v1.safetensors",
    "minimax_h3_video_vae_int8_convrot.safetensors",
    "minimax_h3_audio_vae_fp32.safetensors",
    "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors",
)
_COMMON = """ZuraPlateGuideFile UNETLoader CLIPLoader VAELoader LoraLoaderModelOnly ModelAttentionBackend
RandomNoise BasicScheduler KSamplerSelect SamplerCustomAdvanced VAEDecode ImageFromBatch CreateVideo SaveVideo"""
_NODES = {
    "ltx": """ZuraPaintoutGuideMemory LTXICLoRALoaderModelOnly LTXVVAEForceFloat32 LTXVConditioning
    EmptyLTXVLatentVideo LTXAddVideoICLoRAGuide LTXAddVideoICLoRAGuideAdvanced LTXVEmptyLatentAudio
    LTXVConcatAVLatent LTXVSeparateAVLatent LTXVCropGuides KSampler CFGGuider CLIPTextEncode
    VAEDecodeTiled GrowMask BlockifyMask InvertMask""",
    "h3": """ZuraRippleWorkerInputs WN_RippleApply BlockSparseAttention MiniMaxH3SigmaShift
    MiniMaxH3ReferenceToVideo MiniMaxH3AddGuide ModelPatchLoader MiniMaxH3FunControlNetApply BasicGuider""",
}


def classes(engine):
    return set((_COMMON + " " + _NODES[engine]).split())


@lru_cache(maxsize=2)
def catalogue(engine):
    """Read literal model records, without starting installers or importing custom nodes."""
    if engine not in _NODES:
        raise ValueError("Choose H3 or LTX.")
    rows = {}
    names = set(H3) if engine == "h3" else {"LTX25_Ripple_v11.safetensors"}
    if engine == "ltx":
        tree = ast.parse((ROOT / "paintout/model_downloads.py").read_text(encoding="utf-8-sig"))
        packs = next(
            ast.literal_eval(n.value)
            for n in tree.body
            if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name) and n.targets[0].id == "CATALOG"
        )
        for key in ("targeted", "full"):
            for f in packs[key]["files"]:
                rows[f["filename"]] = f
    source = (ROOT / "artist_studio/model_downloads.py").read_text(encoding="utf-8-sig")
    for call in ast.walk(ast.parse(source)):
        if (
            isinstance(call, ast.Call)
            and isinstance(call.func, ast.Name)
            and call.func.id == "_file"
            and len(call.args) == 7
            and all(isinstance(x, ast.Constant) for x in call.args)
        ):
            folder, name, repo, rev, path, size, digest = [a.value for a in call.args]
            if name not in names:
                continue
            row = {
                "filename": name,
                "folder": folder,
                "repo": repo,
                "revision": rev,
                "remote_path": path,
                "size_bytes": size,
                "sha256": digest,
            }
            if rows.setdefault(name, row)["sha256"] != digest:
                raise ValueError("Inconsistent Plate model pins for " + name)
    if not names <= rows.keys():
        raise ValueError("Missing a Plate model pin.")
    return rows
