#!/usr/bin/env python3
"""Install the workspace navigation into an existing personal main-popup layout."""

from __future__ import annotations

import argparse
import copy
import json
import hashlib
import os
import shutil
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

REPOSITORY = Path(__file__).resolve().parent.parent
LAYOUT_PATH = Path("layouts/main-popup.json")
MOD_SOURCES = {
    "enhanced-spaces": "herdr-spaces/mods/enhanced-spaces/main.js",
    "enhanced-agents": "herdr-agents/mods/enhanced-agents/main.js",
    "glass-pane": "herdr-chrome/mods/glass-pane/main.js",
    "enhanced-tabs": "herdr-tabs/mods/enhanced-tabs/main.js",
}
PANE_MAP_PATH = Path("mods/enhanced-spaces/pane_map.py")
PANE_MAP_SOURCE = "herdr-spaces/mods/enhanced-spaces/pane_map.py"
REQUIRED_PATHS = (LAYOUT_PATH, *(Path("mods") / name / "main.js" for name in MOD_SOURCES))
TARGET_PATHS = (*REQUIRED_PATHS, PANE_MAP_PATH)
FilePlan = dict[Path, bytes | None]


class InstallError(RuntimeError):
    pass


def resolve_home(value: Path | None) -> Path:
    return (value or Path(os.environ.get("HERDR_APP_HOME", "~/.config/herdr-app"))).expanduser().resolve()


def find_node(root: dict, node_id: str) -> dict:
    matches = []

    def walk(node: dict) -> None:
        if node.get("id") == node_id:
            matches.append(node)
        for child in node.get("children", []):
            if isinstance(child, dict):
                walk(child)

    walk(root)
    if len(matches) != 1:
        raise InstallError(f"Expected one '{node_id}' node, found {len(matches)}")
    return matches[0]


def workspace_layout(original: dict) -> dict:
    root = copy.deepcopy(original)
    lists = find_node(root, "sidebar-lists")
    if lists.get("type") != "column":
        raise InstallError("'sidebar-lists' must be a column")
    blocks = {name: find_node(lists, name) for name in ("agents", "spaces", "sessions")}
    for name, node in blocks.items():
        if node not in lists.get("children", []) or node.get("type") != "block":
            raise InstallError(f"'{name}' must be a direct block of 'sidebar-lists'")
        if not isinstance(node.get("content"), dict):
            raise InstallError(f"'{name}' has no content")
    lists["children"] = [*blocks.values(), *(
        child for child in lists["children"] if child.get("id") not in blocks
    )]
    lists["resizable"] = False
    agents, spaces, sessions = blocks.values()
    agents.update(size={"px": 42}, min=42, hidden=False)
    spaces.update(size={"weight": 1}, min=0, hidden=False)
    sessions.update(size={"weight": 1}, min=0, hidden=True)
    agents["content"]["mod"] = "enhanced-agents"
    agents["content"].setdefault("props", {})["workspaceNav"] = True
    spaces["content"]["mod"] = "enhanced-spaces"
    spaces["content"].setdefault("props", {})["workspaceTree"] = True
    for name in ("sidebar", "tabs", "status", "tool-dock"):
        node = find_node(root, name)
        node["background"] = "#181c21"
        node["radius"] = 8
        node.pop("shadow", None)
    work_body = find_node(root, "work-body")
    work_body.update(gap=8, padding=[8, 0])
    pane = find_node(root, "main").get("content", {}).get("pane")
    if not isinstance(pane, dict):
        raise InstallError("'main' has no pane configuration")
    pane.update(background="#101317", radius=8, gap=8)
    root.update(background="#101317", terminal_opacity=1, gap=8, padding=8)
    return root


