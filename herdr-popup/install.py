#!/usr/bin/env python3
"""Install popup-terminal."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod, controller, run

MOD = Mod(
    source=Path(__file__).resolve().parent / "mods" / "popup-terminal",
    keys=("ctrl-b t",),
    action="popup-terminal.toggle",
    place=controller("popup-terminal"),
    only_in_layout=True,
    keys_in_layout=True,
)

if __name__ == "__main__":
    raise SystemExit(run(MOD))
