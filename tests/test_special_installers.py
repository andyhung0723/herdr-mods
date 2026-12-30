"""What single installers do on top of the rules in test_installers.py."""

import hashlib
import json
import os
import plistlib
import re
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod
from test_installers import (
    KEYS,
    ROOT,
    InstallerTest,
    block,
    find,
    mods_in,
    nodes,
    read_json,
    write_json,
)

LOOK_FILES = ("backgrounds/liquid_glass.jpg", "themes/liquid-glass.json")
WALLPAPER = {"image": "backgrounds/liquid_glass.jpg", "fit": "cover"}
THEME = {"light": "liquid-glass", "dark": "liquid-glass"}


SWIFT_FILE = "ime-watcher.swift"


class SpecialInstallerTest(InstallerTest):
    def as_if_added(self, name):
        """What a backup says about a file that the install added."""
        file = self.home / name
        now = hashlib.sha256(file.read_bytes()).hexdigest() if file.exists() else None
        return {"before": None, "after": now}


class InputSourceHelper(InstallerTest):
    def setUp(self):
        self.new_computer(older_herdr=True)
        self.show_own_layout()
        self.mod = self.home / "mods" / "enhanced-status"
        self.helper = self.mod / "ime-watcher"
        self.login_item = (
            self.user / "Library" / "LaunchAgents" / "com.herdr.ime-watcher.plist"
        )

    def is_running(self):
        return (self.user / "helper-is-running").exists()

    def forget_earlier_tools(self):
        self.tools_log.write_text("")

    def used(self, name):
        return [line for line in self.tools_used() if line.startswith(name)]

    def restore(self, position=0):
        return str(self.backups()[position].parent)

    def test_first_install_builds_and_starts_it(self):
        self.install("herdr-status")
        self.assertTrue(self.is_running())
        self.assertTrue(os.access(self.helper, os.X_OK))
        item = plistlib.loads(self.login_item.read_bytes())
        self.assertEqual(item["ProgramArguments"], [str(self.helper)])
        self.assertTrue(item["RunAtLoad"])
        self.assertIn("log in", self.output)
        self.assertEqual(
            [file.name for file in self.mod.iterdir() if ".new" in file.name], []
        )

    def test_another_herdr_folder(self):
        other = self.user / "other"
        self.make_herdr_folder(other, layout="main-popup")
        self.install("herdr-status", "--home", str(other))
        self.install("herdr-status", HERDR_APP_HOME=str(other / "."))
        self.assertIn(
            "enhanced-status", mods_in(read_json(other / "layouts/main-popup.json"))
        )
        self.assertEqual(self.tools_used(), [])
        self.assertFalse(self.login_item.exists())

    def test_the_usual_folder_written_out(self):
        self.install("herdr-status", "--home", str(self.home))
        self.assertTrue(self.is_running())

    def test_not_a_mac(self):
        self.install("herdr-status", platform="linux")
        self.assertEqual(self.tools_used(), [])

    def test_dry_run_only_tells(self):
        self.install("herdr-status", "--dry-run")
        self.assertIn("input source", self.output)
        self.assertEqual(self.used("swiftc") + self.used("launchctl boot"), [])
        self.assertFalse(self.login_item.exists())

    def test_again_without_changes(self):
        self.install("herdr-status")
        self.forget_earlier_tools()
        self.install("herdr-status")
        self.assertIn("up to date", self.output)
        self.assertEqual(self.used("swiftc") + self.used("launchctl boot"), [])

    def test_update_of_something_else(self):
        self.install("herdr-status")
        self.forget_earlier_tools()
        built = self.helper.read_bytes()
        (self.mod / "main.js").write_text("older version")
        self.install("herdr-status")
        self.assertEqual(self.used("swiftc") + self.used("launchctl boot"), [])
        self.assertEqual(self.helper.read_bytes(), built)

    def test_login_item_from_an_earlier_installer_is_kept(self):
        self.install("herdr-status")
        item = plistlib.loads(self.login_item.read_bytes())
        other_order = dict(reversed(list(item.items())))
        self.login_item.write_bytes(plistlib.dumps(other_order, sort_keys=False))
        self.forget_earlier_tools()
        self.install("herdr-status")
        self.assertEqual(self.used("launchctl boot"), [])

    def test_update_of_its_source(self):
        self.install("herdr-status")
        self.forget_earlier_tools()
        (self.mod / "ime-watcher.swift").write_text("// older version")
        self.install("herdr-status")
        self.assertEqual(len(self.used("swiftc")), 1)
        self.assertEqual(
            [line.split()[1] for line in self.used("launchctl boot")],
            ["bootout", "bootstrap"],
        )
        self.assertNotIn(b"older version", self.helper.read_bytes())
        self.assertTrue(self.is_running())

    def test_it_stopped_running(self):
        self.install("herdr-status")
        (self.user / "helper-is-running").unlink()
        self.forget_earlier_tools()
        self.install("herdr-status")
        self.assertEqual(self.used("swiftc"), [])
        self.assertTrue(self.is_running())

    def test_no_swiftc(self):
        (self.bin / "swiftc").unlink()
        self.install("herdr-status", PATH=f"{self.bin}:/bin")
        self.assertIn("xcode-select --install", self.output)
        self.assertIn("enhanced-status", mods_in(self.layout()))
        self.assertFalse(self.login_item.exists())

    def test_install_the_tools_later(self):
        self.install("herdr-status", FAKE_SWIFTC_FAILS="1")
        self.assertIn("no developer tools were found", self.output)
        self.assertIn("xcode-select --install", self.output)
        self.assertIn("run this again", self.output)
        self.assertFalse(self.helper.exists() or self.login_item.exists())
        self.install("herdr-status")
        self.assertTrue(self.is_running())

    def test_failed_build_of_an_update_keeps_the_old_one_running(self):
        self.install("herdr-status")
        built = self.helper.read_bytes()
        (self.mod / "ime-watcher.swift").write_text("// older version")
        self.install("herdr-status", FAKE_SWIFTC_FAILS="1")
        self.assertEqual(self.helper.read_bytes(), built)
        self.assertTrue(self.is_running())
        self.forget_earlier_tools()
        self.install("herdr-status")
        self.assertEqual(len(self.used("swiftc")), 1)

    def test_failed_build_leaves_nothing_behind(self):
        self.install("herdr-status", FAKE_SWIFTC_FAILS="1")
        self.assertEqual(list(self.mod.glob("ime-watcher*")), [self.mod / SWIFT_FILE])

    def test_failed_build_without_a_message(self):
        self.install("herdr-status")
        built = self.helper.read_bytes()
        (self.mod / SWIFT_FILE).write_text("// older version")
        self.install("herdr-status", FAKE_SWIFTC_FAILS="quietly")
        self.assertIn("swiftc", self.output)
        self.assertIn("run this again", self.output)
        self.assertEqual(self.helper.read_bytes(), built)

    def test_build_left_in_this_repository_is_not_copied(self):
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / "main.js").write_text("")
            (Path(folder) / "built").write_text("")
            mod = Mod(source=Path(folder), made_later=("built",))
            self.assertEqual(list(mod.files()), [mod.main_file])

    def test_helper_that_can_not_be_started(self):
        self.install("herdr-status")
        self.helper.chmod(0o644)
        self.install("herdr-status")
        self.assertTrue(os.access(self.helper, os.X_OK))

    def test_dry_run_tells_about_a_rebuild(self):
        self.install("herdr-status")
        (self.mod / SWIFT_FILE).write_text("// older version")
        os.utime(self.mod / SWIFT_FILE, (0, 0))
        self.install("herdr-status", "--dry-run")
        self.assertIn("build and start the helper", self.output)

    def test_status_bar_taken_out_of_the_layout(self):
        before = self.layout()
        self.install("herdr-status")
        self.show_own_layout(tree=before)
        self.install("herdr-status")
        self.assertFalse(self.is_running() or self.login_item.exists())
        self.assertFalse(self.helper.exists())
        self.assertTrue((self.mod / "main.js").exists())
        self.forget_earlier_tools()
        self.install("herdr-status", "--layout", "main-popup")
        self.assertTrue(self.is_running())

    def test_does_not_start(self):
        self.install("herdr-status", FAKE_BOOTSTRAP_FAILS="1")
        self.assertIn("Bootstrap failed: 5", self.output)
        self.assertIn("run this again", self.output)
        self.assertIn("enhanced-status", mods_in(self.layout()))
        self.install("herdr-status")
        self.assertTrue(self.is_running())

    def test_restore_the_first_install_stops_it(self):
        before = self.files(skip=("backups", "mods"))
        self.install("herdr-status")
        self.install("herdr-status", "--restore", self.restore())
        self.assertFalse(self.is_running())
        self.assertFalse(self.login_item.exists())
        self.assertFalse(self.mod.exists())
        self.assertEqual(self.files(skip=("backups", "mods")), before)

    def test_restore_dry_run_does_not_stop_it(self):
        self.install("herdr-status")
        self.install("herdr-status", "--restore", self.restore(), "--dry-run")
        self.assertIn("stop", self.output)
        self.assertTrue(self.is_running())
        self.assertTrue(self.login_item.exists())

    def test_restore_when_it_does_not_stop(self):
        self.install("herdr-status")
        self.install(
            "herdr-status", "--restore", self.restore(), FAKE_BOOTOUT_FAILS="1"
        )
        self.assertIn("launchctl bootout", self.output)
        self.assertTrue(self.login_item.exists())

    def test_restore_an_update_keeps_it_in_step(self):
        self.install("herdr-status")
        (self.mod / "ime-watcher.swift").write_text("// older version")
        self.install("herdr-status")
        self.install("herdr-status", "--restore", self.restore(1))
        self.assertIn(b"older version", self.helper.read_bytes())
        self.assertTrue(self.is_running())

    def test_restore_leaves_a_login_item_for_another_program(self):
        self.install("herdr-status")
        item = plistlib.loads(self.login_item.read_bytes())
        item["ProgramArguments"] = ["/somewhere/else"]
        self.login_item.write_bytes(plistlib.dumps(item))
        self.install("herdr-status", "--restore", self.restore())
        self.assertTrue(self.is_running())
        self.assertTrue(self.login_item.exists())

    def change_login_item(self, program):
        self.login_item.parent.mkdir(parents=True, exist_ok=True)
        item = {"Label": "com.herdr.ime-watcher", "ProgramArguments": [str(program)]}
        self.login_item.write_bytes(plistlib.dumps(item))

    def test_login_item_already_starts_another_program(self):
        other = self.user / "other-helper"
        other.write_text("")
        self.change_login_item(other)
        (self.user / "helper-is-running").touch()
        before = self.login_item.read_bytes()
        for options in (["--dry-run"], []):
            self.install("herdr-status", *options)
            self.assertIn(str(other), self.output)
            self.assertEqual(self.login_item.read_bytes(), before)
            self.assertEqual(self.used("swiftc") + self.used("launchctl boot"), [])
        self.assertIn("enhanced-status", mods_in(self.layout()))

    def test_login_item_of_a_program_that_is_gone(self):
        self.change_login_item(self.user / "gone")
        self.install("herdr-status")
        self.assertTrue(self.is_running())
        item = plistlib.loads(self.login_item.read_bytes())
        self.assertEqual(item["ProgramArguments"], [str(self.helper)])

    def test_login_item_that_goes_through_a_link(self):
        self.install("herdr-status")
        link = self.user / "link"
        link.symlink_to(self.home)
        self.change_login_item(link / self.helper.relative_to(self.home))
        self.install("herdr-status", "--restore", self.restore())
        self.assertFalse(self.is_running() or self.login_item.exists())

    def test_restore_after_the_login_item_was_deleted(self):
        self.install("herdr-status")
        self.login_item.unlink()
        self.install("herdr-status", "--restore", self.restore())
        self.assertFalse(self.is_running() or self.mod.exists())

    def test_other_layout_that_can_not_be_read(self):
        (self.home / "layouts" / "another.json").write_text("{ not json")
        for options in (["--dry-run"], []):
            self.install("herdr-status", *options)
            self.assertIn("another.json", self.output)
        self.assertIn("enhanced-status", mods_in(self.layout()))

    def make_login_items_unclear(self):
        """Login items that don't say which program they start."""
        for text in (b"", b"not a plist", plistlib.dumps(["a"]), plistlib.dumps({})):
            self.login_item.parent.mkdir(parents=True, exist_ok=True)
            self.login_item.write_bytes(text)
            yield text
        self.login_item.write_bytes(plistlib.dumps({"Program": "/somewhere/else"}))
        self.login_item.chmod(0)
        yield None
        self.login_item.chmod(0o644)

    def test_unclear_login_item_is_left_alone(self):
        for text in self.make_login_items_unclear():
            self.install("herdr-status")
            self.assertIn(str(self.login_item), self.output)
            self.assertFalse(self.is_running())
            if text is not None:
                self.assertEqual(self.login_item.read_bytes(), text)
        self.assertIn("enhanced-status", mods_in(self.layout()))
        self.login_item.unlink()
        self.install("herdr-status")
        self.assertTrue(self.is_running())

    def test_restore_leaves_an_unclear_login_item_alone(self):
        for text in self.make_login_items_unclear():
            self.login_item.chmod(0o644)
            kept = self.login_item.read_bytes()
            self.login_item.unlink()
            self.show_own_layout()
            self.install("herdr-status")
            self.login_item.write_bytes(kept)
            self.login_item.chmod(0o644 if text is not None else 0)
            self.install("herdr-status", "--restore", self.restore(-1))
            self.assertIn(str(self.login_item), self.output)
            self.assertTrue(self.is_running() and self.helper.exists())
            self.assertTrue(self.login_item.exists())
            self.helper.unlink()

    def test_restore_a_version_from_before_the_helper(self):
        self.mod.mkdir(parents=True)
        (self.mod / "main.js").write_text("older version")
        self.show_own_layout()
        layout = self.layout()
        find(layout, "status")["content"]["mod"] = "enhanced-status"
        self.show_own_layout(tree=layout)
        self.install("herdr-status")
        self.assertTrue(self.is_running())
        self.forget_earlier_tools()
        self.install("herdr-status", "--restore", self.restore())
        self.assertEqual(self.used("swiftc"), [])
        self.assertFalse(self.is_running() or self.login_item.exists())
        self.assertEqual([file.name for file in self.mod.iterdir()], ["main.js"])

    def test_unfinished_build_from_before_is_removed(self):
        self.install("herdr-status")
        unfinished = self.mod / "ime-watcher.new"
        unfinished.write_text("half a program")
        self.install("herdr-status")
        self.assertFalse(unfinished.exists())
        self.assertTrue(self.helper.exists())

    def test_still_shown_in_another_layout(self):
        self.show_own_layout("second")
        self.install("herdr-status")
        self.show_own_layout("third")
        (self.mod / "main.js").write_text("older version")
        self.install("herdr-status")
        self.assertTrue(self.is_running())


