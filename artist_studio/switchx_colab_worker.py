"""Execute one SwitchX job privately on its allocated Colab VM.

Run via the Google Colab CLI after uploading /content/input.zip. The bundle
contains data only. Code, models and optional nodes come from pinned sources.
"""
from __future__ import annotations

import errno
import hashlib
import importlib.util
import json
import os
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path, PurePosixPath, PureWindowsPath
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from zipfile import ZIP_STORED, ZipFile


ZURA_COMMIT = "3733bcde35420aaba2f9fd212298965e0994a190"
COMFY_COMMIT = "d26f67f3b9b4dc05fab19ad385b17d2c2886303c"
DEPTH_PACK_COMMIT = "c2655d2970d810d8a3d71deed204cdf416b66132"
TERMINALS = {"ZuraSwitchXDeliver", "ZuraSwitchXDeliverSegments", "ZuraSaveProRes4444"}
NODES = {
    "AudioConcat", "BasicGuider", "BasicScheduler", "CLIPLoader", "CreateVideo",
    "DepthAnythingV2Preprocessor", "EmptyAudio", "GetVideoComponents", "GrowMask",
    "H3ReferenceAudio", "H3ReferenceVideo", "ImageScale", "KSamplerSelect",
    "LoadAudio", "LoadImage", "LoadVideo", "LoraLoaderModelOnly", "MiniMaxH3AddGuide",
    "MiniMaxH3ContextWindows", "MiniMaxH3FunControlNetApply", "MiniMaxH3ReferenceToVideo",
    "MiniMaxH3SigmaShift", "ModelAttentionBackend", "ModelPatchLoader", "RandomNoise",
    "SamplerCustomAdvanced", "TrimAudioDuration", "UNETLoader", "VAEDecode", "VAEDecodeAudio",
    "VAEEncode", "VAELoader", "Video Slice", "ZuraComfyLinkRateAudio", "ZuraH3LockReferenceAudio",
    "ZuraH3SourceStructure", "ZuraSwitchXGuide", "ZuraSwitchXNativeReference",
    "ZuraSwitchXLookFrame", "ZuraSwitchXLockPrefix", "ZuraSwitchXProtectedLatent",
    "ZuraSwitchXStoreSegment", "ZuraSwitchXAudioWindow",
} | TERMINALS
MEDIA_FIELDS = {
    "LoadAudio": ("audio",), "LoadImage": ("image",), "LoadVideo": ("file",),
    "ZuraSwitchXNativeReference": ("source",), "ZuraSwitchXGuide": ("source", "matte"),
    "ZuraSwitchXLookFrame": ("source",), "ZuraSwitchXDeliver": ("source", "audio_file"),
    "ZuraSwitchXDeliverSegments": ("source", "audio_file"),
}
MODEL_FIELDS = {
    "UNETLoader": ("diffusion_models", "unet_name"), "CLIPLoader": ("text_encoders", "clip_name"),
    "VAELoader": ("vae", "vae_name"), "LoraLoaderModelOnly": ("loras", "lora_name"),
    "ModelPatchLoader": ("model_patches", "name"),
}
DEPTH_REPOSITORY = "depth-anything/Depth-Anything-V2-Large"
DEPTH_FILENAME = "depth_anything_v2_vitl.pth"
DEPTH_KEY = ("aux_checkpoints", DEPTH_REPOSITORY + "/" + DEPTH_FILENAME)
RECIPES = ("h3_reference_core", "h3_control", "h3_dmd_ref2va", "switchx_face_refine", "switchx_colab_depth")


def progress(message):
    print(f"SWITCHX_PROGRESS {message}", flush=True)


def relative_name(value):
    if (not isinstance(value, str) or not value or "\\" in value or ":" in value
            or PureWindowsPath(value).drive or any(ord(c) < 32 for c in value)
            or any(p in ("", ".", "..") for p in value.split("/"))):
        raise ValueError("Expected a relative file name inside the shot.")
    return str(PurePosixPath(value))


