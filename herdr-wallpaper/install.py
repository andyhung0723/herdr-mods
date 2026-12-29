#!/usr/bin/env python3
"""Install the Liquid Glass wallpaper and theme."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Look, Place, run

HERE = Path(__file__).resolve().parent
IMAGE = "backgrounds/liquid_glass.jpg"
SETTINGS = {
    "background": {"image": IMAGE, "fit": "cover"},
    "theme": {"light": "liquid-glass", "dark": "liquid-glass"},
}


def is_applied(layout: dict) -> bool:
    return all(layout.get(name) == value for name, value in SETTINGS.items())


def apply(layout: dict) -> bool:
    layout.update(SETTINGS)
    return True


LOOK = Look(
    name="liquid-glass",
    place=Place(is_applied, "the wallpaper and its theme", apply),
    copies=(
        (IMAGE, HERE / "assets" / "liquid_glass.jpg"),
        ("themes/liquid-glass.json", HERE.parent / "themes" / "liquid-glass.json"),
    ),
)

if __name__ == "__main__":
    raise SystemExit(run(LOOK))
