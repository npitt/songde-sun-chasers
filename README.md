# songde-sun-chasers

「松德追日小隊」參加 2027 CRUFU RUN 7th 夸父追日跨夜接力賽（東臺灣站）的隊內活動網站。手機與電腦都用同一個網址操作，不需安裝 App。

網站網址（完成設定後）：<https://npitt.github.io/songde-sun-chasers/>

第一次架設請照 [SETUP.md](SETUP.md) 操作。已經上線的網站要升級到棒次表 v2，照 [UPGRADE-V2.md](UPGRADE-V2.md) 操作。比賽當天的用法在 [RACE-DAY.md](RACE-DAY.md)。

## 功能

| 頁面 | 內容 | 誰能看 |
|---|---|---|
| 首頁 | 倒數計時、各頁入口、登入 | 所有人 |
| 賽事資訊、路線、行前準備 | 賽事說明、地圖、裝備清單 | 所有人 |
| 路線頁的地點清單 | 美食、景點、住宿、去回程路線與休息點、其他；點 `導航` 開 Google 地圖 | 核准的親友、隊員、管理員（隊員以上可新增；住宿與去回程親友看不到） |
| 棒次表 | 30 棒分配、棒位 A 到 J、預估交接區間、關門與負荷檢查、下載離線棒次表 | 核准的親友、隊員、管理員。隊員可改區段、備註、車輛說明與自己的配速；路段資料、跑者、車別、起跑時間只有管理員能改 |
| 比賽模式（首頁與棒次頁的狀態卡、A 車與 B 車分頁） | 目前進度、交棒與復原、延誤與補登、沒訊號時先存手機再補送、預演模式 | 同上；已核准的隊員都能按交棒，親友只能看 |
| 相簿 | 照片與影片 | 核准的親友、隊員、管理員（隊員以上可上傳） |
| 管理 | 核准使用者、用量、媒體管理 | 管理員 |

登入使用 Google 帳號。首次登入只會送出申請，管理員核准後才看得到需登入的內容。登入一次保持 3 天，打開網站會自動延長，距 Google 登入最多 30 天。

地圖連結只接受 Google 地圖網址（棒次表與地點清單同一套規則）；建議一律貼 Google 地圖的分享連結；含 `..`、`/url` 或多重編碼偽裝的網址會被拒絕。地點清單裡不合規則的舊連結改用名稱搜尋，新增者或管理員可在編輯畫面勾選 `移除原本的連結` 清掉。

## 目錄

- `docs/`：網站前端（純靜態檔案，由 GitHub Pages 發布）
- `apps-script/`：後端（Google Apps Script）。照片與影片存在擁有者的 Google 雲端硬碟，資料存在 Google 試算表
- `tests/`：自動測試

後端檔案是 `apps-script/` 的 18 個 `.gs` 加 `appsscript.json`。v2 新增 `Upgrade.gs`（就地升級）與 `RelayLog.gs`（修改紀錄），以及前端的離線快取 `docs/sw.js`。
試算表工作表：`Users`、`Media`、`Legs`、`Slots`、`TrackEvents`、`RelayLog`、`Settings`、`Places`、`Uploads`。

## 目前狀態

網站已上線。棒次表 v2 在 `relay-v2` 分支，已完成開發、測試與多輪獨立審查，尚未合併到 `main`，**尚未在真實的 Google 環境與實體手機上執行過**。升級後請完成 [UPGRADE-V2.md 的實機驗證清單](UPGRADE-V2.md#4-上線前實機驗證清單)。

## 在本機預覽

在專案根目錄執行：

```bash
python3 -m http.server
```

再用瀏覽器開啟 <http://localhost:8000/docs/>。

`docs/js/config.js` 的 `APPS_SCRIPT_URL` 是空字串時，網站自動以「示範模式」執行（假資料，重新整理即還原）。可在網址後加參數：

- `?mock=1`：進入示範模式（已填入 `APPS_SCRIPT_URL` 後也可用）
- `?mock=1&role=admin`：指定示範身分。`role` 可用 `admin`、`member`、`guest`、`pending`、`revoked`
- `?mock=0`：離開示範模式

## 執行測試

需要 Node.js 22 以上，以及全域安裝好的 Playwright（含 Chromium）。不需要 `npm install`。

```bash
npm test
```

目前全部測試通過。改了 `docs/` 裡被離線快取的檔案（包括 `config.js`），要先重算 `docs/sw.js` 的 `VERSION` 再測試，做法見 [UPGRADE-V2.md 第 5 節](UPGRADE-V2.md#5-之後修改網站檔案時的必做檢查)。首頁橫幅圖檔（`docs/img/hero/`）不在必載清單，換圖時執行 `node experiments/blender-sea/tools/publish.cjs`。

若出現找不到 `playwright` 模組，請把環境變數 `NODE_PATH` 指向全域的 `node_modules`。詳見 [tests/README.md](tests/README.md)。
