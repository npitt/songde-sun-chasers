"""前景：堤岸矮牆與柏油路面（消波塊另在 blocks.py）。"""
import numpy as np

import common as C
from water import lens

TOP, H = 580, 140
def build(kind):
    W = 1920 if kind == "desktop" else 780
    C.reset()
    rng = np.random.default_rng(31)

    def band(y0, y1, color, depth, alpha=1.0):
        C.poly([(-5, y0), (W + 5, y0), (W + 5, y1), (-5, y1)], color, depth, alpha)

    # 矮堤：受光頂面、背光立面、分塊縫
    band(648.5, 652, "#e6e2d4", -40)
    band(648.5, 649.6, "#fffdf0", -41)
    band(652, 658, "#8796ae", -40)
    band(652, 653.4, "#66779b", -41)
    step = 72
    x = 20.0
    while x < W:
        C.poly([(x, 648.5), (x + 2.2, 648.5), (x + .8, 652), (x - 1.4, 652)], "#8a93a8", -43)
        C.poly([(x - 1.4, 652), (x + .8, 652), (x + .8, 658), (x - 1.4, 658)], "#586a8e", -43)
        C.poly([(x + .8, 653.4), (x + 2.4, 653.4), (x + 2.4, 658), (x + .8, 658)], "#a7b3c6", -43)
        x += step
    # 路面：靠海是車道（車輪約 y676），細淡灰邊線以下是乾淨的路肩（跑者腳約 y704）
    band(658, 661.8, "#59707c", -44)
    band(661.8, 724, "#35535f", -44)
    band(687, 724, "#2f4c58", -45)
    band(708, 724, "#2a4550", -46)
    band(657.5, 659.2, "#22384a", -47)
    band(685.3, 686.9, "#7b919b", -48)
    # 車道上順向的淡色反光與修補痕
    for _ in range(int(W / 22)):
        x, y = rng.uniform(0, W), rng.uniform(665, 682)
        light = rng.random() < .5
        lens(W, x, y, rng.uniform(16, 70), rng.uniform(.5, 1.1), "#46646f" if light else "#2b4651", -50, .8)
    # 反光導標
    x = 56.0
    while x < W:
        C.poly([(x - 2.2, 662), (x + 2.2, 662), (x + 1.4, 659), (x - 1.4, 659)], "#ffd34d", -52)
        x += step * 2
    return C.shrink(C.render(0, TOP, W, H, "shore-" + kind))
