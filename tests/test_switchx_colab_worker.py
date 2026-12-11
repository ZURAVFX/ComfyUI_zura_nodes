"""Colab bundle and loopback ComfyUI transport regressions. No model downloads."""
import importlib.util
import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("colab_worker", ROOT / "artist_studio/switchx_colab_worker.py")
worker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(worker)


def native_graph():
    return {
        "source": {"class_type": "LoadVideo", "inputs": {"file": "shot/grade.mov"}},
        "save": {"class_type": "ZuraSaveProRes4444", "inputs": {
            "video": ["source", 0], "filename_prefix": "switch_x_native/Ref2VA-source-video"}},
    }


def write_bundle(file, graph, **extras):
    with ZipFile(file, "w") as bundle:
        bundle.writestr("manifest.json", json.dumps({"workflow": graph, "repo_commit": worker.ZURA_COMMIT}))
        bundle.writestr("inputs/shot/grade.mov", b"test media")
        for path, content in extras.items():
            bundle.writestr(path, content)


class WorkerTests(unittest.TestCase):
    def test_unsafe_inputs_and_classes_rejected_before_unpack(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("../outside.mov", "/outside", "C:/outside", "x\\y", "s//c", "a [output]/../b"):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    worker.relative_name(name)
            graph = native_graph()
            graph["source"]["class_type"] = "unrelated_node"
            with self.assertRaisesRegex(ValueError, "Unsupported SwitchX"):
                worker.validate_graph(graph)
            write_bundle(root / "input.zip", native_graph(), **{"inputs/../other": b"file"})
            with self.assertRaisesRegex(ValueError, "precisely"):
                worker.read_bundle(root / "input.zip", root / "inputs")
            self.assertFalse((root / "inputs").exists())

    def test_unprepared_worker_does_not_install_or_fetch_packages(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp, patch.object(worker.subprocess, "run") as launch, patch.object(worker.subprocess, "check_output") as probe:
            root = Path(tmp)
            with self.assertRaisesRegex(RuntimeError, "Prepare the dedicated"):
                worker.prepared_runtime(root, False)
            launch.assert_not_called()
            probe.assert_not_called()
            self.assertEqual(list(root.iterdir()), [])

    def test_prepared_worker_checks_expected_revisions_without_installing(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp, patch.object(worker.subprocess, "run") as launch, patch.object(worker.subprocess, "check_output", side_effect=[worker.COMFY_COMMIT, worker.ZURA_COMMIT]) as probe, patch.object(worker.shutil, "which", return_value="ffmpeg"):
            root = Path(tmp)
            python = root / "python/bin/python"
            python.parent.mkdir(parents=True)
            python.touch()
            (root / "installed").touch()
            self.assertEqual(worker.prepared_runtime(root, False)[2], python)
            self.assertEqual(probe.call_count, 2)
            launch.assert_not_called()

    def test_catalogue_selects_only_requested_files(self):
        catalogue = worker.load_catalog(ROOT).CATALOG
        nodes = {
            "vae": {"class_type": "VAELoader", "inputs": {"vae_name": "minimax_h3_audio_vae_fp32.safetensors"}},
            "finish": {"class_type": "ZuraSwitchXDeliver", "inputs": {"refine_source_face": True}},
        }
        files = worker.required_models(nodes, catalogue)
        self.assertEqual({item["folder"] for item in files}, {"vae", "detection"})
        nodes["vae"]["inputs"]["vae_name"] = "untrusted.safetensors"
        with self.assertRaisesRegex(ValueError, "Unrecognised"):
            worker.required_models(nodes, catalogue)

    def test_error_propagates_without_looking_for_an_old_output(self):
        from unittest.mock import patch
        failure = {"status": {"completed": False, "status_str": "error",
                   "messages": [["execution_error", {"exception_message": "out of memory"}]]}}
        with patch.object(worker, "api", side_effect=[{"prompt_id": "a"}, {"a": failure}]):
            with self.assertRaisesRegex(RuntimeError, "out of memory"):
                worker.execute("http://127.0.0.1", native_graph())

    def test_loopback_transport_reads_own_history_and_packages_both_outputs(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            write_bundle(root / "input.zip", native_graph())
            graph, terminal = worker.read_bundle(root / "input.zip", root / "inputs")
            master = dict(filename="grade.mov", type="output", subfolder="folder")
            preview = dict(filename="grade-preview.mp4", type="output", subfolder="folder")
            output = root / "output/folder"
            output.mkdir(parents=True)
            (output / master["filename"]).write_bytes((root / "inputs/shot/grade.mov").read_bytes())
            (output / preview["filename"]).write_bytes(b"proxy fixture")
            submitted = []

            class Handler(BaseHTTPRequestHandler):
                def reply(self, obj):
                    data = json.dumps(obj).encode()
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)

                def do_POST(self):
                    submitted.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                    self.reply({"prompt_id": "123"})

                def do_GET(self):
                    self.reply({"123": {"status": {"completed": True, "status_str": "success"},
                               "outputs": {"save": {"images": [{**master, "preview": preview}]}}}}
                               if self.path == "/history/123" else {})

                def log_message(self, *_):
                    pass

            with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
                thread = threading.Thread(target=server.serve_forever)
                thread.start()
                try:
                    results = worker.execute(f"http://127.0.0.1:{server.server_port}", graph)
                finally:
                    server.shutdown()
                    thread.join()
            self.assertEqual(submitted, [("/prompt", {"prompt": graph})])
            for history in (results, {"save": {"master": [master], "videos": [preview]}}):
                worker.pack_result(history, terminal, root / "output", root / "result.zip")
                with ZipFile(root / "result.zip") as result:
                    metadata = json.loads(result.read("result.json"))
                    self.assertEqual(result.read(metadata["filename"]), b"test media")
                    self.assertEqual(result.read(metadata["preview"]), b"proxy fixture")


if __name__ == "__main__":
    unittest.main()
