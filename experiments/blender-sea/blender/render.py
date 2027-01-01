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
from PIL import Image, ImageDraw

import blocks
import car
import clouds
import common as C
import headland
import shore
import water

SIZES = {"desktop": (1920, 720), "mobile": (780, 720)}
# 合成示意用的擺放位置（雲、車、碎光在網頁上可自由移動）
PLACE = {
    "desktop": {"cloud-a": (50, 190), "cloud-b": (1490, 130), "cloud-c": (1210, 372)},
    "mobile": {"cloud-a": (-230, 215), "cloud-b": (560, 190), "cloud-c": (310, 392)},
}
SUN_X = {"desktop": 1440, "mobile": 520}
CAR_X = {"desktop": 640, "mobile": 250}
CAR_GROUND = 676
SUNRISE_SETS = ("cloud-a", "cloud-b", "cloud-c", "blocks", "car-gloss")  # 日出版取代同名白天圖
STACK = ["cloud-*", "headland", "sea", "ripple", "sunglint", "foam", "blocks", "shore", "car-body", "car-gloss", "car-wheel"]


def jobs():
    """名稱 → (產生函式, WebP 參數, 畫布位置)"""
    out = {}
    soft = dict(quality=78, alpha_quality=70)
    for n in clouds.SPECS:
        out[n] = (lambda n=n: (clouds.build(n), {}), soft, None)
    for kind, (W, _) in SIZES.items():
        out[f"headland-{kind}"] = (lambda k=kind: (headland.build(k), {}), dict(quality=84, alpha_quality=80), (0, headland.TOP))
        out[f"sea-{kind}"] = (lambda k=kind: (water.sea(k), {}), dict(quality=94, opaque=True, tile=True), (0, water.SEA_Y))
        out[f"ripple-{kind}"] = (lambda k=kind: (water.ripple(k), {}), dict(quality=55, alpha_quality=50, tile=True), (0, water.SEA_Y))
        out[f"foam-{kind}"] = (lambda k=kind: (water.foam(k), {}), dict(quality=80, alpha_quality=80), (0, water.FOAM_Y))
        out[f"shore-{kind}"] = (lambda k=kind: (shore.build(k), {}), dict(quality=82, alpha_quality=85), (0, shore.TOP))
    out["sunglint"] = (lambda: (water.sunglint(), {}), dict(quality=80, alpha_quality=80), None)

    def block(sunrise):
        img, pos = blocks.build(sunrise)
        return img, {"position": pos}

    out["blocks"] = (lambda: block(False), dict(quality=86, alpha_quality=90), None)
    out["car-body"] = (car.body, dict(quality=90, alpha_quality=95), None)
    out["car-gloss"] = (lambda: (car.gloss(), {}), dict(quality=85, alpha_quality=90), None)
    out["car-wheel"] = (lambda: (car.wheel(), {}), dict(quality=90, alpha_quality=95), None)
    for n in clouds.SPECS:
        out[f"{n}-sunrise"] = (lambda n=n: (clouds.build(n, True), {}), soft, None)
    out["blocks-sunrise"] = (lambda: block(True), dict(quality=86, alpha_quality=90), None)
    out["car-gloss-sunrise"] = (lambda: (car.gloss(True), {}), dict(quality=85, alpha_quality=90), None)
    return out


def seam(path):
    """左右銜接差異 vs 一般相鄰欄差異（預乘 alpha 後的平均絕對差）。"""
    a = np.asarray(Image.open(path).convert("RGBA").convert("RGBa"), float)
    adj = np.abs(np.diff(a, axis=1)).mean((0, 2))
    wrap = float(np.abs(a[:, 0] - a[:, -1]).mean())
    return {"wrap": round(wrap, 3), "adjacent_mean": round(float(adj.mean()), 3),
            "adjacent_p95": round(float(np.percentile(adj, 95)), 3), "ok": bool(wrap <= np.percentile(adj, 95))}


# 合成示意用：天空漸層，以及日出時其他圖層的粗略調色（正式調色由網頁做）
SKY = {"day": [(0, "#2a6dbd"), (170, "#4a93dc"), (370, "#93c9f2"), (505, "#d6ecfb"), (720, "#d6ecfb")],
       "sunrise": [(0, "#34417c"), (190, "#6a6aa8"), (360, "#c98ca6"), (450, "#f7ad85"), (505, "#ffdda6"), (720, "#ffdda6")]}
TINT = {"headland": (.80, .66, .78), "sea": (.98, .78, .80), "ripple": (1.1, .85, .80), "sunglint": (1.0, .80, .55),
        "foam": (1.0, .86, .82), "shore": (.86, .74, .80), "car-body": (.90, .78, .82), "car-wheel": (.92, .80, .84)}


