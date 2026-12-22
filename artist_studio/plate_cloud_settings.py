"""Only connect to operator-verified private Plate deployments."""

import json
import os
from pathlib import Path

from .director_cloud_api import CloudError, DirectorCloudAPI
from .plate_worker_manifest import catalogue, classes


def _connection(engine):
    if engine not in ("ltx", "h3"):
        raise CloudError("Choose an LTX or H3 Plate worker.")
    prefix = "ZURA_PLATE_" + engine.upper()
    url, inventory = os.getenv(prefix + "_DEPLOYMENT_URL"), os.getenv(prefix + "_WORKER_INVENTORY")
    if not url or not inventory:
        raise CloudError(f"Connect the {engine.upper()} Plate deployment and its verified worker inventory.")
    return DirectorCloudAPI(url, os.getenv("COMFY_CLOUD_API_KEY")), Path(inventory)


class PlateCloudSettings:
    def client(self, expected_endpoint=None):
        # Recovery may only use an operator-configured deployment, never a URL supplied by a job.
        for engine in ("ltx", "h3"):
            try:
                client, _ = _connection(engine)
            except CloudError:
                continue
            if expected_endpoint is None or client.endpoint == expected_endpoint:
                return client
        raise CloudError("Reconnect the original private Plate deployment to retrieve this shot.")

    def check(self, report=None, *, engine=None):
        try:
            from comfy.cli_args import args
        except ImportError:
            args = None
        if getattr(args, "offline", False):
            raise CloudError("This ComfyUI session is offline.")
        engine = report["engine"] if report else engine
        client, path = _connection(engine)
        try:
            if not path.is_absolute() or path.stat().st_size > 4 * 1024**2:
                raise ValueError()
            manifest = json.loads(path.read_text(encoding="utf-8-sig"))
            if (
                not isinstance(manifest, dict)
                or manifest.get("endpoint") != client.endpoint
                or manifest.get("verified") is not True
                or manifest.get("prores") is not True
                or manifest.get("worker") != "zura_plate_worker_v1"
            ):
                raise ValueError()
            compute = manifest["computeConfig"]
            if (
                not isinstance(compute, dict)
                or any(type(compute.get(k)) is not int for k in ("min", "max", "keepWarmSeconds"))
                or compute["min"] != 0
                or compute["max"] != 1
                or not 30 <= compute["keepWarmSeconds"] <= 120
            ):
                raise CloudError(
                    "Verify zero always-warm workers, one maximum and a 30–120 second idle timeout."
                )
            for key in ("nodes", "models"):
                if (
                    not isinstance(manifest[key], list)
                    or not manifest[key]
                    or not all(isinstance(x, str) and x for x in manifest[key])
                ):
                    raise ValueError()
            if not isinstance(manifest["modelSha256"], dict):
                raise TypeError()
        except (KeyError, OSError, TypeError, ValueError, RecursionError) as exc:
            raise CloudError(
                "Check the verified Plate inventory, endpoint, nodes, models and ProRes export."
            ) from exc
        required = report or {"nodes": classes(engine), "models": catalogue(engine).keys()}
        for key in ("nodes", "models"):
            missing = set(required[key]) - set(manifest[key])
            if missing:
                raise CloudError("Plate worker is missing " + key + ": " + ", ".join(sorted(missing)))
        for name in required["models"]:
            pin = catalogue(engine).get(name)
            if not pin or manifest["modelSha256"].get(name) != pin["sha256"]:
                raise CloudError("Unverified Plate worker model: " + name)
        return client

    def status(self, report=None, *, engine=None):
        try:
            self.check(report, engine=engine)
        except CloudError as exc:
            return {"configured": False, "reason": str(exc)}
        return {"configured": True, "reason": "The verified Plate worker inventory matches."}
