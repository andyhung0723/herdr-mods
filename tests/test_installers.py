"""Runs the real install.py files against a pretend Herdr folder and herdr-app command."""

import contextlib
import io
import json
import os
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]

# folder: (mod, shortcuts, block id that shows it in Herdr's main layout)
INSTALLERS = {
    "herdr-agents": ("enhanced-agents", [], "agents"),
    "herdr-chrome": ("enhanced-workspace-chrome", [], "brand"),
    "herdr-files": ("enhanced-files", [], "files"),
    "herdr-git": ("enhanced-git", ["ctrl-b g"], "changes"),
    "herdr-github": ("github-hub", ["ctrl-b shift-g"], None),
    "herdr-help": (
        "enhanced-help",
        ["ctrl-b h", "ctrl-b ?", "cmd-/", "cmd-shift-/"],
        None,
    ),
    "herdr-loadout": ("loadout", ["ctrl-b l"], None),
    "herdr-markdown": ("markdown-preview", ["ctrl-b m"], None),
    "herdr-popup": ("popup-terminal", ["ctrl-b t"], "popup-terminal-controller"),
    "herdr-quotas": ("agent-quotas", ["ctrl-b q"], "agent-quotas-sidebar"),
    "herdr-scratchpad": ("scratchpad", ["ctrl-b s"], "scratchpad-controller"),
    "herdr-services": ("services-inspector", ["ctrl-b shift-e"], "services"),
    "herdr-sessions": ("agent-sessions", [], "sessions"),
    "herdr-spaces": ("enhanced-spaces", [], "spaces"),
    "herdr-spectra": ("spectra-status", ["ctrl-b shift-s"], "spectra"),
    "herdr-status": ("enhanced-status", [], "status"),
    "herdr-tabs": ("enhanced-tabs", [], "tabs"),
    "herdr-todo": ("todo-list", ["ctrl-b o"], "todo"),
}
WITH_SHORTCUT = [folder for folder, (_, keys, _) in INSTALLERS.items() if keys]
ONLY_IN_LAYOUT = [
    "herdr-agents",
    "herdr-chrome",
    "herdr-files",
    "herdr-popup",
    "herdr-scratchpad",
    "herdr-sessions",
    "herdr-spaces",
    "herdr-status",
    "herdr-tabs",
]
# These go to another place in the main layout of an older Herdr
DIFFERENT_IN_OLDER_HERDR = ["herdr-chrome", "herdr-status"]
LOOK = ("background", "border", "radius", "shadow")
CLOCK = "enhanced-workspace-chrome"


def block(name, mod, **more):
    return {"id": name, "type": "block", "content": {"mod": mod, **more}}


NO_ROOM = {"id": "root", "type": "row", "children": [block("mine", "mine")]}


def main_layout():
    """The parts of Herdr 0.1.21's main layout that the installers look at."""
    panel = {"id": "panel-body", "type": "stack", "active": "files"}
    panel["children"] = [
        block("files", "files", props={"bare": True}),
        block("changes", "changes", props={"bare": True}),
    ]
    sheet = [
        {
            "id": "main",
            "type": "block",
            "content": {
                "tab": "active",
                "pane": {"header": {"content": {"mod": "sheet-pane"}, "height": 32}},
            },
        },
        {"id": "panel", "type": "column", "hidden": True, "children": [panel]},
    ]
    side = {
        name: {**block(name, "sheet-side", props={"part": part}), "size": size}
        for name, part, size in (
            ("sidebar-top", "top", {"px": 46}),
            ("spaces", "spaces", {"weight": 1}),
            ("agents", "agents", {"weight": 1}),
            ("sidebar-footer", "foot", {"px": 32}),
        )
    }
    lists = {"id": "sidebar-lists", "type": "column"}
    lists["children"] = [side["spaces"], side["agents"]]
    work = [
        {**block("tabs", "sheet-tabs"), "size": {"px": 46}, "window_drag": True},
        {
            "id": "work-body",
            "type": "row",
            "children": [{"id": "sheet", "type": "row", "children": sheet}],
        },
        {"id": "work-bottom", "type": "row", "size": {"px": 8}, "children": []},
    ]
    return {
        "id": "root",
        "type": "row",
        "background": "chrome",
        "children": [
            {
                "id": "sidebar",
                "type": "column",
                "min": 44,
                "children": [side["sidebar-top"], lists, side["sidebar-footer"]],
            },
            {"id": "work", "type": "column", "children": work},
        ],
    }


def older_main_layout():
    """The same for Herdr 0.1.11, where every part of the window was a mod of its own."""
    panel = {"id": "panel-body", "type": "stack", "active": "files"}
    panel["children"] = [block("files", "files"), block("changes", "changes")]
    header = {"content": {"mod": "pane"}, "height": 30}
    main = {
        "id": "main",
        "type": "block",
        "content": {"tab": "active", "pane": {"header": header, "gap": 12}},
    }
    chrome = "workspace-chrome"
    lists = {"id": "sidebar-lists", "type": "column"}
    lists["children"] = [
        {**block("spaces", "spaces"), "size": {"weight": 1}, "min": 90},
        {**block("agents", "agents"), "size": {"weight": 1}, "min": 90},
    ]
    footer = block("sidebar-footer", chrome, props={"footer": True})
    return {
        "id": "root",
        "type": "row",
        "background": "canvas",
        "children": [
            {
                "id": "sidebar",
                "type": "column",
                "min": 44,
                "background": "chrome",
                "children": [
                    {
                        **block("brand", chrome),
                        "size": {"px": 46},
                        "window_drag": True,
                    },
                    lists,
                    {**footer, "size": {"px": 69}},
                ],
            },
            {
                "id": "work",
                "type": "column",
                "children": [
                    {**block("tabs", "tabs"), "size": {"px": 42}, "window_drag": True},
                    {
                        "id": "work-body",
                        "type": "row",
                        "gap": 8,
                        "children": [
                            main,
                            {"id": "panel", "type": "column", "children": [panel]},
                        ],
                    },
                    {**block("status", "workspace-status"), "size": {"px": 28}},
                ],
            },
        ],
    }


KEYS = {
    "global": {"cmd-t": "tab.new", "cmd-/": "app.help", "cmd-shift-/": "app.help"},
    "terminal": {"cmd-c": "terminal.copy"},
}

HERDR_APP = """#!/bin/sh
printf '{"home": "%s", "args": ["%s", "%s"]}\\n' "$HERDR_APP_HOME" "$1" "$2" >> "$FAKE_LOG"
if [ "$1" = check ]; then
  [ -n "$FAKE_EDITS_DURING_CHECK" ] &&
    echo '{"global": {"cmd-j": "edited.meanwhile"}}' > "$FAKE_EDITS_DURING_CHECK"
  [ -z "$FAKE_CHECK_FAILS" ] && exit 0
  echo "main.js:1 is broken" >&2
  exit 1
fi
if [ -n "$FAKE_HERDR_CLOSED" ]; then
  echo "herdr-app: no Herdr window at $HERDR_APP_HOME" >&2
  exit 2
fi
layouts="$HERDR_APP_HOME/layouts"
case "$2" in
  layout.clone)
    if [ -e "$layouts/$6.json" ] || [ -e "$layouts/.state/$6.json" ]; then
      echo "herdr-app: $6 is taken" >&2
      exit 1
    fi
    mkdir -p "$layouts/.state"
    echo '{}' > "$layouts/.state/$6.json"
    shown=$6
    sed '1s/{/{"cloned_from": {"name": "main"},/' "$layouts/$4.json" > "$layouts/$6.json" ;;
  layout.switch) shown=$4 ;;
esac
printf '{\\n  "layout": "%s"\\n}\\n' "$shown" > "$HERDR_APP_HOME/shared.json"
"""


