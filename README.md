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

The installers edit Herdr's layouts and shortcuts, and [not all of them make a backup](#what-an-installer-changes). If you have changed yours, copy `~/.config/herdr-app/layouts` and `~/.config/herdr-app/keys.json` somewhere first.

### 1. Make a layout for the mods

```bash
git clone https://github.com/andyhung0723/herdr-mods.git
cd herdr-mods
python3 herdr-popup/install.py --clone-from main --layout main-popup
```

This installs the popup terminal, copies Herdr's `main` layout to a new one called `main-popup`, and switches to it. Your `main` layout stays as it was.

Don't skip this step or pick another name: the other installers look for `main-popup`. Without it, some stop with an error, and others say they succeeded but nothing shows up in Herdr.

### 2. Install the mods you want

See what one would do, then install it:

```bash
python3 herdr-git/install.py --dry-run
python3 herdr-git/install.py
```

`--dry-run` writes nothing, except in `herdr-spaces`, which ignores it and installs.

To install all of them, except the two below. `herdr-help` goes last, because `herdr-markdown` also sets `Ctrl+B H`:

```bash
for mod in herdr-*/; do
  case "$mod" in herdr-popup/ | herdr-loadout/ | herdr-toast/ | herdr-help/) continue ;; esac
  python3 "${mod}install.py"
done
python3 herdr-help/install.py
```

`herdr-loadout` needs to know where you cloned Agent Loadout:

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
- **Adds it to the `main-popup` layout,** and sets its shortcut in `keys.json`.
- **Keeps a copy of most files it changes** in `backups/` or `.backups/` under `~/.config/herdr-app`. `herdr-spaces` keeps none, and `herdr-status` does not copy the layout.
- **Two mods go further.** `herdr-tabs` also overwrites Herdr's own `tabs` mod, which Herdr puts back at its next start. `herdr-status` adds a background program that starts when you log in and watches the input method.

## Shortcuts

Press `Ctrl+B`, let go, then press the next key.

| Shortcut                                       | Opens            | If you already use that shortcut |
| ---------------------------------------------- | ---------------- | -------------------------------- |
| `Ctrl+B Q`                                     | Quotas           | Replaced                         |
| `Ctrl+B L`                                     | Loadout          | Stops. Pick another with `--key` |
| `Ctrl+B G`                                     | Git              | Replaced                         |
| `Ctrl+B Shift+G`                               | GitHub           | Stops                            |
| `Ctrl+B Shift+E`                               | Services         | Stops                            |
| `Ctrl+B Shift+S`                               | Spectra          | Stops                            |
| `Ctrl+B O`                                     | Todo             | Stops                            |
| `Ctrl+B S`                                     | Scratchpad       | Replaced                         |
| `Ctrl+B M`                                     | Markdown preview | Replaced                         |
| `Ctrl+B T`                                     | Popup terminal   | Stops                            |
| `Ctrl+B H`, `Ctrl+B ?`, `Cmd+/`, `Cmd+Shift+/` | Shortcut list    | Replaced                         |

"Replaced" means the installer takes the shortcut without asking. To get yours back, edit `~/.config/herdr-app/keys.json`, or restore the copy the installer made.

## Update and uninstall

### Update

Run the installer again for each mod you use:

```bash
git pull
python3 herdr-git/install.py
herdr-app do app.restart
```

`herdr-popup` refuses to replace a different version of itself. Delete the old one first:

```bash
rm -r ~/.config/herdr-app/mods/popup-terminal
python3 herdr-popup/install.py --layout main-popup
```

### Uninstall

There is no command that removes everything. In the folder you cloned:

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
4. Delete the mods and their layout, then restart:

   ```bash
   for mod in herdr-*/mods/*/; do
     installed=~/.config/herdr-app/mods/$(basename "$mod")
     if [ -d "$installed" ]; then rm -r "$installed"; fi
   done
   rm ~/.config/herdr-app/layouts/main-popup.json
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
- **Most installers only know the layout name `main-popup`.** `herdr-git`, `herdr-markdown`, `herdr-quotas`, `herdr-services`, `herdr-spectra`, `herdr-todo`, `herdr-sessions` and `herdr-popup` accept `--layout`.
- **Quotas and the status bar know two Claude Code accounts,** `~/.claude` and `~/.claude-work`, and one Codex account, `~/.codex`. `herdr-sessions` finds every folder that starts with `~/.claude` or `~/.codex`.
- **Quota numbers can stop working** when Claude Code, Codex or Antigravity change how they report usage.

## Layout

| Path                      | Contents                                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `herdr-*/mods/<name>/`    | The mod: `mod.json`, `main.js`, helpers and icons                                                                                                                                                      |
| `herdr-*/install.py`      | Its installer                                                                                                                                                                                          |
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
