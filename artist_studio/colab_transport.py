"""Run an individual SwitchX job with Google's user-authenticated Colab CLI."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
import zipfile
from collections.abc import Callable

Progress = Callable[[str], None]
Cancelled = Callable[[], bool]
_SETUP = "Run python colab_transport.py setup from the artist_studio folder in a terminal."
# The shell program is constant. All arguments (including paths) are passed separately.
_WSL_COLAB = 'export PATH="$HOME/.local/bin:$PATH"; exec colab "$@"'
_PART_BYTES = 8 * 1024 * 1024
_ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")


class ColabError(RuntimeError):
    pass


class ColabCancelled(ColabError):
    pass


def _wsl():
    wsl = shutil.which("wsl.exe")
    if not wsl:
        raise ColabError("Windows needs a working WSL Linux distribution for Google's Colab CLI.")
    return [wsl, "--exec"]


def _cli():
    if sys.platform == "win32":
        prefix = [*_wsl(), "sh", "-c", _WSL_COLAB, "switchx-colab"]
    else:
        executable = shutil.which("colab")
        if not executable:
            user_bin = Path.home() / ".local" / "bin" / "colab"
            if not user_bin.is_file():
                raise ColabError("Install google-colab-cli using uv tool install google-colab-cli. " + _SETUP)
            executable = str(user_bin)
        prefix = [executable]
    auth = os.environ.get("SWITCHX_COLAB_AUTH", "oauth2")
    if auth not in {"oauth2", "adc"}:
        raise ColabError("SWITCHX_COLAB_AUTH must be oauth2 or adc.")
    return [*prefix, "--auth", auth]


def _local_path(path: Path) -> str:
    if sys.platform != "win32":
        return str(path.resolve())
    try:
        proc = subprocess.run(
            [*_wsl(), "wslpath", "-a", "-u", str(path.resolve())],
            capture_output=True, stdin=subprocess.DEVNULL, text=True, timeout=20,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ColabError("WSL could not translate the local job path.") from exc
    converted = proc.stdout.strip()
    if proc.returncode or not converted.startswith("/"):
        raise ColabError("WSL cannot access the local SwitchX job directory.")
    return converted


def _safe_text(value: str) -> str:
    value = _ANSI.sub("", value)
    # The CLI can print a sign-in URL when a noninteractive call needs credentials.
    value = re.sub(r"https?://\S+", "[URL omitted]", value)
    value = re.sub(r"(?i)(?:bearer\s+|(?:token|secret|authorization_code)\s*[=:]\s*)\S+", "[credential omitted]", value)
    return "".join(ch for ch in value if ch.isprintable() or ch == "\n").strip()


def _command(prefix, args, *, timeout, cancelled=None, progress=None) -> str:
    """Bound execution, suppress interactive prompts, and drain verbose output to disk."""
    if cancelled and cancelled():
        raise ColabCancelled("Colab job cancelled.")
    with tempfile.TemporaryDirectory(prefix="switchx-colab-log-") as temp:
        log_path = Path(temp) / "output"
        with log_path.open("wb") as output, log_path.open("rb") as reader:
            try:
                proc = subprocess.Popen(
                    [*prefix, *args], stdin=subprocess.DEVNULL, stdout=output,
                    stderr=subprocess.STDOUT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            except OSError as exc:
                raise ColabError("Could not start the Google Colab CLI. " + _SETUP) from exc
            start = time.monotonic()
            remainder = b""

            def report():
                nonlocal remainder
                # Only explicitly marked worker stages enter the UI; the error tail is
                # retained separately. Normal CLI logs can contain full OAuth URLs.
                data = reader.read(65536)
                if not progress or not data:
                    return
                lines = (remainder + data).split(b"\n")
                remainder = lines.pop()[-4096:]
                for line in lines:
                    message = _safe_text(line.decode("utf-8", "replace"))
                    for marker in ("SwitchX: ", "SWITCHX_PROGRESS "):
                        if message.startswith(marker):
                            progress(message.removeprefix(marker)[:400])
                            break

            try:
                while proc.poll() is None:
                    report()
                    if cancelled and cancelled():
                        raise ColabCancelled("Colab job cancelled.")
                    if time.monotonic() - start >= timeout:
                        raise ColabError(f"Colab {args[0]} exceeded its {timeout:g}-second time limit.")
                    try:
                        proc.wait(timeout=0.2)
                    except subprocess.TimeoutExpired:
                        pass
                report()
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
        with log_path.open("rb") as log:
            log.seek(max(0, log_path.stat().st_size - 8192))
            text = _safe_text(log.read().decode("utf-8", "replace"))
        if proc.returncode:
            if sys.platform == "win32" and (proc.returncode == 127 or "distribution" in text.lower()):
                raise ColabError("Install or open a WSL Linux distribution, then run "
                                 "uv tool install google-colab-cli inside it. " + _SETUP)
            if re.search(r"authoriz(?:ation (?:code|url)|e this application)|oauth|enter the code|EOFError|keyring", text, re.I):
                raise ColabError("The Google Colab CLI needs an interactive sign-in. " + _SETUP)
            raise ColabError(f"Colab {args[0]} failed ({proc.returncode}). {text[-1200:]}")
        return text


def _number(text: str, label: str):
    match = re.search(re.escape(label) + r"\s*:\s*([\d,]+(?:\.\d+)?)", text, re.I)
    return float(match.group(1).replace(",", "")) if match else None


def _connection(prefix, *, timeout=60, cancelled=None) -> dict:
    text = _command(prefix, ["usage"], timeout=timeout, cancelled=cancelled)
    return {
        "ready": True, "message": text or "Connected to Google Colab.",
        "compute_units": _number(text, "Current balance"),
        "units_per_hour": _number(text, "Usage rate"),
        "active_assignments": _number(text, "Active assignments"),
    }


def _record_usage(prefix, job_dir, before, on_progress, cancelled):
    # This meter is account-wide and can include other runtimes. Missing telemetry
    # should not end a healthy session after it has already been allocated.
    try:
        current = _connection(prefix, timeout=15, cancelled=cancelled)
        metrics = {
            "starting_balance": before["compute_units"],
            "connected_balance": current["compute_units"],
            "account_units_per_hour": current["units_per_hour"],
            "active_assignments": current["active_assignments"],
        }
        (job_dir / "colab-usage.json").write_text(json.dumps(metrics), encoding="utf-8")
    except ColabCancelled:
        raise
    except (ColabError, OSError):
        return
    if current["units_per_hour"] is not None:
        on_progress(f"Colab reports {current['units_per_hour']:g} compute units/hour across this account.")


def check_connection() -> dict:
    """Read account usage without allocating, interrupting or resuming any session."""
    try:
        return _connection(_cli())
    except ColabError as exc:
        return {"ready": False, "message": str(exc), "compute_units": None, "units_per_hour": None}


def _verify(archive: Path):
    try:
        with zipfile.ZipFile(archive) as result:
            if result.getinfo("result.json").file_size > 32768:
                raise ValueError("oversized result manifest")
            manifest = json.loads(result.read("result.json"))
            files = [manifest["filename"]]
            if "preview" in manifest and manifest["preview"] != files[0]:
                files.append(manifest["preview"])
            for filename in files:
                if (not isinstance(filename, str) or not re.fullmatch(r"[\w .()-]+", filename)
                        or filename.startswith(".") or Path(filename).suffix.lower() not in {".mov", ".mp4", ".mkv", ".webm"}
                        or result.getinfo(filename).file_size == 0):
                    raise ValueError("empty or invalid media")
            if sorted(result.namelist()) != sorted(["result.json", *files]) or result.testzip():
                raise ValueError("unexpected or corrupt result contents")
    except (OSError, zipfile.BadZipFile, KeyError, ValueError, TypeError, RuntimeError) as exc:
        raise ColabError(f"Colab returned an incomplete SwitchX result: {exc}") from exc


class _JobFiles:
    """Transfer only bounded requests through the CLI's base64 Contents API."""

    def __init__(self, prefix, name, staging, on_progress, cancelled):
        self.prefix = prefix
        self.session = ["-s", name]
        self.stage = staging
        self.cli_dir = _local_path(staging)
        self.progress = on_progress
        self.cancelled = cancelled
        self.helper = Path(__file__).with_name("colab_file_parts.py").read_text(encoding="utf-8")

    def local(self, filename):
        return self.cli_dir.rstrip("/") + "/" + filename

    def run_helper(self, call):
        (self.stage / "transfer.py").write_text(self.helper + "\n" + call + "\n", encoding="utf-8")
        _command(self.prefix, ["exec", *self.session, "--timeout", "900", "-f", self.local("transfer.py")],
                 timeout=1800, cancelled=self.cancelled)

    def transfer(self, command, first, second, *, expected=None):
        # Every attempt overwrites an independent file. An interrupted retry
        # cannot append duplicate bytes or publish a partially received archive.
        for attempt in range(3):
            try:
                _command(self.prefix, [command, *self.session, first, second],
                         timeout=1800, cancelled=self.cancelled)
                if expected:
                    data = (self.stage / "part.bin").read_bytes()
                    if (len(data), hashlib.sha256(data).hexdigest()) != expected:
                        raise ColabError("Downloaded SwitchX part failed its size or SHA-256 check.")
                    return data
                return None
            except ColabCancelled:
                raise
            except ColabError:
                if attempt == 2:
                    raise

    def upload(self, source):
        size = source.stat().st_size
        if size <= _PART_BYTES:
            shutil.copyfile(source, self.stage / "part.bin")
            self.transfer("upload", self.local("part.bin"), "/content/input.zip")
            return
        digest = hashlib.sha256()
        count = (size + _PART_BYTES - 1) // _PART_BYTES
        with source.open("rb") as archive:
            for index in range(count):
                block = archive.read(_PART_BYTES)
                digest.update(block)
                (self.stage / "part.bin").write_bytes(block)
                self.progress(f"Uploading shot inputs, part {index + 1} of {count}.")
                self.transfer("upload", self.local("part.bin"), f"/content/switchx-input-{index}.bin")
        self.run_helper(f"assemble_input({count}, {size}, {digest.hexdigest()!r})")

    def download(self, destination):
        self.run_helper(f"describe_output({_PART_BYTES})")
        self.transfer("download", "/content/switchx-transfer.json", self.local("manifest.json"))
        info = json.loads((self.stage / "manifest.json").read_text(encoding="ascii"))
        size, checksum, parts = info["size"], info["sha256"], info["parts"]
        if (type(size) is not int or size <= 0 or not isinstance(parts, list)
                or not isinstance(checksum, str) or not re.fullmatch("[a-f0-9]{64}", checksum)):
            raise ColabError("Invalid SwitchX transfer manifest.")
        count = (size + _PART_BYTES - 1) // _PART_BYTES
        if len(parts) != (count if count > 1 else 0):
            raise ColabError("Incomplete SwitchX transfer manifest.")
        digest = hashlib.sha256()
        with destination.open("wb") as archive:
            for index in range(count):
                remaining = size - index * _PART_BYTES
                expected_size = min(_PART_BYTES, remaining)
                if count == 1:
                    remote, part_hash = "/content/result.zip", checksum
                else:
                    self.progress(f"Downloading SwitchX media, part {index + 1} of {count}.")
                    remote, part_hash = f"/content/switchx-output-{index}.bin", parts[index]
                block = self.transfer("download", remote, self.local("part.bin"),
                                      expected=(expected_size, part_hash))
                archive.write(block)
                digest.update(block)
        if destination.stat().st_size != size or digest.hexdigest() != checksum:
            raise ColabError("Downloaded SwitchX archive failed its size or SHA-256 check.")


