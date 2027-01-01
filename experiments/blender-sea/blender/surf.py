"""浪花：粒子模擬的水花序列圖，加上碎浪與退水泡沫。只用 numpy 與 Pillow，不需要 bpy。

    python3 blender/surf.py            產生 ../layers-surf/*.webp 與 manifest.json

水花（surf-burst、surf-slap）是多格排成的大圖，網頁用 transform 逐格位移播放；時間與格的對照寫在 manifest.json，
要和 docs/css/hero-banner.css 的 @keyframes sb-burst、sb-slap 一致（本程式會印出可直接貼上的內容）。
碎浪（surf-wave-*）與泡沫（surf-wash-*）是單張圖，推進、攤開、變薄由網頁的動畫做。
"""
import json
import math
import os
import sys

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "layers-surf")
SS = 2  # 超取樣倍率

WHITE, PALE, SHADE = (np.array(c, float) for c in ((255, 255, 255), (214, 240, 246), (150, 205, 222)))


def smooth(a, b, v):
    t = np.clip((v - a) / (b - a + 1e-9), 0, 1)
    return t * t * (3 - 2 * t)


def noise(x, y, cell, seed):
    """value noise，回傳 0–1。"""
    t = np.random.default_rng(seed).random((256, 256))
    fx, fy = np.broadcast_arrays(np.asarray(x, float) / cell + 400, np.asarray(y, float) / cell + 400)
    ix, iy = np.floor(fx).astype(int), np.floor(fy).astype(int)
    u, v = fx - ix, fy - iy
    u, v = u * u * (3 - 2 * u), v * v * (3 - 2 * v)
    g = lambda i, j: t[i % 256, j % 256]
    return (g(ix, iy) * (1 - u) + g(ix + 1, iy) * u) * (1 - v) + (g(ix, iy + 1) * (1 - u) + g(ix + 1, iy + 1) * u) * v


def fbm(x, y, cell, seed, octaves=3):
    total, amp, norm = 0, 1.0, 0
    for k in range(octaves):
        total = total + amp * noise(x, y, cell / 2 ** k, seed + k)
        norm += amp
        amp *= .55
    return total / norm


def blur(a, sigma):
    r = max(1, int(sigma * 3))
    k = np.exp(-np.arange(-r, r + 1) ** 2 / (2 * sigma * sigma))
    k /= k.sum()
    for axis in (0, 1):
        a = np.apply_along_axis(lambda m: np.convolve(np.pad(m, r), k, "valid"), axis, a)
    return a


def shrink(rgb, alpha, scale=1.0):
    img = Image.fromarray(np.dstack([rgb, alpha * 255]).clip(0, 255).round().astype(np.uint8), "RGBA")
    return img.convert("RGBa").resize((round(img.width / SS * scale), round(img.height / SS * scale)), Image.LANCZOS).convert("RGBA")


# ---------- 水花 ----------

def simulate(spec):
    """撞上硬物噴起的水：分幾股、先後錯開、方向與力道各不同；之後只受重力與空氣阻力。"""
    rng = np.random.default_rng(spec["seed"])
    n = spec["n"]
    jets = spec["jets"]  # (x, 方向, 力道, 起始秒, 份量, 散開)
    pick = rng.choice(len(jets), n, p=np.array([j[4] for j in jets]) / sum(j[4] for j in jets))
    j = np.array(jets, float)[pick]
    x0 = j[:, 0] + rng.normal(0, spec["spread"], n) * j[:, 5]
    born = j[:, 3] + rng.gamma(2.0, spec["pulse"] / 2, n)
    # 越晚噴出越弱；同一股裡力道連續分布，水柱才不會只剩尖端
    power = j[:, 2] * (.22 + .78 * rng.beta(1.9, 1.15, n)) * np.exp(-(born - j[:, 3]) * 1.6)
    ang = j[:, 1] + rng.normal(0, .17, n) * j[:, 5] + (x0 - j[:, 0]) * .012
    fine = rng.random(n) < spec["fine"]  # 細水滴：甩得更遠、阻力較大
    power = np.where(fine, power * rng.uniform(.95, 1.3, n), power)
    ang = np.where(fine, ang + rng.normal(0, .2, n), ang)
    return dict(x=x0, born=born, vx=np.sin(ang) * power, vy=np.cos(ang) * power, fine=fine,
                drag=np.where(fine, 1.1, .55) * rng.uniform(.7, 1.4, n), size=rng.gamma(2.2, .45, n) + .35,
                mass=rng.uniform(.5, 1.5, n), life=rng.uniform(.6, 1.0, n))