# Without these, the tests would build and start the real program on a Mac
SWIFTC = """#!/bin/sh
echo "swiftc $*" >> "$FAKE_TOOLS_LOG"
if [ -n "$FAKE_SWIFTC_FAILS" ]; then
  echo "half a program" > "$4"
  [ "$FAKE_SWIFTC_FAILS" = quietly ] || echo "no developer tools were found" >&2
  exit 1
fi
{ echo "built from"; cat "$2"; } > "$4"
chmod +x "$4"
"""
LAUNCHCTL = """#!/bin/sh
echo "launchctl $*" >> "$FAKE_TOOLS_LOG"
case "$1" in
  print) [ -e "$HOME/helper-is-running" ] ;;
  bootout) [ -n "$FAKE_BOOTOUT_FAILS" ] || rm -f "$HOME/helper-is-running" ;;
  bootstrap)
    if [ -n "$FAKE_BOOTSTRAP_FAILS" ]; then
      echo "Bootstrap failed: 5" >&2
      exit 5
    fi
    : > "$HOME/helper-is-running" ;;
esac
"""


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def nodes(layout):
    yield layout
    for child in layout.get("children", []):
        yield from nodes(child)


def find(layout, name):
    return next((node for node in nodes(layout) if node["id"] == name), None)


def mods_in(layout):
    return [
        node["content"]["mod"]
        for node in nodes(layout)
        if "mod" in node.get("content", {})
    ]