def _release(prefix, marker):
    """Retry a transient stop error without touching the account's other sessions."""
    name = marker.stem
    if not re.fullmatch(r"switchx-[0-9a-f]{32}", name) or marker.is_symlink():
        raise ColabError("Invalid SwitchX Colab session marker.")
    if marker.read_text(encoding="utf-8").strip() != name:
        raise ColabError("SwitchX Colab session marker and name disagree.")
    for attempt in range(2):
        try:
            _command(prefix, ["stop", "-s", name], timeout=60)
        except ColabError as exc:
            # The service may already have reclaimed this session.
            if not re.search(r"(?:no (?:matching )?session|session[^\n]*(?:not found|does not exist))", str(exc), re.I):
                if attempt == 0:
                    continue
                raise ColabError(f"Could not confirm release of {name}. Run colab stop -s {name}. {exc}") from exc
        marker.unlink(missing_ok=True)
        return


def stop_abandoned(job_dir: Path) -> None:
    """Reconcile a previously interrupted job, even if local Studio was killed."""
    for marker in job_dir.glob("switchx-*.session"):
        _release(_cli(), marker)
    (job_dir / "cleanup-warning.txt").unlink(missing_ok=True)


def render_switchx(job_dir: Path, worker: Path, on_progress: Progress,
                   cancelled: Cancelled, *, gpu="A100") -> Path:
    """Upload one validated job, fetch verified media, and release only this job's VM."""
    if gpu not in ("A100", None, "CPU"):
        raise ValueError("SwitchX accepts A100 or CPU.")
    archive = job_dir / "input.zip"
    if not archive.is_file() or not worker.is_file():
        raise ColabError("SwitchX input.zip or its installed worker is missing.")
    if cancelled():
        raise ColabCancelled("Colab job cancelled.")
    prefix = _cli()
    account = _connection(prefix)
    if gpu == "A100" and account["compute_units"] == 0:
        raise ColabError("This Google account has no available Colab compute units.")
    use_gpu = gpu == "A100"
    name = "switchx-" + uuid.uuid4().hex
    marker = job_dir / (name + ".session")
    partial = job_dir / (name + ".zip.part")
    target = job_dir / "result.zip"
    # Stage the CLI-visible files on the local temp volume, including when
    # ComfyUI itself lives on a Windows mapped drive that WSL cannot mount.
    with tempfile.TemporaryDirectory(prefix="switchx-transfer-") as temp:
        stage = Path(temp)
        files = _JobFiles(prefix, name, stage, on_progress, cancelled)
        shutil.copyfile(worker, stage / "worker.py")
        if sys.platform == "win32":
            try:
                subprocess.run([*_wsl(), "sh", "-c", 'test -r "$1" && test -w "$2"', "switchx",
                                files.local("worker.py"), files.cli_dir], stdin=subprocess.DEVNULL,
                               capture_output=True, check=True, timeout=20)
            except (OSError, subprocess.SubprocessError) as exc:
                raise ColabError("WSL needs read/write access to the Windows TEMP folder.") from exc
        if cancelled():
            raise ColabCancelled("Colab job cancelled.")
        on_progress("Requesting a Colab " + ("A100" if use_gpu else "CPU") + " runtime.")
        marker.write_text(name + "\n", encoding="utf-8")
        return _render(prefix, name, marker, files, archive, partial, target, use_gpu, account)


