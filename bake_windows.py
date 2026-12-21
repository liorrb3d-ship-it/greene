"""Bake window_quads + facade_grids into the lookup textures the viewer samples.

    python bake_windows.py            (reads and writes .\\assets only)
    python bake_windows.py --rectify out.png [label ...]   flat view of each facade, for mapping

window_clean_ids.png    R,G = window id (hi,lo, 0 = none), B = local t (top..bottom)
window_clean_alpha.png  R = glass (bars cut out), G = whole pane, B = local s (left..right)
window_clean_meta.json  per-id lit-in-07_night, kind (1 street, 2 TV, 3 distant) and quad keys
"""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance

HERE = Path(__file__).resolve().parent
A = HERE / "assets"
W, H = 4096, 2048
SS = 2                     # supersampling per axis


def load():
    cfg = json.loads((A / "config.json").read_text("utf-8"))
    d = np.array(Image.open(A / "mask_depth_rg.png").convert("RGB")).astype(np.float32)
    raw = d[..., 0] * 256 + d[..., 1]
    dist = np.minimum(raw, 65534) / 65534 * cfg["depth"]["max_m"]
    sky = raw > 65534.5
    fol = np.array(Image.open(A / "mask_foliage.png").convert("L"))
    return cfg, dist, sky, fol


def directions(u, v):
    lon, lat = (u - 0.5) * 2 * np.pi, (0.5 - v) * np.pi
    return np.stack([np.cos(lat) * np.sin(lon), np.sin(lat), -np.cos(lat) * np.cos(lon)], -1)


def fit_plane(u, v, dist, sky):
    """Robust fit of m in dot(m, dir) = 1/dist (exact for a plane) to the given samples."""
    px, py = (np.floor(u * W).astype(int)) % W, np.clip(np.floor(v * H).astype(int), 0, H - 1)
    ok = ~sky[py, px]
    d, r = directions(u[ok], v[ok]), 1.0 / np.maximum(dist[py, px][ok], 0.5)
    scale = np.median(1.0 / r) * 0.012 + 0.12            # metres of expected relief
    w = np.ones(len(r))
    for _ in range(12):
        m = np.linalg.lstsq(d * w[:, None], r * w, rcond=None)[0]
        miss = np.abs(1.0 / np.maximum(d @ m, 1e-4) - 1.0 / r)
        w = 1.0 / (1.0 + (miss / scale) ** 2)
    return m


