"""左側遠岬：三層賽璐珞色塊。稜線決定輪廓，由稜線扇狀下切的支稜分出受光面與背光面。"""
import math

import numpy as np

import common as C

TOP, H = 380, 140
FOOT = C.HORIZON + 9  # 山腳略低於海平線，交給海面蓋住

# 由遠到近；ridge 是稜線控制點 (x, y)，x 以桌機畫布寬的比例表示
LAYERS = {
    "desktop": [
        dict(ridge=[(0, 436), (.09, 446), (.19, 444), (.25, 428), (.29, 449), (.345, 442), (.385, 466), (.42, 483), (.455, 505.5)],
             colors=("#769ec4", "#90b6d1", "#a9ced9"), seed=5, spur=62),
        dict(ridge=[(0, 424), (.055, 438), (.11, 446), (.155, 437), (.195, 424), (.215, 431), (.245, 455), (.27, 462), (.305, 482), (.335, 490), (.362, 505.5)],
             colors=("#4d7f9e", "#68a2ab", "#8dc2b4"), seed=9, spur=54),
        dict(ridge=[(0, 401), (.025, 399), (.05, 418), (.07, 414), (.1, 436), (.128, 459), (.147, 455), (.17, 474), (.2, 481), (.222, 496), (.24, 505.5)],
             colors=("#2c5d75", "#3f8a82", "#6cb67f"), seed=2, spur=46),
    ],
    "mobile": [
        dict(ridge=[(0, 446), (.1, 437), (.17, 455), (.26, 436), (.33, 458), (.4, 462), (.46, 485), (.51, 505.5)],
             colors=("#769ec4", "#90b6d1", "#a9ced9"), seed=5, spur=52),
        dict(ridge=[(0, 432), (.07, 447), (.13, 436), (.18, 431), (.23, 452), (.29, 468), (.34, 478), (.4, 505.5)],
             colors=("#4d7f9e", "#68a2ab", "#8dc2b4"), seed=9, spur=46),
        dict(ridge=[(0, 416), (.04, 415), (.09, 440), (.13, 437), (.18, 468), (.21, 476), (.26, 505.5)],
             colors=("#2c5d75", "#3f8a82", "#6cb67f"), seed=2, spur=40),
    ],
}


def ridge_line(cfg, W, xs):
    px = [p[0] * W for p in cfg["ridge"]]
    py = [p[1] for p in cfg["ridge"]]
    y = np.interp(xs, px, py)
    y = np.convolve(np.pad(y, 3, mode="edge"), np.ones(7) / 7, "valid")
    amp = np.clip((C.HORIZON - y) / 28, 0, 1)
    jag = (C.value_noise(xs, 0, 23, seed=cfg["seed"]) - .5) * 8 + (C.value_noise(xs, 0, 7, seed=cfg["seed"] + 1) - .5) * 3.2
    return y + jag * amp


def clipped(points, color, depth, ridge_at, inset=0.0):
    """畫多邊形，但超出稜線的部分壓回稜線內（邊先細分）。"""
    out = []
    for i, (x0, y0) in enumerate(points):
        x1, y1 = points[(i + 1) % len(points)]
        n = max(1, int(math.hypot(x1 - x0, y1 - y0) / 2))
        for k in range(n):
            x, y = x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n
            out.append((x, min(max(y, ridge_at(x) + inset), FOOT)))
    C.poly(out, color, depth)


def jagged(rng, a, b, steps, amp):
    """a 到 b 的鋸齒折線（含兩端）。"""
    pts = [a]
    for i in range(1, steps):
        f = i / steps
        pts.append((a[0] + (b[0] - a[0]) * f + rng.uniform(-amp, amp) + (amp if i % 2 else -amp) * .6,
                    a[1] + (b[1] - a[1]) * f + rng.uniform(-amp, amp) * .5))
    pts += [b]
    for _ in range(2):  # Chaikin 磨圓
        q = [pts[0]]
        for p0, p1 in zip(pts, pts[1:]):
            q += [(.75 * p0[0] + .25 * p1[0], .75 * p0[1] + .25 * p1[1]),
                  (.25 * p0[0] + .75 * p1[0], .25 * p0[1] + .75 * p1[1])]
        pts = q + [pts[-1]]
    return pts


def peaks_of(xs, ridge):
    """稜線上的山頭（y 是區域最小）。"""
    out = []
    for i in range(0, len(xs), 4):
        lo, hi = max(0, i - 22), min(len(xs), i + 23)
        j = lo + int(np.argmin(ridge[lo:hi]))
        if abs(j - i) < 4 and (not out or xs[j] - out[-1] > 26):
            out.append(float(xs[j]))
    return out


