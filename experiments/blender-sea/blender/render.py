"""一個指令重算全部圖層：python render.py [--only 名稱或前綴 ...]

原始 PNG 放 $RAW_DIR（預設系統暫存區），成品 WebP 與 manifest.json 放 ../layers。
"""
import argparse
import json
import os
import sys
import time

sys.dont_write_bytecode = True

import numpy as np
from PIL import Image

import car
import clouds
import common as C
import headland
import shore
import water

SIZES = {"desktop": (1920, 720), "mobile": (780, 720)}
# 合成示意用的擺放位置（雲與車在網頁上可自由移動）
PLACE = {
    "desktop": {"cloud-a": (50, 190), "cloud-b": (1490, 130), "cloud-c": (1210, 372)},
    "mobile": {"cloud-a": (-230, 215), "cloud-b": (560, 190), "cloud-c": (310, 392)},
}
CAR_X = {"desktop": 640, "mobile": 250}
CAR_GROUND = 704


def jobs():
    """名稱 → (產生函式, WebP 參數, 畫布位置)"""
    out = {}
    for n in clouds.SPECS:
        out[n] = (lambda n=n: (clouds.build(n), {}), dict(quality=80, alpha_quality=80), None)
    for kind, (W, _) in SIZES.items():
        out[f"headland-{kind}"] = (lambda k=kind: (headland.build(k), {}), dict(quality=84, alpha_quality=80), (0, headland.TOP))
        out[f"sea-{kind}"] = (lambda k=kind: (water.sea(k), {}), dict(quality=94, opaque=True, tile=True), (0, water.SEA_Y))
        out[f"glint-{kind}"] = (lambda k=kind: (water.glint(k), {}), dict(quality=75, alpha_quality=70, tile=True), (0, water.SEA_Y))
        out[f"foam-{kind}"] = (lambda k=kind: (water.foam(k), {}), dict(quality=80, alpha_quality=80), (0, water.FOAM_Y))
        out[f"shore-{kind}"] = (lambda k=kind: (shore.build(k), {}), dict(quality=82, alpha_quality=85), (0, shore.TOP))
    out["car-body"] = (car.body, dict(quality=90, alpha_quality=95), None)
    out["car-wheel"] = (lambda: (car.wheel(), {}), dict(quality=90, alpha_quality=95), None)
    return out


def seam(path):
    """左右銜接差異 vs 一般相鄰欄差異（預乘 alpha 後的平均絕對差）。"""
    a = np.asarray(Image.open(path).convert("RGBA").convert("RGBa"), float)
    adj = np.abs(np.diff(a, axis=1)).mean((0, 2))
    wrap = float(np.abs(a[:, 0] - a[:, -1]).mean())
    return {"wrap": round(wrap, 3), "adjacent_mean": round(float(adj.mean()), 3),
            "adjacent_p95": round(float(np.percentile(adj, 95)), 3), "ok": bool(wrap <= np.percentile(adj, 95))}


def composite(kind, layers):
    W, H = SIZES[kind]
    stops = [(0, "#2a6dbd"), (170, "#4a93dc"), (370, "#93c9f2"), (505, "#d6ecfb"), (720, "#d6ecfb")]
    ys = np.arange(H)
    col = np.stack([np.interp(ys, [s[0] for s in stops], [C.rgb(s[1])[i] * 255 for s in stops]) for i in range(3)], -1)
    canvas = Image.fromarray(np.repeat(col[:, None], W, 1).round().astype(np.uint8)).convert("RGBA")

    def put(name, pos):
        path = os.path.join(C.LAYERS, name + ".webp")
        if os.path.exists(path):
            layer = Image.new("RGBA", canvas.size)
            layer.paste(Image.open(path).convert("RGBA"), pos)
            canvas.alpha_composite(layer)

    for name, pos in PLACE[kind].items():
        put(name, pos)
    for base in ("headland", "sea", "glint", "foam", "shore"):
        y = {"headland": headland.TOP, "sea": water.SEA_Y, "glint": water.SEA_Y, "foam": water.FOAM_Y, "shore": shore.TOP}[base]
        put(f"{base}-{kind}", (0, y))
    car_meta = layers.get("car-body")
    if car_meta:
        x = CAR_X[kind]
        w, h = car_meta["width"], car_meta["height"]
        top = round(CAR_GROUND - h * car_meta["ground_y_pct"] / 100)
        put("car-body", (x, top))
        side = layers.get("car-wheel", {}).get("width", 0)
        for c in car_meta["wheel_centers_pct"]:
            put("car-wheel", (round(x + w * c["x"] / 100 - side / 2), round(top + h * c["y"] / 100 - side / 2)))
    path = os.path.join(C.RAW, f"comp-{kind}.png")
    canvas.convert("RGB").save(path)
    return path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="+", help="圖層名稱或前綴，例如 cloud sea-mobile")
    args = ap.parse_args()
    all_jobs = jobs()
    picked = [n for n in all_jobs if not args.only or any(n == o or n.startswith(o + "-") for o in args.only)]
    if not picked:
        ap.error("沒有符合的圖層，可用：" + "、".join(all_jobs))
    os.makedirs(C.LAYERS, exist_ok=True)
    mpath = os.path.join(C.LAYERS, "manifest.json")
    manifest = json.load(open(mpath, encoding="utf-8")) if os.path.exists(mpath) else {}
    layers = manifest.get("layers", {})
    for name in picked:
        make, opts, pos = all_jobs[name]
        t = time.time()
        img, extra = make()
        path = C.save_webp(img, name, **opts)
        meta = {"file": name + ".webp", "width": img.width, "height": img.height,
                "bytes": os.path.getsize(path), "render_seconds": round(time.time() - t, 2)}
        if pos:
            meta.update(x=pos[0], y=pos[1])
        else:
            meta["composite_position"] = {k: v[name] for k, v in PLACE.items() if name in v} or None
        if name.startswith(("sea-", "glint-", "foam-")):
            meta["seam"] = seam(path)
        meta.update(extra)
        layers[name] = meta
        print(f"{name:18s} {img.width}x{img.height}  {meta['bytes'] / 1024:6.1f} KB  {meta['render_seconds']:.2f}s"
              + (f"  seam {meta['seam']}" if "seam" in meta else ""), flush=True)
    totals = {}
    for kind in SIZES:
        other = "mobile" if kind == "desktop" else "desktop"
        totals[kind] = sum(v["bytes"] for n, v in layers.items() if not n.endswith("-" + other))
    manifest = {"canvas": {k: {"width": w, "height": h} for k, (w, h) in SIZES.items()},
                "horizon_y": C.HORIZON, "set_bytes": totals,
                "stack_order": ["cloud-*", "headland", "sea", "glint", "foam", "shore", "car-body", "car-wheel"],
                "layers": layers}
    with open(mpath, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write("\n")
    for kind in SIZES:
        print(kind, f"set {totals[kind] / 1024:.1f} KB", composite(kind, layers))


if __name__ == "__main__":
    main()