class Wallpaper(SpecialInstallerTest):
    def test_first_install(self):
        self.install("herdr-wallpaper")
        layout = self.layout()
        self.assertEqual((layout["background"], layout["theme"]), (WALLPAPER, THEME))
        for name, source in zip(
            LOOK_FILES,
            ("herdr-wallpaper/assets/liquid_glass.jpg", "themes/liquid-glass.json"),
        ):
            self.assertEqual(
                (self.home / name).read_bytes(), (ROOT / source).read_bytes()
            )
        self.assertFalse((self.home / "mods").exists())
        self.assertTrue(self.output.isascii(), self.output)

    def test_only_changes_the_background_and_the_theme(self):
        tree = {**self.main_layout(), "terminal_opacity": 0}
        tree["children"].append(block("wallpaper-controller", "wallpaper-carousel"))
        self.show_own_layout(tree=tree)
        self.install("herdr-wallpaper")
        self.assertEqual(
            self.layout(), {**tree, "background": WALLPAPER, "theme": THEME}
        )

    def test_leaves_the_shortcuts_alone(self):
        self.show_own_layout()
        self.bind("ctrl-b shift-b", "tab.new")
        self.bind("ctrl-b alt-b", "agent.next")
        self.bind("ctrl-b w", "wallpaper-carousel.next")
        before = (self.home / "keys.json").read_bytes()
        self.install("herdr-wallpaper")
        self.assertEqual((self.home / "keys.json").read_bytes(), before)

    def test_again_after_choosing_another_background(self):
        self.show_own_layout()
        self.install("herdr-wallpaper")
        mine = {**self.layout(), "background": "#101317"}
        self.show_own_layout(tree=mine)
        (self.home / LOOK_FILES[0]).write_text("older picture")
        self.install("herdr-wallpaper")
        self.assertEqual(self.layout(), mine)
        self.assertNotEqual((self.home / LOOK_FILES[0]).read_bytes(), b"older picture")
        self.assertIn("--layout main-popup", self.output)
        self.install("herdr-wallpaper", "--layout", "main-popup")
        self.assertEqual(self.layout()["background"], WALLPAPER)

    def test_again_after_choosing_another_theme(self):
        self.show_own_layout()
        self.install("herdr-wallpaper")
        self.show_own_layout(tree={**self.layout(), "theme": "ink"})
        self.install("herdr-wallpaper")
        self.assertEqual(self.layout()["theme"], "ink")
        self.install("herdr-wallpaper", "--layout", "main-popup")
        self.assertEqual(self.layout()["theme"], THEME)

    def test_again_on_a_layout_that_comes_with_herdr(self):
        for name in LOOK_FILES:
            (self.home / name).parent.mkdir()
            (self.home / name).write_text("older version")
        self.install("herdr-wallpaper")
        self.assertNotEqual((self.home / LOOK_FILES[0]).read_bytes(), b"older version")
        self.assertEqual(self.calls(), [])
        self.assertFalse((self.home / "layouts" / "main-popup.json").exists())
        self.assertIn(
            "\n  herdr-app do layout.clone --name main --as main-popup", self.output
        )
        self.show_own_layout()
        self.install("herdr-wallpaper", "--layout", "main-popup")
        self.assertEqual(self.layout()["background"], WALLPAPER)

    def test_commands_for_another_herdr_folder(self):
        other = self.user / "my herdr"
        self.make_herdr_folder(other)
        for name in LOOK_FILES:
            (other / name).parent.mkdir()
            (other / name).write_text("older version")
        self.install("herdr-wallpaper", "--home", str(other))
        for_other = f"HERDR_APP_HOME='{other}' herdr-app do layout"
        self.assertIn(f"{for_other}.clone --name main", self.output)
        self.install("herdr-files", "--home", str(other))
        self.assertIn(f"{for_other}.switch --name main", self.output)

    def test_theme_copied_by_hand_before_the_first_install(self):
        self.show_own_layout()
        write_json(self.home / LOOK_FILES[1], {"background": "#000000"})
        self.install("herdr-wallpaper")
        self.assertEqual(self.layout()["background"], WALLPAPER)

    def test_nothing_to_do(self):
        self.install("herdr-wallpaper")
        before = self.files()
        self.install("herdr-wallpaper")
        self.assertIn("up to date", self.output)
        self.assertEqual(self.files(), before)

    def test_dry_run(self):
        self.show_own_layout()
        before = self.files()
        self.install("herdr-wallpaper", "--dry-run")
        self.assertEqual(self.files(), before)
        for name in (*LOOK_FILES, "layouts/main-popup.json"):
            self.assertIn(name, self.output)

    def restore(self):
        return ("herdr-wallpaper", "--restore", str(self.backups()[-1].parent))

    def test_restore(self):
        self.show_own_layout()
        before = self.files(skip=("backups",))
        self.install("herdr-wallpaper")
        self.install(*self.restore())
        after = self.files(skip=("backups",))
        self.assertEqual({**before, "backgrounds": None, "themes": None}, after)

    def test_restore_brings_back_the_earlier_files(self):
        self.show_own_layout()
        for name in LOOK_FILES:
            (self.home / name).parent.mkdir()
            (self.home / name).write_text("mine")
        before = self.files(skip=("backups",))
        self.install("herdr-wallpaper", "--layout", "main-popup")
        self.install(*self.restore())
        self.assertEqual(self.files(skip=("backups",)), before)

    def test_restore_does_not_remove_what_is_still_used(self):
        for name, value in {
            "layouts/second.json": {**self.main_layout(), "background": WALLPAPER},
            "layouts/third.json": {**self.main_layout(), "theme": THEME},
            "layouts/fourth.json": {**self.main_layout(), "theme": "liquid-glass"},
            "layouts/.state/second.json": {"nodes": {}, "theme": THEME},
            "settings.json": {"theme": "liquid-glass"},
        }.items():
            self.new_computer()
            self.show_own_layout()
            self.install("herdr-wallpaper")
            write_json(self.home / name, value)
            self.assert_stops(*self.restore(), says=name)

    def test_theme_picked_in_herdr_during_the_restore(self):
        for name in ("settings.json", "layouts/.state/second.json"):
            self.new_computer()
            self.show_own_layout()
            self.install("herdr-wallpaper")
            picked = {"theme": THEME}
            with self.just_before_writing(
                "backups/", lambda: write_json(self.home / name, picked)
            ):
                self.assertEqual(self.run_installer(*self.restore()), 1, name)
            self.assertTrue((self.home / LOOK_FILES[1]).exists())
            self.assertEqual(self.layout()["theme"], THEME)

    def test_restore_with_linked_or_unreadable_settings(self):
        self.show_own_layout()
        elsewhere = self.user / "settings.json"
        write_json(elsewhere, {"theme": "ink"})
        (self.home / "settings.json").symlink_to(elsewhere)
        self.install("herdr-wallpaper")
        elsewhere.write_text("{ not json")
        self.assert_stops(*self.restore(), says="settings.json")
        write_json(elsewhere, {"theme": "ink"})
        self.install(*self.restore())
        self.assertFalse((self.home / LOOK_FILES[1]).exists())

    def test_restore_of_a_mod_does_not_look_at_settings(self):
        self.show_own_layout()
        self.install("herdr-git")
        (self.home / "settings.json").write_text("{ not json")
        self.install("herdr-git", "--restore", str(self.backups()[0].parent))

    def test_restore_ignores_the_copy_herdr_keeps_of_the_layout(self):
        self.show_own_layout()
        self.install("herdr-wallpaper")
        choices = {"nodes": {}, "file": self.layout()}
        write_json(self.home / "layouts" / ".state" / "main-popup.json", choices)
        self.install(*self.restore())
        self.assertFalse((self.home / LOOK_FILES[1]).exists())

    def test_restore_only_accepts_its_own_files(self):
        self.show_own_layout()
        self.install("herdr-wallpaper")
        (backup,) = self.backups()
        manifest = read_json(backup)
        for name in ("themes/other.json", "mods/enhanced-git/main.js", "keys.json"):
            files = {**manifest["files"], name: self.as_if_added(name)}
            write_json(backup, {**manifest, "files": files})
            self.assert_stops(*self.restore(), says=name)


