# 交接說明：把松德追日小隊活動網站部署上線

這份文件給「在隊長電腦本機執行的 Claude Code session」閱讀。上一個 session 在雲端容器完成了程式、測試與審查，但碰不到隊長的 Google 帳號、瀏覽器與 GitHub 設定頁，所以部署與實機驗證交給你。

## 0. 目前要做的事：棒次表 v2 升級

網站已經上線並有真實資料（`docs/js/config.js` 已填入部署網址與 Client ID）。第 2 到第 4 節是第一次部署時的紀錄，**不要照著重做**。現在的工作是照 [UPGRADE-V2.md](UPGRADE-V2.md) 代隊長升級與部署；比賽當天的用法在 [RACE-DAY.md](RACE-DAY.md)。

- v2 在 `relay-v2` 分支。撰寫本文件時，開發端只看到遠端的 `main`。先 `git fetch`，確認遠端或本機拿得到 `relay-v2`，拿不到就停下來告訴隊長。
- **v2 尚未在真實 Google 環境與實體手機上執行過。** 先照 UPGRADE-V2.md 第 2.2 節在副本演練。
- 線上資料只用 `previewRelayV2()`、`upgradeRelayV2()`。不要跑 `setup()`。這兩個函式需要隊長在編輯器裡執行並授權。
- 順序固定：備份 → 貼全部 `.gs`（或用 clasp 上傳 `relay-v2` 的版本）→ 預覽 → 升級 → 同一部署建立新版本 → 再升級一次 → 核對 → 才合併到 `main`。用 clasp 上傳只更新專案程式，仍要在原本的部署建立新版本。
- 改部署、合併到 `main`、退版之前，先向隊長確認。升級期間請隊長通知全隊不要打卡。
- 改了 `docs/` 任何被快取的檔案要重算 `docs/sw.js` 的 `VERSION`（UPGRADE-V2.md 第 5 節）。
- 完成的定義：UPGRADE-V2.md 第 2.8 節核對清單全過、第 2.10 節設定完成、第 4 節實機驗證逐項有記錄。

## 1. 專案是什麼

10 人跑步隊伍「松德追日小隊」參加 2027/04/10–11「CRUFU RUN 夸父追日跨夜接力賽 東臺灣站」（台東→花蓮，220 km，10 人接力挑戰組）的隊內活動網站。隊員主要用手機、從 LINE 群組點連結進站。

- `docs/`：純靜態前端（原生 HTML/CSS/ES modules，無建置、無依賴），用 GitHub Pages 從 `main` 分支的 `/docs` 發布，預定網址 `https://npitt.github.io/songde-sun-chasers/`
- `apps-script/`：Google Apps Script Web App 後端（14 個 `.gs` 加 `appsscript.json`），以擁有者身分執行；Google 試算表當資料庫，擁有者個人雲端硬碟存照片與影片
- `tests/`：自動測試（`npm test`，不需安裝依賴，需要 Node 22 以上與 Playwright）。推送前必須全數通過
- `SETUP.md`：給非工程師的逐步部署說明，名稱都與程式碼核對過。**部署細節以它為準**，本文件只講順序、分工與注意事項
- `README.md`：專案概觀與本機預覽方式
- `UPGRADE-V2.md`：已上線網站升級到棒次表 v2 的步驟、退版與實機驗證
- `RACE-DAY.md`：給隊長與車長的比賽當天用法

功能：公開頁（首頁倒數、賽事資訊、路線、行前準備清單）；登入後的棒次表（30 棒與棒位 A 到 J，依坡度與配速推算交接區間，含比賽模式、離線佇列與離線快取）與相簿（上傳照片影片、站內瀏覽播放）；管理頁（核准使用者、隱藏或刪除媒體、用量）。任何 Google 帳號都能登入，但要管理員核准才看得到內容，身分分為隊員（可上傳、可改自己的配速與備註類欄位）與親友（只能看）；管理員可指定兩車車長。

## 2. 第一次部署前的狀態（紀錄，已過時）

已完成：
- 程式、文件、測試都在 `main`（單一 commit，作者資訊不含個人信箱）
- 兩輪獨立審查：沒有授權繞過、個資外洩或 XSS；發現的必修問題都已修正

尚未完成（就是你的工作）：
- repo 仍是私有，GitHub Pages 尚未開啟
- Google 端完全沒設定：沒有 OAuth Client ID、沒有 Apps Script 專案、沒有部署
- `docs/js/config.js` 的 `APPS_SCRIPT_URL` 是空字串（此時網站跑示範模式，用假資料），`GOOGLE_CLIENT_ID` 是佔位字串
- **整套系統從未在真實 Google 環境執行過，也沒在實體手機與 LINE 上測過**。目前所有結論都來自 Node 假服務與 Chromium 模擬

