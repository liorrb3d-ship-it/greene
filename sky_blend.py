"""Remove the hard cube-face cuts from the sky of the web panoramas.

The faces are rendered at 104 degrees, so neighbours share a 14 degree band. The stitcher picks
one face per pixel (a straight cut); here the sky is instead cross-faded across the whole shared
band. Only pixels in mask_sky change. The render folder is only read.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "pano_pipeline"))
sys.dont_write_bytecode = True
import pano_stitch as ps

HALF = ps.FOV / 2
BAND = 14.0            # degrees shared by two neighbouring faces


def correction(faces, W, H):
    """(feathered stitch - hard stitch), float HxWx3; zero away from the face borders."""
    lon = ((np.arange(W) + 0.5) / W - 0.5) * 2 * np.pi
    lat = (0.5 - (np.arange(H) + 0.5) / H) * np.pi
    lo, la = np.meshgrid(lon, lat)
    d = np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], -1).astype(np.float32)
    total = np.zeros((H, W, 3), np.float32)
    weight = np.zeros((H, W), np.float32)
    for name, (f, r, u) in ps.FACES.items():
        z = d @ f.astype(np.float32)
        safe = np.maximum(z, 1e-3)
        x, y = (d @ r.astype(np.float32)) / safe, (d @ u.astype(np.float32)) / safe
        margin = HALF - np.degrees(np.arctan(np.maximum(np.abs(x), np.abs(y))))
        t = np.clip(margin / BAND, 0, 1)
        m = (z > 0.1) & (t > 0)
        w = (t * t * (3 - 2 * t))[m]
        img = faces[name]
        S = img.shape[0]
        px = np.clip((x[m] / ps.T + 1) / 2 * S - 0.5, 0, S - 1.001)
        py = np.clip((1 - y[m] / ps.T) / 2 * S - 0.5, 0, S - 1.001)
        x0, y0 = px.astype(int), py.astype(int)
        fx, fy = (px - x0)[:, None], (py - y0)[:, None]
        sample = ((img[y0, x0] * (1 - fx) + img[y0, x0 + 1] * fx) * (1 - fy)
                  + (img[y0 + 1, x0] * (1 - fx) + img[y0 + 1, x0 + 1] * fx) * fy)
        total[m] += sample * w[:, None]
        weight[m] += w
    return total / np.maximum(weight, 1e-6)[..., None] - ps.stitch(faces, W, H)


def blend_sky(img, faces_dir, sky):
    """img: HxWx3 uint8 web panorama; sky: HxW mask (255 = sky). Returns a new array."""
    H, W = sky.shape
    delta = correction(ps.load_faces(str(faces_dir)), W, H)
    solid = Image.fromarray(np.where(sky > 127, 255, 0).astype(np.uint8))
    soft = solid.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(1.0))
    keep = np.minimum(np.array(soft), np.array(solid)).astype(np.float32) / 255      # never outside the sky
    out = np.clip(img + delta * keep[..., None] + 0.5, 0, 255).astype(np.uint8)
    out[sky <= 127] = img[sky <= 127]
    return out
