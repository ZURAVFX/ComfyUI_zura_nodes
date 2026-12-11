"""Fixed SwitchX file operations executed via the Colab kernel in /content."""

import hashlib
import json
from pathlib import Path


def verify_prepared_session():
    # Run before sending any shot data. The owner explicitly marks an empty
    # dedicated session, never a notebook whose existing media we could clobber.
    if not Path("switchx-runtime/installed").is_file():
        raise RuntimeError("This Colab session is not prepared for SwitchX.")
    for name in ("input.zip", "result.zip", "input.joining", "switchx-transfer.json"):
        if Path(name).exists():
            raise RuntimeError("This Colab session has already been used. Prepare a fresh one.")
    if any(Path(".").glob("switchx-input-*.bin")) or any(Path(".").glob("switchx-output-*.bin")):
        raise RuntimeError("This Colab session has unfinished transfers. Prepare a fresh one.")


def assemble_input(count, expected_size, expected_sha256):
    digest = hashlib.sha256()
    output = Path("input.joining")
    with output.open("wb") as dest:
        for index in range(count):
            part = Path(f"switchx-input-{index}.bin")
            with part.open("rb") as source:
                while block := source.read(1024 * 1024):
                    dest.write(block)
                    digest.update(block)
    if output.stat().st_size != expected_size or digest.hexdigest() != expected_sha256:
        raise ValueError("The uploaded SwitchX input did not match its original size and SHA-256.")
    output.replace("input.zip")
    for index in range(count):
        Path(f"switchx-input-{index}.bin").unlink()


def describe_output(part_bytes):
    source = Path("result.zip")
    size = source.stat().st_size
    digest = hashlib.sha256()
    hashes = []
    with source.open("rb") as archive:
        while block := archive.read(part_bytes):
            digest.update(block)
            if size > part_bytes:
                Path(f"switchx-output-{len(hashes)}.bin").write_bytes(block)
                hashes.append(hashlib.sha256(block).hexdigest())
    info = {"size": size, "sha256": digest.hexdigest(), "parts": hashes}
    Path("switchx-transfer.json").write_text(json.dumps(info), encoding="ascii")
