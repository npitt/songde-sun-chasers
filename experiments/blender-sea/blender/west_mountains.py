"""花東縱谷向西的三層山（逆光剪影）與稜線暖色邊光。"""
import math

import numpy as np

import common as C

CANVAS = {"far": (340, 220), "mid": (380, 180), "near": (380, 180)}   # 各層 (y, 高)
BOTTOM = 564
# 太陽落點（佔畫布寬比例）與該處遠稜線高度
SUN = {"desktop": .70, "mobile": 520 / 780}
SUN_RIDGE_Y = {"desktop": 467, "mobile": 474}

# 稜線控制點 (x 佔寬比例, y)；太陽右側是寬而乾淨的鞍部
# 手機的倒數卡下緣約 y 390：山都壓在卡片下方，山口（x 520）與卡片之間留出落日的天空
RIDGES = {
    "desktop": {
        "far": [(0, 426), (.035, 408), (.065, 418), (.105, 390), (.125, 398), (.16, 386), (.18, 397), (.222, 352), (.245, 372),
                (.262, 368), (.30, 412), (.335, 398), (.365, 408), (.40, 430), (.445, 396), (.47, 388), (.50, 414), (.53, 406),
                (.575, 446), (.625, 463), (.70, 468), (.765, 463), (.80, 432), (.835, 398), (.855, 404), (.89, 385), (.93, 412),
                (.965, 403), (1, 418)],
        "mid": [(0, 424), (.06, 448), (.11, 426), (.17, 470), (.23, 446), (.30, 482), (.37, 462), (.45, 492), (.52, 472),
                (.60, 496), (.70, 500), (.78, 490), (.85, 464), (.92, 486), (1, 460)],
        "near": [(0, 456), (.05, 442), (.09, 480), (.15, 468), (.21, 498), (.29, 486), (.36, 506), (.45, 511), (.56, 513),
                 (.70, 514), (.80, 508), (.88, 490), (.94, 502), (1, 486)],
    },
    "mobile": {
        "far": [(0, 420), (.06, 410), (.13, 397), (.18, 410), (.235, 403), (.30, 428), (.37, 423), (.44, 446), (.50, 453),
                (.56, 467), (.61, 473), (.667, 475), (.725, 471), (.78, 448), (.84, 421), (.89, 409), (.94, 417), (1, 405)],
        "mid": [(0, 452), (.09, 464), (.17, 455), (.28, 480), (.38, 470), (.50, 492), (.60, 498), (.72, 500), (.82, 488), (.90, 476), (1, 481)],
        "near": [(0, 476), (.08, 472), (.16, 490), (.26, 484), (.37, 500), (.50, 507), (.66, 513), (.82, 508), (.93, 498), (1, 490)],
    },
}
# 山體色、暗面、亮面、谷底薄霧色
STYLE = {
    "far": dict(base="#9273a6", dark="#7c6397", lit="#a583ad", mist="#e6a19c", seed=3, spur=120, rough=4.0),
    "mid": dict(base="#5f4d7e", dark="#4e406f", lit="#6f5a8b", mist="#b8799a", seed=8, spur=100, rough=3.6),
    "near": dict(base="#38395c", dark="#2c2f50", lit="#444467", mist="#76557a", seed=14, spur=78, rough=3.0),
}


def width(kind):
    return 1920 if kind == "desktop" else 780


def ridge(kind, name):
    """回傳 (xs, ys)：稜線加上碎鋸齒；太陽附近保持乾淨。"""
    W, st = width(kind), STYLE[name]
    pts = RIDGES[kind][name]
    xs = np.arange(-4, W + 4.1, 2.0)
    y = np.interp(xs, [p[0] * W for p in pts], [p[1] for p in pts])
    y = np.convolve(np.pad(y, 4, mode="edge"), np.ones(9) / 9, "valid")
    calm = 1 - .85 * np.exp(-((xs - SUN[kind] * W) / 110) ** 2) if name == "far" else 1.0
    jag = (C.value_noise(xs, 0, 29, seed=st["seed"]) - .5) * 9 + (C.value_noise(xs, 0, 9, seed=st["seed"] + 1) - .5) * 4
    if name == "near":  # 近山稜線是一叢叢樹冠
        jag = jag * .6 - np.abs(np.sin(xs / 4.3 + 3 * C.value_noise(xs, 0, 21, seed=2))) * 3.0
    return xs, y + jag * calm


def _zig(rng, a, b, n, amp):
    pts = [a]
    for i in range(1, n):
        f = i / n
        pts.append((a[0] + (b[0] - a[0]) * f + (amp if i % 2 else -amp) * rng.uniform(.3, 1.2),
                    a[1] + (b[1] - a[1]) * f + rng.uniform(-amp, amp) * .5))
    return pts + [b]


def peaks(xs, y, span=28):
    out = []
    for i in range(span, len(xs) - span):
        if y[i] == y[i - span:i + span + 1].min() and (not out or xs[i] - out[-1] > 40):
            out.append(float(xs[i]))
    return out


