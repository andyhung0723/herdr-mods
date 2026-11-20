#!/usr/bin/env python3
"""Install Herdr Agent Scheduler (agent-schedule) mod and macOS launchd tick daemon."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MOD_NAME = "agent-schedule"
SHORTCUT_KEY = "ctrl-b k"
ACTION_OPEN = f"mod.open:{MOD_NAME}"
PANEL_CHILD_ID = "schedule"
LAUNCH_LABEL = "com.herdr.agent-scheduler"


class InstallError(RuntimeError):
    pass


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Install Herdr Agent Scheduler")
    parser.add_argument("--home", type=Path, help="Herdr app home (default: ~/.config/herdr-app)")
    parser.add_argument("--layout", default="main-popup", help="Personal layout (default: main-popup)")
    parser.add_argument("--skip-launchd", action="store_true", help="Skip installing macOS LaunchAgent")
    parser.add_argument("--dry-run", action="store_true", help="Validate and print plan without writing")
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
    runner = dest / "scheduler.py"
    if runner.exists():
        runner.chmod(0o755)
    print(f"Installed mod: {dest}")


def render_plist(python_bin: str, scheduler_path: Path, home: Path) -> str:
    log_dir = home / "data"
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LAUNCH_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{python_bin}</string>
    <string>{scheduler_path}</string>
    <string>--home</string>
    <string>{home}</string>
    <string>--tick</string>
  </array>
  <key>StartInterval</key>
  <integer>60</integer>
  <key>RunAtLoad</key>
  <false/>
  <key>StandardOutPath</key>
  <string>{log_dir}/agent-scheduler.out.log</string>
  <key>StandardErrorPath</key>
  <string>{log_dir}/agent-scheduler.err.log</string>
</dict>
</plist>
"""


def is_launch_agent_loaded(service: str) -> bool:
    res = subprocess.run(["launchctl", "print", service], capture_output=True, check=False)
    return res.returncode == 0


def unload_launch_agent(service: str, timeout_s: float = 5.0) -> None:
    subprocess.run(["launchctl", "bootout", service], capture_output=True, check=False)
    deadline = time.monotonic() + timeout_s
    while is_launch_agent_loaded(service) and time.monotonic() < deadline:
        time.sleep(0.1)


def install_launch_agent(scheduler_path: Path, home: Path, dry_run: bool) -> None:
    if sys.platform != "darwin":
        print("Non-macOS platform; skipping LaunchAgent setup.")
        return
    python_bin = shutil.which("python3") or sys.executable
    plist = Path.home() / "Library" / "LaunchAgents" / f"{LAUNCH_LABEL}.plist"
    domain = f"gui/{os.getuid()}"
    if dry_run:
        print(f"[dry-run] Write {plist} and bootstrap {domain}/{LAUNCH_LABEL}")
        return
    (home / "data").mkdir(parents=True, exist_ok=True)
    plist.parent.mkdir(parents=True, exist_ok=True)
    plist.write_text(render_plist(python_bin, scheduler_path, home), encoding="utf-8")
    unload_launch_agent(f"{domain}/{LAUNCH_LABEL}")
    res = subprocess.run(["launchctl", "bootstrap", domain, str(plist)], capture_output=True, text=True, check=False)
    if res.returncode != 0:
        print(f"Warning: could not bootstrap {LAUNCH_LABEL}: {res.stderr.strip()}", file=sys.stderr)
        return
    print(f"✔ Started LaunchAgent: {LAUNCH_LABEL} (ticks every 60s)")


def update_keys_json(keys_path: Path, backups_dir: Path, dry_run: bool) -> None:
    data: dict[str, Any] = {}
    if keys_path.exists():
        data = json.loads(keys_path.read_text("utf-8"))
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
    data = json.loads(layout_path.read_text("utf-8"))
    panel_body = find_node(data, "panel-body")
    if panel_body is None or not isinstance(panel_body.get("children"), list):
        print(f"Could not locate 'panel-body' stack in {layout_path.name}")
        return
    children = panel_body["children"]
    if any(c.get("id") == PANEL_CHILD_ID for c in children):
        print(f"'{PANEL_CHILD_ID}' block already present in panel-body")
        return
    children.append({"id": PANEL_CHILD_ID, "type": "block", "content": {"mod": MOD_NAME}})
    if dry_run:
        print(f"[dry-run] Add '{PANEL_CHILD_ID}' block to {layout_path.name}")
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
    if not args.skip_launchd:
        install_launch_agent(mods_dir / MOD_NAME / "scheduler.py", home, args.dry_run)
    update_keys_json(home / "keys.json", backups_dir, args.dry_run)
    update_layout_panel(home / "layouts" / f"{args.layout}.json", backups_dir, args.dry_run)

    if not args.dry_run:
        run_mod_check(mods_dir / MOD_NAME, home)

    print("\n✅ Agent Scheduler installed successfully!")
    print("  • Right-Side Dock: Click the 'Tasks' (clock) icon on the far-right dock")
    print(f"  • Popup Workbench: Press {SHORTCUT_KEY} (or click 'Popup' in the panel)")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except InstallError as exc:
        print(f"Install failed: {exc}", file=sys.stderr)
        sys.exit(1)
