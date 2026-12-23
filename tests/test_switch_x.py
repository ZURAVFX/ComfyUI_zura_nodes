"""The Studio route conditions one native H3 generation and exports its decode."""

from fractions import Fraction
import importlib
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch

package = types.ModuleType("zura_switch_tests")
package.__path__ = [str(Path(__file__).resolve().parents[1] / "artist_studio")]
sys.modules[package.__name__] = package
routes = importlib.import_module(package.__name__ + ".switch_x_routes")
quality = importlib.import_module(package.__name__ + ".h3_quality")


class OneGeneration(unittest.TestCase):
    def test_native_segment_delivery_restores_only_the_selected_scale(self):
        config = {"source": "shot.mov", "method": "native", "segmented": True, "refs": [],
                  "prompt": "Change the sky", "fasterSegments": False, "scale": 1}
        with (patch.object(routes, "input_path", side_effect=Path),
              patch.object(routes, "source_info", return_value=(686, 294, 48, Fraction(24)))):
            full = routes.build(config)
            reduced = routes.build({**config, "scale": .5, "selectedAudio": "speech.wav"})
        for graph, model, output in ((full, (704, 320), (686, 294)),
                                     (reduced, (352, 160), (344, 148))):
            self.assertEqual(tuple(graph["scene"]["inputs"][s] for s in ("width", "height")), model)
            self.assertEqual(tuple(graph["restore_size"]["inputs"][s] for s in ("width", "height")), output)
            self.assertEqual(graph["restore_size"]["inputs"]["crop"], "disabled")
            self.assertEqual(graph["finish"]["inputs"]["images"], ["restore_size", 0])
            self.assertTrue(graph["finish"]["inputs"]["generated_canvas"])
        self.assertEqual(reduced["finish"]["inputs"]["audio_file"], "speech.wav")

    def graph(self, count=359, **options):
        cfg = dict(
            source="shot.mov", matte="keep.mov", refs=["car.png"], prompt="Match <Picture 1>."
        )
        cfg.update(options)
        with (
            patch.object(routes, "input_path", side_effect=Path),
            patch.object(
                routes, "source_info", return_value=(1280, 720, count, Fraction(24000, 1001))
            ),
        ):
            return routes.build(cfg)

    def test_quality_applies_once_to_all_regions_and_windows(self):
        for method, segmented in (("masked", False), ("masked", True), ("native", True), ("environment", True)):
            for steps, expected in ((8, 10), ("13", 13), (15, 15), (40, 40)):
                with self.subTest(method=method, segmented=segmented, steps=steps):
                    graph = self.graph(97, method=method, refs=[], segmented=segmented, steps=steps)
                    self.assertEqual(graph["model"]["inputs"]["unet_name"], quality.H3_REF2VA)
                    self.assertEqual(graph["schedule"]["inputs"]["steps"], expected)
                    self.assertEqual(graph["shift"]["inputs"]["model"], ["attention" if expected == 40 else "turbo", 0])
                    self.assertEqual(graph["schedule"]["inputs"]["model"], ["shift", 0])
                    adapters = [n["inputs"]["lora_name"] for n in graph.values() if n["class_type"] == "LoraLoaderModelOnly"]
                    self.assertEqual(adapters, [] if expected == 40 else [quality.H3_TURBO])
                    self.assertFalse(any(n["class_type"] == "BlockSparseAttention" for n in graph.values()))
                    if method != "masked":
                        self.assertEqual(graph["windowed_model"]["inputs"]["model"], ["shift", 0])

    def test_native_context_names_the_source_once_without_touching_masked_prompts(self):
        direction = "Replace the room with an olive grove."
        prefix = "Match the performance, screen direction, movement timing and camera framing of <Video 1>. "
        for method in ("environment", "native"):
            options = dict(method=method, segmented=True, refs=[])
            graph = self.graph(48, prompt=direction, **options)
            self.assertEqual(graph["scene"]["inputs"]["prompt"], prefix + direction)
            for tagged in (prefix + direction, "Keep <Video 1> still.", "Use <video  1> for motion."):
                graph = self.graph(48, prompt=tagged, **options)
                self.assertEqual(graph["scene"]["inputs"]["prompt"], tagged)
        with patch.object(routes, "active_picture", return_value=None):
            for text in (direction, "Keep <Video 1> still.", ""):
                graph = self.graph(48, method="environment", prompt=text)
                self.assertEqual(graph["scene"]["inputs"]["prompt"].count("<Video 1>"), 1)
                self.assertIn("Animate <Picture 1>", graph["scene"]["inputs"]["prompt"])
        masked = self.graph(48, method="masked", prompt=direction)
        self.assertEqual(masked["scene"]["inputs"]["prompt"], direction)

    def test_environment_main_resolves_its_own_raster_and_uses_only_the_decode(self):
        def media(path):
            if path.suffix == ".png":
                return 900, 1600, 1, Fraction(24)
            return 1920, 1080, 97, Fraction(24)

        config = {"source": "shot.mov", "refs": ["approved.png"], "method": "environment",
                  "mainMegapixels": .6, "fasterSegments": True, "refineSourceFace": True}
        with (patch.object(routes, "input_path", side_effect=Path),
              patch.object(routes, "source_info", side_effect=media),
              patch.object(routes, "active_picture", return_value=None),
              patch.object(routes, "face_model_path") as source_face):
            wide = routes.build(config)
            self.assertEqual(wide, routes.build({**config, "subjectDetail": True, "detailMegapixels": 2}))
            unstabilised = routes.build({**config, "stabiliseFraming": False})
            larger = routes.build({**config, "mainMegapixels": 2.1})
            source_ratio = routes.build({**config, "mainRatio": "source"})
            reference_ratio = routes.build({**config, "mainRatio": "reference"})
        source_face.assert_not_called()
        self.assertEqual((wide["scene"]["inputs"]["width"], wide["scene"]["inputs"]["height"]), (576, 1024))
        self.assertEqual((source_ratio["scene"]["inputs"]["width"], source_ratio["scene"]["inputs"]["height"]), (1024, 576))
        self.assertEqual(reference_ratio["scene"]["inputs"], wide["scene"]["inputs"])
        self.assertEqual((larger["scene"]["inputs"]["width"], larger["scene"]["inputs"]["height"]), (1088, 1920))
        finish = wide["finish"]["inputs"]
        self.assertEqual(finish["images"], ["decode", 0])
        self.assertTrue(finish["generated_canvas"])
        self.assertTrue(finish["stabilise_framing"])
        self.assertFalse(finish["lock_opening_geometry"])
        self.assertFalse(unstabilised["finish"]["inputs"]["stabilise_framing"])
        self.assertFalse(finish["source_resolution"])
        self.assertFalse(finish["refine_source_face"])

    def test_whole_shot_enters_one_native_reference_condition_and_sampler(self):
        for count in (5, 124, 359, 479):
            with self.subTest(count=count):
                g = self.graph(count)
                types = [n["class_type"] for n in g.values()]
                self.assertEqual(types.count("MiniMaxH3ReferenceToVideo"), 1)
                self.assertEqual(types.count("SamplerCustomAdvanced"), 1)
                self.assertEqual(types.count("VAEDecode"), 1)
                self.assertEqual(g["scene"]["inputs"]["ref_videos.ref_video_0"], ["plates", 2])
                self.assertEqual(g["source_latent"]["inputs"]["pixels"], ["plates", 0])
                self.assertEqual(g["structure"]["inputs"]["replace"], ["plates", 1])
                self.assertEqual(g["finish"]["inputs"]["images"], ["decode", 0])
                self.assertEqual(g["finish"]["class_type"], "ZuraSwitchXDeliver")
                self.assertEqual(g["finish"]["inputs"]["keep_matte"], "keep.mov")
                self.assertEqual(g["finish"]["inputs"]["keep_channel"], "luma")
                length = g["scene"]["inputs"]["length"]
                self.assertTrue(count <= length < count + 17 and (length - 5) % 17 == 0)

    def test_contour_lock_is_applied_once_only_for_keep(self):
        for segmented in (False, True):
            for role in ("keep", "replace"):
                graph = self.graph(96, segmented=segmented, whiteMeans=role, maskChannel="alpha")
                uses = [k for k, v in graph.items() if "keep_matte" in v["inputs"]]
                self.assertEqual(uses, ["finish"] if role == "keep" else [])
                if role == "keep":
                    self.assertEqual(graph["finish"]["inputs"]["keep_channel"], "alpha")
        for method in ("native", "environment"):
            finish = self.graph(96, method=method, segmented=True, refs=[])["finish"]["inputs"]
            self.assertNotIn("keep_matte", finish)

    def test_timed_requests_and_pinned_stills_share_the_same_generation(self):
        g = self.graph(
            prompt="0:00 Train dark\n0:02 Switch lights on",
            refs=["car.png", "light.png"],
            pinnedFrames={"light.png": 48},
        )
        self.assertEqual(g["guide"]["inputs"]["conditioning"], ["look_1_pin", 0])
        self.assertEqual(g["look_1_pin"]["inputs"]["frame_idx"], 48)
        self.assertIn("0:02 Switch lights on", g["scene"]["inputs"]["prompt"])
        self.assertEqual(sum(n["class_type"] == "SamplerCustomAdvanced" for n in g.values()), 1)

    def test_source_relative_resolution_keeps_all_masked_inputs_aligned(self):
        for scale in (1, .75, .5, .25):
            g = self.graph(scale=scale, pinnedFrames={"car.png": 0})
            side, width, height = routes.processing_size(1280, 720, {"scale": scale})
            self.assertEqual(side, round(1280 * scale))
            self.assertEqual((width, height), (side, ((round(720 * scale) + 31) // 32) * 32))
            self.assertEqual((g["scene"]["inputs"]["width"], g["scene"]["inputs"]["height"]), (width, height))
            for key in ("plates", "look_0", "finish"):
                self.assertEqual(g[key]["inputs"]["side"], side)
        self.assertEqual(routes.processing_size(1080, 1920, {"scale": .5}), (960, 544, 960))
        self.assertEqual(routes.processing_size(1080, 1920, {"side": 1024}), (1024, 576, 1024))
        with self.assertRaisesRegex(ValueError, "lower processing resolution"):
            routes.processing_size(4096, 4096, {"scale": 1})

    def test_resolution_accepts_one_percent_increments(self):
        self.assertEqual(routes.processing_size(1920, 1080, {"scale": 0.83}), (1594, 1600, 928))
        for invalid in (0.249, 1.01, float("nan")):
            with self.assertRaises(ValueError):
                routes.processing_size(1920, 1080, {"scale": invalid})

    def test_two_second_masked_windows_cover_the_shot_and_anchor_each_boundary(self):
        graph = self.graph(96, method="masked", segmented=True, segmentSeconds=2,
                           selectedAudio="dialogue.wav", pinnedFrames={"car.png": 50})
        for index, expected in enumerate((48, 43, 5), 1):
            segment = f"segment_{index}"
            store = graph[segment + "_store"]["inputs"]
            prefix = 5 if index > 1 else 0
            self.assertEqual((store["discard"], store["count"]), (prefix, expected))
            self.assertLessEqual(graph[segment + "_scene"]["inputs"]["length"], 56)
            if index > 1:
                previous = [f"segment_{index - 1}_store", 1]
                self.assertEqual(graph[segment + "_continuity"]["inputs"]["image"], previous)
                self.assertEqual(store["colour_reference"], previous)
                self.assertEqual(graph[segment + "_sample"]["inputs"]["latent_image"],
                                 [segment + "_lock_prefix", 0])
                self.assertEqual(graph[segment + "_lock_prefix"]["inputs"]["continuity"],
                                 [segment + "_continuity", 0])
        self.assertEqual(graph["segment_2_plates"]["inputs"]["start"], 43)
        self.assertEqual(graph["finish"]["inputs"]["audio_file"], "dialogue.wav")
        self.assertEqual(graph["finish"]["inputs"]["segments"], ["segment_3_store", 0])
        self.assertFalse(graph["finish"]["inputs"]["native"])
        self.assertEqual(sum(n["class_type"] == "UNETLoader" for n in graph.values()), 1)
        self.assertEqual(graph["segment_2_look_0_pin"]["inputs"]["frame_idx"], 7)

    def test_faster_segments_reduces_sampling_and_reference_canvases(self):
        g = self.graph(97, method="masked", segmented=True, segmentSeconds=2, fasterSegments=True)
        self.assertEqual(g["segment_1_scene"]["inputs"]["length"], 39)
        self.assertEqual(g["segment_3_scene"]["inputs"]["length"], 39)
        self.assertEqual(g["segment_1_plates"]["inputs"]["reference_side"], 960)
        self.assertTrue(g["finish"]["inputs"]["source_resolution"])
        self.assertEqual(sum(g[f"segment_{i}_store"]["inputs"]["count"] for i in (1, 2, 3)), 97)
        native = self.graph(97, method="native", segmented=True, segmentSeconds=2, fasterSegments=True,
                            selectedAudio="dialogue.wav")
        self.assertEqual(native["scene"]["inputs"]["length"], 107)
        self.assertEqual(native["plates"]["inputs"]["count"], 97)
        self.assertEqual(native["plates"]["inputs"]["reference_side"], 640)
        self.assertEqual(native["windowed_model"]["inputs"]["context_length"], 39)
        self.assertEqual(native["windowed_model"]["inputs"]["context_overlap"], 22)
        short = self.graph(97, method="native", segmented=True, segmentSeconds=.6)
        self.assertEqual(short["windowed_model"]["inputs"]["context_overlap"], 5)
        self.assertEqual(native["guide"]["inputs"]["model"], ["windowed_model", 0])
        self.assertEqual(native["vocal_guide"]["inputs"]["audio"], ["audio_window", 0])
        self.assertEqual(native["finish"]["inputs"]["audio_file"], "dialogue.wav")
        self.assertTrue(native["finish"]["inputs"]["source_resolution"])
        self.assertEqual(sum(n["class_type"] == "SamplerCustomAdvanced" for n in native.values()), 1)
        self.assertEqual(sum(n["class_type"] == "VAEDecode" for n in native.values()), 1)
        self.assertEqual(routes.processing_size(1920, 1080, {
            "scale": 1, "segmented": True, "fasterSegments": True,
        }), (1280, 1280, 736))
        self.assertEqual(routes.processing_size(1920, 1080, {
            "scale": .49, "segmented": True, "fasterSegments": True,
        }), routes.processing_size(1920, 1080, {"scale": .49}))
        self.assertEqual(routes.processing_size(1920, 1080, {
            "scale": 1, "fasterSegments": True,
        }), (1920, 1920, 1088))

    def test_native_opening_look_anchors_the_first_frame_and_crops_only_the_motion_reference(self):
        with patch.object(routes, "active_picture", return_value=(384, 0, 896, 720)):
            g = self.graph(97, method="native", segmented=True, openingLook=True)
        self.assertTrue(g["finish"]["inputs"]["lock_opening_geometry"])
        self.assertEqual(g["opening_look"]["inputs"]["image"], ["ref_0", 0])
        self.assertEqual(g["opening_anchor"]["inputs"]["frame_idx"], 0)
        self.assertEqual(g["guide"]["inputs"]["conditioning"], ["opening_anchor", 0])
        self.assertEqual(g["plates"]["inputs"]["active_picture"], "384,0,896,720")
        self.assertEqual(g["opening_anchor"]["inputs"]["latent"], ["scene", 1])
        self.assertIn("Animate <Picture 1> as the full-frame shot", g["scene"]["inputs"]["prompt"])

    def test_face_refinement_is_opt_in_and_checks_setup_before_generation(self):
        options = dict(method="native", segmented=True)
        with patch.object(routes, "face_model_path", side_effect=ValueError("Install the face model")) as model:
            default = self.graph(97, **options)["finish"]["inputs"]
            self.assertFalse(default["refine_source_face"])
            self.assertFalse(default["lock_opening_geometry"])
            model.assert_not_called()
            with self.assertRaisesRegex(ValueError, "Install the face model"):
                self.graph(97, refineSourceFace=True, **options)
        with patch.object(routes, "face_model_path", return_value="face.onnx"):
            finish = self.graph(97, refineSourceFace=True, **options)["finish"]["inputs"]
        self.assertTrue(finish["refine_source_face"])

    def test_face_track_follows_motion_without_jumping_to_noisy_landmarks(self):
        import cv2
        import numpy as np

        track = importlib.import_module(package.__name__ + ".switch_x_refinement").FaceTrack()
        rng = np.random.default_rng(15)
        texture = cv2.resize(rng.integers(0, 255, (55, 55), dtype=np.uint8), (220, 220))
        detection = np.float32([[50, 40, 95, 125, 118, 84, 76, 83, 96, 103,
                                 112, 124, 81, 123, .99]])
        detector = types.SimpleNamespace(setInputSize=lambda size: None,
                                         detect=lambda frame: (1, detection))
        for i in range(6):
            shift = np.float32([[1, 0, i * 1.25], [0, 1, i * -.5]])
            frame = cv2.warpAffine(texture, shift, (220, 220))
            self.assertTrue(track.update(detector, cv2.cvtColor(frame, cv2.COLOR_GRAY2RGB)))
            center = np.array([96, 90, 1])
            np.testing.assert_allclose((track.pose @ center)[:2], (shift @ center), atol=1.5)

    def test_opening_geometry_reduces_stretch_and_preserves_a_pan(self):
        import cv2
        import numpy as np

        finishing = importlib.import_module(package.__name__ + ".switch_x_refinement")
        random = np.random.default_rng(88)
        base = cv2.resize(random.integers(0, 65535, (18, 32, 3), dtype=np.uint16),
                          (320, 180), interpolation=cv2.INTER_CUBIC)
        warp = np.float32([[1, 0, 0], [0, 1.024, -2.148]])
        stretched = cv2.warpAffine(base, warp, (320, 180), borderMode=cv2.BORDER_REFLECT_101)
        geometry = finishing.OpeningGeometry()
        self.assertIs(geometry.apply(base), base)
        corrected = geometry.apply(stretched)
        # The outer rows may be interpolated after the inverse warp.
        def error(frame):
            return np.abs(frame[4:-4].astype(np.int32) - base[4:-4]).mean()

        self.assertLess(error(corrected), error(stretched) * .6)
        pan = cv2.warpAffine(base, np.float32([[1, 0, 8], [0, 1, 0]]), (320, 180))
        self.assertIs(geometry.apply(pan), pan)

    def test_environment_framing_corrects_a_small_squash_and_declines_a_camera_move(self):
        import cv2
        import numpy as np

        framing = importlib.import_module(package.__name__ + ".switch_x_framing")
        rng = np.random.default_rng(343)
        plate = cv2.resize(rng.integers(16, 236, (46, 79, 3), dtype=np.uint8),
                           (640, 384), interpolation=cv2.INTER_CUBIC)
        frames = [plate]
        for index in range(1, 14):
            scale = 1 - .012 * index / 13
            transform = np.float32([[1, 0, 0], [0, scale, (1-scale)*191.5 + 2*index/13]])
            frames.append(cv2.warpAffine(plate, transform, (640, 384), borderMode=cv2.BORDER_REFLECT_101))
        warps = framing.framing_warps(iter(frames))
        self.assertIsNotNone(warps)
        self.assertEqual(warps.shape, (len(frames), 2, 3))
        self.assertAlmostEqual(warps[-1, 1, 1] / warps[0, 1, 1], .988, delta=.002)
        fixed_opening = framing.apply_framing_warp(frames[0], warps[0])
        fixed_last = framing.apply_framing_warp(frames[-1], warps[-1])
        difference = np.abs(fixed_last.astype(np.int16) - fixed_opening).mean()
        original = np.abs(frames[-1].astype(np.int16) - frames[0]).mean()
        self.assertLess(difference, original * .4)
        pan = cv2.warpAffine(plate, np.float32([[1, 0, 18], [0, 1, 0]]), (640, 384),
                             borderMode=cv2.BORDER_REFLECT_101)
        self.assertIsNone(framing.framing_warps(iter([plate, frames[1], pan])))
        self.assertIsNone(framing.framing_warps(iter([plate] * 5)))

    def test_colour_offsets_recover_spatial_colour_drift_despite_an_outlier(self):
        import torch

        colour = importlib.import_module(package.__name__ + ".section_colour")
        previous = torch.full((5, 96, 192, 3), 0.5)
        incoming = previous.clone()
        incoming[:, :, :96] += torch.tensor([0.07, 0.03, -0.02])
        incoming[:, :, 96:] += torch.tensor([-0.04, 0.02, 0.08])
        incoming[2] = 0.9
        _, offsets = colour.colour_offsets(previous, incoming)
        torch.testing.assert_close(offsets[:, 2, 0], torch.tensor([-0.07, -0.03, 0.02]))
        torch.testing.assert_close(offsets[:, 2, -1], torch.tensor([0.04, -0.02, -0.08]))

    def test_context_length_changes_the_number_of_passes(self):
        short = self.graph(96, segmented=True, segmentSeconds=1.0)
        long = self.graph(96, segmented=True, segmentSeconds=4.0)
        self.assertGreater(sum(n["class_type"] == "SamplerCustomAdvanced" for n in short.values()), 3)
        self.assertEqual(sum(n["class_type"] == "SamplerCustomAdvanced" for n in long.values()), 1)

    def test_stale_two_pass_settings_cannot_reactivate_another_generation(self):
        g = self.graph(independentEnvironment=True, environmentRefs=["car.png"], cleanFringe=True)
        self.assertFalse(any("environment" in key or "fringe" in key for key in g))
        self.assertEqual(g["structure"]["inputs"]["model"], ["shift", 0])
        self.assertEqual(g["sample"]["inputs"]["guider"], ["guide", 0])
        self.assertEqual(g["guide"]["inputs"]["model"], ["structure", 0])

    def test_reject_mismatched_mask(self):
        with (
            patch.object(routes, "input_path", side_effect=Path),
            patch.object(
                routes,
                "source_info",
                side_effect=[(1280, 720, 96, Fraction(24)), (1280, 720, 90, Fraction(24))],
            ),
        ):
            with self.assertRaisesRegex(ValueError, "frame count"):
                routes.build(dict(source="s.mov", matte="m.mov"))

    def test_character_replacement_lock_and_margin_follow_matte_polarity(self):
        keep=self.graph(whiteMeans="keep",replacementMargin=18)
        self.assertEqual(keep["protected_latent"]["class_type"],"ZuraSwitchXProtectedLatent")
        self.assertTrue(keep["protected_latent"]["inputs"]["allow_relight"])
        self.assertNotIn("edit_margin",keep)
        self.assertNotIn("neutralize_replacement",keep["plates"]["inputs"])
        for margin in (0,8):
            edit=self.graph(whiteMeans="replace",replacementMargin=margin)
            self.assertTrue(edit["plates"]["inputs"]["neutralize_replacement"])
            mask=["edit_margin",0] if margin else ["plates",1]
            self.assertFalse(edit["protected_latent"]["inputs"]["allow_relight"])
            for node,key in [("edit_region","mask"),("structure","replace"),("protected_latent","replace")]:
                self.assertEqual(edit[node]["inputs"][key],mask)
            self.assertEqual(edit["sample"]["inputs"]["latent_image"],["protected_latent",0])
        with self.assertRaises(ValueError):
            self.graph(whiteMeans="replace",replacementMargin=-1)

    def test_selection_accepts_luminance_or_embedded_alpha(self):
        import av
        import numpy as np
        media=importlib.import_module(package.__name__+".switch_x_media")
        selection=importlib.import_module(package.__name__+".character_mask")
        rgba=np.zeros((8,8,4),np.uint8);rgba[:,:,:3]=255;rgba[:,:4,3]=255
        frame=av.VideoFrame.from_ndarray(rgba,format="rgba")
        alpha=media.alpha_image(frame,"alpha")
        self.assertTrue(np.all(alpha[:,:4]>.99) and np.all(alpha[:,4:]==0))
        self.assertTrue(np.all(media.alpha_image(frame,"luma")>.99))
        np.testing.assert_array_equal(selection.editable_mask(alpha,"keep"),1-alpha)
        np.testing.assert_array_equal(selection.editable_mask(alpha,"replace"),alpha)
        with self.assertRaisesRegex(ValueError,"embedded alpha"):
            media.alpha_image(av.VideoFrame.from_ndarray(rgba[:,:,:3].copy(),format="rgb24"),"alpha")

    def test_replacement_guidance_removes_selected_chroma_only(self):
        import numpy as np
        media = importlib.import_module(package.__name__ + ".switch_x_media")
        image = np.full((1, 3, 3), [.08, .62, .48], dtype=np.float32)
        weights = np.array([[0, .5, 1]], dtype=np.float32)
        guide = media.neutral_replacement_guide(image, weights)
        np.testing.assert_array_equal(guide[0, 0], image[0, 0])
        np.testing.assert_allclose(guide[0, 2], [guide[0, 2, 0]] * 3, atol=1e-6)
        np.testing.assert_allclose(guide[0, 1], (image[0, 1] + guide[0, 2]) / 2, atol=1e-6)
        luma = np.array([.2126, .7152, .0722], dtype=np.float32)
        np.testing.assert_allclose(guide @ luma, image @ luma, atol=1e-6)


if __name__ == "__main__":
    unittest.main()
