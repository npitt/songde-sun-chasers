# 白天海邊（橫幅試做）

首頁橫幅「白天海邊」的試做。不上線，和 `docs/` 無關，只供比較與討論。

![現站與試做並排](compare.png)

## 怎麼看

在 repo 根目錄執行：

```
python3 -m http.server 8000
```

然後打開 `http://localhost:8000/experiments/blender-sea/`。

網址參數（以 `trial.js` 為準）：

- `tone=dusk`：黃昏色調
- `cloud=cloudy`：陰天雲量
- `frame=秒數`：所有動畫停在該秒，方便截圖對照

## 怎麼重算

圖層是 Blender 算的。只用 CPU，算圖用 Cycles，不需要顯示卡。

1. 建 venv：`python3.13 -m venv ~/venv-blender-sea`
2. 安裝：`pip install bpy==5.3.1 pillow numpy`
3. 全部重算：`python3 blender/render.py`（在 `experiments/blender-sea/` 下執行）
4. 只算部分：`python3 blender/render.py --only cloud sea-mobile`，可給名稱或前綴

原始 PNG 放在 `RAW_DIR` 指定的資料夾，沒設就用系統暫存區。成品 WebP 與 `layers/manifest.json` 放在 `layers/`。

## 每張圖的尺寸與成本

數字取自 `layers/manifest.json`。

| 圖層 | 尺寸 | KB | 算圖秒數 |
| --- | --- | --- | --- |
| cloud-a（共用） | 515×205 | 7.6 | 1.67 |
| cloud-b（共用） | 377×272 | 7.1 | 1.21 |
| cloud-c（共用） | 297×106 | 4.2 | 0.49 |
| car-body（共用） | 300×113 | 10.8 | 0.20 |
| car-wheel（共用） | 58×58 | 2.5 | 0.07 |
| headland-desktop | 1920×140 | 17.3 | 0.97 |
| sea-desktop | 1920×140 | 19.9 | 8.79 |
| glint-desktop | 1920×140 | 10.1 | 5.71 |
| foam-desktop | 1920×60 | 35.1 | 13.55 |
| shore-desktop | 1920×140 | 12.7 | 3.42 |
| headland-mobile | 780×140 | 9.0 | 0.44 |
| sea-mobile | 780×140 | 8.6 | 3.69 |
| glint-mobile | 780×140 | 4.4 | 2.62 |
| foam-mobile | 780×60 | 15.9 | 5.03 |
| shore-mobile | 780×140 | 8.3 | 2.95 |

- 桌機套（共用五張＋desktop 五張）：127.3 KB，算圖約 36.1 秒
- 手機套（共用五張＋mobile 五張）：78.5 KB，算圖約 18.4 秒
- 兩套各自加總：205.9 KB；共用五張只算一次則為 173.6 KB
- 全部重算約 51 秒（4 核雲端 CPU）

## 截圖、比較與檢查

在 `experiments/blender-sea/` 下用 `node tools/compare.cjs`（需要 Node 與 Playwright）：

- `current`：截現站橫幅，存到 `shots/`
- `trial`：截試做頁，存到 `shots/`
- `trial --tone dusk`：截試做頁的黃昏版
- `compare`：把現站與試做並排成 `compare.png`
- `check`：檢查試做頁，文字對比低於 4.5:1 會失敗
- `measure`：量現站橫幅的尺寸

`--out 資料夾` 可指定截圖位置，`--at 2,6,10` 可在多個時間點截圖（要搭配 `--out`）。

## 做法說明（誠實版）

- 真的 3D 模型加光線計算的只有雲和消波塊。
- 遠岬、海面與反光、浪花、堤路、車，是在 Blender 用平面圖形上色，明暗依右上方的光線手工指定，不是真的光線計算。
- 所有圖的光線都固定來自右上方。

## 上線前要處理

- 現站的太陽在中午位於正中偏低處，會落在海平線下、倒數計時後面。試做頁改放在右上，避免被擋住。
- 圖的光線方向固定來自右上，上線時太陽位置要和這個方向一致。
