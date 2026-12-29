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
from typing import Callable, Dict, Iterator, List, Optional, Tuple, Union

DEFAULT_HOME = "~/.config/herdr-app"
KEYS = "keys.json"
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
    """Where a mod shows up in a layout."""

    mod: str
    where: str
    add: Callable[[dict], bool]  # False when the layout has no place for it
    button_from_tabs: bool = False


@dataclass(frozen=True)
class Mod:
    source: Path
    keys: Tuple[str, ...] = ()
    action: str = ""
    place: Optional[Place] = None
    only_in_layout: bool = False
    keys_in_layout: bool = False
    may_replace: Tuple[str, ...] = ()
    settings: Callable[[], Dict[str, bytes]] = dict
    remove_block: str = ""

    @property
    def name(self) -> str:
        return self.source.name

    @property
    def opens_with(self) -> str:
        return self.action or f"mod.open:{self.name}"

    def is_opened_by(self, action: object) -> bool:
        if isinstance(action, dict):
            arguments = action.get("args") or {}
            opened = arguments.get("name") if isinstance(arguments, dict) else None
            return action.get("command") == "mod.open" and opened == self.name
        return action in (self.opens_with, f"mod.open:{self.name}")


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


def has_block(layout: dict, name: str) -> bool:
    return any(node.get("id") == name for node in blocks(layout))


def instead_of(shipped: str, mod: str) -> Place:
    def add(layout: dict) -> bool:
        replaced = [
            node for node in blocks(layout) if content(node).get("mod") == shipped
        ]
        for node in replaced:
            node["content"]["mod"] = mod
        return bool(replaced)

    return Place(mod, f"replaces Herdr's own {shipped} panel", add)


def inside(parent: str, block: dict, where: str, **options: bool) -> Place:
    def add(layout: dict) -> bool:
        holder = next((n for n in blocks(layout) if n.get("id") == parent), {})
        if has_block(layout, block["id"]) or "children" not in holder:
            return False
        holder["children"].append(copy.deepcopy(block))
        return True

    return Place(block["content"]["mod"], where, add, **options)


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

    return Place(mod, "added, invisible until you open it", add)


# The Herdr folder


def files_in(folder: Path) -> List[str]:
    return [
        path.relative_to(folder).as_posix()
        for path in sorted(folder.rglob("*"))
        if (path.is_file() or path.is_symlink())
        and not NOT_PART_OF_A_MOD.intersection(path.relative_to(folder).parts)
    ]


def encode(value: dict) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def digest(data: Optional[bytes]) -> Optional[str]:
    return None if data is None else hashlib.sha256(data).hexdigest()


class Herdr:
    def __init__(self, home: Optional[Path]):
        chosen = home or os.environ.get("HERDR_APP_HOME") or DEFAULT_HOME
        self.home = Path(chosen).expanduser().resolve()
        self.seen: Files = {}
        if not (self.home / "layouts").is_dir():
            raise InstallError(
                f"{self.home} is not a Herdr folder. "
                "Open Herdr once first, or pass the right folder with --home."
            )
        shown = self.read_json("shared.json", missing={}).get("layout")
        self.shown = shown if isinstance(shown, str) else "main"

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
        try:
            value = json.loads(raw)
        except ValueError as error:
            raise InstallError(f"Can't read {self.home / name}: {error}") from error
        if not isinstance(value, dict):
            raise InstallError(f"{self.home / name} should contain a JSON object.")
        return value

    def read_layout(self, name: str) -> dict:
        file = f"layouts/{name}.json"
        tree = self.read_json(file)
        if not is_layout(tree):
            raise InstallError(f"{self.home / file} has blocks that can't be read.")
        return tree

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


def plan_layout(herdr: Herdr, place: Optional[Place], wanted: Optional[str]) -> Layout:
    own = pick_layout(herdr, wanted)
    if not place:
        return Layout(wanted or herdr.shown, {})
    if own:
        return Layout(own, herdr.read_layout(own))
    main = herdr.read_layout("main")
    is_worth_a_copy = place.add(copy.deepcopy(main))
    return Layout(OWN_LAYOUT if is_worth_a_copy else herdr.shown, main, is_own=False)


