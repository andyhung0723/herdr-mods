import copy
import importlib.util
import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    "workspace_install", Path(__file__).resolve().parents[1] / "install_workspace.py"
)
installer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(installer)


def block(name, mod, **extra):
    return {"id": name, "type": "block", "content": {"mod": mod}, **extra}


def fixture_layout():
    return {
        "id": "root",
        "type": "row",
        "theme": {"light": "custom", "dark": "custom"},
        "options": {"pane_radius": {"default": "14"}},
        "children": [
            {
                "id": "sidebar", "type": "column", "shadow": "lg",
                "children": [
                    block("brand", "enhanced-workspace-chrome", size={"px": 122}),
                    {
                        "id": "sidebar-lists", "type": "column",
                        "children": [
                            block("spaces", "enhanced-spaces", min=120, size={"weight": 1}),
                            block("agents", "enhanced-agents", min=110, size={"weight": 1}),
                            block("sessions", "agent-sessions", min=100, size={"weight": 1}),
                        ],
                    },
                ],
            },
            {
                "id": "work", "type": "column", "children": [
                    block("tabs", "enhanced-tabs", shadow="md"),
                    {"id": "work-body", "type": "row", "children": [
                        {"id": "main", "type": "block", "content": {
                            "tab": "active", "pane": {
                                "header": {"content": {"mod": "glass-pane"}}, "veil": 0.35,
                            },
                        }},
                    ]},
                    block("status", "enhanced-status", shadow="md"),
                ],
            },
            block("tool-dock", "tool-dock", shadow="lg"),
        ],
    }


