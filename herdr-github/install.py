#!/usr/bin/env python3
"""Install github-hub."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod, run

MOD = Mod(
    source=Path(__file__).resolve().parent / "mods" / "github-hub",
    keys=("ctrl-b shift-g",),
)

if __name__ == "__main__":
    raise SystemExit(run(MOD))
