"""前景：堤岸矮牆、柏油路面與一簇四腳消波塊（3D 建模）。"""
import math

import bpy
import numpy as np
from mathutils import Matrix, Vector

import common as C
from water import lens

TOP, H = 580, 140
POD_TOP = 588  # 消波塊最高點
CLUSTER = {"desktop": .74, "mobile": .78}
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


def build_pods(cx):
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
    mat = C.ramp([(-.02, "#64749a"), (.03, "#a7b0bd"), (.52, "#adb5c0"), (.57, "#e9e4d6")], lo=-1, hi=1)
    for o, pod in zip(pods, PODS):
        me = o.data
        for p in me.polygons:
            p.use_smooth = True
        co, nm = C.vertex_normals(me)
        shadow = C.cast_shadow(o, co, nm, spread=.04, others=[p for p in pods if p is not o])
        v = nm @ C.LIGHT - .75 * shadow
        v += (C.value_noise(co[:, 0] + co[:, 1], co[:, 2], 4, seed=2) - .5) * .08
        v = C.smooth_values(me, v, 3)
        if pod[3] > 0:  # 後排壓暗一階，前後層次分得開
            v = v - .3
        C.set_attr(me, v)
        me.materials.clear()
        me.materials.append(mat)
        # 反面外殼當描邊
        hull = me.copy()
        hco = co + nm * 2.0
        hull.vertices.foreach_set("co", hco.ravel())
        hull.materials.clear()
        hull.materials.append(C.flat("#2f4166", cull=True))
        ho = bpy.data.objects.new("hull", hull)
        bpy.context.scene.collection.objects.link(ho)


def cluster_x(kind):
    """消波塊中心的 x；foam 圖層的水花也對齊它。"""
    return (1920 if kind == "desktop" else 780) * CLUSTER[kind] - 10


def build(kind):
    W = 1920 if kind == "desktop" else 780
    C.reset()
    rng = np.random.default_rng(31)
    cx = cluster_x(kind)
    build_pods(cx)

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
    # 路肩與路面
    band(658, 661.8, "#59707c", -44)
    band(661.8, 724, "#35535f", -44)
    band(681, 724, "#2f4c58", -45)
    band(701, 724, "#2a4550", -46)
    band(657.5, 659.2, "#22384a", -47)
    band(662.4, 665.4, "#f4f8f4", -48)   # 遠側邊線
    band(665.4, 666.6, "#24404c", -48)
    band(709.5, 714, "#f4f8f4", -48)   # 近側邊線
    band(714, 715.6, "#203946", -48)
    # 路面上順向的淡色反光與修補痕
    for _ in range(int(W / 16)):
        x, y = rng.uniform(0, W), rng.uniform(669, 706)
        light = rng.random() < .5
        lens(W, x, y, rng.uniform(16, 70), rng.uniform(.5, 1.3), "#4a6a76" if light else "#27414c", -50, .8)
    # 反光導標
    x = 56.0
    while x < W:
        C.poly([(x - 2.2, 662), (x + 2.2, 662), (x + 1.4, 659), (x - 1.4, 659)], "#ffd34d", -52)
        x += step * 2
    return C.shrink(C.render(0, TOP, W, H, "shore-" + kind))
