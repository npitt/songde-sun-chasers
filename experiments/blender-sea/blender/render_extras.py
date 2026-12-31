"""新橫幅缺的角色圖：python render_extras.py

產出放 ../extras：白色廂型車（white-body、white-gloss，車輪共用 ../layers/car-wheel.webp）、
dog / crew / photo / umbrella 四個 SVG，以及比較用的 preview.html。
"""
import json
import os
import re
import sys

sys.dont_write_bytecode = True

import car
import common as C

BASE = os.path.join(C.HERE, "..")
OUT = os.path.join(BASE, "extras")

# ---------- 白色廂型車（座標同 car.py：朝右、地面 z=0、輪心與藍車相同） ----------

WHITE_BOX = None


def van_outline():
    import math
    a = math.asin((car.R - 21) / car.ARCH)
    rear, front = car.WHEELS
    top = car.curve([(8, 23), (4, 34), (4, 70), (6, 112), (11, 131), (11, 131), (22, 139), (45, 141), (120, 142),
                     (188, 139), (204, 133), (204, 133), (249, 93), (249, 93), (272, 85), (291, 73), (297, 60),
                     (298, 40), (296, 29), (290, 22), (290, 22)])
    under = [(front + car.ARCH * math.cos(a), 21)]
    under += car.arc(front, car.R, car.ARCH, -a, math.pi + a)
    under += [(front - car.ARCH * math.cos(a), 21), (rear + car.ARCH * math.cos(a), 21)]
    under += car.arc(rear, car.R, car.ARCH, -a, math.pi + a)
    under += [(rear - car.ARCH * math.cos(a), 21)]
    return top + under


def van_body():
    import math
    global WHITE_BOX
    poly, line, curve, arc = car.poly, car.line, car.curve, car.arc
    C.reset()
    shell = van_outline()
    line(shell + [shell[0]], 4.6, "#46597f", 8)  # 深色外緣：白車在淺色天空、海面前才分得出來
    poly(shell, "#eef2f8", 0)
    # 下半部暗面
    poly(curve([(4, 50), (80, 53), (180, 52), (297, 50)]) + [(296, 29), (290, 22), (270, 21), (20, 21), (8, 23), (4, 34)], "#c3cfe4", -1)
    poly([(96, 21), (202, 21), (205, 31), (93, 31)], "#4d5d7f", -4)
    for cx in car.WHEELS:
        a = math.asin((car.R - 21) / car.ARCH)
        poly(arc(cx, car.R, car.ARCH + .3, -a, math.pi + a), "#141c30", -5)
        outer = arc(cx, car.R, car.ARCH + 7, -a * .2, math.pi + a * .2)
        inner = arc(cx, car.R, car.ARCH - .2, -a, math.pi + a)
        poly(outer + inner[::-1], "#56678a", -6)
    # 一整排側窗與擋風玻璃
    side = curve([(17, 92), (17, 92), (19, 122), (26, 130), (50, 132), (120, 133), (183, 131), (183, 131),
                  (184, 92), (184, 92), (100, 91), (17, 92)], 6)
    screen = [(192, 92), (192, 130), (202, 129), (242, 93)]
    for g in (side, screen + [screen[0]]):
        line(g, 4, "#7f91b4", -8)
        poly(g, "#24375f", -9)
    for x0, x1 in [(34, 52), (95, 116), (146, 160), (204, 212)]:
        hi = 129 if x0 < 200 else 108
        poly([(x0, 93), (x1, 93), (x1 + 18 * (hi - 93) / 36, hi), (x0 + 18 * (hi - 93) / 36, hi)], "#3d5688", -10)
    for x in (70, 127):  # 窗柱
        poly([(x, 90), (x + 7, 90), (x + 7, 134), (x, 134)], "#eef2f8", -11)
    # 滑門軌道、門縫、門把：廂型車的特徵
    line([(30, 78), (128, 78)], 3, "#7f8fb0", -14)
    for pts in ([(72, 89), (72, 30)], [(130, 89), (130, 30)], curve([(188, 90), (192, 60), (190, 30)])):
        line(pts, 1.8, "#8292b3", -14)
    for x in (110, 170):
        poly([(x, 64), (x + 14, 64.5), (x + 14, 69), (x + 1, 69)], "#5f7096", -15)
    # 後照鏡、燈、保桿
    poly(curve([(224, 90), (226, 103), (237, 104), (241, 95), (238, 89), (224, 90)], 5), "#56678a", -18)
    lamp = curve([(272, 72), (286, 70), (295, 60), (295, 55), (281, 58), (272, 72)], 5)
    line(lamp, 3, "#56678a", -20)
    poly(lamp, "#ffe9a0", -21)
    poly([(5, 62), (13, 62), (13, 92), (5.5, 92)], "#e8364a", -20)
    poly([(276, 24), (291, 23), (298, 34), (298, 44), (280, 42)], "#56678a", -20)
    poly([(4, 34), (24, 33), (26, 22), (9, 23)], "#56678a", -20)
    line([(274, 50), (295, 49)], 3, "#8292b3", -21)

    img = C.shrink(C.render(0, -148, 300, 148, "white-body"))
    box = img.getchannel("A").point(lambda a: 255 if a > 6 else 0).getbbox()
    WHITE_BOX = (0, box[1], 300, box[3])
    img = img.crop(WHITE_BOX)
    top = 148 - box[1]
    geo = dict(size=img.size, ground_y=top, axle_y=top - car.R, axle_x=car.WHEELS, wheel=2 * car.R)
    return img, geo


