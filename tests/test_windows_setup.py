import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

HERE = Path(__file__).resolve().parents[1] / "tools/windows_setup"
spec = importlib.util.spec_from_file_location("studio_setup", HERE / "install_studio.py")
setup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup)


class SetupTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.root = self.base / "ComfyUI & test (user)"
        self.nodes = self.root / "custom_nodes"
        self.nodes.mkdir(parents=True)
        (self.root / "main.py").touch()
        self.dest = self.nodes / setup.PACK
        self.previous = {"__init__.py": b"old", "requirements.txt": b"", "pyproject.toml": b"old"}
        current = {**self.previous, "__init__.py": b"current", "web/a.js": b"new"}
        self.bundle = self.base / "setup"
        self.bundle.mkdir()
        self.archive = self.bundle / "nodes.zip"
        with zipfile.ZipFile(self.archive, "w") as archive:
            for name, data in current.items():
                archive.writestr(setup.PACK + "/" + name, data)
        versions = {setup.tree_digest((name, setup.sha(raw)) for name, raw in items.items()): label
                    for items, label in [(self.previous, "1.0.0"), (current, "1.0.1")]}
        (self.bundle / "release.json").write_text(json.dumps({"version": "1.0.1", "releases": versions,
                                                             "sha256": setup.sha(self.archive.read_bytes())}))
        self.missing = patch.object(setup, "missing", return_value=[])
        self.missing.start()
        self.addCleanup(self.missing.stop)
        self.pip = patch.object(setup, "dependencies", side_effect=AssertionError("unexpected package change"))
        self.dependencies = self.pip.start()
        self.addCleanup(self.pip.stop)

    def previous_install(self):
        self.dest.mkdir()
        for name, data in self.previous.items():
            (self.dest / name).write_bytes(data)

    def install(self, answer="yes", **kw):
        setup.install(self.root, self.bundle, confirm=lambda _: answer, **kw)

    def test_check_decline_install_repeat(self):
        self.install(check=True)
        self.install("no")
        self.assertEqual(list(self.nodes.iterdir()), [])
        self.install()
        self.assertEqual((self.dest / "web/a.js").read_bytes(), b"new")
        cache = self.dest / "__pycache__"
        cache.mkdir()
        (cache / "test.pyc").touch()
        self.install()
        self.assertEqual(list(self.root.glob("Zura-backup-*")), [])

    def test_update_backs_up_old_install_outside_custom_nodes(self):
        self.previous_install()
        self.install()
        self.assertEqual(list(self.nodes.iterdir()), [self.dest])
        backup, = self.root.glob("Zura-backup-*")
        self.assertEqual((backup / "__init__.py").read_bytes(), b"old")
        self.assertEqual((self.dest / "__init__.py").read_bytes(), b"current")

    def test_modified_extra_managed_and_duplicate_copies_are_preserved(self):
        self.previous_install()
        for name in [".tracking", ".git", "local.json", "web_extra.py"]:
            file = self.dest / name
            file.write_text("mine")
            with self.assertRaises(setup.SetupError):
                self.install()
            self.assertEqual(file.read_text(), "mine")
            file.unlink()
        (self.dest / "__init__.py").write_bytes(b"mine")
        with self.assertRaisesRegex(setup.SetupError, "local changes"):
            self.install()
        self.assertEqual((self.dest / "__init__.py").read_bytes(), b"mine")
        other = self.nodes / "another-name"
        other.mkdir()
        (other / "pyproject.toml").write_text('name = "comfyui-zura-nodes"')
        with self.assertRaisesRegex(setup.SetupError, "Multiple copies"):
            self.install()

    def test_failed_replacement_restores_previous_install(self):
        self.previous_install()
        rename = Path.rename

        def interrupt(src, target):
            if src.parent.name.startswith(".zura-setup-"):
                raise PermissionError("locked")
            return rename(src, target)

        with patch.object(Path, "rename", interrupt), self.assertRaises(PermissionError):
            self.install()
        self.assertEqual((self.dest / "__init__.py").read_bytes(), b"old")

    def test_interrupt_during_rename_restores_the_original(self):
        self.previous_install()
        rename = Path.rename

        def interrupt(src, target):
            result = rename(src, target)
            if src == self.dest:
                raise KeyboardInterrupt()
            return result

        with patch.object(Path, "rename", interrupt), self.assertRaises(KeyboardInterrupt):
            self.install()
        self.assertEqual((self.dest / "__init__.py").read_bytes(), b"old")

    def test_only_installed_torch_packages_are_pinned(self):
        self.pip.stop()
        self.previous_install()
        def version(name):
            if name == "torchaudio":
                raise setup.metadata.PackageNotFoundError(name)
            return "1.0+test"
        with patch.object(setup.metadata, "version", side_effect=version), patch.object(setup.subprocess, "run") as run:
            run.return_value.returncode = 0
            setup.dependencies(self.dest)
            self.assertEqual((self.nodes / "keep-torch.txt").read_text(), "torch==1.0+test\ntorchvision==1.0+test\n")
            self.assertIn("--only-binary=:all:", run.call_args.args[0])
            self.assertIn(str(self.dest / "requirements.txt"), run.call_args.args[0])

    def test_missing_packages_require_consent_and_failure_preserves_original(self):
        self.previous_install()
        with patch.object(setup, "missing", return_value=["example"]):
            self.install("n")
            self.dependencies.assert_not_called()
            self.dependencies.side_effect = setup.SetupError("pip failed")
            with self.assertRaisesRegex(setup.SetupError, "pip failed"):
                self.install()
        self.assertEqual((self.dest / "__init__.py").read_bytes(), b"old")

    def test_changed_destination_during_confirmation_is_preserved(self):
        def confirm(_):
            self.previous_install()
            return "yes"
        with self.assertRaisesRegex(setup.SetupError, "changed during"):
            setup.install(self.root, self.bundle, confirm=confirm)
        self.assertEqual((self.dest / "__init__.py").read_bytes(), b"old")

    def test_bad_archive_wrong_root_and_unsafe_paths(self):
        with self.assertRaises(setup.SetupError):
            setup.install(self.base, self.bundle)
        with zipfile.ZipFile(self.archive, "a") as archive:
            archive.writestr(setup.PACK + "/../outside", b"no")
        with self.assertRaisesRegex(setup.SetupError, "verification"):
            self.install()
        with zipfile.ZipFile(self.archive) as archive, self.assertRaises(setup.SetupError):
            list(setup.files(archive))
        self.assertEqual(list(self.nodes.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