def validate_graph(graph):
    if not isinstance(graph, dict) or not graph:
        raise ValueError("The SwitchX prompt is empty.")
    media = set()
    terminals = []
    for key, node in graph.items():
        kind = node["class_type"]
        if kind not in NODES:
            raise ValueError(f"Unsupported SwitchX node: {kind}")
        fields = node["inputs"]
        if kind in TERMINALS:
            terminals.append(key)
        for field in MEDIA_FIELDS.get(kind, ()):
            value = fields.get(field)
            if value:
                media.add(relative_name(value))
        if kind == "ZuraSaveProRes4444":
            relative_name(fields["filename_prefix"])
        if kind == "DepthAnythingV2Preprocessor" and fields.get("ckpt_name") != "depth_anything_v2_vitl.pth":
            raise ValueError("Unexpected SwitchX depth checkpoint.")
    if len(terminals) != 1 or not media:
        raise ValueError("SwitchX requires one video export and shot media.")
    return terminals[0], media


def read_bundle(source, inputs):
    with ZipFile(source) as bundle:
        names = bundle.namelist()
        if len(names) != len(set(names)) or bundle.getinfo("manifest.json").file_size > 8 * 1024**2:
            raise ValueError("Invalid SwitchX manifest or duplicate job files.")
        manifest = json.loads(bundle.read("manifest.json"))
        if manifest.get("repo_commit") != ZURA_COMMIT:
            raise ValueError("The local and remote SwitchX recipe versions do not match.")
        graph = manifest["workflow"]
        terminal, media = validate_graph(graph)
        if set(names) != {"manifest.json"} | {"inputs/" + name for name in media}:
            raise ValueError("The input bundle must contain precisely the media used by this shot.")
        for name in sorted(media):
            info = bundle.getinfo("inputs/" + name)
            if stat.S_ISLNK(info.external_attr >> 16):
                raise ValueError("The input bundle contains a symbolic link.")
            destination = inputs / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(info) as reader, destination.open("xb") as writer:
                shutil.copyfileobj(reader, writer, 1024**2)
    return graph, terminal


def checkout(folder, repository, sha):
    if folder.is_dir() and (folder / ".git").is_dir():
        actual = subprocess.check_output(["git", "-C", str(folder), "rev-parse", "HEAD"], text=True)
        if actual.strip() == sha:
            return
        raise RuntimeError(f"Unexpected {folder.name} revision in the runtime.")
    folder.mkdir(parents=True, exist_ok=True)
    for args in (["init", "-q"], ["fetch", "-q", "--depth", "1", f"https://github.com/{repository}.git", sha],
                 ["checkout", "-q", "--detach", sha]):
        subprocess.run(["git", "-C", str(folder), *args], check=True)


def install_runtime(work, depth):
    comfy = work / "ComfyUI"
    zura = comfy / "custom_nodes" / "ComfyUI_zura_nodes"
    progress("Preparing pinned ComfyUI and Zura nodes")
    checkout(comfy, "Comfy-Org/ComfyUI", COMFY_COMMIT)
    checkout(zura, "ZURAVFX/ComfyUI_zura_nodes", ZURA_COMMIT)
    packs = [comfy, zura]
    if depth:
        aux = comfy / "custom_nodes" / "comfyui_controlnet_aux"
        checkout(aux, "Fannovel16/comfyui_controlnet_aux", DEPTH_PACK_COMMIT)
        packs.append(aux)
    if not shutil.which("ffmpeg"):
        subprocess.run(["apt-get", "-qq", "update"], check=True)
        subprocess.run(["apt-get", "-qq", "install", "-y", "ffmpeg"], check=True)
    env = work / "python"
    if not (env / "bin/python").exists():
        subprocess.run([sys.executable, "-m", "venv", "--system-site-packages", str(env)], check=True)
    python = env / "bin/python"
    marker = work / ("installed-depth" if depth else "installed")
    if not marker.exists():
        requirements = [arg for pack in packs for arg in ("-r", str(pack / "requirements.txt"))]
        subprocess.run([str(python), "-m", "pip", "install", "--disable-pip-version-check",
                        "--no-cache-dir", *requirements], check=True)
        marker.touch()
    return comfy, zura, python