def van_gloss():
    poly, line, curve = car.poly, car.line, car.curve
    C.reset()
    col = "#ffffff"
    line(curve([(16, 133), (45, 137), (120, 138), (188, 135.5), (202, 130)]), 2.6, col, -1, .95, taper=True)
    line(curve([(8, 84), (100, 86), (190, 87), (246, 89), (284, 74)]), 2.4, col, -2, .9, taper=True)
    for x0, w, a in [(40, 8, .22), (100, 12, .26), (148, 8, .22)]:
        poly([(x0, 95), (x0 + w, 95), (x0 + w + 17, 128), (x0 + 17, 128)], "#cfe6ff", -7, a)
    poly([(211, 95), (219, 95), (206, 116), (200, 118)], "#cfe6ff", -7, .3)
    return C.shrink(C.render(0, -148, 300, 148, "white-gloss")).crop(WHITE_BOX)


def save(img, name, quality, alpha_quality):
    img.save(os.path.join(OUT, name + ".webp"), "WEBP", quality=quality, alpha_quality=alpha_quality, method=6)


# ---------- 人物（座標與 index.html 的跑者相同：viewBox 40x48，腳底 y 約 47.6） ----------

def n(v):
    return f"{v:.1f}".rstrip("0").rstrip(".")


def d(pts):
    return "M" + " L".join(f"{n(x)} {n(y)}" for x, y in pts)


def limb(pts, dark, lit, wd, wl):
    return (f'<path class="{dark}" stroke-width="{wd}" d="{d(pts)}"/>'
            f'<path class="{lit}" stroke-width="{wl}" transform="translate(.55 -.45)" d="{d(pts)}"/>')


def leg(hip, knee, foot, long=False):
    s = limb([hip, knee, foot], "skin-d", "skin", 3.5, 2.2)
    if long:
        s = limb([hip, knee, foot], "short-d", "short", 4.6, 3)
    else:
        t = (hip[0] + (knee[0] - hip[0]) * .62, hip[1] + (knee[1] - hip[1]) * .62)
        s += limb([hip, t], "short-d", "short", 5.2, 3.2)
    x, y = foot[0] - .6, foot[1] + .5
    return s + f'<path class="shoe" d="{d([(x, y), (x + 4.2, y)])}"/><path class="sole" d="{d([(x - .4, y + 1.3), (x + 4.4, y + 1.3)])}"/>'


