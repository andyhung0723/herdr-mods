"""Shared by the herdr-*/install.py files, which only describe their mod and where it goes.

run() works out every change before it writes anything, backs up what it replaces, and puts
everything back if a write fails.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Callable, Dict, Iterator, List, Optional, Set, Tuple, Union

DEFAULT_HOME = "~/.config/herdr-app"
KEYS = "keys.json"
LAYOUT_FILE = r"layouts/[^/]+\.json"
OWN_LAYOUT = "main-popup"
SHIPPED_LAYOUTS = {"main", "terminals", "win98"}
# Herdr saves window sizes and the like here whenever it wants
STATE = {"shared.json", "installed.json"}
NOT_PART_OF_A_MOD = {"gpui-kit.d.ts", "jsconfig.json", ".DS_Store", "__pycache__"}

# Path inside the Herdr folder -> content, or None when there is no such file
Files = Dict[str, Optional[bytes]]


class InstallError(RuntimeError):
    """Found before anything was written."""


class WriteError(InstallError):
    """Something went wrong while writing. The message says what state the files are in."""


@dataclass(frozen=True)
class Place:
    """Where something shows up in a layout."""

    is_in: Callable[[dict], bool]
    where: str
    add: Callable[[dict], bool]  # False when the layout has no place for it
    button_from_tabs: bool = False


@dataclass(frozen=True)
class Step:
    """Something outside the Herdr folder. When it fails, the installed files stay."""

    does: str
    run: Callable[[], str]  # returns what to tell the user


def no_step(herdr: Herdr, changes: Files) -> Optional[Step]:
    return None


@dataclass(frozen=True)
class Mod:
    source: Path
    keys: Tuple[str, ...] = ()
    action: str = ""
    place: Optional[Place] = None
    only_in_layout: bool = False
    stops_unless_shown: bool = False  # even an update, when there is no place for it
    keys_in_layout: bool = False
    may_replace: Tuple[str, ...] = ()
    settings: Callable[[], Dict[str, bytes]] = dict
    remove_block: str = ""
    comes_with: Tuple[Mod, ...] = ()
    shares: Tuple[Path, ...] = ()  # files that more than one mod gets a copy of
    made_later: Tuple[str, ...] = ()  # files in its folder that the last step makes
    last_step: Callable[[Herdr, Files], Optional[Step]] = no_step

    @property
    def name(self) -> str:
        return self.source.name

    @property
    def main_file(self) -> str:
        return f"mods/{self.name}/main.js"

    def files(self) -> Files:
        from_repository = {
            name: (self.source / name).read_bytes()
            for name in files_in(self.source)
            if name not in self.made_later
        }
        shared = {path.name: path.read_bytes() for path in self.shares}
        return {
            f"mods/{self.name}/{name}": data
            for name, data in {**from_repository, **shared, **self.settings()}.items()
        }

    def owns(self, file: str) -> bool:
        return file.startswith(f"mods/{self.name}/")

    def shown_by(self, file: str) -> Set[Tuple[str, object]]:
        """The settings that need this file."""
        return {("mod", self.name)} if file == self.main_file else set()

    @property
    def opens_with(self) -> str:
        return self.action or f"mod.open:{self.name}"

    def is_opened_by(self, action: object) -> bool:
        if isinstance(action, dict):
            arguments = action.get("args") or {}
            opened = arguments.get("name") if isinstance(arguments, dict) else None
            return action.get("command") == "mod.open" and opened == self.name
        return action in (self.opens_with, f"mod.open:{self.name}")


@dataclass(frozen=True)
class Look:
    """Changes how a layout looks, without a mod."""

    name: str
    place: Place
    copies: Tuple[Tuple[str, Path], ...] = ()  # the main file comes first

    keys = made_later = comes_with = ()
    keys_in_layout = False
    only_in_layout = True
    stops_unless_shown = False
    remove_block = ""
    last_step = staticmethod(no_step)

    @property
    def main_file(self) -> str:
        return self.copies[0][0] if self.copies else ""

    def files(self) -> Files:
        return {name: source.read_bytes() for name, source in self.copies}

    def owns(self, file: str) -> bool:
        return file in dict(self.copies)

    def shown_by(self, file: str) -> Set[Tuple[str, object]]:
        if file.startswith("themes/"):
            return {(key, Path(file).stem) for key in ("theme", "light", "dark")}
        return {("image", file)}

    def is_opened_by(self, action: object) -> bool:
        return False


Part = Union[Mod, Look]


# Places in a layout


def blocks(node: dict) -> Iterator[dict]:
    yield node
    for child in node.get("children", []):
        yield from blocks(child)


def is_layout(node: object) -> bool:
    children = node.get("children", []) if isinstance(node, dict) else None
    return isinstance(children, list) and all(map(is_layout, children))


def content(node: dict) -> dict:
    found = node.get("content")
    return found if isinstance(found, dict) else {}


def shows(layout: dict, mod: str) -> bool:
    return any(content(node).get("mod") == mod for node in blocks(layout))


def block_called(layout: dict, name: str) -> dict:
    return next((node for node in blocks(layout) if node.get("id") == name), {})


def has_block(layout: dict, name: str) -> bool:
    return bool(block_called(layout, name))


def is_panel(node: dict, *names: str) -> bool:
    """Newer versions of Herdr draw several panels with one mod: "a-mod:its-part"."""
    shown, props = content(node).get("mod"), content(node).get("props")
    part = props.get("part") if isinstance(props, dict) else None
    return shown in names or f"{shown}:{part}" in names


def is_top_of_sidebar(node: dict) -> bool:
    """The row with the window buttons and the fold button, in Herdr 0.1.21's main layout."""
    return is_panel(node, "sheet-side:top")