class InstallerTest(unittest.TestCase):
    def setUp(self):
        self.new_computer()

    def new_computer(self, older_herdr=False):
        """A home folder where Herdr has been opened once and shows its own main layout."""
        self.main_layout = older_main_layout if older_herdr else main_layout
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.user = Path(folder.name).resolve()
        self.home = self.user / ".config" / "herdr-app"
        self.bin = self.user / "bin"
        self.log = self.user / "herdr-app.log"
        self.tools_log = self.user / "tools.log"
        self.make_herdr_folder(self.home)
        self.command("herdr-app", HERDR_APP)
        self.command("node", "#!/bin/sh\necho v24.1.0\n")
        self.command("swiftc", SWIFTC)
        self.command("launchctl", LAUNCHCTL)
        self.loadout = self.user / "code" / "agent-loadout"
        (self.loadout / "bin").mkdir(parents=True)
        (self.loadout / "bin" / "loadout.js").write_text("")
        self.log.write_text("")
        self.tools_log.write_text("")

    def make_herdr_folder(self, home, layout="main"):
        write_json(home / "layouts" / "main.json", self.main_layout())
        write_json(
            home / "installed.json",
            {"layout:main": {}, "layout:terminals": {}, "layout:win98": {}},
        )
        write_json(home / "shared.json", {"layout": layout})
        write_json(home / "keys.json", KEYS)
        if layout != "main":
            write_json(home / "layouts" / f"{layout}.json", self.main_layout())

    def show_own_layout(self, name="main-popup", tree=None):
        write_json(self.home / "layouts" / f"{name}.json", tree or self.main_layout())
        write_json(self.home / "shared.json", {"layout": name})

    def make_last_write_fail(self):
        """keys.json is written last, and replacing it needs a new file in the Herdr folder."""
        (self.home / "backups").mkdir()
        (self.home / "mods").mkdir()
        self.home.chmod(0o555)
        self.addCleanup(self.home.chmod, 0o755)

    @contextlib.contextmanager
    def just_before_writing(self, name, action):
        """Every write ends by moving a finished file to its place, so that is where to step in."""
        move, waiting = Path.replace, [action]

        def step_in(path, target):
            if name in str(target) and waiting:
                waiting.pop()()
            return move(path, target)

        with patch.object(Path, "replace", step_in):
            yield
        self.assertFalse(waiting, f"{name} was never written")

    def make_backups_fail(self):
        (self.home / "backups").mkdir(exist_ok=True)
        (self.home / "backups").chmod(0o555)
        self.addCleanup((self.home / "backups").chmod, 0o755)

    def command(self, name, text):
        self.bin.mkdir(exist_ok=True)
        (self.bin / name).write_text(text)
        (self.bin / name).chmod(0o755)

    def run_installer(
        self, folder, *options, script="install.py", platform="darwin", **env
    ):
        if (
            folder == "herdr-loadout"
            and "--loadout-repo" not in options
            and not env.pop("find_loadout", False)
        ):
            options += ("--loadout-repo", str(self.loadout))
        output = io.StringIO()
        environment = {
            "HOME": str(self.user),
            "PATH": f"{self.bin}:/usr/bin:/bin",
            "FAKE_LOG": str(self.log),
            "FAKE_TOOLS_LOG": str(self.tools_log),
            **env,
        }
        script = ROOT / folder / script
        with (
            patch.dict(os.environ, environment, clear=True),
            patch.object(sys, "platform", platform),
            patch.object(sys, "argv", [str(script), *options]),
            patch.object(sys, "path", [str(script.parent), *sys.path]),
            contextlib.redirect_stdout(output),
            contextlib.redirect_stderr(output),
            self.assertRaises(SystemExit) as stopped,
        ):
            runpy.run_path(str(script), run_name="__main__")
        self.output = output.getvalue()
        return stopped.exception.code

    def install(self, folder, *options, **env):
        self.assertEqual(
            self.run_installer(folder, *options, **env), 0, f"{folder}\n{self.output}"
        )

    def assert_stops(self, folder, *options, says, home=None, **env):
        home = home or self.home
        before = self.files(home)
        self.assertNotEqual(
            self.run_installer(folder, *options, **env),
            0,
            f"{folder} did not stop\n{self.output}",
        )
        self.assertEqual(
            self.files(home), before, f"{folder} changed something before it stopped"
        )
        self.assertIn(says, self.output, folder)

    def files(self, home=None, skip=()):
        home = home or self.home
        return {
            str(path.relative_to(home)): path.read_bytes() if path.is_file() else None
            for path in sorted(home.rglob("*"))
            if path.relative_to(home).parts[0] not in skip
        }

    def layout(self, name="main-popup"):
        return read_json(self.home / "layouts" / f"{name}.json")

    def keys(self, section="global"):
        return read_json(self.home / "keys.json").get(section, {})

    def bind(self, key, action, section="global"):
        keys = read_json(self.home / "keys.json")
        keys.setdefault(section, {})[key] = action
        write_json(self.home / "keys.json", keys)

    def tools_used(self):
        return self.tools_log.read_text().splitlines()

    def calls(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def backups(self):
        return sorted((self.home / "backups").glob("*/manifest.json"))

    def each_installer(self, folders=INSTALLERS):
        """Gives every installer a new computer. A failure names the installer it happened with."""
        for folder in folders:
            for older_herdr in (False, True):
                if older_herdr and folder not in DIFFERENT_IN_OLDER_HERDR:
                    continue
                self.new_computer(older_herdr)
                self.testing = f"{folder}, older Herdr" if older_herdr else folder
                yield folder, *INSTALLERS[folder]

    def _formatMessage(self, msg, standard):
        return (
            f"[{getattr(self, 'testing', '')}] {super()._formatMessage(msg, standard)}"
        )


class EverythingIsCheckedFirst(InstallerTest):
    def test_no_herdr_app_command(self):
        for folder, *_ in self.each_installer():
            self.show_own_layout()
            (self.bin / "herdr-app").unlink()
            self.assert_stops(folder, says="herdr-app")

    def test_mod_does_not_pass_its_check(self):
        for folder, *_ in self.each_installer():
            self.assert_stops(folder, says="main.js:1 is broken", FAKE_CHECK_FAILS="1")

    def test_unreadable_layout(self):
        self.show_own_layout()
        (self.home / "layouts" / "main-popup.json").write_text("{ not json")
        self.assert_stops("herdr-git", says="main-popup.json")

    def test_unreadable_keys(self):
        for broken in ("{ not json", "[]", '{"global": []}'):
            (self.home / "keys.json").write_text(broken)
            self.assert_stops("herdr-git", says="keys.json")

    # Herdr adds its own shortcuts only when there is no keys.json, so writing one here would lose them all
    def test_missing_keys(self):
        (self.home / "keys.json").unlink()
        self.assert_stops("herdr-git", says="Open Herdr")

    def test_no_herdr_folder(self):
        nowhere = self.user / "nowhere"
        self.assertNotEqual(self.run_installer("herdr-git", "--home", str(nowhere)), 0)
        self.assertFalse(nowhere.exists())

    def test_linked_files(self):
        for name in ("keys.json", "layouts/main-popup.json", "mods"):
            with self.subTest(name):
                self.new_computer()
                self.show_own_layout()
                target, path = self.user / "linked", self.home / name
                path.rename(target) if path.exists() else target.mkdir()
                path.symlink_to(target)
                before = self.files(target) if target.is_dir() else target.read_bytes()
                self.assert_stops("herdr-git", says="link")
                self.assertEqual(
                    self.files(target) if target.is_dir() else target.read_bytes(),
                    before,
                )

    def test_failed_write_puts_everything_back(self):
        self.show_own_layout()
        self.make_last_write_fail()
        self.assert_stops("herdr-git", says="put back")

    def test_something_else_is_where_the_mod_goes(self):
        (self.home / "mods").mkdir()
        (self.home / "mods" / "enhanced-git").write_text("not a folder")
        self.assert_stops("herdr-git", says="enhanced-git")

    def test_file_edited_while_installing(self):
        self.show_own_layout()
        code = self.run_installer(
            "herdr-git", FAKE_EDITS_DURING_CHECK=str(self.home / "keys.json")
        )
        self.assertNotEqual(code, 0)
        self.assertEqual(self.keys(), {"cmd-j": "edited.meanwhile"})
        self.assertEqual(self.layout(), self.main_layout())
        self.assertFalse((self.home / "mods" / "enhanced-git").exists())

    def test_shortcuts_edited_while_the_backup_is_made(self):
        self.show_own_layout()
        (self.home / "mods").mkdir()
        before = self.files(skip=("backups",))
        edited = {"global": {"cmd-j": "edited.meanwhile"}}
        edit = lambda: write_json(self.home / "keys.json", edited)
        for step in ("backups/", "mods/enhanced-git/main.js"):
            with self.just_before_writing(step, edit):
                self.assertEqual(self.run_installer("herdr-git"), 1)
            self.assertEqual(read_json(self.home / "keys.json"), edited, step)
            write_json(self.home / "keys.json", KEYS)
            self.assertEqual(self.files(skip=("backups",)), before, step)

    def test_failed_write_leaves_files_it_did_not_write_alone(self):
        self.show_own_layout()
        edited = {"global": {"cmd-j": "edited.meanwhile"}}

        def edit_and_fail():
            write_json(self.home / "keys.json", edited)
            raise OSError("disk full")

        with self.just_before_writing("mods/enhanced-git/", edit_and_fail):
            self.assertEqual(self.run_installer("herdr-git"), 1)
        self.assertIn("disk full", self.output)
        self.assertEqual(read_json(self.home / "keys.json"), edited)

    def test_failed_write_leaves_what_was_already_in_the_folder(self):
        self.show_own_layout()
        write_json(self.home / "mods" / "enhanced-git" / "jsconfig.json", {})
        before = self.files(skip=("backups",))

        def fail():
            raise OSError("disk full")

        for step in ("enhanced-git/mod.json", "herdr-app/keys.json"):
            with self.just_before_writing(step, fail):
                self.assertEqual(self.run_installer("herdr-git"), 1)
            self.assertIn("Everything was put back", self.output)
            self.assertEqual(self.files(skip=("backups",)), before, step)

    def test_failed_write_keeps_what_herdr_added_to_the_new_folder(self):
        self.show_own_layout()
        added = self.home / "mods" / "enhanced-git" / "gpui-kit.d.ts"

        def fail():
            added.write_text("from Herdr")
            raise OSError("disk full")

        with self.just_before_writing("herdr-app/keys.json", fail):
            self.assertEqual(self.run_installer("herdr-git"), 1)
        self.assertIn("Everything was put back", self.output)
        self.assertEqual([file.name for file in added.parent.iterdir()], [added.name])

    def test_failed_write_keeps_an_edit_made_after_the_installer_wrote_the_file(self):
        self.show_own_layout()
        mine = {**self.main_layout(), "background": "mine"}

        def edit_and_fail():
            write_json(self.home / "layouts" / "main-popup.json", mine)
            raise OSError("disk full")

        with self.just_before_writing("herdr-app/keys.json", edit_and_fail):
            self.assertEqual(self.run_installer("herdr-git"), 1)
        self.assertEqual(self.layout(), mine)
        self.assertNotIn("Everything was put back", self.output)
        self.assertIn("main-popup.json", self.output)
        self.assertEqual(len(self.backups()), 1)

    def test_files_panel_removed_while_installing_markdown(self):
        self.show_own_layout()
        panel = self.home / "mods" / "enhanced-files" / "main.js"
        panel.parent.mkdir(parents=True)
        panel.write_text("")
        with self.just_before_writing("backups/", panel.unlink):
            self.assertEqual(self.run_installer("herdr-markdown"), 1)
        self.assertNotIn("enhanced-files", mods_in(self.layout()))

    def test_linked_backup_folder(self):
        self.show_own_layout()
        elsewhere = self.user / "elsewhere"
        elsewhere.mkdir()
        (self.home / "backups").symlink_to(elsewhere)
        self.assert_stops("herdr-git", says="link")
        self.assertEqual(list(elsewhere.iterdir()), [])
        write_json(self.home / "shared.json", {"layout": "main"})
        (self.home / "layouts" / "main-popup.json").unlink()
        self.log.write_text("")
        self.assert_stops("herdr-git", says="link")
        self.assertEqual({call["args"][0] for call in self.calls()}, {"check"})

    def test_failed_backup_leaves_nothing_behind(self):
        self.show_own_layout()

        def fail():
            raise OSError("disk full")

        with self.just_before_writing("backups/", fail):
            self.assertEqual(self.run_installer("herdr-git"), 1)
        self.assertEqual(list((self.home / "backups").iterdir()), [])

    def test_layout_with_unusual_blocks(self):
        for children in (None, 5, "text", [None], [{"id": "a", "children": None}]):
            tree = self.main_layout()
            find(tree, "panel-body")["children"] = children
            self.show_own_layout(tree=tree)
            for folder in ("herdr-todo", "herdr-popup"):
                self.assert_stops(folder, says="main-popup.json")
            self.assert_stops("herdr-quotas", "--remove-widget", says="main-popup.json")


class ChoosingTheLayout(InstallerTest):
    def test_copies_main_when_there_is_no_own_layout(self):
        for folder, mod, _, shown_by in self.each_installer():
            if not shown_by:
                continue
            main = (self.home / "layouts" / "main.json").read_bytes()
            self.install(folder)
            self.assertEqual(find(self.layout(), shown_by)["content"]["mod"], mod)
            self.assertEqual(
                read_json(self.home / "shared.json")["layout"], "main-popup"
            )
            self.assertEqual((self.home / "layouts" / "main.json").read_bytes(), main)
            self.assertIn("layout.switch --name main", self.output)

    def test_mods_without_a_block_do_not_copy_a_layout(self):
        for folder in ("herdr-github", "herdr-help", "herdr-loadout", "herdr-markdown"):
            self.install(folder)
        self.assertFalse((self.home / "layouts" / "main-popup.json").exists())
        self.assertEqual({call["args"][0] for call in self.calls()}, {"check"})

    def test_herdr_is_closed(self):
        self.assert_stops("herdr-git", says="Open Herdr", FAKE_HERDR_CLOSED="1")

    def test_does_not_copy_when_something_else_is_wrong(self):
        self.bind("ctrl-b g", "my.action")
        self.assert_stops("herdr-git", says="my.action")
        self.assertNotIn("do", [call["args"][0] for call in self.calls()])

    def assert_only_the_copy_was_made(self, before):
        """Herdr may refuse to use the name of a deleted layout, so the copy has to stay."""
        copied = "main-popup is a copy of Herdr's main layout. To go back:"
        self.assertIn(copied, self.output)
        self.assertNotIn("Nothing was changed", self.output)
        copy = self.layout()
        self.assertEqual(copy.pop("cloned_from"), {"name": "main"})
        self.assertEqual(copy, self.layout("main"))
        after = self.files(skip=("backups", "mods", "shared.json"))
        self.assertEqual({name: after[name] for name in before}, before)
        self.assertFalse(list((self.home / "backups").glob("*/*")))

    def test_failed_write_leaves_a_plain_copy_for_the_next_try(self):
        before = self.files(skip=("shared.json",))
        self.make_last_write_fail()
        self.assertEqual(self.run_installer("herdr-git"), 1)
        self.home.chmod(0o755)
        self.assertIn("put back", self.output)
        self.assert_only_the_copy_was_made(before)
        self.install("herdr-git")
        self.assertIn("enhanced-git", mods_in(self.layout()))

    def test_no_backup_possible(self):
        before = self.files(skip=("shared.json",))
        self.make_backups_fail()
        self.assertEqual(self.run_installer("herdr-git"), 1)
        self.assert_only_the_copy_was_made(before)

    def test_herdr_fails_after_it_made_the_copy(self):
        before = self.files(skip=("shared.json",))
        failing = HERDR_APP + 'if [ "$2" = layout.clone ]; then exit 1; fi\n'
        self.command("herdr-app", failing)
        self.assertEqual(self.run_installer("herdr-git"), 1)
        self.assert_only_the_copy_was_made(before)

    def test_herdr_refuses_the_name(self):
        write_json(self.home / "layouts" / ".state" / "main-popup.json", {})
        self.assert_stops("herdr-git", says="Duplicate layout")
        self.assertIn("main-popup is taken", self.output)
        self.assertIn("Nothing was changed", self.output)

    def test_herdr_changes_the_shortcuts_while_copying(self):
        added = json.dumps({**KEYS, "layout:main-popup": {"cmd-j": "added.by.herdr"}})
        self.command(
            "herdr-app", HERDR_APP + f"echo '{added}' > \"$HERDR_APP_HOME/keys.json\"\n"
        )
        self.install("herdr-popup")
        self.assertEqual(
            self.keys("layout:main-popup"),
            {"cmd-j": "added.by.herdr", "ctrl-b t": "popup-terminal.toggle"},
        )

    def test_mod_from_before_goes_into_the_new_layout(self):
        older = self.home / "mods" / "enhanced-git" / "main.js"
        older.parent.mkdir(parents=True)
        older.write_text("older version")
        self.install("herdr-git")
        self.assertIn("enhanced-git", mods_in(self.layout()))

    def test_files_panel_removed_while_herdr_copies(self):
        panel = self.home / "mods" / "enhanced-files" / "main.js"
        panel.parent.mkdir(parents=True)
        panel.write_text("")
        self.command(
            "herdr-app", HERDR_APP + f'[ "$2" != layout.clone ] || rm "{panel}"\n'
        )
        self.assertEqual(self.run_installer("herdr-markdown"), 1)
        self.assertNotIn("enhanced-files", mods_in(self.layout()))

    def test_copy_has_no_place_for_the_mod(self):
        self.command(
            "herdr-app",
            HERDR_APP.replace("sed '1s/{/", 'sed \'s/"files"/"other"/; 1s/{/'),
        )
        self.assertEqual(self.run_installer("herdr-files"), 1)
        self.assertIn("has no place for enhanced-files", self.output)
        self.assertFalse((self.home / "mods" / "enhanced-files").exists())

    def test_tells_how_to_go_back_to_the_layout_that_was_on_screen(self):
        write_json(self.home / "shared.json", {"layout": "terminals"})
        self.install("herdr-git")
        self.assertIn("layout.switch --name terminals", self.output)
        self.assertNotIn("isn't on screen", self.output)

    def test_herdr_writes_an_unreadable_copy(self):
        broken = HERDR_APP.replace("sed '1s/{/", "sed '1s/{/not json ")
        self.command("herdr-app", broken)
        self.assertEqual(self.run_installer("herdr-git"), 1)
        self.assertIn("Can't read", self.output)
        self.assertFalse((self.home / "mods" / "enhanced-git").exists())

    def test_uses_the_layout_on_screen(self):
        self.show_own_layout("main-popup")
        self.show_own_layout("mine")
        self.install("herdr-git")
        self.assertIn("enhanced-git", mods_in(self.layout("mine")))
        self.assertEqual(self.layout("main-popup"), self.main_layout())

    def test_main_popup_exists_but_is_not_on_screen(self):
        self.show_own_layout()
        write_json(self.home / "shared.json", {"layout": "main"})
        self.install("herdr-git")
        self.assertIn("enhanced-git", mods_in(self.layout()))
        self.assertIn("herdr-app do layout.switch --name main-popup", self.output)

    def test_named_layout(self):
        self.show_own_layout("other")
        self.show_own_layout("mine")
        self.install("herdr-git", "--layout", "other")
        self.assertIn("enhanced-git", mods_in(self.layout("other")))
        self.assertEqual(self.layout("mine"), self.main_layout())

    def test_named_layout_cannot_be_used(self):
        self.show_own_layout("mine")
        for name in ("main", "win98", "nope", "../keys"):
            for folder in ("herdr-git", "herdr-github"):
                self.assert_stops(folder, "--layout", name, says="mine")


class ShowingTheMod(InstallerTest):
    def test_only_adds_its_own_block(self):
        for folder, mod, _, shown_by in self.each_installer():
            self.show_own_layout()
            self.install(folder)
            layout = self.layout()
            if not shown_by:
                self.assertEqual(layout, self.main_layout())
                continue
            self.assertEqual(find(layout, shown_by)["content"]["mod"], mod)
            before = [node["id"] for node in nodes(self.main_layout())]
            ids = [node["id"] for node in nodes(layout)]
            added = [name for name in ids if name not in before]
            expected = [] if shown_by in before else [shown_by]
            if folder == "herdr-tabs":
                expected.append("tool-dock")
            self.assertEqual(added, expected)
            removed = [name for name in before if name not in ids]
            takes_the_gap = folder == "herdr-status" and shown_by not in before
            self.assertEqual(removed, ["work-bottom"] if takes_the_gap else [])
            self.assertEqual(
                [name for name in ids if name not in added],
                [name for name in before if name not in removed],
            )
            # In an older Herdr, the clock also draws the footer
            draws_footer = folder == "herdr-chrome" and shown_by in before
            changed = {shown_by, *(["sidebar-footer"] if draws_footer else [])}
            for node in nodes(self.main_layout()):
                if node["id"] not in {*changed, *removed}:
                    now = find(layout, node["id"])
                    self.assertEqual(now.get("content"), node.get("content"))
            self.assertEqual(mods_in(layout).count(mod), len(changed))

    def test_first_install_keeps_the_look_of_the_layout(self):
        for folder, *_ in self.each_installer():
            self.show_own_layout()
            self.install(folder)
            layout = self.layout()
            for node in nodes(self.main_layout()):
                if node["id"] == "work-bottom" and folder == "herdr-status":
                    continue
                now = {**find(layout, node["id"])}
                for part in (now, node):
                    part.pop("children", None)
                if node["id"] == "brand":
                    self.assertEqual(now.pop("size"), {"px": 106})
                    del node["size"]
                if "mod" in node.get("content", {}):
                    del now["content"]["mod"], node["content"]["mod"]
                self.assertEqual(now, node)
            known = {node["id"] for node in nodes(self.main_layout())}
            for node in nodes(layout):
                if node["id"] not in known:
                    self.assertFalse(set(LOOK) & set(node), node)

    def test_no_room_and_no_other_way_to_open_it(self):
        for folder, mod, *_ in self.each_installer(ONLY_IN_LAYOUT):
            self.show_own_layout(tree=NO_ROOM)
            says = f"Layout main-popup has no place for {mod}"
            self.assert_stops(folder, says=says)
            self.assertEqual(self.tools_used(), [])

    def test_status_bar_replaces_the_gap_below_the_terminals(self):
        self.show_own_layout()
        self.install("herdr-status")
        self.assertEqual(
            find(self.layout(), "work")["children"][-1],
            {**block("status", "enhanced-status"), "size": {"px": 32}},
        )

    def test_status_bar_keeps_the_invisible_blocks_below_it(self):
        tree = self.main_layout()
        find(tree, "work")["children"].append({**block("mine", "mine"), "hidden": True})
        self.show_own_layout(tree=tree)
        self.install("herdr-popup")
        self.install("herdr-status")
        rows = [node["id"] for node in find(self.layout(), "work")["children"]]
        self.assertEqual(rows[-3:], ["status", "mine", "popup-terminal-controller"])

    def test_clock_goes_below_the_row_of_herdr(self):
        self.show_own_layout()
        self.install("herdr-chrome")
        top, clock, lists, _ = find(self.layout(), "sidebar")["children"]
        self.assertEqual((top["id"], lists["id"]), ("sidebar-top", "sidebar-lists"))
        self.assertEqual(clock, {**block("brand", CLOCK), "size": {"px": 86}})

    def test_everything_fits_in_a_new_herdr(self):
        self.show_own_layout()
        for folder in INSTALLERS:
            self.install(folder)
        shown = mods_in(self.layout())
        for folder, (mod, _, shown_by) in INSTALLERS.items():
            if shown_by:
                self.assertIn(mod, shown)
        self.assertIsNone(find(self.layout(), "work-bottom"))

    def assert_no_place(self, folder, change):
        """Changes the main layout of today's Herdr first."""
        self.new_computer()
        tree = self.main_layout()
        change(tree)
        self.show_own_layout(tree=tree)
        self.assert_stops(folder, says=f"has no place for {INSTALLERS[folder][0]}")
        self.assertEqual(self.tools_used(), [])

    def test_no_place_for_the_status_bar(self):
        def gap(tree):
            return find(tree, "work")["children"][-1]

        def add_to_gap(tree):
            gap(tree)["children"].append(block("mine", "mine"))

        def show_in_gap(tree):
            gap(tree).update(block("work-bottom", "mine"))

        def add_below(tree):
            find(tree, "work")["children"].append(block("mine", "mine"))

        def move_above_the_terminals(tree):
            rows = find(tree, "work")["children"]
            rows.insert(1, rows.pop())

        def move_the_gap(tree):
            find(tree, "sidebar")["children"].append(
                find(tree, "work")["children"].pop()
            )

        def name_another_block_status(tree):
            find(tree, "sidebar-lists")["children"].append(block("status", "mine"))

        for change in (
            lambda tree: gap(tree).update(id="renamed"),
            add_to_gap,
            show_in_gap,
            add_below,
            move_above_the_terminals,
            lambda tree: find(tree, "work").update(type="row"),
            move_the_gap,
            name_another_block_status,
        ):
            self.assert_no_place("herdr-status", change)

    def test_no_place_for_the_clock(self):
        def move_the_row(tree):
            find(tree, "work")["children"].insert(
                0, find(tree, "sidebar")["children"].pop(0)
            )

        def name_another_block_brand(tree):
            find(tree, "sidebar-lists")["children"].append(block("brand", "mine"))

        for change in (
            lambda tree: find(tree, "sidebar").update(id="renamed"),
            lambda tree: find(tree, "sidebar").update(type="row"),
            lambda tree: find(tree, "sidebar-top")["content"].update(mod="mine"),
            lambda tree: find(tree, "sidebar-top")["content"]["props"].update(
                part="foot"
            ),
            lambda tree: find(tree, "sidebar-top")["content"].update(props=None),
            move_the_row,
            name_another_block_brand,
        ):
            self.assert_no_place("herdr-chrome", change)

    def test_replaces_every_block_of_the_panel_it_stands_in_for(self):
        tree = self.main_layout()
        tree["children"].append(block("second-files", "files"))
        self.show_own_layout(tree=tree)
        self.install("herdr-files")
        self.assertEqual(mods_in(self.layout()).count("enhanced-files"), 2)

    def put_in_an_older_version(self, mod):
        (self.home / "mods" / mod).mkdir(parents=True)
        (self.home / "mods" / mod / "main.js").write_text("older version")

    def test_no_room_for_a_mod_that_an_earlier_installer_only_copied(self):
        for folder in DIFFERENT_IN_OLDER_HERDR:
            mod = INSTALLERS[folder][0]
            self.new_computer()
            self.show_own_layout(tree=NO_ROOM)
            self.put_in_an_older_version(mod)
            self.assert_stops(folder, says=f"has no place for {mod}")

    def test_no_room_for_an_update_of_the_other_mods(self):
        for folder in ("herdr-files", "herdr-popup", "herdr-scratchpad"):
            mod = INSTALLERS[folder][0]
            self.new_computer()
            self.show_own_layout(tree=NO_ROOM)
            self.put_in_an_older_version(mod)
            self.install(folder, *([] if folder == "herdr-files" else ["--no-key"]))
            main = self.home / "mods" / mod / "main.js"
            self.assertNotEqual(main.read_text(), "older version")
            self.assertIn("has no place for it", self.output)
            self.assertNotIn("--layout main-popup", self.output)

    def test_no_room_in_main_but_a_layout_of_the_user_shows_it(self):
        for folder in DIFFERENT_IN_OLDER_HERDR:
            mod = INSTALLERS[folder][0]
            self.new_computer()
            write_json(self.home / "layouts" / "main.json", NO_ROOM)
            self.put_in_an_older_version(mod)
            older = older_main_layout()
            find(older, INSTALLERS[folder][2])["content"]["mod"] = mod
            write_json(self.home / "layouts" / "second.json", older)
            self.install(folder)
            main = self.home / "mods" / mod / "main.js"
            self.assertNotEqual(main.read_text(), "older version")
            self.assertIn("layout main, which has no place for it", self.output)
            self.assert_stops(folder, "--layout", "main", says="comes with Herdr")
            self.show_own_layout(tree=NO_ROOM)
            says = f"has no place for {mod}"
            self.assert_stops(folder, "--layout", "main-popup", says=says)

    def test_no_room_here_but_another_layout_shows_it(self):
        for folder in DIFFERENT_IN_OLDER_HERDR:
            mod = INSTALLERS[folder][0]
            self.new_computer()
            self.put_in_an_older_version(mod)
            older = older_main_layout()
            find(older, INSTALLERS[folder][2])["content"]["mod"] = mod
            self.show_own_layout("second", tree=older)
            self.show_own_layout(tree=NO_ROOM)
            self.install(folder)
            main = self.home / "mods" / mod / "main.js"
            self.assertNotEqual(main.read_text(), "older version")
            self.assertIn("has no place for it", self.output)
            self.assertNotIn("--layout main-popup", self.output)

    def test_no_room_but_the_shortcut_still_opens_it(self):
        for folder in (
            "herdr-git",
            "herdr-quotas",
            "herdr-services",
            "herdr-spectra",
            "herdr-todo",
        ):
            self.new_computer()
            bare = {
                "id": "root",
                "type": "row",
                "children": [block("spaces", "spaces")],
            }
            self.show_own_layout(tree=bare)
            self.install(folder)
            mod, (key,), _ = INSTALLERS[folder]
            self.assertEqual(self.layout(), bare)
            self.assertEqual(self.keys()[key], f"mod.open:{mod}")
            self.assertIn("isn't in layout main-popup", self.output)
            self.assertIn(key, self.output)

    def test_no_room_and_no_shortcut(self):
        bare = {"id": "root", "type": "row", "children": [block("spaces", "spaces")]}
        self.show_own_layout(tree=bare)
        self.install("herdr-git")
        self.assertIn("Open it with ctrl-b g", self.output)
        self.new_computer()
        self.show_own_layout(tree=bare)
        self.install("herdr-git", "--no-key")
        self.assertNotIn("Open it with", self.output)
        self.assertIn("It has no shortcut", self.output)

    def test_no_room_in_main_uses_the_shortcuts_of_the_layout_on_screen(self):
        bare = {"id": "root", "type": "row", "children": [block("spaces", "spaces")]}
        write_json(self.home / "layouts" / "main.json", bare)
        self.bind("ctrl-b g", "tab.new", "layout:main")
        self.assert_stops("herdr-git", says="ctrl-b g (layout:main)")
        self.install("herdr-git", "--key", "ctrl-b j")
        self.assertIn("isn't in layout main,", self.output)
        self.assertIn("Open it with ctrl-b j", self.output)
        self.assertNotIn("main-popup", self.output)
        (self.home / "mods" / "enhanced-git" / "main.js").write_text("older version")
        self.install("herdr-git")
        self.assertNotIn("--layout", self.output)

    def test_no_layout_is_copied_for_nothing(self):
        bare = {"id": "root", "type": "row", "children": [block("spaces", "spaces")]}
        write_json(self.home / "layouts" / "main.json", bare)
        self.install("herdr-git")
        self.assertFalse((self.home / "layouts" / "main-popup.json").exists())
        self.assertIn("ctrl-b g", self.keys())

    def test_panel_id_used_by_another_mod(self):
        tree = self.main_layout()
        find(tree, "panel-body")["children"].append(block("todo", "someone-elses-todo"))
        self.show_own_layout(tree=tree)
        self.install("herdr-todo")
        self.assertEqual(self.layout(), tree)
        self.assertIn("isn't in layout main-popup", self.output)

    def test_panel_button_comes_from_herdr_tabs(self):
        self.show_own_layout()
        self.install("herdr-todo")
        self.assertIn("herdr-tabs", self.output)
        tree = self.main_layout()
        tree["children"].append(block("tool-dock", "tool-dock"))
        self.new_computer()
        self.show_own_layout(tree=tree)
        self.install("herdr-todo")
        self.assertNotIn("herdr-tabs", self.output)

    def test_markdown_only_uses_the_files_panel_when_it_is_installed(self):
        self.show_own_layout()
        self.install("herdr-markdown")
        self.assertEqual(self.layout(), self.main_layout())
        self.new_computer()
        self.show_own_layout()
        (self.home / "mods" / "enhanced-files").mkdir(parents=True)
        (self.home / "mods" / "enhanced-files" / "main.js").write_text("")
        self.install("herdr-markdown")
        self.assertEqual(
            find(self.layout(), "files")["content"]["mod"], "enhanced-files"
        )


class Shortcuts(InstallerTest):
    def test_sets_the_documented_shortcuts(self):
        for folder, mod, keys, _ in self.each_installer(WITH_SHORTCUT):
            self.show_own_layout()
            self.install(folder)
            section = "layout:main-popup" if folder == "herdr-popup" else "global"
            action = (
                f"{mod}.toggle"
                if folder in ("herdr-popup", "herdr-scratchpad")
                else f"mod.open:{mod}"
            )
            for key in keys:
                self.assertEqual(self.keys(section)[key], action)
            self.assertEqual(self.keys()["cmd-t"], "tab.new")
            self.assertEqual(self.keys("terminal"), KEYS["terminal"])

    def test_stops_when_the_shortcut_is_taken(self):
        for section in ("global", "terminal", "layout:main-popup"):
            for folder, _, keys, _ in self.each_installer(WITH_SHORTCUT):
                self.show_own_layout()
                self.bind(keys[-1], "my.action", section)
                self.assert_stops(folder, says="my.action")
                self.assertIn("--key", self.output)
                self.assertIn("--no-key", self.output)

    def test_shortcut_taken_in_another_layout_does_not_matter(self):
        self.show_own_layout()
        self.bind("ctrl-b g", "legacy.goto", "layout:legacy")
        self.install("herdr-git")

    def test_pick_another_shortcut(self):
        for folder, _, keys, _ in self.each_installer(WITH_SHORTCUT):
            self.show_own_layout()
            for key in keys:
                self.bind(key, "my.action")
            self.install(folder, "--key", "Ctrl+B J")
            section = "layout:main-popup" if folder == "herdr-popup" else "global"
            self.assertIn("ctrl-b j", self.keys(section))
            for key in keys:
                self.assertEqual(self.keys()[key], "my.action")

    def test_install_without_a_shortcut(self):
        for folder, _, keys, _ in self.each_installer(WITH_SHORTCUT):
            self.show_own_layout()
            self.bind(keys[0], "my.action")
            before = read_json(self.home / "keys.json")
            self.install(folder, "--no-key")
            self.assertEqual(read_json(self.home / "keys.json"), before)

    def test_only_help_replaces_the_help_that_comes_with_herdr(self):
        self.show_own_layout()
        self.assert_stops("herdr-git", "--key", "cmd-/", says="app.help")
        self.install("herdr-help")
        self.assertEqual(self.keys()["cmd-/"], "mod.open:enhanced-help")

    def test_keeps_the_shortcut_the_user_chose(self):
        for action in (
            "mod.open:enhanced-git",
            {"command": "mod.open", "args": {"name": "enhanced-git"}},
        ):
            self.new_computer()
            self.show_own_layout()
            self.bind("ctrl-b j", action)
            self.install("herdr-git")
            self.assertNotIn("ctrl-b g", self.keys())
            self.assertEqual(self.keys()["ctrl-b j"], action)

    def test_shortcut_the_layout_uses_for_something_else_does_not_count(self):
        self.show_own_layout()
        self.bind("ctrl-b j", "mod.open:enhanced-git")
        self.bind("ctrl-b j", "tab.new", "layout:main-popup")
        self.install("herdr-git")
        self.assertEqual(self.keys()["ctrl-b g"], "mod.open:enhanced-git")
        self.bind("ctrl-b g", "tab.new", "terminal")
        self.install("herdr-git")
        self.assertIn("It has no shortcut", self.output)

    def test_popup_gets_its_shortcut_in_every_layout_it_is_added_to(self):
        self.show_own_layout("first")
        self.install("herdr-popup")
        self.show_own_layout("second")
        self.install("herdr-popup", "--layout", "second")
        for name in ("first", "second"):
            self.assertIn("ctrl-b t", self.keys(f"layout:{name}"))

    def test_markdown_leaves_the_help_shortcut_alone(self):
        self.show_own_layout()
        self.install("herdr-help")
        self.install("herdr-markdown")
        self.assertEqual(self.keys()["ctrl-b h"], "mod.open:enhanced-help")


class SameOptionsEverywhere(InstallerTest):
    def test_only_touches_the_folder_it_is_given(self):
        for by_option in (True, False):
            for folder, *_ in self.each_installer():
                other = self.user / "other"
                self.make_herdr_folder(other)
                before = self.files()
                if by_option:
                    self.install(folder, "--home", str(other))
                else:
                    self.install(folder, HERDR_APP_HOME=str(other))
                self.assertEqual(self.files(), before)
                self.assertTrue(
                    (other / "mods" / INSTALLERS[folder][0] / "main.js").is_file()
                )
                self.assertEqual({call["home"] for call in self.calls()}, {str(other)})
                self.assertNotIn(
                    "layout.set", [call["args"][1] for call in self.calls()]
                )

    def test_dry_run_writes_nothing(self):
        for own_layout in (True, False):
            for folder, mod, keys, shown_by in self.each_installer():
                if own_layout:
                    self.show_own_layout()
                before = self.files()
                self.install(folder, "--dry-run")
                self.assertEqual(self.files(), before)
                self.assertEqual({call["args"][0] for call in self.calls()}, {"check"})
                self.assertIn(f"mods/{mod}/main.js", self.output)
                for key in keys:
                    self.assertIn(key, self.output)
                if shown_by:
                    self.assertIn("layouts/main-popup.json", self.output)

    def test_does_not_change_other_mods_or_this_repository(self):
        self.show_own_layout()
        source = ROOT / "herdr-tabs" / "mods" / "enhanced-tabs" / "main.js"
        text = source.read_bytes()
        others = {
            "tabs": b"// Herdr's own",
            "enhanced-tabs": text,
            "wallpaper-carousel": b"// from before",
        }
        for mod, before in others.items():
            (self.home / "mods" / mod).mkdir(parents=True)
            (self.home / "mods" / mod / "main.js").write_bytes(before)
        for folder in INSTALLERS:
            self.install(folder)
            for mod, before in others.items():
                main = self.home / "mods" / mod / "main.js"
                self.assertEqual(main.read_bytes(), before, folder)
            self.assertEqual(source.read_bytes(), text, folder)

    def test_messages_are_in_english(self):
        for folder, *_ in self.each_installer():
            self.install(folder)
            self.assertTrue(self.output.isascii(), self.output)


class Backups(InstallerTest):
    def undo(self, folder, backup, **options):
        return self.run_installer(folder, "--restore", str(backup.parent), **options)

    def test_restore_brings_back_the_earlier_files(self):
        for folder, mod, *_ in self.each_installer():
            self.show_own_layout()
            older = self.home / "mods" / mod
            if folder != "herdr-git":
                older.mkdir(parents=True)
                (older / "main.js").write_text("older version")
                (older / "left-over.svg").write_text("no longer shipped")
            before = self.files(skip=("backups",))
            self.install(folder, "--layout", "main-popup")
            self.assertNotEqual(self.files(skip=("backups",)), before)
            (older / "gpui-kit.d.ts").write_text("written by Herdr")
            (backup,) = self.backups()
            self.assertIn(f"--restore {backup.parent}", self.output)
            self.assertEqual(self.undo(folder, backup), 0, self.output)
            after = self.files(skip=("backups",))
            after.pop(f"mods/{mod}/gpui-kit.d.ts", None)
            if folder == "herdr-git":
                after.pop("mods", None)
            self.assertEqual(after, before)

    def test_restore_after_the_install_made_a_layout(self):
        write_json(self.home / "shared.json", {"layout": "terminals"})
        self.install("herdr-git")
        (backup,) = self.backups()
        self.assertEqual(self.undo("herdr-git", backup, FAKE_HERDR_CLOSED="1"), 0)
        copy = self.layout()
        del copy["cloned_from"]
        self.assertEqual(copy, self.layout("main"))
        self.assertEqual(read_json(self.home / "keys.json"), KEYS)
        self.assertFalse((self.home / "mods" / "enhanced-git").exists())
        self.assertIn("layout.switch --name terminals", self.output)
        self.install("herdr-git")
        self.assertIn("enhanced-git", mods_in(self.layout()))

    def test_restore_keeps_the_layout_if_another_mod_is_in_it(self):
        self.install("herdr-git")
        (backup,) = self.backups()
        self.install("herdr-todo")
        self.assert_stops(
            "herdr-git", "--restore", str(backup.parent), says="main-popup.json"
        )

    def test_restore_prints_the_folder_it_belongs_to(self):
        other = self.user / "other-herdr"
        self.make_herdr_folder(other, layout="main-popup")
        self.show_own_layout()
        self.install("herdr-git", HERDR_APP_HOME=str(other))
        self.assertIn(f"--home {other}", self.output)
        (backup,) = (other / "backups").iterdir()
        self.install("herdr-git")
        self.assert_stops("herdr-git", "--restore", str(backup), says="--home")

    def test_restore_does_not_remove_a_mod_that_is_used_elsewhere(self):
        self.show_own_layout("second")
        self.show_own_layout()
        self.install("herdr-files")
        (first,) = self.backups()
        self.install("herdr-files", "--layout", "second")
        folder = str(first.parent)
        self.assert_stops("herdr-files", "--restore", folder, says="second.json")

    def test_mod_added_to_another_layout_during_the_restore(self):
        self.show_own_layout("second")
        self.show_own_layout()
        self.install("herdr-files")
        (backup,) = self.backups()
        used = self.main_layout()
        find(used, "files")["content"]["mod"] = "enhanced-files"
        second = self.home / "layouts" / "second.json"
        with self.just_before_writing("backups/", lambda: write_json(second, used)):
            self.assertEqual(self.undo("herdr-files", backup), 1)
        self.assertTrue((self.home / "mods" / "enhanced-files" / "main.js").exists())

    def test_restore_when_it_cannot_tell_whether_the_mod_is_used(self):
        self.show_own_layout("second")
        self.show_own_layout()
        self.install("herdr-git", "--no-key")
        folder = str(self.backups()[0].parent)
        for name in ("keys.json", "layouts/second.json"):
            file = self.home / name
            usual = file.read_text()
            file.write_text(usual.rstrip()[:-1])
            self.assert_stops("herdr-git", "--restore", folder, says=name)
            file.write_text(usual)
        second = {**self.main_layout(), "children": "text"}
        write_json(self.home / "layouts" / "second.json", second)
        self.assert_stops("herdr-git", "--restore", folder, says="second.json")
        write_json(self.home / "layouts" / "second.json", self.main_layout())
        self.install("herdr-git", "--restore", folder)

    def test_what_the_user_picked_in_herdr_is_not_read_for_a_mod(self):
        self.show_own_layout()
        settings = self.home / "settings.json"
        write_json(settings, {"theme": "ink"})
        settings.chmod(0)
        self.addCleanup(settings.chmod, 0o644)
        self.install("herdr-git")
        self.install("herdr-git", "--restore", str(self.backups()[0].parent))

    def test_restore_an_update_of_a_mod_that_is_in_use(self):
        self.show_own_layout()
        self.install("herdr-git")
        main = self.home / "mods" / "enhanced-git" / "main.js"
        main.write_text("older version")
        self.install("herdr-git")
        update = max(folder.parent for folder in self.backups())
        self.install("herdr-git", "--restore", str(update))
        self.assertEqual(main.read_text(), "older version")
        self.assertIn("enhanced-git", mods_in(self.layout()))

    def test_restore_without_any_shortcuts_file(self):
        self.show_own_layout()
        (self.home / "keys.json").unlink()
        before = self.files(skip=("backups", "mods"))
        self.install("herdr-files")
        (backup,) = self.backups()
        self.assertEqual(self.undo("herdr-files", backup), 0, self.output)
        self.assertEqual(self.files(skip=("backups", "mods")), before)

    def test_restore_does_not_remove_a_mod_that_has_a_shortcut(self):
        self.show_own_layout()
        self.install("herdr-git", "--no-key")
        (backup,) = self.backups()
        self.bind("ctrl-b j", "mod.open:enhanced-git")
        folder = str(backup.parent)
        self.assert_stops("herdr-git", "--restore", folder, says="ctrl-b j")

    def test_restore_does_not_need_agent_loadout(self):
        before = self.files(skip=("backups",))
        self.install("herdr-loadout")
        shutil.rmtree(self.loadout)
        (backup,) = self.backups()
        self.assertEqual(self.undo("herdr-loadout", backup, find_loadout=True), 0)
        after = self.files(skip=("backups",))
        after.pop("mods", None)
        self.assertEqual(after, before)

    def test_backups_never_replace_each_other(self):
        self.show_own_layout()
        old = self.home / "backups" / "keys-20260101-000000.json"
        old.parent.mkdir()
        old.write_text("an earlier backup")
        for folder in INSTALLERS:
            self.install(folder)
        self.assertEqual(len(self.backups()), len(INSTALLERS))
        self.assertEqual(old.read_text(), "an earlier backup")

    def test_restore_does_not_lose_later_changes(self):
        self.show_own_layout()
        self.install("herdr-git")
        (backup,) = self.backups()
        self.bind("cmd-j", "added.later")
        self.assert_stops(
            "herdr-git", "--restore", str(backup.parent), says="keys.json"
        )

    def test_restore_only_accepts_its_own_backups(self):
        self.show_own_layout()
        self.install("herdr-git")
        (backup,) = self.backups()
        folder = str(backup.parent)
        self.assert_stops(
            "herdr-todo", "--restore", folder, says="is a backup of enhanced-git"
        )
        self.assert_stops(
            "herdr-git", "--restore", str(self.home / "layouts"), says="backup"
        )
        manifest = read_json(backup)
        manifest["files"]["mods/enhanced-git/../../../outside.txt"] = {
            "before": None,
            "after": None,
        }
        write_json(backup, manifest)
        self.assert_stops("herdr-git", "--restore", folder, says="outside.txt")

    def test_restore_from_a_damaged_backup(self):
        self.show_own_layout()
        self.install("herdr-git")
        (backup,) = self.backups()
        (backup.parent / "keys.json").unlink()
        self.assert_stops(
            "herdr-git", "--restore", str(backup.parent), says="is missing"
        )

    def test_restore_from_an_unreadable_manifest(self):
        for files in ({"keys.json": None}, ["keys.json"], {"keys.json": {}}):
            folder = self.home / "backups" / "damaged"
            folder.mkdir(parents=True, exist_ok=True)
            write_json(
                folder / "manifest.json", {"mod": "enhanced-git", "files": files}
            )
            self.assert_stops(
                "herdr-git", "--restore", str(folder), says="is not a backup"
            )

    def test_restore_dry_run(self):
        self.show_own_layout()
        self.install("herdr-git")
        before = self.files()
        (backup,) = self.backups()
        self.install("herdr-git", "--restore", str(backup.parent), "--dry-run")
        self.assertEqual(self.files(), before)


class RunningItAgain(InstallerTest):
    def test_nothing_to_do(self):
        for folder, mod, *_ in self.each_installer():
            self.install(folder)
            (self.home / "mods" / mod / "gpui-kit.d.ts").write_text("written by Herdr")
            (self.home / "mods" / mod / "jsconfig.json").write_text("written by Herdr")
            before = self.files()
            self.install(folder)
            self.assertEqual(self.files(), before)
            self.assertIn("up to date", self.output)

    def test_update(self):
        for folder, mod, *_ in self.each_installer():
            self.show_own_layout()
            self.install(folder)
            installed = self.home / "mods" / mod
            fresh = self.files(installed)
            (installed / "main.js").write_text("older version")
            (installed / "left-over.svg").write_text("no longer shipped")
            (installed / "gpui-kit.d.ts").write_text("written by Herdr")
            layout, keys = self.layout(), read_json(self.home / "keys.json")
            self.install(folder)
            self.assertEqual(
                self.files(installed), {**fresh, "gpui-kit.d.ts": b"written by Herdr"}
            )
            self.assertEqual(
                (self.layout(), read_json(self.home / "keys.json")), (layout, keys)
            )

    def test_quotas_and_status_bar_bring_what_they_share(self):
        reader = (ROOT / "agent_limits.py").read_bytes()
        for folder, mod, *_ in self.each_installer(["herdr-quotas", "herdr-status"]):
            self.install(folder)
            installed = self.home / "mods" / mod
            self.assertEqual((installed / "agent_limits.py").read_bytes(), reader)
            for agent in ("claude", "codex", "antigravity"):
                self.assertTrue((installed / f"{agent}.svg").is_file(), agent)

    def test_update_removes_the_readers_from_before(self):
        for folder, mod, *_ in self.each_installer(["herdr-quotas", "herdr-status"]):
            self.install(folder)
            before = self.files(skip=("backups",))
            for agent in ("claude", "codex", "antigravity"):
                (self.home / "mods" / mod / f"{agent}_limits.py").write_text("old")
            self.install(folder)
            self.assertEqual(self.files(skip=("backups",)), before)

    def test_does_not_add_back_what_the_user_removed(self):
        for folder, mod, keys, shown_by in self.each_installer():
            self.show_own_layout()
            self.install(folder)
            write_json(self.home / "keys.json", KEYS)
            self.show_own_layout()
            (self.home / "mods" / mod / "main.js").write_text("older version")
            self.install(folder)
            self.assertEqual(self.layout(), self.main_layout())
            self.assertEqual(read_json(self.home / "keys.json"), KEYS)
            if keys:
                self.assertIn("--key", self.output)
            if shown_by:
                self.assertIn("--layout main-popup", self.output)
                self.install(folder, "--layout", "main-popup")
                self.assertIn(mod, mods_in(self.layout()))
            if keys:
                self.install(folder, "--key", "ctrl-b j")
                self.assertIn(
                    "ctrl-b j", {**self.keys(), **self.keys("layout:main-popup")}
                )

    def test_keeps_the_look_the_user_gave_the_block(self):
        self.show_own_layout()
        self.install("herdr-quotas")
        layout = self.layout()
        find(layout, "agent-quotas-sidebar").update(hidden=True, max=120)
        write_json(self.home / "layouts" / "main-popup.json", layout)
        (self.home / "mods" / "agent-quotas" / "main.js").write_text("older version")
        self.install("herdr-quotas")
        self.assertEqual(self.layout(), layout)


class QuotasCard(InstallerTest):
    def test_without_the_card(self):
        self.install("herdr-quotas", "--without-widget")
        self.assertFalse((self.home / "layouts" / "main-popup.json").exists())
        self.assertEqual(self.keys()["ctrl-b q"], "mod.open:agent-quotas")

    def test_remove_the_card(self):
        self.show_own_layout()
        self.install("herdr-quotas")
        self.install("herdr-quotas", "--remove-widget")
        self.assertEqual(self.layout(), self.main_layout())
        self.assertEqual(self.keys()["ctrl-b q"], "mod.open:agent-quotas")
        before = self.files()
        self.install("herdr-quotas", "--remove-widget")
        self.assertEqual(self.files(), before)

    def test_removing_the_card_leaves_the_mod_folder_alone(self):
        tree = self.main_layout()
        card = block("agent-quotas-sidebar", "agent-quotas")
        find(tree, "sidebar-lists")["children"].append(card)
        self.show_own_layout(tree=tree)
        notes = self.home / "mods" / "agent-quotas" / "jsconfig.json"
        write_json(notes, {})
        self.install("herdr-quotas", "--remove-widget")
        self.assertTrue(notes.exists())


class FromTheCommandLine(InstallerTest):
    def test_runs_from_any_folder(self):
        result = subprocess.run(
            [sys.executable, "-B", str(ROOT / "herdr-git" / "install.py"), "--dry-run"],
            cwd=self.user,
            env={
                "HOME": str(self.user),
                "PATH": str(self.bin),
                "FAKE_LOG": str(self.log),
            },
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual((result.returncode, result.stderr), (0, ""))
        self.assertIn("mods/enhanced-git/main.js", result.stdout)


class FindingLoadout(InstallerTest):
    def config(self):
        return read_json(self.home / "mods" / "loadout" / "config.json")

    def test_from_the_option(self):
        self.install("herdr-loadout", "--manifest", str(self.user / "my.toml"))
        self.assertEqual(self.config()["bin"], str(self.loadout / "bin" / "loadout.js"))
        self.assertEqual(self.config()["manifest"], str(self.user / "my.toml"))

    def test_from_the_last_install(self):
        self.install("herdr-loadout", "--manifest", str(self.user / "my.toml"))
        before = self.config()
        (self.home / "mods" / "loadout" / "main.js").write_text("older version")
        self.install("herdr-loadout", find_loadout=True)
        self.assertEqual(self.config(), before)

    def test_from_the_loadout_command(self):
        (self.bin / "loadout").symlink_to(self.loadout / "bin" / "loadout.js")
        (self.loadout / "bin" / "loadout.js").chmod(0o755)
        self.install("herdr-loadout", find_loadout=True)
        self.assertEqual(self.config()["bin"], str(self.loadout / "bin" / "loadout.js"))

    def test_not_found(self):
        self.assert_stops("herdr-loadout", says="--loadout-repo", find_loadout=True)
        shutil.rmtree(self.loadout)
        self.assert_stops("herdr-loadout", says="--loadout-repo")

    def test_does_not_mention_anyones_own_folders(self):
        self.assertNotIn(
            "Workspace", (ROOT / "herdr-loadout" / "install.py").read_text()
        )


if __name__ == "__main__":
    unittest.main()
