# songde-sun-chasers

「松德追日小隊」參加 2027 CRUFU RUN 7th 夸父追日跨夜接力賽（東臺灣站）的隊內活動網站。手機與電腦都用同一個網址操作，不需安裝 App。

網站網址（完成設定後）：<https://npitt.github.io/songde-sun-chasers/>

第一次架設請照 [SETUP.md](SETUP.md) 操作。

## 功能

| 頁面 | 內容 | 誰能看 |
|---|---|---|
| 首頁 | 倒數計時、各頁入口、登入 | 所有人 |
| 賽事資訊、路線、行前準備 | 賽事說明、地圖、裝備清單 | 所有人 |
| 棒次表 | 30 棒分配與預估時間 | 核准的親友、隊員、管理員（隊員以上可編輯） |
| 相簿 | 照片與影片 | 核准的親友、隊員、管理員（隊員以上可上傳） |
| 管理 | 核准使用者、用量、媒體管理 | 管理員 |

登入使用 Google 帳號。首次登入只會送出申請，管理員核准後才看得到需登入的內容。

## 目錄

- `docs/`：網站前端（純靜態檔案，由 GitHub Pages 發布）
- `apps-script/`：後端（Google Apps Script）。照片與影片存在擁有者的 Google 雲端硬碟，資料存在 Google 試算表
- `tests/`：自動測試

## 目前狀態

這套程式尚未在真實的 Google 環境執行過。上線前請完成 [SETUP.md 的實機驗證清單](SETUP.md#12-上線前實機驗證清單)。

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

若出現找不到 `playwright` 模組，請把環境變數 `NODE_PATH` 指向全域的 `node_modules`。詳見 [tests/README.md](tests/README.md)。
