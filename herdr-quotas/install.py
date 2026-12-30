#!/usr/bin/env python3
"""Install agent-quotas."""

import sys
from pathlib import Path

REPOSITORY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPOSITORY))

from mod_installer import Mod, inside, installer_options, run

CARD = {
    "id": "agent-quotas-sidebar",
    "type": "block",
    "content": {"mod": "agent-quotas", "props": {"role": "widget"}},
    "size": {"px": 145},
    "min": 110,
    "max": 165,
}


def agent_quotas(herdr, options) -> Mod:
    card = inside("sidebar-lists", CARD, "a card in the sidebar")
    return Mod(
        source=Path(__file__).resolve().parent / "mods" / "agent-quotas",
        keys=("ctrl-b q",),
        shares=(REPOSITORY / "agent_limits.py",),
        place=None if options.without_widget else card,
        remove_block=CARD["id"] if options.remove_widget else "",
    )


if __name__ == "__main__":
    parser = installer_options("Install agent-quotas")
    parser.add_argument(
        "--without-widget", action="store_true", help="leave out the sidebar card"
    )
    parser.add_argument(
        "--remove-widget", action="store_true", help="only remove the sidebar card"
    )
    raise SystemExit(run(agent_quotas, parser))
