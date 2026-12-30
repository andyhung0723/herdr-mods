# Herdr Agent Quotas

為 Herdr 桌面版打造的 Coding Agent 額度與用量監控套件，支援 **Claude Code**、**OpenAI Codex** 與 **Google Antigravity**。

---

## 功能特點

1. **側邊欄卡片（Sidebar Widget）**：
   * 放在側邊欄 `Agents` 清單下方，Claude Code、Codex、Antigravity 各一列，電腦上沒有的工具不顯示。
   * 每一列是最近用過的那個帳號，以及目前最要緊的額度，例如 `5h: 76%`。進度條依用量變色（綠／黃／紅）。
   * **點擊卡片**：開啟額度視窗。

2. **額度視窗（Popup Dashboard）**：
   * **快捷鍵**：按下 **`Ctrl+B Q`**（Q = Quota）隨時呼出。
   * 每個 Claude Code 和 Codex 帳號各一張卡，有兩個以上才顯示帳號名稱。`~/.claude-work` 的名稱就是 `work`，不用設定。
   * 每張卡的右上角寫著數字是多久前的。還沒有數字，或已經過了重置時間，就顯示「—」。
   * **Claude Code**：5 小時和 7 天的用量、重置倒數、額外額度的金額。
   * **Codex**：訂閱方案、各時段的用量、可用的免費重置次數、今日 Token 和輪次。
   * **Antigravity**：每一組模型的用量、今日步驟數和對話數。
   * `↻ Refresh` 立刻更新，`Esc` 關閉。

## 數字從哪裡來

全部來自 agent 留在你電腦上的資料，不讀登入資料，自己也不連網。

| 工具 | 平常讀什麼 | 什麼時候會更新 |
| --- | --- | --- |
| Claude Code | 狀態列指令存下的檔案，以及打開 `/usage` 時留下的數字 | 存了狀態列：每次回覆。沒存：在 Claude Code 裡打開 `/usage` |
| Codex | `~/.codex*/sessions` 裡的紀錄 | 每次回覆。打開視窗或按 Refresh 時，每個帳號另外執行一次 `codex app-server` |
| Antigravity | 上次執行 `agy` 的結果 | 最多 5 分鐘執行一次 `agy`，按 Refresh 立刻執行 |

Claude Code 的狀態列怎麼存，看[根目錄的說明](../README.zh-TW.md#4-即時更新-claude-code-的數字)。額外額度的金額只有打開 `/usage` 才會更新，所以旁邊另外寫時間。

---

## 快速安裝

在一般本機 Terminal 或 Herdr shell 中執行：

```bash
python3 herdr-quotas/install.py
```

預覽變更（不寫入檔案）：

```bash
python3 herdr-quotas/install.py --dry-run
```

不想要側邊欄的卡片，安裝時加 `--without-widget`；已經裝了，用 `--remove-widget` 拿掉。

---

## 測試與驗證

執行單元測試：
```bash
node --experimental-vm-modules --test herdr-quotas/tests/*.test.mjs
```

執行 Herdr 原生檢查：
```bash
herdr-app check herdr-quotas/mods/agent-quotas
```
