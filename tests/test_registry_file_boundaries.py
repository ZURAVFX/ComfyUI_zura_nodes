"""File-ownership checks for the public runtime, without native decoders."""
import asyncio
import importlib.util
import json
import sys
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import audio_stems

spec = importlib.util.spec_from_file_location("zura_media_access_test", ROOT / "paintout" / "media_access.py")
media = importlib.util.module_from_spec(spec)
spec.loader.exec_module(media)


class FileBoundaries(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.input = self.root / "input"
        self.output = self.root / "output"
        self.temp = self.root / "temp"
        self.models = self.root / "models"
        self.external = self.root / "external"
        for folder in (self.input, self.output, self.temp, self.models, self.external):
            folder.mkdir()
        self.folders = types.SimpleNamespace(
            get_input_directory=lambda: str(self.input),
            get_output_directory=lambda: str(self.output),
            get_temp_directory=lambda: str(self.temp),
            models_dir=str(self.models),
        )
        p = patch.dict(sys.modules, folder_paths=self.folders)
        p.start()
        self.addCleanup(p.stop)
        media._SELECTIONS.clear()
        self.addCleanup(media._SELECTIONS.clear)

    def test_imported_media_resolves_and_unselected_files_do_not(self):
        local = self.input / "shot.mp4"
        local.touch()
        external = self.external / "approved.mp4"
        external.touch()
        other = self.external / "other.mp4"
        other.touch()
        self.assertEqual(media.resolve_media("shot.mp4", allow_relative=True), local)
        with self.assertRaisesRegex(ValueError, "local file picker"):
            media.resolve_media(external)
        self.assertEqual(media.grant_native_selection(external), external)
        self.assertEqual(media.resolve_media(external), external)
        with self.assertRaisesRegex(ValueError, "local file picker"):
            media.resolve_media(other)

    def test_selected_sequence_allows_its_own_frames_only(self):
        seq = self.external / "sequence"
        seq.mkdir()
        a = seq / "0001.exr"
        a.touch()
        auxiliary = seq / "notes.txt"
        auxiliary.touch()
        nested = seq / "other-shot"
        nested.mkdir()
        b = nested / "0001.exr"
        b.touch()
        media.grant_native_selection(seq, sequence=True)
        self.assertEqual(media.resolve_media(seq), seq)
        self.assertEqual(media.resolve_media(a), a)
        for path in (auxiliary, nested, b):
            with self.assertRaises(ValueError):
                media.resolve_media(path)

    def test_managed_root_does_not_admit_non_media(self):
        notes = self.input / "notes.json"
        notes.touch()
        with self.assertRaisesRegex(ValueError, "supported"):
            media.resolve_media(notes)

    def test_managed_audio_is_admitted_only_for_audio_decode(self):
        sound = self.input / "sound.m4a"
        sound.touch()
        with self.assertRaisesRegex(ValueError, "supported"):
            media.resolve_media(sound)
        self.assertEqual(media.resolve_media(sound, allow_audio=True), sound)

    def test_owned_project_media_does_not_expose_other_user_folders(self):
        user = self.root / "user"
        self.folders.get_user_directory = lambda: str(user)
        project = user / "zura/paintout/projects" / ("d" * 24)
        imports = project / "imports"
        imports.mkdir(parents=True)
        image = imports / "frame.png"
        image.touch()
        self.assertEqual(media.resolve_media(image), image)
        outside = user / "unrelated.png"
        outside.touch()
        for path in (outside, imports):
            with self.assertRaises(ValueError):
                media.resolve_media(path)

    def test_fixed_model_and_output_live_inside_their_configured_roots(self):
        model = self.models / "audio_separation" / audio_stems.CHECKPOINT
        self.assertEqual(audio_stems.checkpoint_path(), model)
        self.assertFalse(audio_stems.checkpoint_available())
        model.parent.mkdir()
        model.touch()
        self.assertTrue(audio_stems.checkpoint_available())
        folder = audio_stems._fixed_path(self.output, "ZURA STUDIO", "audio", "stems")
        self.assertTrue(folder.is_relative_to(self.output))

    def test_redirected_model_folder_is_not_available(self):
        link = self.models / "audio_separation"
        try:
            link.symlink_to(self.external, target_is_directory=True)
        except (OSError, NotImplementedError):
            self.skipTest("Platform does not permit creation of directory links.")
        self.assertFalse(audio_stems.checkpoint_available())
        with self.assertRaisesRegex(ValueError, "configured ComfyUI folders"):
            audio_stems.checkpoint_path()

    def test_model_folder_controls_are_local_to_the_workstation(self):
        from aiohttp import web
        namespace = types.ModuleType("zura_test_model_settings")
        namespace.__path__ = [str(ROOT)]
        self.folders.get_user_directory = lambda: str(self.root / "user")
        with patch.dict(sys.modules, {namespace.__name__: namespace}):
            spec = importlib.util.spec_from_file_location(namespace.__name__ + ".model_folders", ROOT / "model_folders.py")
            settings = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(settings)
            routes = web.RouteTableDef()
            settings.register(routes, lambda handler: handler)
            get_handler = next(route.handler for route in routes if route.method == "GET")
            post_handler = next(route.handler for route in routes if route.method == "POST")
            async def unexpected_read():
                self.fail("The settings route read the body before checking the connection.")
            unsigned = types.SimpleNamespace(transport=None, json=unexpected_read)
            with self.assertRaises(web.HTTPForbidden):
                asyncio.run(post_handler(unsigned))
            local = types.SimpleNamespace(
                transport=types.SimpleNamespace(get_extra_info=lambda key: ("127.0.0.1", 10000)),
                headers={"Host": "localhost:8188"}, scheme="http",
            )
            self.assertEqual(json.loads(asyncio.run(get_handler(local)).body)["default"], str(self.models))

    def test_link_is_not_a_sequence_frame(self):
        seq = self.external / "sequence"
        seq.mkdir()
        outside = self.external / "other-shot.exr"
        outside.touch()
        link = seq / "0001.exr"
        try:
            link.symlink_to(outside)
        except (OSError, NotImplementedError):
            self.skipTest("Platform does not permit creation of file links.")
        media.grant_native_selection(seq, sequence=True)
        with self.assertRaisesRegex(ValueError, "outside the authorised folder"):
            media.resolve_media(link)


if __name__ == "__main__":
    unittest.main()
