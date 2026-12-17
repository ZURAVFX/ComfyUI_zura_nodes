"""Prepare an offline Comfy Build. Does not sign in, upload, deploy or run a job."""
from __future__ import annotations

import argparse
import ast
import hashlib
import json
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
PACK = 'zura_director_worker'
NODES = {
    'ComfyUI-KJNodes': ('kijai/ComfyUI-KJNodes', '996b010ae4613ae0743121ace5975830dcf8e6af'),
    'ComfyUI-VideoHelperSuite': ('Kosinkadink/ComfyUI-VideoHelperSuite', '4ee72c065db22c9d96c2427954dc69e7b908444b'),
    'minimaxh3-director': ('seesee75-commits/ComfyUI-MiniMaxH3-Director', '6664d75f459d06a9672ac8fbf28ffec59fbaf71a'),
    'WhatDreamsCost-ComfyUI': ('WhatDreamsCost/WhatDreamsCost-ComfyUI', 'a1fca5acee4c0bde27dcfc717d092b1c73a694cf'),
}
H3_VAE = 'minimax_h3_video_vae_int8_convrot.safetensors'
H3 = (
    'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
    'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
    'minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors',
    'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
    'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
    'minimax_h3_audio_vae_fp32.safetensors',
    H3_VAE,
)
LTX = (
    'ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors',
    'gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors',
    'ltx-2.5-video-vae-conv-bf16.safetensors',
    'ltx-2.5-audio-vae-bf16.safetensors',
)
INIT = """from .artist_studio.director_cloud_graph import ZuraDirectorTimelineAssets
from .artist_studio.hdr_prores import ZuraSaveProRes4444

NODE_CLASS_MAPPINGS = {
    'ZuraDirectorTimelineAssets': ZuraDirectorTimelineAssets,
    'ZuraSaveProRes4444': ZuraSaveProRes4444,
}
"""


def _catalogue(source):
    """Read only literal catalogue entries. Never import Studio or its local settings."""
    tree = ast.parse(source)
    rows = {}
    for call in ast.walk(tree):
        if not (isinstance(call, ast.Call) and isinstance(call.func, ast.Name)
                and call.func.id == '_file' and len(call.args) == 7
                and all(isinstance(arg, ast.Constant) for arg in call.args)):
            continue
        folder, name, repo, revision, path, size, sha = [arg.value for arg in call.args]
        if name not in H3 + LTX or (name == H3_VAE and repo != 'Comfy-Org/MiniMax-H3'):
            continue
        item = (folder, repo, revision, path, size, sha)
        if rows.setdefault(name, item) != item:
            raise ValueError(f'Conflicting Studio catalogue entries for {name}')
    return rows


def _local_sources(source):
    # Avoid shipping the installer, download catalogue or any route handlers.
    functions = {n.name: ast.get_source_segment(source, n) for n in ast.parse(source).body
                 if isinstance(n, ast.FunctionDef) and n.name in ('_rename_noreplace', '_publish_verified')}
    graph = (ROOT / 'artist_studio/director_cloud_graph.py').read_text(encoding='utf-8-sig')
    if not any(isinstance(n, ast.ClassDef) and n.name == 'ZuraDirectorTimelineAssets'
               for n in ast.parse(graph).body):
        raise ValueError('The checkout lacks the worker timeline asset resolver.')
    return {
        '__init__.py': INIT,
        'artist_studio/__init__.py': '',
        'artist_studio/director_cloud_graph.py': graph,
        'artist_studio/hdr_prores.py': (ROOT / 'artist_studio/hdr_prores.py').read_text(encoding='utf-8-sig'),
        'artist_studio/model_downloads.py': 'import errno\nimport os\n\n' +
            functions['_rename_noreplace'] + '\n\n' + functions['_publish_verified'] + '\n',
        'paintout/__init__.py': '',
        'paintout/media_tools.py': (ROOT / 'paintout/media_tools.py').read_text(encoding='utf-8-sig'),
        'LICENSE': (ROOT / 'LICENSE').read_text(encoding='utf-8-sig'),
    }


