#!/usr/bin/env python3
"""Safe installer for the Herdr agent-sessions left-sidebar mod."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MOD_NAME = "agent-sessions"
BLOCK_ID = "sessions"
DEFAULT_HERDR_HOME = Path.home() / ".config" / "herdr-app"


class InstallError(RuntimeError):
    """Raised when installation preconditions fail."""


def resolve_herdr_home(cli_home: str | None) -> Path:
    if cli_home:
        return Path(cli_home).expanduser().resolve()
    env_home = os.environ.get("HERDR_HOME")
    if env_home:
        return Path(env_home).expanduser().resolve()
    return DEFAULT_HERDR_HOME.resolve()


def resolve_layout_path(home: Path, cli_layout: str | None) -> Path:
    layouts_dir = home / "layouts"
    if cli_layout:
        candidate = layouts_dir / (cli_layout if cli_layout.endswith(".json") else f"{cli_layout}.json")
        if not candidate.is_file():
            raise InstallError(f"Layout not found: {candidate}")
        return candidate

    view_path = home / "view.json"
    if view_path.is_file():
        try:
            view_data = json.loads(view_path.read_text(encoding="utf-8"))
            active_layout = view_data.get("layout") if isinstance(view_data, dict) else None
            if isinstance(active_layout, str) and active_layout:
                candidate = layouts_dir / (active_layout if active_layout.endswith(".json") else f"{active_layout}.json")
                if candidate.is_file():
                    return candidate
        except json.JSONDecodeError:
            pass

    for fallback in ("main-popup.json", "main.json"):
        candidate = layouts_dir / fallback
        if candidate.is_file():
            return candidate

    raise InstallError(f"No Herdr layout found under {layouts_dir}")


def read_json_dict(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise InstallError(f"Invalid JSON in {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise InstallError(f"Expected JSON object in {path}")
    return data


def write_json_dict(path: Path, data: dict[str, Any], dry_run: bool) -> None:
    payload = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    if dry_run:
        print(f"[dry-run] write {path}")
        return
    tmp_path = path.with_suffix(f"{path.suffix}.tmp")
    tmp_path.write_text(payload, encoding="utf-8")
    tmp_path.replace(path)


def create_backup(home: Path, files: list[Path], dry_run: bool) -> Path:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    backup_dir = home / ".backups" / f"sessions_install_{stamp}"
    if dry_run:
        print(f"[dry-run] create backup dir: {backup_dir}")
        for f in files:
            if f.exists():
                print(f"[dry-run] backup {f} -> {backup_dir / f.name}")
        return backup_dir

    backup_dir.mkdir(parents=True, exist_ok=True)
    for src in files:
        if src.is_file():
            shutil.copy2(src, backup_dir / src.name)
        elif src.is_dir():
            shutil.copytree(src, backup_dir / src.name, dirs_exist_ok=True)
    return backup_dir


def find_node(node: Any, target_id: str) -> dict[str, Any] | None:
    if not isinstance(node, dict):
        return None
    if node.get("id") == target_id:
        return node
    children = node.get("children")
    if isinstance(children, list):
        for child in children:
            found = find_node(child, target_id)
            if found is not None:
                return found
    return None


def update_layout(layout_path: Path, dry_run: bool, uninstall: bool = False) -> bool:
    data = read_json_dict(layout_path)
    sidebar_lists = find_node(data, "sidebar-lists")
    if sidebar_lists is None or not isinstance(sidebar_lists.get("children"), list):
        raise InstallError(f"Could not find 'sidebar-lists' column in {layout_path}")

    children: list[dict[str, Any]] = sidebar_lists["children"]
    existing_idx = next(
        (i for i, c in enumerate(children) if isinstance(c, dict) and c.get("id") == BLOCK_ID),
        None,
    )

    desired_block = {
        "id": BLOCK_ID,
        "type": "block",
        "content": {"mod": MOD_NAME},
        "size": {"weight": 1},
        "min": 100,
    }

    if uninstall:
        if existing_idx is None:
            print(f"Block '{BLOCK_ID}' not present in {layout_path.name}")
            return False
        children.pop(existing_idx)
        write_json_dict(layout_path, data, dry_run)
        print(f"Removed '{BLOCK_ID}' block from {layout_path.name}")
        return True

    if existing_idx is not None:
        if children[existing_idx] == desired_block:
            print(f"Block '{BLOCK_ID}' already configured in {layout_path.name}")
            return False
        children[existing_idx] = desired_block
    else:
        children.append(desired_block)

    write_json_dict(layout_path, data, dry_run)
    print(f"Updated {layout_path.name}: added '{BLOCK_ID}' ({MOD_NAME}) to sidebar-lists")
    return True


def copy_mod_files(source_dir: Path, target_dir: Path, dry_run: bool) -> None:
    if dry_run:
        print(f"[dry-run] copy mod tree: {source_dir} -> {target_dir}")
        return

    target_dir.mkdir(parents=True, exist_ok=True)
    for src in source_dir.rglob("*"):
        if src.is_file() and not src.name.startswith("."):
            rel = src.relative_to(source_dir)
            dst = target_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)


def run_herdr_check(target_dir: Path, dry_run: bool) -> None:
    if dry_run:
        print(f"[dry-run] herdr-app check {target_dir}")
        return
    if shutil.which("herdr-app") is None:
        print("Notice: herdr-app CLI not found on PATH; skipping check.")
        return
    res = subprocess.run(["herdr-app", "check", str(target_dir)], capture_output=True, text=True)
    if res.returncode != 0:
        raise InstallError(f"herdr-app check failed:\n{res.stdout}\n{res.stderr}")
    if res.stdout.strip():
        print(res.stdout.strip())


def main() -> int:
    parser = argparse.ArgumentParser(description=f"Install Herdr {MOD_NAME} left-sidebar mod")
    parser.add_argument("--herdr-home", help="Override ~/.config/herdr-app")
    parser.add_argument("--layout", help="Target layout name (default: active layout from view.json)")
    parser.add_argument("--dry-run", action="store_true", help="Preview changes without writing files")
    parser.add_argument("--uninstall", action="store_true", help="Remove sessions block from layout")
    args = parser.parse_args()

    try:
        home = resolve_herdr_home(args.herdr_home)
        layout_path = resolve_layout_path(home, args.layout)
        repo_mod_dir = Path(__file__).resolve().parent / "mods" / MOD_NAME
        target_mod_dir = home / "mods" / MOD_NAME

        if not args.uninstall and not repo_mod_dir.is_dir():
            raise InstallError(f"Source mod directory not found: {repo_mod_dir}")

        create_backup(home, [layout_path, target_mod_dir], args.dry_run)

        if not args.uninstall:
            copy_mod_files(repo_mod_dir, target_mod_dir, args.dry_run)
            run_herdr_check(target_mod_dir, args.dry_run)

        update_layout(layout_path, args.dry_run, uninstall=args.uninstall)
        if not args.dry_run:
            print("Done. Run 'herdr-app do app.reload' or restart Herdr to apply.")
        return 0
    except InstallError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