def arm(shoulder, elbow, hand, sleeve=False):
    s = limb([shoulder, elbow, hand], "skin-d", "skin", 2.9, 1.8)
    if sleeve:
        t = (shoulder[0] + (elbow[0] - shoulder[0]) * .55, shoulder[1] + (elbow[1] - shoulder[1]) * .55)
        s += limb([shoulder, t], "vest-d2", "vest2", 4, 2.6)
    return s + f'<circle class="skin-f" cx="{n(hand[0])}" cy="{n(hand[1])}" r="1.6"/>'


TORSO = ('<path class="shorts" d="M14.9 28.3 L15.1 23.6 L21.1 23.8 L20.8 28Z"/>'
         '<path class="vest" d="M15.1 24.5 L14.7 19.8 L15.4 16.1 L18.4 15 L21 16.2 L22 19.8 L21 24.7Z"/>'
         '<path class="vest-d" d="M15.1 24.5 L14.7 19.8 L15.4 16.1 L17.1 19.2 L17.5 22.8 L19 24.6Z"/>')
HEAD = ('<circle class="skin-f" cx="18.8" cy="10.6" r="4.3"/>'
        '<path class="hair" d="M14.4 10 Q13.8 14 16.8 14.2 Q16.4 11.4 18.2 9.2Z"/>'
        '<path class="cap" d="M14.2 9.8 Q14.8 5 19.4 5.6 Q22.8 6.2 23 9Z"/>'
        '<path class="brim" d="M22.2 8.8 L25.8 9.4"/><circle class="eye" cx="21" cy="11.1" r=".65"/>')
NECK = '<path class="skin-d" stroke-width="2.8" d="M18.4 15.4 L18.8 10.6"/>'

# 與 trial.css 的 .runner 相同的配色；併進網頁時可拿掉各檔的 <style>
CSS = ("path{fill:none;stroke-linecap:round;stroke-linejoin:round}"
       ".skin{stroke:#efb287}.skin-d{stroke:#bd7a55}.skin-f{fill:#e9a97e}.far{filter:brightness(.74)}"
       ".short{stroke:#2e3d66}.short-d{stroke:#151d36}.shorts{fill:#1e2846}.vest{fill:#ff7d1f}.vest-d{fill:#cc4a0c}"
       ".stripe{stroke:#ffe27a;stroke-width:.9}.shoe{stroke:#f4f7ff;stroke-width:2.8}.sole{stroke:#2fb7d9;stroke-width:1}"
       ".hair{fill:#3a2a22}.cap{fill:#f6f8ff}.brim{stroke:#c9d3ea;stroke-width:1.5}.eye{fill:#3a2a22}")


def svg(body, css="", box=(0, 0, 40, 48)):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{" ".join(map(str, box))}" width="{box[2]}" height="{box[3]}">'
            f'<style>{CSS}{css}</style>{body}</svg>\n')


def photo():
    hip, sh = (18, 26.6), (18.3, 17)
    body = (f'<g class="far">{leg(hip, (20.3, 35.9), (21, 45.5))}</g>'
            f'<g class="far">{arm(sh, (24, 17.5), (30.5, 11.5))}</g>'
            + leg(hip, (17.3, 36.2), (16.7, 45.8)) + TORSO +
            '<path class="stripe" d="M15 20.9 L21.7 20.7"/>' + NECK + HEAD +
            '<rect x="29.8" y="7.6" width="5.4" height="8.4" rx="1.2" fill="#18223f" stroke="#f4f8ff" stroke-width=".9"/>'
            '<circle cx="33.2" cy="9.9" r="1" fill="#8fd8ff"/>'
            '<path class="flash" d="M38.6 3 L39.4 6 L42.4 6.8 L39.4 7.6 L38.6 10.6 L37.8 7.6 L34.8 6.8 L37.8 6Z"/>'
            + arm(sh, (23.5, 21), (30.8, 15.2)))
    return svg(body, ".flash{fill:#fff6b0;stroke:none}path.flash{fill:#fff6b0}", (0, 0, 44, 48))