class Facade:
    """A wall plane with a rectangle on it, in (s, t): s left to right, t top to bottom."""

    def __init__(self, f, dist, sky):
        quad = f["quad"]
        q = np.array(quad, float) / [W, H]
        du = (q[:, 0] - q[0, 0] + 0.5) % 1 - 0.5 + q[0, 0]
        g = np.linspace(0.02, 0.98, 25)
        s, t = [x.ravel() for x in np.meshgrid(g, g)]
        uu = (du[0] * (1 - s) + du[1] * s) * (1 - t) + (du[3] * (1 - s) + du[2] * s) * t
        vv = (q[0, 1] * (1 - s) + q[1, 1] * s) * (1 - t) + (q[3, 1] * (1 - s) + q[2, 1] * s) * t
        fit_u, fit_v = uu, vv
        if "fit" in f:                                   # cleaner samples for the plane, [x0,y0,x1,y1]
            x0, y0, x1, y1 = f["fit"]
            fit_u, fit_v = [a.ravel() for a in np.meshgrid(np.linspace(x0, x1, 25) / W, np.linspace(y0, y1, 25) / H)]
        self.m = fit_plane(fit_u, fit_v, dist, sky)
        if f.get("face") == "camera":                    # too far to fit: a wall facing the viewer
            px = (np.floor(uu * W).astype(int)) % W
            py = np.floor(vv * H).astype(int)
            solid = ~sky[py, px]
            mid = directions(uu.mean(), vv.mean())
            flat = np.array([mid[0], 0.0, mid[2]]) / np.hypot(mid[0], mid[2])
            depth = np.median(dist[py, px][solid] * (directions(uu, vv)[solid] @ flat))
            self.m = flat / depth
        n = self.m / np.linalg.norm(self.m)
        n = np.array([n[0], 0.0, n[2]])                  # walls are vertical
        n /= np.linalg.norm(n)
        pts = directions(du, q[:, 1])
        k = np.median(1.0 / np.maximum(pts @ self.m, 1e-4) * (pts @ n))
        self.n, self.k = n, k                            # plane: dot(n, P) = k
        P = pts * (k / (pts @ n))[:, None]
        right = np.cross(n, [0.0, 1.0, 0.0])
        if (P[1] - P[0]) @ right < 0:
            right = -right
        self.right = right
        a, b = P @ right, P[:, 1]
        self.a0, self.a1 = (a[0] + a[3]) / 2, (a[1] + a[2]) / 2
        self.b0, self.b1 = (b[0] + b[1]) / 2, (b[2] + b[3]) / 2
        self.du, self.v = du, q[:, 1]

    def bounds(self):
        """Pixel box that certainly contains the rectangle (its edges curve in the pano)."""
        s = np.linspace(0, 1, 40)
        e = np.concatenate([np.stack([s, 0 * s], 1), np.stack([s, 0 * s + 1], 1),
                            np.stack([0 * s, s], 1), np.stack([0 * s + 1, s], 1)])
        u, v = self.to_uv(e[:, 0], e[:, 1])
        u = (u - self.du[0] + 0.5) % 1 - 0.5 + self.du[0]
        return (int(np.floor(u.min() * W)), int(np.floor(v.min() * H)),
                int(np.ceil(u.max() * W)) + 1, int(np.ceil(v.max() * H)) + 1)

    def point(self, s, t):
        a = self.a0 + (self.a1 - self.a0) * s
        b = self.b0 + (self.b1 - self.b0) * t
        base = self.n * self.k
        return (base + np.multiply.outer(a - base @ self.right, self.right)
                + np.multiply.outer(b - base[1], [0.0, 1.0, 0.0]))

    def to_uv(self, s, t):
        P = self.point(s, t)
        P = P / np.linalg.norm(P, axis=-1, keepdims=True)
        return (np.arctan2(P[..., 0], -P[..., 2]) / (2 * np.pi) + 0.5) % 1, 0.5 - np.arcsin(P[..., 1]) / np.pi

    def to_st(self, u, v):
        d = directions(u, v)
        den = d @ self.n
        ref = self.k / np.where(np.abs(den) < 1e-6, 1e-6, den)
        P = d * ref[..., None]
        s = (P @ self.right - self.a0) / (self.a1 - self.a0)
        t = (P[..., 1] - self.b0) / (self.b1 - self.b0)
        return s, t, np.where(ref > 0, ref, -1)


def intervals(spec):
    """[[from,to],...] as given, or {"n", "fill", "from", "to"} for a regular grid."""
    if isinstance(spec, list):
        return spec
    a, b = spec.get("from", 0.0), spec.get("to", 1.0)
    step = (b - a) / spec["n"]
    pad = step * (1 - spec["fill"]) / 2
    return [[a + i * step + pad, a + (i + 1) * step - pad] for i in range(spec["n"])]


def bars(q, at, size_px):
    out = np.zeros_like(q)
    for p in at:
        out = np.maximum(out, 1 - np.clip((np.abs(q - p) * size_px - 0.9) / 1.0, 0, 1))
    return out