## 3. 已定案的決策（不要重新討論或更改）

- 架構就是 GitHub Pages + Apps Script + Google 雲端硬碟 + 試算表。隊長已否決 Cloudflare、Firebase、Supabase
- 用隊長的個人 Google 帳號
- repo 改為公開（隊長已同意；repo 內沒有個資或金鑰）
- 雲端硬碟檔案設為「知道連結的任何人可檢視」，這是為了能在站內顯示與播放所接受的取捨
- 對非管理員只顯示暱稱，絕不顯示 Google 帳號名稱或信箱

## 4. 第一次部署的步驟（紀錄；升級 v2 請看第 0 節）

每個階段做完先向隊長回報結果再進下一個。標示「隊長本人」的步驟需要他在瀏覽器登入並親手操作或授權，你負責帶著他做並驗證結果。

### 階段一：GitHub

1. 確認本機有這個 repo 的最新 `main`（沒有就 clone 到 `~/Documents/songde-sun-chasers`）
2. 把 repo 改為公開。**動手前先跟隊長確認一次**，這是對外公開的動作
3. 開啟 GitHub Pages：來源為 `main` 分支的 `/docs`
4. 驗證：`https://npitt.github.io/songde-sun-chasers/` 回應 200，首頁顯示隊名與倒數，並出現示範模式橫幅

### 階段二：Google 登入憑證（隊長本人，在 Google Cloud Console）

依 `SETUP.md` 第 2 節。要點：
- 類型選「網頁應用程式」
- 已授權的 JavaScript 來源填 `https://npitt.github.io`，不含路徑、不含結尾斜線
- OAuth 同意畫面若停在「測試中」，只有測試使用者能登入；要讓隊員與親友登入，需發布為正式版
- 產出：Client ID（可公開，之後會寫進 `config.js`）

### 階段三：Apps Script 後端

依 `SETUP.md` 第 3 到 6 節。兩種做法：

- **手動**：在 script.google.com 建專案，逐檔貼上 `apps-script/` 的 12 個檔案
- **用 clasp**（建議，可一次上傳全部檔案）：這是 Google 官方的 Apps Script 命令列工具。指令與設定請先查它目前的官方文件再用，不要憑記憶。需要隊長先在 Apps Script 的使用者設定開啟 Apps Script API，並由隊長本人完成登入授權。若用 clasp：
  - 把它產生的專案設定檔（內含 script ID）加進 `.gitignore`，不要提交
  - 它存在家目錄的登入憑證絕不可提交、複製或顯示內容

接著：
1. 設定指令碼屬性 `GOOGLE_CLIENT_ID` 與 `ADMIN_EMAILS`（管理員信箱，小寫，逗號分隔）。**信箱只放在指令碼屬性，不可寫進 repo**
2. 隊長本人在編輯器執行 `setup()` 並完成授權（會出現「Google 尚未驗證這個應用程式」的警告，屬正常）。從執行記錄取得試算表與媒體資料夾的連結
3. 部署為網頁應用程式：執行身分「我」，存取權「任何人」
4. 驗證：瀏覽器開啟 `/exec` 網址，應看到 `{"ok":true,"data":{"status":"up"}}`
5. 為 `cleanupUploads` 設每日時間觸發器（`SETUP.md` 第 9 節）。**不可省略**，它負責清掉上傳到一半被放棄的殘留檔，沒設的話這些檔案會一直占隊長的雲端空間

### 階段四：接上前端

1. 把 `/exec` 網址與 Client ID 寫進 `docs/js/config.js`，commit 並推到 `main`
2. 等 Pages 重新發布，確認示範模式橫幅消失
3. 隊長用管理員帳號登入，到管理頁設定自己的暱稱

### 階段五：實機驗證

照 `SETUP.md` 第 12 節的清單逐項測。下面這些是審查者點名「上線前必須在真實環境確認」的假設，依風險排序，請逐一記錄結果：

1. 檔案傳完後，後端向續傳 session 查詢能拿到檔案 `id`（所有上傳完成都依賴這點）
2. `UrlFetchApp` 對 session 的 PUT：空內容的進度查詢能送出；能在不跟隨轉址時取得 308 與 `Range` 標頭
3. 瀏覽器能否直接 PUT 到雲端硬碟（取決於後端建立 session 時帶的 `Origin` 是否生效）。不行會自動改走後端中繼，功能正常但大檔很慢，請用接近 200MB 的影片量測時間
4. `drive.file` 權限是否足以建立資料夾、上傳、設定共用、列出檔案（含 `appProperties`）、永久刪除；manifest 啟用的 Drive 進階服務是否自動生效
5. 兩支手機同時完成上傳、同時儲存棒次表，試算表沒有列被覆蓋
6. 手機瀏覽器對 `/exec` 的 POST 轉址與跨來源回應正常
7. iPhone Safari、Android Chrome 能顯示縮圖、在站內播放影片（用的是雲端硬碟的內嵌播放器）
8. 從 LINE 點連結：內建瀏覽器不能用 Google 登入，網站會提示並提供「用瀏覽器開啟」按鈕，確認跳轉有效
9. 非測試名單的 Google 帳號能登入（同意畫面要已發布）
10. 慢速直傳超過 30 分鐘時不會被閒置清理誤釋放

