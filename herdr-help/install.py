#!/usr/bin/env python3
"""Install enhanced-help, which replaces Herdr's own help window."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod, run

MOD = Mod(
    source=Path(__file__).resolve().parent / "mods" / "enhanced-help",
    keys=("ctrl-b h", "ctrl-b ?", "cmd-/", "cmd-shift-/"),
    may_replace=("app.help",),
)

if __name__ == "__main__":
    raise SystemExit(run(MOD))
