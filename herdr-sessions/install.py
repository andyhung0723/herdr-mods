#!/usr/bin/env python3
"""Install agent-sessions."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod, inside, installer_options, run

BLOCK = {
    "id": "sessions",
    "type": "block",
    "content": {"mod": "agent-sessions"},
    "size": {"weight": 1},
    "min": 100,
}


def agent_sessions(herdr, options) -> Mod:
    return Mod(
        source=Path(__file__).resolve().parent / "mods" / "agent-sessions",
        place=inside("sidebar-lists", BLOCK, "at the bottom of the sidebar's lists"),
        only_in_layout=True,
        remove_block=BLOCK["id"] if options.remove_widget else "",
    )


if __name__ == "__main__":
    parser = installer_options("Install agent-sessions")
    parser.add_argument(
        "--remove-widget", action="store_true", help="only remove the sidebar block"
    )
    raise SystemExit(run(agent_sessions, parser))
