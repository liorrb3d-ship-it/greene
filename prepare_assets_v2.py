"""Build web assets for the Greene St 360 viewer from a pano render folder.

    python prepare_assets_v2.py [--src ..\\renders\\pano_cubemap_8k_v2]

The source folder is only ever read. Output goes to .\\assets (lowercase names).
The cleanup boxes and anchors below are tied to the camera position of the
pano_cubemap_8k_v2 render; re-check them if the camera moves.
"""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

import bake_windows
import sky_blend

Image.MAX_IMAGE_PIXELS = None
HERE = Path(__file__).resolve().parent
OUT = HERE / "assets"
W, H = 4096, 2048

# [x0, y0, x1, y1] in 4096x2048 pixels, x1/y1 exclusive
FOLIAGE_CLEAN = [
    ("sticker-covered street canister", [226, 1236, 251, 1274]),
    ("teal-green parked car down Greene St", [2029, 1064, 2050, 1078]),
    ("traffic-light green lens", [3844, 1068, 3850, 1075]),
    ("green sign blade beside traffic light", [3825, 1050, 3840, 1056]),
    ("green street sign at far corner", [3983, 1092, 3994, 1098]),
]
GROUND_CLEAN = [
    ("150 Greene door, both glass panes", [1074, 1360, 1192, 1452]),
    ("storefront glass sliver A", [1394, 1318, 1401, 1422]),
    ("storefront glass sliver B", [1506, 1222, 1515, 1390]),
    ("storefront glass sliver C", [1590, 1240, 1600, 1350]),
    ("storefront glass sliver D", [1655, 1255, 1667, 1330]),
    ("storefront glass sliver E", [1777, 1185, 1790, 1270]),
    ("storefront glass sliver F", [1808, 1188, 1818, 1258]),
    ("doorway interior by W Houston sign", [2655, 1312, 2688, 1358]),
    ("shop window interior floor", [2720, 1334, 2804, 1404]),
    ("glass-block window interior", [2865, 1352, 2948, 1372]),
    ("corner cafe door glass", [3657, 1258, 3692, 1340]),
    ("corner cafe glass sliver", [3614, 1262, 3625, 1346]),
    ("corner cafe window plant shelf", [3728, 1278, 3742, 1300]),
]
# islands above any of these are lit walls / merged tower grids, never toggled
MAX_AREA, MAX_W, MAX_H = 900, 64, 128

# the only UE5 window-delta islands kept: window grids on two distant towers [x0, y0, x1, y1].
# Everything nearer was fire escapes, railings, cornices and lighting noise; see window_quads.json.
DISTANT_WINDOW_BOXES = [[2070, 815, 2105, 875], [2018, 920, 2062, 980]]

# verified against the 07_night pano; u = x/4096, v = y/2048
ANCHORS = {
    "initial_view": {"label": "Initial view (down Greene St)", "u": 0.50, "v": 0.50},
    "lamp_globe": {"label": "Faulty streetlamp globe", "u": 0.9053, "v": 0.4718, "radius_deg": 1.95},
    "lamp_spill": {"label": "Lamp sidewalk spill", "u": 0.8880, "v": 0.7050, "radius_m": 4.5},
    "signal_red": {"label": "Traffic light - red", "u": 0.93900, "v": 0.51270, "radius_deg": 0.45},
    "signal_amber": {"label": "Traffic light - amber", "u": 0.93900, "v": 0.51800, "radius_deg": 0.45, "quad": [[0.93799, 0.50989], [0.94116, 0.50989], [0.94116, 0.52637], [0.93799, 0.52637]]},
    "signal_green": {"label": "Traffic light - green", "u": 0.93905, "v": 0.52310, "radius_deg": 0.45},
    "ped_right": {"label": "Pedestrian signal (u 0.95)", "u": 0.9522, "v": 0.5776, "radius_deg": 0.75,
                  "quad": [[0.95063, 0.57495], [0.954, 0.57534], [0.95395, 0.58013], [0.95063, 0.57974]]},
    "ped_left": {"label": "Pedestrian signal (u 0.05)", "u": 0.0428, "v": 0.5783, "radius_deg": 0.75,
                  "quad": [[0.04275, 0.5749], [0.04338, 0.57549], [0.04333, 0.58057], [0.04275, 0.58018]]},
    "chimney_smoke": {"label": "Rooftop chimney smoke", "u": 0.5847, "v": 0.3496},
}


