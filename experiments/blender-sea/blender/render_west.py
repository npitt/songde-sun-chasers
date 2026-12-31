"""日落山景（向西的花東縱谷）：python render_west.py [--only 名稱或前綴 ...]

輸出到 ../layers-west（自有 manifest.json）；車身、車輪沿用 ../layers 的海邊版本。
"""
import argparse
import json
import os
import sys
import time

sys.dont_write_bytecode = True

import numpy as np
from PIL import Image, ImageDraw

import common as C
import west_land as land
import west_mountains as mt
import west_props as props

SEA_LAYERS = C.LAYERS
C.LAYERS = os.path.join(C.HERE, "..", "layers-west")

SIZES = {"desktop": (1920, 720), "mobile": (780, 720)}
CLOUD_POS = {"desktop": {"west-cloud-a": (1150, 258), "west-cloud-b": (120, 272)},
             "mobile": {"west-cloud-a": (430, 250), "west-cloud-b": (-110, 276)}}
TRAIN_X = {"desktop": 200, "mobile": 90}
CAR_X = {"desktop": 640, "mobile": 250}
CAR_GROUND = 676
STACK = ["sun（網頁）", "west-cloud-*", "ridge-far", "ridge-mid", "ridge-near", "fields", "rim", "rail", "train", "train-glow",
         "road", "car-body", "car-gloss", "car-wheel"]
RIM_Y, RIM_H = 340, 270


def rim(kind):
    """稜線與田面亮邊；被較近的山擋住的部分先扣掉。"""
    W = SIZES[kind][0]
    def frame(img, y):
        full = Image.new("RGBA", (W, RIM_H))
        full.paste(img, (0, y - RIM_Y))
        return full

    out = Image.new("RGBA", (W, RIM_H))
    cover = {n: np.asarray(frame(mt.build(kind, n), mt.CANVAS[n][0]).getchannel("A"), float) / 255 for n in ("mid", "near")}
    hide = {"far": 1 - (1 - cover["mid"]) * (1 - cover["near"]), "mid": cover["near"], "near": None}
    above_fields = land.FIELD_Y - RIM_Y
    for name, mask in hide.items():
        a = np.asarray(frame(mt.rim(kind, name), mt.CANVAS[name][0])).astype(float)
        if mask is not None:
            a[..., 3] *= 1 - mask
        a[above_fields + 10:, :, 3] = 0  # 田以下看不到山
        out.alpha_composite(Image.fromarray(a.round().astype(np.uint8), "RGBA"))
    layer = Image.new("RGBA", out.size)
    layer.paste(land.field_rim(kind), (0, land.FIELD_Y - RIM_Y))
    out.alpha_composite(layer)
    return out


def jobs():
    """名稱 → (產生函式, WebP 參數, 畫布位置, 額外資訊)"""
    out = {}
    for n, (w, h, _) in props.CLOUDS.items():
        out[n] = (lambda n=n: props.cloud(n), dict(quality=75, alpha_quality=60), None, {})
    for kind in SIZES:
        for name in ("far", "mid", "near"):
            out[f"ridge-{name}-{kind}"] = (lambda k=kind, n=name: mt.build(k, n), dict(quality=74, alpha_quality=75), (0, mt.CANVAS[name][0]), {})
        out[f"fields-{kind}"] = (lambda k=kind: land.fields(k), dict(quality=64, alpha_quality=80), (0, land.FIELD_Y), {})
        out[f"rim-{kind}"] = (lambda k=kind: rim(k), dict(quality=40, alpha_quality=15), (0, RIM_Y), {})
        out[f"rail-{kind}"] = (lambda k=kind: land.rail(k), dict(quality=68, alpha_quality=60), (0, land.RAIL_Y), {})
        out[f"road-{kind}"] = (lambda k=kind: land.road(k), dict(quality=75, alpha_quality=75), (0, land.ROAD_Y), {})
    ground = {"faces": "left", "wheel_ground_y": land.RAIL_GROUND, "y": land.RAIL_GROUND - props.TRAIN_H,
              "note": "圖的下緣＝車輪接地；x 由網頁移動"}
    out["train"] = (props.train, dict(quality=80, alpha_quality=80), None, ground)
    out["train-glow"] = (props.train_glow, dict(quality=70, alpha_quality=70), None, {"y": ground["y"]})
    return out


SKY = {"sunset": [(0, "#2f3670"), (200, "#6c5a96"), (340, "#c2718c"), (430, "#f59a68"), (500, "#ffd07e"), (720, "#ffd07e")],
       "dusk": [(0, "#10163a"), (220, "#2a2a5e"), (360, "#564075"), (450, "#94507a"), (505, "#c46a78"), (720, "#c46a78")]}
# 黃昏示意：各層粗略往紫藍壓（正式調色由網頁做）
DUSK = {"ridge-far": (.55, .50, .78), "ridge-mid": (.55, .55, .80), "ridge-near": (.58, .62, .82), "fields": (.56, .62, .86),
        "rail": (.55, .55, .78), "road": (.62, .66, .86), "train": (.70, .72, .92), "west-cloud": (.55, .45, .75),
        "car": (.72, .72, .92)}
FADE = {"sunset": {"rim": 1.0, "train-glow": .55}, "dusk": {"rim": .22, "train-glow": 1.0}}