class TwoModsInOneInstaller(InstallerTest):
    def test_both_are_copied_and_checked(self):
        mods = {
            "herdr-chrome": ("enhanced-workspace-chrome", "glass-pane"),
            "herdr-tabs": ("enhanced-tabs", "tool-dock"),
        }
        for folder, *_ in self.each_installer(mods):
            self.show_own_layout()
            self.install(folder)
            for mod in mods[folder]:
                self.assertTrue((self.home / "mods" / mod / "main.js").is_file())
            self.assertEqual([call["args"][0] for call in self.calls()], ["check"] * 2)
            self.install(folder, "--restore", str(self.backups()[0].parent))
            for mod in mods[folder]:
                self.assertFalse((self.home / "mods" / mod).exists())
            self.assertEqual(self.layout(), self.main_layout())

    def test_both_are_updated(self):
        self.show_own_layout()
        self.install("herdr-tabs")
        mains = [
            self.home / "mods" / mod / "main.js"
            for mod in ("enhanced-tabs", "tool-dock")
        ]
        current = [main.read_text() for main in mains]
        for main in mains:
            main.write_text("older version")
        self.install("herdr-tabs")
        self.assertEqual([main.read_text() for main in mains], current)
        self.install("herdr-tabs", "--restore", str(self.backups()[1].parent))
        self.assertEqual([main.read_text() for main in mains], ["older version"] * 2)

    def test_second_mod_fails_its_check(self):
        fails = 'case "$2" in */tool-dock) echo "dock is broken"; exit 1 ;; esac\n'
        shell, rest = (self.bin / "herdr-app").read_text().split("\n", 1)
        self.command("herdr-app", f"{shell}\n{fails}{rest}")
        self.show_own_layout()
        self.assert_stops("herdr-tabs", says="dock is broken")

    def test_restore_when_only_the_second_one_is_still_used(self):
        uses = {
            "herdr-chrome": {"header": {"content": {"mod": "glass-pane"}}},
            "herdr-tabs": {"content": {"mod": "tool-dock"}},
        }
        for folder, *_ in self.each_installer(uses):
            self.show_own_layout()
            self.install(folder)
            used = {**self.main_layout(), "children": [{"id": "x", **uses[folder]}]}
            write_json(self.home / "layouts" / "second.json", used)
            backup = str(self.backups()[0].parent)
            self.assert_stops(folder, "--restore", backup, says="second.json")

    def test_dock_goes_to_the_right_edge(self):
        self.show_own_layout()
        self.install("herdr-tabs")
        dock = self.layout()["children"][-1]
        self.assertEqual(dock["content"], {"mod": "tool-dock"})
        self.assertEqual((dock["size"], dock["min"], dock["max"]), ({"px": 48}, 48, 48))

    def test_no_right_edge(self):
        tree = {**self.main_layout(), "type": "column"}
        self.show_own_layout(tree=tree)
        self.install("herdr-tabs")
        self.assertIn("enhanced-tabs", mods_in(self.layout()))
        self.assertNotIn("tool-dock", mods_in(self.layout()))
        self.assertIn("tool-dock isn't in layout main-popup", self.output)

    def test_does_not_add_back_a_dock_the_user_removed(self):
        self.show_own_layout()
        self.install("herdr-tabs")
        layout = self.layout()
        layout["children"].pop()
        self.show_own_layout(tree=layout)
        (self.home / "mods" / "enhanced-tabs" / "main.js").write_text("older version")
        self.install("herdr-tabs")
        self.assertEqual(self.layout(), layout)
        self.install("herdr-tabs", "--layout", "main-popup")
        self.assertIn("tool-dock", mods_in(self.layout()))

    def test_dock_that_is_new_to_someone_who_already_has_the_tabs(self):
        self.show_own_layout()
        self.install("herdr-tabs")
        layout = self.layout()
        layout["children"].pop()
        self.show_own_layout(tree=layout)
        for file in (self.home / "mods" / "tool-dock").iterdir():
            file.unlink()
        self.install("herdr-tabs")
        self.assertIn("tool-dock", mods_in(self.layout()))

    def test_icons_come_from_herdr_or_from_the_same_installer(self):
        with_herdr = {"files", "pane", "tabs", "workspace-chrome"}
        # The dock only shows these buttons next to the panel of the same mod
        with_their_panel = {"services-inspector", "spectra-status", "todo-list"}
        mods = ROOT / "herdr-tabs" / "mods"
        for mod in ("enhanced-tabs", "tool-dock"):
            icons = re.findall(
                r"mods/([\w-]+)/([\w-]+\.svg)", (mods / mod / "main.js").read_text()
            )
            self.assertTrue(icons)
            for owner, file in icons:
                if owner not in with_herdr | with_their_panel:
                    self.assertTrue((mods / owner / file).is_file(), f"{owner}/{file}")

    def test_clock_replaces_the_header_and_the_footer(self):
        self.new_computer(older_herdr=True)
        self.show_own_layout()
        self.install("herdr-chrome")
        brand, footer = (
            find(self.layout(), name) for name in ("brand", "sidebar-footer")
        )
        self.assertEqual(brand["content"]["mod"], "enhanced-workspace-chrome")
        self.assertEqual(brand["size"], {"px": 106})
        self.assertEqual(
            footer["content"],
            {"mod": "enhanced-workspace-chrome", "props": {"footer": True}},
        )

    def test_clock_leaves_blocks_the_user_added_alone(self):
        self.new_computer(older_herdr=True)
        tree = self.main_layout()
        tree["children"].append(block("mine", "workspace-chrome"))
        self.show_own_layout(tree=tree)
        self.install("herdr-chrome")
        self.assertEqual(find(self.layout(), "mine"), find(tree, "mine"))

    def test_clock_only_fits_in_the_block_it_resizes(self):
        self.new_computer(older_herdr=True)
        tree = self.main_layout()
        find(tree, "brand")["id"] = "renamed"
        self.show_own_layout(tree=tree)
        self.assert_stops("herdr-chrome", says="has no place")


