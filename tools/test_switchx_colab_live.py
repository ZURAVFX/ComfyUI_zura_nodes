"""Model-free SwitchX round trip. Default is local; --live uses a prepared Colab CPU VM."""

import argparse
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

WORKER = """
import json, subprocess, zipfile
from pathlib import Path
base = Path.cwd()
source, result = base / "source.mp4", base / "smoke.mp4"
with zipfile.ZipFile(base / "input.zip") as z:
    source.write_bytes(z.read("source.mp4"))
print("SwitchX: Encoding a six-frame smoke test.", flush=True)
subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(source),
                "-vf", "scale=64:48,fps=6", "-c:v", "mpeg4", "-threads", "1",
                "-pix_fmt", "yuv420p", str(result)], check=True)
with zipfile.ZipFile(base / "result.zip", "w") as z:
    z.write(result, "smoke.mp4")
    z.writestr("result.json", json.dumps({"filename": "smoke.mp4"}))
"""


def smoke(directory, live):
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        raise RuntimeError("Install FFmpeg and ffprobe on the machine running the test.")
    script = directory / "worker.py"
    script.write_text(WORKER, encoding="utf-8")
    source = directory / "generated.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                    "-f", "lavfi", "-i", "testsrc2=size=96x72:rate=12:duration=1",
                    "-c:v", "mpeg4", "-threads", "1", str(source)], check=True)
    with zipfile.ZipFile(directory / "input.zip", "w") as package:
        package.write(source, "source.mp4")
    if live:
        # Load just the stdlib transport. No installed ComfyUI or model weights
        # are needed to test the actual CLI transfer and teardown path.
        path = Path(__file__).resolve().parents[1] / "artist_studio" / "colab_transport.py"
        spec = importlib.util.spec_from_file_location("switchx_transport", path)
        transport = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(transport)
        archive = transport.render_switchx(directory, script, print, lambda: False, gpu=None)
    else:
        subprocess.run([sys.executable, str(script)], cwd=directory, check=True)
        archive = directory / "result.zip"

    local = directory / "retrieved.mp4"
    with zipfile.ZipFile(archive) as result:
        filename = json.loads(result.read("result.json"))["filename"]
        if filename != "smoke.mp4":
            raise RuntimeError("The returned SwitchX smoke-test manifest is invalid.")
        local.write_bytes(result.read(filename))
    probe = subprocess.check_output([
        "ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
        "-show_entries", "stream=width,height,nb_read_frames,r_frame_rate", "-of", "json", str(local)
    ], text=True)
    info, = json.loads(probe)["streams"]
    expected = {"width": 64, "height": 48, "nb_read_frames": "6", "r_frame_rate": "6/1"}
    if info != expected:
        raise RuntimeError(f"Unexpected retrieved clip properties: {info}")
    if (directory / "cleanup-warning.txt").exists():
        raise RuntimeError((directory / "cleanup-warning.txt").read_text(encoding="utf-8"))
    print(f"{'Colab CPU' if live else 'Local'} round trip passed: six frames, 64 × 48, 6 fps.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Use the prepared session for one CPU job; it will be stopped afterwards.")
    args = parser.parse_args()
    # Keep session metadata available if the process dies or shutdown needs a retry.
    directory = Path(tempfile.mkdtemp(prefix="switchx-smoke-"))
    try:
        smoke(directory, args.live)
    finally:
        if list(directory.glob("*.session")):
            print(f"Session recovery information retained in {directory}", file=sys.stderr)
        else:
            shutil.rmtree(directory)


if __name__ == "__main__":
    main()
