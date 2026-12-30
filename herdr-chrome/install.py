#!/usr/bin/env python3
"""Install enhanced-workspace-chrome and glass-pane."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import (
    Mod,
    Place,
    block_called,
    blocks,
    content,
    has_block,
    is_top_of_sidebar,
    run,
    shows,
)

MODS = Path(__file__).resolve().parent / "mods"
SHIPPED = "workspace-chrome"
CLOCK = "enhanced-workspace-chrome"


def is_footer(node: dict) -> bool:
    props = content(node).get("props")
    return isinstance(props, dict) and props.get("footer") is True


def add_clock(layout: dict) -> bool:
    return replace_header(layout) or add_below_top_of_sidebar(layout)


def replace_header(layout: dict) -> bool:
    """The clock changes the height of the block called brand, so it has to be that one."""
    shipped = [node for node in blocks(layout) if content(node).get("mod") == SHIPPED]
    brand = next((node for node in shipped if node.get("id") == "brand"), None)
    if brand is None:
        return False
    brand["size"] = {"px": 106}
    for node in shipped:
        if node is brand or is_footer(node):
            node["content"]["mod"] = CLOCK
    return True


def add_below_top_of_sidebar(layout: dict) -> bool:
    sidebar = block_called(layout, "sidebar")
    if sidebar.get("type") != "column" or has_block(layout, "brand"):
        return False
    for position, node in enumerate(sidebar.get("children", []), start=1):
        if is_top_of_sidebar(node):
            clock = {"id": "brand", "type": "block", "size": {"px": 86}}
            sidebar["children"].insert(position, {**clock, "content": {"mod": CLOCK}})
            return True
    return False


MOD = Mod(
    source=MODS / CLOCK,
    place=Place(
        lambda layout: shows(layout, CLOCK),
        "the clock at the top of the sidebar",
        add_clock,
    ),
    only_in_layout=True,
    stops_unless_shown=True,
    comes_with=(Mod(source=MODS / "glass-pane"),),
)

if __name__ == "__main__":
    raise SystemExit(run(MOD))