def read_layout(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise InstallError(f"Cannot read {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise InstallError(f"{path} must contain an object")
    return data


def installed_file(home: Path, relative: Path) -> bytes | None:
    if relative not in TARGET_PATHS:
        raise InstallError(f"Unexpected managed file: {relative}")
    path = home / relative
    if path.is_symlink() or not path.resolve().is_relative_to(home.resolve()):
        raise InstallError(f"Refusing linked installed file: {path}")
    if not path.exists():
        if relative == PANE_MAP_PATH and path.parent.is_dir():
            return None
        raise InstallError(f"Missing installed file: {path}")
    if not path.is_file():
        raise InstallError(f"Installed path is not a file: {path}")
    return path.read_bytes()


def file_plan(home: Path, repository: Path = REPOSITORY) -> FilePlan:
    current = {relative: installed_file(home, relative) for relative in TARGET_PATHS}
    updated = workspace_layout(read_layout(home / LAYOUT_PATH))
    plan = {LAYOUT_PATH: (json.dumps(updated, ensure_ascii=False, indent=2) + "\n").encode()}
    sources = {Path("mods") / target / "main.js": source for target, source in MOD_SOURCES.items()}
    sources[PANE_MAP_PATH] = PANE_MAP_SOURCE
    for target, source in sources.items():
        try:
            plan[target] = (repository / source).read_bytes()
        except OSError as exc:
            raise InstallError(f"Cannot read source {source}: {exc}") from exc
    return {path: data for path, data in plan.items() if current[path] != data}


def replace_file(path: Path, data: bytes) -> None:
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + ".", delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(data)
            stream.flush()
            if path.exists():
                shutil.copymode(path, temporary)
            else:
                temporary.chmod(0o644)
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def write_change(home: Path, relative: Path, data: bytes | None) -> None:
    if data is None:
        if relative != PANE_MAP_PATH:
            raise InstallError(f"Only the optional Pane Map helper can be removed: {relative}")
        (home / relative).unlink(missing_ok=True)
    else:
        replace_file(home / relative, data)


def digest(data: bytes | None) -> str | None:
    return hashlib.sha256(data).hexdigest() if data is not None else None


def apply_plan(home: Path, plan: FilePlan, dry_run: bool) -> Path | None:
    if not plan:
        print("Workspace navigation is already up to date.")
        return None
    before = {relative: installed_file(home, relative) for relative in plan}
    for relative, data in plan.items():
        if data is None and relative != PANE_MAP_PATH:
            raise InstallError(f"Only the optional Pane Map helper can be removed: {relative}")
        operation = "Remove" if data is None else "Add" if before[relative] is None else "Update"
        print(f"{'[dry-run] ' if dry_run else ''}{operation} {home / relative}")
    if dry_run:
        return None
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
    backup = home / ".backups" / f"workspace_{stamp}"
    backup.mkdir(parents=True)
    for relative, data in before.items():
        if data is not None:
            saved = backup / relative
            saved.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(home / relative, saved)
    manifest = {
        "home": str(home),
        "files": [str(path) for path in plan],
        "absent": [str(path) for path, data in before.items() if data is None],
        "written": {str(path): digest(data) for path, data in plan.items()},
    }
    (backup / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    applied = []
    try:
        for relative, data in plan.items():
            write_change(home, relative, data)
            applied.append(relative)
    except (OSError, InstallError) as exc:
        for relative in reversed(applied):
            write_change(home, relative, before[relative])
        raise InstallError(f"Installation failed and changed files were restored: {exc}") from exc
    print(f"Backup: {backup}")
    print(f"Restore with: python3 {Path(__file__).resolve()} --home {str(home)!r} --restore {str(backup)!r}")
    return backup


def restore_plan(home: Path, backup: Path) -> FilePlan:
    manifest = read_layout(backup / "manifest.json")
    if manifest.get("home") != str(home):
        raise InstallError("Backup belongs to a different Herdr home")
    paths = manifest.get("files")
    if not isinstance(paths, list) or not paths or any(not isinstance(p, str) for p in paths):
        raise InstallError("Backup has no valid file list")
    allowed = {str(path) for path in TARGET_PATHS}
    if len(paths) != len(set(paths)) or not set(paths).issubset(allowed):
        raise InstallError("Backup contains unexpected file paths")
    absent = manifest.get("absent", [])
    if not isinstance(absent, list) or any(p != str(PANE_MAP_PATH) or p not in paths for p in absent):
        raise InstallError("Backup contains unexpected absent files")
    written = manifest.get("written")
    if written is not None and (not isinstance(written, dict) or set(written) != set(paths)):
        raise InstallError("Backup has invalid written fingerprints")
    plan = {}
    for value in paths:
        relative = Path(value)
        current = installed_file(home, relative)
        saved = backup / relative
        if value in absent:
            data = None
        else:
            if saved.is_symlink() or not saved.resolve().is_relative_to(backup.resolve()) or not saved.is_file():
                raise InstallError(f"Missing or linked restore file: {relative}")
            data = saved.read_bytes()
        if current == data:
            continue
        if written is not None and digest(current) != written[value]:
            raise InstallError(f"Installed file changed since this backup: {relative}")
        if value in absent and written is None:
            raise InstallError(f"Cannot remove helper without an installed fingerprint: {relative}")
        plan[relative] = data
    return plan


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, help="Existing Herdr app home")
    parser.add_argument("--dry-run", action="store_true", help="Print changes without writing")
    parser.add_argument("--restore", type=Path, help="Restore a backup made by this installer")
    args = parser.parse_args(argv)
    home = resolve_home(args.home)
    try:
        plan = restore_plan(home, args.restore.expanduser().resolve()) if args.restore else file_plan(home)
        apply_plan(home, plan, args.dry_run)
    except (InstallError, OSError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