def plan_files(herdr: Herdr, mod: Mod) -> Files:
    folder = f"mods/{mod.name}"
    herdr.read(f"{folder}/main.js")
    wanted: Files = {
        f"{folder}/{name}": (mod.source / name).read_bytes()
        for name in files_in(mod.source)
    }
    wanted.update({f"{folder}/{name}": data for name, data in mod.settings().items()})
    for name in files_in(herdr.home / folder):
        wanted.setdefault(f"{folder}/{name}", None)
    return {name: data for name, data in wanted.items() if herdr.read(name) != data}


def plan_place(mod: Mod, place: Place, may_add: bool, plan: Plan) -> bool:
    """Returns whether the plan adds the mod to the layout."""
    layout = plan.layout
    if shows(layout.tree, place.mod):
        return False
    if may_add and place.add(layout.tree):
        plan.changes[layout.file] = encode(layout.tree)
        plan.summary.append(f"Layout {layout.name}: {place.where}")
        if place.button_from_tabs and not shows(layout.tree, "tool-dock"):
            plan.notes.append(
                "Herdr's own tab bar has no button for this panel. "
                "herdr-tabs adds the buttons."
            )
        return True
    if not may_add:
        plan.notes.append(
            f"It isn't in layout {layout.name}. "
            f"To add it, run this again with --layout {layout.name}"
        )
    elif mod.only_in_layout:
        raise InstallError(
            f"Layout {layout.name} has no place for {mod.name}, "
            "and there is no other way to open it."
        )
    else:
        plan.notes.append(
            f"It isn't in layout {layout.name}, which has no place for it."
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


def plan_install(herdr: Herdr, mod: Mod, options: argparse.Namespace) -> Plan:
    first_time = herdr.read(f"mods/{mod.name}/main.js") is None
    plan = Plan("Installed" if first_time else "Updated", plan_files(herdr, mod))
    plan.layout = plan_layout(herdr, mod.place, options.layout)
    if mod.place:
        may_add = first_time or bool(options.layout) or not plan.layout.is_own
        if plan_place(mod, mod.place, may_add, plan) and mod.keys_in_layout:
            first_time = True
        if plan.layout.name != herdr.shown and plan.layout.is_own:
            plan.notes.append(
                "That layout isn't on screen. To switch to it: "
                f"herdr-app do layout.switch --name {plan.layout.name}"
            )
    if mod.keys:
        shortcuts = plan_keys(herdr, mod, options, first_time, plan)
        if not shortcuts:
            plan.notes.append('It has no shortcut. To set one, use --key "ctrl-b j"')
        elif mod.place and not shows(plan.layout.tree, mod.place.mod):
            plan.notes.append(f"Open it with {shortcuts[0]}")
    return plan


def plan_removal(herdr: Herdr, mod: Mod, options: argparse.Namespace) -> Plan:
    plan = Plan("Updated")
    own = pick_layout(herdr, options.layout)
    layout = Layout(own, herdr.read_layout(own)) if own else None
    if layout and has_block(layout.tree, mod.remove_block):
        for node in list(blocks(layout.tree)):
            if "children" in node:
                node["children"] = [
                    child
                    for child in node["children"]
                    if child.get("id") != mod.remove_block
                ]
        plan.changes[layout.file] = encode(layout.tree)
        plan.summary.append(f"Layout {layout.name}: removed {mod.remove_block}")
    return plan


def plan_restore(herdr: Herdr, mod: Mod, backup: Path) -> Plan:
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

    own_files = rf"mods/{re.escape(mod.name)}/.+|layouts/[^/]+\.json|keys\.json"
    plan = Plan("Restored", copied=copied, summary=[f"From {backup}"])
    changed_since = []
    for name in sorted(files, key=lambda name: name.startswith("mods/")):
        if not re.fullmatch(own_files, name) or ".." in Path(name).parts:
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
    removes_mod = plan.changes.get(f"mods/{mod.name}/main.js", b"") is None
    uses = uses_left(herdr, mod, plan.changes) if removes_mod else []
    if uses:
        raise InstallError(
            f"This would remove {mod.name}, which is still used in:\n"
            + "\n".join(uses)
            + "\nRestore newer backups first, or take it out there yourself."
        )
    return plan


def uses_left(herdr: Herdr, mod: Mod, changes: Files) -> List[str]:
    names = sorted(path.stem for path in herdr.home.glob("layouts/*.json"))
    for file in (KEYS, *(f"layouts/{name}.json" for name in names)):
        herdr.read(file)
    after = copy.copy(herdr)
    after.seen = {**herdr.seen, **changes}
    in_layouts = [
        f"  {herdr.home / 'layouts' / name}.json"
        for name in names
        if shows(after.read_layout(name), mod.name)
    ]
    in_keys = [
        f"  {herdr.home / KEYS}: {key} ({section})"
        for section, bindings in after.read_json(KEYS, missing={}).items()
        if isinstance(bindings, dict)
        for key, action in bindings.items()
        if mod.is_opened_by(action)
    ]
    return in_layouts + in_keys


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
    herdr: Herdr, mod: Mod, options: argparse.Namespace, layout: Layout
) -> Tuple[Plan, Path]:
    """Never deletes the copy, because Herdr may refuse to use the same name again."""
    copied = (
        f"{layout.name} is a copy of Herdr's main layout. "
        f"To go back: herdr-app do layout.switch --name {herdr.shown}"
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
MakeMod = Callable[[Herdr, argparse.Namespace], Mod]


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


def undo_command(herdr: Herdr, mod: Mod, to: Path) -> str:
    installer = mod.source.parents[1] / "install.py"
    is_default = herdr.home == Path(DEFAULT_HOME).expanduser().resolve()
    home = [] if is_default else ["--home", str(herdr.home)]
    return shlex.join(["python3", str(installer), *home, "--restore", str(to)])


def show_changes(herdr: Herdr, plan: Plan) -> None:
    print(f"Nothing was written. This would change in {herdr.home}:")
    if plan.copies_main_layout:
        print(f"  copy    Herdr's main layout to {plan.layout.name}, and switch to it")
    for name, data in plan.changes.items():
        kind = "remove" if data is None else "update" if herdr.read(name) else "add"
        print(f"  {kind:<7} {name}")


def install(make_mod: MakeMod, options: argparse.Namespace) -> None:
    herdr = Herdr(options.home)
    mod = make_mod(herdr, options)
    if options.restore:
        plan = plan_restore(herdr, mod, options.restore.expanduser().resolve())
    elif mod.remove_block:
        plan = plan_removal(herdr, mod, options)
    else:
        plan = plan_install(herdr, mod, options)
        herdr.check(mod.source)
    if plan.changes:
        herdr.path_of("backups/new")

    if not plan.changes:
        print(f"{mod.name} is up to date.")
    elif options.dry_run:
        show_changes(herdr, plan)
        print("\n".join(plan.summary))
    else:
        if plan.copies_main_layout:
            plan, backup = install_into_a_copy(herdr, mod, options, plan.layout)
        else:
            backup = carry_out(herdr, mod.name, plan)
        print("\n".join([f"{plan.done} {mod.name}.", *plan.summary]))
        if plan.copied:
            print(plan.copied)
        print(f"To undo this: {undo_command(herdr, mod, backup)}")
    for note in plan.notes:
        print(f"Note: {note}")


def run(
    mod: Union[Mod, MakeMod], parser: Optional[argparse.ArgumentParser] = None
) -> int:
    make_mod = (lambda herdr, options: mod) if isinstance(mod, Mod) else mod
    options = (parser or installer_options(f"Install {mod.name}")).parse_args()
    try:
        install(make_mod, options)
        return 0
    except WriteError as error:
        print(f"Error: {error}", file=sys.stderr)
    except (InstallError, OSError) as error:
        print(f"Error: {error}\nNothing was changed.", file=sys.stderr)
    return 1
