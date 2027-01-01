import hashlib
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

import magi2_runtime as runtime


class PortableTests(unittest.TestCase):
    def test_pinned_sources_and_unique_destinations(self):
        recipe = runtime.recipe()
        self.assertFalse(recipe["gated"])
        self.assertEqual(sum(bool(f.get("portable")) for f in recipe["files"]), 1)
        self.assertGreater(runtime.RUNTIME_BYTES, 0)
        self.assertEqual(len({f["filename"].casefold() for f in runtime.WEIGHTS}), len(runtime.WEIGHTS))
        for item in runtime.WEIGHTS + runtime.MANIFEST:
            self.assertRegex(item["sha256"], r"^[a-f0-9]{64}$")
            if "url" in item:
                url = urlsplit(item["url"])
                self.assertEqual(url.scheme, "https")
                self.assertIn(url.hostname, {"github.com", "codeload.github.com", "files.pythonhosted.org",
                                              "download.pytorch.org", "download-r2.pytorch.org"})
            else:
                self.assertRegex(item["revision"], r"^[a-f0-9]{40}$")
                self.assertEqual(item["folder"], "magi2")
                runtime._safe(Path.cwd(), item["filename"])

    def test_rejects_paths_outside_staging(self):
        for name in ("../file", "/file", "C:/file", "x/../../file", "x\\file", "file:ads", "dir./file"):
            with self.subTest(name=name), self.assertRaises(RuntimeError):
                runtime._safe(Path.cwd(), name)

    def test_corrupt_component_never_unpacked(self):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def raise_for_status(self): pass
            def iter_content(self, chunk_size): yield b"bad"

        entry = dict(file="module.whl", url="https://example.org", size=3,
                     sha256=hashlib.sha256(b"yes").hexdigest())
        with tempfile.TemporaryDirectory() as td, patch.object(runtime, "MANIFEST", [entry]), \
                patch.object(runtime, "portable_root", return_value=Path(td)/"runtime"), \
                patch.object(runtime, "unpack") as unpack:
            with self.assertRaisesRegex(RuntimeError, "integrity"):
                runtime.provision(threading.Event(), lambda *a: None, lambda *a, **kw: Response())
            unpack.assert_not_called()
            self.assertEqual(list(Path(td).iterdir()), [])

    def test_cancel_and_protect_existing_installation(self):
        stop = threading.Event()
        stop.set()
        with tempfile.TemporaryDirectory() as td, patch.object(runtime, "portable_root", return_value=Path(td)/"runtime"):
            with self.assertRaises(runtime.Cancelled):
                runtime.provision(stop, lambda *a: None)
            self.assertEqual(list(Path(td).iterdir()), [])
            root = runtime.portable_root()
            root.mkdir()
            (root/"existing").write_text("kept")
            with self.assertRaisesRegex(RuntimeError, "incomplete"):
                runtime.provision(stop, lambda *a: None)
            self.assertEqual((root/"existing").read_text(), "kept")