def _render(prefix, name, marker, files, archive, partial, target, use_gpu, account):
    job_dir = target.parent
    on_progress, cancelled = files.progress, files.cancelled
    downloaded = False
    try:
        # Allow allocation to return on cancellation so stop can identify the named
        # assignment even if the user cancelled while Google was provisioning it.
        _command(prefix, ["new", "-s", name, *(["--gpu", "A100"] if use_gpu else [])], timeout=300)
        _record_usage(prefix, job_dir, account, on_progress, cancelled)
        if use_gpu and os.environ.get("SWITCHX_COLAB_DRIVE") == "1":
            on_progress("Mounting Google Drive for the model cache. Approve Google’s browser prompt if shown.")
            _command(prefix, ["drivemount", "-s", name], timeout=120, cancelled=cancelled)
        on_progress("Uploading SwitchX inputs.")
        files.upload(archive)
        on_progress("Running the SwitchX worker in Colab.")
        _command(prefix, ["exec", "-s", name, "--timeout", "900", "-f", files.local("worker.py")],
                 timeout=12 * 3600, cancelled=cancelled, progress=on_progress)
        on_progress("Downloading the SwitchX result.")
        files.download(partial)
        _verify(partial)
        if cancelled():
            raise ColabCancelled("Colab job cancelled.")
        partial.replace(target)
        downloaded = True
    finally:
        try:
            partial.unlink(missing_ok=True)
        finally:
            try:
                _release(prefix, marker)
            except ColabError as exc:
                if not downloaded:
                    raise
                # Keep a good render usable even if Google temporarily fails to
                # acknowledge shutdown. The marker lets restart recovery retry.
                (job_dir / "cleanup-warning.txt").write_text(str(exc), encoding="utf-8")
                on_progress(str(exc))
    return target


def _setup() -> int:
    prefix = _cli()
    print("Sign in with the Google account that owns your paid AI Pro membership.", flush=True)
    print("This connection check uses no GPU. Enter Google's code only in this terminal.", flush=True)
    code = subprocess.call([*prefix, "usage"])
    if code:
        return code
    # A second *noninteractive* invocation verifies the OAuth credential was saved
    # by the CLI keyring, including when the initial WSL sign-in appeared to succeed.
    status = check_connection()
    print(status["message"])
    if not status["ready"]:
        print("Unlock the Linux keyring, or configure gcloud Application Default Credentials "
              "with the Colab scope and set SWITCHX_COLAB_AUTH=adc for the artist studio.")
    return 0 if status["ready"] else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["setup", "status"])
    if parser.parse_args().action == "setup":
        try:
            sys.exit(_setup())
        except (OSError, ColabError) as error:
            sys.exit(str(error))
    status = check_connection()
    print(json.dumps(status, indent=2))
    sys.exit(0 if status["ready"] else 1)
