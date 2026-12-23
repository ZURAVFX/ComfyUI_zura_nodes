"""Optional OpenJutsu recipe validation without models or a GPU."""
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("openjutsu", Path(__file__).parents[1] / "artist_studio" / "openjutsu.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class OpenJutsuTests(unittest.TestCase):
    def project(self):
        return {"id": "test123", "source": {"file": "source.mp4", "duration": 10},
                "character": {"file": "character.png"}, "references": [{"file": "character.png"}],
                "config": {"engine": "h3", "workflow_mode": "swap", "duration": 5,
                           "start": 3, "seed": 42, "openjutsu_resolution": "480"}}

    def test_no_anchor_has_no_dangling_inputs_and_keeps_native_mask(self):
        p = self.project()
        checked = []
        graph = module.build_graph(p, checked.append)
        self.assertEqual(checked, [p["source"], p["character"]])
        self.assertEqual(graph["31"]["inputs"]["resolution"], "480")
        self.assertEqual(graph["4"]["class_type"], "LoraLoaderModelOnly")
        self.assertEqual(graph["4"]["inputs"], {"model": ["3", 0], "strength_model": 1.0,
                         "lora_name": "minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors"})
        self.assertEqual(graph["850"]["inputs"]["model"], ["4", 0])
        self.assertEqual(graph["801"]["inputs"]["sampler_name"], "euler")
        self.assertEqual(graph["1"]["inputs"]["unet_name"], "minimax_h3_ref2va_pruned_int8_convrot.safetensors")
        self.assertFalse(any(n["class_type"] == "BlockSparseAttention" for n in graph.values()))
        self.assertFalse(graph["803"]["inputs"]["use_anchor"])
        self.assertTrue(graph["803"]["inputs"]["use_mask"])
        self.assertNotIn("anchor", graph["803"]["inputs"])
        self.assertEqual(graph["trim"]["class_type"], "GenjSelectClip")
        self.assertEqual(graph["trim"]["inputs"]["start_seconds"], 3)
        self.assertEqual(graph["hold_output"]["inputs"], {"images": ["807", 0], "stride": 17, "remainder": 5})
        self.assertEqual(graph["808"]["inputs"]["images"], ["hold_output", 0])
        self.assertEqual(graph["808"]["inputs"]["audio"], ["hold_audio", 0])
        self.assertEqual(graph["trim"]["inputs"]["duration_seconds"], 5)
        self.assertEqual(graph["31"]["inputs"]["video"], ["trim", 0])
        self.assertEqual(graph["803"]["inputs"]["source_video"], ["trim", 0])
        for node in graph.values():
            for value in node["inputs"].values():
                if isinstance(value, list) and len(value) == 2:
                    self.assertIn(value[0], graph)

    def test_appearance_stays_with_the_casting_photo_and_artist_direction(self):
        for background in ("keep", "replace"):
            with self.subTest(background=background):
                project = self.project()
                direction = "Keep the blue linen shirt and the actor's slight smile."
                project["config"].update(openjutsu_background=background, prompt=direction)
                if background == "replace":
                    project["opening_input"] = {"file": "approved.png"}
                prompt = module.build_graph(project)["801"]["inputs"]["prompt"]
                self.assertIn("face, hair, body and clothing visible in <Picture 1>", prompt)
                self.assertIn("throughout the shot", prompt)
                self.assertNotIn("headwear", prompt)
                self.assertIn("Preserve the source background" if background == "keep"
                              else "<Picture 2> is the approved complete scene", prompt)
                self.assertTrue(prompt.endswith(direction))

    def test_existing_starting_frame_is_used_without_paid_api(self):
        p = self.project()
        p["opening_input"] = {"file": "approved.png"}
        g = module.build_graph(p)
        self.assertTrue(g["803"]["inputs"]["use_anchor"])
        self.assertEqual(g["anchor_image"]["inputs"]["image"], "approved.png")
        self.assertEqual(g["801"]["inputs"]["steps"], 10)
        self.assertFalse(any("API" in n["class_type"] for n in g.values()))

    def test_quality_survives_review_and_full_sampling_only_removes_turbo(self):
        for saved, expected in ((0, 10), (8, 10), (12, 12), (15, 15), (40, 40)):
            with self.subTest(steps=saved):
                project = self.project()
                project["config"]["h3_steps"] = saved
                project.update(review="approved", approval="mask", prepared_key="mask")
                graph = module.build_graph(project)
                self.assertEqual(graph["801"]["inputs"]["steps"], expected)
                self.assertEqual(graph["850"]["inputs"]["model"], ["3" if expected == 40 else "4", 0])
                self.assertEqual(graph["850"]["inputs"]["lora_name"], "h3_character_swap_v1.5.safetensors")
                self.assertEqual("4" in graph, expected != 40)
                self.assertEqual(graph["110"]["inputs"]["masks"], ["reviewed_mask", 0])
                files = {f["filename"] for f in module.installed_readiness({}, saved)["model_files"]}
                self.assertIn("h3_character_swap_v1.5.safetensors", files)
                self.assertEqual(any("turbo" in f for f in files), expected != 40)

    def test_unsupported_tasks_are_rejected(self):
        for key, value in (("duration", 6), ("scope", "head"), ("performer", 2),
                           ("audio_id", "track"), ("remove_text", True), ("engine", "wan"),
                           ("openjutsu_resolution", "1080"), ("start", float("nan")),
                           ("finished_frame_position", "last"), ("subject_mode", "objects"), ("mask_method", "points")):
            p = self.project()
            p["config"][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                module.build_graph(p)

    def test_source_end_cannot_silently_shorten_the_selection(self):
        p=self.project();p['source']['duration']=3.24;p['config'].update(start=0,duration=3.25)
        with self.assertRaisesRegex(ValueError, 'shorter range'):
            module.build_graph(p)
        p['config']['duration']=77/24
        self.assertEqual(module.build_graph(p)['trim']['inputs']['duration_seconds'],77/24)

    def test_background_replacement_uses_native_unmasked_branch_and_scene_anchor(self):
        p = self.project()
        p['config']['openjutsu_background'] = 'replace'
        with self.assertRaisesRegex(ValueError, 'starting frame'):
            module.build_graph(p)
        p['opening_input'] = {'file': 'new_scene.png'}
        g = module.build_graph(p)
        self.assertFalse(g['803']['inputs']['use_mask'])
        self.assertTrue(g['803']['inputs']['use_anchor'])
        self.assertNotIn('body_mask', g['803']['inputs'])
        self.assertFalse(any('SAM3' in n['class_type'] for n in g.values()))
        self.assertIn('<Picture 2>', g['801']['inputs']['prompt'])
        for node in g.values():
            for value in node['inputs'].values():
                if isinstance(value, list) and len(value) == 2:
                    self.assertIn(value[0], g)

    def test_remembered_direct_flag_cannot_skip_reviewed_starting_frame(self):
        p = self.project()
        p['config']['openjutsu_direct'] = True
        p['opening_input'] = {'file': 'reviewed_generation.png'}
        g = module.build_graph(p)
        self.assertTrue(g['803']['inputs']['use_anchor'])
        self.assertTrue(g['803']['inputs']['use_mask'])

    def test_uploaded_frame_is_honoured_even_if_direct_flag_was_remembered(self):
        p = self.project()
        p['look_mode'] = 'ready'
        p['config']['openjutsu_direct'] = True
        p['opening_input'] = {'file': 'uploaded.png'}
        g = module.build_graph(p)
        self.assertTrue(g['803']['inputs']['use_anchor'])
        self.assertEqual(g['anchor_image']['inputs']['image'], 'uploaded.png')

    def test_finished_starting_image_is_the_character_when_reference_list_is_empty(self):
        p = self.project()
        p['look_mode'] = 'ready'
        p['references'] = []
        p['character'] = {'file': 'finished.png'}
        p['opening_input'] = {'file': 'finished.png'}
        g = module.build_graph(p)
        self.assertTrue(g['803']['inputs']['use_anchor'])
        self.assertEqual(g['anchor_image']['inputs']['image'], 'finished.png')

    def test_dependency_diagnostic_identifies_optional_nodes(self):
        g = module.build_graph(self.project())
        r = module.readiness(g, {})
        self.assertFalse(r["ready"])
        self.assertIn("H3CharacterSwapController", r["missing"])
        installed = module.installed_readiness({})
        self.assertIn("GenjSelectClip", installed["missing_nodes"])
        self.assertNotIn("Video Slice", installed["missing_nodes"])

    def test_preflight_only_demands_768p_turbo_when_selected(self):
        turbo = "minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors"
        for saved in (10, 40):
            project = self.project()
            project["config"]["h3_steps"] = saved
            graph = module.build_graph(project)
            info = {node["class_type"]: {} for node in graph.values()}
            info["LoraLoaderModelOnly"] = {"input": {"required": {"lora_name": ("COMBO", {
                "options": ["h3_character_swap_v1.5.safetensors", turbo.replace("_768p", "")]})}}}
            status = module.readiness(graph, info)
            self.assertEqual(status["missing"], [] if saved == 40 else [turbo])


if __name__ == "__main__":
    unittest.main()