def _layer(kind, name, z):
    st = STYLE[name]
    rng = np.random.default_rng(st["seed"] + (0 if kind == "desktop" else 50))
    xs, ys = ridge(kind, name)
    top = lambda x: float(np.interp(x, xs, ys))

    def clipped(points, color, depth):
        out = []
        for i, (x0, y0) in enumerate(points):
            x1, y1 = points[(i + 1) % len(points)]
            n = max(1, int(math.hypot(x1 - x0, y1 - y0) / 3))
            for k in range(n):
                x, y = x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n
                out.append((x, max(y, top(x) + .6)))
        C.poly(out, color, depth)

    C.poly([(xs[0], BOTTOM), *zip(xs, ys), (xs[-1], BOTTOM)], st["base"], z)
    starts = peaks(xs, ys)
    x = rng.uniform(20, 80)
    while x < xs[-1]:
        if all(abs(x - p) > st["spur"] * .5 for p in starts):
            starts.append(x)
        x += st["spur"] * rng.uniform(.7, 1.7)
    for k, x0 in enumerate(sorted(starts)):
        y0 = top(x0)
        fall = min(rng.uniform(70, 130) * (1.35 if name == "far" else 1), BOTTOM - y0)
        lean = rng.uniform(.3, 1.0) * (1 if rng.random() < .5 else -1)
        mid = (x0 + lean * fall * .35, y0 + fall * .45)
        end = (x0 + lean * fall * .9, y0 + fall)
        crest = _zig(rng, (x0, y0), mid, 4, st["rough"]) + _zig(rng, mid, end, 4, st["rough"])[1:]
        wide = st["spur"] * rng.uniform(.35, .7)
        for side, color, dz in ((-1, st["dark"], 0), (1, st["lit"], .002)):
            w = wide if side < 0 else wide * .45
            edge = _zig(rng, (end[0] + side * w, end[1]), (x0 + side * 2, y0 + 1), 6, st["rough"])
            clipped(crest + edge, color, z - 1 - k * .01 - dz)
    # 谷底薄霧：只疊在山體上，輪廓仍不透明
    n = len(xs)
    low = np.full(n, float(BOTTOM))
    start = {"far": 448, "mid": 470, "near": 488}[name]
    high = np.maximum(np.full(n, float(start)), ys + 1)
    verts = [(x, z - 20, -y) for x, y in zip(xs, low)] + [(x, z - 20, -y) for x, y in zip(xs, high)]
    faces = [[i, i + 1, n + i + 1, n + i] for i in range(n - 1)]
    mat = C.ramp([(0, st["mist"]), (1, st["mist"])], alpha_stops=[(0, .95), (.55, .3), (1, 0.0)])
    value = [0.0] * n + list(np.clip((low - high) / (BOTTOM - start), 0, 1))
    C.obj("mist", verts, faces, mat, value)


def build(kind, name):
    C.reset()
    _layer(kind, name, 0)
    y, h = CANVAS[name]
    return C.shrink(C.render(0, y, width(kind), h, f"west-{name}-{kind}"))


def rim_strokes(kind, name):
    """稜線邊光：靠近太陽最亮最寬，遠處轉細轉淡。"""
    W = width(kind)
    xs, ys = ridge(kind, name)
    sx = SUN[kind] * W
    rng = np.random.default_rng(STYLE[name]["seed"] + 9)
    strength = {"far": 1.0, "mid": .75, "near": .55}[name]
    near = np.exp(-((xs - sx) / (W * .2)) ** 2)
    passes = (("#ff8a4c", 2.2, .28, 0), ("#ffd08a", 1.0, .8, -1))
    for color, grow, base, dz in (passes if name == "far" else passes[1:]):
        rng = np.random.default_rng(STYLE[name]["seed"] + 9)  # 兩層邊光分段一致
        x = xs[0]
        while x < xs[-1]:
            length = rng.uniform(30, 130)
            sel = (xs >= x) & (xs <= x + length)
            if sel.sum() > 3:
                g = float(near[sel].mean())
                wide = (.8 + 1.8 * g) * grow * strength
                alpha = round(min(1.0, base * (.35 + .75 * g) * strength + .08), 2)
                C.stroke(list(zip(xs[sel], ys[sel] + wide * .5)), wide, color, dz, alpha, taper=True)
            x += length + rng.uniform(0, 26) * (1 - float(np.exp(-((x - sx) / 200) ** 2)))
    # 山頭受光的小斜邊
    for p in peaks(xs, ys, 40):
        g = math.exp(-((p - sx) / (W * .25)) ** 2)
        side = -1 if p > sx else 1
        y0 = float(np.interp(p, xs, ys))
        C.stroke([(p, y0 + 1), (p + side * 8, y0 + 9), (p + side * 13, y0 + 20)], 1.8, "#ffab6a", -2,
                 round((.25 + .6 * g) * strength, 2), taper=True)


def rim(kind, name):
    C.reset()
    rim_strokes(kind, name)
    y, h = CANVAS[name]
    return C.shrink(C.render(0, y, width(kind), h, f"west-rim-{name}-{kind}"))