def composite(kind, layers, tone="day"):
    W, H = SIZES[kind]
    ys = np.arange(H)
    stops = SKY[tone]
    col = np.stack([np.interp(ys, [s[0] for s in stops], [C.rgb(s[1])[i] * 255 for s in stops]) for i in range(3)], -1)
    canvas = Image.fromarray(np.repeat(col[:, None], W, 1).round().astype(np.uint8)).convert("RGBA")
    if tone == "sunrise":
        d = ImageDraw.Draw(canvas)
        x = SUN_X[kind]
        d.ellipse([x - 34, 505 - 40, x + 34, 505 + 28], fill="#fff3c4")

    def put(name, pos):
        real = name + "-sunrise" if tone == "sunrise" and name in SUNRISE_SETS else name
        path = os.path.join(C.LAYERS, real + ".webp")
        if not os.path.exists(path):
            return
        img = Image.open(path).convert("RGBA")
        tint = TINT.get(name) or TINT.get(name.rsplit("-", 1)[0])
        if tone == "sunrise" and tint:
            a = np.asarray(img).astype(float)
            a[..., :3] *= tint
            img = Image.fromarray(a.clip(0, 255).astype(np.uint8), "RGBA")
        layer = Image.new("RGBA", canvas.size)
        layer.paste(img, pos)
        canvas.alpha_composite(layer)

    for name, pos in PLACE[kind].items():
        put(name, pos)
    put(f"headland-{kind}", (0, headland.TOP))
    put(f"sea-{kind}", (0, water.SEA_Y))
    put(f"ripple-{kind}", (0, water.SEA_Y))
    put("sunglint", (SUN_X[kind] - water.GLINT_W // 2, water.SEA_Y))
    put(f"foam-{kind}", (0, water.FOAM_Y))
    if "blocks" in layers:
        put("blocks", tuple(layers["blocks"]["position"][kind][k] for k in "xy"))
    put(f"shore-{kind}", (0, shore.TOP))
    car_meta = layers.get("car-body")
    if car_meta:
        x = CAR_X[kind]
        w, h = car_meta["width"], car_meta["height"]
        top = round(CAR_GROUND - h * car_meta["ground_y_pct"] / 100)
        put("car-body", (x, top))
        put("car-gloss", (x, top))
        side = layers.get("car-wheel", {}).get("width", 0)
        for c in car_meta["wheel_centers_pct"]:
            put("car-wheel", (round(x + w * c["x"] / 100 - side / 2), round(top + h * c["y"] / 100 - side / 2)))
    path = os.path.join(C.RAW, f"comp-{kind}{'' if tone == 'day' else '-' + tone}.png")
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
    layers = {n: v for n, v in manifest.get("layers", {}).items() if n in all_jobs}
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
        if name.startswith(("sea-", "ripple-", "foam-")):
            meta["seam"] = seam(path)
        meta.update(extra)
        layers[name] = meta
        print(f"{name:18s} {img.width}x{img.height}  {meta['bytes'] / 1024:6.1f} KB  {meta['render_seconds']:.2f}s"
              + (f"  seam {meta['seam']}" if "seam" in meta else ""), flush=True)
    size = lambda n: layers[n]["bytes"] if n in layers else 0
    totals = {"day": {}, "sunrise": {}}
    for kind in SIZES:
        other = "mobile" if kind == "desktop" else "desktop"
        day = sum(v["bytes"] for n, v in layers.items() if not n.endswith(("-sunrise", "-" + other)))
        totals["day"][kind] = day
        totals["sunrise"][kind] = day + sum(size(n + "-sunrise") - size(n) for n in SUNRISE_SETS)
    sunrise_files = sum(size(n + "-sunrise") for n in SUNRISE_SETS)
    manifest = {"canvas": {k: {"width": w, "height": h} for k, (w, h) in SIZES.items()},
                "horizon_y": C.HORIZON, "set_bytes": totals,
                "sunrise": {"replaces": list(SUNRISE_SETS), "files_bytes": sunrise_files,
                            "bytes_over_day": sunrise_files - sum(size(n) for n in SUNRISE_SETS),
                            "bytes_if_day_already_loaded": sunrise_files},
                "stack_order": STACK, "layers": layers}
    with open(mpath, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write("\n")
    for tone in totals:
        for kind in SIZES:
            print(tone, kind, f"set {totals[tone][kind] / 1024:.1f} KB", composite(kind, layers, tone))
    print("sunrise files", sunrise_files, "over day", manifest["sunrise"]["bytes_over_day"])


if __name__ == "__main__":
    main()