def position(p, spec, t):
    """t 秒時的位置與速度（y 往上為正）。"""
    a = np.maximum(t - p["born"], 0)
    k, g = p["drag"], spec["g"]
    e = (1 - np.exp(-k * a)) / k
    x = p["x"] + (p["vx"] - spec["wind"]) * e + spec["wind"] * a
    y = (p["vy"] + g / k) * e - g * a / k
    vx = (p["vx"] - spec["wind"]) * np.exp(-k * a) + spec["wind"]
    vy = (p["vy"] + g / k) * np.exp(-k * a) - g / k
    # 亂流：越久越散，邊緣自然撕裂
    amt = spec["turb"] * np.minimum(a, 1.4) ** 1.3
    x = x + (fbm(p["x"] + x * .6, y + t * 9, 17, 5) - .5) * amt
    y = y + (fbm(p["x"] + x * .6 + 91, y + t * 9, 14, 9) - .5) * amt * .8
    return x, y, vx, vy, a


def burst_frame(p, spec, t):
    W, H = spec["w"] * SS, spec["h"] * SS
    ox, base = spec["ox"], spec["h"] - spec["foot"]
    x, y, vx, vy, age = position(p, spec, t)
    alive = (t > p["born"]) & (y > -4)
    X, Y = np.meshgrid((np.arange(W) + .5) / SS, (np.arange(H) + .5) / SS)

    trail = spec["trail"]  # 沿速度往回補幾點，水柱看得出方向

    def splat(mask, weight, sigma, tails=1):
        h = np.zeros((H, W))
        for k in range(tails):
            back = trail * k * np.minimum(age[mask], .3) / .3
            h += np.histogram2d((base - y[mask] + vy[mask] * back) * SS, (x[mask] + ox - vx[mask] * back) * SS, bins=(H, W),
                                range=((0, H), (0, W)), weights=weight[mask] / tails)[0]
        return blur(h, sigma * SS) * (2 * math.pi * (sigma * SS) ** 2)

    water = alive & ~p["fine"]
    thin = np.exp(-np.maximum(age - .15, 0) * spec["thin"])  # 水團隨時間變薄
    D = (splat(water, p["mass"] * thin, 1.25, 5) + .7 * splat(water, p["mass"] * thin, 3.0, 3) / 5) * spec["dense"]
    mist = splat(alive, p["mass"] * np.exp(-age * .9) * smooth(.05, .5, age), 6.5) / 16
    # 根部：剛撞上時一團翻滾的白水，很快攤平散掉，之後交給泡沫圖
    s = max(t - .04, 0)
    spread = spec["root"] * (.45 + .8 * (1 - math.exp(-2.6 * s)))
    tall = spec["rootH"] * min(1, s / .14) * math.exp(-2.1 * max(s - .22, 0))
    lump = fbm(X + 9 * t, Y * 1.3 - 5 * t, 10, 21)
    hump = np.sqrt(np.clip(1 - ((X - ox - spec["lean"] * s) / spread) ** 2, 0, 1)) * smooth(.22, .75, lump + .12) * 1.5
    foot = tall * hump
    under = 5 * hump * noise(X, 0, 9, 23) - (Y - base)  # 下緣參差，不是一刀切平
    root = np.minimum(foot - (base - Y), under) / 3.0
    tear = (fbm(X, Y * .7 + 14 * t, 5.0, 31) - .5) * 1.9 * np.minimum(1, D * 2.5)  # 沒有水的地方不出現雜點
    core = np.maximum(D * .55 - .8 + tear, np.where(foot > 1.2, root, -9))
    a_core = smooth(-.12, .22, core)
    a_soft = smooth(.05, .75, D * .5 + tear * .35) * .58
    a_mist = smooth(.12, 1.25, mist * (.75 + .5 * fbm(X, Y + 8 * t, 13, 41))) * .34
    # 光從右上來：左下與水團厚處帶淡藍綠
    vol = blur(np.clip(core + .4, 0, 2.2), 2.2 * SS)
    d = int(3.0 * SS)
    toward = np.roll(np.roll(vol, d, axis=0), -d, axis=1)
    dark = smooth(.0, .42, (toward - vol) * .9 + (fbm(X, Y * .6 + 10 * t, 9, 51) - .5) * 1.1 + .16)
    rgb = WHITE + (SHADE - WHITE) * (dark * .95)[..., None]
    rgb = rgb * a_core[..., None] + PALE * (1 - a_core[..., None])
    alpha = 1 - (1 - a_core) * (1 - a_soft) * (1 - a_mist)
    # 水滴：沿速度方向拉長
    for i in np.flatnonzero(alive & (p["fine"] | (age > .55)) & (p["life"] * spec["dropLife"] > age)):
        if not p["fine"][i] and p["life"][i] < .9:
            continue
        r = p["size"][i] * spec["drop"] * (1 - .45 * age[i] / spec["dropLife"])
        if r < .28:
            continue
        cx, cy = x[i] + ox, base - y[i]
        sp = math.hypot(vx[i], vy[i]) or 1
        ux, uy = vx[i] / sp, -vy[i] / sp
        long = r * (1 + min(sp / 120, 1.3))
        m = int((long + 1.5) * SS)
        ci, cj = int(cy * SS), int(cx * SS)
        if not (m < ci < H - m and m < cj < W - m):
            continue
        sl = np.s_[ci - m:ci + m, cj - m:cj + m]
        dx, dy = X[sl] - cx, Y[sl] - cy
        q = np.hypot((dx * ux + dy * uy) / long, (dx * uy - dy * ux) / r)
        a = smooth(1.15, .75, q) * .95
        rgb[sl] = rgb[sl] * (1 - a[..., None]) + (WHITE - (WHITE - PALE) * (dy > r * .2)[..., None]) * a[..., None]
        alpha[sl] = 1 - (1 - alpha[sl]) * (1 - a)
    end = smooth(spec["end"], spec["end"] - spec["fade"], t)
    edge = smooth(1, 5, np.minimum.reduce([X, spec["w"] - X, Y])) * smooth(0, 1, spec["h"] - 1 - Y)
    alpha = alpha * end * edge
    return shrink(rgb, np.where(alpha < .05, 0, alpha), spec["scale"])


