"""共用工具：場景、賽璐珞材質、建模、算圖與後處理。

座標約定：世界單位＝母圖像素；X＝畫面 x，Z＝-畫面 y，Y＝深度（負值較靠近鏡頭）。
"""
import math
import os
import tempfile

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
LAYERS = os.path.join(HERE, "..", "layers")
RAW = os.environ.get("RAW_DIR") or os.path.join(tempfile.gettempdir(), "blender-sea-raw")
SS = 2  # 超取樣倍率
HORIZON = 505

# 全部圖層共用的光向：右上方偏前
LIGHT = np.array([0.62, -0.46, 0.63])
LIGHT /= np.linalg.norm(LIGHT)
# 日出：太陽在右側海平線，光近乎水平、略由下往上
SUNRISE = np.array([0.91, -0.40, -0.09])
SUNRISE /= np.linalg.norm(SUNRISE)


# ---------- 場景與材質 ----------

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    _mats.clear()
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    s.cycles.device = "CPU"
    s.cycles.samples = 12
    s.cycles.use_denoising = False
    s.cycles.use_adaptive_sampling = False
    s.cycles.filter_width = 1.2
    s.cycles.max_bounces = 0
    s.cycles.transparent_max_bounces = 64
    s.render.film_transparent = True
    s.render.dither_intensity = 0.0
    s.view_settings.view_transform = "Standard"
    s.render.image_settings.file_format = "PNG"
    s.render.image_settings.color_mode = "RGBA"


def rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))


def lin(h):
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb(h))


_mats = {}


def _finish(nt, color_socket, alpha=1.0, alpha_socket=None, cull=False):
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(color_socket, em.inputs["Color"])
    if alpha >= 1 and alpha_socket is None and not cull:
        nt.links.new(em.outputs[0], out.inputs["Surface"])
        return
    mix = nt.nodes.new("ShaderNodeMixShader")
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    nt.links.new(tr.outputs[0], mix.inputs[1])
    nt.links.new(em.outputs[0], mix.inputs[2])
    mix.inputs[0].default_value = alpha
    if cull:  # 反面外殼描邊用：只畫背面
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        nt.links.new(geo.outputs["Backfacing"], mix.inputs[0])
    if alpha_socket is not None:
        nt.links.new(alpha_socket, mix.inputs[0])
    nt.links.new(mix.outputs[0], out.inputs["Surface"])


def _new_mat():
    m = bpy.data.materials.new("m")
    m.use_nodes = True
    m.node_tree.nodes.clear()
    return m


def flat(color, alpha=1.0, cull=False):
    key = (color, alpha, cull)
    if key not in _mats:
        m = _new_mat()
        nt = m.node_tree
        c = nt.nodes.new("ShaderNodeRGB")
        c.outputs[0].default_value = (*lin(color), 1)
        _finish(nt, c.outputs[0], alpha, cull=cull)
        _mats[key] = m
    return _mats[key]


def ramp(stops, lo=0.0, hi=1.0, attr="v", interp="LINEAR", alpha_stops=None):
    """依頂點屬性上色。stops=[(值, 色)]；兩個很近的值就是清楚的色階邊界。"""
    m = _new_mat()
    nt = m.node_tree
    a = nt.nodes.new("ShaderNodeAttribute")
    a.attribute_name = attr
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = lo
    mr.inputs["From Max"].default_value = hi
    nt.links.new(a.outputs["Fac"], mr.inputs["Value"])

    def make(items, to_rgba):
        cr = nt.nodes.new("ShaderNodeValToRGB")
        cr.color_ramp.interpolation = interp
        els = cr.color_ramp.elements
        while len(els) < len(items):
            els.new(0.5)
        for el, (pos, val) in zip(els, items):
            el.position = (pos - lo) / (hi - lo)
        for el, (pos, val) in zip(els, items):
            el.color = to_rgba(val)
        nt.links.new(mr.outputs[0], cr.inputs["Fac"])
        return cr

    cr = make(stops, lambda c: (*lin(c), 1))
    alpha_socket = None
    if alpha_stops:
        ar = make(alpha_stops, lambda v: (v, v, v, 1))
        alpha_socket = ar.outputs["Color"]
    _finish(nt, cr.outputs["Color"], alpha_socket=alpha_socket)
    return m


