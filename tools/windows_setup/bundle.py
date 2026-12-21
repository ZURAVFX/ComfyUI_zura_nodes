"""Bundle already published node ZIPs. The installer itself never fetches a node pack."""
import argparse
import json
from pathlib import Path
import zipfile

from install_studio import HERE, PACK, files, sha, tree_digest


def bundle(target, archives, version):
    releases = {}
    package = None
    for archive in archives:
        label = archive.stem.removeprefix(PACK + "-")
        with zipfile.ZipFile(archive) as z:
            contents = dict(files(z))
        assert f'version = "{label}"' in contents["pyproject.toml"].decode()
        assert f'__version__ = "{label}"' in contents["__init__.py"].decode()
        releases[tree_digest((n, sha(raw)) for n, raw in contents.items())] = label
        if label == version:
            manifest = json.loads(contents["web/studio_host_manifest.json"])
            if manifest.get("backendVersion") != version or manifest.get("uiVersion") != version:
                raise ValueError("Studio host version differs from the node ZIP")
            for name, fingerprint in {**manifest["entrySha256"], **manifest["assetSha256"]}.items():
                if "web/" + name not in contents or sha(contents["web/" + name]) != fingerprint:
                    raise ValueError(f"Studio host asset differs from the manifest in this node ZIP: {name}")
            # Comfy CLI packages only tracked files. Fail before distribution
            # if a newly imported runtime module was left out of the node ZIP.
            pack = HERE.parents[1]
            for source in (pack / "artist_studio").glob("*.py"):
                key = source.relative_to(pack).as_posix()
                if key not in contents or contents[key].replace(b"\r\n", b"\n") != source.read_bytes().replace(b"\r\n", b"\n"):
                    raise ValueError(f"Missing or stale Studio module in the node ZIP: {key}")
            package = archive.read_bytes()
    if not package:
        raise ValueError("Pass the current official ZIP and any older ZIPs supported for upgrades.")
    config = {"version": version, "sha256": sha(package), "releases": releases}
    with zipfile.ZipFile(target, "x", compression=zipfile.ZIP_DEFLATED) as z:
        z.write(HERE / "Install Zura Studio.cmd", "Install Zura Studio.cmd")
        z.write(HERE / "install_studio.py", "setup/install_studio.py")
        z.writestr("setup/nodes.zip", package)
        z.writestr("setup/release.json", json.dumps(config, indent=2))
    print(target.name, sha(target.read_bytes()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("archives", type=Path, nargs="+")
    options = parser.parse_args()
    version = next(line.split('"')[1] for line in (HERE.parents[1] / "pyproject.toml").read_text().splitlines()
                   if line.startswith("version = "))
    bundle(options.output, options.archives, version)