def load_catalog(zura):
    # model_downloads supports standalone catalogue use; no ComfyUI registration here.
    sys.path.insert(0, str(zura))
    try:
        spec = importlib.util.spec_from_file_location("switchx_catalog", zura / "artist_studio/model_downloads.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        # The pinned aux pack otherwise downloads this optional file from moving main.
        module.CATALOG["switchx_colab_depth"] = {
            "name": "Depth Anything V2 Large", "gated": False, "note": "Optional SwitchX depth guide.",
            "license_url": "https://huggingface.co/" + DEPTH_REPOSITORY,
            "files": [dict(folder=DEPTH_KEY[0], filename=DEPTH_KEY[1], repo=DEPTH_REPOSITORY,
                           revision="cbbb86a30ce19b5684b7a05155dc7e6cbc7685b9", remote_path=DEPTH_FILENAME,
                           size_bytes=1341395338, sha256="a7ea19fa0ed99244e67b624c72b8580b7e9553043245905be58796a608eb9345")],
        }
        return module
    finally:
        sys.path.remove(str(zura))


def required_models(graph, catalogue):
    files = {(item["folder"], item["filename"]): item for group in RECIPES for item in catalogue[group]["files"]}
    needed = set()
    for node in graph.values():
        kind, fields = node["class_type"], node["inputs"]
        if kind in MODEL_FIELDS:
            folder, field = MODEL_FIELDS[kind]
            model = (folder, fields[field])
            if model not in files:
                raise ValueError(f"Unrecognised SwitchX model in {field}: {fields[field]}")
            needed.add(model)
        if kind == "DepthAnythingV2Preprocessor":
            needed.add(DEPTH_KEY)
        if fields.get("refine_source_face"):
            needed.add(("detection", "face_detection_yunet_2023mar.onnx"))
    return [files[key] for key in sorted(needed)]


def copy_weight(source, destination, *, digest=None):
    copied = 0
    last = time.monotonic()
    with source.open("rb") as reader, destination.open("wb") as writer:
        for chunk in iter(lambda: reader.read(8 * 1024**2), b""):
            writer.write(chunk)
            if digest is not None:
                digest.update(chunk)
            copied += len(chunk)
            if time.monotonic() - last >= 30:
                progress(f"Copying {source.name} ({copied / 10**9:.1f} GB)")
                last = time.monotonic()


def install_models(graph, zura, comfy, drive_root):
    catalogue = load_catalog(zura)
    items = required_models(graph, catalogue.CATALOG)
    if not items:
        return
    models = comfy / "models"
    locations = {item["folder"]: [models / item["folder"]] for recipe in RECIPES
                 for item in catalogue.CATALOG[recipe]["files"]}
    missing = sum(item["size_bytes"] for item in items if not (models / item["folder"] / item["filename"]).is_file())
    if shutil.disk_usage(models).free < missing:
        raise RuntimeError(f"SwitchX needs {missing / 10**9:.1f} GB free on the runtime for its model files.")
    cache = drive_root / "Zura/Colab/models" if drive_root.is_dir() else None
    progress(f"Preparing {len(items)} weights ({sum(i['size_bytes'] for i in items) / 10**9:.1f} GB). "
             + ("Using the mounted Drive cache." if cache else "Using temporary VM storage."))
    for item in items:
        dest = models / item["folder"] / item["filename"]
        cached = cache / item["folder"] / item["filename"] if cache else None
        if not dest.exists() and cached and cached.is_file():
            dest.parent.mkdir(parents=True, exist_ok=True)
            digest = hashlib.sha256()
            progress(f"Reading {item['filename']} from Drive")
            copy_weight(cached, dest.with_suffix(".copying"), digest=digest)
            if digest.hexdigest() == item["sha256"]:
                dest.with_suffix(".copying").replace(dest)
            else:
                dest.with_suffix(".copying").unlink()
                raise RuntimeError(f"Checksum mismatch for cached {item['filename']}. Remove the damaged cached copy and retry.")
    manager = catalogue.DownloadManager(locations)
    keys = [(item["folder"] + "/" + item["filename"]).lower() for item in items]
    job = manager.start(list(RECIPES), keys, token=os.environ.get("HF_TOKEN") or None)
    # The download manager verifies size and SHA-256 before publishing each file.
    previous = None
    while True:
        state = manager.status(job)
        if state["phase"] == "done":
            break
        if state["phase"] in ("failed", "cancelled"):
            raise RuntimeError(state.get("error") or "Model download was cancelled.")
        completed = int(state["done_bytes"] / 10**9)
        if (state["current_file"], completed) != previous:
            progress(f"Downloading {state['current_file']} ({completed} GB finished)")
            previous = (state["current_file"], completed)
        time.sleep(2)
    if cache:
        for item in items:
            target = cache / item["folder"] / item["filename"]
            if target.exists():
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            temporary = target.with_name(target.name + "." + uuid.uuid4().hex + ".partial")
            try:
                progress(f"Caching {item['filename']} on Drive")
                copy_weight(models / item["folder"] / item["filename"], temporary)
                temporary.replace(target)
            finally:
                temporary.unlink(missing_ok=True)


def api(base, route, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    request = Request(base + route, data=data, headers={"Content-Type": "application/json"})
    try:
        with urlopen(request, timeout=30) as response:
            return json.load(response)
    except HTTPError as exc:
        raise RuntimeError(f"ComfyUI {route}: {exc.read(4000).decode(errors='replace')}") from exc


def start_server(comfy, python, inputs, output, work, log):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    proc = subprocess.Popen([str(python), "main.py", "--listen", "127.0.0.1", "--port", str(port),
                             "--input-directory", str(inputs), "--output-directory", str(output),
                             "--temp-directory", str(work), "--disable-auto-launch"],
                            cwd=comfy, stdout=log, stderr=subprocess.STDOUT,
                            env={**os.environ, "AUX_ANNOTATOR_CKPTS_PATH": str(comfy / "models/aux_checkpoints")})
    return proc, f"http://127.0.0.1:{port}"


def check_process(proc, logfile):
    if proc.poll() is not None:
        with logfile.open("rb") as stream:
            stream.seek(max(0, logfile.stat().st_size - 3000))
            tail = stream.read().decode(errors="replace")
        raise RuntimeError(f"ComfyUI exited ({proc.returncode}).\n{tail}")


def wait_ready(base, proc, logfile, kinds):
    until = time.monotonic() + 300
    while time.monotonic() < until:
        check_process(proc, logfile)
        try:
            stats = api(base, "/system_stats")
            break
        except URLError as exc:
            if getattr(exc.reason, "errno", None) != errno.ECONNREFUSED:
                raise
        time.sleep(1)
    else:
        raise TimeoutError("ComfyUI did not start within five minutes.")
    if kinds.intersection(MODEL_FIELDS):
        gpu = next((item for item in stats.get("devices", ()) if item["type"] == "cuda"), None)
        if not gpu:
            raise RuntimeError("ComfyUI needs a CUDA GPU for the SwitchX render.")
        progress(f"Allocated {gpu['name']} with {gpu['vram_total'] / 2**30:.1f} GiB VRAM")
    absent = kinds - api(base, "/object_info").keys()
    if absent:
        raise RuntimeError("Remote ComfyUI is missing nodes: " + ", ".join(sorted(absent)))


def check_model_options(base, graph):
    # Refresh the actual loader selectors after the files appear on disk.
    for kind, (_, field) in MODEL_FIELDS.items():
        requested = {n["inputs"][field] for n in graph.values() if n["class_type"] == kind}
        if not requested:
            continue
        field_info = api(base, "/object_info/" + kind)[kind]["input"]["required"][field]
        options = field_info[0] if isinstance(field_info[0], list) else field_info[1].get("options", ())
        missing = requested - set(options)
        if missing:
            raise RuntimeError("ComfyUI did not discover installed model files: " + ", ".join(sorted(missing)))


def execute(base, graph, check=lambda: None):
    identity = api(base, "/prompt", {"prompt": graph})["prompt_id"]
    progress(f"Rendering {identity}")
    now = time.monotonic()
    last_message = now
    while True:
        check()
        history = api(base, "/history/" + identity)
        if identity in history:
            detail = history[identity]
            status = detail["status"]
            if status.get("status_str") != "success" or not status.get("completed"):
                errors = [body.get("exception_message") for event, body in status.get("messages", [])
                          if event == "execution_error"]
                raise RuntimeError("SwitchX render failed: " + str(next(iter(errors), status.get("status_str"))))
            return detail["outputs"]
        if time.monotonic() - last_message >= 15:
            progress(f"Rendering ({int(time.monotonic() - now)} seconds elapsed)")
            last_message = time.monotonic()
        time.sleep(2)


def asset_file(record, output):
    if record.get("type") != "output":
        raise ValueError("ComfyUI returned an unexpected output location.")
    name = relative_name(record["filename"])
    if "/" in name:
        raise ValueError("Expected a media basename from ComfyUI.")
    rel = relative_name("/".join(filter(None, (record.get("subfolder"), name))))
    file = (output / rel).resolve()
    if not file.is_relative_to(output.resolve()) or not file.is_file():
        raise ValueError("ComfyUI returned a missing or invalid output file.")
    return file


def pack_result(outputs, terminal, root, destination):
    saved = outputs[terminal]
    if saved.get("master"):
        master = saved["master"][0]
        preview = next(iter(saved.get("videos", [])), None)
    else:
        master = saved["images"][0]
        preview = master.get("preview")
    file = asset_file(master, root)
    if file.suffix.lower() not in (".mov", ".mkv", ".mp4"):
        raise ValueError("The remote exporter did not return a video master.")
    with ZipFile(destination.with_suffix(".partial"), "w", ZIP_STORED, allowZip64=True) as bundle:
        metadata = {"filename": file.name}
        bundle.write(file, file.name)
        if preview:
            proxy = asset_file(preview, root)
            if proxy.name != file.name and proxy.suffix.lower() == ".mp4":
                bundle.write(proxy, proxy.name)
                metadata["preview"] = proxy.name
        bundle.writestr("result.json", json.dumps(metadata))
    destination.with_suffix(".partial").replace(destination)


def main(root=Path("/content")):
    progress("Reading shot and validating its inputs")
    with tempfile.TemporaryDirectory(prefix="switchx-job-", dir=root) as session:
        job = Path(session)
        inputs, output, logfile = job / "inputs", job / "output", job / "comfy.log"
        graph, terminal = read_bundle(root / "input.zip", inputs)
        kinds = {node["class_type"] for node in graph.values()}
        comfy, zura, python = install_runtime(root / "switchx-runtime", "DepthAnythingV2Preprocessor" in kinds)
        progress("Starting ComfyUI on the runtime")
        with logfile.open("wb") as log:
            proc, base = start_server(comfy, python, inputs, output, job, log)
            try:
                wait_ready(base, proc, logfile, kinds)
                install_models(graph, zura, comfy, root / "drive/MyDrive")
                check_model_options(base, graph)
                history = execute(base, graph, lambda: check_process(proc, logfile))
                pack_result(history, terminal, output, root / "result.zip")
                progress("Render and preview ready for download")
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


if __name__ == "__main__":
    main()