def crew():
    """朝左站著、把水瓶遞給由左邊跑來的跑者。座標先照朝右寫，再左右翻面（高光偏移不翻）。"""
    hip, sh = (18, 26.6), (18.3, 17)
    fx = lambda *p: [(40 - x, y) for x, y in p]
    flip = lambda s: f'<g transform="matrix(-1 0 0 1 40 0)">{s}</g>'
    body = (f'<g class="far">{leg(*fx(hip, (20.6, 35.9), (21.6, 45.5)), long=True)}</g>'
            f'<g class="far">{arm(*fx(sh, (14.6, 22.5), (15.4, 27.5)), sleeve=True)}</g>'
            + leg(*fx(hip, (16.9, 36.2), (15.6, 45.8)), long=True)
            + flip(TORSO + NECK + HEAD +
                   '<path class="hair" d="M15.2 9.6 Q9.6 10.4 10.8 16.6 Q12.8 14 15.6 13Z"/>')
            + arm(*fx(sh, (20, 23.4), (28.8, 21)), sleeve=True)
            + flip('<g transform="rotate(12 30.5 17.5)">'
                   '<rect x="28.3" y="13" width="5" height="10" rx="1.6" fill="#a8e6ff" stroke="#14507f" stroke-width="1"/>'
                   '<rect x="28.8" y="16.6" width="4" height="3" fill="#2a86d1"/>'
                   '<rect x="29.4" y="10.6" width="2.8" height="2.4" rx=".5" fill="#fff" stroke="#14507f" stroke-width=".8"/></g>'
                   '<circle class="skin-f" cx="29" cy="21" r="1.7"/>'))
    css = (".vest{fill:#1fae74}.vest-d{fill:#11704b}.vest2{stroke:#1fae74}.vest-d2{stroke:#11704b}"
           ".shorts{fill:#434a5c}.short{stroke:#59627a}.short-d{stroke:#2b3040}.cap{fill:#e8473f}.brim{stroke:#b92f2c}"
           ".shoe{stroke:#2b3040}.sole{stroke:#f4f7ff}")
    return svg(body, css)


# 傘的上下起伏對齊跑者六格（肩高 16.9／14.8／15.6），週期 0.36 秒
# 使用者要求減少動態效果時不起伏
UMBRELLA_CSS = ("@media (prefers-reduced-motion: no-preference){.u{animation:u .36s steps(1) infinite}"
                "@keyframes u{0%{transform:translateY(1.1px)}33.333%{transform:translateY(-1px)}66.667%{transform:translateY(-.2px)}}}")


def umbrella():
    body = ('<g class="u">'
            '<path d="M32 19 L26.5 -8" stroke="#26324f" stroke-width="2"/>'
            '<path d="M32 19 L26.5 -8" stroke="#e8eefc" stroke-width=".8"/>'
            '<path style="fill:#f0476c;stroke:#7c1733;stroke-width:.9" d="M9 2.6 Q11 -11 26 -11.6 Q40 -11 43 1.4 '
            'Q38.8 -1.6 34.6 1.8 Q30.4 -1.6 26 2.2 Q21.6 -1.2 17.4 2.6 Q13.2 -.8 9 2.6Z"/>'
            '<path style="fill:#bd2a50" d="M26 -11.6 Q17 -8 17.4 2.6 Q21.6 -1.2 26 2.2Z"/>'
            '<path style="fill:#bd2a50" d="M26 -11.6 Q36 -8 34.6 1.8 Q38.8 -1.6 43 1.4 Q40 -11 26 -11.6Z"/>'
            '<path d="M12 -3.4 Q15.5 -9 23 -10.4" stroke="#ffc0cd" stroke-width="1.2"/>'
            '<path d="M26 -11.4 L26 -13.4" stroke="#26324f" stroke-width="1.4"/>'
            + arm((21.5, 15.8), (25, 22), (31.3, 18.2)) + "</g>")
    return svg(body, UMBRELLA_CSS, (0, -14, 44, 62))


