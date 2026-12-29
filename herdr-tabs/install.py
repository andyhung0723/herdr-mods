#!/usr/bin/env python3
"""Install enhanced-tabs and tool-dock."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod, Place, has_block, instead_of, run, shows

MODS = Path(__file__).resolve().parent / "mods"


def is_docked(layout: dict) -> bool:
    return shows(layout, "tool-dock")


def dock(layout: dict) -> bool:
    if layout.get("type") != "row" or has_block(layout, "tool-dock"):
        return False
    layout.setdefault("children", []).append(
        {
            "id": "tool-dock",
            "type": "block",
            "content": {"mod": "tool-dock"},
            "size": {"px": 48},
            "min": 48,
            "max": 48,
            "resizable": False,
        }
    )
    return True


MOD = Mod(
    source=MODS / "enhanced-tabs",
    place=instead_of("tabs", "enhanced-tabs", "sheet-tabs"),
    only_in_layout=True,
    comes_with=(
        Mod(
            source=MODS / "tool-dock",
            place=Place(is_docked, "the panel buttons at the right edge", dock),
        ),
    ),
)

if __name__ == "__main__":
    raise SystemExit(run(MOD))
