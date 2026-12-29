#!/usr/bin/env python3
"""Install loadout, and tell it where Node and Agent Loadout are.

Herdr is opened from the Dock, so its PATH usually has neither of them.
"""

from __future__ import annotations

import re
import shutil
import subprocess
import sys
from argparse import Namespace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Herdr, InstallError, Mod, encode, installer_options, run

MIN_NODE = 24


def node_version(node: Path) -> tuple[int, ...]:
    try:
        shown = subprocess.run(
            [str(node), "--version"], capture_output=True, text=True, check=True
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        return ()
    return tuple(int(part) for part in re.findall(r"\d+", shown))


def find_node(chosen: Path | None, last_used: str | None) -> Path:
    if chosen:
        candidates = [chosen.expanduser()]
    else:
        nvm = sorted(
            Path.home().glob(".nvm/versions/node/v*/bin/node"), key=node_version
        )
        known = [
            last_used,
            shutil.which("node"),
            *reversed(nvm),
            "/opt/homebrew/bin/node",
        ]
        candidates = [Path(path) for path in known if path]
    for node in candidates:
        if node_version(node) >= (MIN_NODE,):
            return node.resolve()
    raise InstallError(f"Can't find Node {MIN_NODE} or later. Point to it with --node.")


def find_loadout(repository: Path | None, last_used: str | None) -> Path:
    command = shutil.which("loadout")
    if repository:
        candidates = [repository.expanduser() / "bin" / "loadout.js"]
    else:
        candidates = [Path(path).resolve() for path in (last_used, command) if path]
    for script in candidates:
        if script.name == "loadout.js" and script.is_file():
            return script.resolve()
    raise InstallError(
        "Can't find Agent Loadout. "
        "Point to your clone with --loadout-repo ~/path/to/agent-loadout"
    )


def loadout(herdr: Herdr, options: Namespace) -> Mod:
    def settings() -> dict[str, bytes]:
        config = herdr.read_json("mods/loadout/config.json", missing={})
        config["node"] = str(find_node(options.node, config.get("node")))
        config["bin"] = str(find_loadout(options.loadout_repo, config.get("bin")))
        for name in ("manifest", "state"):
            if chosen := getattr(options, name):
                config[name] = str(chosen.expanduser().resolve())
        return {"config.json": encode(config)}

    return Mod(
        source=Path(__file__).resolve().parent / "mods" / "loadout",
        keys=("ctrl-b l",),
        settings=settings,
    )


if __name__ == "__main__":
    parser = installer_options("Install loadout")
    parser.add_argument("--loadout-repo", type=Path, help="your Agent Loadout clone")
    parser.add_argument("--node", type=Path, help=f"Node {MIN_NODE} or later")
    parser.add_argument("--manifest", type=Path, help="manifest for loadout to use")
    parser.add_argument("--state", type=Path, help="state file for loadout to use")
    raise SystemExit(run(loadout, parser))