# streetlamp globes that scatter light in night rain; the first is the faulty one
HALOS = {"strength": 1.0, "lamps": [{"u": 0.9053, "v": 0.4718, "dist_m": 6.2}, {"u": 0.4756, "v": 0.4917, "dist_m": 21.6}, {"u": 0.5159, "v": 0.4951, "dist_m": 42.9}, {"u": 0.0156, "v": 0.4961, "dist_m": 51.2}, {"u": 0.4941, "v": 0.4971, "dist_m": 67.8}, {"u": 0.9946, "v": 0.4971, "dist_m": 71.1}]}


# lights on a few parked vehicles: lamp lenses are (u, v) segments
CAR_LIGHTS = {'carLightsOpacity': 1.0, 'camera_height_m': 6.92, 'lamp_height_m': 0.75, 'cars': [{'id': 'navy_sedan', 'type': 'taillight', 'intensity': 0.85, 'width_m': 0.055, 'spill_intensity': 0.5, 'lamps': [[[0.53854, 0.6986], [0.54564, 0.70097]], [[0.5603, 0.69675], [0.56537, 0.69282]]], 'spill': [0.55383, 0.72001], 'head': {'spill': [0.52858, 0.63514], 'length_m': 4.5, 'intensity': 1.0, 'color_k': 3700, 'throw_m': 6.0, 'height_m': 0.68, 'scale': 1.0, 'bounce': 0.55}}, {'id': 'teal_sedan', 'type': 'parking', 'intensity': 0.6, 'width_m': 0.055, 'spill_intensity': 0.35, 'lamps': [[[0.47815, 0.5771], [0.48018, 0.57752]], [[0.48604, 0.57762], [0.48833, 0.5772]]], 'spill': [0.48324, 0.58846], 'head': {'spill': [0.48698, 0.56917], 'length_m': 4.5, 'intensity': 1.0, 'color_k': 3700, 'throw_m': 6.0, 'height_m': 0.68, 'scale': 1.0, 'bounce': 0.55}}, {'id': 'far_red_hatch', 'type': 'taillight', 'intensity': 0.8, 'width_m': 0.1, 'spill_intensity': 0.4, 'lamps': [[[0.50712, 0.52864], [0.50755, 0.52869]], [[0.51024, 0.52824], [0.51065, 0.52814]]], 'spill': [0.50885, 0.53407], 'head': {'spill': [0.50805, 0.52955], 'length_m': 4.5, 'intensity': 1.0, 'color_k': 3700, 'throw_m': 6.0, 'height_m': 0.68, 'scale': 1.0, 'bounce': 0.55}}, {'id': 'blue_coupe', 'type': 'headlight', 'color_k': 4200, 'intensity': 0.75, 'width_m': 0.055, 'spill_intensity': 0.95, 'lamps': [[[0.09418, 0.84441], [0.11481, 0.84543]], [[0.14523, 0.81965], [0.14591, 0.80814]]], 'spill': [0.15175, 0.85379]}, {'id': 'peeking_white', 'type': 'headlight', 'color_k': 3500, 'intensity': 1.1, 'width_m': 0.1, 'spill_intensity': 0.8, 'lamps': [[[0.93745, 0.58164], [0.93857, 0.5806]]], 'spill': [0.9416, 0.58454]}, {'id': 'box_truck', 'type': 'hazard', 'intensity': 0.8, 'width_m': 0.09, 'spill_intensity': 0.3, 'lamps': [[[0.4886, 0.54882], [0.4892, 0.54893]], [[0.49603, 0.54893], [0.49678, 0.54902]]], 'spill': [0.49265, 0.55082]}]}
SIGNAL_LIGHTS = [{'id': 'traffic_near', 'label': 'Traffic light, mast by 143 side (cycles)', 'follows': 'car_cycle', 'anchor': 'signal_amber'}, {'id': 'traffic_flos', 'label': 'Traffic light, FLOS-side mast (cycles)', 'follows': 'car_cycle', 'u': 0.0666, 'v': 0.5235, 'dist_m': 23.2, 'quad': [[0.0647, 0.51025], [0.06787, 0.51025], [0.06787, 0.52637], [0.0647, 0.52637]], 'lenses': [[0.0665, 0.513], [0.06653, 0.51807], [0.0666, 0.52344]]}, {'id': 'ped_front', 'label': 'Pedestrian signal, ONE WAY / Greene St pole', 'follows': 'ped_cycle', 'anchor': 'ped_right'}, {'id': 'ped_flos', 'label': 'Pedestrian signal, FLOS corner', 'follows': 'ped_cycle', 'anchor': 'ped_left'}, {'id': 'ped_far_a', 'label': 'Pedestrian signal across W Houston (walk in render)', 'follows': 'static_walk', 'u': 0.978, 'v': 0.545, 'dist_m': 29.1}, {'id': 'ped_far_b', 'label': 'Pedestrian signal across W Houston (walk in render)', 'follows': 'static_walk', 'u': 0.0278, 'v': 0.545, 'dist_m': 29.1}]
RAIN_REFLECTIONS = {'lampStrength': 1.0, 'trafficLightStrength': 1.0, 'carStrength': 1.0, 'verticalStretch': 1.0, 'rippleAmount': 1.0, 'roughnessBreakup': 0.6, 'daytimeSignalFactor': 0.12}


