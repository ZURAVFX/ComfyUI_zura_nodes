"""Director deployment checks must never start, stop, bill or upload."""
from contextlib import redirect_stdout
import copy
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1] / "tools/deploy/director"
spec = importlib.util.spec_from_file_location("check_worker", HERE / "check_worker.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class WorkerInspection(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.target = self.root / "review.json"
        (self.root / "inventory.template.json").write_text(json.dumps({
            "nodes": ["Example"], "verified": True, "prores": True,
        }))
        self.deployment = {"id": "dep-test", "releaseId": "release-a", "status": "ready",
                           "endpointUrl": "https://dep-test.run.comfy.app",
                           "computeConfig": {"min": 0, "max": 1, "keepWarmSeconds": 60}}
        definition = {"baseComfyVersion": "v0.49.1",
                      "customNodes": [{"name": "Guide", "gitRef": "b" * 40},
                                      {"name": worker.PACK, "blobId": "blob-a"}],
                      "models": [{"filename": "layout.safetensors", "type": "loras",
                                  "sha256": "a" * 64, "sourceUri": "https://example.org/layout"}]}
        self.release = {"id": "release-a", "buildId": "build-a", "version": 2, "status": "complete",
                        "deployable": True, "definition": definition}
        self.local = {"definition": copy.deepcopy(definition), "id": "build-a"}
        self.local["definition"]["customNodes"][1]["localDigest"] = "b" * 64
        self.enterContext(patch.object(worker, "read_spec", return_value=self.local))
        self.enterContext(patch.object(worker, "local_package", return_value=({"engine": "h3"}, "b" * 64)))
        self.commands = {
            ("build", "release", "ls", "--id", "build-a"): {"buildId":"build-a", "releases": [self.release]},
            ("deploy", "ls", "--workspace", "--limit", "100"): {"scope":"workspace", "deployments": [self.deployment]},
            ("deploy", "show", "--deployment", "dep-test"): self.deployment,
            ("build", "release", "show", "release-a"): self.release,
        }
        self.read = self.enterContext(patch.object(worker, "cli", side_effect=lambda *args: self.commands[args]))
        self.report = self.enterContext(redirect_stdout(io.StringIO()))

    def check(self):
        return worker.check(self.root, self.root, draft=self.target)

    def test_running_worker_creates_only_unverified_draft(self):
        self.assertEqual(self.check(), 0)
        self.assertEqual(self.read.call_count, 4)
        result = json.loads(self.target.read_text())
        self.assertIs(result["verified"], False)
        self.assertIs(result["prores"], False)
        self.assertEqual(result["endpoint"], self.deployment["endpointUrl"])
        self.assertEqual(result["computeConfig"], self.deployment["computeConfig"])
        self.assertEqual(result["modelSha256"]["layout.safetensors"], "a" * 64)
        self.target.write_text("hand edited")
        with self.assertRaises(FileExistsError):
            self.check()
        self.assertEqual(self.target.read_text(), "hand edited")

    def test_absent_stopped_and_provisioning_never_enable(self):
        for status in ("stopped", "starting", "failed", "stopping"):
            self.deployment["status"] = status
            self.assertEqual(self.check(), 1)
            self.assertFalse(self.target.exists())
        self.assertIn("storage", self.report.getvalue())
        self.deployment["deletedAt"] = "2026-12-17"
        self.assertEqual(self.check(), 1)
        self.assertIn("No deployment", self.report.getvalue())
        self.assertFalse(self.target.exists())

    def test_stale_receipts_models_packs_and_deployment_changes(self):
        for row, field, wrong in [
                (self.deployment, "endpointUrl", "https://dep-other.run.comfy.app"),
                (self.release, "deployable", False), (self.release, "buildId", "other"),
                (self.release["definition"], "baseComfyVersion", "changed"),
                (self.release["definition"]["models"][0], "sha256", "c" * 64),
                (self.release["definition"]["customNodes"][0], "gitRef", "d" * 40),
                (self.release["definition"]["customNodes"][1], "blobId", "other"),
                (self.local["definition"]["customNodes"][1], "localDigest", "0" * 64)]:
            with self.subTest(field=field), patch.dict(row, {field: wrong}):
                self.assertEqual(self.check(), 1)
                self.assertFalse(self.target.exists())

    def test_multiple_workers_require_selection(self):
        self.commands[("deploy", "ls", "--workspace", "--limit", "100")]["deployments"].append(
            dict(self.deployment, id="dep-other"))
        self.assertEqual(self.check(), 1)
        self.assertFalse(self.target.exists())
        self.assertIn("--deployment", self.report.getvalue())
        self.assertEqual(worker.check(self.root, self.root, "dep-test"), 0)

    def test_incomplete_scaling_is_not_treated_as_zero(self):
        for config in (None, {}, {"min": 0, "max": 1}, {"min": False, "max": 1, "keepWarmSeconds": 60},
                       {"min": 0, "max": 2, "keepWarmSeconds": 60},
                       {"min": 1, "max": 1, "keepWarmSeconds": 60},
                       {"min": 0, "max": 1, "keepWarmSeconds": 300}):
            self.deployment["computeConfig"] = config
            self.assertEqual(self.check(), 1)
            self.assertFalse(self.target.exists())

    def test_unlinked_candidate_and_empty_workspace_are_not_ready(self):
        with patch.dict(self.local, {"id": None}), self.assertRaisesRegex(worker.CheckError, "--linked"):
            self.check()
        self.read.assert_not_called()
        self.commands[("build", "release", "ls", "--id", "build-a")]["releases"] = []
        with self.assertRaisesRegex(worker.CheckError, "No saved releases"):
            self.check()
        self.assertFalse(self.target.exists())

    def test_invalid_ids_are_rejected(self):
        for value in (None, "", "../dep", "--help", "abc\n", "dep.foo"):
            with self.assertRaises(worker.CheckError):
                worker.resource_id(value)


if __name__ == "__main__":
    unittest.main()
