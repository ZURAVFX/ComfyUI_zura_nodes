import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

MODULE = Path(__file__).resolve().parents[1] / "artist_studio" / "colab_transport.py"
spec = importlib.util.spec_from_file_location("switchx_colab_transport_test", MODULE)
transport = importlib.util.module_from_spec(spec)
spec.loader.exec_module(transport)

# A local process implementing the documented CLI argument shapes. Never calls Google.
CLI = """\
import json, pathlib, shutil, subprocess, sys
from zipfile import ZipFile
root = pathlib.Path(__file__).parent
args = sys.argv[1:]
vm = root / "vm"
vm.mkdir(exist_ok=True)
with (root / 'calls').open('a') as out:
    print(json.dumps(args), file=out)
if (root / ('fail-' + args[0])).exists():
    print('simulated interruption')
    sys.exit(1)
if args[0] == 'usage':
    if (root / 'oauth').exists():
        print('Visit https://accounts.google.com/o/oauth2/auth?code=REDACTED and enter the code')
        sys.exit(1)
    print('Current balance: 200.50 compute units\\nUsage rate: 0.00/hr')
if args[0] == 'upload':
    remote = vm / pathlib.PurePosixPath(args[-1]).name
    shutil.copyfile(args[-2], remote)
    if (root / ('retry-' + remote.name)).exists():
        (root / ('retry-' + remote.name)).unlink()
        sys.exit(1)
if args[0] == 'exec':
    code = pathlib.Path(args[-1])
    assert code.is_file()
    if code.name == "transfer.py":
        sys.exit(subprocess.run([sys.executable, str(code)], cwd=vm).returncode)
    if (root / 'fail-worker').exists():
        sys.exit(1)
    print('SwitchX: Compositing the final frame.')
    if (root / 'long-job').exists():
        import time
        (root / 'executing').touch()
        time.sleep(20)
    with ZipFile(vm / "result.zip", 'w') as archive:
        archive.writestr('result.json', '{"filename":"output.mov"}')
        if not (root / 'bad-zip').exists():
            content = (vm / 'input.zip').read_bytes() if (root / 'echo').exists() else b'test media'
            archive.writestr('output.mov', content)
if args[0] == 'download':
    remote = vm / pathlib.PurePosixPath(args[-2]).name
    shutil.copyfile(remote, args[-1])
    if (root / ('retry-' + remote.name)).exists():
        (root / ('retry-' + remote.name)).unlink()
        pathlib.Path(args[-1]).write_bytes(b'corrupt')
"""


class TransportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="switchx test ")
        self.addCleanup(temp.cleanup)
        self.job = Path(temp.name)
        self.worker = self.job / "worker.py"
        self.worker.write_text("pass")
        (self.job / "input.zip").write_bytes(b"upload")
        self.cli = self.job / "colab.py"
        self.cli.write_text(CLI)
        # The emulator runs under the test host's Python, outside WSL. Select the
        # native-path transport branch without modifying the interpreter's sys.platform.
        platform = patch.object(transport, "sys", SimpleNamespace(platform="linux"))
        platform.start()
        self.addCleanup(platform.stop)
        patcher = patch.object(transport, "_cli", return_value=[sys.executable, str(self.cli)])
        patcher.start()
        self.addCleanup(patcher.stop)
        self.session = "switchx-" + "a" * 32
        env = patch.dict("os.environ", {"SWITCHX_COLAB_SESSION": self.session})
        env.start()
        self.addCleanup(env.stop)
        self.progress = []
        self.mark_runtime()

    def mark_runtime(self):
        runtime = self.job / "vm" / "switchx-runtime"
        runtime.mkdir(parents=True, exist_ok=True)
        (runtime / "installed").touch()

    def reset_mock_vm(self):
        import shutil
        shutil.rmtree(self.job / "vm")
        self.mark_runtime()

    @property
    def calls(self):
        return [json.loads(line) for line in (self.job / "calls").read_text().splitlines()]

    def render(self, **kwargs):
        return transport.render_switchx(self.job, self.worker, self.progress.append,
                                        kwargs.pop("cancelled", lambda: False), **kwargs)

    def test_complete_job_releases_only_its_own_runtime(self):
        path = self.render()
        with zipfile.ZipFile(path) as output:
            self.assertEqual(output.read("output.mov"), b"test media")
        calls = self.calls
        self.assertEqual([c[0] for c in calls], [
            "usage", "exec", "usage", "upload", "exec", "exec", "download", "download", "stop"
        ])
        self.assertEqual({tuple(c[1:3]) for c in calls if c[0] != "usage"}, {("-s", self.session)})
        self.assertIn("Compositing the final frame.", self.progress)
        self.assertFalse(list(self.job.glob("*.session")))

    def test_unprepared_session_never_connects_uploads_or_allocates(self):
        with patch.dict("os.environ", {"SWITCHX_COLAB_SESSION": ""}):
            self.assertFalse(transport.check_connection()["ready"])
            with self.assertRaisesRegex(transport.ColabError, "Prepare a dedicated"):
                self.render()
        self.assertFalse((self.job / "calls").exists())

    def test_preflight_does_not_upload_or_stop_an_unprepared_session(self):
        (self.job / "vm" / "switchx-runtime" / "installed").unlink()
        with self.assertRaisesRegex(transport.ColabError, "not prepared"):
            self.render()
        self.assertEqual([c[0] for c in self.calls], ["usage", "exec"])

    def test_preflight_leaves_existing_media_alone(self):
        source = self.job / "vm" / "input.zip"
        source.write_bytes(b"separate test job")
        with self.assertRaisesRegex(transport.ColabError, "already been used"):
            self.render()
        self.assertEqual(source.read_bytes(), b"separate test job")
        self.assertNotIn("upload", [c[0] for c in self.calls])

    def test_read_only_check_and_auth_error_need_no_runtime(self):
        status = transport.check_connection()
        self.assertTrue(status["ready"])
        self.assertEqual(status["compute_units"], 200.5)
        self.assertEqual(status["units_per_hour"], 0)
        (self.job / "oauth").touch()
        status = transport.check_connection()
        self.assertFalse(status["ready"])
        self.assertIn("setup", status["message"])
        self.assertNotIn("accounts.google.com", status["message"])
        self.assertEqual(self.calls, [["usage"], ["usage"]])

    def test_large_binary_round_trip_retries_without_duplicate_or_changed_bytes(self):
        # Includes NULs, high bytes, and a short final part.
        payload = bytes(range(256)) * 5 + b"remainder"
        (self.job / "input.zip").write_bytes(payload)
        (self.job / "echo").touch()
        (self.job / "retry-switchx-input-1.bin").touch()
        (self.job / "retry-switchx-output-0.bin").touch()
        with patch.object(transport, "_PART_BYTES", 256):
            result = self.render()
        with zipfile.ZipFile(result) as z:
            self.assertEqual(z.read("output.mov"), payload)
        self.assertEqual((self.job / "vm" / "result.zip").read_bytes(), result.read_bytes())
        self.assertEqual(sum(c[-1] == "/content/switchx-input-1.bin" for c in self.calls), 2)
        self.assertEqual(sum(c[-2] == "/content/switchx-output-0.bin" for c in self.calls if c[0] == "download"), 2)
        self.assertFalse(any(c[-1] == "/content/input.zip" for c in self.calls))
        self.assertTrue(any("part 2 of" in text for text in self.progress))

    def test_workspace_never_needs_to_be_mounted_in_wsl(self):
        translated = []
        def staging_path(path):
            self.assertFalse(path.is_relative_to(self.job))
            translated.append(path)
            return str(path.resolve())

        with patch.object(transport.sys, "platform", "win32"), \
             patch.object(transport, "_wsl", return_value=["wsl.exe", "--exec"]), \
             patch.object(transport, "_local_path", side_effect=staging_path), \
             patch.object(transport.subprocess, "run") as probe:
            self.assertTrue(self.render().is_file())

        self.assertEqual(len(translated), 1)
        stage = translated[0].resolve()
        argv = probe.call_args.args[0]
        self.assertEqual(argv[:4], ["wsl.exe", "--exec", "sh", "-c"])
        self.assertEqual(Path(argv[-2]), stage / "worker.py")
        self.assertEqual(Path(argv[-1]), stage)
        probe.assert_called_once()

    def test_cancel_before_upload_releases_the_selected_session(self):
        cancelled = lambda: "Uploading SwitchX inputs." in self.progress
        with self.assertRaises(transport.ColabCancelled):
            self.render(cancelled=cancelled)
        self.assertEqual([c[0] for c in self.calls], ["usage", "exec", "usage", "stop"])

    def test_cancel_during_remote_execution_stops_its_vm(self):
        (self.job / "long-job").touch()
        with self.assertRaises(transport.ColabCancelled):
            self.render(cancelled=lambda: (self.job / "executing").exists())
        self.assertEqual(self.calls[-1][0], "stop")
        self.assertNotIn("download", [c[0] for c in self.calls])

    def test_cancelled_before_allocating(self):
        with self.assertRaises(transport.ColabCancelled):
            self.render(cancelled=lambda: True)
        self.assertFalse((self.job / "calls").is_file())

    def test_failed_inference_and_bad_download_both_release_without_publishing(self):
        for flag in ("fail-worker", "bad-zip"):
            with self.subTest(flag=flag):
                self.reset_mock_vm()
                marker = self.job / flag
                marker.touch()
                with self.assertRaises(transport.ColabError):
                    self.render()
                self.assertEqual(self.calls[-1][0], "stop")
                self.assertFalse((self.job / "result.zip").exists())
                self.assertFalse(list(self.job.glob("*.part")))
                marker.unlink()

    def test_failed_teardown_preserves_result_and_recoverable_ownership(self):
        (self.job / "fail-stop").touch()
        output = self.render()
        self.assertTrue(output.is_file())
        self.assertIn("confirm release", (self.job / "cleanup-warning.txt").read_text())
        self.assertIn("confirm release", self.progress[-1])
        (self.job / "fail-stop").unlink()
        owned, = self.job.glob("*.session")
        transport.stop_abandoned(self.job)
        self.assertEqual(self.calls[-1], ["stop", "-s", owned.stem])
        self.assertFalse(owned.exists())
        self.assertFalse((self.job / "cleanup-warning.txt").exists())
        transport.stop_abandoned(self.job)

    def test_cpu_smoke_uses_no_gpu_or_drive(self):
        self.render(gpu=None)
        self.assertNotIn("new", [c[0] for c in self.calls])
        self.assertNotIn("drivemount", [c[0] for c in self.calls])

    def test_unavailable_live_meter_does_not_interrupt_render(self):
        original = transport._connection
        def connection(*args, **kwargs):
            if kwargs.get("timeout") == 15:
                raise transport.ColabError("Temporary meter failure")
            return original(*args, **kwargs)
        with patch.object(transport, "_connection", side_effect=connection):
            self.assertTrue(self.render().is_file())
        self.assertFalse((self.job / "colab-usage.json").exists())

    def test_result_can_include_a_declared_playback_preview(self):
        path = self.job / "preview.zip"
        with zipfile.ZipFile(path, "w") as z:
            z.writestr("result.json", json.dumps({"filename": "render.mov", "preview": "preview.mp4"}))
            z.writestr("render.mov", b"master")
            z.writestr("preview.mp4", b"proxy")
        transport._verify(path)
        with zipfile.ZipFile(path, "a") as z:
            z.writestr("extra", b"undeclared")
        with self.assertRaises(transport.ColabError):
            transport._verify(path)

    def test_unowned_markers_never_stop_another_session(self):
        (self.job / "switchx-other.session").write_text("switchx-other")
        with self.assertRaises(transport.ColabError):
            transport.stop_abandoned(self.job)
        self.assertFalse((self.job / "calls").is_file())

    def test_wsl_uses_argv_to_translate_paths_without_shell_interpolation(self):
        output = subprocess.CompletedProcess([], 0, "/mnt/c/path with spaces/test\n", "")
        with patch.object(transport.sys, "platform", "win32"), \
             patch.object(transport, "_wsl", return_value=["wsl.exe", "--exec"]), \
             patch.object(transport.subprocess, "run", return_value=output) as run:
            converted = transport._local_path(self.worker)
        self.assertEqual(converted, "/mnt/c/path with spaces/test")
        self.assertEqual(run.call_args.args[0], [
            "wsl.exe", "--exec", "wslpath", "-a", "-u", str(self.worker.resolve())
        ])


if __name__ == "__main__":
    unittest.main()