def faces_of(i, cfg, xs, ridge, depth):
    rng = np.random.default_rng(cfg["seed"])
    dark, mid, lit = cfg["colors"]
    top = lambda x: float(np.interp(x, xs, ridge))
    C.poly([(xs[0], FOOT), *zip(xs, np.minimum(ridge, FOOT)), (xs[-1], FOOT)], mid, depth)

    # 主脊：間距與寬度刻意不均；次脊從主脊兩側岔出
    mains, x = [], rng.uniform(4, 22)
    peaks = peaks_of(xs, ridge)
    while x < xs[-1] - 15:
        near = [p for p in peaks if abs(p - x) < cfg["spur"] * .45]
        mains.append(near[0] if near else x)
        x = mains[-1] + cfg["spur"] * rng.choice([.8, 1.25, 1.9, 2.3]) * rng.uniform(.85, 1.15)

    def spur(p0, p1, p2, width, z, shade, light, rough):
        """一條稜脊：左側背光楔形、右側受光窄面。"""
        crest = jagged(rng, p0, p1, 4, rough) + jagged(rng, p1, p2, 4, rough * 1.2)[1:]
        gx, gy = p1[0] - width * rng.uniform(.3, .55), p1[1] + (p2[1] - p0[1]) * rng.uniform(-.04, .14)
        gully = jagged(rng, (p2[0] - width, p2[1]), (gx, gy), 4, rough) + jagged(rng, (gx, gy), (p0[0] - 1.5, p0[1] + 1), 4, rough * .8)[1:]
        clipped(crest + gully, shade, z, top)
        lw = width * rng.uniform(.3, .6)
        right = (jagged(rng, (p2[0] + lw, p2[1]), (p1[0] + lw * .5, p1[1]), 4, rough)
                 + jagged(rng, (p1[0] + lw * .5, p1[1]), (p0[0] + 2, p0[1]), 3, rough * .7)[1:])
        clipped(crest + right, light, z - .001, top)
        return crest

    for k, x0 in enumerate(mains):
        y0 = top(x0) - 1
        fall = C.HORIZON + 6 - y0
        if fall < 12:
            continue
        z = depth - 2 - k * .05
        lean = rng.uniform(.15, 1.25) * (1 if rng.random() < .72 else -.6)
        p1 = (x0 + lean * fall * rng.uniform(.1, .45) + rng.uniform(-8, 8), y0 + fall * rng.uniform(.35, .6))
        p2 = (x0 + lean * fall * rng.uniform(.6, 1.05), y0 + fall)
        width = min(cfg["spur"] * rng.uniform(.6, 1.35), fall * 1.0)
        crest = spur((x0, y0), p1, p2, width, z, dark, lit, 2.6)
        side = 1 if rng.random() < .5 else -1
        for f in sorted(rng.choice([.18, .3, .45, .58, .7], int(rng.integers(2, 4)), replace=False)):
            bx, by = crest[int(f * (len(crest) - 1))]
            side = -side
            length = fall * (1 - f) * rng.uniform(.55, .95)
            tip = (bx + side * length * rng.uniform(.55, 1.25), by + length)
            mid_pt = ((bx + tip[0]) / 2 + rng.uniform(-3, 3), by + length * rng.uniform(.35, .6))
            # 岔在背光面的次脊只帶中間調，岔在受光面的壓出暗溝
            spur((bx, by), mid_pt, tip, min(width * rng.uniform(.22, .4), length * .6), z - .01 - f * .001,
                 mid if side < 0 else dark, mid if side < 0 else lit, 1.6)
    # 主脊之間由稜線下切的短溝
    for gx in (np.array(mains[:-1]) + np.array(mains[1:])) / 2:
        room = C.HORIZON - top(gx)
        if room > 22 and rng.random() < .75:
            length, wide = room * rng.uniform(.25, .55), rng.uniform(7, 16)
            skew = rng.uniform(-.2, .9)
            clipped([(gx - wide * .4, top(gx - wide * .4)), (gx + wide * .2, top(gx) + length * .4),
                     (gx + length * skew, top(gx) + length), (gx - wide * .5, top(gx) + length * .55),
                     (gx - wide, top(gx - wide) + 2)], dark, depth - 3, top)
    # 林冠：成簇的圓弧樹叢，下緣一抹暗影
    if i:
        for _ in range(int(len(xs) * (.035 if i == 2 else .018))):
            x = rng.uniform(0, xs[-1])
            room = C.HORIZON - 14 - top(x)
            if room < 6:
                continue
            y = top(x) + rng.uniform(4, room)
            tone = lit if rng.random() < .4 else mid
            blobs = [(x + rng.uniform(-6, 6), y + rng.uniform(-2, 2), rng.uniform(2, 3.8) * (1 if i == 2 else .7)) for _ in range(4)]
            z = depth - 5 - rng.random()
            for bx, by, r in blobs:
                C.poly(C.ellipse(bx + .5, by + 1.6, r, r * .8, 10), dark, z + .002)
            for bx, by, r in blobs:
                C.poly(C.ellipse(bx, by, r, r * .75, 10), tone, z)
        x = 2.0
        while x < xs[-1] - 8:  # 稜線上的樹冠起伏
            r = rng.uniform(2, 4.2) if i == 2 else rng.uniform(1.4, 2.8)
            if top(x) < C.HORIZON - 8:
                C.poly(C.ellipse(x, top(x) + r * .55, r, r, 10), mid if rng.random() < .6 else lit, depth - 6)
            x += r * rng.uniform(1.0, 2.2)


