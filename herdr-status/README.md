# Herdr Workspace Status (Unified AI Agent Status Bar)

強化 Herdr 底層主狀態列（`workspace-status`），整合 **AI Agent 統一狀態列（Claude Code / OpenAI Codex / Google Antigravity）**、**目錄與 Git 分支指示** 與 **輸入法指示**。YouTube Music 播放列已移到 `herdr-chrome` 的 sidebar。

## 畫面佈局

- **由左至右**：`[📁 Agent 目前目錄]  [🌿 Git 分支]  [輸入法]  [統一 AI Agent 狀態列]  [⚡ N agents]`
  - 內容超出寬度時自動來回捲動，滑鼠移上去暫停，也可以用滾輪捲動。
  - 中間由彈性 Spacer 推移，當資訊精簡時靠右收闔。
  - 點擊目錄路徑即可一鍵複製完整絕對路徑至剪貼簿。

## 功能

### 1. 統一 AI Agent 狀態列（靠右對齊、優先顯示當前 Agent）
- **優先顯示當前 Active Agent**：
  - 聚焦於 **Claude Code** 終端：展開顯示 Model 名稱（如 `Opus 5.5`）、推理強度標籤（如 `med`）、即時 Context 佔比（`ctx 45%`）、5 小時配額（`5h 48%`）和 7 天配額（`7d 10%`）；兩側以精緻小 Badge 顯示 Codex 與 Antigravity 狀態。
  - 聚焦於 **OpenAI Codex** 終端：展開顯示 Model 名稱（如 `gpt-6.1-sol`）、推理強度標籤（如 `med`）、5 小時配額（方案有才顯示）和 7 天配額（`7d 36%`）；兩側以小 Badge 顯示 Claude 與 Antigravity。
  - 聚焦於 **Google Antigravity** 終端：展開顯示 Model 名稱（如 `Gemini 3.8 Flash`）、5 小時配額（`5h 13%`）、7 天配額（`7d 18%`）；兩側以小 Badge 顯示 Claude 與 Codex。
  - **一般終端／Neutral 模式**：三者以對齊的小膠囊徽章並列顯示。
  - 電腦上沒有的工具不顯示。
- **數字從哪裡來**：全部是 agent 留在你電腦上的資料，不讀登入資料，自己也不連網。家目錄裡的 `~/.claude*` 和 `~/.codex*` 各算一個帳號，不用設定。還沒有數字，或已經過了重置時間，就不顯示。
  - Claude Code：讀取狀態列指令存下的 `~/.cache/herdr/claude-statusline.json`，寫法看[根目錄的說明](../README.zh-TW.md#4-即時更新-claude-code-的數字)。沒有這個檔案時，只有額度，沒有模型和 Context。
    - 如果你的腳本原本存在別的位置，要改成這個路徑。
    - 這個檔案由所有 session 共用，所以會各自記住最後一次的內容，再用終端機的 PID 對照 `<帳號>/sessions/<pid>.json`，只顯示目前聚焦的 session。對不到 PID 時（例如用別的程式包住 `claude` 來啟動），顯示最近回報過的 session，有好幾個帳號時可能是另一個帳號的。
    - Herdr 重開後，還沒回報過的 session 只顯示路徑和帳號配額，下次有動作才會出現模型和 Context。
    - 聚焦在其他程式時，Claude 徽章沿用上一個看過的 session。
    - 閒置的 session 會重寫舊的配額，這種數字不採用。
  - Codex：讀取 `~/.codex*` 裡的設定和對話紀錄，不會啟動 `codex`。
    - 有好幾個帳號時，用 `lsof` 看終端機裡的 Codex 開著哪個帳號的檔案。看不出來就不顯示模型和額度，免得顯示成別的帳號。
    - 聚焦在其他程式時，Codex 徽章沿用上一個看過的帳號。
  - Antigravity：讀取 `~/.gemini/antigravity-cli` 裡的設定，額度最多 5 分鐘執行一次 `agy` 來問。
- **快捷交互**：
  - 滑鼠 Hover：顯示完整配額重置倒數（如 `resets in 2h 14m`）、詳細 Token 與 Cost 統計。
  - 點擊任一 Agent 膠囊／徽章：開啟 `herdr-quotas` 的額度視窗。沒有裝 `herdr-quotas` 時，數字照常顯示，只是不能點。

### 2. 輸入法指示（IME Badge）
- `mods/enhanced-status/ime-watcher.swift` 監聽 macOS 輸入法切換，把目前狀態寫入 `/tmp/herdr-ime.json`，狀態列再讀這個檔顯示 `注` / `倉` / `拼` / `ABC` 等 badge。
- 狀態列放進版面之後，安裝程式才會用 `swiftc` 現場編譯（需要 Xcode Command Line Tools），並註冊 LaunchAgent `com.herdr.ime-watcher`，登入時自動啟動。只有 macOS 上預設的 `~/.config/herdr-app` 會這樣做，用 `--home` 裝到別的資料夾時不會。
- 編譯或啟動失敗時，狀態列照樣能用，只是 badge 可能停在舊的輸入法或 `ABC`。照訊息處理完，再執行一次安裝程式就會重試。更新時編譯失敗，會繼續用原本的程式。
- 如果同名的登入項目已經在啟動別的程式，或看不出它啟動什麼，安裝程式不會動它，只會告訴你是哪個檔案。
- 執行安裝程式或復原之後，如果已經沒有任何版面顯示這個狀態列，背景程式、登入項目和編譯出來的檔案會一起移除。
- 除錯：`~/.config/herdr-app/mods/enhanced-status/ime-watcher --once` 印出目前判讀結果。

## 安裝

```bash
python3 herdr-status/install.py
```

## 測試

```bash
node --experimental-vm-modules --test herdr-status/tests/status.test.mjs
```
