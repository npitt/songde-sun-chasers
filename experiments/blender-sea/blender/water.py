"""海面、波紋、太陽碎光、堤前浪花；會捲動的圖層以週期排列、左右無縫。"""
import math

import numpy as np

import common as C

SEA_Y, SEA_H = 505, 140
FOAM_Y, FOAM_H = 590, 60
PAD = 8


def width(kind):
    return 1920 if kind == "desktop" else 780


def wrap(W, x0, x1):
    """回傳需要補畫的平移量，讓形狀跨左右邊界仍連續。"""
    return [dx for dx in (-W, 0, W) if x1 + dx > -PAD - 2 and x0 + dx < W + PAD + 2]


def lens(W, x, y, length, thick, color, depth, alpha=1.0, bend=0.0, up=1.0, down=.55):
    """兩端尖的橫向色塊（波紋）。"""
    n = 18
    top, bot = [], []
    for i in range(n + 1):
        f = i / n
        s = math.sin(math.pi * f) ** .8
        yy = y + bend * math.sin(math.pi * f * 2) * thick
        px = x - length / 2 + length * f
        top.append((px, yy - thick * up * s))
        bot.append((px, yy + thick * down * s))
    pts = top + bot[-2:0:-1]
    for dx in wrap(W, x - length / 2, x + length / 2):
        C.poly([(a + dx, b) for a, b in pts], color, depth, alpha)


def render_tile(W, y0, h, name):
    img = C.shrink(C.render(-PAD, y0, W + 2 * PAD, h, name))
    return img.crop((PAD, 0, PAD + W, h))


