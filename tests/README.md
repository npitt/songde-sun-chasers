# 測試

需要 Node.js 22 以上與全域安裝好的 Playwright（含 Chromium）。本專案沒有任何 npm 依賴，不需要 `npm install`。
若 `require('playwright')` 找不到模組，請設定 `NODE_PATH` 指向全域 `node_modules`。

```bash
npm test                  # 全部
npm run test:backend      # 後端單元／流程（不需瀏覽器）
npm run test:integration  # 真前端 + 真後端整合
npm run test:frontend     # 前端 Mock 模式煙霧測試
node --test --test-reporter=spec "tests/backend/*.test.js"   # 較易閱讀的輸出
```

| 路徑 | 內容 |
|---|---|
| `helpers/fake-google.js` | 假的 SpreadsheetApp、UrlFetchApp（tokeninfo、Drive REST、續傳 session）、Cache、Properties、Lock 等；用 `vm` 載入所有 `.gs` |
| `helpers/web.js` | 靜態伺服器、假 Web App 端點、假 Drive 直傳／縮圖、假 Google 登入、Playwright 路由 |
| `backend/` | token 驗證、角色矩陣、上傳、媒體、棒次、使用者、setup；`revision2` 為規格第 9 節（取消、配額、清理、暱稱、固定管理員、交錯請求）；`revision3` 為第 10 節（閒置釋放保護、已入相簿檔案不可刪、cleaned 終態） |
| `integration/` | 完整使用者旅程、前後端邊界情況、前端回歸（重新登入、批次上傳、燈箱、取消、重試） |
| `frontend/` | 7 頁 × 6 身分 × 2 視窗、版面、觸控目標、XSS、fileId |

- 測試案例依規格撰寫；失敗代表實作與規格不符，不要為了讓測試通過而放寬斷言。
- 測試不連外部網路（非 127.0.0.1 的請求一律由 Playwright 攔截），帳號一律用 `example.com`。
- 交錯請求以「取得鎖之前插入另一個請求」模擬；假鎖不會等待，無法取代真正的併發驗證。
- 假服務只模擬 Google 的行為假設，不能取代部署後的實機驗證（例如 Drive 續傳的 CORS、試算表的型別轉換）。