def instead_of(shipped: str, mod: str, *newer: str) -> Place:
    def add(layout: dict) -> bool:
        replaced = [node for node in blocks(layout) if is_panel(node, shipped, *newer)]
        for node in replaced:
            node["content"]["mod"] = mod
        return bool(replaced)

    where = f"replaces Herdr's own {shipped} panel"
    return Place(lambda layout: shows(layout, mod), where, add)


def inside(parent: str, block: dict, where: str, **options: bool) -> Place:
    mod = block["content"]["mod"]

    def add(layout: dict) -> bool:
        holder = block_called(layout, parent)
        if has_block(layout, block["id"]) or "children" not in holder:
            return False
        holder["children"].append(copy.deepcopy(block))
        return True

    return Place(lambda layout: shows(layout, mod), where, add, **options)


def right_panel(name: str, mod: str) -> Place:
    block = {"id": name, "type": "block", "content": {"mod": mod}}
    return inside("panel-body", block, "in the right panel", button_from_tabs=True)


def controller(mod: str) -> Place:
    """An invisible block that listens for the mod's shortcut and opens its window."""
    block = {
        "id": f"{mod}-controller",
        "type": "block",
        "size": {"px": 0},
        "min": 0,
        "max": 0,
        "content": {"mod": mod, "props": {"role": "controller"}},
    }

    def holds_the_terminals(node: dict) -> bool:
        return node.get("type") == "column" and any(
            content(inner).get("tab") == "active"
            for child in node.get("children", [])
            for inner in blocks(child)
        )

    def add(layout: dict) -> bool:
        column = next(filter(holds_the_terminals, blocks(layout)), None)
        if column is None or has_block(layout, block["id"]):
            return False
        column["children"].append(copy.deepcopy(block))
        return True

    where = "added, invisible until you open it"
    return Place(lambda layout: shows(layout, mod), where, add)


# The Herdr folder


def files_in(folder: Path) -> List[str]:
    return [
        path.relative_to(folder).as_posix()
        for path in sorted(folder.rglob("*"))
        if (path.is_file() or path.is_symlink())
        and not NOT_PART_OF_A_MOD.intersection(path.relative_to(folder).parts)
    ]


def settings_in(value: object, name: str = "") -> Iterator[Tuple[str, object]]:
    """Every setting in a JSON file with its name, however deep it is."""
    if isinstance(value, dict):
        for key, inner in value.items():
            yield from settings_in(inner, key)
    elif isinstance(value, list):
        for inner in value:
            yield from settings_in(inner, name)
    else:
        yield name, value


def encode(value: dict) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def digest(data: Optional[bytes]) -> Optional[str]:
    return None if data is None else hashlib.sha256(data).hexdigest()


