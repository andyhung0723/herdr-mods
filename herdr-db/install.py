#!/usr/bin/env python3
"""Install Herdr Secure DB Workbench (db-client) mod."""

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

MOD_NAME = "db-client"
SHORTCUT_KEY = "ctrl-b d"
ACTION_OPEN = f"mod.open:{MOD_NAME}"
PANEL_CHILD_ID = "db"
VENV_PACKAGES = ["psycopg[binary]", "pymysql"]


class InstallError(RuntimeError):
    pass


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Install Herdr Secure DB Workbench")
    parser.add_argument(
        "--home",
        type=Path,
        help="Herdr app home (default: HERDR_APP_HOME or ~/.config/herdr-app)",
    )
    parser.add_argument(
        "--layout",
        default="main-popup",
        help="Personal layout to enable right-side panel (default: main-popup)",
    )
    parser.add_argument(
        "--skip-venv",
        action="store_true",
        help="Skip provisioning ~/.config/herdr-app/data/db-venv (SQLite still works via system python3)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate and print plan without writing",
    )
    return parser.parse_args(argv)


def resolve_home(user_home: Path | None) -> Path:
    if user_home is not None:
        return user_home.expanduser().resolve()
    env = os.environ.get("HERDR_APP_HOME")
    if env:
        return Path(env).expanduser().resolve()
    return (Path.home() / ".config" / "herdr-app").resolve()


def run_mod_check(mod_dir: Path, home: Path) -> None:
    child_env = os.environ.copy()
    child_env["HERDR_APP_HOME"] = str(home)
    try:
        res = subprocess.run(
            ["herdr-app", "check", str(mod_dir)],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
            env=child_env,
        )
    except FileNotFoundError:
        raise InstallError("Cannot find herdr-app CLI in PATH")
    if res.returncode != 0:
        details = (res.stdout + res.stderr).strip()
        raise InstallError(f"Mod {mod_dir.name} failed herdr-app check: {details}")


def backup_file(path: Path, backups_dir: Path) -> Path:
    ts = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    dest = backups_dir / f"{path.stem}-{ts}{path.suffix}"
    shutil.copy2(path, dest)
    return dest


def copy_mod(src: Path, dest: Path, dry_run: bool) -> None:
    if dry_run:
        print(f"[dry-run] Copy mod {src.name} -> {dest}")
        return
    if dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(src, dest)
    runner = dest / "runner.py"
    if runner.exists():
        runner.chmod(0o755)
    print(f"Installed mod: {dest}")


