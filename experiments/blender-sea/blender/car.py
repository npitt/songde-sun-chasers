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
    line(shell + [shell[0]], 2.4, "#b9ddff", 8)          # 淺色外緣，深色路面上才看得清楚
    poly(shell, "#1b2f63", 0)
    # 腰線以上的受光肩部
    poly(curve([(3.5, 58), (60, 71), (150, 74), (227, 77), (275, 70), (296, 55)]) +
         curve([(292, 64), (278, 71), (252, 77.5), (227, 82), (120, 82), (8, 82), (8, 82), (5, 70), (3.5, 58)]), "#294687", -1)
    line(curve([(230, 80.5), (256, 76), (279, 69.5), (291, 62.5)]), 2.2, "#a9d8ff", -3, taper=True)
    line(curve([(5, 66), (60, 74), (150, 76.5), (228, 78), (278, 68)]), 1.9, "#bfe6ff", -3, taper=True)   # 腰線亮邊
    # 下半部暗面與水藍色反射
    poly(curve([(3.5, 40), (80, 45), (170, 44), (298, 41)]) + [(297, 29), (291, 22), (270, 21), (20, 21), (9, 24), (3.5, 34)], "#101d42", -1)
    poly(curve([(18, 48), (90, 54), (160, 52), (240, 56), (292, 50)]) +
         curve([(292, 47), (220, 49.5), (150, 45.5), (80, 47.5), (18, 45)]), "#4a8fc8", -2)
    line(curve([(100, 58.5), (135, 59), (170, 57)]), 1.6, "#7cc8ee", -3, taper=True)
    # 下擾流與輪拱飾板
    poly([(96, 21), (202, 21), (205, 30), (93, 30)], "#0b1330", -4)
    line([(96, 30), (202, 30)], 1.3, "#8fb4e0", -5)
    for cx in WHEELS:
        a = math.asin((R - 21) / ARCH)
        poly(arc(cx, R, ARCH + .3, -a, math.pi + a), "#0b1124", -5.5)     # 輪拱內側（蓋掉車側色帶）
        poly(arc(cx, R, ARCH - 6, -.1, math.pi + .1), "#1a2440", -5.7)
        outer = arc(cx, R, ARCH + 6.5, -a * .2, math.pi + a * .2)
        inner = arc(cx, R, ARCH - .2, -a, math.pi + a)
        poly(outer + inner[::-1], "#0b1330", -6)
        line(arc(cx, R, ARCH + 6.5, .25, 2.2), 1.2, "#54739f", -7, taper=True)
    # 車窗帶
    glass = curve([(19, 83), (19, 83), (28, 106), (38, 113.5), (62, 116.5), (118, 119), (160, 117), (182, 112),
                   (182, 112), (219, 84.5), (219, 84.5), (120, 82.5), (19, 83)], 6)
    line(glass, 3.6, "#c4dcf4", -8)
    poly(glass, "#0c1c38", -9)
    for x0, x1, col, al in [(34, 52, "#4d8cc4", 1), (57, 62, "#4d8cc4", 1), (92, 116, "#3c74ad", 1),
                            (140, 160, "#4d8cc4", 1), (166, 171, "#9fd4f4", 1), (192, 200, "#4d8cc4", 1)]:
        top = lambda x: min(117, 117 - max(0, x - 178) * .74)
        pts = [(x0, 84), (x1, 84), (x1 + 20, top(x1 + 20) - .5), (x0 + 20, top(x0 + 20) - .5)]
        if x0 < 190:
            poly(pts, col, -10, al)
        else:
            poly([(x0, 84), (x1, 84), (x1 + 2, 90), (x0 + 6, 97)], col, -10)
    poly([(19, 83), (219, 84), (210, 90), (25, 89)], "#2b5a8c", -10.5, .7)
    for xb, xt, w in [(68, 74, 6.5), (126, 128, 7), (178, 170, 3)]:   # 窗柱
        poly([(xb, 82), (xb + w, 82), (xt + w, 119), (xt, 119)], "#0e1831", -11)
    line(curve([(24, 111), (40, 119.5), (118, 123), (163, 120.5), (186, 114.5), (224, 83)]), 1.8, "#8cc4f6", -12, taper=True)  # 車頂亮邊
    # 車頂架
    for x in (48, 104, 160):
        poly([(x, 122), (x + 7, 122), (x + 6, 127.5), (x + 1, 127.5)], "#1b2a4c", -3)
    line(curve([(38, 125), (50, 128), (110, 130), (164, 127), (174, 122)]), 3, "#aac4e4", -13)
    # 門縫、門把、油箱蓋
    for pts in ([(129, 82), (128, 30)], curve([(191, 82), (195, 58), (193, 30)]),
                curve([(71, 82), (76, 70), (100, 52), (101, 30)])):
        line(pts, 1.1, "#0f2256", -14)
    for x in (108, 171):
        poly([(x, 66), (x + 14, 66.5), (x + 14, 70), (x + 1, 70)], "#dcebff", -15)
        line([(x, 65), (x + 14, 65.5)], 1.3, "#0f2256", -16)
    line(arc(36, 62, 5, 0, 2 * math.pi), .9, "#0f2256", -14)
    # 後照鏡
    poly(curve([(212, 80), (214, 90), (226, 91), (231, 84), (228, 79), (212, 80)], 5), "#223a76", -18)
    line(curve([(215, 89), (225, 90), (230, 85)]), 1.6, "#a9d4ff", -19)
    poly([(214, 79), (222, 79), (220, 75), (215, 76)], "#10193a", -17)
    # 頭燈
    lamp = curve([(271, 66), (284, 66.5), (294, 60), (295.5, 54), (284, 55), (271, 66)], 5)
    line(lamp, 2.2, "#9fc0e8", -20)
    poly(lamp, "#fff6c4", -21)
    poly([(283, 63), (291, 60), (293, 56.5), (285, 57.5)], "#ffffff", -22)
    # 尾燈
    tail = curve([(4.5, 62), (4.5, 62), (6.5, 80), (14, 81), (15, 64), (4.5, 62)], 5)
    poly(tail, "#e8364a", -20)
    line([(8, 77), (11, 67)], 2.4, "#ffb0a8", -21)
    # 前後保桿、水箱罩、霧燈
    poly([(286, 45), (298, 44), (297.5, 37), (287, 36)], "#111a34", -20)
    line([(288, 41), (297, 40.5)], 1.2, "#8fb4e0", -21)
    poly([(268, 22), (290, 22), (297, 30), (272, 31)], "#141d38", -20)
    poly(arc(284, 27.5, 2.6, 0, 2 * math.pi, 20)[:-1], "#8fb4e0", -21)
    poly(arc(284, 27.5, 1.8, 0, 2 * math.pi, 20)[:-1], "#eef4fa", -22)
    poly([(3.5, 36), (24, 33), (26, 22), (10, 24)], "#141d38", -20)
    poly([(4, 40), (10, 40), (10, 43.5), (3.8, 43.5)], "#ff6a5c", -21)
    img = C.shrink(C.render(0, -134, 300, 134, "car-body"))
    box = img.getchannel("A").point(lambda a: 255 if a > 6 else 0).getbbox()
    box = (0, box[1], 300, box[3])
    img = img.crop(box)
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