class Herdr:
    def __init__(self, home: Optional[Path]):
        chosen = home or os.environ.get("HERDR_APP_HOME") or DEFAULT_HOME
        self.home = Path(chosen).expanduser().resolve()
        self.seen: Files = {}
        self.choices_seen: Optional[Files] = None
        if not (self.home / "layouts").is_dir():
            raise InstallError(
                f"{self.home} is not a Herdr folder. "
                "Open Herdr once first, or pass the right folder with --home."
            )
        shown = self.read_json("shared.json", missing={}).get("layout")
        self.shown = shown if isinstance(shown, str) else "main"

    @property
    def is_the_usual_one(self) -> bool:
        return self.home == Path(DEFAULT_HOME).expanduser().resolve()

    def after(self, changes: Files) -> Herdr:
        """The same folder with these changes, whether or not they were written yet."""
        later = copy.copy(self)
        later.seen = {**self.seen, **changes}
        return later

    def layouts(self) -> List[str]:
        on_disk = {f"layouts/{file.name}" for file in self.home.glob("layouts/*.json")}
        planned = {name for name in self.seen if re.fullmatch(LAYOUT_FILE, name)}
        return sorted(
            Path(name).stem for name in on_disk | planned if self.read(name) is not None
        )

    def read(self, name: str) -> Optional[bytes]:
        """The content the plan is based on. It stays the same when the file changes."""
        if name not in self.seen:
            self.seen[name] = self.read_now(name)
        return self.seen[name]

    def read_now(self, name: str) -> Optional[bytes]:
        path = self.path_of(name)
        return path.read_bytes() if path.exists() else None

    def path_of(self, name: str) -> Path:
        """Refuses links, so that nothing outside the Herdr folder gets changed."""
        path = self.home / name
        steps = Path(name).parts
        for depth in range(1, len(steps) + 1):
            part = self.home.joinpath(*steps[:depth])
            if part.is_symlink():
                raise InstallError(
                    f"{part} is a link. Replace it with the real file or folder first."
                )
            if part.exists() and part.is_dir() == (part == path):
                raise InstallError(f"{part} is in the way. Move it somewhere else.")
        return path

    def stop_if_changed(self, *names: str) -> None:
        for name in names:
            if self.read_now(name) != self.read(name):
                raise InstallError(
                    f"{self.home / name} just changed. Run this again to use the new version."
                )

    def read_json(self, name: str, missing: Optional[dict] = None) -> dict:
        raw = self.read(name)
        if raw is None and missing is not None:
            return missing
        if raw is None:
            raise InstallError(
                f"{self.home / name} doesn't exist. "
                "Open Herdr once first, so that it can create it."
            )
        return self.parse(self.home / name, raw)

    @staticmethod
    def parse(file: Path, raw: bytes) -> dict:
        try:
            value = json.loads(raw)
        except ValueError as error:
            raise InstallError(f"Can't read {file}: {error}") from error
        if not isinstance(value, dict):
            raise InstallError(f"{file} should contain a JSON object.")
        return value

    def read_layout(self, name: str) -> dict:
        file = f"layouts/{name}.json"
        tree = self.read_json(file)
        if not is_layout(tree):
            raise InstallError(f"{self.home / file} has blocks that can't be read.")
        return tree

    def read_choices(self) -> Files:
        """What the user picked in Herdr. It is only read, so links are fine here."""
        state = sorted(self.home.glob("layouts/.state/*.json"))
        return {
            str(file.relative_to(self.home)): file.read_bytes()
            for file in (*state, self.home / "settings.json")
            if file.exists()
        }

    def saved_choices(self) -> Dict[str, dict]:
        self.choices_seen = self.read_choices()
        choices = {
            name: self.parse(self.home / name, raw)
            for name, raw in self.choices_seen.items()
        }
        for name, saved in choices.items():
            if name.startswith("layouts/"):
                # This is Herdr's own copy of the layout, not a choice
                saved.pop("file", None)
        return choices

    def stop_if_choices_changed(self) -> None:
        was_read = self.choices_seen is not None
        if was_read and self.choices_seen != self.read_choices():
            raise InstallError(
                "Something was just changed in Herdr. "
                "Run this again to use the new settings."
            )

    def shell_command(self, action: str, layout: str, *more: str) -> str:
        """Something to do with a layout, written out for the user to paste."""
        home = f"HERDR_APP_HOME={shlex.quote(str(self.home))} "
        command = ["herdr-app", "do", action, "--name", layout, *more]
        return ("" if self.is_the_usual_one else home) + shlex.join(command)

    def command(self, *arguments: str) -> Tuple[bool, str]:
        try:
            result = subprocess.run(
                ["herdr-app", *arguments],
                env={**os.environ, "HERDR_APP_HOME": str(self.home)},
                capture_output=True,
                text=True,
                timeout=45,
                check=False,
            )
        except FileNotFoundError as error:
            raise InstallError(
                "Can't find the herdr-app command. Add it to your PATH first."
            ) from error
        except subprocess.TimeoutExpired as error:
            raise InstallError(
                f"herdr-app {arguments[0]} took longer than 45 seconds."
            ) from error
        return result.returncode == 0, (result.stdout + result.stderr).strip()

    def check(self, mod: Path) -> None:
        works, message = self.command("check", str(mod))
        if not works:
            raise InstallError(f"{mod.name} fails herdr-app check:\n{message}")

    def copy_main_layout(self, name: str) -> None:
        """Herdr also copies the sizes and options the user chose, and switches to the copy."""
        copied, message = self.command(
            "do", "layout.clone", "--name", "main", "--as", name
        )
        if "no Herdr window" in message:
            raise InstallError(
                "Open Herdr first. It has to be running to copy its main layout."
            )
        if not copied:
            raise InstallError(
                f"Herdr couldn't copy its main layout: {message}\n"
                'Use "Duplicate layout" in its command palette, then run this again.'
            )


