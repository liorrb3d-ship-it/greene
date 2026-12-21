Before I close UE5 without saving, package our verified Round 35 workflow into a **permanent, reusable one-command pipeline** inside **`W:\AI Projects\3D_Street_Gen\pano_pipeline\`** so future fix rounds don't require re-explaining, re-searching, or re-probing from scratch.

**STRICT SAFETY:** **Read-only on UE5** (do NOT render, do NOT save, do NOT touch `M_TMP_Depth` / `M_TMP_Base` in memory, NO `save-all`, NO whole-disk `find /`, NO `ue_take_screenshot`, NO edits to `.uasset`s or `renders\pano_cubemap_8k_v2\`).

1. **Create `pano_pipeline\pano_config.json` freezing the exact verified Round 35 settings:**
   - **Stitcher face order (CRITICAL FIX):** **`Front, Right, Back, Left, Up, Down`** — pure slot mapping, no horizontal pixel flip (`2560² × 6 → 8192×4096`, `2:1`).
   - **Cameras:** exact 6 camera names, baseline transforms (from `backups_reset_2026-12-19\round35_pano_v2_7tod\manifest.json`), and baseline exposure **`10.5`**.
   - **Live restore defaults (always snapshot live values first!):** `Time of Day` fallback `2400`, `Cloud Speed` fallback `0.35`, and the live MPC baseline values (`Global_Window_Emissive_Mult` and `Lit_Ratio` — verify which is `0.7` and which is `1.0` from `manifest.json` / live memory).
   - **7 Time-of-Day shots** (fill in exact final locked exposures for all 7 from your Round 35 logs — verified sign: **higher = brighter**!):
     * `01_morning`: `650.0` (`day: ON, night: OFF`, locked `14.0`)
     * `02_mid_morning`: `975.0` (`day: ON, night: OFF`, pull exact locked value from Round 35)
     * `03_noon`: `1300.0` (`day: ON, night: OFF`, locked `12.1`)
     * `04_afternoon`: `1530.0` (`day: ON, night: OFF`, locked `12.0`)
     * `05_golden`: `1760.0` (`day: ON, night: OFF`, pull exact locked value from Round 35)
     * `06_blue_hour`: `1835.0` (`day: OFF, night: ON`, sun `-4.55°`, locked `13.6`)
     * `07_night`: `2169.599962` (`day: OFF, night: ON`, locked `12.3`)
   - **Night window-delta frames:** locked to the **same exposure as `07_night` (`12.3`)**; `win_off` hides currently visible `WinEm_*` actors + zeroes `Global_Window_Emissive_Mult` & `Lit_Ratio`; `win_all_on` sets `Lit_Ratio = 1.0` while leaving originally hidden `WinEm_*` hidden; post-process masks out sky via `mask_sky.png` (clouds drift even at `Cloud Speed = 0`).
   - **Dynamic Outliner lookup (never hardcode actor counts like `97` / `98`!):** read `day`, `night` (incl. subfolders), and `WinEm_*` dynamically at runtime so added/removed lamps or windows are picked up automatically.
   - **Mask pass (`4096×2048` lossless PNG):**
     * `mask_sky.png` (8-bit grayscale)
     * `mask_depth_16bit.png` (radial metres `v / 65534 × 520`, sky sentinel `65535`, nearest-sampled) + `mask_depth_rg.png` (`R=high, G=low, B=255 if sky else 0`)
     * `mask_ground.png` (normal Z > `0.35`, world Z < `40 cm`)
     * `mask_foliage.png` (green base-color test, saved as compact **8-bit grayscale PNG** — not RGBA)
     * `_overlay_check.jpg`, `masks_meta.json`, `window_diff_4k.webp`, `mask_window_ids.png`, `windows_meta.json`

2. **Save clean reusable runner script(s) inside `pano_pipeline\`** (preserving the exact fixed stitcher, mask export, and window-ID post-process logic from Round 35) supporting flags:
   - `--out <folder_name>` (always write to a new folder, never overwrite prior renders)
   - `--mode all | shots | masks | windows | probe` (plus optional `--only 06_blue_hour,07_night`)
   - `--skip-probe` (default: reuse locked exposures from `pano_config.json`)
   - `--no-save` enforced by default: snapshot a fresh rollback `manifest.json` first, restore transforms/exposures/Time of Day/Cloud Speed/MPC/actors afterwards, never call `save-all`, never run `find /`.

3. **Add a short "Quick Rerun Guide" at the top of `SESSION_HANDOFF.md`** (and `CLAUDE.md` if one exists in `W:\AI Projects\3D_Street_Gen\`) with exact copy-paste one-liners for:
   - Material-only tweak (`shots` only, locked exposures)
   - Geometry/asset tweak (`shots + masks + windows`)
   - Lighting tweak (`probe` first, then `all`)
   - Rebuilding web viewer assets (placeholder note pointing to `web_pano_viewer_v2\prepare_assets_v2.py` once created)

When done, print:
1. The exact files created under `pano_pipeline\`
2. All 7 verified locked exposure values written to `pano_config.json`
3. Confirmation that nothing in UE5 was modified or saved, and that it is safe to close UE5 without saving.