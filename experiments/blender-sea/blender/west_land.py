"""稻田、鐵道與路面。透視消失點在太陽正下方。"""
import math

import numpy as np
from PIL import Image

import common as C
import shore
from water import lens
from west_mountains import SUN, width

FIELD_Y, FIELD_H = 498, 162     # 上緣 10px 是遠處樹帶的起伏，508 以下不透明
RAIL_Y, RAIL_H = 520, 140
RAIL_GROUND = 628          # 火車車輪接地
ROAD_Y, ROAD_H = 640, 80
VP_Y = 486.0
ROWS = [508, 512.5, 518.5, 527, 539, 555, 577, 607, 660]


def _cells(kind):
    """田塊：相鄰兩條橫田埂與兩條透視縱埂圍成的梯形。回傳 (cells, 消失點 x)。"""
    W = width(kind)
    vx = SUN[kind] * W
    rng = np.random.default_rng(61 if kind == "desktop" else 62)
    cells = []
    for i, (y0, y1) in enumerate(zip(ROWS, ROWS[1:])):
        depth = (y1 - VP_Y) / (660 - VP_Y)
        # 以底邊座標切分，往上收向消失點
        x = -rng.uniform(0, 200)
        k0 = (y0 - VP_Y) / (y1 - VP_Y)
        left = vx + (-vx - 300) / k0
        right = vx + (W - vx + 300) / k0
        x = left
        while x < right:
            w = (90 + 420 * depth) * rng.uniform(.7, 1.5)
            a, b = x, x + w
            cells.append((i, [(vx + (a - vx) * k0, y0), (vx + (b - vx) * k0, y0), (b, y1), (a, y1)], rng.random(), rng.random()))
            x = b
    return cells, vx


def _inside(quad, y):
    (a0, y0), (b0, _), (b1, y1), (a1, _) = quad
    t = (y - y0) / (y1 - y0)
    return a0 + (a1 - a0) * t, b0 + (b1 - b0) * t