def dog():
    """viewBox 40x28，腳掌貼地 y≈26。預設跑姿 a，網址加 #b 顯示跑姿 b。"""
    def dl(pts, cls, w):
        return f'<path class="{cls}" stroke-width="{w}" d="{d(pts)}"/>'

    def paw(p):
        return dl([p, (p[0] + 1.6, p[1])], "paw", 2.6)

    def legs(front, back, cls):
        return "".join(dl(p, cls, 3) + paw(p[-1]) for p in (front, back))

    def pose(far, near, dy):
        head = ('<path class="ear2" d="M27.6 7 L28 1.2 L31.6 5.4Z"/>'
                '<circle class="fur" cx="30.4" cy="9.6" r="5"/>'
                '<path class="fur" d="M31 7.6 L38.4 10.4 Q39 12.6 36.6 13.2 L31 13.6Z"/>'
                '<path class="pale" d="M30 12 L37.8 11.6 Q37.8 13.2 36 13.6 Q32 15.4 29 13.6Z"/>'
                '<path class="tongue" d="M34.4 13.6 Q34.6 17 36 16.4 Q37 15.4 36.2 13.4Z"/>'
                '<path class="ear" d="M29.6 6.4 L32.4 1 L34.4 7.2Z"/>'
                '<circle class="nose" cx="38.2" cy="10.6" r="1.25"/><circle class="nose" cx="32.8" cy="8.8" r=".9"/>'
                '<path class="collar" d="M26.6 11.6 Q27.6 15 31 15.4"/>')
        return (legs(*far, "leg-d") +
                f'<g transform="translate(0 {dy})">'
                '<path class="tail" d="M10.4 13.6 Q3.6 12 4.6 6.6 Q5.4 3.4 8.6 4.4"/>'
                '<path class="tip" d="M5.4 4.8 Q6.6 3.4 8.6 4.4"/>'
                '<path class="fur" d="M9 14 Q10 10.6 15 11 L23 11 Q26 10 27.6 8 L31.6 14 Q29 19.4 23 18.8 Q18 17 14 18.6 Q9 19 9 14Z"/>'
                '<path class="pale" d="M31 14.4 Q29 19.4 23 18.8 Q18.6 17.2 15 18.4 Q21 14.6 26 16 Q29 16 31 14.4Z"/>'
                + head + "</g>" + legs(*near, "leg"))

    a = pose(([(26, 16), (30.4, 19.6), (33.6, 21.6)], [(14, 16), (8.6, 18.6), (3.4, 19.6)]),
             ([(24, 16), (28.6, 21), (34, 24.4)], [(12, 15.6), (9, 21), (3.6, 24)]), 0)
    b = pose(([(26, 15), (28, 19.4), (24.6, 22.6)], [(13.6, 15), (11.6, 19.6), (14.6, 22.4)]),
             ([(25, 15), (24.4, 20), (21, 24)], [(11.6, 14.6), (15.4, 20), (15, 24.8)]), -1.4)
    css = ("path{fill:none;stroke-linecap:round;stroke-linejoin:round}.fur,.ear{fill:#e09a48}.ear2{fill:#a9662b}"
           "path.fur,path.ear{fill:#e09a48}path.ear2{fill:#a9662b}path.pale{fill:#fff0d8}path.tongue{fill:#f27289}.nose{fill:#2a1c18}"
           ".leg{stroke:#e09a48}.leg-d{stroke:#a9662b}.paw{stroke:#fff0d8}.tail{stroke:#e09a48;stroke-width:3.2}"
           ".tip{stroke:#fff0d8;stroke-width:2.6}.collar{stroke:#e8364a;stroke-width:2}"
           "#b,#b:target~#a{display:none}#b:target{display:inline}")
    # b 要排在 a 前面，#b:target~#a 才選得到
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 28" width="40" height="28"><style>{css}</style>'
            f'<g id="b">{b}</g><g id="a">{a}</g></svg>\n')


# ---------- preview.html ----------

