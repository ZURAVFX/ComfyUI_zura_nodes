"""Protect the approved H3 default and the experimental stage hand-off."""
import test_artist_studio as fixtures

s = fixtures.studio


class StudioOpenJutsuTests(fixtures.unittest.TestCase):
    def test_approved_method_remains_default(self):
        c = s.clean_config({"engine": "h3"})
        self.assertEqual(c["h3_character_method"], "control")

    def test_old_settings_migrate_to_ten_steps_without_enhancement_handoff(self):
        c = s.clean_config({"engine": "h3", "h3_character_method": "openjutsu",
                            "resolution": 1920, "delivery_mode": "enhanced1080", "quality": "detailed"})
        self.assertEqual(c["delivery_mode"], "native")
        self.assertEqual(c["h3_steps"], 10)
        self.assertEqual(c["quality"], "fast")
        self.assertFalse(s._needs_h3_reference_stage({"config": c}, {}))

    def test_quality_roundtrips_for_h3_video_workflows(self):
        for workflow, method in (("swap", "openjutsu"), ("swap", "control"), ("viewport", "control"),
                                 ("motion", "control"), ("relight", "control"), ("camera", "control")):
            for saved, expected in ((0, 10), (8, 10), (11, 11), (15, 15), (16, 15), (40, 40)):
                with self.subTest(workflow=workflow, method=method, steps=saved):
                    c = s.clean_config({"engine": "h3", "workflow_mode": workflow,
                                        "h3_character_method": method, "h3_steps": saved})
                    self.assertEqual(c["h3_steps"], expected)
                    self.assertEqual(c["quality"], "detailed" if expected == 40 else "fast")
                    self.assertEqual(s.clean_config(c), c)

    def test_experiment_does_not_leak_into_other_workflows(self):
        c = s.clean_config({"engine": "wan", "h3_character_method": "openjutsu"})
        self.assertEqual(c["h3_character_method"], "control")

    def test_queue_and_history_use_the_saved_quality_without_rebuilding_the_mask(self):
        import asyncio
        import sys
        import types
        from unittest.mock import AsyncMock, Mock, patch

        for steps in (10, 14, 40):
            with self.subTest(steps=steps):
                p = fixtures.SharedEngineTests().project()
                p["config"] = s.clean_config({**p["config"], "engine": "h3", "h3_character_method": "openjutsu"})
                p["approval"] = p["prepared_key"] = s.prep_key(p)
                controller = s.Studio.__new__(s.Studio)
                controller.collect = lambda project: project
                controller.store, controller.start_watcher = Mock(), Mock()
                controller.server_address = "test"
                controller.server = types.SimpleNamespace(number=0, prompt_queue=Mock(),
                    trigger_on_prompt=lambda body: body,
                    node_replace_manager=types.SimpleNamespace(apply_replacements=lambda graph: None))
                execution = types.SimpleNamespace(validate_prompt=AsyncMock(return_value=(True, None, ["809"], {})))
                with patch.dict(sys.modules, {"execution": execution}), patch.object(s, "check_asset"), \
                     patch.object(s, "validate_selection"), patch.object(fixtures.package, "verify_review",
                         return_value=(None, {"clip": {"frames": 72}}), create=True):
                    controller.configure(p, {**p["config"], "h3_steps": steps})
                    asyncio.run(controller.action(p, "h3", {"request_key": "b" * 36}))
                graph = controller.server.prompt_queue.put.call_args.args[0][2]
                self.assertEqual(graph["801"]["inputs"]["steps"], steps)
                self.assertEqual("4" in graph, steps != 40)
                self.assertIn("reviewed_mask", graph)
                self.assertEqual(p["actions"][-1]["h3_steps"], steps)
                self.assertEqual(p["actions"][-1]["h3_preset"], f"openjutsu_{steps}step")
                self.assertEqual(p["actions"][-1]["expected_frames"], 73)

    def test_unknown_methods_are_rejected(self):
        with self.assertRaises(ValueError):
            s.clean_config({"engine": "h3", "h3_character_method": "invented"})

    def test_direct_route_is_character_only_and_background_requires_scene_review(self):
        c = s.clean_config({'engine': 'h3', 'h3_character_method': 'openjutsu', 'openjutsu_direct': True})
        self.assertFalse(c['openjutsu_direct'])
        self.assertFalse(s.h3_viewport_direct({'config': c, 'look_mode': 'build'}))
        self.assertFalse(s.h3_viewport_direct({'config': c, 'look_mode': 'ready'}))
        c = s.clean_config({**c, 'openjutsu_background': 'replace'})
        self.assertEqual(c['edit_area'], 'scene')
        self.assertFalse(c['openjutsu_direct'])
        self.assertFalse(s.h3_viewport_direct({'config': c, 'look_mode': 'build'}))


    def test_mask_action_without_reference_reaches_queue_and_stops_at_review(self):
        import asyncio,types,sys
        from fractions import Fraction
        from unittest.mock import Mock,AsyncMock,patch
        controller=s.Studio.__new__(s.Studio);controller.collect=lambda p:p;controller.store=Mock();controller.start_watcher=Mock();controller.server_address='local'
        queue=Mock();controller.server=types.SimpleNamespace(trigger_on_prompt=lambda value:value,node_replace_manager=types.SimpleNamespace(apply_replacements=lambda graph:None),prompt_queue=queue,number=0)
        config=s.clean_config({'engine':'h3','workflow_mode':'swap','h3_character_method':'openjutsu','duration':17/24,'mask_prompt':'person, red coat'})
        p={'id':'a'*32,'source':{'file':'source.mkv','sha':'source','duration':17/24},'config':config,'character':None,'references':[],'look_mode':'build','phase':'new','actions':[]}
        video=types.SimpleNamespace(streams=types.SimpleNamespace(video=[types.SimpleNamespace(duration=17,time_base=Fraction(1,24))],audio=[]))
        media=Mock();media.__enter__=Mock(return_value=video);media.__exit__=Mock(return_value=False)
        execution=types.SimpleNamespace(validate_prompt=AsyncMock(return_value=(True,None,['20'],{})))
        with patch.object(s,'check_asset',return_value='source.mkv'),patch.object(s.av,'open',return_value=media),patch.dict(sys.modules,{'execution':execution}):
            asyncio.run(controller.action(p,'prepare',{'request_key':'b'*36}))
        queue.put.assert_called_once()
        queued=queue.put.call_args.args[0][2]
        self.assertEqual(queued['20']['class_type'],'GenjSaveReview')
        self.assertEqual(queued['7']['inputs']['text'],'person, red coat')
        self.assertEqual(p['actions'][0]['stage'],'prepare')
        self.assertNotIn('next_stage',p['actions'][0])
        self.assertEqual(p['character'],None)
