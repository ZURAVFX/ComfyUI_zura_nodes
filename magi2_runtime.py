"""Pinned Windows portable runtime for the MAGI-2 model download.

Discovery is offline. Only the existing Studio download job fetches files.
No package manager, shell, post-install script or user-selected executable.
"""
from __future__ import annotations

import hashlib
import json
import os
import platform
import shutil
import stat
import tarfile
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

ASSETS = Path(__file__).resolve().parent / "artist_studio" / "magi2_assets"
ID = "magi2_local"
LICENCE = "https://huggingface.co/sand-ai/MAGI-2/blob/main/LICENSE"
RUNTIME = "MAGI-2 portable runtime"
MANIFEST = json.loads((ASSETS / "portable.json").read_text(encoding="utf8"))
WEIGHTS = json.loads((ASSETS / "weights.json").read_text(encoding="utf8"))
RUNTIME_BYTES = sum(a["size"] for a in MANIFEST)
RUNTIME_ID = hashlib.sha256(b"".join((ASSETS / name).read_bytes().replace(b"\r\n", b"\n") for name in (
    "portable.json", "fixed.json", "fast_windows.py", "fast_turbo.py", "magi2_viewport.py"
))).hexdigest()[:16]
NODES = Path("ComfyUI/custom_nodes/MAGI-2-ComfyUI")
NOTE = ("Fixed 8 steps, 1080p with refiner. Windows x64 with NVIDIA CUDA. "
        "Commercial use, including internal business evaluation, requires a written Sand AI licence.")


def legacy():
    root = Path(os.environ.get("ZURA_MAGI2_HOME") or "C:/AI/MAGI-2").expanduser()
    python = root / (".venv/Scripts/python.exe" if os.name == "nt" else ".venv/bin/python")
    if root.is_absolute() and python.is_file() and (root / NODES / "backend/fast_windows.py").is_file():
        node = root / NODES / "nodes.py"
        if (node.is_file() and 'stage.EIGHT_FAST' in node.read_text(encoding='utf8')
                and (root / NODES / "backend/fast_turbo.py").is_file()
                and (root / 'ComfyUI/custom_nodes/magi2_viewport.py').is_file()
                and shutil.which('ffmpeg') and shutil.which('ffprobe')):
            return root.resolve(), python.resolve()
    return None


def model_root(base):
    existing = None if installed(portable_root()) else legacy()
    return existing[0] / "models" if existing else Path(base) / "magi2"


def portable_root():
    data = os.environ.get('LOCALAPPDATA') or str(Path.home()/'.local/share')
    return Path(data) / 'ZuraStudio' / 'MAGI2' / RUNTIME_ID


def installed(root):
    try:
        return ((root / 'ready.txt').read_text().strip() == RUNTIME_ID and
                all((root / f).is_file() for f in ('python/python.exe','tools/ffmpeg.exe','tools/ffprobe.exe',
                    'ComfyUI/execution.py','ComfyUI/custom_nodes/magi2_viewport.py', NODES/'nodes.py',
                    NODES/'backend/fast_windows.py', NODES/'backend/fast_turbo.py',
                    'python/Lib/site-packages/torch/__init__.py','python/Lib/site-packages/triton/__init__.py')))
    except (OSError, UnicodeError):
        return False


def resolve():
    root = portable_root()
    if installed(root):
        return root, root/'python/python.exe'
    return legacy()


def recipe():
    return dict(name="MAGI-2 · Local", gated=False, license_url=LICENCE, note=NOTE,
                files=[dict(folder="magi2",filename=RUNTIME,size_bytes=RUNTIME_BYTES,
                            sha256=RUNTIME_ID,portable=True), *WEIGHTS])


def runtime_status(item):
    return {**item, 'gated':False, 'model_card':LICENCE, 'browser_url':None,
            'installed':bool(resolve()), 'incomplete':False, 'destination':str(portable_root())}


def preflight(model_dir, remaining):
    if not resolve() and (platform.system() != "Windows" or platform.machine().lower() not in ("amd64","x86_64")):
        raise RuntimeError("The MAGI-2 portable runtime needs Windows x64 and an NVIDIA GPU.")
    if not resolve():
        try:
            import torch
            if not torch.cuda.is_available() or getattr(torch.version,"hip",None):
                raise RuntimeError("MAGI-2 requires an NVIDIA GPU with a CUDA driver.")
        except ImportError:
            raise RuntimeError("MAGI-2 requires CUDA on this ComfyUI computer.") from None
    model_dir = Path(model_dir)
    model_dir.mkdir(parents=True, exist_ok=True)
    extra = 0
    if not resolve():
        storage = portable_root().parent
        storage.mkdir(parents=True,exist_ok=True)
        if portable_root().exists():
            raise RuntimeError("The MAGI-2 runtime folder is incomplete. Back it up and move it before retrying.")
        reserve = 10 * 1024**3
        if shutil.disk_usage(storage).free < reserve:
            raise RuntimeError("Allow 10 GiB of free space on your user drive for the portable runtime.")
        if storage.stat().st_dev == model_dir.stat().st_dev:
            extra = reserve
    if shutil.disk_usage(model_dir).free < remaining + extra:
        raise RuntimeError("Not enough space for MAGI-2. Choose a larger model drive in Studio settings.")