# 底色（上緣、海或田、路面）與濾鏡照 trial.css 的各時段
TONES = [
    ("day", "白天", "#93c9f2", "#2a88b4", "#33525a", "", "", .9),
    ("sunrise", "日出", "#ffac72", "#3f5c90", "#3a4658",
     "brightness(.97) drop-shadow(1px -.5px 0 #ffd9a0) drop-shadow(-1px 1px 1px #0b1a3888)",
     "brightness(.95) drop-shadow(1px -1px 0 #ffd59a99)", .85),
    ("sunset", "日落", "#d98a80", "#8a6a52", "#474058",
     "brightness(.95) drop-shadow(1px -.5px 0 #ffc890) drop-shadow(-1px 1px 1px #0b1a3888)",
     "brightness(.92) drop-shadow(1px -1px 0 #ffc07a99)", .8),
    ("dusk", "黃昏", "#6a3f72", "#3c3240", "#2f2b42",
     "brightness(.93) saturate(.95) drop-shadow(0 0 .7px #cfdcff) drop-shadow(0 0 1px #9fb4ee99)",
     "brightness(.9) saturate(.9) drop-shadow(0 -1px 0 #c0a8ee80)", .4),
    ("night", "夜晚", "#2c4478", "#1d2f5c", "#1c262f",
     "brightness(.84) saturate(.95) drop-shadow(0 0 .7px #cfdcff) drop-shadow(0 0 1px #9fb4ee99)",
     "brightness(.76) saturate(.9) drop-shadow(0 -1px 0 #9db4ee80)", .3),
]
RIM = "drop-shadow(0 0 .6px #fff6e6) drop-shadow(0 0 .6px #fff6e6cc) drop-shadow(-1px 1px 1px #0b1a3888)"


def runner_poses():
    """index.html 跑者六格的內容（每格是一個 <g class="pose pN">）。"""
    with open(os.path.join(BASE, "index.html"), encoding="utf-8") as f:
        html = f.read()
    block = html[html.index('<g class="running">'):html.index('class="drinking"')]
    parts = re.split(r'<g class="pose p\d">', block)[1:]
    # 每格收尾是「手的 circle」加 </g>
    return [p[:p.index("</g>", p.rindex("<circle"))] for p in parts]


def no_near_arm(pose):
    """拿掉每格最後三個元素（近側手臂）。"""
    return pose[:pose.rindex('<path class="skin-d" stroke-width="2.9"')]


