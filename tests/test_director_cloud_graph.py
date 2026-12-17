import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

_path = Path(__file__).resolve().parents[1] / "artist_studio" / "director_cloud_graph.py"
_spec = importlib.util.spec_from_file_location("director_cloud_graph", _path)
_module = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_module)
director_media = _module.director_media


def node(kind, **inputs):
    return {"class_type": kind, "inputs": inputs}


def graph():
    timeline = {
        "segments": [{"type": "image", "imageFile": "one/same.png", "prompt": "keep __zura_director_asset_0__"}],
        "motionSegments": [{"type": "video", "videoFile": "clip.mov", "fileName": "clip.mov", "trimStart": 4}],
        "audioSegments": [{"type": "audio", "audioFile": "voice.wav", "fileName": "voice.wav"}],
    }
    return {
        "director": node("MiniMaxH3DirectorCS", timeline_data=json.dumps(timeline)),
        "model": node("UNETLoader", unet_name="minimax_h3_fl2va_pruned_int8_convrot.safetensors"),
        "video": node("CreateVideo"), "save": node("ZuraSaveProRes4444", video=["video", 0], filename_prefix="zura/director/h3/result"),
        "original": node("LoadImage", image="one/same.png"), "plate": node("LoadImage", image="two/same.png"),
        "video_plate": node("VHS_LoadVideoFFmpeg", video="clip.mov"),
    }


class DirectorCloudGraphTests(unittest.TestCase):
    def test_direct_and_nested_media(self):
        original = graph()
        before = copy.deepcopy(original)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("one/same.png", "two/same.png", "clip.mov", "voice.wav"):
                path = root / name
                path.parent.mkdir(exist_ok=True)
                path.touch()
            files = director_media(original, root)
            self.assertEqual(len(files), 4)
            self.assertEqual(set(files), {"one/same.png", "two/same.png", "clip.mov", "voice.wav"})
        self.assertEqual(original, before)

    def test_rejects_unexpected_graphs_and_paths(self):
        def change_row(graph, field, value):
            inputs = graph["director"]["inputs"]
            timeline = json.loads(inputs["timeline_data"])
            timeline["segments"][0][field] = value
            inputs["timeline_data"] = json.dumps(timeline)

        changes = [
            (lambda g: g["director"].update(class_type="LTXDirector"), "Unexpected LTX Director model"),
            (lambda g: g.update(other=node("UnrelatedNode")), "Unsupported Director node"),
            (lambda g: g["save"]["inputs"].update(filename_prefix="../escape"), "Unexpected Director output"),
            (lambda g: g["model"]["inputs"].update(unet_name="../unrelated.safetensors"), "Unexpected H3 Director model"),
            (lambda g: change_row(g, "imageFile", "../clip.png"), "relative file"),
            (lambda g: change_row(g, "imageFile", "C:/clip.png"), "relative file"),
            (lambda g: change_row(g, "imageFile", "data/key.json"), "file type"),
            (lambda g: change_row(g, "imageB64", "embedded"), "Unsupported media row"),
        ]
        for change, message in changes:
            altered = graph()
            change(altered)
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                director_media(altered, ".")

    def test_missing_file_and_symlink_outside_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "input"
            root.mkdir()
            original = graph()
            with self.assertRaisesRegex(ValueError, "missing or outside"):
                director_media(original, root)
            outside = Path(tmp) / "outside"
            outside.mkdir()
            (outside / "same.png").touch()
            try:
                (root / "one").symlink_to(outside, target_is_directory=True)
            except OSError:
                self.skipTest("Symlink creation is disabled on this host")
            with self.assertRaisesRegex(ValueError, "missing or outside"):
                director_media(original, root)

    def test_text_only_timeline_needs_no_assets(self):
        original = graph()
        for key in ("original", "plate", "video_plate"):
            del original[key]
        raw = json.dumps({"segments": [{"type": "text", "start": 0, "length": 22, "prompt": "A bird"}],
                          "audioSegments": [], "motionSegments": []})
        original["director"]["inputs"]["timeline_data"] = raw
        self.assertEqual(director_media(original, "."), {})


if __name__ == "__main__":
    unittest.main()