class SessionsBlock(InstallerTest):
    def test_hidden_block_stays_hidden(self):
        self.show_own_layout()
        self.install("herdr-sessions")
        layout = self.layout()
        find(layout, "sessions").update(hidden=True, min=0)
        self.show_own_layout(tree=layout)
        (self.home / "mods" / "agent-sessions" / "main.js").write_text("older version")
        self.install("herdr-sessions")
        self.install("herdr-sessions", "--layout", "main-popup")
        self.assertEqual(self.layout(), layout)

    def test_remove_the_block(self):
        self.show_own_layout()
        self.install("herdr-sessions")
        self.install("herdr-sessions", "--remove-widget")
        self.assertEqual(self.layout(), self.main_layout())
        self.assertTrue((self.home / "mods" / "agent-sessions" / "main.js").exists())

    def test_does_not_remove_a_block_the_user_added(self):
        tree = self.main_layout()
        find(tree, "sidebar-lists")["children"].append(block("mine", "agent-sessions"))
        self.show_own_layout(tree=tree)
        self.install("herdr-sessions", "--remove-widget")
        self.assertEqual(self.layout(), tree)

    def test_restore_takes_it_out_of_the_layout_before_the_files(self):
        self.show_own_layout()
        self.install("herdr-sessions")
        backup = str(self.backups()[0].parent)
        self.install("herdr-sessions", "--restore", backup, "--dry-run")
        self.assertLess(
            self.output.index("layouts/main-popup.json"),
            self.output.index("mods/agent-sessions"),
        )

    def test_does_not_remove_a_block_of_another_mod(self):
        tree = self.main_layout()
        find(tree, "sidebar-lists")["children"].append(block("sessions", "my-sessions"))
        self.show_own_layout(tree=tree)
        self.install("herdr-sessions", "--remove-widget")
        self.assertEqual(self.layout(), tree)