def wheel():
    """明暗以同心圓為主，旋轉時不偏一側。"""
    C.reset()
    disc = lambda r, col, d: poly(arc(0, 0, r, 0, 2 * math.pi, 72)[:-1], col, d)
    ring = lambda r, w, col, d: line(arc(0, 0, r, 0, 2 * math.pi, 72), w, col, d)
    disc(R, "#121829", 0)
    ring(R - 3, 1.5, "#34415f", -1)
    for i in range(14):   # 胎壁刻紋
        a = 2 * math.pi * i / 14
        line(arc(0, 0, R - 5.6, a, a + .2, 4), 1.6, "#2a3552", -1.5)
    disc(21.5, "#e4eefc", -2)
    disc(19.3, "#7f93b6", -3)
    disc(17.8, "#1b2642", -4)
    ring(13.5, 3, "#3c4e73", -4.5)
    for i in range(5):    # 五組雙輻
        a = math.pi / 2 + 2 * math.pi * i / 5
        for s in (-1, 1):
            p = lambda r, q: (r * math.cos(a + q), r * math.sin(a + q))
            poly([p(4, s * .5), p(19, s * .24), p(19, s * .07), p(4, s * .12)], "#dce7f8", -5)
            line([p(5, s * .46), p(18.5, s * .23)], .8, "#ffffff", -6)
    disc(6.4, "#c2d2ea", -7)
    disc(4.2, "#5a6d94", -8)
    disc(2, "#eef5ff", -9)
    for i in range(5):
        a = math.pi / 2 + math.pi / 5 + 2 * math.pi * i / 5
        poly(arc(5.3 * math.cos(a), 5.3 * math.sin(a), 1, 0, 2 * math.pi, 10)[:-1], "#33436a", -10)
    ring(20.4, .8, "#aabcd9", -11)
    side = int(2 * R)
    return C.shrink(C.render(-R, -R, side, side, "car-wheel"))