def dark_windows(f, luma, dist, sky, fol, owned):
    """Facades too foreshortened for a grid: take the dark panes of the noon render itself."""
    p = np.array(f["quad"], float)
    x0, y0 = np.floor(p.min(0)).astype(int)
    x1, y1 = np.ceil(p.max(0)).astype(int)
    pad = 9
    big = luma[y0 - pad:y1 + pad, x0 - pad:x1 + pad]
    integral = np.pad(big, ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    k = 2 * pad + 1
    mean = (integral[k:, k:] - integral[:-k, k:] - integral[k:, :-k] + integral[:-k, :-k]) / k ** 2
    h, w = y1 - y0, x1 - x0
    inside = Image.new("1", (w, h))
    ImageDraw.Draw(inside).polygon([(a - x0, b - y0) for a, b in p], fill=1)
    part = np.s_[y0:y1, x0:x1]
    mask = ((luma[part] < mean[:h, :w] - f.get("darker", 0.09)) & np.array(inside)
            & ~sky[part] & (fol[part] < 128) & ~owned[part])
    seen = np.zeros_like(mask)
    for sy, sx in zip(*np.nonzero(mask)):
        if seen[sy, sx]:
            continue
        seen[sy, sx] = True
        stack, pts = [(sy, sx)], []
        while stack:
            cy, cx = stack.pop()
            pts.append((cy, cx))
            for ny, nx in ((cy + 1, cx), (cy - 1, cx), (cy, cx + 1), (cy, cx - 1)):
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    stack.append((ny, nx))
        ys, xs = np.array(pts).T
        bw, bh = np.ptp(xs) + 1, np.ptp(ys) + 1
        if not (8 <= len(pts) <= 220 and 2 <= bw <= 14 and bh >= bw and bh <= 34 and len(pts) > 0.62 * bw * bh):
            continue
        # light the pane as a clean upright rectangle with soft edges, not as the ragged dark blob
        gx, gy = np.meshgrid(np.arange(bw), np.arange(bh))
        gx, gy = gx.ravel(), gy.ravel()
        ax, ay = gx + xs.min() + x0, gy + ys.min() + y0
        cov = 0.8 * np.where((gx == 0) | (gx == bw - 1), 0.6, 1.0) * np.where((gy == 0) | (gy == bh - 1), 0.6, 1.0)
        keep = ~sky[ay, ax] & (fol[ay, ax] < 128) & ~owned[ay, ax]
        yield ax[keep], ay[keep], cov[keep], ((gx + 0.5) / bw)[keep], ((gy + 0.5) / bh)[keep]


def fill_specks(vis, inside, largest=14):
    """Seen-through glass and depth noise leave tiny holes; real railings are long and stay."""
    holes = (vis < 0.6) & inside
    seen = np.zeros_like(holes)
    h, w = holes.shape
    for sy, sx in zip(*np.nonzero(holes)):
        if seen[sy, sx]:
            continue
        seen[sy, sx] = True
        stack, pts = [(sy, sx)], []
        while stack:
            cy, cx = stack.pop()
            pts.append((cy, cx))
            for ny in (cy - 1, cy, cy + 1):
                for nx in (cx - 1, cx, cx + 1):
                    if 0 <= ny < h and 0 <= nx < w and holes[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        stack.append((ny, nx))
        if len(pts) <= largest:
            for p in pts:
                vis[p] = 1.0
    return vis


def rectify(out, labels):
    cfg, dist, sky, _ = load()
    noon = np.array(Image.open(A / "03_noon.webp").convert("RGB"))
    night = np.array(Image.open(A / "07_night.webp").convert("RGB"))
    tiles = []
    for f in cfg["facade_grids"]:
        if f.get("auto"):
            continue
        if labels and f["label"] not in labels:
            continue
        fc = Facade(f, dist, sky)
        wm, hm = abs(fc.a1 - fc.a0), abs(fc.b0 - fc.b1)
        hpx = 620
        wpx = int(np.clip(hpx * wm / hm, 120, 900))
        s, t = np.meshgrid((np.arange(wpx) + .5) / wpx, (np.arange(hpx) + .5) / hpx)
        u, v = fc.to_uv(s, t)
        px, py = (u * W).astype(int) % W, np.clip((v * H).astype(int), 0, H - 1)
        pair = []
        for src, gain in ((noon, 1.0), (night, 1.4)):
            im = ImageEnhance.Brightness(Image.fromarray(src[py, px])).enhance(gain)
            dr = ImageDraw.Draw(im)
            for k in range(1, 10):
                dr.line([(wpx * k / 10, 0), (wpx * k / 10, 9)], fill=(0, 255, 255), width=2)
                dr.line([(0, hpx * k / 10), (9, hpx * k / 10)], fill=(255, 255, 0), width=2)
            for c0, c1 in intervals(f.get("cols", [])):
                for r0, r1 in intervals(f.get("rows", [])):
                    dr.rectangle([c0 * wpx, r0 * hpx, c1 * wpx, r1 * hpx], outline=(255, 0, 255))
            pair.append(im)
        tile = Image.new("RGB", (wpx * 2 + 8, hpx + 16), (40, 0, 40))
        tile.paste(pair[0], (0, 16))
        tile.paste(pair[1], (wpx + 8, 16))
        ImageDraw.Draw(tile).text((2, 2), f"{f['label']}  {wm:.1f} x {hm:.1f} m", fill=(255, 255, 0))
        tiles.append(tile)
    width = 1900
    x = y = row = 0
    places = []
    for t_ in tiles:
        if x + t_.width > width and x:
            x, y, row = 0, y + row + 8, 0
        places.append((x, y))
        x += t_.width + 12
        row = max(row, t_.height)
    sheet = Image.new("RGB", (width, y + row), (0, 0, 0))
    for t_, p in zip(tiles, places):
        sheet.paste(t_, p)
    sheet.save(out)


def bake():
    cfg, dist, sky, fol = load()
    night = np.array(Image.open(A / "07_night.webp").convert("RGB")).astype(np.float32) / 255
    luma = night @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    ids = np.zeros((H, W), np.int32)
    glass = np.zeros((H, W), np.float32)
    pane = np.zeros((H, W), np.float32)
    sm = np.zeros((H, W), np.float32)
    tm = np.zeros((H, W), np.float32)
    lit, kind, keys = [0], [0], []
    tone = [0]
    # weights of: tungsten, soft warm, neutral, cool LED, fluorescent, pale blue
    weights = {"distant": [0.28, 0.27, 0.14, 0.19, 0.06, 0.06], "street": [0.50, 0.31, 0.12, 0.05, 0.0, 0.02],
               **cfg["windows"].get("tone_weights", {})}
    rng = np.random.default_rng(cfg["windows"].get("tone_seed", 7))

    def draw(group):
        w = np.array(weights[group], float)
        return int(rng.choice(6, p=w / w.sum()))
    off = (np.arange(SS) + 0.5) / SS

    def commit(x, y, cov_pane, cov_glass, s, t, natural, k, shade=None):
        """x, y: pixel index arrays; coverage and local coords per pixel."""
        i = len(lit)
        keep = cov_pane > 0.02
        x, y = x[keep] % W, y[keep]
        ids[y, x] = i
        pane[y, x], glass[y, x] = cov_pane[keep], cov_glass[keep]
        sm[y, x], tm[y, x] = s[keep], t[keep]
        lit.append(int(natural))
        kind.append(k)
        tone.append(draw("distant" if k == 3 else "street") if shade is None else shade)
        return i

    def looks_lit(x, y, weight, k):
        vals = luma[y, x % W][weight > 0.5]
        if not len(vals):
            return False
        return np.percentile(vals, 75) > (0.42 if k == 3 else 0.30)

    noon = np.array(Image.open(A / "03_noon.webp").convert("RGB")).astype(np.float32) / 255
    noon_luma = noon @ np.array([0.2126, 0.7152, 0.0722], np.float32)

    # ---- facade grids first, so hand quads win where they overlap
    owned = np.zeros((H, W), bool)
    for q in cfg["window_quads"]:
        pts = np.array(q["quad"]) * [W, H]
        im = Image.new("1", (W, H))
        ImageDraw.Draw(im).polygon([tuple(p) for p in pts], fill=1)
        owned |= np.array(im)
    counts = {"street": len(cfg["window_quads"]), "distant": 0, "quads": len(cfg["window_quads"])}
    for f in cfg["facade_grids"]:
        if f.get("auto"):
            for px, py, cov_, s_, t_ in dark_windows(f, noon_luma, dist, sky, fol, owned):
                commit(px, py, cov_, cov_, s_, t_, looks_lit(px, py, cov_, 1), 1)
                counts["street"] += 1
            continue
        fc = Facade(f, dist, sky)
        distant = f.get("group") == "distant"
        x0, y0, x1, y1 = fc.bounds()
        xs, ys = np.meshgrid(np.arange(x0, x1), np.arange(max(y0, 0), min(y1, H)))
        cov, cs, ct = np.zeros(xs.shape), np.zeros(xs.shape), np.zeros(xs.shape)
        col = np.full(xs.shape, -1)
        row = np.full(xs.shape, -1)
        cols, rows = intervals(f["cols"]), intervals(f["rows"])
        ref_mid = None
        for ox in off:
            for oy in off:
                s, t, ref = fc.to_st((xs + ox) / W, (ys + oy) / H)
                for ci, (c0, c1) in enumerate(cols):
                    for ri, (r0, r1) in enumerate(rows):
                        m = (s >= c0) & (s < c1) & (t >= r0) & (t < r1) & (ref > 0)
                        if not m.any():
                            continue
                        cov[m] += 1.0 / SS ** 2
                        col[m], row[m] = ci, ri
                        cs[m], ct[m] = (s[m] - c0) / (c1 - c0), (t[m] - r0) / (r1 - r0)
                ref_mid = ref
        # clip to the wall itself: no sky, nothing in front, nothing far behind
        px, py = xs % W, ys
        dd = dist[py, px]
        front = f.get("front", max(0.3, float(np.median(ref_mid)) * 0.006))
        back = f.get("back", max(3.0 if distant else 8.0, float(np.median(ref_mid)) * 0.04))   # rooms behind glass
        vis = np.clip((dd - ref_mid + front * 1.6) / (front * 0.6), 0, 1)
        vis *= (dd < ref_mid + back) & (fol[py, px] < 128)
        vis = fill_specks(vis, cov > 0.5)
        if f.get("solid"):                  # nothing thin hangs in front of this wall: close 1-2 px slivers
            for gap in (1, 2):
                both = np.minimum(np.roll(vis, gap, 1), np.roll(vis, -gap, 1))
                vis = np.where(cov > 0.5, np.maximum(vis, both), vis)
        vis *= ~sky[py, px] & ~owned[py, px]
        # floors of a distant tower often share their lighting; the rest of the rooms differ
        floor = [draw("distant") for _ in rows]
        for ci in range(len(cols)):
            for ri in range(len(rows)):
                if [ci, ri] in f.get("skip", []):
                    continue
                m = (col == ci) & (row == ri) & (cov > 0)
                total = cov[m].sum()
                if total < 3 or (cov[m] * vis[m]).sum() < total * f.get("min_visible", 0.45):
                    continue
                if distant and (cov[m] * vis[m]).sum() > 0.75 * total:      # mostly clear: keep it a rectangle
                    vis[m] = (~sky[py, px])[m]
                c = (cov * vis)[m]
                c0, c1 = cols[ci]
                r0, r1 = rows[ri]
                wpx = max(c.size and np.ptp(px[m]) + 1, 1)
                hpx = max(np.ptp(py[m]) + 1, 1)
                e = np.minimum(np.minimum(cs[m], 1 - cs[m]) * wpx, np.minimum(ct[m], 1 - ct[m]) * hpx)
                feather = np.clip(e / (1.0 if distant else 2.5), 0, 1) if min(wpx, hpx) > 4 else 1.0
                cp = c * feather
                bar = np.maximum(bars(cs[m], f.get("v", []), wpx), bars(ct[m], f.get("h", []), hpx))
                if min(wpx, hpx) < 7:
                    bar = bar * 0
                k = 2 if [ci, ri] in f.get("tv", []) else (3 if distant else 1)
                commit(px[m], py[m], cp, cp * (1 - 0.85 * bar), cs[m], ct[m], looks_lit(px[m], py[m], c, k), k,
                       floor[ri] if distant and rng.random() < 0.55 else None)
                counts["distant" if distant else "street"] += 1

    # ---- hand quads (perspective quads in the pano), with the same wall-plane occlusion test
    for q in cfg["window_quads"]:
        p = np.array(q["quad"]) * [W, H]
        du = (p[:, 0] - p[0, 0] + W / 2) % W - W / 2 + p[0, 0]
        p = np.stack([du, p[:, 1]], 1)
        centre = p.mean(0)
        ring = []
        for e in range(4):
            for k in range(6):
                pt = p[e] + (p[(e + 1) % 4] - p[e]) * k / 6
                ring.append(centre + (pt - centre) * (1 + 7 / max(1, np.linalg.norm(pt - centre))))
        ring = np.array(ring) / [W, H]
        m_ = fit_plane(ring[:, 0], ring[:, 1], dist, sky)
        x0, y0 = np.floor(p.min(0)).astype(int)
        x1, y1 = np.ceil(p.max(0)).astype(int) + 1
        xs, ys = np.meshgrid(np.arange(x0, x1), np.arange(y0, y1))
        cov, cs, ct = np.zeros(xs.shape), np.zeros(xs.shape), np.zeros(xs.shape)
        wpx = (np.linalg.norm(p[1] - p[0]) + np.linalg.norm(p[2] - p[3])) / 2
        hpx = (np.linalg.norm(p[3] - p[0]) + np.linalg.norm(p[2] - p[1])) / 2
        a_, b_, c_, d_ = p
        for ox in off:
            for oy in off:
                pt = np.stack([xs + ox, ys + oy], -1)
                # Newton iterations for the inverse bilinear map
                s = np.full(xs.shape, 0.5)
                t = np.full(xs.shape, 0.5)
                for _ in range(8):
                    f_ = (a_ + (b_ - a_) * s[..., None] + (d_ - a_) * t[..., None]
                          + (a_ - b_ + c_ - d_) * (s * t)[..., None] - pt)
                    js = (b_ - a_) + (a_ - b_ + c_ - d_) * t[..., None]
                    jt = (d_ - a_) + (a_ - b_ + c_ - d_) * s[..., None]
                    det = js[..., 0] * jt[..., 1] - js[..., 1] * jt[..., 0]
                    det = np.where(np.abs(det) < 1e-9, 1e-9, det)
                    s = s - (f_[..., 0] * jt[..., 1] - f_[..., 1] * jt[..., 0]) / det
                    t = t - (js[..., 0] * f_[..., 1] - js[..., 1] * f_[..., 0]) / det
                inside = (s >= 0) & (s <= 1) & (t >= 0) & (t <= 1)
                cov[inside] += 1.0 / SS ** 2
                cs[inside], ct[inside] = s[inside], t[inside]
        px, py = xs % W, ys
        ref = 1.0 / np.maximum(directions((xs + 0.5) / W, (ys + 0.5) / H) @ m_, 1e-4)
        vis = np.clip((dist[py, px] - ref + 0.5) / 0.25, 0, 1) * (1 - fol[py, px] / 255)
        vis = fill_specks(vis, cov > 0.5)
        e = np.minimum(np.minimum(cs, 1 - cs) * wpx, np.minimum(ct, 1 - ct) * hpx)
        cp = cov * vis * np.clip(e / 3.0, 0, 1)
        bar = np.maximum(bars(cs, q.get("v", []), wpx), bars(ct, q.get("h", []), hpx))
        m = cov > 0
        i = commit(px[m], py[m], cp[m], (cp * (1 - 0.85 * bar))[m], cs[m], ct[m],
                   q.get("lit", 0), 2 if q.get("tv") else 1)
        keys.append({"id": i, "quad": q["quad"]})

    ids_rgb = np.stack([ids >> 8, ids & 255, np.round(tm * 255)], -1).astype(np.uint8)
    alpha = np.stack([np.round(glass * 255), np.round(pane * 255), np.round(sm * 255)], -1).astype(np.uint8)
    Image.fromarray(ids_rgb).save(A / "window_clean_ids.png", optimize=True)
    Image.fromarray(alpha).save(A / "window_clean_alpha.png", optimize=True)
    meta = {"count": len(lit) - 1, "lit": lit, "kind": kind, "tone": tone, "quads": keys, "breakdown": counts}
    (A / "window_clean_meta.json").write_text(json.dumps(meta, separators=(",", ":")), "utf-8")
    stamp_build()
    print(f"baked {meta['count']} windows: {counts}, lit in 07_night: {sum(lit)}, "
          f"TV: {kind.count(2)}")


def stamp_build():
    """config.build = hash of every image; the viewer adds it to their URLs so none is served stale."""
    digest = hashlib.sha1()
    for p in sorted(A.iterdir()):
        if p.suffix in (".png", ".webp") or p.name == "window_clean_meta.json":
            digest.update(p.name.encode() + p.read_bytes())
    path = A / "config.json"
    cfg = json.loads(path.read_text("utf-8"))
    cfg["build"] = digest.hexdigest()[:10]
    path.write_text(json.dumps(cfg, indent=1), "utf-8")


if __name__ == "__main__":
    if "--rectify" in sys.argv:
        i = sys.argv.index("--rectify")
        rectify(sys.argv[i + 1], sys.argv[i + 2:])
    else:
        bake()