def composite(kind, tone, layers):
    W, H = SIZES[kind]
    ys = np.arange(H)
    stops = SKY[tone]
    col = np.stack([np.interp(ys, [s[0] for s in stops], [C.rgb(s[1])[i] * 255 for s in stops]) for i in range(3)], -1)
    canvas = Image.fromarray(np.repeat(col[:, None], W, 1).round().astype(np.uint8)).convert("RGBA")
    if tone == "sunset":
        d = ImageDraw.Draw(canvas)
        x, y = round(mt.SUN[kind] * W), mt.SUN_RIDGE_Y[kind] - 14
        d.ellipse([x - 36, y - 36, x + 36, y + 36], fill="#fff0b8")

    def put(name, pos, folder=C.LAYERS, key=None):
        path = os.path.join(folder, name + ".webp")
        if not os.path.exists(path):
            return
        img = Image.open(path).convert("RGBA")
        key = key or name
        a = np.asarray(img).astype(float)
        if tone == "dusk":
            tint = next((v for k, v in DUSK.items() if key.startswith(k) and key != "train-glow"), None)
            if tint:
                a[..., :3] *= tint
        a[..., 3] *= FADE[tone].get(key.rsplit("-", 1)[0] if key.startswith("rim") else key, 1.0)
        layer = Image.new("RGBA", canvas.size)
        layer.paste(Image.fromarray(a.clip(0, 255).astype(np.uint8), "RGBA"), pos)
        canvas.alpha_composite(layer)

    for name, pos in CLOUD_POS[kind].items():
        put(name, pos)
    for base, y in (("ridge-far", mt.CANVAS["far"][0]), ("ridge-mid", mt.CANVAS["mid"][0]), ("ridge-near", mt.CANVAS["near"][0]), ("fields", land.FIELD_Y),
                    ("rim", RIM_Y), ("rail", land.RAIL_Y)):
        put(f"{base}-{kind}", (0, y))
    put("train", (TRAIN_X[kind], land.RAIL_GROUND - props.TRAIN_H))
    put("train-glow", (TRAIN_X[kind], land.RAIL_GROUND - props.TRAIN_H))
    put(f"road-{kind}", (0, land.ROAD_Y))
    sea = json.load(open(os.path.join(SEA_LAYERS, "manifest.json"), encoding="utf-8"))["layers"]
    car, side = sea["car-body"], sea["car-wheel"]["width"]
    x = CAR_X[kind]
    top = round(CAR_GROUND - car["height"] * car["ground_y_pct"] / 100)
    put("car-body", (x, top), SEA_LAYERS)
    put("car-gloss", (x, top), SEA_LAYERS)
    for c in car["wheel_centers_pct"]:
        put("car-wheel", (round(x + car["width"] * c["x"] / 100 - side / 2), round(top + car["height"] * c["y"] / 100 - side / 2)), SEA_LAYERS)
    os.makedirs(C.RAW, exist_ok=True)
    path = os.path.join(C.RAW, f"west-{tone}-{kind}.png")
    canvas.convert("RGB").save(path)
    return path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="+", help="圖層名稱或前綴，例如 ridge train")
    args = ap.parse_args()
    all_jobs = jobs()
    picked = [n for n in all_jobs if not args.only or any(n == o or n.startswith(o + "-") for o in args.only)]
    if not picked:
        ap.error("沒有符合的圖層，可用：" + "、".join(all_jobs))
    os.makedirs(C.LAYERS, exist_ok=True)
    mpath = os.path.join(C.LAYERS, "manifest.json")
    old = json.load(open(mpath, encoding="utf-8")) if os.path.exists(mpath) else {}
    layers = {n: v for n, v in old.get("layers", {}).items() if n in all_jobs}
    for name in picked:
        make, opts, pos, extra = all_jobs[name]
        t = time.time()
        img = make()
        path = C.save_webp(img, name, **opts)
        meta = {"file": name + ".webp", "width": img.width, "height": img.height,
                "bytes": os.path.getsize(path), "render_seconds": round(time.time() - t, 2), **extra}
        if pos:
            meta.update(x=pos[0], y=pos[1])
        if name.startswith("west-cloud"):
            meta["composite_position"] = {k: v[name] for k, v in CLOUD_POS.items()}
        layers[name] = meta
        print(f"{name:18s} {img.width}x{img.height}  {meta['bytes'] / 1024:6.1f} KB  {meta['render_seconds']:.2f}s", flush=True)
    sea = json.load(open(os.path.join(SEA_LAYERS, "manifest.json"), encoding="utf-8"))["layers"]
    shared = sum(sea[n]["bytes"] for n in ("car-body", "car-gloss", "car-wheel"))
    totals = {}
    for kind in SIZES:
        other = "mobile" if kind == "desktop" else "desktop"
        totals[kind] = shared + sum(v["bytes"] for n, v in layers.items() if not n.endswith("-" + other))
    manifest = {"canvas": {k: {"width": w, "height": h} for k, (w, h) in SIZES.items()},
                "sun": {k: {"x": round(mt.SUN[k] * SIZES[k][0]), "x_pct": round(mt.SUN[k] * 100, 2), "ridge_y": mt.SUN_RIDGE_Y[k]} for k in SIZES},
                "set_bytes": totals, "shared_car_bytes": shared, "stack_order": STACK,
                "note": "rim 依三層山的目前位置扣除遮擋，山層要漂移時請整組（含 rim）一起動",
                "layers": layers}
    with open(mpath, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write("\n")
    for kind in SIZES:
        for tone in SKY:
            print(kind, tone, f"set {totals[kind] / 1024:.1f} KB", composite(kind, tone, layers))


if __name__ == "__main__":
    main()
