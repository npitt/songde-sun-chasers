"""三朵積雲：球體叢集 → voxel remesh → 壓平底部 → 逐頂點賽璐珞明暗。"""
import math

import bpy
import numpy as np
from mathutils import Vector, noise

import common as C

# 主雲團 (x, 高, r, 深度)；x 向右、高向上，原點在雲底中央
SPECS = {
    # 雙峰大積雲
    "cloud-a": dict(width=520, seed=3, main=[
        (-175, 25, 48, 0), (-112, 50, 66, -12), (-48, 92, 76, 14), (30, 62, 72, -30),
        (78, 108, 68, 16), (138, 55, 64, -8), (188, 24, 44, 0), (-8, 30, 62, -36),
        (-95, 18, 50, -30), (90, 20, 52, -34), (-222, 8, 26, 0), (228, 7, 24, 0)]),
    # 寬底往上漸收的塔狀積雲
    "cloud-b": dict(width=380, seed=11, main=[
        (-128, 16, 36, 0), (-78, 36, 56, -10), (-4, 42, 76, 8), (76, 36, 62, -14), (134, 16, 36, 0),
        (-34, 100, 54, -4), (34, 108, 50, 10), (-12, 162, 46, 0), (38, 174, 36, 8), (8, 204, 46, -6),
        (-168, 5, 18, 0), (168, 5, 17, 0)]),
    # 扁長的小朵
    "cloud-c": dict(width=300, seed=23, main=[
        (-100, 14, 28, 0), (-60, 26, 40, -8), (-12, 22, 34, 6), (34, 40, 50, -4),
        (82, 24, 36, -10), (120, 11, 24, 0), (-134, 5, 15, 0), (6, 12, 34, -20)]),
}


def puffs(spec):
    """主雲團之外，在上緣與正面撒小球做出花椰菜狀。"""
    rng = np.random.default_rng(spec["seed"])
    out = [(np.array([x, d, z]), r) for x, z, r, d in spec["main"]]
    for x, z, r, d in spec["main"]:
        if r < 28:
            continue
        for _ in range(int(r / 8)):
            a = rng.uniform(-0.15, math.pi + 0.15)
            rr = r * rng.uniform(0.26, 0.46)
            toward = rng.uniform(-0.75, 0.2)
            v = np.array([math.cos(a) * math.sqrt(1 - toward * toward), toward,
                          math.sin(a) * math.sqrt(1 - toward * toward)])
            c = np.array([x, d, z]) + v * (r - rr * 0.38)
            out.append((c, rr))
    return out


def build(name):
    spec = SPECS[name]
    C.reset()
    balls = puffs(spec)
    xs = [c[0] - r for c, r in balls] + [c[0] + r for c, r in balls]
    k = (spec["width"] - 4) / (max(xs) - min(xs))  # 縮放到指定寬度
    cx = (max(xs) + min(xs)) / 2
    balls = [((c - [cx, 0, 0]) * k, r * k) for c, r in balls]

    ico = bpy.data.meshes.new("ico")
    import bmesh
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1)
    base_v = np.array([v.co for v in bm.verts])
    bm.faces.ensure_lookup_table()
    base_f = [[v.index for v in f.verts] for f in bm.faces]
    bm.free()
    verts, faces = [], []
    for c, r in balls:
        off = len(verts)
        verts += list(base_v * r + c)
        faces += [[off + i for i in f] for f in base_f]
    o = C.obj("cloud", verts, faces)
    mod = o.modifiers.new("r", "REMESH")
    mod.mode = "VOXEL"
    mod.voxel_size = 2.6
    sm = o.modifiers.new("s", "SMOOTH")
    sm.iterations, sm.factor = 7, 0.6
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
    o.modifiers.clear()
    o.data = me

    # 毛邊擾動＋平底（底部帶一點起伏）
    co, nm = C.vertex_normals(me)
    for i, p in enumerate(co):
        d = noise.noise(Vector(p / 15.0 + Vector((spec["seed"],) * 3)))
        co[i] = p + nm[i] * d * 1.8
    x, z = co[:, 0], co[:, 2]
    floor = 3.5 * np.sin(x / 53 + spec["seed"]) + 2 * np.sin(x / 21.0 + spec["seed"] * 2) - 2
    low = z < floor
    co[low, 2] = floor[low] + (z[low] - floor[low]) * 0.06
    me.vertices.foreach_set("co", co.ravel())
    me.update()
    for p in me.polygons:
        p.use_smooth = True
    co, nm = C.vertex_normals(me)

    # 大形體法線：最近的主雲團球心，讓明暗成大塊而不是一顆顆
    mains = [((np.array([mx, d, mz]) - [cx, 0, 0]) * k, r * k) for mx, mz, r, d in spec["main"]]
    score = np.stack([np.linalg.norm(co - c, axis=1) - r for c, r in mains], 1)
    w = np.exp(-(score - score.min(1, keepdims=True)) / 7.0)
    w /= w.sum(1, keepdims=True)
    big = np.zeros_like(co)
    for j, (c, r) in enumerate(mains):
        d = co - c
        d /= np.linalg.norm(d, axis=1, keepdims=True)
        big += d * w[:, j:j + 1]
    n = 0.42 * nm + 0.58 * big
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    light = C.LIGHT + np.array([0, 0, 0.18])
    light /= np.linalg.norm(light)
    shadow = C.cast_shadow(o, co, nm, light, spread=0.22)
    height = np.clip(co[:, 2] / (co[:, 2].max() * 0.75), 0, 1)
    wob = np.array([noise.noise(Vector(p / 26.0)) for p in co])
    v = n @ light - 0.32 * shadow + 0.55 * (height - 0.5) + 0.025 * wob
    # 底部一律藍灰
    thick = np.array([noise.noise(Vector((p[0] / 52.0, spec["seed"] * 1.7, 0))) for p in co])
    reach = np.clip(26 + 50 * thick, 10, 56)  # 底部陰影厚薄不一
    lump = np.array([noise.noise(Vector(p / 19.0)) for p in co])
    belly = np.clip((reach - co[:, 2] + 20 * lump) / reach, 0, 1)
    v -= (0.34 + 0.2 * np.clip(thick + .5, 0, 1)) * belly ** 1.3
    v = C.smooth_values(me, v, 6)
    C.set_attr(me, v)
    me.materials.clear()
    me.materials.append(C.ramp([
        (-0.34, "#8fabda"), (-0.27, "#a7c2ea"), (0.09, "#b4cdf0"), (0.13, "#cddff9"),
        (0.55, "#dcebfd"), (0.59, "#fbfdff"), (1.0, "#ffffff")], lo=-1.0, hi=1.0))

    top = co[:, 2].max()
    bottom = co[:, 2].min()
    w_px = spec["width"]
    h_px = int(math.ceil(top - bottom)) + 8
    img = C.shrink(C.render(-w_px / 2, -top - 4, w_px, h_px, name))
    return img.crop(img.getchannel("A").point(lambda a: 255 if a > 6 else 0).getbbox())
