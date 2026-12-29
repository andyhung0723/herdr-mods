# Herdr Mods

[![Tests](https://github.com/andyhung0723/herdr-mods/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/andyhung0723/herdr-mods/actions/workflows/test.yml?query=branch%3Amain)

English | [繁體中文](README.zh-TW.md)

Herdr Mods adds panels, popups and a new look to the [Herdr](https://herdr.dev/) desktop app on macOS.

It covers the things you check while coding agents work: how much quota is left, what changed in git, which CI run failed, which port is stuck. Each mod has its own folder and installer, so you can take only the ones you want.

> [!NOTE]
> The documents inside each mod's folder, some installer messages and parts of the interface are in Traditional Chinese.

## What each mod does

### Agents

| Mod                                        | What you get                                                                                                                              | Where                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| [`herdr-quotas`](herdr-quotas/README.md)   | Quota left in Claude Code, Codex and Antigravity                                                                                          | Sidebar card, `Ctrl+B Q` |
| [`herdr-status`](herdr-status/README.md)   | Status bar with the focused agent's model, context and quota, and the current input method                                                | Bottom bar               |
| [`herdr-agents`](herdr-agents/README.md)   | How many subagents of each agent are working or need you                                                                                  | Sidebar                  |
| [`herdr-sessions`](herdr-sessions)         | Past Claude Code, Codex and Antigravity conversations. Click one to resume it                                                             | Sidebar                  |
| [`herdr-loadout`](herdr-loadout/README.md) | Turn skills, hooks, MCP servers and plugins on or off per account, through [Agent Loadout](https://github.com/andyhung0723/agent-loadout) | `Ctrl+B L`               |

### Code and services

| Mod                                          | What you get                                                                                         | Where                         |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------- |
| [`herdr-git`](herdr-git)                     | Git graph, branches, stashes, staged and unstaged diffs, commit and sync                             | Right panel, `Ctrl+B G`       |
| [`herdr-github`](herdr-github)               | Pull requests, Actions and issues. Prepares a prompt for an agent to review a PR or fix a failed run | `Ctrl+B Shift+G`              |
| [`herdr-services`](herdr-services/README.md) | Listening ports, dev servers and Docker containers. Free a stuck port or restart a container         | Right panel, `Ctrl+B Shift+E` |
| [`herdr-spectra`](herdr-spectra/README.md)   | Specs and task progress of a Spectra or OpenSpec project, read-only                                  | Right panel, `Ctrl+B Shift+S` |

### Notes and popups

| Mod                                          | What you get                                                          | Where                   |
| -------------------------------------------- | --------------------------------------------------------------------- | ----------------------- |
| [`herdr-todo`](herdr-todo)                   | Todo list. Send a task to a running agent, or open a new tab for it   | Right panel, `Ctrl+B O` |
| [`herdr-scratchpad`](herdr-scratchpad)       | Notes in several tabs, saved as you type                              | `Ctrl+B S`              |
| [`herdr-markdown`](herdr-markdown/README.md) | Markdown preview with a file tree                                     | `Ctrl+B M`              |
| [`herdr-popup`](herdr-popup/README.txt)      | A terminal that pops up over the window and keeps running when hidden | `Ctrl+B T`              |
| [`herdr-help`](herdr-help/README.md)         | Shortcut list with these mods at the top                              | `Ctrl+B H`, `Cmd+/`     |

### Look and navigation

| Mod                                         | What you get                                                                           | Where               |
| ------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------- |
| [`herdr-tabs`](herdr-tabs)                  | Numbered tabs, and a column of icons that switches the right panel                     | Tab bar, right edge |
| [`herdr-files`](herdr-files)                | File tree with new, rename, cut, copy, paste and delete. Deleted files go to the Trash | Right panel         |
| [`herdr-spaces`](herdr-spaces/WORKSPACE.md) | Space list with your own icons and colors                                              | Sidebar             |
| [`herdr-chrome`](herdr-chrome)              | Clock, date and a YouTube Music bar                                                    | Sidebar             |
| [`herdr-toast`](herdr-toast)                | Notifications you can click                                                            | Notifications       |
| [`herdr-wallpaper`](herdr-wallpaper)        | The Liquid Glass theme and wallpaper                                                   | Background          |

To follow the stages, usage and cost of a [Team](https://github.com/andyhung0723/team) task, see [Team Monitor](https://github.com/andyhung0723/team/tree/main/integrations/team-monitor) in that repo.

## Requirements

- macOS
- The Herdr desktop app, with `herdr-app` and `hc` in `PATH`. These instructions were checked against the files of Herdr 0.1.21
- Python 3.10 or newer as `python3`

Some mods need more:

| Mod                            | Also needs                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `herdr-github`                 | [GitHub CLI](https://cli.github.com/), signed in. The GitHub tab in `herdr-git` uses it too           |
| `herdr-loadout`                | A clone of [Agent Loadout](https://github.com/andyhung0723/agent-loadout) and Node 24 or newer        |
| `herdr-spectra`                | The [Spectra](https://github.com/kaochenlong/spectra-app) app or its `spectra` command                |
| `herdr-services`               | Docker or OrbStack, only for the container list                                                       |
| `herdr-status`                 | Xcode Command Line Tools, only for the input method badge                                             |
| `herdr-quotas`, `herdr-status` | The CLIs you want to see: `claude`, `codex` or `agy`                                                  |
| `herdr-chrome`                 | YouTube Music open in Microsoft Edge or Google Chrome. macOS may ask to let Herdr control the browser |
| `herdr-files`                  | [Path Finder](https://cocoatech.io/), only for "Reveal in Path Finder"                                |

## Install

The installers edit Herdr's layouts and shortcuts, and [three of them don't back up everything](#what-an-installer-changes). If you have changed yours, copy `~/.config/herdr-app/layouts` and `~/.config/herdr-app/keys.json` somewhere first.

### 1. Get the mods

```bash
git clone https://github.com/andyhung0723/herdr-mods.git
cd herdr-mods
```

Keep this folder. You need all of it to install, update or undo a mod.

### 2. Install the ones you want

Open Herdr, see what an installer would do, then install:

```bash
python3 herdr-git/install.py --dry-run
python3 herdr-git/install.py
```

Herdr resets its own layouts every time it starts, so the mods need a layout of yours. If you're using your own layout, the installer adds the mod there. If not, it uses the one called `main-popup`. If that doesn't exist either, it copies `main` to `main-popup` and switches to it. Your `main` layout stays as it was. To use another layout, add `--layout` and its name. Mods that only open with a shortcut leave the layouts alone.

`herdr-agents`, `herdr-chrome`, `herdr-sessions`, `herdr-spaces`, `herdr-status`, `herdr-tabs` and `herdr-wallpaper` don't do that yet. They look for a layout called `main-popup`. If you don't have it, make it before you install one of them:

```bash
herdr-app do layout.clone --name main --as main-popup
```

`--dry-run` writes nothing, except in `herdr-spaces`, which ignores it and installs.

To install everything except `herdr-loadout` and `herdr-toast`, make sure Herdr shows `main-popup` or one of its own layouts. Otherwise some mods go to the layout you're using, and others to `main-popup`.

```bash
python3 herdr-popup/install.py && for mod in herdr-*/; do
  case "$mod" in herdr-popup/ | herdr-loadout/ | herdr-toast/) continue ;; esac
  python3 "${mod}install.py"
done
```

`herdr-loadout` finds your copy of Agent Loadout through the `loadout` command. If it can't, tell it where you cloned it:

```bash
python3 herdr-loadout/install.py --loadout-repo ~/path/to/agent-loadout
```

`herdr-toast` has no installer. Copy it, then add `"toast": "enhanced-toast"` at the top level of `~/.config/herdr-app/layouts/main-popup.json`:

```bash
cp -R herdr-toast/mods/enhanced-toast ~/.config/herdr-app/mods/
```

### 3. Restart Herdr

```bash
herdr-app do app.restart
```

### What an installer changes

- **Checks first:** it runs `herdr-app check` on the mod, and stops if the check fails.
- **Copies the mod** to `~/.config/herdr-app/mods/`, replacing an older copy, including any edits you made there.
- **Adds it to your layout,** and sets its shortcut in `keys.json`. If you later remove either one yourself, installing again doesn't bring it back.
- **Changes everything or nothing.** If something is in the way or a write fails, your files stay as they were. Only a `main-popup` it just made stays, as a plain copy of `main`.
- **Keeps a copy** of what it changes in `~/.config/herdr-app/backups/`, and prints the command that [undoes the install](#undo-an-install).

The seven mods that need `main-popup` don't all work like this yet. Some copy files before they check anything, and installing one again can change its look back. They keep their copies in `backups/` or `.backups/`, but `herdr-spaces` keeps none, `herdr-status` leaves out the layout, and `herdr-wallpaper` leaves out the wallpaper and theme it replaces.

Two mods go further. `herdr-tabs` also overwrites Herdr's own `tabs` mod, which Herdr puts back at its next start. `herdr-status` adds a background program that starts when you log in and watches the input method.

## Shortcuts

Press `Ctrl+B`, let go, then press the next key.

| Shortcut                                       | Opens            |
| ---------------------------------------------- | ---------------- |
| `Ctrl+B Q`                                     | Quotas           |
| `Ctrl+B L`                                     | Loadout          |
| `Ctrl+B G`                                     | Git              |
| `Ctrl+B Shift+G`                               | GitHub           |
| `Ctrl+B Shift+E`                               | Services         |
| `Ctrl+B Shift+S`                               | Spectra          |
| `Ctrl+B O`                                     | Todo             |
| `Ctrl+B S`                                     | Scratchpad       |
| `Ctrl+B M`                                     | Markdown preview |
| `Ctrl+B T`                                     | Popup terminal   |
| `Ctrl+B H`, `Ctrl+B ?`, `Cmd+/`, `Cmd+Shift+/` | Shortcut list    |

If you already use one of these for something else, the installer stops and changes nothing. Pick your own with `--key "ctrl-b j"`, or leave it out with `--no-key`. The only thing that gets replaced is Herdr's own shortcut list, by `herdr-help`.

## Update, undo and uninstall

### Update

Run the installer again for each mod you use:

```bash
git pull
python3 herdr-git/install.py
herdr-app do app.restart
```

### Undo an install

Each installer prints a command that puts back the files as they were before, like this one:

```bash
python3 herdr-git/install.py --restore ~/.config/herdr-app/backups/enhanced-git-20261229-101500-000000
```

It stops if you changed one of those files since then, or if another layout still uses the mod. To go back several installs, start with the newest. A `main-popup` that the installer made stays, as a plain copy of `main`, so that you can use it again. The seven mods that need `main-popup` don't have this yet.

### Uninstall

There is no command that removes everything. If you added mods to a layout you want to keep, [undo those installs](#undo-an-install) instead, because a layout can't show a mod you deleted.

In the folder you cloned:

1. Go back to Herdr's own layout:

   ```bash
   herdr-app do layout.switch --name main
   ```

2. If you installed `herdr-status`, stop its background program:

   ```bash
   launchctl bootout gui/$(id -u)/com.herdr.ime-watcher
   rm ~/Library/LaunchAgents/com.herdr.ime-watcher.plist
   ```

3. In `~/.config/herdr-app/keys.json`, remove the [shortcuts](#shortcuts) the mods added.
4. Delete the mods:

   ```bash
   for mod in herdr-*/mods/*/; do
     installed=~/.config/herdr-app/mods/$(basename "$mod")
     if [ -d "$installed" ]; then rm -r "$installed"; fi
   done
   ```

5. If you only used `main-popup` for these mods, turn it back into a plain copy of `main`. Don't delete it, because Herdr may refuse that name if you install again:

   ```bash
   cp ~/.config/herdr-app/layouts/main.json ~/.config/herdr-app/layouts/main-popup.json
   ```

6. Restart Herdr:

   ```bash
   herdr-app do app.restart
   ```

Your todos (`todos.json`) and notes (`data/scratchpad/`) stay in `~/.config/herdr-app`, and so do the theme, the wallpaper and the backups.

To take a single block off the screen, use `python3 herdr-sessions/install.py --uninstall` or `python3 herdr-quotas/install.py --remove-widget`. The other mods have no such option.

## Permissions and data

- **Mods run as you.** They can read your files and start programs, like anything else you run. Read a mod before you install it.
- **`herdr-quotas` uses your Claude Code login.** It reads the token from the macOS Keychain and asks `api.anthropic.com` for your usage. The token is not stored anywhere else. For Codex it reads files in `~/.codex` and runs `codex app-server`, and for Antigravity it runs `agy`. `herdr-status` reads Codex and Antigravity the same way.
- **`herdr-git` and `herdr-github` use your own access.** They run `git` and `gh` with the accounts you are signed in to.
- **Some buttons act on real things.** You can stop a process or a container, push commits, and delete files.
- **Text can go straight to an agent.** `herdr-todo`, `herdr-git` and `herdr-github` type a prompt into an agent's terminal and press Enter. Pull requests and CI logs contain text from other people. The mods mark it as untrusted, but an agent could still follow it.
- **Notes and todos are plain text** on your machine. Don't keep passwords in them.

## Known limits

- **Three mods may not show up.** The `main` layout in Herdr 0.1.21 has no place for `herdr-status`, for `herdr-agents`, or for the terminal title bar in `herdr-chrome`. Their installers still say they succeeded.
- **Six mods only know the layout name `main-popup`:** `herdr-agents`, `herdr-chrome`, `herdr-spaces`, `herdr-status`, `herdr-tabs` and `herdr-wallpaper`. The other installers accept `--layout`.
- **Services, Spectra and Todo have no button without `herdr-tabs`.** Herdr's own tab bar only has buttons for its own panels. Their shortcuts work without it.
- **Quotas and the status bar know two Claude Code accounts,** `~/.claude` and `~/.claude-work`, and one Codex account, `~/.codex`. `herdr-sessions` finds every folder that starts with `~/.claude` or `~/.codex`.
- **Quota numbers can stop working** when Claude Code, Codex or Antigravity change how they report usage.

## Layout

| Path                      | Contents                                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `herdr-*/mods/<name>/`    | The mod: `mod.json`, `main.js`, helpers and icons                                                                                                                                                      |
| `herdr-*/install.py`      | Its installer                                                                                                                                                                                          |
| `mod_installer.py`        | What most installers share                                                                                                                                                                             |
| `herdr-*/tests/`          | Its tests                                                                                                                                                                                              |
| `icons/`, `programs.json` | Icons for the agents, and which program gets which. No installer copies them: put the icons in `~/.config/herdr-app/custom-icons/` and add the entries to `~/.config/herdr-app/programs.json` yourself |
| `themes/`                 | The Liquid Glass theme                                                                                                                                                                                 |
| `tests/`                  | Checks that both READMEs match each other and the mods                                                                                                                                                 |

## Development

You need Node 24 and Python 3.10 or newer. Run every test:

```bash
./run-tests.sh
```

Test one mod, and let Herdr load it once:

```bash
node --experimental-vm-modules --test herdr-git/tests/git.test.mjs
herdr-app check herdr-git/mods/enhanced-git
```

The tests replace Herdr and macOS tools with stand-ins, so they don't touch your setup. GitHub Actions runs them on Linux on every push to `main` and every PR.

`README.md` and `README.zh-TW.md` have the same content. Change both together.

## License

[MIT](LICENSE)
