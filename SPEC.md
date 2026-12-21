# Greene St 360° Viewer v2 — Specification

Standalone web app in `web_pano_viewer_v2\`. Do NOT overwrite `web_pano_viewer_en\`, do NOT push to GitHub yet,
and keep `renders\pano_cubemap_8k_v2\` strictly READ-ONLY.

## 1. Architecture & Safety
- Portfolio-grade, English (`dir="ltr"`), offline-capable interactive 360° WebGL equirectangular viewer (pure HTML/CSS/JS + WebGL/GLSL, zero external CDNs, no npm build step required).
- All asset URLs lowercase, relative, and case-sensitive safe for Linux / GitHub Pages (`liorrb3d-ship-it/greene`).

## 2. Asset Pipeline (`prepare_assets_v2.py` -> `assets\`)
- Read exact filenames/extensions in `shots\` and `masks\`, plus `masks_meta.json` and `windows_meta.json` dynamically.
- **7 ToD panoramas (`01_morning`–`07_night`):** resize `8192×4096` -> `4096×2048` high-quality WebP.
- **Night window dark base:** `07_night_win_off.webp` (`4096×2048` WebP).
- **`mask_sky.png`:** clean grayscale PNG.
- **`mask_depth_rg.png`:** read `mask_depth_16bit.png` raw (`uint16`, sky sentinel `65535` per `masks_meta.json`) -> lossless 8-bit RGB (`R=high`, `G=low`, `B=255 if sky else 0`). Sample in WebGL with **`NearestFilter` and `generateMipmaps = false`**.
- **`mask_ground.png`:** inspect web copy for interior floor leaks seen through glass doors (e.g., `150 Greene` near the left fire hydrant) and black them out in the web copy only; soften tiny cobble pinholes in shader.
- **`mask_foliage.png`:** convert the web copy from RGBA to compact **8-bit grayscale PNG**; inspect and zero out non-canopy areas inside `SM_Street_Props` — especially **green street-name signs** (`W HOUST / GREENE ST`) and **interior window houseplants** — so signs never sway. Report exact cleaned boxes.
- **Window Atlas Maps (`window_diff_4k.webp`, `mask_window_ids.png`, `windows_meta.json`):** out of ~843 islands, inspect size/aspect histogram and exclude oversized merged blobs (lit walls / dense tower grids up to ~49k px) from random toggling so whole buildings don't blink. Bake excluded non-isolated windows' natural `07_night` baseline glow so they stay lit instead of going pitch black. Sample `mask_window_ids.png` with **`NearestFilter` and `generateMipmaps = false`**.
- **`config.json`:** merge `masks_meta.json`, `windows_meta.json`, and verified spherical anchors (initial yaw ~`u=0.50` down Greene St, faulty streetlamp + sidewalk spill ~`u=0.90`, traffic/pedestrian signals ~`u=0.05` / `0.95`, NYC steam vent, optional 1–2 TV-glow windows).

## 3. Core WebGL Engine & Living Effects
- **Sliding-window VRAM manager (mobile-safe):** keep only the **2 active neighboring ToD panoramas** bound in WebGL at once (with lightweight adjacent prefetch) and dispose unused textures cleanly; handle `MAX_TEXTURE_SIZE < 4096` gracefully.
- **7-stop smooth Time slider + Play/Timelapse:** layered sky-first crossfade driven by `mask_sky` + subtle `mask_depth_rg` depth wave.
- **Real UE5 Night Window Toggling:** proportional across `blue_hour` and `night`, driven by `07_night_win_off` + `window_diff_4k` + `mask_window_ids`, independent slow fade timers per toggleable island (~50–70% lit average), always on (no toggle).
- **Atmosphere:** wind-swaying tree canopies (`mask_foliage`, gentle ~2–5 px organic UV wave, slightly stronger in Rain, zero brick distortion), drifting cirrus clouds inside `mask_sky` (softening faint zenith streaks), time-aware dust motes, NYC steam vent plume, faulty flickering streetlamp (globe + synchronized wall/sidewalk spill), and quiet traffic/pedestrian signals.
- **Weather (`Clear` <-> `Rain`):** cool overcast shift (`mask_sky`), depth-based rain mist/fog (`mask_depth_rg`), wet darkened stone + vertical shimmering reflections + raindrop ripple rings (`mask_ground`), parallax rain layers + lens droplets (on only while raining, drying off in `Clear`).
- **Procedural Web Audio (OFF by default):** city tone, soft rain bed, optional lamp buzz when facing the lamp.
- **Parked-car lights (`blue_hour` / `night`):** a few stationary vehicles show tail, parking, headlight or hazard lamps with a soft pool on the road (`config.json` → `carLights`).
- **Calibration / Pin Mode (`C` hotkey):** click panorama to read `(u, v)` / `(yaw, pitch)`, adjust anchors live, save to `localStorage`, export/copy `config.json`.

## 4. `Inspect Maps` (Pipeline Breakdown View)
- Sleek **`Inspect Maps`** button on the main control bar: **`Beauty` | `Sky` | `Depth` | `Ground` | `Foliage` | `Window IDs`**, plus a compact **`Raw` / `Overlay (50%)`** toggle.
- Perceptual metric heatmap for `Depth` (highlighting sky sentinel separately), crisp masks for `Sky` / `Ground` / cleaned `Foliage`, vivid deterministic color-per-ID for toggleable `Window IDs` with muted grey for excluded merged blobs.
- Minimal 1-line dynamic technical caption when not in `Beauty` (e.g., depth range in meters, cleaned foliage %, toggleable vs total window count from `config.json`).

## 5. Responsive Desktop + Mobile UX
- Minimal dark-glass editorial UI so the street dominates the viewport.
- Desktop: compact floating bottom dock (7-stop slider, Play/Timelapse, Weather, `Inspect Maps`, expandable `Controls` popover, keyboard shortcuts incl. arrows/Space/`C`/`1`–`6`).
- Mobile (portrait & landscape): `100dvh`, `env(safe-area-inset-*)`, `touch-action: none` on canvas, touch inertia + pinch-zoom + double-tap reset, >= 44×44 px tap targets, slim bottom bar + expandable bottom sheet on `<= 640px`, `devicePixelRatio` capped at `<= 2`, scaled-down particle counts for smooth FPS.

## 6. Local Launch & Verification
- Create `start_viewer.bat` (and short PowerShell fallback) running Python `http.server` bound to **`0.0.0.0:8080`** (or next free port) and printing both `http://localhost:8080/` and the detected LAN IP (`http://<LAN-IP>:8080/`) for phone Wi-Fi testing.
- Verify zero JS/WebGL console errors, exact mask pixel alignment, asset sizes vs active VRAM budget, and responsive layouts at desktop (`1920×1080`) and mobile (`390×844` / `844×390`).
- Print final summary: `assets\` sizes, exact `mask_foliage` / `mask_ground` cleanups, toggleable vs excluded window counts, and launch command. Do NOT push to GitHub yet.
