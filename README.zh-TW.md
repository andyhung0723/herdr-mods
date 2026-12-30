# Herdr Mods

[![Tests](https://github.com/andyhung0723/herdr-mods/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/andyhung0723/herdr-mods/actions/workflows/test.yml?query=branch%3Amain)

[English](README.md) | 繁體中文

Herdr Mods 幫 macOS 上的 [Herdr](https://herdr.dev/) 桌面版加上面板、彈出視窗和新的外觀。

它處理的是 coding agent 工作時你會一直看的東西：額度剩多少、git 改了什麼、哪個 CI 失敗、哪個 port 卡住。每個 mod 有自己的資料夾和安裝程式，只裝想要的就好。

> [!NOTE]
> 各 mod 資料夾裡的說明和部分介面是繁體中文。

## 每個 mod 做什麼

### Agent

| Mod                                        | 有什麼                                                                                                              | 在哪裡                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| [`herdr-quotas`](herdr-quotas/README.md)   | 每個 Claude Code、Codex 和 Antigravity 帳號用了多少額度                                                             | 側邊欄卡片、`Ctrl+B Q` |
| [`herdr-status`](herdr-status/README.md)   | 狀態列，顯示目前 agent 的模型、context 和額度，以及現在的輸入法                                                     | 底部                   |
| [`herdr-agents`](herdr-agents/README.md)   | 每個 agent 底下有幾個 subagent 在跑、幾個在等你                                                                     | 側邊欄                 |
| [`herdr-sessions`](herdr-sessions)         | 以前的 Claude Code、Codex 和 Antigravity 對話，點一下就接續                                                         | 側邊欄                 |
| [`herdr-loadout`](herdr-loadout/README.md) | 依帳號開關 skill、hook、MCP server 和 plugin，背後用 [Agent Loadout](https://github.com/andyhung0723/agent-loadout) | `Ctrl+B L`             |

### 程式碼和服務

| Mod                                          | 有什麼                                                                      | 在哪裡                     |
| -------------------------------------------- | --------------------------------------------------------------------------- | -------------------------- |
| [`herdr-git`](herdr-git)                     | Git 線圖、分支、stash、已暫存和未暫存的差異、commit 和同步                  | 右側面板、`Ctrl+B G`       |
| [`herdr-github`](herdr-github)               | Pull request、Actions 和 issue，並準備提示詞讓 agent 審 PR 或修失敗的 CI    | `Ctrl+B Shift+G`           |
| [`herdr-services`](herdr-services/README.md) | 使用中的 port、開發伺服器和 Docker 容器，可以釋放卡住的 port 或重新啟動容器 | 右側面板、`Ctrl+B Shift+E` |
| [`herdr-spectra`](herdr-spectra/README.md)   | Spectra 或 OpenSpec 專案的規格和任務進度，唯讀                              | 右側面板、`Ctrl+B Shift+S` |

### 筆記和彈出視窗

| Mod                                          | 有什麼                                                 | 在哪裡               |
| -------------------------------------------- | ------------------------------------------------------ | -------------------- |
| [`herdr-todo`](herdr-todo)                   | 待辦清單，可以把任務交給執行中的 agent，或開新分頁來做 | 右側面板、`Ctrl+B O` |
| [`herdr-scratchpad`](herdr-scratchpad)       | 多分頁的筆記，邊打邊存                                 | `Ctrl+B S`           |
| [`herdr-markdown`](herdr-markdown/README.md) | Markdown 預覽，旁邊有檔案樹                            | `Ctrl+B M`           |
| [`herdr-popup`](herdr-popup/README.txt)      | 蓋在視窗上的終端機，收起來之後程式會繼續跑             | `Ctrl+B T`           |
| [`herdr-help`](herdr-help/README.md)         | 快捷鍵清單，這些 mod 排在最上面                        | `Ctrl+B H`、`Cmd+/`  |

### 外觀和導覽

| Mod                                         | 有什麼                                                                   | 在哪裡         |
| ------------------------------------------- | ------------------------------------------------------------------------ | -------------- |
| [`herdr-tabs`](herdr-tabs)                  | 分頁編號，以及一排切換右側面板的圖示                                     | 分頁列、最右側 |
| [`herdr-files`](herdr-files)                | 檔案樹，可以新增、重新命名、剪下、複製、貼上和刪除，刪掉的檔案會進垃圾桶 | 右側面板       |
| [`herdr-spaces`](herdr-spaces/WORKSPACE.md) | Space 清單，可以自訂圖示和顏色                                           | 側邊欄         |
| [`herdr-chrome`](herdr-chrome)              | 時鐘、日期和 YouTube Music 播放列                                        | 側邊欄         |
| [`herdr-toast`](herdr-toast)                | 可以點的通知                                                             | 通知           |
| [`herdr-wallpaper`](herdr-wallpaper)        | Liquid Glass 主題和桌布                                                  | 背景           |

想看 [Team](https://github.com/andyhung0723/team) 任務的階段、用量和費用，請用那個 repo 裡的 [Team Monitor](https://github.com/andyhung0723/team/tree/main/integrations/team-monitor)。

## 需要什麼

- macOS
- Herdr 桌面版，而且 `PATH` 裡找得到 `herdr-app` 和 `hc`。內容已用 Herdr 0.1.21 的檔案核對過
- Python 3.10 以上，指令是 `python3`

有些 mod 還需要：

| Mod                            | 還需要                                                                                         |
| ------------------------------ | ---------------------------------------------------------------------------------------------- |
| `herdr-github`                 | 已登入的 [GitHub CLI](https://cli.github.com/)，`herdr-git` 裡的 GitHub 分頁也會用到           |
| `herdr-loadout`                | clone 下來的 [Agent Loadout](https://github.com/andyhung0723/agent-loadout)，以及 Node 24 以上 |
| `herdr-spectra`                | [Spectra](https://github.com/kaochenlong/spectra-app) app 或它的 `spectra` 指令                |
| `herdr-services`               | Docker 或 OrbStack，只有容器清單需要                                                           |
| `herdr-status`                 | Xcode Command Line Tools，只有輸入法標示需要                                                   |
| `herdr-quotas`、`herdr-status` | Claude Code、Codex 或 Antigravity。Claude Code [多一個步驟](#4-即時更新-claude-code-的數字)    |
| `herdr-chrome`                 | 在 Microsoft Edge 或 Google Chrome 開著 YouTube Music。macOS 可能會問要不要讓 Herdr 控制瀏覽器 |
| `herdr-files`                  | [Path Finder](https://cocoatech.io/)，只有「Reveal in Path Finder」需要                        |

## 安裝

安裝程式會改 Herdr 的版面和快捷鍵。改到的檔案都會[留一份](#安裝程式會改什麼)，可以復原。

### 1. 下載

```bash
git clone https://github.com/andyhung0723/herdr-mods.git
cd herdr-mods
```

這個資料夾要留著，安裝、更新和復原都需要整個資料夾。

### 2. 安裝想要的 mod

打開 Herdr，先看安裝程式會做什麼，再安裝：

```bash
python3 herdr-git/install.py --dry-run
python3 herdr-git/install.py
```

Herdr 每次啟動都會還原內建的版面，所以 mod 要放在你自己的版面裡。如果你正在用自己的版面，安裝程式就加在那裡。不是的話，就用 `main-popup`。連 `main-popup` 都沒有，它會把 `main` 複製成 `main-popup`，然後切換過去。原本的 `main` 不會變。想放在別的版面，加上 `--layout` 和版面名稱。只能用快捷鍵打開的 mod 不會動版面。

`--dry-run` 不會寫入任何東西。想一次安裝全部（`herdr-loadout` 和 `herdr-toast` 除外）：

```bash
for mod in herdr-*/; do
  case "$mod" in herdr-loadout/ | herdr-toast/) continue ;; esac
  python3 "${mod}install.py"
done
```

第一次安裝某個 mod 時，如果版面沒有位置放它，也沒有快捷鍵能打開它，安裝程式會停下。其他的還是會裝好。

`herdr-loadout` 會透過 `loadout` 指令找到你的 Agent Loadout。找不到的話，告訴它你 clone 到哪裡：

```bash
python3 herdr-loadout/install.py --loadout-repo ~/path/to/agent-loadout
```

`herdr-toast` 沒有安裝程式。複製過去之後，在 `~/.config/herdr-app/layouts/main-popup.json` 最外層加上 `"toast": "enhanced-toast"`：

```bash
cp -R herdr-toast/mods/enhanced-toast ~/.config/herdr-app/mods/
```

### 3. 重新啟動 Herdr

```bash
herdr-app do app.restart
```

### 4. 即時更新 Claude Code 的數字

只有 `herdr-quotas` 和 `herdr-status` 需要這一步。Claude Code 會把目前對話用的模型、context 用了多少、額度剩多少交給狀態列指令，存下來 mod 才讀得到。不做的話，額度只有在 Claude Code 裡打開 `/usage` 時才會更新，狀態列也不會顯示模型和 context。

把這段存成 `~/.claude/statusline.sh`：

```sh
#!/usr/bin/env bash
input=$(cat)
(
  umask 077
  cache="$HOME/.cache/herdr"
  mkdir -p "$cache"
  printf '%s' "$input" > "$cache/statusline.$$" &&
    mv "$cache/statusline.$$" "$cache/claude-statusline.json"
)
```

再加進 `~/.claude/settings.json`：

```json
{
  "statusLine": { "type": "command", "command": "bash ~/.claude/statusline.sh" }
}
```

- **已經有狀態列腳本：** 把這幾行放在最前面，原本讀輸入的地方改讀 `$input`。
- **Claude Code 裡也想看到東西：** 這段腳本不會印出任何字。在後面 `echo` 什麼，狀態列就顯示什麼。
- **有好幾個帳號：** 每個帳號都要加同樣的設定，例如 `~/.claude-work/settings.json`，可以共用同一個腳本。

Pro、Max 和 Ultra 訂閱者才有額度數字，而且每個對話要等第一次回覆之後才有。檔案裡有對話紀錄的位置和 session ID，所以只有你讀得到。

### 安裝程式會改什麼

- **先檢查：** 對 mod 執行 `herdr-app check`，沒過就停下。
- **複製 mod** 到 `~/.config/herdr-app/mods/`，會取代舊的那份，包括你直接在那裡改過的內容。`herdr-wallpaper` 複製的是桌布和主題，放在 `backgrounds/` 和 `themes/`。
- **加進你的版面，** 並在 `keys.json` 設定快捷鍵。如果你之後自己拿掉其中一個，或調過外觀，重裝都不會動它。想把 mod 加回版面，用 `--layout`。沒有自己的版面時，更新 `herdr-wallpaper` 不會幫你建一個。
- **全部改好，或完全不改。** 遇到衝突或寫入失敗，你的檔案會維持原樣。只有剛建立的 `main-popup` 會留著，內容和 `main` 一樣。
- **改到的檔案會留一份，** 放在 `~/.config/herdr-app/backups/`，並印出[復原這次安裝](#復原)的指令。

`herdr-status` 動得更多。用預設的 Herdr 資料夾時，它會加一個登入就啟動的背景程式，用來偵測輸入法。這個程式編譯或啟動失敗的話，安裝程式會說明原因，狀態列還是會裝好。復原第一次安裝時，這個程式也會一起移除。

## 快捷鍵

先按 `Ctrl+B`，放開，再按下一個鍵。

| 快捷鍵                                         | 開啟          |
| ---------------------------------------------- | ------------- |
| `Ctrl+B Q`                                     | 額度          |
| `Ctrl+B L`                                     | Loadout       |
| `Ctrl+B G`                                     | Git           |
| `Ctrl+B Shift+G`                               | GitHub        |
| `Ctrl+B Shift+E`                               | 服務          |
| `Ctrl+B Shift+S`                               | Spectra       |
| `Ctrl+B O`                                     | 待辦          |
| `Ctrl+B S`                                     | 筆記          |
| `Ctrl+B M`                                     | Markdown 預覽 |
| `Ctrl+B T`                                     | 彈出終端機    |
| `Ctrl+B H`、`Ctrl+B ?`、`Cmd+/`、`Cmd+Shift+/` | 快捷鍵清單    |

如果其中一個你已經拿來做別的事，安裝程式會停下，什麼都不改。可以用 `--key "ctrl-b j"` 換成自己的，或用 `--no-key` 不設定。唯一會被取代的是 Herdr 內建的快捷鍵清單，由 `herdr-help` 取代。

## 更新、復原和移除

### 更新

用到的每個 mod 都重跑一次安裝程式：

```bash
git pull
python3 herdr-git/install.py
herdr-app do app.restart
```

### 復原

每個安裝程式都會印出一行指令，可以把檔案換回安裝前的樣子，例如：

```bash
python3 herdr-git/install.py --restore ~/.config/herdr-app/backups/enhanced-git-20261229-101500-000000
```

如果你之後改過其中的檔案，或還有別的版面在用這個 mod，它會停下。想退回好幾次安裝，從最新的開始。安裝程式建立的 `main-popup` 會留著，內容和 `main` 一樣，下次還可以用。

舊版安裝程式留下的備份不能用 `--restore`，例如 `~/.config/herdr-app/.backups/` 裡的全部，請自己把檔案複製回去。

### 移除

目前沒有一次移除全部的指令。如果你把 mod 裝進想留著的版面，請改用[復原](#復原)，因為 mod 刪掉之後，版面就顯示不出來了。

在你 clone 的資料夾裡：

1. 切回 Herdr 自己的版面：

   ```bash
   herdr-app do layout.switch --name main
   ```

2. 裝過 `herdr-status` 的話，停掉它的背景程式：

   ```bash
   launchctl bootout gui/$(id -u)/com.herdr.ime-watcher
   rm ~/Library/LaunchAgents/com.herdr.ime-watcher.plist
   ```

3. 在 `~/.config/herdr-app/keys.json` 拿掉 mod 加的[快捷鍵](#快捷鍵)。
4. 刪掉 mod：

   ```bash
   for mod in herdr-*/mods/*/; do
     installed=~/.config/herdr-app/mods/$(basename "$mod")
     if [ -d "$installed" ]; then rm -r "$installed"; fi
   done
   ```

5. 如果 `main-popup` 只用來放這些 mod，把它變回 `main` 的複本。不要刪掉它，因為之後重裝時，Herdr 可能不讓你再用這個名字：

   ```bash
   cp ~/.config/herdr-app/layouts/main.json ~/.config/herdr-app/layouts/main-popup.json
   ```

6. 重新啟動 Herdr：

   ```bash
   herdr-app do app.restart
   ```

待辦（`todos.json`）和筆記（`data/scratchpad/`）會留在 `~/.config/herdr-app`，主題、桌布和備份也會留著。

只想從畫面上拿掉其中一塊，可以用 `python3 herdr-sessions/install.py --remove-widget` 或 `python3 herdr-quotas/install.py --remove-widget`。其他 mod 沒有這種選項。

如果你還留著以前放在這裡的 `wallpaper-carousel`，刪掉 `~/.config/herdr-app/mods/` 裡它的資料夾、版面裡的 `wallpaper-carousel-controller` 區塊，以及 `keys.json` 裡它的快捷鍵。

## 權限和資料

- **Mod 用你的身分執行。** 它能讀你的檔案、啟動程式，和你執行的其他程式一樣。安裝前先看過內容。
- **`herdr-quotas` 和 `herdr-status` 會讀 agent 留在你電腦上的資料，** 也就是 `~/.claude*`、`~/.codex*` 和 `~/.gemini` 裡的設定、對話紀錄和用量數字。它們不讀 Keychain 或 `auth.json` 裡的登入資料，自己也不連網。要更新的數字時，會執行 agent 自己的程式：`agy` 最多 5 分鐘一次，`codex app-server` 只有打開額度視窗時才執行。按 Refresh 兩個都會馬上執行。最後一次的數字存在 `~/.cache/herdr`，只有你讀得到。
- **`herdr-git` 和 `herdr-github` 用你自己的權限。** 它們用你已經登入的帳號執行 `git` 和 `gh`。
- **有些按鈕會真的動到東西。** 你可以停掉程式或容器、push commit、刪除檔案。
- **文字可能直接送給 agent。** `herdr-todo`、`herdr-git` 和 `herdr-github` 會把提示詞打進 agent 的終端機並按下 Enter。PR 和 CI 紀錄裡有別人寫的文字，mod 會標明那是不可信的內容，但 agent 還是有可能照做。
- **筆記和待辦是純文字，** 存在你的電腦上，不要放密碼。

## 已知限制

- **`herdr-chrome` 不會把它的終端機標題列放進版面，** 只會複製 `glass-pane` 這個 mod。Herdr 內建的標題列會顯示 git 分支，我們的沒有。
- **沒有裝 `herdr-tabs` 的話，服務、Spectra 和待辦不會有按鈕。** Herdr 自己的分頁列只有內建面板的按鈕。快捷鍵不受影響。
- **額度和狀態列只在家目錄裡找帳號，** 也就是名稱以 `~/.claude` 或 `~/.codex` 開頭的資料夾。用 `CLAUDE_CONFIG_DIR` 或 `CODEX_HOME` 放到別處的帳號不會出現。用 API key 的話沒有額度可以顯示。
- **額度數字可能會失效，** 例如 Claude Code、Codex 或 Antigravity 改變存在電腦上的內容時。那些內容大多沒有公開的格式說明。

## 目錄

| 路徑                      | 內容                                                                                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `herdr-*/mods/<name>/`    | Mod 本身：`mod.json`、`main.js`、輔助程式和圖示                                                                                                                      |
| `herdr-*/install.py`      | 安裝程式                                                                                                                                                             |
| `agent_limits.py`         | 讀額度的程式，`herdr-quotas` 和 `herdr-status` 安裝時各帶一份                                                                                                        |
| `mod_installer.py`        | 安裝程式共用的程式                                                                                                                                                   |
| `herdr-*/tests/`          | 測試                                                                                                                                                                 |
| `icons/`、`programs.json` | Agent 的圖示，以及哪個程式用哪個圖示。沒有安裝程式會複製它們，要自己把圖示放進 `~/.config/herdr-app/custom-icons/`，再把內容加進 `~/.config/herdr-app/programs.json` |
| `themes/`                 | Liquid Glass 主題                                                                                                                                                    |
| `tests/`                  | 安裝程式和兩份 README 的檢查                                                                                                                                         |

## 開發

需要 Node 24 和 Python 3.10 以上。執行全部測試：

```bash
./run-tests.sh
```

測試單一 mod，並讓 Herdr 載入一次：

```bash
node --experimental-vm-modules --test herdr-git/tests/git.test.mjs
herdr-app check herdr-git/mods/enhanced-git
```

測試會用替身取代 Herdr 和 macOS 的工具，不會動到你的設定。每次 push 到 `main` 和每個 PR，GitHub Actions 都會在 Linux 上跑一次。

`README.md` 和 `README.zh-TW.md` 內容相同，要改就兩份一起改。

## 授權

[MIT](LICENSE)