# ---------- 建模 ----------

def obj(name, verts, faces, mat=None, values=None, smooth=False):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in verts], [], faces)
    me.update()
    if values is not None:
        set_attr(me, values)
    if smooth:
        for p in me.polygons:
            p.use_smooth = True
    if mat:
        me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    return o


def set_attr(me, values, name="v"):
    att = me.attributes.get(name) or me.attributes.new(name, "FLOAT", "POINT")
    att.data.foreach_set("value", np.asarray(values, dtype=np.float32))


def poly(points, color, depth=0.0, alpha=1.0):
    """平面多邊形；points 是畫面座標 (x, y)。"""
    verts = [(x, depth, -y) for x, y in points]
    return obj("p", verts, [list(range(len(verts)))], flat(color, alpha))


def stroke(points, width, color, depth=0.0, alpha=1.0, taper=False):
    """沿折線鋪一條色帶；taper=True 兩端收尖。"""
    pts = np.array(points, float)
    n = len(pts)
    verts = []
    for i in range(n):
        d = pts[min(i + 1, n - 1)] - pts[max(i - 1, 0)]
        d /= (np.linalg.norm(d) or 1)
        nrm = np.array([-d[1], d[0]])
        w = width / 2
        if taper:
            w *= max(0.08, math.sin(math.pi * (i + 0.15) / (n - 0.7)))
        for s in (1, -1):
            p = pts[i] + nrm * w * s
            verts.append((p[0], depth, -p[1]))
    faces = [[2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2] for i in range(n - 1)]
    return obj("s", verts, faces, flat(color, alpha))


def ellipse(cx, cy, rx, ry, n=28, a0=0.0, a1=2 * math.pi):
    return [(cx + rx * math.cos(a0 + (a1 - a0) * i / n), cy - ry * math.sin(a0 + (a1 - a0) * i / n))
            for i in range(n if a1 - a0 >= 6.28 else n + 1)]


def grid(xs, ys, depth, values, mat):
    """規則網格（畫面座標）；depth/values 是 (len(ys), len(xs)) 陣列。"""
    nx, ny = len(xs), len(ys)
    X, Y = np.meshgrid(xs, ys)
    verts = np.stack([X, np.broadcast_to(depth, X.shape), -Y], -1).reshape(-1, 3)
    idx = np.arange(nx * ny).reshape(ny, nx)
    a, b, c, d = idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:], idx[:-1, :-1]
    faces = np.stack([a, b, c, d], -1).reshape(-1, 4).tolist()
    return obj("g", verts, faces, mat, np.asarray(values).reshape(-1), smooth=True)


def vertex_normals(me):
    n = len(me.vertices)
    co = np.empty(n * 3)
    me.vertices.foreach_get("co", co)
    nm = np.array([v.normal for v in me.vertices])
    return co.reshape(n, 3), nm


def smooth_values(me, v, rounds):
    """沿邊平均頂點值，讓明暗邊界圓潤。"""
    e = np.empty(len(me.edges) * 2, dtype=np.int32)
    me.edges.foreach_get("vertices", e)
    e = e.reshape(-1, 2)
    deg = np.bincount(e.ravel(), minlength=len(v)).clip(1)
    for _ in range(rounds):
        acc = np.bincount(e[:, 0], v[e[:, 1]], len(v)) + np.bincount(e[:, 1], v[e[:, 0]], len(v))
        v = 0.5 * v + 0.5 * acc / deg
    return v


