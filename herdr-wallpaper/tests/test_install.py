import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path

INSTALLER = Path(__file__).resolve().parents[1] / "install.py"
spec = importlib.util.spec_from_file_location("wallpaper_install", INSTALLER)
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)

LAYOUT = {
    "id": "root",
    "children": [
        {
            "id": "work",
            "children": [
                {"id": "popup-terminal-controller", "content": {"mod": "popup-terminal"}},
                {"id": "wallpaper-carousel-controller", "content": {"mod": "wallpaper-carousel"}},
            ],
        }
    ],
    "background": "#101317",
    "theme": "graphite",
}
KEYS = {"global": {"ctrl-b g": "enhanced-git.open", "ctrl-b shift-b": "wallpaper-carousel.next"}}


class InstallTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        self.layout = self.home / "layouts" / "main-popup.json"
        self.keys = self.home / "keys.json"
        self.legacy_mod = self.home / "mods" / "wallpaper-carousel"
        self.layout.parent.mkdir()
        self.legacy_mod.mkdir(parents=True)
        self.layout.write_text(json.dumps(LAYOUT))
        self.keys.write_text(json.dumps(KEYS))

    def install(self, *flags):
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(installer.main(["--home", str(self.home), *flags]), 0)

    def test_sets_the_wallpaper_and_theme(self):
        self.install()
        layout = json.loads(self.layout.read_text())
        self.assertEqual(layout["background"], {"image": "backgrounds/liquid_glass.jpg", "fit": "cover"})
        self.assertEqual(layout["theme"], {"light": "liquid-glass", "dark": "liquid-glass"})
        self.assertTrue((self.home / "backgrounds" / "liquid_glass.jpg").is_file())
        self.assertTrue((self.home / "themes" / "liquid-glass.json").is_file())

    def test_removes_only_what_the_old_carousel_left(self):
        self.install()
        work = json.loads(self.layout.read_text())["children"][0]
        self.assertEqual([child["id"] for child in work["children"]], ["popup-terminal-controller"])
        self.assertEqual(json.loads(self.keys.read_text())["global"], {"ctrl-b g": "enhanced-git.open"})
        self.assertFalse(self.legacy_mod.exists())

    def test_dry_run_changes_nothing(self):
        self.install("--dry-run")
        self.assertEqual(json.loads(self.layout.read_text()), LAYOUT)
        self.assertEqual(json.loads(self.keys.read_text()), KEYS)
        self.assertTrue(self.legacy_mod.exists())
        self.assertFalse((self.home / "backgrounds").exists())


if __name__ == "__main__":
    unittest.main()