def fields(kind):
    W = width(kind)
    C.reset()
    rng = np.random.default_rng(64)
    cells, vx = _cells(kind)
    C.poly([(-5, 508), (W + 5, 508), (W + 5, 664), (-5, 664)], "#a8746a", 30)
    # 橄欖金與紫褐交錯，越近越深
    tones = {3: ["#a07a4c", "#8a5f55", "#b28a4e"], 4: ["#8d7340", "#72505a", "#9c7c3f"], 5: ["#77653a", "#5d4152", "#866c37"],
             6: ["#655736", "#4c3649", "#705c33"], 7: ["#54492f", "#402e40", "#5e4d2d"]}
    # 遠處併成大色帶（不分田塊）
    x = np.linspace(-5, W + 5, 140)
    for k, (y, col) in enumerate([(511, "#bd8876"), (515.5, "#a9776a"), (521, "#b98a62"), (526.5, "#95695f")]):
        wave = y + 2.2 * np.sin(x / W * 2 * math.pi * (3 + k) + k * 2.1)
        C.poly([*zip(x, wave), (W + 5, 542), (-5, 542)], col, 25 - k)
    for i, quad, kindness, tone in cells:
        if i < 3:
            continue
        y0, y1 = quad[0][1], quad[2][1]
        h = y1 - y0
        cx = sum(p[0] for p in quad) / 4
        glow = math.exp(-((cx - vx) / (W * .13)) ** 2)     # 太陽正下方
        wet = i <= 6 and (kindness < .2 + .75 * glow or (i <= 5 and abs(cx - vx) < W * .08))
        z = 15 - i
        if wet:
            base = "#ffd9a0" if glow > .7 else ("#f8b27c" if glow > .25 else ["#e8948a", "#d4848f", "#b9748d"][int(tone * 3)])
            C.poly(quad, base, z)
            C.poly([quad[0], quad[1], ((quad[1][0] + quad[2][0]) / 2, y0 + h * .28), ((quad[0][0] + quad[3][0]) / 2, y0 + h * .28)],
                   "#e59582" if glow > .25 else "#946088", z - .1)
            for _ in range(int(1 + i // 2)):
                y = rng.uniform(y0 + h * .3, y1 - 1)
                a, b = _inside(quad, y)
                L = (b - a) * rng.uniform(.15, .45)
                lens(W, rng.uniform(a + L / 2, b - L / 2), y, L, .5 + h * .03, "#fff0c0" if glow > .25 else "#ffc8a0", z - .2, .9)
        else:
            C.poly(quad, tones[i][int(tone * 3)], z)
        gap = 5 + (y1 - VP_Y) * .2
        a1, b1 = _inside(quad, y1)
        a0, _ = _inside(quad, y0)
        x_ = a1 + gap * .7
        k0 = (y0 - VP_Y) / (y1 - VP_Y)
        while x_ < b1 - gap * .4:
            xt = vx + (x_ - vx) * k0
            if i >= 4 and max(x_, xt) > -20 and min(x_, xt) < W + 20:
                if wet:  # 水田：一叢叢新秧
                    n = max(2, int(h / 9))
                    for k in range(n):
                        t = (k + .6) / n
                        px, py = xt + (x_ - xt) * t, y0 + h * t
                        s = .6 + (py - VP_Y) * .022
                        C.poly([(px - s, py), (px - s * .5, py - s * 1.1), (px, py - s * .2), (px + s * .5, py - s * 1.3), (px + s, py)],
                               "#6e5044", z - .5)
                else:
                    w = .25 + h * .032
                    col = "#c49a50" if tone < .67 else "#8d6a4c"
                    C.poly([(xt - w * k0, y0 + .8), (xt + w * k0, y0 + .8), (x_ + w, y1 - .8), (x_ - w, y1 - .8)], col, z - .5, .7)
            x_ += gap
    # 田埂：只留中近景幾條
    for y in ROWS[4:-1]:
        t = .5 + (y - VP_Y) * .018
        C.poly([(-5, y - t), (W + 5, y - t), (W + 5, y + t * .3), (-5, y + t * .3)], "#a98552", 2)
        C.poly([(-5, y + t * .3), (W + 5, y + t * .3), (W + 5, y + t), (-5, y + t)], "#453044", 1.9)
    for i, quad, _, _ in cells:
        if i < 3:
            continue
        a, b = quad[0], quad[3]
        w = .4 + (b[1] - VP_Y) * .012
        C.poly([(a[0] - w * .5, a[1]), (a[0] + w * .5, a[1]), (b[0] + w, b[1]), (b[0] - w, b[1])], "#8a6648", 1.5)
    # 山腳薄霧：由上往下漸淡
    xx = np.array([-5.0, W + 5.0])
    ys = np.linspace(508, 546, 20)
    C.grid(xx, ys, -1, np.repeat(((ys - 508) / 38).clip(0, 1)[:, None], 2, 1),
           C.ramp([(0, "#745681"), (.4, "#c08688"), (1, "#e0a088")], alpha_stops=[(0, .95), (.4, .5), (1, 0.0)]))
    # 遠處樹帶：蓋掉田與山腳的直線交界
    x_ = -6.0
    while x_ < W + 6:
        r = rng.uniform(2.5, 6.5) * (.45 if abs(x_ - vx) < W * .1 else 1)
        C.poly(C.ellipse(x_, 509.5, r * 1.5, r, 12), "#5a4470" if rng.random() < .6 else "#66497a", -2)
        x_ += r * rng.uniform(1.0, 2.4)
    # 樹叢與小農舍
    def bush(x, y, r):
        for _ in range(7):
            dx, dy, rr = rng.uniform(-r, r) * 1.3, rng.uniform(-r * .5, 0), r * rng.uniform(.45, .8)
            C.poly(C.ellipse(x + dx, y + dy - rr * .6, rr, rr, 12), "#3b2a3e", -3)
            C.poly(C.ellipse(x + dx + rr * .2, y + dy - rr * .9, rr * .55, rr * .45, 10), "#57404a", -3.1)

    def house(x, y, s):
        C.poly([(x - 14 * s, y), (x - 14 * s, y - 11 * s), (x + 14 * s, y - 11 * s), (x + 14 * s, y)], "#3a3148", -4)
        C.poly([(x - 18 * s, y - 10 * s), (x - 7 * s, y - 20 * s), (x + 11 * s, y - 20 * s), (x + 18 * s, y - 10 * s)], "#5b3550", -4.1)
        C.stroke([(x - 7 * s, y - 20 * s), (x + 11 * s, y - 20 * s)], 1.2, "#e98a62", -4.3)
        for dx in (-8, 5):
            C.poly([(x + dx * s, y - 8 * s), (x + (dx + 5) * s, y - 8 * s), (x + (dx + 5) * s, y - 3 * s), (x + dx * s, y - 3 * s)], "#ffd27a", -4.2)

    for frac, y, s in ([(.13, 539, 1.0), (.47, 527, .75), (.91, 555, 1.2)] if kind == "desktop" else [(.16, 541, 1.0), (.62, 527, .7)]):
        bush(frac * W - 22 * s, y, 9 * s)
        house(frac * W, y, s)
        bush(frac * W + 25 * s, y, 7 * s)
    x = rng.uniform(20, 90)
    while x < W:
        i = int(rng.integers(2, 6))
        if abs(x - vx) > 90:
            bush(x, ROWS[i], 2.5 + i * 1.3)
        x += rng.uniform(70, 200)
    img = C.render(0, FIELD_Y, W, FIELD_H, f"west-fields-{kind}")
    return C.shrink(img)


def rail(kind):
    W = width(kind)
    C.reset()
    rng = np.random.default_rng(71)
    g = RAIL_GROUND

    def band(y0, y1, color, depth):
        C.poly([(-5, y0), (W + 5, y0), (W + 5, y1), (-5, y1)], color, depth)

    band(g - 1, g + 5, "#6d5560", 0)          # 碎石道床頂
    band(g + 5, 662, "#43394e", 0)            # 路堤斜面
    band(g + 5, g + 7, "#8b6468", -1)
    x = 0.0
    while x < W:                              # 枕木
        C.poly([(x, g + 1), (x + 5, g + 1), (x + 5.5, g + 5), (x - .5, g + 5)], "#2f2838", -2)
        x += 11
    for y, col in ((g - 3.5, "#c98a70"), (g + .5, "#ffc184")):  # 兩條鋼軌
        band(y, y + 1.6, col, -3)
        band(y + 1.6, y + 3, "#2b2436", -3)
    for _ in range(int(W / 8)):               # 碎石顆粒
        x, y, r = rng.uniform(0, W), rng.uniform(g + 6, g + 18), rng.uniform(.8, 1.8)
        C.poly([(x - r, y), (x, y - r), (x + r, y), (x, y + r * .7)], "#75586a" if rng.random() < .5 else "#2f2940", -4)
    # 電桿與電線（最高到 y 524）
    step, x0 = (300, 120) if kind == "desktop" else (250, 70)
    xs = np.arange(x0 - step, W + step, step)
    for x in xs:
        C.poly([(x - 1.4, g - 4), (x - .9, 526), (x + .9, 526), (x + 1.4, g - 4)], "#2a2238", 5)
        C.poly([(x - 10, 531), (x + 10, 531), (x + 10, 533), (x - 10, 533)], "#2a2238", 5)
        C.stroke([(x + 1.3, 527), (x + 1.6, g - 6)], .8, "#e99668", 4.5)
    for a, b in zip(xs, xs[1:]):
        for off, dy in ((-9, 531), (9, 531)):
            pts = [(a + off + (b - a) * t, dy + 9 * 4 * t * (1 - t)) for t in np.linspace(0, 1, 24)]
            C.stroke(pts, .7, "#3a2f48", 6, .7)
    return C.shrink(C.render(0, RAIL_Y, W, RAIL_H, f"west-rail-{kind}"))


def road(kind):
    """路面直接取海邊 shore 的 y≥658，再加田側草邊與矮護欄。"""
    W = width(kind)
    base = shore.build(kind).crop((0, 658 - shore.TOP, W, 720 - shore.TOP))
    C.reset()
    rng = np.random.default_rng(83)
    C.poly([(-5, 651), (W + 5, 651), (W + 5, 658.6), (-5, 658.6)], "#283a3c", 2)
    x = -3.0
    while x < W:                              # 草叢
        h = rng.uniform(3, 9)
        C.poly([(x - 4, 653), (x - 2, 653 - h * .7), (x - 1, 651.5), (x + 1, 653 - h), (x + 2.5, 651.5), (x + 4.5, 653 - h * .6), (x + 6, 653)],
               "#2f4a3e" if rng.random() < .7 else "#6b6a3e", 1)
        x += rng.uniform(5, 10)
    x = 24.0
    while x < W:                              # 矮護欄
        C.poly([(x, 646), (x + 4, 646), (x + 4, 658), (x, 658)], "#8a7f98", -1)
        x += 64
    C.poly([(-5, 647), (W + 5, 647), (W + 5, 651.5), (-5, 651.5)], "#a596a8", -2)
    C.poly([(-5, 647), (W + 5, 647), (W + 5, 648.3), (-5, 648.3)], "#ffc99a", -3)
    edge = C.shrink(C.render(0, ROAD_Y, W, 20, f"west-road-{kind}"))
    out = Image.new("RGBA", (W, ROAD_H))
    out.paste(base, (0, 658 - ROAD_Y))
    out.alpha_composite(edge)
    return out


def field_rim(kind):
    """田埂與水面朝西的亮邊（併入 rim 圖層）。"""
    W = width(kind)
    C.reset()
    rng = np.random.default_rng(91)
    vx = SUN[kind] * W
    for y in ROWS[4:-2]:
        t = .5 + (y - VP_Y) * .014
        x = 0.0
        while x < W:
            L = rng.uniform(40, 160)
            g = math.exp(-((x + L / 2 - vx) / (W * .2)) ** 2)
            if rng.random() < .85 * g:
                C.stroke([(x, y - t * 1.3), (x + L / 2, y - t * 1.3), (x + L, y - t * 1.3)], t, "#ffc07a", 0, round(.2 + .7 * g, 2), taper=True)
            x += L + rng.uniform(5, 60)
    return C.shrink(C.render(0, FIELD_Y, W, FIELD_H, f"west-rim-fields-{kind}"))
