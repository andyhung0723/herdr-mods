# Workspace 導覽

此整合套用至已有 enhanced-spaces、enhanced-agents、glass-pane、enhanced-tabs 與 agent-sessions 的個人 main-popup 布局。沿用既有 theme 與快捷鍵，會將背景改為深色不透明。從 repo 根目錄執行。

```sh
python3 herdr-spaces/install_workspace.py --dry-run
python3 herdr-spaces/install_workspace.py
```

每次只備份和更新有差異的檔案。還原時使用安裝輸出的備份路徑，先加 --dry-run 預覽。若要撤回連續多次更新，從最新一份開始逆序還原。

```sh
python3 herdr-spaces/install_workspace.py --restore "$HOME/.config/herdr-app/.backups/workspace_<timestamp>" --dry-run
```

## 操作

- Workspace 將單一 Pane 和 Tab 合併為一列，點擊直接聚焦。分割後顯示 Tab 群組和 Pane 清單，優先顯示自訂名稱。滑鼠停留在 Pane 列可看分頁編號、完整 Pane ID 與狀態。
- Workspace 與 Activity 的 Agent 列使用旋轉圖示（執行中）、灰色終端機圖示（背景中，這一輪已結束，只剩背景 shell 還在跑）、驚嘆號（待確認）、勾號（完成）、時鐘（閒置）搭配文字。沒有回報狀態的終端不顯示標籤。
- 切換焦點、恢復 Session 或減少 Pane 數量時，已展開的 Space 和 Tab 都會保持展開。只有點箭頭才收合。收合 Space 會保留底下各 Tab 的狀態。重新聚焦時會展開目標路徑，其他項目維持原狀。展開設定以 ID 儲存在本機。
- 同分頁移到其他可見 Pane 的清單列，停留 120ms 預覽標題列。聚焦後短亮 600ms。縮放中的分頁只預覽分割結構。
- Activity 保留釘選、優先度、群組與子代理預覽。三種檢視共用同一套 Agent 鍵盤順序。Sessions 沿用原本的歷史對話模組。
- 分頁列的 ← 與 → 在最近 100 筆 Pane 紀錄之間移動，跳過已關閉的 Pane。歷史保留在分頁列實例，重新載入會清空。

## Pane Mini Map

在 Workspace 將滑鼠停在有圖層圖示和數字的分頁列約 350ms。移到卡片內可查看各 Pane 的程式、名稱或 ID 末六碼與狀態。點一格會用完整 Pane ID 聚焦。跨分頁預覽不會切換焦點。單 Pane 不開卡片。

- 停留 180ms 才由本機 Python 3 執行 `pane_map.py`。透過 `hc connect` 的唯讀 `doc.get` 取得該機器的 `herdr-app` 文件，遠端使用已設定的 machine。只把目標分頁的方向、權重和 Pane ID 回傳給 UI，不儲存文件、不讀終端畫面。
- 依 Core 的 row、column 與相對權重繪製，反映分割結構，不包含實際像素間距或終端內容。卡片是懸停時的快照，重排或調整尺寸後重新懸停即可刷新。
- 需能從 Herdr 的執行環境找到 `python3` 與 `hc`。讀取逾時、文件超過 2 MiB、未知格式、格子過小或 Pane 清單不一致時，請使用原本的展開清單。Core 文件格式可能隨版本變動。
- 安裝器同時管理 `mods/enhanced-spaces/pane_map.py`。還原首次安裝的備份會移除該次新增、且事後未修改的 helper。

## 驗證

```sh
node --experimental-vm-modules --test herdr-{agents,chrome,spaces,tabs}/tests/*.test.mjs
python3 -B -m unittest discover -s herdr-spaces/tests
herdr-app status
```
