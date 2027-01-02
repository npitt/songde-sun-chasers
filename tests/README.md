# 測試

需要 Node.js 22 以上與全域安裝好的 Playwright（含 Chromium）。本專案沒有任何 npm 依賴，不需要 `npm install`。
若 `require('playwright')` 找不到模組，請設定 `NODE_PATH` 指向全域 `node_modules`。

```bash
npm test                  # 全部
npm run test:backend      # 後端單元／流程（不需瀏覽器）
npm run test:integration  # 真前端 + 真後端整合
npm run test:frontend     # 前端 Mock 模式煙霧測試
npm run test:unit         # 純函式與靜態檢查（不需瀏覽器）
node --test --test-reporter=spec "tests/backend/*.test.js"   # 較易閱讀的輸出
```

| 路徑 | 內容 |
|---|---|
| `unit/` | 不需瀏覽器：棒次推算、打卡歸納、Service Worker 版本；首頁橫幅的時間換算（`sky-clock`）、每圈排程的不變量（`hero-plan`）、圖檔清單與下載量上限（`hero-images`）、場景樣式的 `sb-` 前綴與 keyframes 只動 transform／opacity（`hero-css`）；`docs/` 不得呼叫 iOS 15.0–15.3 沒有的 API（新橫幅兩檔例外），線上已有的檔案不得靜態匯入線上版沒有的名稱（`old-ios`；新版上線後重新產生 `fixtures/online-exports.json`）；首頁公開進度的純函式（`public-progress`），以及 `docs/` 不得出現「親友」 |
| `helpers/fake-google.js` | 假的 SpreadsheetApp、UrlFetchApp（tokeninfo、Drive REST、續傳 session）、Cache、Properties、Lock 等；用 `vm` 載入所有 `.gs` |
| `helpers/web.js` | 靜態伺服器、假 Web App 端點、假 Drive 直傳／縮圖、假 Google 登入、Playwright 路由 |
| `backend/` | token 驗證、角色矩陣、上傳、媒體、棒次、使用者、setup；`revision2` 為規格第 9 節（取消、配額、清理、暱稱、固定管理員、交錯請求）；`revision3` 為第 10 節（閒置釋放保護、已入相簿檔案不可刪、cleaned 終態）；`public-progress` 為免登入的 `publicProgress`（整張 action 表的免登入／角色檢查、欄位白名單與誘餌、只讀、快取）以及 guest 看不到隊內資料 |
| `integration/` | 完整使用者旅程、前後端邊界情況、前端回歸（重新登入、批次上傳、燈箱、取消、重試）；Service Worker 更新（`sw`）與橫幅圖片快取（`sw-images`） |
| `frontend/` | 7 頁 × 6 身分 × 2 視窗、版面、觸控目標、XSS、fileId；`public-view` 為外人與隊員的畫面（見下）；`hero-sky` 為喊話後車與狗仍在跑的回歸、`sky.js` 的 `onSky`／`suspend`；`hero-scene` 為首頁新版橫幅（見下）；`old-ios` 模擬 iOS 15.0–15.3（開頁前刪掉 `.at`、`Object.hasOwn` 等），比對棒次畫面與新手機相同 |

- 測試案例依規格撰寫；失敗代表實作與規格不符，不要為了讓測試通過而放寬斷言。
- 測試不連外部網路（非 127.0.0.1 的請求一律由 Playwright 攔截），帳號一律用 `example.com`。
- 交錯請求以「取得鎖之前插入另一個請求」模擬；假鎖不會等待，無法取代真正的併發驗證。
- 假服務只模擬 Google 的行為假設，不能取代部署後的實機驗證（例如 Drive 續傳的 CORS、試算表的型別轉換）。

## 首頁新版橫幅（`frontend/hero-scene.test.js`）

涵蓋六時段與下載的圖組、載入失敗與延遲、只缺車款圖時改用另一台、停靠的關節動作（恰好一個水瓶、動作連續、與跑步圖互換、只在停靠時繪製）、手機小步慢跑（支撐腳滑動、週期、桌機跑姿指紋）、浪花（每道只播一次、看不見時才換位置、先後、層次、`?frame=` 可重現、減少動態與暫停）、海鳥（只在日出與白天、進出場不瞬移、不占用 `Math.random`）、火車速度、不跳版、換場、事件與停靠、跑者按鈕、暫停與減少動態、正式模式不受網址參數影響、預設開啟、關回 `off` 後不載任何場景檔案、月亮與倒影的位置規則、文字對比。約 1 分鐘（檔內 4 個測試並行）。

- 多半用示範網址 `?mock=1&hero=new` 開啟；`index.html` 的 `data-scene` 維持 `sea`，要測關回的行為時由測試在路由層改成 `off`。
- 時間用 `page.clock`，亂數用固定種子。一次跳超過 150 秒會被當成睡眠醒來而立即換場，測淡化時從分界前 1 分鐘開始。
- 一圈的內容不等它播完，直接撥動動畫的 `currentTime`；Service Worker 一律停用（`sw-images` 另外測）。
- 月亮位置不寫死座標，只檢查各寬度在升起後到落下前（`--mp` 0.1–0.9）不超出橫幅、不碰倒數卡與文字；倒影帶以 `clip-path` 畫得出來的範圍計。
- `smoke` 與 `hero-sky` 裡檢查舊橫幅元素的測試帶 `hero=old`，測的是原本的橫幅（新版載不到時仍會看到）。

## 外人與隊員的畫面（`frontend/public-view.test.js`）

只有隊員登入；未登入、待核准、已撤銷與舊資料的 `guest` 都是外人。涵蓋身分 × 三個賽事階段 × 390／1280、選單與身分確認（不閃、確認身分中、20 秒上限）、公開進度的查詢（不帶憑證、輪詢間隔、隱藏與回到分頁、失敗降級）、清快取、舊錨點、行前清單的勾選鍵、`demo=live`。約 4 分鐘。

- 看得到請求內容或要控制後端回應時用正式模式：`config.js` 指向打不到的本機位址，由 `page.route` 回答。
- 輪詢用 `page.clock` 加 `fastForward`（`runFor` 會把天空動畫每一格跑完，很慢）。
- 示範網址：`index.html?mock=1&role=none|pending|revoked|guest|member|admin&phase=before|race|after`，特殊情況加 `&progress=noname|stale|fail|before|notime`。
- `KEYS` 是行前清單的勾選鍵，勾選狀態靠它們保留，不可改名。
- `hero-scene` 的轉向測試讓公開進度查詢不回來，否則排下一次查詢用掉的亂數會讓兩次開頁的停靠點不同。
