#!/usr/bin/env python3
"""Install services-inspector."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod, right_panel, run

MOD = Mod(
    source=Path(__file__).resolve().parent / "mods" / "services-inspector",
    keys=("ctrl-b shift-e",),
    place=right_panel("services", "services-inspector"),
)

if __name__ == "__main__":
    raise SystemExit(run(MOD))
