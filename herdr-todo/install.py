#!/usr/bin/env python3
"""Install todo-list."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod, right_panel, run

MOD = Mod(
    source=Path(__file__).resolve().parent / "mods" / "todo-list",
    keys=("ctrl-b o",),
    place=right_panel("todo", "todo-list"),
)

if __name__ == "__main__":
    raise SystemExit(run(MOD))