def _inventory(engine, graph, artifacts):
    # Expected classes from the same validator that gates submissions.
    # This list is a checklist, never a claim that a worker has loaded them.
    allowed = next(ast.literal_eval(stmt.value) for stmt in ast.parse(graph).body
                   if isinstance(stmt, ast.Assign) and isinstance(stmt.targets[0], ast.Name)
                   and stmt.targets[0].id == '_NODES')
    h3_only = {'MiniMaxH3DirectorCS', 'MiniMaxH3AddGuide', 'LoraLoaderModelOnly', 'BasicGuider',
               'BasicScheduler', 'VAEDecode', 'VAEDecodeAudio'}
    ltx_only = {'LTXDirector', 'LTXDirectorGuide', 'LTXVAddGuide', 'CLIPTextEncode',
                'LTXVAudioVAEEncode', 'LTXVAudioVAEDecode', 'SolidMask', 'SetLatentNoiseMask',
                'LTXVConcatAVLatent', 'CFGGuider', 'ManualSigmas', 'LTXVSeparateAVLatent',
                'LTXVCropGuides', 'VAEDecodeTiled'}
    exclude = {'ltx': h3_only, 'h3': ltx_only, 'both': set()}[engine]
    nodes = sorted((allowed - exclude) | {'ZuraDirectorTimelineAssets'})
    return dict(endpoint='', verified=False, prores=False, nodes=nodes,
                computeConfig={'min':None, 'max':None, 'keepWarmSeconds':None},
                models=[m['filename'] for m in artifacts],
                modelSha256={m['filename']: m['sha256'] for m in artifacts})


def prepare(dest, engine, vae=None):
    if engine not in ('h3', 'ltx', 'both'):
        raise ValueError('Choose h3, ltx or both.')
    if (engine == 'ltx' and vae is not None) or (engine != 'ltx' and vae not in ('kijai', 'comfy-org')):
        raise ValueError('Choose the installed H3 decoder with --h3-vae only for builds containing H3.')
    source = (ROOT / 'artist_studio/model_downloads.py').read_text(encoding='utf-8-sig')
    rows = _catalogue(source)
    if vae == 'kijai':
        rows[H3_VAE] = ('vae', 'Kijai/MiniMax-H3-experimental', '43680538b2fc75274b1852b41b1e9cc7956b5dfb',
                        H3_VAE, 3171670912, '9bb2d96f218c76babd85e0611b85ca8fb330a90546c01a0005e8a58a59593410')
    files = _local_sources(source)
    artifacts, total = [], 0
    names = {'ltx': LTX, 'h3': H3, 'both': H3+LTX}[engine]
    for name in names:
        kind, repo, rev, remote, size, digest = rows[name]
        if not (re.fullmatch('[a-f0-9]{40}', rev) and re.fullmatch('[a-f0-9]{64}', digest)
                and size > 0 and remote.split('/')[-1] == name):
            raise ValueError('Unpinned model: ' + name)
        artifacts.append(dict(type=kind, filename=name, sha256=digest,
                              sourceUri=f'https://huggingface.co/{repo}/resolve/{rev}/{remote}'))
        total += size
    skip = {'h3': 'WhatDreamsCost-ComfyUI', 'ltx': 'minimaxh3-director', 'both': None}[engine]
    nodes = [dict(name=name, repository='https://github.com/' + repo, gitRef=ref)
             for name, (repo, ref) in NODES.items() if name != skip]
    nodes.append(dict(name=PACK, source='local', localPath=PACK))
    definition = dict(schema='distribution-definition/0', baseComfyVersion='v0.49.1',
                      models=artifacts, customNodes=nodes)
    spec = dict(schema='comfy-build/1', id=None, name='Zura Director ' + {'h3':'H3','ltx':'LTX','both':'H3 and LTX'}[engine],
                description='Timed Director shots with local media references and ProRes delivery.',
                syncedRevision=None, definition=definition)
    inventory = _inventory(engine, files['artist_studio/director_cloud_graph.py'], artifacts)
    dest = Path(dest)
    dest.mkdir(parents=True, exist_ok=False)
    pack = dest / 'custom_nodes' / PACK
    hashes = {}
    for name, text in files.items():
        target = pack / name
        target.parent.mkdir(parents=True, exist_ok=True)
        data = text.encode('utf-8')
        target.write_bytes(data)
        hashes[name] = hashlib.sha256(data).hexdigest()
    # JSON syntax is valid YAML and keeps this generator dependency-free.
    (dest / 'comfy-build.yaml').write_bytes((json.dumps(spec, indent=2)+'\n').encode())
    (dest / 'check-export.json').write_bytes((HERE / 'check-export.json').read_bytes())
    receipt = dict(engine=engine, h3Vae=vae, modelCount=len(artifacts), modelBytes=total, workerSha256=hashes)
    (dest / 'build-receipt.json').write_bytes((json.dumps(receipt, indent=2)+'\n').encode())
    (dest / 'inventory.template.json').write_bytes((json.dumps(inventory, indent=2)+'\n').encode())
    return receipt


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path, help='New directory outside ComfyUI')
    parser.add_argument('--engine', choices=('h3', 'ltx', 'both'), required=True)
    parser.add_argument('--h3-vae', choices=('kijai', 'comfy-org'))
    opts = parser.parse_args()
    print(json.dumps(prepare(opts.destination, opts.engine, opts.h3_vae), indent=2))