def preview(geo):
    poses = runner_poses()
    over = umbrella()
    over = over[over.index("</style>") + 8:over.rindex("</svg>")]

    def inline(body, cls="run", box="0 0 40 48"):
        return f'<svg class="{cls}" viewBox="{box}">{body}</svg>'

    with open(os.path.join(C.LAYERS, "manifest.json"), encoding="utf-8") as f:
        blue = json.load(f)["layers"]["car-body"]
    blue_axle = blue["height"] * blue["wheel_centers_pct"][0]["y"] / 100
    van_axle = geo["axle_y"]

    def car_html(kind, W, axle_y, gloss):
        k = W / 300
        r = car.R * k
        src = "../layers/car" if kind == "blue" else "white"
        wheels = "".join(f'<img src="../layers/car-wheel.webp" style="left:{x * k - r:.2f}px;top:{axle_y * k - r:.2f}px;width:{2 * r:.2f}px">'
                         for x in car.WHEELS)
        return (f'<span class="car" style="width:{W:.1f}px;height:{(axle_y + car.R) * k:.2f}px">'
                f'<img class="body" src="{src}-body.webp" style="width:{W:.1f}px"><img class="body" src="{src}-gloss.webp" '
                f'style="width:{W:.1f}px;opacity:{gloss}">{wheels}</span>')


    def row(tone, s):
        """s＝相對於手機實際大小的倍率。"""
        def fig(label, inner, w, h, ground=None):
            drop = 0 if ground is None else 6 - (h - ground)  # 腳底或輪底離圖下緣統一 6px（手機大小）
            return (f'<figure><div style="width:{w * s:.1f}px;height:{h * s:.1f}px;margin:0 0 {drop * s:.1f}px">{inner}</div>'
                    f'<figcaption>{label}</figcaption></figure>')

        k = 38 / 40  # 網頁上 40x48 的 viewBox 顯示成 38x46
        u = k * s
        def img(src, box):
            x, y, w, h = box
            return f'<img class="man" src="{src}" style="width:{w * u:.1f}px;height:{h * u:.1f}px;top:{y * u:.1f}px">'
        buddy = inline(poses[2], "run buddy")
        um = inline(no_near_arm(poses[2]) + over.replace('class="u"', 'style="transform:translateY(-.2px)"'))
        man = lambda body: fig(body[0], body[1], 38, 46, 47.6 * k)
        items = [
            man(("現有跑者", inline(poses[0]))),
            man(("陪跑（換色）", buddy)),
            man(("遞水隊友", img("crew.svg", (0, 0, 40, 48)))),
            fig("拍照", img("photo.svg", (0, 0, 44, 48)), 42, 45.6, 47.6 * k),
            fig("撐傘", um, 40, 46, 47.6 * k),
            fig("狗 a", img("dog.svg", (0, 0, 40, 28)), 38, 26.6, 26 * k),
            fig("狗 b", img("dog.svg#b", (0, 0, 40, 28)), 38, 26.6, 26 * k),
            fig("藍車", car_html("blue", 72 * s, blue_axle, tone[7]), 72, (blue_axle + car.R) * .24, (blue_axle + car.R) * .24),
            fig("白車", car_html("white", 72 * s, van_axle, tone[7]), 72, (van_axle + car.R) * .24, (van_axle + car.R) * .24),
        ]
        return f'<div class="row">{"".join(items)}</div>'

    css = [
        "body{margin:0;padding:8px;background:#1c1d22;color:#eee;font:13px system-ui,sans-serif}h2{font-size:14px;margin:10px 0 4px}",
        ".scene{padding:26px 6px 4px;border-radius:8px;margin-bottom:4px;overflow:hidden}.row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:14px 6px}",
        "figure{margin:0;text-align:center}figure>div{position:relative}figcaption{font-size:10px;margin-top:3px;text-shadow:0 1px 2px #000}",
        ".big .row{gap:30px 18px}.big{padding-top:40px}",
        ".run,.man{position:absolute;left:0;overflow:visible}.run{top:0;width:100%;height:100%}",
        ".car{position:relative;display:block}.car img{position:absolute;left:0;top:0;height:auto}",
    ]
    rules = re.findall(r"([^{}]+)\{([^}]*)\}", CSS)
    css += [",".join(".run " + s for s in sel.split(",")) + "{" + body + "}" for sel, body in rules]
    css.append(".buddy .vest{fill:#2f9fe8}.buddy .vest-d{fill:#1a66a8}.buddy .cap{fill:#ffd23f}.buddy .brim{stroke:#d9a514}")
    sections = []
    for tone in TONES:
        key, name, sky, mid, road, fman, fcar, _ = tone
        css.append(f".{key}{{background:linear-gradient({sky} 0,{sky} 18%,{mid} 45%,{mid} 74%,{road} 74%)}}")
        css.append(f".{key} .run,.{key} .man{{filter:{fman or RIM}}}" + (f".{key} .car .body{{filter:{fcar}}}" if fcar else ""))
        sections.append(f'<h2>{name}・390 手機實際大小</h2><div class="scene {key}">{row(tone, 1)}</div>'
                        f'<h2>{name}・母圖比例（放大約 1.96 倍）</h2><div class="scene big {key}">{row(tone, 1 / .51)}</div>')
    return ('<!doctype html>\n<html lang="zh-Hant">\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n'
            '<meta name="robots" content="noindex">\n<title>橫幅試做：角色圖比較</title>\n'
            f'<style>\n{chr(10).join(css)}\n</style>\n' + "\n".join(sections) + "\n</html>\n")


def write(name, text):
    with open(os.path.join(OUT, name), "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def main():
    os.makedirs(OUT, exist_ok=True)
    img, geo = van_body()
    save(img, "white-body", 82, 85)
    save(van_gloss(), "white-gloss", 60, 60)
    for name, make in (("dog", dog), ("crew", crew), ("photo", photo), ("umbrella", umbrella)):
        write(name + ".svg", make())
    write("preview.html", preview(geo))
    total = 0
    for f in sorted(os.listdir(OUT)):
        size = os.path.getsize(os.path.join(OUT, f))
        total += size if not f.endswith(".html") else 0
        print(f"{f:18s}{size:7d}")
    print("新增圖檔合計", total, "bytes；白車", geo)


if __name__ == "__main__":
    main()
