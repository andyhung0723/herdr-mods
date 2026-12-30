#!/usr/bin/env python3
"""Turn a layout that has the mods it needs into the Workspace view."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import (
    InstallError,
    Look,
    Place,
    blocks,
    command_line,
    content,
    installer_options,
    is_top_of_sidebar,
    pick_layout,
    run,
)

REPOSITORY = Path(__file__).resolve().parents[1]
# The buttons in enhanced-agents show and hide the lists by these names
LISTS = {
    "agents": "enhanced-agents",
    "spaces": "enhanced-spaces",
    "sessions": "agent-sessions",
}
FROM_INSTALLER = {
    "enhanced-agents": "herdr-agents",
    "enhanced-spaces": "herdr-spaces",
    "agent-sessions": "herdr-sessions",
    "enhanced-tabs": "herdr-tabs",
    "tool-dock": "herdr-tabs",
    "enhanced-status": "herdr-status",
}


def block_of(layout: dict, mod: str) -> dict:
    return next((n for n in blocks(layout) if content(n).get("mod") == mod), {})


def has_option(layout: dict, mod: str, option: str) -> bool:
    props = content(block_of(layout, mod)).get("props")
    return isinstance(props, dict) and props.get(option) is True


def is_workspace(layout: dict) -> bool:
    navigation = has_option(layout, "enhanced-agents", "workspaceNav")
    return navigation and has_option(layout, "enhanced-spaces", "workspaceTree")


def turn_on(node: dict, option: str) -> None:
    props = content(node).get("props")
    node["content"]["props"] = {
        **(props if isinstance(props, dict) else {}),
        option: True,
    }


def keeps_its_look(layout: dict) -> bool:
    """Newer versions of Herdr have a look that also works with light themes."""
    return any(map(is_top_of_sidebar, blocks(layout)))


def required_blocks(layout: dict) -> dict:
    found = {}
    names = ["sidebar-lists", *LISTS]
    if not keeps_its_look(layout):
        names += ["sidebar", "work-body", "main"]
    for name in names:
        named = [node for node in blocks(layout) if node.get("id") == name]
        if len(named) != 1:
            raise InstallError(
                f"The layout needs exactly one block called {name}. "
                "Use one that is based on Herdr's main layout."
            )
        found[name] = named[0]

    if found["sidebar-lists"].get("type") != "column":
        raise InstallError("The block called sidebar-lists has to be a column.")
    in_lists = {node.get("id") for node in found["sidebar-lists"].get("children", [])}
    for name, mod in LISTS.items():
        shows_mod = found[name].get("type") == "block" and (
            content(found[name]).get("mod") == mod
        )
        if name not in in_lists or not shows_mod:
            raise InstallError(
                f"{mod} has to be in sidebar-lists, in a block called {name}."
            )
    if "main" in found and not isinstance(content(found["main"]).get("pane"), dict):
        raise InstallError("The block called main doesn't show terminals.")
    return found


def turn_into_workspace(layout: dict, named: dict) -> None:
    add_navigation(named)
    if not keeps_its_look(layout):
        make_dark(layout, named)


def add_navigation(named: dict) -> None:
    lists = named["sidebar-lists"]
    agents, spaces, sessions = in_order = [named[name] for name in LISTS]
    others = [node for node in lists["children"] if node.get("id") not in LISTS]
    lists.update(children=in_order + others, resizable=False)
    agents.update(size={"px": 42}, min=42, hidden=False)
    spaces.update(size={"weight": 1}, min=0, hidden=False)
    sessions.update(size={"weight": 1}, min=0, hidden=True)
    turn_on(agents, "workspaceNav")
    turn_on(spaces, "workspaceTree")


def make_dark(layout: dict, named: dict) -> None:
    pane = named["main"]["content"]["pane"]
    bars = [
        block_of(layout, mod)
        for mod in ("enhanced-tabs", "tool-dock", "enhanced-status")
    ]
    for node in (named["sidebar"], *bars):
        node.update(background="#181c21", radius=8)
        node.pop("shadow", None)
    named["work-body"].update(gap=8, padding=[8, 0])
    pane.update(background="#101317", radius=8, gap=8)
    layout.update(background="#101317", terminal_opacity=1, gap=8, padding=8)


def workspace_view(herdr, options) -> Look:
    own = pick_layout(herdr, options.layout)

    def is_missing(mod: str) -> bool:
        return herdr.read(f"mods/{mod}/main.js") is None

    def installers_to_run(layout: dict) -> list:
        folders = [
            folder
            for mod, folder in FROM_INSTALLER.items()
            if is_missing(mod) or not block_of(layout, mod)
        ]
        # The header of the terminals uses this one, so it isn't in a block
        if is_missing("glass-pane"):
            folders.append("herdr-chrome")
        return list(dict.fromkeys(folders))

    def checked_blocks(layout: dict) -> dict:
        to_layout = ["--layout", own] if own else []
        commands = [
            command_line(herdr, REPOSITORY / folder / "install.py", *to_layout)
            for folder in installers_to_run(layout)
        ]
        if commands:
            raise InstallError(
                "The Workspace view needs mods that aren't installed yet, "
                "or aren't in this layout. Install them first:\n  "
                + "\n  ".join(commands)
            )
        return required_blocks(layout)

    def is_done(layout: dict) -> bool:
        return is_workspace(layout) and bool(checked_blocks(layout))

    def add(layout: dict) -> bool:
        turn_into_workspace(layout, checked_blocks(layout))
        return True

    return Look("workspace-view", Place(is_done, "the Workspace view", add))


if __name__ == "__main__":
    raise SystemExit(
        run(workspace_view, installer_options("Turn on the Workspace view"))
    )