# scale：圖檔比模擬小的倍率；speed：播放時的時間倍率（畫面上的水花比模擬矮，時間也跟著縮短）
BURST = dict(seed=12, n=1900, w=176, h=112, ox=76, foot=8, g=310, wind=10, turb=34, spread=5.0, pulse=.2, thin=1.6, dense=1.0, trail=.018,
             fine=.07, drop=1.0, dropLife=1.6, root=44, rootH=12, lean=9, end=2.0, fade=.6, scale=.75, speed=.72,
             jets=[(-10, -.16, 212, .03, 1.0, 1.0), (10, .17, 252, 0, 1.3, 1.0), (30, .46, 184, .08, .9, 1.1),
                   (-28, -.5, 92, .1, .3, 1.2), (12, .12, 150, .32, .8, 1.9)],
             times=[.05, .09, .13, .17, .22, .27, .33, .39, .46, .53, .60, .68, .76, .84, .93, 1.02, 1.12, 1.23, 1.35, 1.48, 1.62, 1.78, 1.9], cols=6)
SLAP = dict(seed=5, n=520, w=124, h=46, ox=48, foot=4, g=250, wind=7, turb=22, spread=6, pulse=.2, thin=1.9, dense=1.0, trail=.016,
            fine=.1, drop=.75, dropLife=1.1, root=34, rootH=7, lean=10, end=1.35, fade=.5, scale=.8, speed=.85,
            jets=[(-18, -.3, 74, .1, .7, 1.3), (4, .2, 124, 0, 1.2, 1.0), (24, .55, 92, .12, .8, 1.2)],
            times=[.07, .14, .22, .31, .41, .52, .64, .77, .91, 1.06, 1.22], cols=4)