# Working out the changes


@dataclass
class Layout:
    name: str
    tree: dict
    is_own: bool = True

    @property
    def file(self) -> str:
        return f"layouts/{self.name}.json"


@dataclass
class Plan:
    done: str
    changes: Files = field(default_factory=dict)
    layout: Optional[Layout] = None
    copied: str = ""  # tells about the layout that was made for this
    summary: List[str] = field(default_factory=list)
    notes: List[str] = field(default_factory=list)

    @property
    def copies_main_layout(self) -> bool:
        layout = self.layout
        return bool(layout and not layout.is_own and layout.file in self.changes)


def pick_layout(herdr: Herdr, wanted: Optional[str]) -> Optional[str]:
    """Herdr resets its own layouts at every start, so only the user's can be changed."""
    installed = herdr.read_json("installed.json", missing={})
    shipped = SHIPPED_LAYOUTS | {
        name.partition(":")[2] for name in installed if name.startswith("layout:")
    }
    own = {path.stem for path in (herdr.home / "layouts").glob("*.json")} - shipped

    if wanted and wanted not in own:
        reason = "comes with Herdr" if wanted in shipped else "doesn't exist"
        raise InstallError(
            f"Can't use layout {wanted}, because it {reason}. "
            + (
                f"Your own layouts: {', '.join(sorted(own))}"
                if own
                else "You don't have your own yet. Leave out --layout to get one."
            )
        )
    choices = (wanted, herdr.shown, OWN_LAYOUT)
    return next((name for name in choices if name in own), None)


def plan_layout(
    herdr: Herdr, place: Optional[Place], wanted: Optional[str], may_copy: bool
) -> Layout:
    own = pick_layout(herdr, wanted)
    if not place:
        return Layout(wanted or herdr.shown, {})
    if own:
        return Layout(own, herdr.read_layout(own))
    main = herdr.read_layout("main")
    is_worth_a_copy = may_copy and place.add(copy.deepcopy(main))
    return Layout(OWN_LAYOUT if is_worth_a_copy else herdr.shown, main, is_own=False)


def is_new(herdr: Herdr, part: Part) -> bool:
    return not part.main_file or herdr.read(part.main_file) is None


def plan_files(herdr: Herdr, part: Part) -> Files:
    wanted = part.files()
    if isinstance(part, Mod):
        folder = herdr.path_of(part.main_file).parent
        for name in files_in(folder):
            if name not in part.made_later:
                wanted.setdefault(f"mods/{part.name}/{name}", None)
    return {name: data for name, data in wanted.items() if herdr.read(name) != data}