def provision_db_venv(home: Path, dry_run: bool) -> None:
    venv_dir = home / "data" / "db-venv"
    venv_py = venv_dir / "bin" / "python"
    uv_bin = shutil.which("uv")

    if dry_run:
        print(f"[dry-run] Provision isolated Python venv at {venv_dir} with {', '.join(VENV_PACKAGES)}")
        return

    (home / "data").mkdir(parents=True, exist_ok=True)
    if uv_bin:
        if not venv_py.exists():
            print(f"Creating isolated DB venv via uv: {venv_dir}")
            res = subprocess.run([uv_bin, "venv", str(venv_dir)], capture_output=True, text=True, check=False)
            if res.returncode != 0:
                raise InstallError(f"Failed to create uv venv: {res.stderr.strip()}")
        print(f"Installing DB drivers ({', '.join(VENV_PACKAGES)}) into {venv_dir}...")
        res = subprocess.run(
            [uv_bin, "pip", "install", "--python", str(venv_py), *VENV_PACKAGES],
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode != 0:
            raise InstallError(f"Failed to install DB drivers via uv: {res.stderr.strip()}")
        print(f"✔ Isolated DB venv ready: {venv_py}")
    else:
        print("⚠️  `uv` not found in PATH; skipping PostgreSQL/MySQL driver venv (SQLite works natively).")


def update_keys_json(keys_path: Path, backups_dir: Path, dry_run: bool) -> None:
    data: dict[str, Any] = {}
    if keys_path.exists():
        try:
            data = json.loads(keys_path.read_text("utf-8"))
        except Exception as e:
            raise InstallError(f"Failed to parse {keys_path}: {e}")

    global_keys = data.setdefault("global", {})
    existing = global_keys.get(SHORTCUT_KEY)
    if existing == ACTION_OPEN:
        print(f"Keys already configured for {SHORTCUT_KEY}")
        return
    if existing:
        raise InstallError(f"{SHORTCUT_KEY} is already bound to '{existing}'; pick another key")

    global_keys[SHORTCUT_KEY] = ACTION_OPEN
    if dry_run:
        print(f"[dry-run] Add keybinding '{SHORTCUT_KEY}': '{ACTION_OPEN}' in keys.json")
        return
    if keys_path.exists():
        bk = backup_file(keys_path, backups_dir)
        print(f"Backed up keys.json to {bk}")
    keys_path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", "utf-8")
    print(f"Updated keys.json with shortcut {SHORTCUT_KEY} -> {ACTION_OPEN}")


def find_node(node: Any, node_id: str) -> dict | None:
    if isinstance(node, dict):
        if node.get("id") == node_id:
            return node
        for v in node.values():
            found = find_node(v, node_id)
            if found is not None:
                return found
    elif isinstance(node, list):
        for item in node:
            found = find_node(item, node_id)
            if found is not None:
                return found
    return None


def update_layout_panel(layout_path: Path, backups_dir: Path, dry_run: bool) -> None:
    if not layout_path.exists():
        print(f"Layout file {layout_path} does not exist, skipping layout update")
        return

    try:
        data = json.loads(layout_path.read_text("utf-8"))
    except Exception as e:
        raise InstallError(f"Failed to parse layout {layout_path}: {e}")

    changed = False
    panel_body = find_node(data, "panel-body")
    if panel_body is not None and isinstance(panel_body.get("children"), list):
        children = panel_body["children"]
        if not any(c.get("id") == PANEL_CHILD_ID for c in children):
            children.append({
                "id": PANEL_CHILD_ID,
                "type": "block",
                "content": {"mod": MOD_NAME},
            })
            changed = True
            print(f"Added '{PANEL_CHILD_ID}' block to panel-body stack")
        else:
            print(f"'{PANEL_CHILD_ID}' block already present in panel-body")
    else:
        print(f"Could not locate 'panel-body' stack in {layout_path.name}")

    if not changed:
        return

    if dry_run:
        print(f"[dry-run] Update {layout_path.name}")
        return

    bk = backup_file(layout_path, backups_dir)
    print(f"Backed up {layout_path.name} to {bk}")
    layout_path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", "utf-8")
    try:
        subprocess.run(
            ["herdr-app", "do", "layout.set", json.dumps({"layout": data})],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except Exception:
        pass
    print(f"Updated {layout_path.name} successfully")


def enforce_store_permissions(home: Path, dry_run: bool) -> None:
    store_file = home / "db-client.json"
    if store_file.exists():
        if dry_run:
            print(f"[dry-run] chmod 600 {store_file}")
        else:
            store_file.chmod(0o600)
            print(f"Enforced 0o600 permissions on {store_file}")


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv or sys.argv[1:])
    source_root = Path(__file__).resolve().parent
    mod_src = source_root / "mods" / MOD_NAME

    if not mod_src.is_dir():
        raise InstallError(f"Missing mod folder: {mod_src}")

    home = resolve_home(args.home)
    print(f"Herdr app home: {home}")

    print("Running herdr-app check...")
    run_mod_check(mod_src, home)
    print(f"✔ {MOD_NAME} passed check")

    mods_dir = home / "mods"
    backups_dir = home / "backups"
    if not args.dry_run:
        mods_dir.mkdir(parents=True, exist_ok=True)
        backups_dir.mkdir(parents=True, exist_ok=True)

    copy_mod(mod_src, mods_dir / MOD_NAME, args.dry_run)
    if not args.skip_venv:
        provision_db_venv(home, args.dry_run)
    update_keys_json(home / "keys.json", backups_dir, args.dry_run)
    update_layout_panel(home / "layouts" / f"{args.layout}.json", backups_dir, args.dry_run)
    enforce_store_permissions(home, args.dry_run)

    if not args.dry_run:
        run_mod_check(mods_dir / MOD_NAME, home)

    print("\n✅ Secure DB Workbench installed successfully!")
    print("  • Right-Side Dock: Click the 'DB' icon on the far-right dock")
    print(f"  • Popup Workbench: Press {SHORTCUT_KEY} (or click 'Popup' in the DB panel)")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except InstallError as exc:
        print(f"Install failed: {exc}", file=sys.stderr)
        sys.exit(1)
