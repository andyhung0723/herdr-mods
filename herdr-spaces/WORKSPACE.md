# Workspace 導覽

把你的版面換成 Workspace 檢視：側邊欄上方多一排切換，可以看 Workspace、Activity 或 Sessions。主題和快捷鍵不變。

用 Herdr 0.1.21 的 `main` 複製來的版面，外觀也不變，深色和淺色主題都能用。更早的版面（例如 0.1.11 的）會改成深色不透明的背景。

先裝好 `herdr-agents`、`herdr-spaces`、`herdr-sessions`、`herdr-tabs`、`herdr-status` 和 `herdr-chrome`，都放在同一個版面。少了哪個，安裝程式會列出要執行的指令，不會改任何東西。

在 repo 根目錄執行：

```sh
python3 herdr-spaces/install_workspace.py --dry-run
python3 herdr-spaces/install_workspace.py
```

只會改版面檔，不會順便更新 mod。已經是 Workspace 檢視的話，什麼都不改，你調過的外觀也會留著。

想復原，用安裝後印出的那行指令，加上 `--dry-run` 可以先看會改什麼：

```sh
python3 herdr-spaces/install_workspace.py --restore "$HOME/.config/herdr-app/backups/workspace-view-<timestamp>" --dry-run
```

## 操作

- Workspace 將單一 Pane 和 Tab 合併為一列，點擊直接聚焦。分割後顯示 Tab 群組和 Pane 清單，優先顯示自訂名稱。滑鼠停留在 Pane 列可看分頁編號、完整 Pane ID 與狀態。
- Workspace 與 Activity 的 Agent 列使用旋轉圖示（執行中）、灰色終端機圖示（背景中，這一輪已結束，只剩背景 shell 還在跑）、驚嘆號（待確認）、勾號（完成）、時鐘（閒置）搭配文字。沒有回報狀態的終端不顯示標籤。
- 切換焦點、恢復 Session 或減少 Pane 數量時，已展開的 Space 和 Tab 都會保持展開。只有點箭頭才收合。收合 Space 會保留底下各 Tab 的狀態。重新聚焦時會展開目標路徑，其他項目維持原狀。展開設定以 ID 儲存在本機。
- 同分頁移到其他可見 Pane 的清單列，停留 120ms 預覽標題列。聚焦後短亮 600ms。縮放中的分頁只預覽分割結構。
- 在 0.1.21 的版面，macOS 視窗模式的搜尋欄位於 Workspace 清單最上面。Activity 和 Sessions 沒有搜尋欄，要用 `Cmd+Shift+P` 打開。全螢幕和其他系統的搜尋欄在側邊欄最上面，三種檢視都看得到。側邊欄收合時不會顯示搜尋欄。
- Activity 保留釘選、優先度、群組與子代理預覽。三種檢視共用同一套 Agent 鍵盤順序。Sessions 沿用原本的歷史對話模組。
- 分頁列的 ← 與 → 在最近 100 筆 Pane 紀錄之間移動，跳過已關閉的 Pane。歷史保留在分頁列實例，重新載入會清空。

## Pane Mini Map

在 Workspace 將滑鼠停在有圖層圖示和數字的分頁列約 350ms。移到卡片內可查看各 Pane 的程式、名稱或 ID 末六碼與狀態。點一格會用完整 Pane ID 聚焦。跨分頁預覽不會切換焦點。單 Pane 不開卡片。

- 停留 180ms 才由本機 Python 3 執行 `pane_map.py`。透過 `hc connect` 的唯讀 `doc.get` 取得該機器的 `herdr-app` 文件，遠端使用已設定的 machine。只把目標分頁的方向、權重和 Pane ID 回傳給 UI，不儲存文件、不讀終端畫面。
- 依 Core 的 row、column 與相對權重繪製，反映分割結構，不包含實際像素間距或終端內容。卡片是懸停時的快照，重排或調整尺寸後重新懸停即可刷新。
- 需能從 Herdr 的執行環境找到 `python3` 與 `hc`。讀取逾時、文件超過 2 MiB、未知格式、格子過小或 Pane 清單不一致時，請使用原本的展開清單。Core 文件格式可能隨版本變動。
- `pane_map.py` 跟著 `herdr-spaces/install.py` 一起安裝和更新。

## 驗證

```sh
node --experimental-vm-modules --test herdr-{agents,chrome,spaces,tabs}/tests/*.test.mjs
python3 -B -m unittest discover -s herdr-spaces/tests
python3 -B tests/test_special_installers.py WorkspaceView
```