def haze(xs, ridge, depth, strength):
    """山腳的水氣：由下往上漸淡。"""
    xx = xs[::3]
    low = np.full(len(xx), C.HORIZON + 4.0)
    high = np.clip(np.interp(xx, xs, ridge) + 3, C.HORIZON - 26, C.HORIZON)
    n = len(xx)
    verts = [(x, depth, -y) for x, y in zip(xx, low)] + [(x, depth, -y) for x, y in zip(xx, high)]
    faces = [[k, k + 1, n + k + 1, n + k] for k in range(n - 1)]
    mat = C.ramp([(0, "#cfe8f4"), (1, "#cfe8f4")], alpha_stops=[(0, strength), (1, 0.0)])
    C.obj("haze", verts, faces, mat, [0] * n + [1] * n)


def build(kind):
    W = 1920 if kind == "desktop" else 780
    C.reset()
    for i, cfg in enumerate(LAYERS[kind]):
        end = cfg["ridge"][-1][0] * W
        xs = np.linspace(-4, end, int(end + 4) + 1)
        ridge = ridge_line(cfg, W, xs)
        depth = -i * 300
        faces_of(i, cfg, xs, ridge, depth)
        if i < 2:
            haze(xs, ridge, depth - 50, (.5, .36)[i])
        shore_detail(i, cfg, xs, ridge, depth - 100)
    return C.shrink(C.render(0, TOP, W, H, "headland-" + kind))


def shore_detail(i, cfg, xs, ridge, depth):
    """山腳的海蝕崖與白浪線。"""
    rng = np.random.default_rng(cfg["seed"] + 40)
    end = xs[-1]
    rock, shade = [("#b1c9d8", "#93b2cc"), ("#a6bdc0", "#6f93a8"), ("#cfc3a6", "#7d8791")][i]
    base = C.HORIZON + 1
    amp = [4, 6.5, 11][i]
    tall = np.clip((C.value_noise(xs, 0, 46, seed=cfg["seed"] + 20) - .32) * 2.4, 0, 1) * amp
    tall *= .7 + .6 * C.value_noise(xs, 0, 9, seed=cfg["seed"] + 21)
    tall = np.minimum(tall, np.clip(C.HORIZON - ridge - 5, 0, None))
    C.poly([(xs[0], base), *zip(xs[::3], base - tall[::3]), (xs[-1], base)], rock, depth)
    x = rng.uniform(0, 8)
    while x < end - 6:  # 崖面裂溝
        h = float(np.interp(x, xs, tall))
        if h > 2.5:
            w = rng.uniform(2.5, 7)
            C.poly([(x, base - h + .5), (x + w * .35, base - h * .5), (x + w, base), (x - w * .6, base), (x - 1, base - h * .7)], shade, depth - 1)
        x += rng.uniform(7, 18)
    x = 2.0
    while x < end + 2:
        w = rng.uniform(10, 46)
        th = rng.uniform(.6, 1.0 + i * .45)
        C.stroke([(x, 504.4), (x + w * .3, 504 - th * .7), (x + w * .6, 504.2), (x + w, 504.6)],
                 th * 2, ["#d3ecf6", "#e2f5fb", "#f6fdff"][i], depth - 5, taper=True)
        x += w + rng.uniform(1, 22 - i * 6)