def plan_place(
    herdr: Herdr, part: Part, plan: Plan, is_wanted: bool, may_add: bool
) -> bool:
    """Returns whether the plan adds the part to the layout."""
    layout, place = plan.layout, part.place
    if place.is_in(layout.tree):
        return False

    with_it = copy.deepcopy(layout.tree)
    has_room = place.add(with_it)
    if has_room and (is_wanted or may_add):
        layout.tree = with_it
        plan.changes[layout.file] = encode(layout.tree)
        plan.summary.append(f"Layout {layout.name}: {place.where}")
        if place.button_from_tabs and not shows(layout.tree, "tool-dock"):
            plan.notes.append(
                "Herdr's own tab bar has no button for this panel. "
                "herdr-tabs adds the buttons."
            )
        return True

    def is_useless() -> bool:
        layouts = map(herdr.read_layout, herdr.layouts())
        return (may_add or part.stops_unless_shown) and not any(
            map(place.is_in, layouts)
        )

    if has_room and layout.is_own:
        plan.notes.append(
            f"{part.name} isn't in layout {layout.name}. "
            f"To add it, run this again with --layout {layout.name}"
        )
    elif has_room:
        plan.notes.append(
            f"{part.name} isn't in layout {layout.name}. To add it, make your own layout "
            f"first, then run this again with --layout {OWN_LAYOUT}:\n"
            f"  {herdr.shell_command('layout.clone', 'main', '--as', OWN_LAYOUT)}"
        )
    elif part.only_in_layout and (is_wanted or is_useless()):
        raise InstallError(
            f"Layout {layout.name} has no place for {part.name}, "
            "and there is no other way to open it."
        )
    else:
        plan.notes.append(
            f"{part.name} isn't in layout {layout.name}, which has no place for it."
        )
    return False


def key_name(typed: str) -> str:
    return re.sub(r"(?<=\w)\+(?=\w)", "-", typed.strip().lower())


def plan_keys(
    herdr: Herdr, mod: Mod, options: argparse.Namespace, first_time: bool, plan: Plan
) -> List[str]:
    """Returns the shortcuts that open the mod after this."""
    sections = herdr.read_json(KEYS)
    of_layout = f"layout:{plan.layout.name}"
    target = of_layout if mod.keys_in_layout else "global"
    # Herdr uses the last of these that has the shortcut
    order = ("global", "terminal", of_layout)
    active = {name: sections.get(name, {}) for name in order}
    if not all(isinstance(bindings, dict) for bindings in active.values()):
        raise InstallError(f"{herdr.home / KEYS} has a section that isn't an object.")

    already = [
        key
        for place, name in enumerate(order)
        for key in active[name]
        if all(
            mod.is_opened_by(active[later][key])
            for later in order[place:]
            if key in active[later]
        )
    ]
    keys = [key_name(key) for key in options.key or []]
    if not keys and first_time and not already and not options.no_key:
        keys = list(mod.keys)

    def is_free(key: str, section: str) -> bool:
        action = active[section].get(key)
        replaceable = section == target and action in mod.may_replace
        return action is None or mod.is_opened_by(action) or replaceable

    taken = [
        f"  {key} ({section}): {json.dumps(active[section][key])}"
        for key in keys
        for section in order
        if not is_free(key, section)
    ]
    if taken:
        raise InstallError(
            "Already used for something else:\n"
            + "\n".join(taken)
            + '\nPick your own shortcut with --key "ctrl-b j", or skip it with --no-key.'
        )

    added = [key for key in keys if not mod.is_opened_by(active[target].get(key))]
    if added:
        sections.setdefault(target, {}).update(dict.fromkeys(added, mod.opens_with))
        plan.changes[KEYS] = encode(sections)
        plan.summary.append(f"Shortcut: {', '.join(added)}")
    return list(dict.fromkeys(already + keys))


