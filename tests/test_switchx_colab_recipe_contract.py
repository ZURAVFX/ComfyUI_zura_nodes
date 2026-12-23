"""Check that real Studio recipes survive the Colab input packaging boundary."""
from fractions import Fraction
import importlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
pkg = types.ModuleType("zura_switchx_colab_contract")
pkg.__path__ = [str(ROOT / "artist_studio")]
sys.modules[pkg.__name__] = pkg
jobs = importlib.import_module(pkg.__name__ + ".switchx_colab_jobs")
worker = importlib.import_module(pkg.__name__ + ".switchx_colab_worker")


class StudioGraphContract(unittest.TestCase):
    def test_old_or_mismatched_sampling_graph_is_rejected_before_upload(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "shot.mov").touch()
            graph = {
                "model": {"class_type":"UNETLoader", "inputs":{"unet_name": worker.REF2VA}},
                "source": {"class_type":"ZuraSwitchXNativeReference", "inputs":{"source": "shot.mov"}},
                "scene": {"class_type":"MiniMaxH3ReferenceToVideo", "inputs":{}},
                "schedule": {"class_type":"BasicScheduler", "inputs":{"steps": 40}},
                "finish": {"class_type":"ZuraSwitchXDeliver", "inputs":{"source": "shot.mov"}},
            }
            for validate in (lambda g: jobs.validate(g, folder), worker.validate_graph):
                validate(graph)
                for change in [
                    {"model": {"class_type":"UNETLoader", "inputs":{"unet_name": "fasth3_omniref_8step_pruned_int8_convrot.safetensors"}}},
                    {"sparse": {"class_type":"BlockSparseAttention", "inputs":{}}},
                    {"schedule": {"class_type":"BasicScheduler", "inputs":{"steps": 10}}},
                    {"turbo": {"class_type":"LoraLoaderModelOnly", "inputs":{"lora_name": worker.TURBO}}},
                ]:
                    with self.assertRaises(ValueError):
                        validate({**graph, **change})

    def check_archive(self, graph, names):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            for name in names:
                path = folder / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"fixture input")
            media = jobs.validate(graph, folder)
            self.assertEqual(set(media), set(names))
            jobs.prepare(folder, graph, media, lambda: False)
            with ZipFile(folder / "input.zip") as package:
                self.assertEqual(json.loads(package.read("manifest.json"))["workflow"], graph)
                self.assertEqual(set(package.namelist()), {"manifest.json", *("inputs/" + name for name in names)})
            unpacked, terminal = worker.read_bundle(folder / "input.zip", folder / "colab-inputs")
            self.assertEqual(unpacked, graph)
            self.assertIn(graph[terminal]["class_type"], worker.TERMINALS)
            catalog = worker.load_catalog(ROOT)
            selected = worker.required_models(unpacked, catalog.CATALOG)
            self.assertGreater(len(selected), 3)
            self.assertEqual([m["filename"] for m in selected if m["folder"] == "diffusion_models"],
                             [worker.REF2VA])
            steps = {n["inputs"]["steps"] for n in graph.values() if n["class_type"] == "BasicScheduler"}
            self.assertEqual(len(steps), 1)
            self.assertEqual([m["filename"] for m in selected if m["folder"] == "loras"],
                             [] if steps == {40} else [worker.TURBO])
            if any(node["inputs"].get("refine_source_face") for node in graph.values()):
                self.assertIn("face_detection_yunet_2023mar.onnx", [model["filename"] for model in selected])

    def test_native_graph_from_the_actual_studio_submission_path(self):
        # The browser may use a workstation with no H3 weights. Graph compilation
        # only needs source metadata; neither /object_info nor local /prompt is used.
        script = """
import {SwitchXWorkspace} from './web/studio_switch_x.js';
const [config, meta] = JSON.parse(process.argv[1]);
const workspace = Object.assign(Object.create(SwitchXWorkspace.prototype), {
    config,
    owner: {fetch: async (path) => {
        if (path !== '/zura/studio/switch-x/source') throw Error('Unexpected path: ' + path);
        return meta;
    }}
});
console.log(JSON.stringify(await workspace.buildWideGraph({colab:true})));
"""
        base = dict(method="native", scale=1, source="switch_x_inputs/source.mov",
                    refs=["switch_x_inputs/look.png"], prompt="Bend the light", steps=8)
        meta = dict(width=1280, height=736, sourceWidth=1280, sourceHeight=720,
                    duration=2, frames=48, fps=24, hasAudio=True)
        for mode, steps in (("source", 8), ("upload", 15), ("mute", 40)):
            config = dict(base, steps=steps, audioMode=mode, audioFile="switch_x_inputs/voice.wav")
            completed = subprocess.run(["node", "--input-type=module", "-e", script, json.dumps([config, meta])],
                                       cwd=ROOT, check=True, capture_output=True, text=True)
            graph = json.loads(completed.stdout)
            media = [base["source"], *base["refs"]]
            if mode == "upload":
                media.append(config["audioFile"])
            with self.subTest(mode=mode):
                self.check_archive(graph, media)

    def test_segmented_native_and_masked_routes_with_guides_and_dialogue(self):
        # This contract exercises graph generation and file packing, with the
        # media probe replaced by known dimensions. No frames are decoded.
        with patch.dict(sys.modules, {name: types.ModuleType(name) for name in ("av", "cv2")}):
            routes = importlib.import_module(pkg.__name__ + ".switch_x_routes")
        for method, role in (("native", "keep"), ("masked", "replace"), ("masked", "keep")):
            for steps in (10, 15, 40):
                self.check_segmented(routes, method, steps, role)

    def check_segmented(self, routes, method, steps, role):
        with self.subTest(method=method, steps=steps, role=role):
            config = dict(method=method, steps=steps, source="shot.mov", matte="matte.png", refs=["look.png"],
                          prompt="Change the light", segmented=True, selectedAudio="dialogue.wav",
                          whiteMeans=role, depthGuide=True, pinnedFrames={"look.png": 49},
                          renderTarget="colab", refineSourceFace=(method == "native"))
            with patch.object(routes, "input_path", side_effect=Path), patch.object(
                routes, "source_info", return_value=(1280, 720, 96, Fraction(25))
            ):
                with patch.object(routes, "face_model_path", side_effect=AssertionError("No local model")):
                    graph = routes.build(config)
                    if method == "native":
                        with self.assertRaisesRegex(AssertionError, "No local model"):
                            routes.build({**config, "renderTarget": "local"})
            names = ["shot.mov", "look.png", "dialogue.wav"]
            if method == "masked":
                names.append("matte.png")
                self.assertEqual({item["inputs"]["allow_relight"] for item in graph.values()
                                  if item["class_type"] == "ZuraSwitchXProtectedLatent"}, {role == "keep"})
            self.check_archive(graph, names)


if __name__ == "__main__":
    unittest.main()