def cast_shadow(o, co, normals, light=LIGHT, spread=0.12, others=()):
    """每個頂點朝光源打幾條射線，回傳被遮住的比例 0–1。"""
    verts, polys = [], []
    for ob in (o, *others):
        base = len(verts)
        mw = ob.matrix_world
        verts += [mw @ v.co for v in ob.data.vertices]
        polys += [[base + i for i in p.vertices] for p in ob.data.polygons]
    tree = BVHTree.FromPolygons(verts, polys)
    L = Vector(light)
    side = L.orthogonal().normalized()
    up = L.cross(side)
    dirs = [(L + side * spread * math.cos(a) + up * spread * math.sin(a)).normalized()
            for a in (0.3, 2.4, 4.5)] + [L.normalized()]
    mw = o.matrix_world
    out = np.zeros(len(co))
    for i, (p, n) in enumerate(zip(co, normals)):
        start = mw @ Vector(p) + Vector(n) * 1.5
        out[i] = sum(tree.ray_cast(start, d)[0] is not None for d in dirs) / len(dirs)
    return out


def value_noise(x, y, cell, period=None, seed=0):
    """value noise；給 period 時 x 方向以整數格循環。回傳 0–1。"""
    rng = np.random.default_rng(seed)
    table = rng.random((256, 256))
    if period:
        n = max(1, round(period / cell))
        fx = np.asarray(x, float) / (period / n)
    else:
        n = 256
        fx = np.asarray(x, float) / cell
    fy = np.asarray(y, float) / cell
    fx, fy = np.broadcast_arrays(fx, fy)
    ix, iy = np.floor(fx).astype(int), np.floor(fy).astype(int)
    tx, ty = fx - ix, fy - iy
    tx, ty = tx * tx * (3 - 2 * tx), ty * ty * (3 - 2 * ty)
    g = lambda i, j: table[(i % n) % 256, j % 256]
    a = g(ix, iy) * (1 - tx) + g(ix + 1, iy) * tx
    b = g(ix, iy + 1) * (1 - tx) + g(ix + 1, iy + 1) * tx
    return a * (1 - ty) + b * ty


# ---------- 算圖 ----------

def render(x0, y0, w, h, name):
    """算出畫面上的矩形區域，回傳 2 倍大的 RGBA 影像。"""
    s = bpy.context.scene
    cam = bpy.data.cameras.new("c")
    cam.type = "ORTHO"
    cam.ortho_scale = max(w, h)
    cam.clip_end = 20000
    c = bpy.data.objects.new("c", cam)
    s.collection.objects.link(c)
    c.location = (x0 + w / 2, -5000, -(y0 + h / 2))
    c.rotation_euler = (math.radians(90), 0, 0)
    s.camera = c
    s.render.resolution_x = int(w * SS)
    s.render.resolution_y = int(h * SS)
    os.makedirs(RAW, exist_ok=True)
    s.render.filepath = os.path.join(RAW, name + ".png")
    bpy.ops.render.render(write_still=True)
    return Image.open(s.render.filepath).convert("RGBA")


def shrink(img):
    """預乘 alpha 後縮小，避免邊緣發黑。"""
    return img.convert("RGBa").resize((img.width // SS, img.height // SS), Image.LANCZOS).convert("RGBA")


def save_webp(img, name, quality=82, alpha_quality=90, opaque=False, tile=False):
    os.makedirs(LAYERS, exist_ok=True)
    path = os.path.join(LAYERS, name + ".webp")
    img = img.convert("RGB" if opaque else "RGBA")
    args = dict(quality=quality, method=6)
    if opaque:
        args["use_sharp_yuv"] = True
    else:
        args["alpha_quality"] = alpha_quality
    if tile:
        _best_cut(img, path, args)
    else:
        img.save(path, "WEBP", **args)
    return path


def _best_cut(img, path, args, tries=160):
    """週期圖層任何直線都能當接縫：水平平移後壓縮，挑左右銜接最不明顯的切法。"""
    src = np.asarray(img)
    best = None
    for k in range(tries):
        shift = k * src.shape[1] // tries + k % 7
        Image.fromarray(np.roll(src, shift, axis=1), img.mode).save(path, "WEBP", **args)
        a = np.asarray(Image.open(path).convert("RGBA").convert("RGBa"), float)
        adj = np.abs(np.diff(a, axis=1)).mean((0, 2))
        score = np.abs(a[:, 0] - a[:, -1]).mean() / np.percentile(adj, 95)
        if best is None or score < best[0]:
            with open(path, "rb") as f:
                best = (score, f.read())
    with open(path, "wb") as f:
        f.write(best[1])