def plan_install(herdr: Herdr, mod: Part, options: argparse.Namespace) -> Plan:
    first_time = is_new(herdr, mod)
    plan = Plan("Installed" if first_time else "Updated")
    parts = (mod, *mod.comes_with)
    for part in parts:
        plan.changes.update(plan_files(herdr, part))
    # Someone who only updates a look may have chosen another one since then
    may_copy = first_time or isinstance(mod, Mod)
    plan.layout = plan_layout(herdr, mod.place, options.layout, may_copy)
    may_add = may_copy and not plan.layout.is_own
    for part in parts:
        if part.place:
            is_wanted = bool(options.layout) or is_new(herdr, part)
            added = plan_place(herdr, part, plan, is_wanted, may_add)
            first_time = first_time or (added and part.keys_in_layout)
    if mod.place:
        if plan.layout.name != herdr.shown and plan.layout.is_own:
            plan.notes.append(
                "That layout isn't on screen. To switch to it: "
                + herdr.shell_command("layout.switch", plan.layout.name)
            )
    if mod.keys:
        shortcuts = plan_keys(herdr, mod, options, first_time, plan)
        if not shortcuts:
            plan.notes.append('It has no shortcut. To set one, use --key "ctrl-b j"')
        elif mod.place and not mod.place.is_in(plan.layout.tree):
            plan.notes.append(f"Open it with {shortcuts[0]}")
    return plan


def plan_removal(herdr: Herdr, mod: Mod, options: argparse.Namespace) -> Plan:
    def is_unwanted(node: dict) -> bool:
        is_ours = content(node).get("mod") == mod.name
        return is_ours and node.get("id") == mod.remove_block

    plan = Plan("Updated")
    own = pick_layout(herdr, options.layout)
    layout = Layout(own, herdr.read_layout(own)) if own else None
    if layout and any(map(is_unwanted, blocks(layout.tree))):
        for node in list(blocks(layout.tree)):
            if "children" in node:
                node["children"] = [
                    child for child in node["children"] if not is_unwanted(child)
                ]
        plan.changes[layout.file] = encode(layout.tree)
        plan.summary.append(f"Layout {layout.name}: removed {mod.remove_block}")
    return plan


def plan_restore(herdr: Herdr, mod: Part, backup: Path) -> Plan:
    parts = (mod, *mod.comes_with)

    def is_setting(name: str) -> bool:
        return name == KEYS or bool(re.fullmatch(LAYOUT_FILE, name))

    def is_ours(name: str) -> bool:
        if name == KEYS:
            return bool(mod.keys)
        return is_setting(name) or any(part.owns(name) for part in parts)

    if backup.parent != herdr.home / "backups":
        raise InstallError(
            f"{backup} is not a backup of {herdr.home}. "
            "For another Herdr folder, add --home."
        )
    try:
        manifest = json.loads((backup / "manifest.json").read_bytes())
        owner = manifest["mod"]
        copied = str(manifest["copied"])
        files = {
            name: (entry["before"], entry["after"])
            for name, entry in manifest["files"].items()
        }
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise InstallError(f"{backup} is not a backup from this installer.") from error
    if owner != mod.name:
        raise InstallError(f"{backup} is a backup of {owner}, not of {mod.name}.")

    plan = Plan("Restored", copied=copied, summary=[f"From {backup}"])
    changed_since = []
    for name in sorted(files, key=is_setting, reverse=True):
        if not is_ours(name) or ".." in Path(name).parts:
            raise InstallError(f"{backup} lists a file it shouldn't: {name}")
        saved = backup / name
        earlier = saved.read_bytes() if saved.is_file() else None
        before, after = files[name]
        if digest(earlier) != before:
            raise InstallError(f"{saved} is missing or was changed.")
        if digest(herdr.read(name)) != after:
            changed_since.append(f"  {herdr.home / name}")
        plan.changes[name] = earlier
    if changed_since:
        raise InstallError(
            "These files were changed after that install:\n"
            + "\n".join(changed_since)
            + "\nRestore newer backups first, or copy what you need from "
            + str(backup)
        )
    for part in parts:
        uses = uses_left(herdr, part, plan.changes)
        if uses:
            raise InstallError(
                f"This would remove {part.name}, which is still used in:\n"
                + "\n".join(uses)
                + "\nRestore newer backups first, or take it out there yourself."
            )
    return plan


