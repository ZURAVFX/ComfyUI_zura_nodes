"""The local H3 viewport route follows blockout video plus ordered look refs."""
import importlib
import sys
import types
import unittest
from unittest.mock import patch

import torch

import v2_bootstrap

NAME = "ComfyUI_zura_nodes.artist_studio"
if NAME not in sys.modules:
    package = types.ModuleType(NAME)
    package.__path__ = [str(v2_bootstrap.ROOT / "artist_studio")]
    sys.modules[NAME] = package
package = sys.modules[NAME]
studio = importlib.import_module(NAME + ".studio")
h3 = importlib.import_module(NAME + ".h3")


class Components:
    def __init__(self, count=120, height=36, width=64, fps=24):
        self.images = torch.zeros(count, height, width, 3)
        self.frame_rate = fps


class Video:
    def __init__(self, **kwargs):
        self.components = Components(**kwargs)

    def get_components(self):
        return self.components


class H3ViewportRenderTests(unittest.TestCase):
    def project(self):
        config = studio.clean_config({"workflow_mode": "viewport", "engine": "h3", "duration": 5, "resolution": 1280,
                                      "quality": "fast", "prompt": "Golden-hour anime train scene."})
        references = [
            {"file": f"train-reference-{i}.png", "sha": f"reference-{i}", "role": role}
            for i, role in enumerate(("environment", "character", "character", "environment", "detail"), 1)
        ]
        return {
            "id": "a" * 32,
            "viewport_render": True,
            "source": {"file": "train-blockout.mp4", "sha": "source"},
            "references": references,
            "viewport_references": references,
            "config": config,
        }

    @staticmethod
    def media_container(seconds):
        class Container:
            streams = types.SimpleNamespace(video=[types.SimpleNamespace(
                duration=seconds, time_base=1)])
            duration = seconds * 1_000_000

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False
        return Container()

    def test_custom_steps_reach_viewport_sampler_in_both_modes(self):
        for quality, steps, expected in (("fast", 8, 10), ("fast", 12, 12), ("detailed", 16, 15), ("detailed", 40, 40)):
            project = self.project()
            project["config"] = studio.clean_config({**project["config"], "quality": quality, "h3_steps": steps})
            with patch.object(studio, "assert_approved"), patch.object(studio, "check_asset"), \
                    patch("av.open", return_value=self.media_container(15)):
                graph = h3.build_h3_graph(project, use_cache=False)
            self.assertEqual(graph["h3_schedule"]["inputs"]["steps"], expected)
            self.assertEqual(graph["h3_model"]["inputs"]["unet_name"], h3.H3_REF2VA)
            self.assertEqual("turbo" in graph, expected != 40)
            self.assertNotIn("h3_sparse", graph)
            if expected != 40:
                self.assertEqual(graph["turbo"]["inputs"]["lora_name"], h3.H3_TURBO)
            self.assertEqual(graph["h3_schedule"]["inputs"]["model"],graph["h3_guider"]["inputs"]["model"])
            self.assertEqual(graph["h3_references"]["inputs"]["ref_image_size"], "match")

    def test_staged_camera_guidance_can_use_a_footage_opening(self):
        project=self.project()
        project['config']['h3_viewport_guide']='clay'
        project['look_mode']='build'
        project.pop('starting_asset',None)
        project['viewport_footage']={'file':'scene.mp4','duration':5}
        project['viewport_references']=[]
        with patch.object(studio, 'assert_approved'), patch.object(studio, 'check_asset'), patch('av.open',return_value=self.media_container(5)):
            graph=h3.build_h3_viewport_graph(project)
        refs=graph['h3_references']['inputs']
        self.assertEqual(refs['ref_videos.ref_video_0'],['h3_original_frames',0])
        self.assertNotIn('ref_videos.ref_video_1',refs)
        self.assertEqual(refs['ref_images.ref_image_0'],['h3_footage_opening',0])
        self.assertEqual(graph['h3_viewport_control']['inputs']['control_video'],['h3_viewport_data',0])
        self.assertEqual(graph['h3_footage_start']['inputs']['video'],['h3_original_footage',0])
        self.assertLess(graph['h3_footage_start']['inputs']['duration'],1)
        self.assertEqual(graph['h3_footage_opening']['inputs']['images'],['h3_footage_start_frames',0])
        self.assertEqual(graph['h3_footage_start_frames']['inputs']['video'],['h3_footage_start',0])
        self.assertEqual(graph['h3_footage_anchor']['inputs']['frame_idx'],0)
        self.assertEqual(graph['h3_footage_anchor']['inputs']['image'],['h3_footage_opening',0])

    def test_union_viewport_guides_use_motion_control_and_keep_look_references(self):
        for guide, description in (("clay", "clay viewport render"), ("depth", "Blender depth pass")):
            with self.subTest(guide=guide):
                project = self.project()
                project["config"] = studio.clean_config({**project["config"], "h3_viewport_guide": guide, "resolution": 768})
                project["viewport_footage"] = {"file": "performance.mp4", "duration": 5, "has_audio": True}
                with patch.object(studio, "assert_approved"), patch.object(studio, "check_asset"), \
                        patch("av.open", return_value=self.media_container(5)):
                    graph = h3.build_h3_graph(project, use_cache=False)
                self.assertEqual(graph["h3_viewport_clip"]["inputs"]["long_edge"], 768)
                control = graph["h3_viewport_control"]
                self.assertEqual(control["class_type"], "MiniMaxH3FunControlNetApply")
                self.assertEqual(control["inputs"]["control_video"], ["h3_viewport_data", 0])
                self.assertTrue(graph["h3_viewport_data"]["inputs"]["control_only"])
                self.assertEqual(graph["h3_viewport_union"]["inputs"]["name"], h3.H3_MODELS["h3_control"][1])
                for consumer in ("h3_schedule", "h3_guider"):
                    self.assertEqual(graph[consumer]["inputs"]["model"], ["h3_viewport_control", 0])
                inputs = graph["h3_references"]["inputs"]
                self.assertIn(description, inputs["prompt"])
                self.assertEqual(inputs["ref_videos.ref_video_0"], ["h3_original_frames", 0])
                self.assertNotIn("ref_videos.ref_video_1", inputs)
                self.assertEqual(inputs["ref_images.ref_image_0"], ["h3_viewport_image_1", 0])

        guide = Video(count=67)
        frames, _, _, padded, real, *_ = h3.GenjH3ViewportFrameData().prepare(guide, control_only=True)
        self.assertEqual((len(frames), padded, real), (73, 73, 67))
        self.assertTrue(torch.equal(frames[66], frames[-1]))
        self.assertEqual(studio.clean_config({})["h3_viewport_guide"], "reference")

    def test_depth_only_changes_camera_guidance_for_available_appearance_inputs(self):
        for use_images, use_footage in ((True, False), (False, True), (True, True)):
            with self.subTest(images=use_images, footage=use_footage):
                project = self.project()
                project["config"] = studio.clean_config({
                    **project["config"], "h3_viewport_guide": "depth",
                    "h3_viewport_recipe": "footage",  # Old saved config must stay editable.
                    "h3_viewport_direct": True, "length_mode": "original",
                })
                if not use_images:
                    project.update(references=[], viewport_references=[])
                if use_footage:
                    project["viewport_footage"] = {"file": "performance.mp4", "duration": 176 / 24}
                with patch.object(studio, "check_asset"), \
                        patch("av.open", return_value=self.media_container(7.3330078125)):
                    graph = h3.build_h3_graph(project, use_cache=False)
                inputs = graph["h3_references"]["inputs"]
                self.assertEqual("ref_images.ref_image_0" in inputs, use_images)
                self.assertEqual("ref_videos.ref_video_0" in inputs, use_footage)
                self.assertNotIn("ref_videos.ref_video_1", inputs)
                self.assertEqual(graph["h3_viewport_control"]["inputs"]["strength"],
                                 1.10 if not use_images else 0.85)
                self.assertEqual(any(node["class_type"] == "MiniMaxH3AddGuide" for node in graph.values()), False)
                if use_footage:
                    self.assertAlmostEqual(graph["h3_original_clip"]["inputs"]["duration_seconds"], 176 / 24)

    def test_step_defaults_and_validation(self):
        self.assertEqual(h3.h3_steps(), 10)
        for bad in (True, 3, 81, 12.5, "bad"):
            with self.subTest(value=bad), self.assertRaises(ValueError):
                studio.clean_config({"h3_steps": bad})
        for good in (4, 12, 80):
            self.assertEqual(studio.clean_config({"h3_steps": good})["h3_steps"], good)

    def test_viewport_frame_data_enforces_local_h3_frame_contract(self):
        data = h3.GenjH3ViewportFrameData()
        frames, width, height, length, real, crop_x, crop_y, crop_width, crop_height = data.prepare(Video())
        self.assertEqual(tuple(frames.shape), (124, 64, 64, 3))
        self.assertEqual((width, height, length, real), (64, 64, 124, 120))
        self.assertEqual((crop_x, crop_y, crop_width, crop_height), (0, 14, 64, 36))
        for options, message in [
            ({"fps": 30}, "24 fps"),
            ({"count": 3593}, "3592 frames"),
        ]:
            with self.subTest(options=options), self.assertRaisesRegex(ValueError, message):
                data.prepare(Video(**options))

    def test_reference_padding_retains_every_real_frame_and_only_repeats_the_tail(self):
        for count, expected in ((1, 124), (5, 124), (48, 124), (120, 124), (241, 243), (360, 362)):
            with self.subTest(count=count):
                video = Video(count=count, width=32, height=32)
                source = torch.arange(count, dtype=torch.float32)[:, None, None, None].expand(count, 32, 32, 3)
                video.components.images = source
                frames, width, height, length, real, *crop = h3.GenjH3ViewportFrameData().prepare(video)
                self.assertEqual((len(frames), length, real), (expected, expected, count))
                self.assertTrue(torch.equal(frames[:count], source))
                self.assertTrue(torch.equal(frames[count:], source[-1:].expand(expected - count, -1, -1, -1)))
                self.assertEqual((width, height, *crop), (32, 32, 0, 0, 32, 32))
                # The installed reference encoder floors to this grid. Padding
                # prevents it silently dropping the last real source frames.
                native_count = len(frames)
                while native_count % 17 != 5:
                    native_count -= 1
                self.assertGreaterEqual(native_count, count)

    def test_graph_uses_one_source_video_and_ordered_look_reference_roles(self):
        project = self.project()
        with patch.object(studio, "assert_approved"), \
                patch.object(studio, "check_asset") as check, \
                patch("av.open", return_value=self.media_container(15)):
            graph = h3.build_h3_graph(project, use_cache=False)

        self.assertEqual(check.call_count, 6)
        self.assertEqual(graph["h3_viewport_source"]["class_type"], "LoadVideo")
        self.assertEqual(graph["h3_viewport_clip"]["inputs"]["video"], ["h3_viewport_source", 0])
        refs = graph["h3_references"]
        self.assertEqual(refs["class_type"], "MiniMaxH3ReferenceToVideo")
        inputs = refs["inputs"]
        self.assertEqual(inputs["ref_videos.ref_video_0"], ["h3_viewport_data", 0])
        self.assertEqual(graph["h3_viewport_data"]["inputs"]["video"], ["h3_viewport_clip", 0])
        self.assertEqual(inputs["ref_images.ref_image_0"], ["h3_viewport_image_1", 0])
        self.assertEqual(inputs["ref_images.ref_image_4"], ["h3_viewport_image_5", 0])
        self.assertIn("<Video 1> is the grey 3D viewport/blockout", inputs["prompt"])
        self.assertIn("<Picture 1> is the environment and scene design", inputs["prompt"])
        self.assertIn("<Picture 2> is the character appearance and identity", inputs["prompt"])
        self.assertIn("<Picture 3> is the character appearance and identity", inputs["prompt"])
        self.assertIn("<Picture 4> is the environment and scene design", inputs["prompt"])
        self.assertIn("<Picture 5> is a close-up detail to reproduce accurately", inputs["prompt"])
        self.assertIn("Golden-hour anime train scene.", inputs["prompt"])
        self.assertEqual(graph["h3_schedule"]["inputs"]["steps"], 10)
        self.assertEqual(graph["turbo"]["inputs"]["lora_name"], h3.H3_TURBO)
        self.assertNotIn("h3_sparse", graph)
        self.assertEqual(graph["h3_sampler"]["inputs"]["sampler_name"], "euler")
        self.assertNotIn("GenjLoadReviewedShot", [node["class_type"] for node in graph.values()])
        self.assertNotIn("MinimaxHailuo03ReferenceNode", [node["class_type"] for node in graph.values()])
        self.assertEqual(graph["h3_export"]["inputs"]["clip_details"], ["h3_viewport_clip", 1])
        self.assertEqual(graph["h3_crop"]["inputs"]["width"], ["h3_viewport_data", 7])
        self.assertEqual(graph["h3_crop"]["inputs"]["height"], ["h3_viewport_data", 8])

    def test_full_source_over_five_seconds_is_preserved(self):
        project = self.project()
        project["config"]["length_mode"] = "original"
        with patch.object(studio, "assert_approved"), patch.object(studio, "check_asset"), \
                patch("av.open", return_value=self.media_container(15)):
            graph = h3.build_h3_graph(project, use_cache=False)
        self.assertTrue(graph["h3_viewport_clip"]["inputs"]["use_original_length"])
        self.assertEqual(graph["h3_export"]["inputs"]["target_frames"], ["h3_viewport_data", 4])
        self.assertEqual(graph["h3_video"]["inputs"]["images"], ["h3_crop", 0])
        self.assertNotIn("h3_hold_output", graph)

    def test_paired_viewport_delivers_footage_audio_without_conditioning_on_it(self):
        project = self.project()
        project["viewport_footage"] = {"file": "performance.mp4", "duration": 5, "has_audio": True}
        with patch.object(studio, "assert_approved"), patch.object(studio, "check_asset"), \
                patch("av.open", return_value=self.media_container(15)):
            graph = h3.build_h3_graph(project, use_cache=False)
            project["audio"] = {"file": "new-audio.wav"}
            explicit_audio_graph = h3.build_h3_graph(project, use_cache=False)

        self.assertEqual(graph["h3_original_audio"]["inputs"]["audio"], "performance.mp4")
        self.assertEqual(graph["h3_export"]["inputs"]["clip_details"], ["h3_original_soundtrack", 1])
        self.assertNotIn("ref_audios.ref_audio_0", graph["h3_references"]["inputs"])
        self.assertNotIn("h3_original_audio", explicit_audio_graph)
        self.assertEqual(explicit_audio_graph["h3_export"]["inputs"]["clip_details"], ["h3_viewport_clip", 1])

    def test_still_only_graph_generates_audio_without_review_or_video(self):
        project = self.project()
        project["source"].update(asset_kind="image", file="layout.png")
        project["viewport_references"] = []
        project["config"].update(duration=2.25, viewport_audio="generate")
        image = types.SimpleNamespace(size=(1920, 1080))
        with patch.object(studio, "check_asset"), patch("PIL.Image.open") as open_image, \
                patch("av.open", side_effect=AssertionError("Still shots must not open a video")):
            open_image.return_value.__enter__.return_value = image
            graph, stage = studio.editable_graph(project)
        self.assertEqual(stage, "h3")
        self.assertNotIn("h3_viewport_clip", graph)
        working = graph["h3_layout_working"]["inputs"]
        self.assertEqual(working["image"], ["h3_viewport_image_1", 0])
        self.assertEqual((working["width"], working["height"], working["crop"]), (1280, 736, "disabled"))
        self.assertEqual(graph["h3_references"]["inputs"]["ref_images.ref_image_0"], ["h3_layout_working", 0])
        restore = graph["h3_layout_restore"]["inputs"]
        self.assertEqual((restore["width"], restore["height"], restore["crop"]), (1280, 720, "disabled"))
        self.assertEqual(restore["image"], ["h3_trim", 0])
        self.assertEqual(graph["h3_video"]["inputs"]["images"], ["h3_layout_restore", 0])
        self.assertEqual(graph["h3_trim"]["inputs"]["num_frames"], 54)
        self.assertEqual(graph["h3_video"]["inputs"]["audio"], ["h3_generated_audio", 0])
        self.assertEqual(graph["h3_export"]["class_type"], "ZuraSaveProRes4444")

    def test_selects_soundtrack_without_using_it_as_a_performance_guide(self):
        project = self.project()
        project["source"]["has_audio"] = True
        project["viewport_footage"] = {"file": "performance.mp4", "duration": 10, "has_audio": True}
        project["audio"] = {"file": "soundtrack.wav"}
        project["config"].update(start=1.0, audio_start=0.5)
        with patch.object(studio, "assert_approved"), patch.object(studio, "check_asset"), \
                patch("av.open", return_value=self.media_container(15)):
            for mode, filename, offset in (("viewport", "train-blockout.mp4", 1.0),
                                           ("footage", "performance.mp4", 0),
                                           ("reference", "soundtrack.wav", 0.5)):
                with self.subTest(mode=mode):
                    project["config"]["viewport_audio"] = mode
                    graph = h3.build_h3_graph(project, use_cache=False)
                    self.assertEqual(graph["h3_selected_audio"]["inputs"]["audio"], filename)
                    self.assertNotIn("ref_audios.ref_audio_0", graph["h3_references"]["inputs"])
                    self.assertEqual(graph["h3_video"]["inputs"]["audio"],
                                     ["h3_audio_window" if offset else "h3_selected_audio", 0])
                    if offset:
                        self.assertEqual(graph["h3_audio_window"]["inputs"]["start_index"], offset)

    def test_legacy_mode_without_viewport_flag_still_uses_reviewed_shot(self):
        project = self.project()
        project.pop("viewport_render")
        project.pop("viewport_references")
        project.update({
            "character": {"file": "character.png", "sha": "character"},
            "opening_input": {"file": "opening.png", "sha": "opening"},
            "opening_key": "opening", "opening_approval": "opening",
            "review": "shot_" + "b" * 16,
        })
        package.verify_review = lambda _: (None, {"clip": {"frames": 120}})
        with patch.object(studio, "assert_approved"), patch.object(studio, "check_asset"), \
                patch.object(h3, "cache_key", return_value="c" * 64), \
                patch.object(h3, "cache_valid", return_value=False):
            graph = h3.build_h3_graph(project, use_cache=False)
        self.assertIn("h3_shot", graph)
        self.assertNotIn("h3_viewport_source", graph)
        self.assertNotIn("h3_viewport_control", graph)

    def test_explicit_graph_view_exports_direct_h3_route_without_reviewed_shot_rewiring(self):
        project = self.project()
        project["approval"] = studio.prep_key(project)
        with patch.object(studio, "assert_approved"), patch.object(studio, "check_asset"), \
                patch("av.open", return_value=self.media_container(15)):
            graph, stage = studio.editable_graph(project, "h3")
        self.assertEqual(stage, "h3")
        self.assertIn("h3_viewport_source", graph)
        self.assertNotIn("zura_audio_selection", graph)
        self.assertNotIn("GenjLoadReviewedShot", [node["class_type"] for node in graph.values()])

    def test_viewport_action_skips_legacy_h3_reference_cache_handoff(self):
        project = self.project()
        self.assertFalse(studio._needs_h3_reference_stage(project, {"h3_export": {}}))

        project["config"]["workflow_mode"] = "motion"
        project["config"]["viewport_render"] = False
        project.pop("viewport_render")
        self.assertTrue(studio._needs_h3_reference_stage(project, {"h3_export": {}}))
        self.assertFalse(studio._needs_h3_reference_stage(project, {"h3_cached": {}}))

    def test_finished_scene_image_is_first_direct_h3_reference(self):
        project = self.project()
        project["look_mode"] = "ready"
        project["starting_asset"] = {"file": "finished-scene.png", "sha": "starting-frame"}
        routed = studio._viewport_project(project)
        self.assertEqual(routed["viewport_references"][0]["file"], "finished-scene.png")
        self.assertEqual(routed["viewport_references"][0]["viewport_role"], "starting_frame")
        with patch.object(studio, "assert_approved"), patch.object(studio, "check_asset"), \
                patch("av.open", return_value=self.media_container(15)):
            graph = h3.build_h3_graph(routed, use_cache=False)
        self.assertEqual(graph["h3_viewport_image_1"]["inputs"]["image"], "finished-scene.png")
        self.assertIn("finished scene image supplied by the artist", graph["h3_references"]["inputs"]["prompt"])


if __name__ == "__main__":
    unittest.main()
