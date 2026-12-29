#!/usr/bin/env python3
"""Install enhanced-spaces, which replaces Herdr's list of spaces."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod, instead_of, run

MOD = Mod(
    source=Path(__file__).resolve().parent / "mods" / "enhanced-spaces",
    place=instead_of("spaces", "enhanced-spaces", "sheet-side:spaces"),
    only_in_layout=True,
)

if __name__ == "__main__":
    raise SystemExit(run(MOD))
