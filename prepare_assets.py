#!/usr/bin/env python3
"""
prepare_assets.py  --  builds web_pano_viewer_en/assets/ from the UE5 renders.

READ-ONLY on the source folder. Writes only into ./assets next to this script.

Usage (defaults match the project layout):
    python prepare_assets.py
    python prepare_assets.py --src "W:\\AI Projects\\3D_Street_Gen\\renders\\pano_cubemap_8k_4tod" --no-8k

Needs: pip install pillow numpy opencv-python

Outputs
  pano_{morning,noon,golden,night}_4k.webp   4096x2048 (default tier)
  pano_{...}_8k.webp                         8192x4096 (optional HD toggle)
  mask_depth_rg.png   lossless 8-bit RGB: R=hi byte, G=lo byte, B=255 where sky
  mask_sky.png, mask_ground.png  (8-bit, 4096x2048). The web copy of mask_ground
      has the two 150-Greene lobby-floor rectangles blacked out and cobble
      pin-holes closed.  Source masks are never touched.

If mask_sky.png / mask_ground.png are missing in <src>/masks they are DERIVED:
  sky    = (depth == 65535)
  ground = depth-plane fit (camera-height plane) gated by _overlay_check.jpg cyan
"""
import argparse, glob, json, os, sys
import numpy as np, cv2
from PIL import Image
Image.MAX_IMAGE_PIXELS = None

DEF_SRC = r"W:\AI Projects\3D_Street_Gen\renders\pano_cubemap_8k_4tod"
TODS = ["morning", "noon", "golden", "night"]
W4, H4 = 4096, 2048
SKY_SENTINEL = 65535
# Approx. location of the two glass doors at 150 Greene (u,v window to search)
DOOR_WIN_UV = (0.245, 0.305, 0.655, 0.715)   # u0,u1,v0,v1


def find_one(folder, patterns):
    for p in patterns:
        hits = sorted(glob.glob(os.path.join(folder, p)))
        if hits:
            return hits[0]
    return None


def save_webp(arr_rgb, path, q):
    Image.fromarray(arr_rgb).save(path, "WEBP", quality=q, method=5)


def read_u16(path):
    a = cv2.imread(path, cv2.IMREAD_UNCHANGED)
    if a is None:
        sys.exit("cannot read " + path)
    if a.ndim == 3:
        a = a[:, :, 0]
    if a.dtype != np.uint16:
        sys.exit(f"{path} is {a.dtype}, expected uint16")
    return a


