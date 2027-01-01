"""區間列車（通用造型）、車窗暖光與傍晚層雲。"""
import numpy as np
from PIL import Image, ImageFilter

import common as C
from water import field

TRAIN_W, TRAIN_H = 900, 70


def _rect(x0, y0, x1, y1, color, depth, cut=0.0, alpha=1.0):
    """圓角（切角）矩形；y 向下，列車圖自身座標。"""
    c = cut
    pts = [(x0 + c, y0), (x1 - c, y0), (x1, y0 + c), (x1, y1 - c), (x1 - c, y1), (x0 + c, y1), (x0, y1 - c), (x0, y0 + c)]
    C.poly(pts if c else [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], color, depth, alpha)


CARS = [(3, 299), (305, 595), (601, 897)]


def _windows():
    out = []
    for i, (a, b) in enumerate(CARS):
        left, right = a + (40 if i == 0 else 14), b - (40 if i == 2 else 14)
        doors = [a + 84, b - 84]
        x = left
        while x + 19 <= right:
            hit = next((d for d in doors if x < d + 14 and x + 19 > d - 14), None)
            if hit:
                x = hit + 16
                continue
            out.append((x, 21, x + 19, 37))
            x += 24
        out += [(d + s - 4, 21, d + s + 4, 36) for d in doors for s in (-6, 6)]
    out += [(12, 19, 33, 35), (867, 19, 888, 35)]  # 兩端駕駛室
    return out


def train():
    """車頭朝左；圖的下緣就是車輪接地線。"""
    C.reset()
    for i, (a, b) in enumerate(CARS):
        nose_l, nose_r = (i == 0), (i == 2)
        shell = [(a + (16 if nose_l else 4), 9), (b - (16 if nose_r else 4), 9), (b - (4 if nose_r else 0), 17),
                 (b, 30 if nose_r else 13), (b, 57), (a, 57), (a, 30 if nose_l else 13), (a + (4 if nose_l else 0), 17)]
        C.stroke(shell + [shell[0]], 1.8, "#f3a878", 2)
        C.poly(shell, "#8d87ad", 0)
        _rect(a, 40, b, 57, "#6a6594", -1)
        _rect(a, 17, b, 40.5, "#4b4672", -2)                  # 窗帶
        _rect(a, 44, b, 47, "#d9b8b4", -3)                    # 素色腰線
        _rect(a + 2, 53, b - 2, 57, "#3c385c", -3)
        _rect(a + (18 if nose_l else 6), 9, b - (18 if nose_r else 6), 11.5, "#ffc79a", -3)
        for x in (a + 60, b - 120):                           # 車頂機箱
            _rect(x, 3, x + 62, 9, "#5d577f", -1, 3)
            _rect(x + 3, 3, x + 59, 4.4, "#f0a57c", -2)
        for d in (a + 84, b - 84):                            # 雙開門
            _rect(d - 13, 17, d + 13, 56, "#a49cbc", -4)
            _rect(d - .6, 18, d + .6, 56, "#4b4672", -6)
        _rect(a + 24, 57, b - 24, 60, "#2a2540", -2)
        _rect(a + 100, 58, b - 100, 65, "#38324f", -2, 2)     # 車下機器
        for bx in (a + 52, b - 52):                           # 轉向架與車輪
            _rect(bx - 27, 57, bx + 27, 64, "#2a2540", -5, 2)
            for wx in (bx - 16, bx + 16):
                C.poly(C.ellipse(wx, 63.5, 6.5, 6.5, 20), "#1d1a2e", -6)
                C.poly(C.ellipse(wx, 63.5, 2.6, 2.6, 12), "#8a7f98", -7)
    for x in (299, 595):
        _rect(x, 16, x + 6, 55, "#2a2540", -1)
    for x0, y0, x1, y1 in _windows():
        _rect(x0, y0, x1, y1, "#ffd27a", -8, 2)
        _rect(x0 + 1, y0 + 1, x1 - 1, y0 + 6, "#fff0c0", -9, 1)
        if x1 - x0 > 12 and int(x0) % 3 == 0:                # 乘客剪影
            C.poly(C.ellipse(x0 + 7, y0 + 10, 2.6, 2.8, 10), "#9a6a5c", -10)
            _rect(x0 + 3, y0 + 12.5, x0 + 11, y1, "#9a6a5c", -10, 2)
    _rect(4, 45, 9, 50, "#fff6d0", -10, 1.5)                  # 頭燈（左）
    _rect(891, 45, 896, 50, "#e8526a", -10, 1.5)              # 尾燈
    return C.shrink(C.render(0, 0, TRAIN_W, TRAIN_H, "west-train"))


def train_glow():
    C.reset()
    for x0, y0, x1, y1 in _windows():
        _rect(x0, y0, x1, y1, "#ffc766", 0, 2)
    core = C.shrink(C.render(0, 0, TRAIN_W, TRAIN_H, "west-train-glow"))
    a = core.getchannel("A")
    halo = np.asarray(a.filter(ImageFilter.GaussianBlur(5)), float) * 1.25
    alpha = np.maximum(halo, np.asarray(a, float) * .55).clip(0, 210)
    out = Image.new("RGBA", core.size, (255, 196, 108, 0))
    out.putalpha(Image.fromarray(alpha.astype(np.uint8)))
    return out


# 層雲：橢圓串 (x, y, rx, ry)
CLOUDS = {
    "west-cloud-a": (520, 74, [(250, 40, 175, 13), (190, 31, 80, 14), (300, 29, 62, 17), (345, 37, 90, 13), (130, 46, 120, 7),
                               (398, 47, 112, 6), (238, 25, 40, 12), (90, 36, 50, 5), (300, 58, 90, 4.5), (452, 29, 52, 3.5)]),
    "west-cloud-b": (360, 52, [(180, 28, 135, 9), (215, 21, 60, 11), (150, 23, 44, 9), (90, 33, 80, 5), (270, 33, 84, 5),
                               (200, 42, 70, 3.5), (60, 18, 40, 3)]),
}


def cloud(name):
    w, h, blobs = CLOUDS[name]
    C.reset()
    xs = np.arange(0, w + .1, .5)
    ys = np.arange(0, h + .1, .5)
    X, Y = np.meshgrid(xs, ys)
    wob = (C.value_noise(X, Y * 2.2, 13, seed=5) - .5) * 4 + (C.value_noise(X, Y, 7, seed=6) - .5) * 1

    def union(dy):
        s = np.full(X.shape, -20.0)
        for bx, by, rx, ry in blobs:
            dx = np.abs(X - bx)
            thick = ry * np.clip(1 - (dx / rx) ** 2, 0, 1) ** .8     # 梭形：端點自然收細
            off = Y - dy - by
            d = thick * np.where(off > 0, .7, 1.0) - np.abs(off) - np.maximum(dx - rx, 0)
            s = np.maximum(s, d + wob * np.clip(thick / 9, 0, 1) - np.where(thick < .8, .8, 0))
        return s

    body = union(0)
    field(xs, ys, body, "#ffb86a", 5)                                   # 下緣金橘亮邊
    field(xs, ys, np.minimum(body, union(-3.2)), "#e9787a", 4)          # 橘紅過渡
    field(xs, ys, np.minimum(body, union(-7.5)), "#96608c", 3)          # 中段暗紫紅
    field(xs, ys, np.minimum(body, union(-14)), "#685484", 2)           # 上緣暗紫
    return C.shrink(C.render(0, 0, w, h, name))