def find(folder, name):
    """Exact, case-sensitive lookup so a Linux checkout behaves the same."""
    names = {p.name for p in folder.iterdir()}
    if name not in names:
        raise SystemExit(f"missing {folder / name}")
    return folder / name


def load_rgb(path):
    return np.array(Image.open(path).convert("RGB").resize((W, H), Image.LANCZOS))


def load_mask(path):
    a = np.array(Image.open(path))
    if a.ndim == 3:
        a = a[..., 0]
    if a.shape != (H, W):
        raise SystemExit(f"{path.name}: expected {W}x{H}, got {a.shape[::-1]}")
    return a


def save_png(arr, name):
    Image.fromarray(arr).save(OUT / name, optimize=True)


def clean(mask, boxes):
    report = []
    for label, (x0, y0, x1, y1) in boxes:
        n = int((mask[y0:y1, x0:x1] > 127).sum())
        mask[y0:y1, x0:x1] = 0
        report.append({"label": label, "box": [x0, y0, x1, y1], "pixels": n})
    return report


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=str(HERE.parent / "renders" / "pano_cubemap_8k_v2"))
    src = Path(ap.parse_args().src).resolve()
    if OUT == src or src in OUT.parents:
        raise SystemExit("refusing to write inside the render folder")
    shots_dir, masks_dir = src / "shots", src / "masks"
    OUT.mkdir(exist_ok=True)

    masks_meta = json.loads(find(masks_dir, "masks_meta.json").read_text("utf-8"))
    win_meta = json.loads(find(masks_dir, "windows_meta.json").read_text("utf-8"))

    # ---- panoramas
    shots, night = [], None
    sky_mask = load_mask(find(masks_dir, "mask_sky.png"))
    daytime = ("01_", "02_", "03_", "04_", "05_")     # shots whose cube-face cuts show in the sky
    for s in masks_meta["shots"]:
        img = load_rgb(find(shots_dir, Path(s["file"]).name))
        faces = src / "faces" / s["name"]
        if s["name"].startswith(daytime):
            if faces.is_dir():
                img = sky_blend.blend_sky(img, faces, sky_mask)
            else:
                print("  no cube faces for", s["name"], "- sky seams left as rendered")
        name = s["name"].lower() + ".webp"
        Image.fromarray(img).save(OUT / name, quality=90, method=6)
        shots.append({"name": s["name"], "file": name,
                      "uds_time_of_day": s["uds_time_of_day"],
                      "sun_elevation_deg": s["sun_elevation_deg"]})
        if s["name"] == "07_night":
            night = img
        print("pano", name)

    # ---- depth
    depth = load_mask(find(masks_dir, "mask_depth_16bit.png")).astype(np.uint16)
    sky_px = depth == 65535
    rg = np.zeros((H, W, 3), np.uint8)
    rg[..., 0] = depth >> 8
    rg[..., 1] = depth & 255
    rg[..., 2] = np.where(sky_px, 255, 0)
    save_png(rg, "mask_depth_rg.png")
    max_m = float(masks_meta["depth"]["max_m"])
    metres = depth.astype(np.float32) / 65534.0 * max_m

    # ---- sky / ground / foliage
    sky = load_mask(find(masks_dir, "mask_sky.png"))
    save_png(sky, "mask_sky.png")
    ground = load_mask(find(masks_dir, "mask_ground.png")).copy()
    ground_report = clean(ground, GROUND_CLEAN)
    save_png(ground, "mask_ground.png")
    foliage = load_mask(find(masks_dir, "mask_foliage.png")).copy()
    foliage_report = clean(foliage, FOLIAGE_CLEAN)
    save_png(foliage, "mask_foliage.png")

    # ---- window islands
    ids = np.array(Image.open(find(masks_dir, "mask_window_ids.png"))).astype(np.int32)
    n = int(win_meta["count"]) + 1
    ys, xs = np.nonzero(ids)
    v = ids[ys, xs]
    area = np.bincount(v, minlength=n)
    x0, y0 = np.full(n, W), np.full(n, H)
    x1, y1 = np.zeros(n, int), np.zeros(n, int)
    np.minimum.at(x0, v, xs)
    np.maximum.at(x1, v, xs)
    np.minimum.at(y0, v, ys)
    np.maximum.at(y1, v, ys)
    bw, bh = x1 - x0 + 1, y1 - y0 + 1
    toggle = (area > 0) & (area <= MAX_AREA) & (bw <= MAX_W) & (bh <= MAX_H)
    toggle[0] = False
    inside = np.zeros(n, bool)
    for bx0, by0, bx1, by1 in DISTANT_WINDOW_BOXES:
        inside |= (x0 >= bx0) & (y0 >= by0) & (x1 < bx1) & (y1 < by1)
    toggle &= inside
    ids[~toggle[ids]] = 0      # dropped islands keep the untouched 07_night pixels

    diff_path = find(masks_dir, "window_diff_4k.webp")
    diff = np.array(Image.open(diff_path).convert("RGB"))
    off = load_rgb(find(shots_dir, "07_night_win_off_8k.png"))
    lum = np.array([0.2126, 0.7152, 0.0722], np.float32)
    d_l = diff[ys, xs].astype(np.float32) @ lum
    n_l = np.clip(night[ys, xs].astype(np.float32) - off[ys, xs], 0, None) @ lum
    natural = np.bincount(v, n_l, n) / np.maximum(np.bincount(v, d_l, n), 1e-3)
    natural = np.clip(natural, 0, 1)

    base = off
    Image.fromarray(base).save(OUT / "07_night_win_off.webp", quality=92, method=6)
    Image.fromarray(diff).save(OUT / "window_diff_4k.webp", lossless=True, method=6)

    enc = np.zeros((H, W, 3), np.uint8)  # browsers cannot read 16-bit PNG: R=high, G=low
    enc[..., 0] = ids >> 8
    enc[..., 1] = ids & 255
    save_png(enc, "mask_window_ids.png")

    windows = []
    for w in win_meta["windows"]:
        i = w["id"]
        if not toggle[i]:
            continue
        windows.append({**w, "w_px": int(bw[i]), "h_px": int(bh[i]),
                        "toggle": bool(toggle[i]), "natural": round(float(natural[i]), 3)})
    stats_win = {
        "source_islands": int(win_meta["count"]),
        "distant_islands": len(windows),
        "keep_rule": f"inside {DISTANT_WINDOW_BOXES} and area<={MAX_AREA}px",
    }
    win_out = {k: v for k, v in win_meta.items() if k != "windows"}
    win_out.update(id_encoding="8-bit RGB web copy: id = R*256 + G, 0 = none",
                   stats=stats_win, windows=windows)
    (OUT / "windows_meta.json").write_text(json.dumps(win_out, separators=(",", ":")), "utf-8")

    # ---- hand-mapped window quads: keep the ones already in config.json (browser edits)
    old = OUT / "config.json"
    previous = json.loads(old.read_text("utf-8")) if old.exists() else {}
    quads = previous.get("window_quads") or json.loads((HERE / "window_quads.json").read_text("utf-8"))
    grids = previous.get("facade_grids") or json.loads((HERE / "facade_grids.json").read_text("utf-8"))

    # ---- config
    anchors = json.loads(json.dumps(ANCHORS))
    for a in anchors.values():
        px, py = int(a["u"] * W) % W, min(int(a["v"] * H), H - 1)
        patch = metres[max(py - 3, 0):py + 4, max(px - 3, 0):px + 4]
        a["dist_m"] = round(float(np.median(patch)), 2)

    chimney = anchors["chimney_smoke"]
    smoke = previous.get("smoke") or {"u": chimney["u"], "v": chimney["v"], "scale": 1.0, "speed": 1.0,
                                      "opacity": 0.5, "windDrift": 1.0}

    for k, a in previous.get("anchors", {}).items():      # keep corners nudged in Calibration
        if "quad" in a and k in anchors:
            anchors[k]["quad"] = a["quad"]

    geo = metres[~sky_px]
    disagreement = float(((sky > 127) != sky_px).mean())
    config = {
        "version": 2,
        "resolution": [W, H],
        "shots": shots,
        "camera": masks_meta["camera"],
        "depth": {"max_m": max_m, "min_geometry_m": round(float(geo.min()), 2),
                  "max_geometry_m": round(float(geo.max()), 1),
                  "encoding": "mask_depth_rg: R=high, G=low, B=sky"},
        "stats": {
            "sky_pct": round(float((sky > 127).mean()) * 100, 2),
            "ground_pct": round(float((ground > 127).mean()) * 100, 2),
            "foliage_pct": round(float((foliage > 127).mean()) * 100, 3),
            "sky_vs_depth_disagreement_pct": round(disagreement * 100, 3),
        },
        "cleanup": {"foliage": foliage_report, "ground": ground_report},
        "windows": {"off_strength": 0.42, "lit_opacity": 0.6, **previous.get("windows", {}),
                    **stats_win, "target_lit_fraction": 0.4},
        "window_quads": quads,
        "halos": previous.get("halos") or HALOS,
        "carLights": previous.get("carLights") or CAR_LIGHTS,
        "signalLights": previous.get("signalLights") or SIGNAL_LIGHTS,
        "rainReflections": {**RAIN_REFLECTIONS, **previous.get("rainReflections", {})},
        "facade_grids": grids,
        "smoke": smoke,
        "rain": previous.get("rain") or {"rainOpacity": 1.0, "rainSpeed": 1.0},
        "clouds": previous.get("clouds") or {"cloudSpeed": 1.0, "cloudOpacity": 1.0},
        "wind": {"azimuth_deg": 110, **{'foliageWindRainMultiplier': 1.6, 'foliageWindRainSpeed': 1.35, 'foliageGustStrength': 1.0}, **previous.get("wind", {})},
        "window_islands": windows,
        "anchors": anchors,
        "masks_meta": masks_meta,
    }
    (OUT / "config.json").write_text(json.dumps(config, indent=1), "utf-8")

    bake_windows.bake()          # needs config.json, the depth/foliage masks and the noon + night webp

    print("\nassets:")
    total = 0
    for p in sorted(OUT.iterdir()):
        total += p.stat().st_size
        print(f"  {p.name:28s} {p.stat().st_size / 1024:9.1f} KB")
    print(f"  {'TOTAL':28s} {total / 1024 / 1024:9.2f} MB")
    for k, rep in (("foliage", foliage_report), ("ground", ground_report)):
        print(f"\n{k} cleanup:")
        for r in rep:
            print(f"  {r['box']} {r['pixels']:6d} px  {r['label']}")
    print("\nwindows:", {k: v for k, v in stats_win.items()})
    print("stats:", config["stats"])
    print("anchor distances:", {k: a["dist_m"] for k, a in anchors.items()})


if __name__ == "__main__":
    main()
