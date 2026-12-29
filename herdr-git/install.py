#!/usr/bin/env python3
"""Install enhanced-git, which replaces Herdr's Changes panel."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod, instead_of, run

MOD = Mod(
    source=Path(__file__).resolve().parent / "mods" / "enhanced-git",
    keys=("ctrl-b g",),
    place=instead_of("changes", "enhanced-git"),
)

if __name__ == "__main__":
    raise SystemExit(run(MOD))