class WorkspaceInstallTests(unittest.TestCase):
    def test_layout_changes_navigation_and_preserves_unrelated_configuration(self):
        original = fixture_layout()
        original_lists = installer.find_node(original, "sidebar-lists")
        original_lists["children"].append(block("extra", "custom"))
        original_copy = copy.deepcopy(original)
        installer.find_node(original, "spaces")["content"]["props"] = {"custom": True}
        result = installer.workspace_layout(original)
        lists = installer.find_node(result, "sidebar-lists")
        self.assertEqual([n["id"] for n in lists["children"]], ["agents", "spaces", "sessions", "extra"])
        self.assertFalse(lists["resizable"])
        self.assertEqual(installer.find_node(result, "agents")["size"], {"px": 42})
        self.assertTrue(installer.find_node(result, "agents")["content"]["props"]["workspaceNav"])
        self.assertEqual(installer.find_node(result, "spaces")["content"]["props"], {"workspaceTree": True, "custom": True})
        self.assertTrue(installer.find_node(result, "sessions")["hidden"])
        self.assertFalse(installer.find_node(result, "spaces")["hidden"])
        self.assertEqual(result["options"], original["options"])
        self.assertEqual(result["theme"], original["theme"])
        self.assertEqual(installer.find_node(result, "brand"), installer.find_node(original_copy, "brand"))
        self.assertEqual(result["background"], "#101317")
        self.assertEqual(installer.find_node(original, "agents")["min"], 110)
        self.assertEqual(installer.workspace_layout(result), result)

    def make_home(self, root):
        home = root / "home"
        layout = home / installer.LAYOUT_PATH
        layout.parent.mkdir(parents=True)
        layout.write_text(json.dumps(fixture_layout()), encoding="utf-8")
        for name in installer.MOD_SOURCES:
            target = home / "mods" / name / "main.js"
            target.parent.mkdir(parents=True)
            target.write_text(f"// Original {name}\n", encoding="utf-8")
        (home / "keys.json").write_text('{"cmd-]":"agent.next"}', encoding="utf-8")
        return home

    def make_repository(self, root):
        repository = root / "repository"
        sources = (*installer.MOD_SOURCES.values(), installer.PANE_MAP_SOURCE)
        for source in sources:
            target = repository / source
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(f"# New content {source}\n", encoding="utf-8")
        return repository

    def test_dry_run_writes_nothing_and_install_restore_round_trip(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            repository = self.make_repository(Path(temp))
            before = {path.relative_to(home): path.read_bytes() for path in home.rglob("*") if path.is_file()}
            with redirect_stdout(io.StringIO()):
                plan = installer.file_plan(home, repository)
                self.assertEqual(len(plan), 6)
                self.assertIsNone(installer.apply_plan(home, plan, True))
            after_dry_run = {path.relative_to(home): path.read_bytes() for path in home.rglob("*") if path.is_file()}
            self.assertEqual(before, after_dry_run)
            with redirect_stdout(io.StringIO()):
                backup = installer.apply_plan(home, plan, False)
            self.assertTrue((backup / "manifest.json").is_file())
            self.assertEqual(installer.file_plan(home, repository), {})
            for name, source in installer.MOD_SOURCES.items():
                self.assertEqual((home / "mods" / name / "main.js").read_bytes(), (repository / source).read_bytes())
            self.assertEqual((home / "keys.json").read_bytes(), before[Path("keys.json")])
            with redirect_stdout(io.StringIO()):
                inverse_backup = installer.apply_plan(home, installer.restore_plan(home, backup), False)
            for path, original in before.items():
                self.assertEqual((home / path).read_bytes(), original)
            self.assertFalse((home / installer.PANE_MAP_PATH).exists())
            self.assertEqual(installer.restore_plan(home, backup), {})
            with redirect_stdout(io.StringIO()):
                installer.apply_plan(home, installer.restore_plan(home, inverse_backup), False)
            self.assertEqual(installer.file_plan(home, repository), {})

    def test_missing_dependency_fails_before_writing(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            repository = self.make_repository(Path(temp))
            (home / "mods" / "glass-pane" / "main.js").unlink()
            before = (home / installer.LAYOUT_PATH).read_bytes()
            with self.assertRaisesRegex(installer.InstallError, "Missing installed file"):
                installer.file_plan(home, repository)
            self.assertEqual((home / installer.LAYOUT_PATH).read_bytes(), before)
            self.assertFalse((home / ".backups").exists())

    def test_invalid_layout_fails_before_copying(self):
        layout = fixture_layout()
        installer.find_node(layout, "sidebar-lists")["type"] = "stack"
        with self.assertRaisesRegex(installer.InstallError, "must be a column"):
            installer.workspace_layout(layout)

    def test_failed_write_restores_prior_files(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            repository = self.make_repository(Path(temp))
            plan = installer.file_plan(home, repository)
            before = {relative: installer.installed_file(home, relative) for relative in plan}
            original_replace = installer.replace_file
            calls = 0

            def fail_second_write(path, data):
                nonlocal calls
                calls += 1
                if calls == 2:
                    raise OSError("simulated write failure")
                original_replace(path, data)

            with patch.object(installer, "replace_file", fail_second_write), redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(installer.InstallError, "changed files were restored"):
                    installer.apply_plan(home, plan, False)
            for relative, data in before.items():
                self.assertEqual(installer.installed_file(home, relative), data)

    def test_restore_rejects_paths_outside_managed_files(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            repository = self.make_repository(Path(temp))
            backup = Path(temp) / "backup"
            backup.mkdir()
            (backup / "manifest.json").write_text(json.dumps({"home": str(home), "files": ["keys.json"]}))
            with self.assertRaisesRegex(installer.InstallError, "unexpected file paths"):
                installer.restore_plan(home, backup)

    def test_existing_helper_is_backed_up_and_restored(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            repository = self.make_repository(Path(temp))
            helper = home / installer.PANE_MAP_PATH
            helper.write_bytes(b"# Original helper\n")
            with redirect_stdout(io.StringIO()):
                backup = installer.apply_plan(home, installer.file_plan(home, repository), False)
                installer.apply_plan(home, installer.restore_plan(home, backup), False)
            self.assertEqual(helper.read_bytes(), b"# Original helper\n")

    def test_failure_after_helper_creation_removes_only_new_helper(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            repository = self.make_repository(Path(temp))
            before = {path: (home / path).read_bytes() for path in installer.REQUIRED_PATHS}
            extra = home / "mods/enhanced-spaces/keep.py"
            extra.write_bytes(b"keep this")
            plan = installer.file_plan(home, repository)
            helper_data = plan.pop(installer.PANE_MAP_PATH)
            plan = {installer.PANE_MAP_PATH: helper_data, **plan}
            original_replace = installer.replace_file
            calls = 0

            def fail_second_write(path, data):
                nonlocal calls
                calls += 1
                if calls == 2:
                    raise OSError("simulated failure after helper creation")
                original_replace(path, data)

            with patch.object(installer, "replace_file", fail_second_write), redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(installer.InstallError, "changed files were restored"):
                    installer.apply_plan(home, plan, False)
            self.assertFalse((home / installer.PANE_MAP_PATH).exists())
            self.assertEqual(extra.read_bytes(), b"keep this")
            for path, data in before.items():
                self.assertEqual((home / path).read_bytes(), data)

    def test_failure_after_helper_removal_restores_it(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            repository = self.make_repository(Path(temp))
            with redirect_stdout(io.StringIO()):
                backup = installer.apply_plan(home, installer.file_plan(home, repository), False)
            before = {path: installer.installed_file(home, path) for path in installer.TARGET_PATHS}
            plan = installer.restore_plan(home, backup)
            plan.pop(installer.PANE_MAP_PATH)
            plan = {installer.PANE_MAP_PATH: None, **plan}
            original_replace = installer.replace_file
            calls = 0

            def fail_first_write(path, data):
                nonlocal calls
                calls += 1
                if calls == 1:
                    raise OSError("simulated failure after helper removal")
                original_replace(path, data)

            with patch.object(installer, "replace_file", fail_first_write), redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(installer.InstallError, "changed files were restored"):
                    installer.apply_plan(home, plan, False)
            for path, data in before.items():
                self.assertEqual(installer.installed_file(home, path), data)

    def test_restore_legacy_manifest_keeps_new_helper(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            helper = home / installer.PANE_MAP_PATH
            helper.write_bytes(b"# Leave new helper alone\n")
            backup = Path(temp) / "legacy"
            saved = backup / installer.LAYOUT_PATH
            saved.parent.mkdir(parents=True)
            old_layout = b'{"id":"old-root"}\n'
            saved.write_bytes(old_layout)
            (backup / "manifest.json").write_text(json.dumps({
                "home": str(home), "files": [str(installer.LAYOUT_PATH)],
            }))
            with redirect_stdout(io.StringIO()):
                installer.apply_plan(home, installer.restore_plan(home, backup), False)
            self.assertEqual((home / installer.LAYOUT_PATH).read_bytes(), old_layout)
            self.assertEqual(helper.read_bytes(), b"# Leave new helper alone\n")

    def test_restore_preserves_helper_modified_after_install(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            repository = self.make_repository(Path(temp))
            with redirect_stdout(io.StringIO()):
                backup = installer.apply_plan(home, installer.file_plan(home, repository), False)
            helper = home / installer.PANE_MAP_PATH
            helper.write_bytes(b"# User changes\n")
            with self.assertRaisesRegex(installer.InstallError, "changed since this backup"):
                installer.restore_plan(home, backup)
            self.assertEqual(helper.read_bytes(), b"# User changes\n")

    def test_restore_after_deletion_does_not_overwrite_recreated_helper(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            repository = self.make_repository(Path(temp))
            with redirect_stdout(io.StringIO()):
                backup = installer.apply_plan(home, installer.file_plan(home, repository), False)
                inverse = installer.apply_plan(home, installer.restore_plan(home, backup), False)
            helper = home / installer.PANE_MAP_PATH
            helper.write_bytes(b"# Another helper\n")
            with self.assertRaisesRegex(installer.InstallError, "changed since this backup"):
                installer.restore_plan(home, inverse)
            self.assertEqual(helper.read_bytes(), b"# Another helper\n")

    def test_removal_cannot_target_existing_main_or_unmanaged_files(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            with redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(installer.InstallError, "Only the optional Pane Map helper"):
                    installer.apply_plan(home, {installer.LAYOUT_PATH: None}, False)
            self.assertFalse((home / ".backups").exists())
            backup = Path(temp) / "backup"
            backup.mkdir()
            (backup / "manifest.json").write_text(json.dumps({
                "home": str(home), "files": [str(installer.LAYOUT_PATH)],
                "absent": [str(installer.LAYOUT_PATH)],
                "written": {str(installer.LAYOUT_PATH): None},
            }))
            with self.assertRaisesRegex(installer.InstallError, "unexpected absent files"):
                installer.restore_plan(home, backup)

    def test_symlink_helper_cannot_modify_another_file(self):
        with tempfile.TemporaryDirectory() as temp:
            home = self.make_home(Path(temp))
            repository = self.make_repository(Path(temp))
            external = Path(temp) / "keep.py"
            external.write_bytes(b"keep this")
            (home / installer.PANE_MAP_PATH).symlink_to(external)
            with self.assertRaisesRegex(installer.InstallError, "Refusing linked installed file"):
                installer.file_plan(home, repository)
            self.assertEqual(external.read_bytes(), b"keep this")


if __name__ == "__main__":
    unittest.main()