def uses_left(herdr: Herdr, part: Part, changes: Files) -> List[str]:
    removed = [name for name in changes if changes[name] is None and part.owns(name)]
    needed_by = set().union(*map(part.shown_by, removed))
    if not needed_by:
        return []
    layouts = herdr.layouts()
    herdr.read(KEYS)
    after = herdr.after(changes)
    choices = {f"layouts/{name}.json": after.read_layout(name) for name in layouts}
    if isinstance(part, Look):
        choices.update(herdr.saved_choices())

    in_files = [
        f"  {herdr.home / name}"
        for name, saved in choices.items()
        if needed_by.intersection(settings_in(saved))
    ]
    in_keys = [
        f"  {herdr.home / KEYS}: {key} ({section})"
        for section, bindings in after.read_json(KEYS, missing={}).items()
        if isinstance(bindings, dict)
        for key, action in bindings.items()
        if part.is_opened_by(action)
    ]
    return in_files + in_keys


# Writing the changes


def write(path: Path, data: Optional[bytes]) -> None:
    if data is None:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    mode = path.stat().st_mode if path.exists() else 0o644
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(data)
            stream.flush()
            temporary.chmod(mode)
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def remove_leftovers(herdr: Herdr, removed: List[str]) -> None:
    """Drops the folders of removed files, unless they hold more than Herdr adds to a mod."""
    mods = herdr.home / "mods"
    for name in removed:
        folder = (herdr.home / name).parent
        while mods in folder.parents and not files_in(folder):
            if folder.is_dir():
                shutil.rmtree(folder)
            folder = folder.parent


def save_backup(herdr: Herdr, mod: str, plan: Plan) -> Path:
    before = {name: herdr.read(name) for name in plan.changes}
    files = {
        name: {"before": digest(before[name]), "after": digest(after)}
        for name, after in plan.changes.items()
    }
    folder = herdr.path_of(f"backups/{mod}-{datetime.now():%Y%m%d-%H%M%S-%f}")
    folder.mkdir(parents=True)
    try:
        for name, data in before.items():
            if data is not None:
                write(folder / name, data)
        manifest = {"mod": mod, "copied": plan.copied, "files": files}
        write(folder / "manifest.json", encode(manifest))
    except BaseException:
        shutil.rmtree(folder)
        raise
    return folder


def carry_out(herdr: Herdr, mod: str, plan: Plan) -> Path:
    changes = plan.changes
    backup = save_backup(herdr, mod, plan)
    written: List[str] = []
    new_folders = [
        folder
        for name in changes
        for folder in (herdr.home / name).parents
        if not folder.exists()
    ]
    try:
        herdr.stop_if_changed(*herdr.seen.keys() - STATE)
        herdr.stop_if_choices_changed()
        for name, data in changes.items():
            herdr.stop_if_changed(name)
            write(herdr.home / name, data)
            written.append(name)
        remove_leftovers(herdr, [name for name in changes if changes[name] is None])
        return backup
    except BaseException as error:
        reason = str(error) or type(error).__name__
        stuck = [name for name in written if not put_back(herdr, name, changes[name])]
        if stuck:
            raise WriteError(
                f"{reason}\nThese files could not be put back, "
                "or were changed by something else in the meantime:\n"
                + "\n".join(f"  {herdr.home / name}" for name in stuck)
                + f"\nTheir earlier versions are in {backup}"
            ) from error
        for folder in sorted(set(new_folders), reverse=True):
            if folder.is_dir() and not any(folder.iterdir()):
                folder.rmdir()
        shutil.rmtree(backup)
        raise WriteError(f"{reason}\nEverything was put back.") from error


def put_back(herdr: Herdr, name: str, written: Optional[bytes]) -> bool:
    try:
        if herdr.read_now(name) != written:
            return False
        write(herdr.home / name, herdr.read(name))
        return True
    except (OSError, InstallError):
        return False


def install_into_a_copy(
    herdr: Herdr, mod: Part, options: argparse.Namespace, layout: Layout
) -> Tuple[Plan, Path]:
    """Never deletes the copy, because Herdr may refuse to use the same name again."""
    copied = (
        f"{layout.name} is a copy of Herdr's main layout. "
        f"To go back: {herdr.shell_command('layout.switch', herdr.shown)}"
    )
    try:
        herdr.copy_main_layout(layout.name)
        herdr.shown = options.layout = layout.name
        # Copying changes layouts and may change shortcuts, so plan again from those
        herdr.seen = {k: v for k, v in herdr.seen.items() if k.startswith("mods/")}
        plan = plan_install(herdr, mod, options)
        plan.copied = copied
        return plan, carry_out(herdr, mod.name, plan)
    except (InstallError, OSError) as error:
        if (herdr.home / layout.file).exists():
            raise WriteError(f"{error}\n{copied}") from error
        raise


