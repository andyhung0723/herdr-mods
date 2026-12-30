#!/usr/bin/env python3
"""Install enhanced-status, and the helper that tells it the current input source."""

import os
import plistlib
import subprocess
import sys
import time
from pathlib import Path
from typing import Optional
from xml.parsers.expat import ExpatError

REPOSITORY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPOSITORY))

from mod_installer import (
    InstallError,
    Mod,
    Place,
    Step,
    block_called,
    has_block,
    instead_of,
    remove_leftovers,
    run,
    shows,
)

STATUS_BAR = "enhanced-status"
MOD_FOLDER = f"mods/{STATUS_BAR}"
SOURCE = f"{MOD_FOLDER}/ime-watcher.swift"
HELPER = f"{MOD_FOLDER}/ime-watcher"
LABEL = "com.herdr.ime-watcher"
SERVICE = f"gui/{os.getuid()}/{LABEL}"


def launchctl(*arguments: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["launchctl", *arguments],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )


def is_loaded() -> bool:
    return launchctl("print", SERVICE).returncode == 0


def unload() -> None:
    # bootout returns before the program is gone, and bootstrap fails until then
    launchctl("bootout", SERVICE)
    deadline = time.monotonic() + 5
    while is_loaded():
        if time.monotonic() > deadline:
            raise InstallError(
                "The input source helper didn't stop. "
                f"Stop it with: launchctl bootout {SERVICE}"
            )
        time.sleep(0.1)


def build(source: Path, helper: Path) -> None:
    """Replaces the helper only when the new one is complete, because it may be running."""
    unfinished = helper.with_name(f"{helper.name}.new")
    try:
        result = subprocess.run(
            ["swiftc", "-O", str(source), "-o", str(unfinished)],
            capture_output=True,
            text=True,
            timeout=300,
            check=False,
        )
        problem = ""
        if result.returncode:
            code = f"swiftc ended with code {result.returncode}."
            problem = result.stderr.strip() or code
        else:
            unfinished.replace(helper)
    except FileNotFoundError:
        problem = "Can't find swiftc."
    finally:
        unfinished.unlink(missing_ok=True)
    if problem:
        raise InstallError(
            "The status bar can't show changes of the input source, "
            f"because its helper couldn't be built:\n{problem}\n"
            "Install Apple's tools with xcode-select --install, then run this again."
        )


def read_login_item(file: Path) -> dict:
    """Empty when there is none. Someone else may own one that can't be read."""
    try:
        item = plistlib.loads(file.read_bytes())
        if program_of(item):
            return item
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, ExpatError):
        pass
    raise InstallError(
        f"Can't tell which program {file} starts, so that file and the input source "
        "helper were left as they are. To set the helper up again, remove that file "
        "and run this again."
    )


def program_of(login_item: object) -> Optional[Path]:
    if not isinstance(login_item, dict):
        return None
    arguments = login_item.get("ProgramArguments")
    first = arguments[0] if isinstance(arguments, list) and arguments else None
    program = login_item.get("Program") or first
    return Path(program) if isinstance(program, str) else None


def input_source_helper(herdr, changes):
    """The helper runs as long as a layout shows the status bar."""
    if sys.platform != "darwin" or not herdr.is_the_usual_one:
        return None
    source, helper = herdr.home / SOURCE, herdr.home / HELPER
    login_item = Path.home() / "Library" / "LaunchAgents" / f"{LABEL}.plist"
    wanted = {
        "Label": LABEL,
        "ProgramArguments": [str(helper)],
        "RunAtLoad": True,
        "KeepAlive": True,
    }
    current = read_login_item(login_item)
    program = program_of(current)
    is_ours = program is not None and program.resolve() == helper
    is_needed = herdr.read(SOURCE) is not None and any(
        shows(herdr.read_layout(name), STATUS_BAR) for name in herdr.layouts()
    )
    is_built = (
        is_needed
        and SOURCE not in changes
        and os.access(helper, os.X_OK)
        and helper.stat().st_mtime >= source.stat().st_mtime
    )

    def start() -> str:
        if not is_built:
            print("Building the input source helper...", flush=True)
            build(source, helper)
        login_item.parent.mkdir(parents=True, exist_ok=True)
        login_item.write_bytes(plistlib.dumps(wanted))
        unload()
        started = launchctl("bootstrap", SERVICE.rpartition("/")[0], str(login_item))
        if started.returncode:
            raise InstallError(
                "The input source helper didn't start: "
                f"{started.stderr.strip()}\nTo try again, run this again."
            )
        return "The input source helper is running. It also starts when you log in."

    def stop() -> str:
        unload()
        login_item.unlink(missing_ok=True)
        helper.unlink(missing_ok=True)
        remove_leftovers(herdr, [HELPER])
        return "Stopped the input source helper and removed its login item."

    if is_needed:
        if program and program.exists() and not is_ours:
            raise InstallError(
                "The status bar may not show changes of the input source, "
                f"because {login_item} already starts another program: {program}\n"
                "To use the helper of this mod, remove that file and run this again."
            )
        if is_built and current == wanted and is_loaded():
            return None
        return Step("build and start the helper that watches the input source", start)
    if is_ours or (not current and helper.exists()):
        return Step("stop the helper that watches the input source", stop)
    return None


def add_status_bar(layout: dict) -> bool:
    in_older_herdr = instead_of("workspace-status", STATUS_BAR)
    return in_older_herdr.add(layout) or replace_gap_below_terminals(layout)


def replace_gap_below_terminals(layout: dict) -> bool:
    work = block_called(layout, "work")
    if work.get("type") != "column" or has_block(layout, "status"):
        return False
    # Mods that only open a window have a block of 0px at the end
    visible = [
        row
        for row in work.get("children", [])
        if not row.get("hidden") and row.get("size") != {"px": 0}
    ]
    last = visible[-1] if visible else {}
    is_empty = not last.get("children") and "content" not in last
    if last.get("id") != "work-bottom" or not is_empty:
        return False
    last.clear()
    last.update(id="status", type="block", size={"px": 32}, content={"mod": STATUS_BAR})
    return True


MOD = Mod(
    source=Path(__file__).resolve().parent / "mods" / STATUS_BAR,
    place=Place(
        lambda layout: shows(layout, STATUS_BAR),
        "the status bar below the terminals",
        add_status_bar,
    ),
    only_in_layout=True,
    stops_unless_shown=True,
    shares=(REPOSITORY / "agent_limits.py",),
    made_later=("ime-watcher",),
    last_step=input_source_helper,
)

if __name__ == "__main__":
    raise SystemExit(run(MOD))
