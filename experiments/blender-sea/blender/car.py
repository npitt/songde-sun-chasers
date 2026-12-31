"""深藍七人座休旅車（朝右、無輪）與旋轉用輪子。座標：x 向右、z 向上，地面 z=0。"""
import math

import common as C

WHEELS = (64.0, 236.0)
R = 29.0       # 輪胎半徑
ARCH = 33.5    # 輪拱半徑


def P(points):
    return [(x, -z) for x, z in points]


def curve(pts, n=8):
    """Catmull-Rom 曲線；重複的點形成尖角。"""
    out = []
    for i in range(len(pts) - 1):
        p0, p1, p2, p3 = pts[max(i - 1, 0)], pts[i], pts[i + 1], pts[min(i + 2, len(pts) - 1)]
        if p1 == p2:
            continue
        for k in range(n):
            t = k / n
            out.append(tuple(.5 * (2 * p1[j] + (p2[j] - p0[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t * t
                                   + (3 * p1[j] - p0[j] - 3 * p2[j] + p3[j]) * t ** 3) for j in range(2)))
    out.append(pts[-1])
    return out


def poly(pts, color, d, alpha=1.0):
    C.poly(P(pts), color, d, alpha)


def line(pts, w, color, d, alpha=1.0, taper=False):
    C.stroke(P(pts), w, color, d, alpha, taper)


def arc(cx, cz, r, a0, a1, n=28):
    return [(cx + r * math.cos(a0 + (a1 - a0) * i / n), cz + r * math.sin(a0 + (a1 - a0) * i / n)) for i in range(n + 1)]


def outline():
    a = math.asin((R - 21) / ARCH)  # 輪拱與車底的交角
    top = curve([(9, 24), (3.5, 34), (3, 56), (5, 70), (8, 82), (8, 82), (19, 109), (30, 117.5), (62, 122),
                 (118, 124.5), (163, 122), (186, 116), (186, 116), (227, 82), (227, 82), (252, 77.5),
                 (278, 71), (292, 64), (297, 52), (298, 40), (297, 29), (291, 22), (291, 22)])
    rear, front = WHEELS
    under = [(front + ARCH * math.cos(a), 21)]
    under += arc(front, R, ARCH, -a, math.pi + a)
    under += [(front - ARCH * math.cos(a), 21), (rear + ARCH * math.cos(a), 21)]
    under += arc(rear, R, ARCH, -a, math.pi + a)
    under += [(rear - ARCH * math.cos(a), 21)]
    return top + under


def body():
    C.reset()
    shell = outline()
    rear, front = WHEELS
    line(shell + [shell[0]], 2.2, "#6f95c9", 8)          # 淺色外緣，深色路面上才看得清楚
    poly(shell, "#1b2f63", 0)
    # 腰線以上的受光肩部
    poly(curve([(3.5, 58), (60, 71), (150, 74), (227, 77), (275, 70), (296, 55)]) +
         curve([(292, 64), (278, 71), (252, 77.5), (227, 82), (120, 82), (8, 82), (8, 82), (5, 70), (3.5, 58)]), "#243d78", -1)
    line(curve([(5, 66), (60, 74), (150, 76.5), (228, 78), (278, 68)]), 1.4, "#3d5c9a", -3, taper=True)   # 腰線
    # 下半部暗面與水藍色反射
    poly(curve([(3.5, 40), (80, 45), (170, 44), (298, 41)]) + [(297, 29), (291, 22), (270, 21), (20, 21), (9, 24), (3.5, 34)], "#101d42", -1)
    poly(curve([(18, 48), (90, 54), (160, 52), (240, 56), (292, 50)]) +
         curve([(292, 47), (220, 49.5), (150, 45.5), (80, 47.5), (18, 45)]), "#2b5089", -2)
    # 下擾流與輪拱飾板
    poly([(96, 21), (202, 21), (205, 30), (93, 30)], "#0b1330", -4)
    line([(96, 30), (202, 30)], 1.2, "#3f5d92", -5)
    for cx in WHEELS:
        a = math.asin((R - 21) / ARCH)
        poly(arc(cx, R, ARCH + .3, -a, math.pi + a), "#0b1124", -5.5)     # 輪拱內側（蓋掉車側色帶）
        poly(arc(cx, R, ARCH - 6, -.1, math.pi + .1), "#1a2440", -5.7)
        outer = arc(cx, R, ARCH + 6.5, -a * .2, math.pi + a * .2)
        inner = arc(cx, R, ARCH - .2, -a, math.pi + a)
        poly(outer + inner[::-1], "#0b1330", -6)
        line(arc(cx, R, ARCH + 6.5, .25, 2.2), 1.1, "#3a5282", -7, taper=True)
    # 車窗帶
    glass = curve([(19, 83), (19, 83), (28, 106), (38, 113.5), (62, 116.5), (118, 119), (160, 117), (182, 112),
                   (182, 112), (219, 84.5), (219, 84.5), (120, 82.5), (19, 83)], 6)
    line(glass, 2.8, "#4a6699", -8)
    poly(glass, "#132448", -9)
    for x0, x1 in [(34, 52), (92, 116), (140, 160), (192, 198)]:
        top = lambda x: min(117, 117 - max(0, x - 178) * .74)
        if x0 < 190:
            poly([(x0, 84), (x1, 84), (x1 + 20, top(x1 + 20) - .5), (x0 + 20, top(x0 + 20) - .5)], "#1c3360", -10)
        else:
            poly([(x0, 84), (x1, 84), (x1 + 2, 90), (x0 + 6, 97)], "#1c3360", -10)
    poly([(19, 83), (219, 84), (210, 90), (25, 89)], "#213a68", -10.5, .7)
    for xb, xt, w in [(68, 74, 6.5), (126, 128, 7), (178, 170, 3)]:   # 窗柱
        poly([(xb, 82), (xb + w, 82), (xt + w, 119), (xt, 119)], "#0e1831", -11)
    # 車頂架
    for x in (48, 104, 160):
        poly([(x, 122), (x + 7, 122), (x + 6, 127.5), (x + 1, 127.5)], "#1b2a4c", -3)
    line(curve([(38, 125), (50, 128), (110, 130), (164, 127), (174, 122)]), 2.6, "#64799f", -13)
    # 門縫、門把、油箱蓋
    for pts in ([(129, 82), (128, 30)], curve([(191, 82), (195, 58), (193, 30)]),
                curve([(71, 82), (76, 70), (100, 52), (101, 30)])):
        line(pts, 1.1, "#0f2256", -14)
    for x in (108, 171):
        poly([(x, 66), (x + 14, 66.5), (x + 14, 70), (x + 1, 70)], "#8ea5c9", -15)
        line([(x, 65), (x + 14, 65.5)], 1.3, "#0f2256", -16)
    line(arc(36, 62, 5, 0, 2 * math.pi), .9, "#0f2256", -14)
    # 後照鏡
    poly(curve([(212, 80), (214, 90), (226, 91), (231, 84), (228, 79), (212, 80)], 5), "#223a76", -18)
    poly([(214, 79), (222, 79), (220, 75), (215, 76)], "#10193a", -17)
    # 頭燈
    lamp = curve([(271, 66), (284, 66.5), (294, 60), (295.5, 54), (284, 55), (271, 66)], 5)
    line(lamp, 2.0, "#6f8fbd", -20)
    poly(lamp, "#e6e3c4", -21)
    # 尾燈
    tail = curve([(4.5, 62), (4.5, 62), (6.5, 80), (14, 81), (15, 64), (4.5, 62)], 5)
    poly(tail, "#e8364a", -20)
    line([(8, 77), (11, 67)], 2.0, "#f07a80", -21)
    # 前後保桿、水箱罩、霧燈
    poly([(286, 45), (298, 44), (297.5, 37), (287, 36)], "#111a34", -20)
    line([(288, 41), (297, 40.5)], 1.1, "#4a6595", -21)
    poly([(268, 22), (290, 22), (297, 30), (272, 31)], "#141d38", -20)
    poly(arc(284, 27.5, 2.6, 0, 2 * math.pi, 20)[:-1], "#8fb4e0", -21)
    poly(arc(284, 27.5, 1.8, 0, 2 * math.pi, 20)[:-1], "#eef4fa", -22)
    poly([(3.5, 36), (24, 33), (26, 22), (10, 24)], "#141d38", -20)
    poly([(4, 40), (10, 40), (10, 43.5), (3.8, 43.5)], "#ff6a5c", -21)
    global _box
    img = C.shrink(C.render(0, -134, 300, 134, "car-body"))
    box = img.getchannel("A").point(lambda a: 255 if a > 6 else 0).getbbox()
    box = (0, box[1], 300, box[3])
    img = img.crop(box)
    _box = box
    w, h = img.size
    top = 134 - box[1]  # 裁切後上緣的高度 z
    geo = {
        "wheel_centers_pct": [{"name": n, "x": round(cx / w * 100, 3), "y": round((top - R) / h * 100, 3)}
                              for n, cx in zip(("rear", "front"), WHEELS)],
        "wheel_diameter_pct_of_body_width": round(2 * R / w * 100, 3),
        "ground_y_pct": round(top / h * 100, 3),
        "note": "百分比皆相對 car-body.webp（x 對寬、y 對高）；car-wheel.webp 邊長＝輪子直徑，置中疊在輪心上",
    }
    return img, geo


_box = None


def gloss(sunrise=False):
    """車身主高光（與 car-body 同尺寸同位置的透明層）；日出版是車頭與右側上緣的暖色邊光。"""
    if _box is None:
        body()
    C.reset()
    roof = curve([(24, 111), (40, 119.5), (118, 123), (163, 120.5), (186, 114.5), (224, 83)])
    hood = curve([(230, 80.5), (256, 76), (279, 69.5), (291, 62.5)])
    waist = curve([(5, 66), (60, 74), (150, 76.5), (228, 78), (278, 68)])
    mirror = curve([(215, 89), (225, 90), (230, 85)])
    if not sunrise:
        col = "#cfe6ff"
        line(roof, 1.7, col, -1, .75, taper=True)
        line(hood, 2.0, col, -2, .8, taper=True)
        line(waist, 1.6, col, -3, .65, taper=True)
        line(mirror, 1.5, col, -4, .75)
        line(curve([(100, 58.5), (135, 59), (170, 57)]), 1.6, col, -5, .5, taper=True)
        line(curve([(148, 130), (164, 127), (174, 122)]), 1.4, col, -6, .7, taper=True)
        for x0, w, a in [(40, 7, .16), (100, 11, .2), (146, 8, .18)]:  # 窗面斜光
            poly([(x0, 86), (x0 + w, 86), (x0 + w + 17, 113), (x0 + 17, 113)], col, -7, a)
        poly([(283, 63), (291, 60), (293, 56.5), (285, 57.5)], "#ffffff", -8, .9)
    else:
        warm, hot = "#ffb47a", "#ffe2b0"
        nose = curve([(227, 82), (252, 77.5), (278, 71), (292, 64), (297, 52), (298, 40), (297, 29), (291, 22)])
        screen = curve([(163, 122), (186, 116), (227, 82)])
        for pts, w, a in [(nose, 7, .35), (screen, 6, .35), (roof[len(roof) // 2:], 4, .3)]:  # 外圈柔光
            line(pts, w, warm, -1, a, taper=True)
        line(nose, 2.6, hot, -2, 1)
        line(screen, 2.4, hot, -2.1, 1, taper=True)
        line(curve([(62, 122), (118, 124.5), (163, 122)]), 1.6, warm, -3, .9, taper=True)
        line(hood, 2.2, hot, -4, .9, taper=True)
        line(curve([(150, 76.5), (228, 78), (278, 68)]), 1.6, warm, -5, .85, taper=True)
        line(mirror, 2.0, hot, -6, 1)
        line(curve([(192, 82), (196, 60), (194, 34)]), 1.4, warm, -7, .7, taper=True)
        for cx in WHEELS:
            line(arc(cx, R, ARCH + 6, .15, 1.25), 1.8, warm, -8, .85, taper=True)
        poly([(192, 86), (207, 86), (200, 108), (190, 113)], warm, -9, .35)
        poly([(283, 64), (292, 60), (294, 55), (284, 56)], hot, -10, .9)
    img = C.shrink(C.render(0, -134, 300, 134, "car-gloss" + ("-sunrise" if sunrise else "")))
    return img.crop(_box)


def wheel():
    """明暗以同心圓為主，旋轉時不偏一側。"""
    C.reset()
    disc = lambda r, col, d: poly(arc(0, 0, r, 0, 2 * math.pi, 72)[:-1], col, d)
    ring = lambda r, w, col, d: line(arc(0, 0, r, 0, 2 * math.pi, 72), w, col, d)
    disc(R, "#121829", 0)
    ring(R - 3, 1.5, "#2c3853", -1)
    for i in range(14):   # 胎壁刻紋
        a = 2 * math.pi * i / 14
        line(arc(0, 0, R - 5.6, a, a + .2, 4), 1.6, "#2a3552", -1.5)
    disc(21.5, "#8696b4", -2)
    disc(19.3, "#5a6c8e", -3)
    disc(17.8, "#1b2642", -4)
    ring(13.5, 3, "#34456a", -4.5)
    for i in range(5):    # 五組雙輻
        a = math.pi / 2 + 2 * math.pi * i / 5
        for s in (-1, 1):
            p = lambda r, q: (r * math.cos(a + q), r * math.sin(a + q))
            poly([p(4, s * .5), p(19, s * .24), p(19, s * .07), p(4, s * .12)], "#8e9ebc", -5)
            line([p(5, s * .46), p(18.5, s * .23)], .8, "#a9b8d2", -6)
    disc(6.4, "#8393b2", -7)
    disc(4.2, "#4a5b7f", -8)
    disc(2, "#a3b2cc", -9)
    for i in range(5):
        a = math.pi / 2 + math.pi / 5 + 2 * math.pi * i / 5
        poly(arc(5.3 * math.cos(a), 5.3 * math.sin(a), 1, 0, 2 * math.pi, 10)[:-1], "#33436a", -10)
    ring(20.4, .8, "#6c7d9e", -11)
    side = int(2 * R)
    return C.shrink(C.render(-R, -R, side, side, "car-wheel"))
