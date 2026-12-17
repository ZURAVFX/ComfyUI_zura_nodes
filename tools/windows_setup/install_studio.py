"""Install a verified release ZIP in a selected Windows ComfyUI installation."""
import argparse
from datetime import datetime
import hashlib
from importlib import metadata
import json
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import zipfile

PACK = "ComfyUI_zura_nodes"
HERE = Path(__file__).resolve().parent


class SetupError(Exception):
    pass


def sha(data):
    return hashlib.sha256(data).hexdigest()


def linked(path):
    return path.is_symlink() or bool(getattr(path.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def tree_digest(entries):
    return sha(json.dumps(sorted(entries), ensure_ascii=True).encode("ascii"))


def files(archive):
    """Only accept the single-folder layout of the official node package."""
    seen = set()
    for info in archive.infolist():
        parts = info.filename.split("/")
        if (len(parts) < 2 or parts[0] != PACK or info.is_dir()
                or any(p in ("", ".", "..") or "\\" in p or ":" in p or p.endswith((" ", ".")) for p in parts)
                or stat.S_ISLNK(info.external_attr >> 16) or info.filename.lower() in seen):
            raise SetupError("Unexpected package layout. Download the full setup ZIP again.")
        seen.add(info.filename.lower())
        yield "/".join(parts[1:]), archive.read(info)
    if not all((PACK + "/" + name).lower() in seen for name in ("__init__.py", "requirements.txt", "pyproject.toml")):
        raise SetupError("The node package is incomplete.")


def installed_digest(root):
    entries = []

    def visit(folder):
        for p in folder.iterdir():
            if linked(p):
                raise SetupError("This installation contains a link. Update it manually to preserve the linked files.")
            if p.is_dir():
                visit(p)
            elif p.is_file() and not (p.parent.name == "__pycache__" and p.suffix == ".pyc"):
                if p.stat().st_size > 64 * 1024 * 1024:
                    raise SetupError("Extra local data found. Back it up and update manually.")
                entries.append((p.relative_to(root).as_posix(), sha(p.read_bytes())))
    visit(root)
    return tree_digest(entries)


def locate(root, releases):
    nodes = root / "custom_nodes"
    if not (root / "main.py").is_file() or not nodes.is_dir() or linked(nodes):
        raise SetupError("Select a ComfyUI installation with its own custom_nodes folder.")
    copies = []
    for child in nodes.iterdir():
        name = re.sub("[^a-z0-9]", "", child.name.lower())
        known = name.startswith(("comfyuizuranodes", "zuranodes"))
        if not known and child.is_dir():
            meta = child / "pyproject.toml"
            known = ((child / "web/studio_core.js").is_file() and (child / "artist_studio").is_dir())
            if not known and meta.is_file():
                known = bool(re.search(r'''(?im)^\s*name\s*=\s*["']comfyui[-_]zura[-_]nodes["']''',
                                       meta.read_text(encoding="utf-8", errors="replace")))
        if known:
            copies.append(child)
    if len(copies) > 1:
        raise SetupError("Multiple copies found. Keep one active copy before updating.\n" + "\n".join(map(str, copies)))
    if not copies:
        return nodes / PACK, None
    dest = copies[0]
    if (not dest.is_dir() or linked(dest) or dest.name.endswith(".disabled")
            or (dest / ".git").exists() or (dest / ".tracking").exists()):
        raise SetupError(f"Existing Git, Manager, disabled or linked installation found at {dest}. "
                         "Use its original update method. No files were changed.")
    current = releases.get(installed_digest(dest))
    if not current:
        raise SetupError(f"Unrecognised version or local changes at {dest}. Back up your edits and update manually.")
    return dest, current


def missing(requirements):
    try:
        from packaging.requirements import Requirement
    except ImportError:
        try:
            from pip._vendor.packaging.requirements import Requirement
        except ImportError:
            raise SetupError("Python package support is missing. Use ComfyUI Manager in this instance.") from None
    result = []
    for line in requirements.splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        req = Requirement(line)
        try:
            dist = metadata.distribution(req.name)
            if dist.version not in req.specifier:
                raise metadata.PackageNotFoundError(req.name)
            for extra in req.extras:
                for item in map(Requirement, dist.requires or ()):
                    if item.marker and item.marker.evaluate({"extra": extra}) and metadata.version(item.name) not in item.specifier:
                        raise metadata.PackageNotFoundError(item.name)
        except metadata.PackageNotFoundError:
            result.append(line)
    return result


def dependencies(folder):
    constraints = folder.parent / "keep-torch.txt"
    try:
        metadata.version("pip")
    except metadata.PackageNotFoundError:
        raise SetupError("This Python has no pip. Install Zura Nodes through ComfyUI Manager.") from None
    pins = []
    for name in ("torch", "torchvision", "torchaudio"):
        try:
            pins.append(f"{name}=={metadata.version(name)}\n")
        except metadata.PackageNotFoundError:
            if name == "torch":
                raise SetupError("PyTorch is missing. Check that ComfyUI starts in this folder first.") from None
    constraints.write_text("".join(pins), encoding="utf-8")
    command = [sys.executable, "-I", "-m", "pip", "--isolated", "--disable-pip-version-check",
               "install", "--only-binary=:all:", "-c", str(constraints), "-r", str(folder / "requirements.txt")]
    if subprocess.run(command, check=False).returncode:
        raise SetupError("Dependency setup failed. The node folder was left in place. Review the pip error above.")
    if missing((folder / "requirements.txt").read_text(encoding="utf-8")):
        raise SetupError("Dependencies are still missing. Check the selected ComfyUI environment.")


def install(root, bundle=HERE, *, check=False, confirm=input):
    data = json.loads((bundle / "release.json").read_text(encoding="utf-8"))
    version, releases = data["version"], data["releases"]
    source = bundle / "nodes.zip"
    if sha(source.read_bytes()) != data["sha256"]:
        raise SetupError("The node ZIP failed verification. Download and extract setup again.")
    dest, old = locate(root, releases)
    with zipfile.ZipFile(source) as archive:
        payload = dict(files(archive))
    digest = tree_digest((name, sha(raw)) for name, raw in payload.items())
    if releases.get(digest) != version:
        raise SetupError("The package does not match its release.")
    required = missing(payload["requirements.txt"].decode("utf-8"))
    print(f"\nZura Studio {version}\nFolder: {dest}\nInstalled version: {old or 'none'}")
    if old == version and not required:
        print("Already installed. Open ComfyUI and choose Zura Studio.")
        return
    if required:
        print("\nPython packages to install or update: " + ", ".join(required))
        print("Pip may also change their dependencies. A node folder backup does not undo Python package changes.")
    if old and old != version:
        print("Your current node folder will be backed up outside custom_nodes.")
    if check:
        print("Check only. Nothing was installed.")
        return
    print("Close ComfyUI before continuing. No models will be downloaded.")
    if confirm("Continue with the changes above? [y/N] ").strip().lower() not in ("y", "yes"):
        print("Cancelled. Nothing changed.")
        return
    with tempfile.TemporaryDirectory(prefix=".zura-setup-", dir=root) as temp:
        stage = Path(temp) / PACK
        for name, raw in payload.items():
            file = stage / name
            file.parent.mkdir(exist_ok=True, parents=True)
            with file.open("xb") as handle:
                handle.write(raw)
        if installed_digest(stage) != digest:
            raise SetupError("Could not verify the staged files.")
        if required:
            dependencies(stage)
        if locate(root, releases) != (dest, old):
            raise SetupError("Installation changed during setup. Run setup again.")
        if old != version:
            backup = None
            try:
                if old:
                    backup = root / ("Zura-backup-" + old + "-" + datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
                    print("Backup:", backup, flush=True)
                    dest.rename(backup)
                stage.rename(dest)
            except BaseException:
                # Restore even if the user presses Ctrl+C during replacement.
                if backup and backup.is_dir() and not dest.exists():
                    try:
                        backup.rename(dest)
                    except OSError as exc:
                        raise SetupError(f"Close ComfyUI and restore {backup} to {dest}.") from exc
                raise
    print("\nReady. Start ComfyUI, refresh the browser and open Zura Studio > Setup.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--check", action="store_true", help="Check the installation without changing it")
    args = parser.parse_args()
    try:
        if sys.version_info < (3, 10):
            raise SetupError("Zura Studio requires ComfyUI with Python 3.10 or later.")
        install(args.folder.resolve(), check=args.check)
    except (SetupError, OSError, ValueError, KeyError, ImportError, EOFError, zipfile.BadZipFile) as error:
        print("\nSetup stopped.", error)
        sys.exit(1)