class WorkspaceView(SpecialInstallerTest):
    needed = ("agents", "chrome", "sessions", "spaces", "status", "tabs")
    older_herdr = True
    changed_blocks = ("sidebar", "sidebar-lists", "work-body", "main")

    def setUp(self):
        self.new_computer(self.older_herdr)
        self.show_own_layout()

    def install_what_it_needs(self, *leave_out):
        for name in self.needed:
            if name not in leave_out:
                self.install(f"herdr-{name}")

    def workspace(self, *options):
        return self.run_installer(
            "herdr-spaces", *options, script="install_workspace.py"
        )

    def test_applies_the_view(self):
        self.install_what_it_needs()
        tree = self.layout()
        find(tree, "sidebar-lists")["children"].insert(0, block("extra", "mine"))
        find(tree, "spaces")["content"]["props"] = {"mine": True}
        find(tree, "tabs")["shadow"] = "md"
        self.show_own_layout(tree=tree)
        before = self.files(skip=("backups", "layouts"))
        self.assertEqual(self.workspace(), 0, self.output)
        layout = self.layout()
        lists = find(layout, "sidebar-lists")
        self.assertEqual(
            [node["id"] for node in lists["children"]],
            ["agents", "spaces", "sessions", "extra"],
        )
        self.assertFalse(lists["resizable"])
        agents, spaces, sessions, _ = lists["children"]
        self.assertEqual((agents["size"], agents["min"]), ({"px": 42}, 42))
        self.assertEqual(agents["content"]["props"], {"workspaceNav": True})
        self.assertEqual(
            spaces["content"]["props"], {"mine": True, "workspaceTree": True}
        )
        self.assertEqual(
            [node["hidden"] for node in (agents, spaces, sessions)],
            [False, False, True],
        )
        for name in ("sidebar", "tabs", "status", "tool-dock"):
            node = find(layout, name)
            self.assertEqual((node["background"], node["radius"]), ("#181c21", 8))
            self.assertNotIn("shadow", node)
        self.assertEqual(
            (find(layout, "work-body")["gap"], find(layout, "work-body")["padding"]),
            (8, [8, 0]),
        )
        pane = find(layout, "main")["content"]["pane"]
        self.assertEqual(
            (pane["background"], pane["radius"], pane["gap"]), ("#101317", 8, 8)
        )
        self.assertEqual(
            pane["header"], find(tree, "main")["content"]["pane"]["header"]
        )
        self.assertEqual(
            [layout[key] for key in ("background", "terminal_opacity", "gap")],
            ["#101317", 1, 8],
        )
        self.assertEqual(find(layout, "brand"), find(tree, "brand"))
        self.assertEqual(self.files(skip=("backups", "layouts")), before)
        self.assertTrue(self.output.isascii(), self.output)

    def test_finishes_a_view_that_is_half_done(self):
        self.install_what_it_needs()
        tree = self.layout()
        find(tree, "agents")["content"]["props"] = {"workspaceNav": True}
        self.show_own_layout(tree=tree)
        self.assertEqual(self.workspace(), 0, self.output)
        before = find(tree, "spaces")["content"].get("props", {})
        self.assertEqual(
            find(self.layout(), "spaces")["content"]["props"],
            {**before, "workspaceTree": True},
        )

    def test_again_keeps_later_changes(self):
        self.install_what_it_needs()
        self.assertEqual(self.workspace(), 0, self.output)
        mine = {**self.layout(), "terminal_opacity": 0, "background": "#000000"}
        find(mine, "sessions")["hidden"] = False
        self.show_own_layout(tree=mine)
        before = self.files()
        for options in ((), ("--layout", "main-popup")):
            self.assertEqual(self.workspace(*options), 0, self.output)
            self.assertIn("up to date", self.output)
            self.assertEqual(self.files(), before)

    def test_names_the_missing_mods_and_how_to_install_them(self):
        self.install_what_it_needs("sessions", "tabs", "chrome")
        before = self.files()
        self.assertEqual(self.workspace(), 1)
        self.assertEqual(self.files(), before)
        for name in ("sessions", "tabs", "chrome"):
            command = f"{ROOT / f'herdr-{name}' / 'install.py'} --layout main-popup"
            self.assertEqual(self.output.count(command), 1, self.output)
        for name in ("agents", "spaces", "status"):
            self.assertNotIn(f"herdr-{name}/install.py", self.output)
        self.assertIn("Nothing was changed", self.output)

    def test_block_without_the_files_of_its_mod(self):
        self.install_what_it_needs()
        for applied in (False, True):
            if applied:
                self.assertEqual(self.workspace(), 0, self.output)
            for mod, folder in {
                "enhanced-agents": "herdr-agents",
                "enhanced-spaces": "herdr-spaces",
                "agent-sessions": "herdr-sessions",
                "enhanced-tabs": "herdr-tabs",
                "tool-dock": "herdr-tabs",
                "enhanced-status": "herdr-status",
                "glass-pane": "herdr-chrome",
            }.items():
                main = self.home / "mods" / mod / "main.js"
                usual = main.read_bytes()
                main.unlink()
                before = self.files()
                self.assertEqual(self.workspace(), 1, mod)
                self.assertIn(f"{folder}/install.py", self.output)
                self.assertEqual(self.files(), before)
                main.write_bytes(usual)

    def test_mods_that_are_only_in_another_layout(self):
        self.install_what_it_needs()
        tree = self.layout()
        find(tree, "tabs")["content"]["mod"] = "tabs"
        self.show_own_layout("second", tree=tree)
        self.assertEqual(self.workspace(), 1)
        self.assertIn("herdr-tabs/install.py --layout second", self.output)
        self.assertNotIn("herdr-agents", self.output)

    def test_blocks_the_navigation_can_not_find(self):
        self.install_what_it_needs()
        usual = self.layout()
        for name in ("agents", "spaces", "sessions"):
            tree = json.loads(json.dumps(usual))
            find(tree, name)["id"] = f"my-{name}"
            self.assert_no_workspace(tree, says=name)

    def assert_no_workspace(self, tree, says):
        self.show_own_layout(tree=tree)
        self.assertEqual(self.workspace(), 1, says)
        self.assertIn(says, self.output)
        self.assertEqual(self.layout(), tree)

    def test_view_that_was_taken_apart_later(self):
        self.install_what_it_needs()
        self.assertEqual(self.workspace(), 0, self.output)
        usual = json.dumps(self.layout())
        for name in ("agents", "spaces", "sessions"):
            renamed, moved = json.loads(usual), json.loads(usual)
            find(renamed, name)["id"] = f"my-{name}"
            self.assert_no_workspace(renamed, says=name)
            lists = find(moved, "sidebar-lists")["children"]
            node = find(moved, name)
            lists.remove(node)
            moved["children"].append(node)
            self.assert_no_workspace(moved, says=name)

    def test_two_blocks_with_the_same_name_or_a_wrong_type(self):
        self.install_what_it_needs()
        usual = json.dumps(self.layout())
        for name in ("agents", "spaces", "sessions"):
            twice, stack = json.loads(usual), json.loads(usual)
            lists = find(twice, "sidebar-lists")["children"]
            lists.append(dict(find(twice, name)))
            self.assert_no_workspace(twice, says=name)
            find(stack, name)["type"] = "stack"
            self.assert_no_workspace(stack, says=name)

    def test_missing_mods_in_another_herdr_folder(self):
        other = self.user / "other"
        self.make_herdr_folder(other, layout="main-popup")
        self.assertEqual(self.workspace("--home", str(other)), 1)
        self.assertIn(
            f"herdr-agents/install.py --home {other} --layout main-popup", self.output
        )

    def test_missing_mods_without_an_own_layout(self):
        self.new_computer()
        self.assertEqual(self.workspace(), 1)
        self.assertIn("herdr-agents/install.py", self.output)
        self.assertNotIn("--layout", self.output)
        self.assertFalse((self.home / "layouts" / "main-popup.json").exists())

    def test_missing_parts_of_the_layout(self):
        self.install_what_it_needs()
        usual = self.layout()
        for name in self.changed_blocks:
            tree = json.loads(json.dumps(usual))
            find(tree, name)["id"] = "renamed"
            self.show_own_layout(tree=tree)
            before = self.files()
            self.assertEqual(self.workspace(), 1, name)
            self.assertIn(f"{name}", self.output)
            self.assertEqual(self.files(), before)

    def test_lists_moved_somewhere_else(self):
        self.install_what_it_needs()
        tree = self.layout()
        lists = find(tree, "sidebar-lists")["children"]
        tree["children"].append(lists.pop())
        self.show_own_layout(tree=tree)
        self.assertEqual(self.workspace(), 1)
        self.assertIn("sidebar-lists", self.output)
        self.assertEqual(self.layout(), tree)

    def test_lists_that_are_not_a_column(self):
        self.install_what_it_needs()
        tree = self.layout()
        find(tree, "sidebar-lists")["type"] = "stack"
        self.show_own_layout(tree=tree)
        self.assertEqual(self.workspace(), 1)
        self.assertIn("sidebar-lists has to be a column", self.output)
        self.assertEqual(self.layout(), tree)

    def test_blocks_with_unusual_options(self):
        self.install_what_it_needs()
        for props in (None, [], "mine"):
            tree = self.layout()
            find(tree, "agents")["content"]["props"] = props
            self.show_own_layout(tree=tree)
            self.assertEqual(self.workspace(), 0, self.output)
            self.assertEqual(
                find(self.layout(), "agents")["content"]["props"],
                {"workspaceNav": True},
            )

    def test_restore(self):
        self.install_what_it_needs()
        before = self.files(skip=("backups",))
        self.assertEqual(self.workspace(), 0, self.output)
        command = re.search(r"python3 (\S+) --restore (\S+)", self.output)
        self.assertEqual(
            command[1], str(ROOT / "herdr-spaces" / "install_workspace.py")
        )
        self.assertEqual(self.workspace("--restore", command[2]), 0, self.output)
        self.assertEqual(self.files(skip=("backups",)), before)

    def test_restore_only_changes_the_layout(self):
        self.install_what_it_needs()
        self.assertEqual(self.workspace(), 0, self.output)
        backup = self.backups()[-1]
        manifest = read_json(backup)
        self.assertEqual(manifest["mod"], "workspace-view")
        for name in ("keys.json", "mods/enhanced-agents/main.js"):
            files = {**manifest["files"], name: self.as_if_added(name)}
            write_json(backup, {**manifest, "files": files})
            before = self.files()
            self.assertEqual(self.workspace("--restore", str(backup.parent)), 1)
            self.assertIn(name, self.output)
            self.assertEqual(self.files(), before)

    def test_restore_does_not_accept_the_backup_of_the_mod(self):
        self.install("herdr-spaces")
        backup = str(self.backups()[0].parent)
        before = self.files()
        self.assertEqual(self.workspace("--restore", backup), 1)
        self.assertIn("is a backup of enhanced-spaces", self.output)
        self.assertEqual(self.files(), before)

    def test_dry_run(self):
        self.install_what_it_needs()
        before = self.files()
        self.assertEqual(self.workspace("--dry-run"), 0, self.output)
        self.assertIn("layouts/main-popup.json", self.output)
        self.assertEqual(self.files(), before)


