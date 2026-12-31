"""消波塊（3D 四腳塊）：桌機手機共用的獨立圖層，下緣由堤岸擋住。"""
import math

import bpy
import numpy as np
from mathutils import Matrix, Vector

import common as C

Y0, POD_TOP = 580, 588          # 算圖區上緣、消波塊最高點
CUT = 656                       # 以下一定被堤岸擋住，直接裁掉
CANVAS_W = 320
# 母圖上的中心位置（佔畫布寬比例）
CENTER = {"desktop": .76, "mobile": .82}
# (dx, 中心 y, 腳長, 深度, 轉角, 傾角)；後排兩顆疊高、前排三顆站在堤外
PODS = [(-30, 614, 31, 28, .9, .22), (32, 616, 30, 26, -.5, -.3),
        (-64, 634, 37, -6, .1, -.12), (2, 638, 39, -20, -.2, .1), (68, 635, 36, -2, .45, -.55)]


def leg(bm_verts, faces, direction, length, r0, r1, seg=20):
    """一支圓錐腳：根部粗、端面帶小倒角。"""
    d = Vector(direction).normalized()
    a = d.orthogonal().normalized()
    b = d.cross(a)
    rings = [(0, r0), (.55, (r0 + r1) / 2 * .94), (.93, r1), (1.0, r1 * .82)]
    base = len(bm_verts)
    for t, r in rings:
        for i in range(seg):
            q = 2 * math.pi * i / seg
            bm_verts.append(d * length * t + (a * math.cos(q) + b * math.sin(q)) * r)
    for k in range(len(rings) - 1):
        for i in range(seg):
            j = (i + 1) % seg
            faces.append([base + k * seg + i, base + k * seg + j, base + (k + 1) * seg + j, base + (k + 1) * seg + i])
    faces.append([base + (len(rings) - 1) * seg + i for i in range(seg)])
    faces.append([base + i for i in reversed(range(seg))])


def tetrapod(length):
    verts, faces = [], []
    for d in [(0, 0, 1)] + [(math.cos(a) * .943, math.sin(a) * .943, -.333) for a in (-1.57, .52, 2.62)]:
        leg(verts, faces, d, length, length * .37, length * .18)
    o = C.obj("pod", verts, faces)
    mod = o.modifiers.new("r", "REMESH")
    mod.mode, mod.voxel_size = "VOXEL", .55
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
    o.modifiers.clear()
    o.data = me
    return o


def build_pods(cx, sunrise=False):
    pods = []
    for dx, y, length, depth, turn, tilt in PODS:
        o = tetrapod(length)
        m = (Matrix.Rotation(.22, 4, "X") @ Matrix.Rotation(tilt, 4, "Y")
             @ Matrix.Rotation(turn, 4, "Z"))
        o.data.transform(Matrix.Translation((cx + dx, 40 + depth * 2, -y)) @ m)
        over = max(v.co.z for v in o.data.vertices) + POD_TOP + 2  # 含描邊不超過 POD_TOP
        if over > 0:
            o.data.transform(Matrix.Translation((0, 0, -over)))
        pods.append(o)
    light = C.SUNRISE if sunrise else C.LIGHT
    mat = C.ramp([(-.02, "#64749a"), (.03, "#a7b0bd"), (.52, "#adb5c0"), (.57, "#e9e4d6")] if not sunrise else
                 [(-.02, "#475689"), (.04, "#6d6f9e"), (.36, "#8a7f9f"), (.41, "#e3a68c"), (.68, "#f0b791"), (.73, "#ffe0b0")],
                 lo=-1, hi=1)
    for o, pod in zip(pods, PODS):
        me = o.data
        for p in me.polygons:
            p.use_smooth = True
        co, nm = C.vertex_normals(me)
        shadow = C.cast_shadow(o, co, nm, light, spread=.04, others=[p for p in pods if p is not o])
        v = nm @ light - (.9 if sunrise else .75) * shadow
        v += (C.value_noise(co[:, 0] + co[:, 1], co[:, 2], 4, seed=2) - .5) * .08
        v = C.smooth_values(me, v, 3)
        if pod[3] > 0:  # 後排壓暗一階，前後層次分得開
            v = v - (.18 if sunrise else .3)
        C.set_attr(me, v)
        me.materials.clear()
        me.materials.append(mat)
        # 反面外殼當描邊
        hull = me.copy()
        hco = co + nm * 2.0
        hull.vertices.foreach_set("co", hco.ravel())
        hull.materials.clear()
        hull.materials.append(C.flat("#35406a" if sunrise else "#2f4166", cull=True))
        ho = bpy.data.objects.new("hull", hull)
        bpy.context.scene.collection.objects.link(ho)


def cluster_x(kind):
    """消波塊中心的 x；foam 圖層的水花也對齊它。"""
    return (1920 if kind == "desktop" else 780) * CENTER[kind]


def build(sunrise=False):
    """回傳緊貼裁切的圖，以及桌機／手機母圖上的左上角位置。"""
    C.reset()
    build_pods(CANVAS_W / 2, sunrise)
    img = C.shrink(C.render(0, Y0, CANVAS_W, CUT - Y0, "blocks-sunrise" if sunrise else "blocks"))
    box = img.getchannel("A").point(lambda a: 255 if a > 6 else 0).getbbox()
    pos = {k: {"x": round(cluster_x(k) - CANVAS_W / 2) + box[0], "y": Y0 + box[1]} for k in CENTER}
    return img.crop(box), pos