def derive_ground(depth_u16, overlay_path, range_m):
    """Ground = pixels lying on the camera-height plane (from radial depth),
    gated by the semantic cyan layer of _overlay_check.jpg (if present)."""
    H, W = depth_u16.shape
    m = depth_u16.astype(np.float64) / 65534.0 * range_m
    pitch = (0.5 - (np.arange(H) + 0.5) / H) * np.pi
    h = m * np.sin(-pitch)[:, None]
    # camera height = robust median over the nadir band
    band = slice(int(H * 0.93), H)
    cam_h = float(np.median(h[band][depth_u16[band] < SKY_SENTINEL]))
    plane = (np.abs(h - cam_h) < 0.6) & (pitch[:, None] < np.radians(-0.3)) & (depth_u16 < SKY_SENTINEL)
    if overlay_path and os.path.exists(overlay_path):
        ov = cv2.imread(overlay_path)[:, :, ::-1].astype(int)
        cy = (ov[:, :, 0] < 110) & (ov[:, :, 1] > 130) & (ov[:, :, 2] > 130)
        cy = cv2.resize(cy.astype(np.uint8) * 255, (W, H), interpolation=cv2.INTER_LINEAR) > 127
        cy = cv2.dilate(cy.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
        plane &= cy
    print(f"  derived camera height {cam_h:.2f} m")
    return plane.astype(np.uint8) * 255


def clean_ground(ground, report):
    """Web-copy-only cleanup. Returns cleaned mask."""
    H, W = ground.shape
    g = ground.copy()
    # 1) black out the 150 Greene lobby floor rectangles
    u0, u1, v0, v1 = DOOR_WIN_UV
    x0, x1, y0, y1 = int(u0 * W), int(u1 * W), int(v0 * H), int(v1 * H)
    win = (g[y0:y1, x0:x1] > 127).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(win, connectivity=8)
    rects = []
    for i in range(1, n):
        x, y, w, h, a = stats[i]
        if a > 150:                       # real rectangle, not dust
            rects.append((int(x0 + x), int(y0 + y), int(w), int(h)))
    pad = 3
    for (x, y, w, h) in rects:
        g[max(0, y - pad):y + h + pad, max(0, x - pad):x + w + pad] = 0
    report["door_rects_px"] = rects
    # 2) close cobble-groove pin-holes (3x3), then 1px feather
    g = cv2.morphologyEx(g, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    # re-assert the door holes (closing may have refilled the pad edge)
    for (x, y, w, h) in rects:
        g[max(0, y - pad):y + h + pad, max(0, x - pad):x + w + pad] = 0
    g = cv2.GaussianBlur(g, (0, 0), 0.8)
    return g


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=DEF_SRC)
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets"))
    ap.add_argument("--no-8k", action="store_true", help="skip optional 8K WebP tier")
    ap.add_argument("--q4k", type=int, default=90)
    ap.add_argument("--q8k", type=int, default=86)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    report = {}
    mdir = os.path.join(a.src, "masks")

    # --- panoramas -------------------------------------------------------
    for t in TODS:
        p = find_one(a.src, [f"*{t}*.png", f"*{t}*.jpg", f"*{t}*.exr"])
        if not p:
            sys.exit(f"missing panorama for '{t}' in {a.src}")
        im = cv2.imread(p, cv2.IMREAD_COLOR)[:, :, ::-1]
        print(f"{t}: {os.path.basename(p)} {im.shape[1]}x{im.shape[0]}")
        if not a.no_8k:
            im8 = im if im.shape[1] == 8192 else cv2.resize(im, (8192, 4096), interpolation=cv2.INTER_LANCZOS4)
            save_webp(np.ascontiguousarray(im8), os.path.join(a.out, f"pano_{t}_8k.webp"), a.q8k)
        im4 = cv2.resize(im, (W4, H4), interpolation=cv2.INTER_AREA)
        save_webp(np.ascontiguousarray(im4), os.path.join(a.out, f"pano_{t}_4k.webp"), a.q4k)
        del im

    # --- depth -------------------------------------------------------------
    meta_p = os.path.join(a.src, "masks_meta.json")
    range_m = 520.0
    if os.path.exists(meta_p):
        meta = json.load(open(meta_p))
        # accept a few plausible key spellings
        def walk(d):
            for k, v in (d.items() if isinstance(d, dict) else []):
                if "range" in k.lower() or "max_depth" in k.lower() or "far" in k.lower():
                    if isinstance(v, (int, float)): return float(v)
                if isinstance(v, dict):
                    r = walk(v)
                    if r: return r
        r = walk(meta)
        if r:
            range_m = r
        print("masks_meta.json depth range ->", range_m)
        if abs(range_m - 520.0) > 0.5:
            print("  !! differs from the 520 m in the brief; using meta value")
    else:
        print("masks_meta.json not found; assuming 520 m")
    depth = read_u16(find_one(mdir, ["mask_depth_16bit.png", "*depth*16*.png"]))
    if depth.shape != (H4, W4):
        depth = cv2.resize(depth, (W4, H4), interpolation=cv2.INTER_NEAREST)
    sky_d = depth == SKY_SENTINEL
    rg = np.zeros((H4, W4, 3), np.uint8)       # RGB order
    rg[:, :, 0] = (depth >> 8).astype(np.uint8)
    rg[:, :, 1] = (depth & 255).astype(np.uint8)
    rg[:, :, 2] = np.where(sky_d, 255, 0).astype(np.uint8)
    Image.fromarray(rg).save(os.path.join(a.out, "mask_depth_rg.png"))   # lossless
    chk = (rg[:, :, 0].astype(np.uint16) << 8) | rg[:, :, 1]
    assert np.array_equal(chk, depth), "depth pack round-trip failed"
    print("depth pack round-trip OK; range", range_m, "m; sky frac %.3f" % sky_d.mean())

    # --- sky / ground ------------------------------------------------------
    sky_p = find_one(mdir, ["mask_sky.png"])
    if sky_p:
        sky = cv2.imread(sky_p, cv2.IMREAD_GRAYSCALE)
        sky = cv2.resize(sky, (W4, H4), interpolation=cv2.INTER_AREA)
    else:
        print("mask_sky.png not found -> deriving from depth sentinel")
        sky = cv2.GaussianBlur(sky_d.astype(np.uint8) * 255, (0, 0), 0.7)
    cv2.imwrite(os.path.join(a.out, "mask_sky.png"), sky)

    gp = find_one(mdir, ["mask_ground.png"])
    if gp:
        ground = cv2.imread(gp, cv2.IMREAD_GRAYSCALE)
        ground = cv2.resize(ground, (W4, H4), interpolation=cv2.INTER_AREA)
    else:
        print("mask_ground.png not found -> deriving (depth plane + overlay)")
        ground = derive_ground(depth, os.path.join(a.src, "_overlay_check.jpg"), range_m)
    ground_web = clean_ground(ground, report)
    cv2.imwrite(os.path.join(a.out, "mask_ground.png"), ground_web)
    print("door rectangles blacked out (px x,y,w,h):", report["door_rects_px"])
    json.dump({"depth_range_m": range_m, "door_rects_px": [list(map(int, r)) for r in report["door_rects_px"]]},
              open(os.path.join(a.out, "prep_report.json"), "w"), indent=1)
    print("done ->", a.out)


if __name__ == "__main__":
    main()