def sea(kind):
    W = width(kind)
    C.reset()
    rng = np.random.default_rng(41)
    # 底色：遠淺近深
    stops = [(505, "#b5ecea"), (508, "#80d8dc"), (516, "#58c6d4"), (532, "#35accb"),
             (558, "#2395bc"), (595, "#1d7fa9"), (645, "#196c97")]
    ys = np.linspace(SEA_Y - 2, SEA_Y + SEA_H + 2, 145)
    xs = np.array([-PAD - 4, W + PAD + 4], float)
    C.grid(xs, ys, 50, np.repeat(ys[:, None], 2, 1), C.ramp(stops, lo=505, hi=645))
    x = np.linspace(-PAD - 4, W + PAD + 4, (W + 2 * PAD) // 3)
    u = 2 * math.pi * x / W

    def band(y, th, col, a, depth, f1, p1, p2):
        """整數週期正弦的長色帶。"""
        mid = y + np.sin(u * f1 + p1) * th * .35 + np.sin(u * (f1 * 2 + 1) + p2) * th * .15
        half = th * np.clip(.6 + .45 * np.sin(u * (f1 + 1) + p2) + .2 * np.sin(u * (f1 * 3) + p1), .05, None)
        C.poly([*zip(x, mid - half * .6), *zip(x[::-1], (mid + half * .6)[::-1])], col, depth, a)

    k = max(1, round(W / 900))
    # 兩道緩緩的長湧浪：上緣亮、下緣暗
    for y, th, f, p1, p2 in [(544, 7, k, .7, 2.1), (591, 12, k + 1, 3.9, .4)]:
        band(y - th * .35, th * .75, "#52c3d4", .5, 40, f, p1, p2)
        band(y + th * .55, th, "#10618f", .6, 39, f, p1, p2)
    band(520, 2.0, "#6fd3d8", .55, 38, k + 1, 1.3, 4.2)
    band(628, 9, "#135f8c", .4, 37, k, 5.0, 1.0)

    # 遠處：平靜的細水平線，一撮一撮
    for y in (509.5, 512.5, 516, 520.5, 525.5, 531):
        d = (y - 505) / 30
        for _ in range(int(W / 210)):
            cx = rng.uniform(0, W)
            for _ in range(int(rng.integers(1, 4))):
                xx = (cx + rng.normal(0, 45)) % W
                col = "#c4f2ee" if rng.random() < .6 else "#2996bb"
                lens(W, xx, y + rng.uniform(-1.2, 1.2), rng.uniform(22, 95), .55 + .5 * d, col, 20, .85)

    def wave(cx, cy, L, th, tilt, light, dark, depth):
        """弧形波紋：中段拱起、兩端尖；下面襯暗面。"""
        for off, col, scale, a, dz in [(th * 1.0, dark, 1.0, .9, 0), (0.0, light, .86, .95, -1)]:
            n = 22
            top, bot = [], []
            for i in range(n + 1):
                f = i / n
                s = math.sin(math.pi * f)
                px = cx - L * scale / 2 + L * scale * f
                yy = cy + off - th * 1.1 * s ** 1.4 + tilt * (f - .5)
                top.append((px, yy - th * .55 * s ** .7))
                bot.append((px, yy + th * .45 * s ** .9))
            pts = top + bot[-2:0:-1]
            for dx in wrap(W, cx - L, cx + L):
                C.poly([(a_ + dx, b_) for a_, b_ in pts], col, depth + dz * .1, a)

    def clusters(n, y0, y1):
        for i in range(n):
            yield (i + rng.uniform(.15, .85)) * W / n, rng.uniform(y0, y1)

    # 中景：少數幾撮短波紋，其餘留白
    for cx, cy in clusters(max(3, int(W / 260)), 540, 582):
        d = (cy - 505) / 140
        for j in range(int(rng.integers(2, 5))):
            wave(cx + rng.normal(0, 38), cy + rng.normal(0, 5), rng.uniform(16, 60), rng.uniform(.9, 2.2),
                 rng.uniform(-2, 2), "#7fdcdc", "#14709c", 18 - d)
    # 近景：較大的弧形波紋
    for cx, cy in clusters(max(3, int(W / 290)), 603, 636):
        main = rng.uniform(70, 150)
        tilt = rng.uniform(-5, 5)
        wave(cx, cy, main, rng.uniform(3.2, 4.8), tilt, "#5fcbd8", "#115c8a", 12)
        for _ in range(int(rng.integers(0, 3))):
            wave(cx + rng.uniform(-90, 90), cy + rng.uniform(-13, 12), main * rng.uniform(.25, .55),
                 rng.uniform(1.6, 3), tilt * .6, "#52bdd0", "#135f8c", 11)
    # 海平線下的一道亮帶
    for i in range(int(W / 90)):
        lens(W, i * 90 + rng.uniform(0, 50), 507.0 + rng.uniform(0, 1.2), rng.uniform(50, 130), .8, "#d9f6f2", 5, .9)
    return render_tile(W, SEA_Y, SEA_H, "sea-" + kind)


def ripple(kind):
    """全幅低對比波紋（會緩慢移動疊在海面上），不含亮點。"""
    W = width(kind)
    C.reset()
    rng = np.random.default_rng(97)
    y, row = 511.0, 0
    while y < 640:
        d = (y - 505) / 135
        for _ in range(max(2, int(W / (170 + 190 * d)))):
            cx = rng.uniform(0, W)
            for _ in range(int(rng.integers(1, 4))):
                x = (cx + rng.normal(0, 30 + 70 * d)) % W
                yy = y + rng.normal(0, 1 + 3 * d)
                L = (20 + 90 * d) * rng.uniform(.5, 1.3)
                th = .6 + 2.2 * d * rng.uniform(.6, 1.1)
                bend = rng.uniform(-.35, .35)
                lens(W, x, yy + th * .9, L, th, "#0e5c86", 2, .32, bend, .5, 1.0)
                lens(W, x + L * .08, yy, L * .8, th * .7, "#9ee6e2", 1, .38, bend, 1, .3)
        y += 5 + 15 * d
        row += 1
    return render_tile(W, SEA_Y, SEA_H, "ripple-" + kind)


GLINT_W = 460


def sunglint():
    """太陽正下方的碎光柱：遠處窄而密、近處寬而疏，四邊自然散開；中性白讓網頁染色。"""
    C.reset()
    rng = np.random.default_rng(5)
    y = 507.0
    while y < 638:
        d = (y - 506) / 132
        sigma = 11 + 88 * d
        fade = min(1.0, .55 + (y - 507) / 12) * min(1.0, (640 - y) / 34)
        for _ in range(int(round(16 - 9 * d))):
            dx = rng.normal(0, sigma)
            if abs(dx) > 205:
                continue
            side = math.exp(-(dx / (sigma * 1.7)) ** 2)
            L = (3 + 20 * d) * rng.uniform(.35, 1.15) * (.5 + .5 * side)
            th = (.5 + 1.3 * d) * rng.uniform(.7, 1.1)
            a = round(float(np.clip((.35 + .65 * side) * fade * rng.uniform(.7, 1.15), .12, 1)), 1)
            yy = y + rng.normal(0, .7 + 2.4 * d)
            x = GLINT_W / 2 + dx
            x = min(max(x, L / 2 + 3), GLINT_W - L / 2 - 3)
            pts = [(x - L / 2, yy), (x - L * .15, yy - th), (x + L * .15, yy - th),
                   (x + L / 2, yy), (x + L * .15, yy + th * .8), (x - L * .15, yy + th * .8)]
            C.poly(pts, "#ffffff", -d, a)
        y += 2.6 + 9 * d
    return C.shrink(C.render(0, SEA_Y, GLINT_W, SEA_H, "sunglint"))


def field(xs, ys, sdf, color, depth, alpha=1.0):
    """以像素距離場畫任意形狀（>0 為內部），邊緣乾淨。"""
    mat = C.ramp([(-1, color), (1, color)], lo=-1, hi=1, alpha_stops=[(-.35, 0.0), (.35, alpha)])
    C.grid(xs, ys, depth, np.clip(sdf, -1, 1), mat)


def splash(X, Y, per, x0, base, h, lean, seed):
    """有方向性的水花：幾道往同一側甩出的水舌＋尖端水滴。回傳距離場。"""
    rng = np.random.default_rng(seed)
    s = np.full(X.shape, -9.0)

    def dot(cx, cy, rx, ry, ang=0.0):
        nonlocal s
        dx, dy = per(X - cx), Y - cy
        near = (np.abs(dx) < rx + ry + 4) & (np.abs(dy) < rx + ry + 4)
        if not near.any():
            return
        ca, sa = math.cos(ang), math.sin(ang)
        u, v = dx[near] * ca + dy[near] * sa, -dx[near] * sa + dy[near] * ca
        s[near] = np.maximum(s[near], (1 - np.hypot(u / rx, v / ry)) * min(rx, ry))

    tongues = 6
    for k in range(tongues):
        f = k / (tongues - 1)
        sx = x0 + (f - .5) * h * 1.5 + rng.uniform(-3, 3)
        th = h * (1 - abs(f - .62) * 1.35) * rng.uniform(.75, 1.1)
        bend = lean * th * (.35 + .5 * f)
        r0 = max(2.2, h * .2 * rng.uniform(.7, 1.15))
        for i in range(15):
            t = i / 14
            px, py = sx + bend * t * t, base - th * (1.55 * t - .55 * t * t)
            dot(px, py, max(.7, r0 * (1 - t) ** 1.1 + .5), max(.7, r0 * (1 - t) ** 1.1 + .5))
        ang = math.atan2(-th * .45, bend * 2)  # 水滴沿切線拉長
        for _ in range(int(rng.integers(2, 5))):
            r = rng.uniform(.8, 1.8)
            dot(sx + bend * rng.uniform(1.05, 1.5) + rng.uniform(-4, 4), base - th * rng.uniform(1.02, 1.3),
                r * 1.7, r, ang)
    for _ in range(7):
        dot(x0 + rng.uniform(-.7, .7) * h, base + rng.uniform(-1, 3), h * rng.uniform(.3, .55), h * rng.uniform(.12, .22))
    dot(x0, base + 3, h * 1.25, h * .16)
    return s


# 堤前濺起處：(中心佔寬比例, 高度, 甩出方向)；消波塊旁那一處畫在 shore 圖層
SPLASHES = {"desktop": [(.12, 30, .8), (.47, 20, .6)], "mobile": [(.16, 25, .75)]}


def foam(kind):
    import blocks

    W = width(kind)
    C.reset()
    xs = np.arange(-PAD - 2, W + PAD + 2.1, .5)
    ys = np.arange(FOAM_Y - 2, FOAM_Y + FOAM_H + 2.1, .5)
    X, Y = np.meshgrid(xs, ys)

    def per(a):  # 週期距離
        return (a + W / 2) % W - W / 2

    u = 2 * math.pi * X / W
    k = max(2, round(W / 330))
    wob = (C.value_noise(X, Y, 11, W, 3) - .5) * 3.0 + (C.value_noise(X, Y, 4, W, 4) - .5) * 1.4

    def crest(y0, amp, p, thick, seed):
        """一道往岸邊推的薄浪線：回傳上緣 y 與寬度。"""
        line = y0 + amp * (np.sin(u * k + p) + .5 * np.sin(u * (2 * k + 1) + p * 2.3))
        line = line + (C.value_noise(X, 0, 34, W, seed) - .5) * 7
        w = thick * np.clip(C.value_noise(X, 0, 120, W, seed + 1) * 2.1 - .45, 0, 1.35)
        return line, w * (.7 + .6 * C.value_noise(X, 0, 27, W, seed + 2))

    body = np.full(X.shape, -9.0)
    shade = np.full(X.shape, -9.0)
    lace = np.full(X.shape, -9.0)
    # 橫向拉長的雜訊脊線＝蕾絲網，孔洞自然是不規則長形
    wx = X + (C.value_noise(X, Y, 9, W, 30) - .5) * 14
    net = C.value_noise(wx, Y + 2.2 * np.sin(wx * 2 * math.pi * 23 / W), 16, W, 31)
    fine = C.value_noise(wx * 1.0, Y * 2.6, 10, W, 32)
    strand = np.maximum((.07 - np.abs(net - .5)) * 26, (.075 - np.abs(fine - .5)) * 15)
    for y0, amp, p, thick, seed, trail in [(625.5, 2.6, 1.1, 2.6, 40, 8), (636.5, 2.2, 4.0, 4.4, 50, 11)]:
        line, w = crest(y0, amp, p, thick, seed)
        top = line + wob * .7
        d = np.where(w > .25, np.minimum(Y - top, top + w - Y), -9.0)
        body = np.maximum(body, d)
        shade = np.maximum(shade, np.where(w > .25, np.minimum(Y - top - w * .6, top + w + 2.6 - Y), -9.0))
        tail = w / max(thick, 1) * trail
        below = np.minimum(Y - (top + w), top + w + tail - Y)
        lace = np.maximum(lace, np.where(w > 1.0, np.minimum(below, strand), -9.0))

    for i, (frac, h, lean) in enumerate(SPLASHES[kind]):
        sp = splash(X, Y, per, frac * W, 638.0, h, lean, 60 + i) + wob * .35
        body = np.maximum(body, sp)

    cx, side = blocks.cluster_x(kind), 1 if kind == "desktop" else -1
    body = np.maximum(body, splash(X, Y, per, cx + 126 * side, 641.0, 34, .85 * side, 71) + wob * .35)
    for dx, rx, ry, y in [(-96, 34, 2.6, 641), (-30, 44, 3.0, 643), (44, 42, 3.2, 642), (104, 44, 3.4, 642)]:
        body = np.maximum(body, (1 - np.hypot(per(X - cx - dx) / rx, (Y - y) / ry)) * ry + wob * .6)

    field(xs, ys, shade, "#8fd6e2", 3, .95)
    field(xs, ys, lace, "#d4f4f6", 2, .92)
    lit = np.minimum(body, np.roll(body, 5, axis=0) + .8)  # 下緣留給陰影色
    field(xs, ys, body, "#c2ebf1", 1)
    field(xs, ys, lit, "#ffffff", 0)
    return render_tile(W, FOAM_Y, FOAM_H, "foam-" + kind)