def _safe(base, relative):
    if not relative or '\\' in relative or ':' in relative or relative.startswith('/'):
        raise RuntimeError("Invalid portable file path.")
    parts = PurePosixPath(relative).parts
    if not parts or any(p in ('.','..') or p.endswith((' ','.')) for p in parts):
        raise RuntimeError("Invalid portable file name.")
    target = base.joinpath(*parts)
    if not target.resolve().is_relative_to(base.resolve()):
        raise RuntimeError("Portable file outside its package.")
    return target


class Cancelled(Exception):
    pass


def _copy(reader, target, stop):
    target.parent.mkdir(parents=True,exist_ok=True)
    with target.open("xb") as out:
        while True:
            if stop.is_set():
                raise Cancelled()
            part=reader.read(1024*1024)
            if not part:break
            out.write(part)


def unpack(archive, name, staging, stop):
    if name=="python.tar.gz":
        with tarfile.open(archive,'r:gz') as src:
            for item in src:
                if item.isdir():continue
                if not item.isfile() or not item.name.startswith("python/"):
                    raise RuntimeError("Unexpected file in the Python runtime.")
                with src.extractfile(item) as f:_copy(f,_safe(staging,item.name),stop)
        return
    with zipfile.ZipFile(archive) as src:
        for item in src.infolist():
            if item.is_dir():continue
            if stat.S_ISLNK(item.external_attr>>16):
                raise RuntimeError("Links are not supported in the portable runtime.")
            rel=item.filename
            if name.endswith(".whl"):
                first,_,rest=rel.partition("/")
                if first.endswith('.data'):
                    key,_,rel=rest.partition('/')
                    if key not in ('purelib','platlib'):continue
                dest=staging/'python/Lib/site-packages'
            else:
                _,_,rel=rel.partition('/')
                if name.startswith('ffmpeg-'):
                    if not (rel.startswith('bin/') or 'LICENSE' in rel or 'COPYING' in rel):continue
                    rel=rel.removeprefix('bin/')
                    dest=staging/'tools'
                elif name=='comfy.zip':dest=staging/'ComfyUI'
                elif name=='magi.zip':dest=staging/NODES
                else:raise RuntimeError('Unknown runtime component.')
            with src.open(item) as f:_copy(f,_safe(dest,rel),stop)


def customise(staging):
    package=staging/NODES
    edits=json.loads((ASSETS/'fixed.json').read_text(encoding='utf8'))
    for name,delta in edits.items():
        target=_safe(package,name)
        lines=target.read_text(encoding='utf8').splitlines(keepends=True)
        for edit in reversed(delta['changes']):
            i=edit['line']
            lines[i:i+edit['remove']]=edit['insert']
        data=''.join(lines).encode('utf8')
        if hashlib.sha256(data).hexdigest()!=delta['sha256']:
            raise RuntimeError('MAGI-2 fixed preset version mismatch.')
        target.write_bytes(data)
    for name in ('fast_turbo.py','fast_windows.py'):
        shutil.copyfile(ASSETS/name,package/'backend'/name)
    shutil.copyfile(ASSETS/'magi2_viewport.py',package.parent/'magi2_viewport.py')
    (package/'ZURA_CHANGES.md').write_text(
        'Zura Studio adapts this installation based on MAGI-2 for local use. Modified files include '+
        ', '.join(edits)+'. New files include backend/fast_turbo.py and backend/fast_windows.py. '
        'See LICENSE and NOTICE for Sand AI terms. Commercial use requires separate written permission.\n',
        encoding='utf8')


def provision(stop, update, request_get=None):
    import requests
    request_get=request_get or requests.get
    root=portable_root()
    if installed(root):
        update(RUNTIME,RUNTIME_BYTES)
        return
    root.parent.mkdir(parents=True,exist_ok=True)
    if root.exists():raise RuntimeError('Move the incomplete runtime folder aside before retrying.')
    done=0
    with tempfile.TemporaryDirectory(prefix='.install-',dir=root.parent) as td:
        staging=Path(td)/'payload'
        staging.mkdir()
        file=Path(td)/'component'
        for entry in MANIFEST:
            if stop.is_set():raise Cancelled()
            label='MAGI-2 · '+entry['file'].split('-')[0]
            update(label,done)
            for attempt in range(3):
                try:
                    hashed=hashlib.sha256()
                    count=0
                    with request_get(entry['url'],stream=True,timeout=(15,120)) as response:
                        response.raise_for_status()
                        with file.open('wb') as out:
                            for part in response.iter_content(chunk_size=1024*1024):
                                if stop.is_set():raise Cancelled()
                                count+=len(part)
                                if count>entry['size']:raise RuntimeError("Unexpected runtime download size.")
                                hashed.update(part)
                                out.write(part)
                                update(label,done+count)
                    if count!=entry['size'] or hashed.hexdigest()!=entry['sha256']:
                        raise RuntimeError("Runtime integrity check failed for "+entry['file'])
                    break
                except requests.RequestException:
                    if attempt==2:raise RuntimeError("Could not fetch "+entry['file']+". Check your connection and retry.") from None
                    if stop.wait(2**attempt):raise Cancelled()
            update('Preparing '+entry['file'].split('-')[0],done+count)
            unpack(file,entry['file'],staging,stop)
            file.unlink()
            done+=count
        customise(staging)
        (staging/'ready.txt').write_text(RUNTIME_ID)
        if not installed(staging):raise RuntimeError('Runtime preparation did not finish.')
        if stop.is_set():raise Cancelled()
        staging.rename(root)