def sheet(spec):
    p = simulate(spec)
    frames = [burst_frame(p, spec, t) for t in spec["times"]]
    cols, rows = spec["cols"], math.ceil((len(frames) + 1) / spec["cols"])
    fw, fh = frames[0].size
    img = Image.new("RGBA", (cols * fw, rows * fh))
    for i, f in enumerate(frames):
        img.paste(f, (i % cols * fw, i // cols * fh))
    return img, frames


def keyframes(name, spec, start, seconds):
    """逐格位移的 @keyframes：start 是在一輪裡開始的百分比，seconds 是一輪的標準秒數。"""
    cols, rows = spec["cols"], math.ceil((len(spec["times"]) + 1) / spec["cols"])
    at = lambda i: f"translate({-100 * (i % cols) / cols:.4g}%, {-100 * (i // cols) / rows:.4g}%)"
    empty = at(len(spec["times"]))
    first = spec["times"][0]
    out = [f"0% {{ transform: {empty}; }}"]
    for i, t in enumerate(spec["times"]):
        out.append(f"{start + 100 * (t - first) * spec['speed'] / seconds:.2f}% {{ transform: {at(i)}; }}")
    out.append(f"{start + 100 * (spec['end'] - first) * spec['speed'] / seconds:.2f}%, 100% {{ transform: {empty}; }}")
    return f"@keyframes {name} {{ " + " ".join(out) + " }"


# ---------- 碎浪與泡沫 ----------

def cells(X, Y, cell, seed):
    """不規則細胞格：0＝格與格之間的壁，越大越靠近孔洞中心。"""
    jit = np.random.default_rng(seed).random((128, 128, 2))
    ix, iy = np.floor(X / cell).astype(int), np.floor(Y / cell).astype(int)
    d1, d2 = np.full(X.shape, 99.0), np.full(X.shape, 99.0)
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            q = jit[(ix + i) % 128, (iy + j) % 128]
            d = np.hypot((ix + i + q[..., 0]) * cell - X, (iy + j + q[..., 1]) * cell - Y)
            d2 = np.where(d < d1, d1, np.minimum(d2, d))
            d1 = np.minimum(d1, d)
    return (d2 - d1) / cell


def wave(W, H, seed):
    """推近的浪：上緣是撕裂的白色浪頭，粗細不一、會斷開；下面是半透明的浪腹與往下掛的泡沫。"""
    X, Y = np.meshgrid((np.arange(W * SS) + .5) / SS, (np.arange(H * SS) + .5) / SS)
    f = X / W
    ends = smooth(0, .2, f) * smooth(1, .78, f)
    line = 10 + (fbm(X, 0, 110, seed) - .5) * 9 + (fbm(X, 0, 24, seed + 3) - .5) * 4 + 6 * (1 - ends)
    big = smooth(.34, .72, fbm(X, 0, 62, seed + 6, 2))  # 哪幾段已經碎開
    th = ends * (.35 + 1.3 * noise(X, 0, 31, seed + 8) + 8.5 * big * (.5 + .9 * noise(X, 0, 13, seed + 9)))
    rag = (fbm(X, Y * 1.5, 6, seed + 12) - .5)
    top = line - th * .45 + rag * 3.2
    low = line + th * .75 + rag * 7 * big
    crest = np.minimum(Y - top, low - Y)
    a_crest = smooth(-.35, .45, crest) * smooth(.3, .9, th)
    # 浪腹：由浪頭往下變淡
    belly = smooth(0, 1.5, Y - line) * smooth(H - 3, line + 3, Y) * ends * .55
    # 背向天光的浪背：浪頭上緣一道透亮的淺色
    back = smooth(-6, -.5, Y - line) * smooth(.5, -.5, Y - line) * ends * .55
    # 浪頭後面拖著的泡沫：靠近浪頭密、往下變成細絲
    wx = X + (noise(X, Y, 9, seed + 15) - .5) * 12 - (Y - line) * .8
    hang = np.clip(1 - (Y - low) / (17 * big + .5), 0, 1)
    lace = smooth(.03, -.04, cells(wx, Y * 2.3, 10, seed + 16) - .3 * hang) * smooth(-1, 1, Y - low) * smooth(0, .3, hang) * ends * .85
    dark = smooth(.0, .55, (Y - line) / np.maximum(th, 1) + rag * 1.3)
    rgb = np.broadcast_to(np.array((22, 104, 146), float), (*X.shape, 3))
    rgb = np.where((back > belly)[..., None], np.array((96, 200, 214), float), rgb)
    belly = np.maximum(belly, back)
    for col, a in ((PALE, lace), (WHITE + (SHADE - WHITE) * (dark * .8)[..., None], a_crest)):
        rgb = rgb * (1 - a[..., None]) + col * a[..., None]
    return shrink(rgb, 1 - (1 - belly) * (1 - lace) * (1 - a_crest))


def wash(W, H, seed):
    """退水留下的泡沫：幾片大小不一、有孔洞的浮沫，外緣碎成絲與小塊，中間露出海水。"""
    X, Y = np.meshgrid((np.arange(W * SS) + .5) / SS, (np.arange(H * SS) + .5) / SS)
    f = X / W
    body = smooth(0, .22, f) * smooth(1, .74, f)
    half = H * .5 * body * (.18 + 1.0 * smooth(.25, .75, fbm(X, 0, 46, seed, 2)))
    mid = H * .52 + (fbm(X, 0, 60, seed + 1, 2) - .5) * H * .45
    rag = (fbm(X, Y * 2, 10, seed + 4) - .5)
    env = np.clip(1.1 - np.abs(Y - mid) / np.maximum(half, .3) + rag * 1.1, 0, 1) * smooth(0, 2.5, np.minimum(Y, H - Y)) * smooth(0, .25, body)
    wx = X + (noise(X, Y * 2, 15, seed + 2) - .5) * 18
    wy = Y * 2.5 + (noise(X + 50, Y * 2, 12, seed + 3) - .5) * 12
    size = noise(X, Y * 2, 40, seed + 6)  # 孔洞有大有小
    wall = np.where(size > .5, cells(wx, wy, 15, seed), cells(wx + 40, wy, 9, seed + 7))
    thick = .62 * env ** .8 - .1 + rag * .3
    a = smooth(.06, -.06, wall - thick) * smooth(.1, .3, env)
    film = smooth(.25, .8, env) * .22
    dark = smooth(.4, .75, fbm(X, Y * 2, 9, seed + 8, 2))
    rgb = WHITE + (SHADE - WHITE) * (dark * .6)[..., None]
    rgb = rgb * a[..., None] + PALE * (1 - a[..., None])
    return shrink(rgb, 1 - (1 - a * .94) * (1 - film))


def main():
    os.makedirs(OUT, exist_ok=True)
    layers = {}

    def save(name, img, quality, alpha_quality, **meta):
        path = os.path.join(OUT, name + ".webp")
        img.save(path, "WEBP", quality=quality, alpha_quality=alpha_quality, method=6)
        layers[name] = {"file": name + ".webp", "width": img.width, "height": img.height, "bytes": os.path.getsize(path), **meta}
        print(f"{name:14s} {img.width}x{img.height}  {layers[name]['bytes'] / 1024:5.1f} KB")

    for name, spec in (("surf-burst", BURST), ("surf-slap", SLAP)):
        img, _ = sheet(spec)
        save(name, img, 60, 45, frame={"width": spec["w"], "height": spec["h"], "columns": spec["cols"], "seconds": spec["times"], "end": spec["end"]})
    for i, seed in enumerate((101, 207, 311)):
        if i < 2:
            save(f"surf-wave-{'ab'[i]}", wave(380, 34, seed), 60, 50)
        save(f"surf-wash-{'abc'[i]}", wash(340, 30, seed + 40), 55, 45)
    print(f"合計 {sum(v['bytes'] for v in layers.values()) / 1024:.1f} KB")
    with open(os.path.join(OUT, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump({"layers": layers}, f, ensure_ascii=False, indent=2)
        f.write("\n")
    if "--css" in sys.argv:
        print(keyframes("sb-burst", BURST, 21, 6), keyframes("sb-slap", SLAP, 22, 6), sep="\n")


if __name__ == "__main__":
    main()