# Running it

# For installers whose mod depends on the options or on what is already installed
MakeMod = Callable[[Herdr, argparse.Namespace], Part]


def installer_options(description: str) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument(
        "--home", type=Path, help="Herdr folder (default: ~/.config/herdr-app)"
    )
    parser.add_argument(
        "--layout", help="layout to change (default: the one on screen)"
    )
    parser.add_argument(
        "--key", action="append", help='shortcut to use instead, like "ctrl-b j"'
    )
    parser.add_argument("--no-key", action="store_true", help="don't set a shortcut")
    parser.add_argument(
        "--dry-run", action="store_true", help="show the changes without making them"
    )
    parser.add_argument(
        "--restore", type=Path, metavar="BACKUP", help="undo an earlier install"
    )
    return parser


def command_line(herdr: Herdr, installer: Path, *options: str) -> str:
    home = [] if herdr.is_the_usual_one else ["--home", str(herdr.home)]
    return shlex.join(["python3", str(installer), *home, *options])


def show_changes(herdr: Herdr, plan: Plan, step: Optional[Step]) -> None:
    print(f"Nothing was written. This would change in {herdr.home}:")
    if plan.copies_main_layout:
        print(f"  copy    Herdr's main layout to {plan.layout.name}, and switch to it")
    for name, data in plan.changes.items():
        kind = "remove" if data is None else "update" if herdr.read(name) else "add"
        print(f"  {kind:<7} {name}")
    if step:
        print(f"  then    {step.does}")


def last_step(herdr: Herdr, mod: Part, plan: Plan) -> Optional[Step]:
    """The files are fine without this step, so a problem with it is only a note."""
    try:
        return mod.last_step(herdr.after(plan.changes), plan.changes)
    except (InstallError, OSError, subprocess.SubprocessError) as error:
        plan.notes.append(str(error))
        return None


def take(step: Step) -> str:
    try:
        return step.run()
    except (InstallError, OSError, subprocess.SubprocessError) as error:
        return str(error)


def install(make_mod: MakeMod, options: argparse.Namespace) -> None:
    herdr = Herdr(options.home)
    mod = make_mod(herdr, options)
    if options.restore:
        plan = plan_restore(herdr, mod, options.restore.expanduser().resolve())
    elif mod.remove_block:
        plan = plan_removal(herdr, mod, options)
    else:
        plan = plan_install(herdr, mod, options)
        for part in (mod, *mod.comes_with):
            if isinstance(part, Mod):
                herdr.check(part.source)
    if plan.changes:
        herdr.path_of("backups/new")

    step = last_step(herdr, mod, plan) if options.dry_run else None
    if options.dry_run and (plan.changes or step):
        show_changes(herdr, plan, step)
        print("\n".join(plan.summary))
    elif not plan.changes:
        print(f"{mod.name} is up to date.")
    else:
        if plan.copies_main_layout:
            plan, backup = install_into_a_copy(herdr, mod, options, plan.layout)
        else:
            backup = carry_out(herdr, mod.name, plan)
        print("\n".join([f"{plan.done} {mod.name}.", *plan.summary]))
        if plan.copied:
            print(plan.copied)
        undo = command_line(
            herdr, Path(sys.argv[0]).resolve(), "--restore", str(backup)
        )
        print(f"To undo this: {undo}", flush=True)
    if not options.dry_run:
        step = last_step(herdr, mod, plan)
        plan.notes += [take(step)] if step else []
    for note in plan.notes:
        print(f"Note: {note}")


def run(
    mod: Union[Part, MakeMod], parser: Optional[argparse.ArgumentParser] = None
) -> int:
    make_mod = (lambda herdr, options: mod) if isinstance(mod, (Mod, Look)) else mod
    options = (parser or installer_options(f"Install {mod.name}")).parse_args()
    try:
        install(make_mod, options)
        return 0
    except WriteError as error:
        print(f"Error: {error}", file=sys.stderr)
    except (InstallError, OSError) as error:
        print(f"Error: {error}\nNothing was changed.", file=sys.stderr)
    return 1