class WorkspaceViewInTodaysHerdr(WorkspaceView):
    older_herdr = False
    changed_blocks = ("sidebar-lists",)

    def test_applies_the_view(self):
        """Herdr's own look works with light and dark themes, so only the lists change."""
        self.install_what_it_needs()
        expected = self.layout()
        self.assertEqual(self.workspace(), 0, self.output)
        lists = find(expected, "sidebar-lists")
        spaces, agents, sessions = lists["children"]
        agents.update(size={"px": 42}, min=42, hidden=False)
        agents["content"]["props"] = {"part": "agents", "workspaceNav": True}
        spaces.update(size={"weight": 1}, min=0, hidden=False)
        spaces["content"]["props"] = {"part": "spaces", "workspaceTree": True}
        sessions.update(size={"weight": 1}, min=0, hidden=True)
        lists.update(children=[agents, spaces, sessions], resizable=False)
        self.assertEqual(self.layout(), expected)
        self.assertTrue(self.output.isascii(), self.output)

    def test_applies_the_view_without_the_blocks_it_does_not_change(self):
        self.install_what_it_needs()
        tree = self.layout()
        for name in ("work-body", "main"):
            find(tree, name)["id"] = f"my-{name}"
        self.show_own_layout(tree=tree)
        self.assertEqual(self.workspace(), 0, self.output)


if __name__ == "__main__":
    unittest.main()
