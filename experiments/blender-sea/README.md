# 白天海邊（橫幅試做）

首頁橫幅「白天海邊」的試做。不上線，和 `docs/` 無關，只供比較與討論。

![現站與試做並排](compare.png)

## 怎麼看

在 repo 根目錄執行：

```
python3 -m http.server 8000
```

然後打開 `http://localhost:8000/experiments/blender-sea/`。

三個時段：

- 白天（預設）
- `?tone=sunrise`：日出。`&sun=0–1` 設太陽高度，`auto` 約 20 秒緩升，沒給就停在中間（0.5）。
- `?tone=night`：夜晚。`&moon=0–1` 設月相（0 朔、0.25 上弦、0.5 望），沒給用 0.4。

黃昏（`tone=dusk`）已移除，東海岸看不到太陽落海。

其他網址參數（以 `trial.js` 為準）：

- `cloud=cloudy`：陰天雲量
- `frame=秒數`：所有動畫停在該秒，方便截圖對照

減少動態效果（系統設定）時，跑者仍慢慢跑、雲極慢移動，其餘動畫停止。

## 圖片

- `compare.png`：現況、第一輪、第二輪白天、第二輪日出，寬 390／700／1280。
- `sunrise-steps.png`：日出三個時刻（`sun=0`、`0.5`、`1`），寬 390 與 1280。
- `compare-night.png`：夜晚 21:00，現站與試做並排，寬 390 與 1280。

截圖時間用台灣時間：白天 12:00、日出 06:45、夜晚 21:00。現站的天色靠時鐘決定，試做頁用同一時刻，倒數數字才會一致。

## 怎麼重算

圖層是 Blender 算的。只用 CPU，算圖用 Cycles，不需要顯示卡。

1. 建 venv：`python3.13 -m venv ~/venv-blender-sea`
2. 安裝：`pip install bpy==5.3.1 pillow numpy`
3. 全部重算：`python3 blender/render.py`（在 `experiments/blender-sea/` 下執行）
4. 只算部分：`python3 blender/render.py --only cloud sea-mobile`，可給名稱或前綴

原始 PNG 放在 `RAW_DIR` 指定的資料夾，沒設就用系統暫存區。成品 WebP 與 `layers/manifest.json` 放在 `layers/`。

## 圖層與成本

數字取自 `layers/manifest.json`。KB = bytes ÷ 1024。「共用」指桌機與手機都用同一張。

| 圖層 | 套 | 尺寸 | KB | 算圖秒數 |
| --- | --- | --- | --- | --- |
| cloud-a（共用） | 白天 | 516×213 | 6.9 | 1.92 |
| cloud-b（共用） | 白天 | 377×285 | 6.2 | 1.33 |
| cloud-c（共用） | 白天 | 297×118 | 4.0 | 0.56 |
| blocks（共用） | 白天 | 197×69 | 6.3 | 2.93 |
| car-gloss（共用） | 白天 | 300×113 | 7.4 | 0.14 |
| car-body（共用） | 白天 | 300×113 | 8.6 | 0.25 |
| car-wheel（共用） | 白天 | 58×58 | 2.3 | 0.06 |
| sunglint（共用） | 白天 | 460×140 | 5.5 | 0.27 |
| headland-desktop | 桌機 | 1920×140 | 17.3 | 0.97 |
| sea-desktop | 桌機 | 1920×140 | 19.9 | 8.60 |
| ripple-desktop | 桌機 | 1920×140 | 32.1 | 9.23 |
| foam-desktop | 桌機 | 1920×60 | 35.2 | 13.10 |
| shore-desktop | 桌機 | 1920×140 | 6.3 | 0.74 |
| headland-mobile | 手機 | 780×140 | 9.0 | 0.42 |
| sea-mobile | 手機 | 780×140 | 8.6 | 3.63 |
| ripple-mobile | 手機 | 780×140 | 13.9 | 3.96 |
| foam-mobile | 手機 | 780×60 | 16.0 | 5.64 |
| shore-mobile | 手機 | 780×140 | 2.9 | 0.46 |
| cloud-a-sunrise | 日出 | 516×213 | 8.2 | 1.96 |
| cloud-b-sunrise | 日出 | 377×285 | 7.2 | 1.51 |
| cloud-c-sunrise | 日出 | 297×118 | 4.7 | 0.68 |
| blocks-sunrise | 日出 | 197×69 | 6.0 | 2.93 |
| car-gloss-sunrise | 日出 | 300×113 | 6.8 | 0.15 |

白天與日出各是一套：白天用共用八張加各尺寸五張，日出把共用的 cloud-a/b/c、blocks、car-gloss 換成日出版（另外五張）。夜晚用白天那套。

| 套 | 白天 | 日出 | 日出多出 |
| --- | --- | --- | --- |
| 桌機（13 張） | 157.9 KB、算圖 40.10 秒 | 160.2 KB、算圖 40.45 秒 | 2.3 KB、0.35 秒 |
| 手機（13 張） | 97.4 KB、算圖 21.57 秒 | 99.7 KB、算圖 21.92 秒 | 2.3 KB、0.35 秒 |

- 日出專用五張合計：33.0 KB、算圖 7.23 秒
- 白天的共用八張：47.1 KB、算圖 7.46 秒；桌機五張 110.8 KB、32.64 秒；手機五張 50.3 KB、14.11 秒
- 全部 23 張加總：241.2 KB，全部重算約 61.4 秒

## 工具指令

在 `experiments/blender-sea/` 下用 `node tools/compare.cjs`（需要 Node 與 Playwright）：

- `current [--tone sunrise|night] [--sun 0~1|auto] [--at 2,6,10] [--out 資料夾]`：截現站橫幅，存到 `shots/`
- `trial [同上] [--page 試做頁]`：截試做頁
- `compare [--out 資料夾] [--page 試做頁]`：產生 `compare.png`
- `sunrise-steps [--out 資料夾]`：產生 `sunrise-steps.png`
- `compare-tones [--out 資料夾]`：產生 `compare-night.png`
- `video [--out 資料夾]`：白天、日出、夜晚三段影片（影片只能放 repo 以外的暫存資料夾）
- `check [--tone day|sunrise|night] [--page 試做頁]`：檢查試做頁，文字對比低於 4.5:1 會失敗
- `measure`：量現站橫幅的尺寸

`--at` 要搭配 `--out` 使用。

## 做法說明（誠實版）

- 雲與消波塊是 Blender 3D 模型加光線計算。日出另算一套低角度光的版本。
- 遠岬、海面與反光、浪花、堤路、車，是在 Blender 用平面圖形上色，明暗依右上方的光線手工指定，不是真的光線計算。平面圖形的白天與日出色調，由網頁調色完成。
- 太陽、月亮、星星、路燈、車燈光束、跑者由網頁程式畫，不在圖裡。
- 白天的光線固定來自右上方。

## 上線前要處理

- 太陽與月亮的路徑要重訂。
- 現站的太陽在中午位於正中偏低處，會落在海平線下、倒數計時後面。試做頁改放在右上，避免被擋住。
- 圖的光線方向固定來自右上，上線時太陽位置要和這個方向一致。
