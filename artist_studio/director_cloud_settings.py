"""Read the deployment connection only from the server environment."""
import json
import os
from pathlib import Path

from .director_cloud_api import CloudError, DirectorCloudAPI


_DIRECTOR_NODES = {"h3": "MiniMaxH3DirectorCS", "ltx": "LTXDirector"}


def _connection(engine=None):
    if engine is not None:
        if engine not in _DIRECTOR_NODES:
            raise CloudError("Choose H3 or LTX Director.")
        prefix = "ZURA_DIRECTOR_" + engine.upper()
        url = os.getenv(prefix + "_DEPLOYMENT_URL")
        inventory = os.getenv(prefix + "_WORKER_INVENTORY")
        if url is not None or inventory is not None:
            if not (url and url.strip() and inventory and inventory.strip()):
                raise CloudError(f"Configure both the {engine.upper()} deployment URL and its worker inventory.")
            return DirectorCloudAPI(url, os.getenv("COMFY_CLOUD_API_KEY")), inventory
    return DirectorCloudAPI.from_env(), os.getenv("ZURA_DIRECTOR_WORKER_INVENTORY", "")


class CloudSettings:
    def client(self, expected_endpoint=None):
        if expected_endpoint is None:
            return _connection()[0]
        # Only use an operator-configured origin for recovery, never a URL from disk.
        for engine in (None, *_DIRECTOR_NODES):
            try:
                client, _ = _connection(engine)
            except CloudError:
                continue
            if client.endpoint == expected_endpoint:
                return client
        raise CloudError("Reconnect the original deployment to retrieve this shot.")

    def check(self, report=None, *, engine=None):
        try:
            from comfy.cli_args import args
        except ImportError:
            args = None
        if getattr(args, "offline", False):
            raise CloudError("This ComfyUI session is offline.")
        engine = report.get("engine") if report else engine
        client, inventory = _connection(engine)
        try:
            path = Path(inventory)
            if not path.is_absolute() or path.stat().st_size > 4 * 1024 * 1024:
                raise ValueError()
            manifest = json.loads(path.read_text(encoding="utf-8-sig"))
            if (not isinstance(manifest, dict) or manifest.get("endpoint") != client.endpoint
                    or manifest.get("verified") is not True or manifest.get("prores") is not True):
                raise ValueError()
            # Worker scaling is controlled by Comfy. The operator must record
            # the actual reviewed bounds. Never assume an unchecked worker is idle-safe.
            compute = manifest.get("computeConfig") or {}
            if (not isinstance(compute, dict)
                    or any(type(compute.get(k)) is not int for k in ("min", "max", "keepWarmSeconds"))
                    or compute["min"] != 0 or compute["max"] != 1
                    or not 30 <= compute["keepWarmSeconds"] <= 120):
                raise CloudError("Verify zero always-warm workers, one maximum worker and a 30–120 second idle timeout in Comfy.")
            for key in ("nodes", "models"):
                if (not isinstance(manifest.get(key), list) or not manifest[key]
                        or not all(isinstance(v, str) and v for v in manifest[key])):
                    raise ValueError()
        except (OSError, KeyError, ValueError, RecursionError) as exc:
            raise CloudError("Connect a verified inventory of this deployment’s nodes, models and ProRes exporter.") from exc
        if engine and _DIRECTOR_NODES[engine] not in manifest["nodes"]:
            raise CloudError(f"This deployment does not include {engine.upper()} Director.")
        if report:
            for key in ("nodes", "models"):
                missing = set(report[key]) - set(manifest[key])
                if missing:
                    raise CloudError("Deployment is missing " + key + ": " + ", ".join(sorted(missing)) + ".")
            from .model_downloads import CATALOG, _H3_DIRECTOR_PINS, _H3_VAE_NAME
            hashes = manifest.get("modelSha256")
            if not isinstance(hashes, dict):
                raise CloudError("Verify the SHA-256 hashes in the deployment inventory.")
            for model in report["models"]:
                pins = {f["sha256"] for pack in CATALOG.values() for f in pack.get("files", [])
                        if f["filename"] == model}
                if model == _H3_VAE_NAME:
                    pins = {sha for _, sha in _H3_DIRECTOR_PINS}
                if not isinstance(hashes.get(model), str) or hashes[model] not in pins:
                    raise CloudError("Unverified worker model: " + model + ".")
        return client

    def status(self, report=None, *, engine=None):
        try:
            self.check(report, engine=engine)
        except CloudError as exc:
            return {"configured": False, "reason": str(exc)}
        return {"configured": True, "reason": "The verified worker inventory matches."}
