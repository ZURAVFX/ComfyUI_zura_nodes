"""Inspect a Director or Plate worker through read-only Comfy CLI commands.

No job submission, deployment changes, model transfer or secret collection.
Use the Python environment containing comfy-cli. See docs/DEPLOY_DIRECTOR.md.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys


PACK = "zura_director_worker"


class CheckError(ValueError):
    pass


def resource_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", value):
        raise CheckError("Missing or invalid Comfy resource ID.")
    return value


def rows(items, key):
    if not isinstance(items, list) or not items:
        raise CheckError("Missing worker inventory.")
    result = {}
    for row in items:
        name = row.get(key) if isinstance(row, dict) else None
        if not isinstance(name, str) or not name or name in result:
            raise CheckError("Invalid or duplicate entry in the worker inventory.")
        result[name] = row
    return result


def cli(*args):
    # Use the console launcher beside this interpreter, never the current directory.
    binary = Path(sys.executable).with_name("comfy.exe" if os.name == "nt" else "comfy")
    if not binary.is_file():
        raise CheckError("Use the Python environment containing comfy-cli.")
    try:
        run = subprocess.run([str(binary), *args], capture_output=True, timeout=60, check=False,
                             env={**os.environ, "PYTHONUTF8": "1"})
        reply = json.loads(run.stdout)
    except (OSError, subprocess.TimeoutExpired, ValueError):
        raise CheckError("Could not read Comfy CLI output. Check the connection and CLI installation.") from None
    if (run.returncode or not isinstance(reply, dict) or reply.get("ok") is not True
            or not isinstance(reply.get("data"), dict)):
        raise CheckError("Comfy could not read this resource. Check sign-in, workspace and permissions.")
    return reply["data"]


def read_spec(folder):
    try:
        import yaml
        with (folder / "comfy-build.yaml").open(encoding="utf-8-sig") as f:
            spec = yaml.safe_load(f)
    except ImportError:
        raise CheckError("Use the Python environment containing comfy-cli and PyYAML.") from None
    if not isinstance(spec, dict) or spec.get("schema") != "comfy-build/1":
        raise CheckError("Select a candidate folder containing comfy-build.yaml.")
    return spec


def local_package(folder):
    from comfy_cli.command.build_package import package_node
    receipt = json.loads((folder / "build-receipt.json").read_text(encoding="utf-8-sig"))
    if receipt.get("engine") not in ("h3", "ltx", "both"):
        raise CheckError("The build receipt does not specify a supported engine.")
    worker = folder / "custom_nodes" / PACK
    hashes = receipt.get("workerSha256")
    if not worker.is_dir() or worker.is_symlink() or not isinstance(hashes, dict) or not hashes:
        raise CheckError("Generate a fresh worker with prepare.py.")
    for name, digest in hashes.items():
        file = (worker / name).resolve()
        if not file.is_relative_to(worker.resolve()) or not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != digest:
            raise CheckError("A worker file differs from the build receipt. Prepare a fresh candidate.")
    package = package_node(worker)
    return receipt, package.sha256


def compare_release(expected, linked, release, digest):
    """A local source receipt alone does not identify the uploaded worker."""
    issues = []
    if release.get("status") != "complete" or release.get("deployable") is not True:
        issues.append("The release has no deployable build.")
    if release.get("buildId") != resource_id(linked.get("id")):
        issues.append("The release belongs to another build.")
    actual = release["definition"]
    if actual.get("baseComfyVersion") != expected.get("baseComfyVersion"):
        issues.append("The ComfyUI version differs.")
    wanted = rows(expected["models"], "filename")
    found = rows(actual["models"], "filename")
    for name in sorted(set(wanted) | set(found)):
        if wanted.get(name) != found.get(name):
            issues.append("Model file, source or SHA-256 differs: " + name)
    expected_nodes = rows(expected["customNodes"], "name")
    actual_nodes = rows(actual["customNodes"], "name")
    expected_nodes.pop(PACK)
    uploaded = actual_nodes.pop(PACK, {})
    if actual_nodes != expected_nodes:
        issues.append("The custom node repositories or pinned commits differ.")
    synced = rows(linked["definition"]["customNodes"], "name").get(PACK, {})
    if not synced.get("blobId") or uploaded.get("blobId") != synced.get("blobId"):
        issues.append("Cannot tie this release to the worker uploaded by the linked build.")
    if synced.get("localDigest") != digest:
        issues.append("The uploaded Zura worker differs from this candidate. Check the worker version before deploying.")
    return issues


def inspect_deployment(deployment, release_id):
    issues = []
    identity = resource_id(deployment.get("id"))
    origin = "https://" + identity + ".run.comfy.app"
    if deployment.get("deletedAt") is not None or deployment.get("status") != "ready":
        issues.append("Deployment is not ready. A stopped deployment can still incur storage charges.")
    if deployment.get("releaseId") != release_id:
        issues.append("The deployment is running another release.")
    if (not re.fullmatch(r"dep-[a-z0-9][a-z0-9-]{0,58}", identity)
            or deployment.get("endpointUrl") != origin):
        issues.append("The endpoint is missing or does not match the deployment ID.")
    compute = deployment.get("computeConfig")
    if (not isinstance(compute, dict)
            or any(type(compute.get(k)) is not int for k in ("min", "max", "keepWarmSeconds"))
            or compute["min"] != 0 or compute["max"] != 1 or not 30 <= compute["keepWarmSeconds"] <= 120):
        issues.append("Idle controls are missing or outside the reviewed limits. Check min 0, max 1 and a 30–120 second cooldown.")
    return issues


def check(candidate, linked_folder, deployment_id=None, draft=None):
    linked = read_spec(linked_folder)
    if not linked.get("id"):
        raise CheckError("This candidate is not linked. Use --linked with the original synced Comfy Build folder.")
    build_id = resource_id(linked.get("id"))
    expected = read_spec(candidate)["definition"]
    receipt, digest = local_package(candidate)
    releases = cli("build", "release", "ls", "--id", build_id)
    if releases.get("buildId") != build_id or not releases.get("releases"):
        raise CheckError("No saved releases found for this build. Check the original linked folder and workspace.")
    ids = rows(releases["releases"], "id")
    listed = cli("deploy", "ls", "--workspace", "--limit", "100")
    entries = listed.get("deployments")
    if listed.get("scope") != "workspace" or not isinstance(entries, list) or any(not isinstance(d, dict) for d in entries):
        raise CheckError("Could not verify workspace deployments.")
    matches = [d for d in entries if d.get("releaseId") in ids and d.get("deletedAt") is None]
    print(f"{PACK} {receipt['engine'].upper()} - {len(matches)} deployment(s) for this build")
    for item in matches:
        status = item.get("status")
        if not isinstance(status, str) or not re.fullmatch(r"[a-z_]+", status):
            raise CheckError("Unrecognised deployment state.")
        print(resource_id(item["id"]), status, "· storage can accrue until deletion")
    if deployment_id is None and len(matches) == 1:
        deployment_id = matches[0]["id"]
    deployment = None
    if deployment_id is not None:
        deployment = cli("deploy", "show", "--deployment", resource_id(deployment_id))
        if deployment.get("id") != deployment_id or deployment.get("releaseId") not in ids:
            raise CheckError("This deployment does not belong to the linked build.")
        release_id = resource_id(deployment["releaseId"])
    else:
        release_id = resource_id(max(ids.values(), key=lambda item: item["version"])["id"])
    release = cli("build", "release", "show", release_id)
    if release.get("id") != release_id:
        raise CheckError("Comfy returned a different release.")
    issues = compare_release(expected, linked, release, digest)
    print(f"Checked release v{release['version']} against the candidate and its worker digest.")
    if deployment is None:
        if matches:
            issues.append("Choose the intended deployment using --deployment ID.")
        elif len(entries) == 100:
            issues.append("The workspace list is limited. Specify --deployment ID for a direct check.")
        else:
            issues.append("No deployment for this build. A saved release alone cannot receive shots.")
    else:
        issues.extend(inspect_deployment(deployment, release_id))
    if issues:
        for issue in issues:
            print("Check:", issue)
        return 1
    print("Release, endpoint and idle controls match. Runtime node and codec checks are still required.")
    if draft:
        inventory = json.loads((candidate / "inventory.template.json").read_text(encoding="utf-8-sig"))
        models = rows(expected["models"], "filename")
        config = deployment["computeConfig"]
        inventory.update(endpoint=deployment["endpointUrl"], verified=False, prores=False,
                         models=list(models), modelSha256={k: v["sha256"] for k, v in models.items()},
                         computeConfig={k: config[k] for k in ("min", "max", "keepWarmSeconds")})
        with draft.open("x", encoding="utf-8") as output:
            json.dump(inventory, output, indent=2)
        print("Created a disabled draft. Verify the actual worker before connecting it.")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path, help="Folder generated by prepare.py")
    parser.add_argument("--linked", type=Path, help="Original synced build folder, if separate")
    parser.add_argument("--deployment", help="Specific deployment ID for this build")
    parser.add_argument("--draft", type=Path, help="New, unverified inventory file to create only if checks pass")
    parser.add_argument("--plate", action="store_true", help="Check a private Add, Remove and Replace build")
    args = parser.parse_args()
    if args.plate:
        PACK = "zura_plate_worker_v1"
    try:
        result = check(args.candidate, args.linked or args.candidate, args.deployment, args.draft)
    except (OSError, ValueError, KeyError, TypeError, ImportError, AttributeError) as error:
        # CLI output and raw account details never belong in error messages.
        print(str(error) if isinstance(error, CheckError) else "Cannot check the build. Verify files, IDs and the CLI environment.", file=sys.stderr)
        result = 2
    sys.exit(result)