## 5. 發現問題時

- 先分辨是設定問題（照 `SETUP.md` 第 13 節排查）還是程式問題
- 程式問題：規格摘要見下方第 6 節；修改後必須讓 `npm test` 全數通過才能推送，新行為要補測試
- 後端改動要在 Apps Script「管理部署作業」為同一個部署建立新版本，網址才不會變（`SETUP.md` 第 10 節）
- 若第 3 項確認瀏覽器無法直傳且中繼太慢，或第 7 項影片在手機播放不穩：已和隊長談過的備案是「影片改放 YouTube 不公開連結、照片維持雲端硬碟」。這需要改程式，動手前先跟隊長確認

## 6. 行為規則摘要（修改程式時必須維持）

- 所有授權在後端判斷。每個請求都驗證 Google ID token（`aud`、`iss`、`exp`、`email_verified`），再查 Users 表。未核准與已撤銷者只能呼叫 `me`
- 角色：`guest` 看相簿與棒次；`member` 另可上傳、編輯自己的媒體、改棒次表的區段、備註、車輛說明與自己的配速；車長（`member` 以上，由 `admin` 指定，每車最多兩位）另可交棒、補登、延誤、到場勾選、套用配速建議；`admin` 另可管理使用者與所有媒體、改路段資料、跑者、車別、起跑時間、係數、關門時間、車長，以及裁決交棒衝突與清除預演紀錄。`ADMIN_EMAILS` 內的帳號每次請求動態視為 admin，不可被降級或撤銷，也不寫回 Users 表
- 核准時暱稱必填（1–30 字），已核准者之間不可重複；改暱稱會同步棒次表並遞增版本
- 上傳：`initUpload` 建立續傳 session 並在 `Uploads` 表登記（計入配額）→ 瀏覽器直傳，失敗改用 `uploadChunk` 中繼 → `completeUpload` 由後端自行向 session 確認並取得檔案 id（不信任前端）。另有 `cancelUpload`、`uploadStatus`
- 上限（試算表 `Settings` 可調）：照片 20MB、影片 200MB、總量 5GB、每人同時進行中的上傳 5 個
- 清理：逾期 6 小時的登記會釋放，殘留檔永久刪除。**任何清理路徑都不可動到已登記在 Media 的檔案**（含已標記刪除者）
- OAuth access token 絕不可傳給前端、寫進回應或記錄
- 前端渲染 API 字串只用 `textContent`，不用 `innerHTML`；檔案 id 組成網址前要驗證格式
- 寫入試算表的使用者字串要防公式注入
- `TrackEvents`、`RelayLog` 只增不改。交棒事件以事件 ID 冪等；兩車回報相差超過 60 秒標為衝突，由 `admin` 裁決
- 終點關門以 `relayConfig.finishCutoffAt`（官方時間）為準，留空才用起跑時間加 `finishLimitHours`
- API 一律 `POST`、`Content-Type: text/plain`、內容為 JSON；回應為 `{ok:true,data}` 或 `{ok:false,error:{code,message}}`，`message` 是可直接顯示的繁體中文

## 7. 限制

- 不可把任何真實姓名、信箱、憑證檔寫進 repo 或 commit。commit 作者資訊也不要用隊長的個人信箱（請用 GitHub 的 noreply 信箱，或先請隊長在 GitHub 設定隱藏信箱）
- 對外公開或難以復原的動作（改 repo 可見度、發布 OAuth 同意畫面、刪除雲端硬碟檔案、強制推送）先向隊長確認
- 不要為了讓測試通過而跳過或刪除測試
- 隊長不是工程師：回報時講結果與需要他做的事，一次一個步驟，附上要點的網址與按鈕名稱

## 8. 完成的定義

- 網站在 `https://npitt.github.io/songde-sun-chasers/` 以真實模式運作
- 隊長能登入、設定暱稱、核准一位測試隊員
- 用手機上傳一張照片與一段短片成功，並能在相簿看到與播放
- 第 4 節階段五的 10 項都有記錄結果；沒通過的項目有說明與後續建議
- 交給隊長一段可以貼到 LINE 群組的說明：網址、如何登入、從 LINE 開啟時要改用瀏覽器
