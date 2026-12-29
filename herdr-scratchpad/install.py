#!/usr/bin/env python3
"""Install scratchpad."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod, controller, run

MOD = Mod(
    source=Path(__file__).resolve().parent / "mods" / "scratchpad",
    keys=("ctrl-b s",),
    action="scratchpad.toggle",
    place=controller("scratchpad"),
    only_in_layout=True,
)

if __name__ == "__main__":
    raise SystemExit(run(MOD))
