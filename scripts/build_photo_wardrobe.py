#!/usr/bin/env python3
"""Studio-grade OpenCV cutout & pixel-locked alignment pipeline for real LEO wardrobe."""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image

BASE_DIR = Path("/Users/leo/.gemini/antigravity/scratch/leoquant-daily-hub")
OUT_DIR = BASE_DIR / "frontend" / "assets" / "outfits"
BG_PREVIEW = BASE_DIR / "frontend" / "assets" / "vic_office_bg.jpg"
CANVAS_W, CANVAS_H = 540, 1020
TOP_MARGIN = 26
BOT_MARGIN = 26


def estimate_bg_lab(bgr: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """Sample border ring pixels to get robust median background color in BGR & LAB."""
    h, w = bgr.shape[:2]
    b = max(6, min(20, min(h, w) // 40))
    samples = np.concatenate(
        [
            bgr[:b, :, :].reshape(-1, 3),
            bgr[-b:, :, :].reshape(-1, 3),
            bgr[:, :b, :].reshape(-1, 3),
            bgr[:, -b:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    med_bgr = np.median(samples, axis=0).astype(np.uint8)
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    samples_lab = np.concatenate(
        [
            lab[:b, :, :].reshape(-1, 3),
            lab[-b:, :, :].reshape(-1, 3),
            lab[:, :b, :].reshape(-1, 3),
            lab[:, -b:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    med_lab = np.median(samples_lab, axis=0)
    return med_bgr, med_lab


def remove_studio_bg(bgr: np.ndarray, is_grey_garment: bool = False) -> np.ndarray:
    """Return RGBA numpy array with clean studio background removed via LAB + GrabCut."""
    h, w = bgr.shape[:2]
    med_bgr, med_lab = estimate_bg_lab(bgr)
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    # Distance to flat studio background (preserve texture via local gradient energy for grey hoodies!)
    d_l = np.abs(lab[:, :, 0] - med_lab[0])
    d_ab = np.sqrt((lab[:, :, 1] - med_lab[1]) ** 2 + (lab[:, :, 2] - med_lab[2]) ** 2)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    edge_mag = cv2.GaussianBlur(np.sqrt(gx * gx + gy * gy), (5, 5), 1.0)

    dist = np.sqrt((d_l * 0.85) ** 2 + (d_ab * 1.8) ** 2)
    # For heather-grey hoodie/sweater, add texture energy so the fabric stops flood-fill!
    eff_dist = dist + (edge_mag * 1.15 if is_grey_garment else edge_mag * 0.25)

    flood_thr = 7.2 if is_grey_garment else 13.5
    low_bg = (eff_dist < flood_thr).astype(np.uint8)
    # Also forbid flood-fill from eating inside the central torso box for grey garments
    if is_grey_garment:
        # Only block exact interior pixels once outer contour stops, via closing edges first
        strong_edge = (edge_mag > 14.0).astype(np.uint8)
        k_e = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        strong_edge = cv2.dilate(strong_edge, k_e, iterations=1)
        low_bg[strong_edge > 0] = 0

    num_lbl, labels = cv2.connectedComponents(low_bg, connectivity=4)
    border_labels = (
        set(np.unique(labels[0, :]))
        | set(np.unique(labels[-1, :]))
        | set(np.unique(labels[:, 0]))
        | set(np.unique(labels[:, -1]))
    )
    border_labels.discard(0)
    sure_bg_flood = np.isin(labels, list(border_labels))

    # Build GrabCut trimap
    gc_mask = np.full((h, w), cv2.GC_PR_FGD, dtype=np.uint8)
    gc_mask[dist < (14.0 if is_grey_garment else 22.0)] = cv2.GC_PR_BGD
    gc_mask[sure_bg_flood] = cv2.GC_BGD
    gc_mask[:3, :] = cv2.GC_BGD
    gc_mask[-3:, :] = cv2.GC_BGD
    gc_mask[:, :3] = cv2.GC_BGD
    gc_mask[:, -3:] = cv2.GC_BGD

    if is_grey_garment:
        # Seed central head/torso/sleeve core as probable/sure FG since grey hoodie matches studio grey
        cv2.ellipse(gc_mask, (w // 2, int(h * 0.34)), (int(w * 0.14), int(h * 0.12)), 0, 0, 360, cv2.GC_FGD, -1)
        cv2.ellipse(gc_mask, (w // 2, int(h * 0.36)), (int(w * 0.25), int(h * 0.16)), 0, 0, 360, cv2.GC_PR_FGD, -1)
        # Keep border flood as SURE_BGD
        gc_mask[sure_bg_flood] = cv2.GC_BGD

    # Protect strong foreground interior away from borders
    strong_fg = dist > 30.0
    strong_fg[:10, :] = False
    strong_fg[-10:, :] = False
    strong_fg[:, :10] = False
    strong_fg[:, -10:] = False
    gc_mask[strong_fg] = cv2.GC_FGD

    # For grey garment, fill interior holes of the silhouette BEFORE running GrabCut!
    if is_grey_garment:
        prelim = (~sure_bg_flood).astype(np.uint8)
        k5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        prelim = cv2.morphologyEx(prelim, cv2.MORPH_CLOSE, k5, iterations=2)
        num_c, lbl_c, stats, _ = cv2.connectedComponentsWithStats(prelim, connectivity=8)
        if num_c > 1:
            best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
            fg = (lbl_c == best).astype(np.uint8)
        else:
            fg = prelim
        # Remove subtle bottom floor shadow below shoes (bright neutral pixels with low contrast)
        shoe_zone = np.zeros_like(fg, dtype=bool)
        shoe_zone[int(h * 0.88) :, :] = True
        fg[shoe_zone & (dist < 20.0) & (d_l < 18.0)] = 0
    elif np.any(gc_mask == cv2.GC_FGD) and np.any(gc_mask == cv2.GC_BGD):
        bgd_model = np.zeros((1, 65), np.float64)
        fgd_model = np.zeros((1, 65), np.float64)
        try:
            cv2.grabCut(bgr, gc_mask, None, bgd_model, fgd_model, 5, cv2.GC_INIT_WITH_MASK)
            fg = ((gc_mask == cv2.GC_FGD) | (gc_mask == cv2.GC_PR_FGD)).astype(np.uint8)
        except Exception:
            fg = (~sure_bg_flood).astype(np.uint8)
    else:
        fg = (~sure_bg_flood).astype(np.uint8)

    # Morphological cleanup: close tiny pinholes inside garments, remove stray flecks
    k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, k3, iterations=1)
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, k3, iterations=1)

    # Keep largest connected component (the standing person)
    num_c, lbl_c, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    if num_c > 1:
        areas = stats[1:, cv2.CC_STAT_AREA]
        best = 1 + int(np.argmax(areas))
        # Also keep any secondary piece very close (e.g. shoe edge) >= 1% of best area
        min_keep = stats[best, cv2.CC_STAT_AREA] * 0.012
        keep_mask = np.zeros_like(fg)
        for cid in range(1, num_c):
            if stats[cid, cv2.CC_STAT_AREA] >= min_keep:
                keep_mask[lbl_c == cid] = 1
        fg = keep_mask

    # Soft alpha feathering & slight edge erosion to kill studio grey halo
    alpha = fg.astype(np.float32) * 255.0
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0.85)
    alpha = np.clip((alpha - 18.0) * 1.12, 0, 255).astype(np.uint8)

    # Subtle edge color decontamination against studio background grey
    bgr_out = bgr.astype(np.float32)
    edge_band = (alpha > 10) & (alpha < 230)
    if np.any(edge_band):
        a_norm = np.clip(alpha[edge_band] / 255.0, 0.25, 1.0)[:, None]
        bg_f = med_bgr.astype(np.float32)[None, :]
        decont = (bgr_out[edge_band] - (1.0 - a_norm) * bg_f) / a_norm
        bgr_out[edge_band] = np.clip(decont, 0, 255)

    rgb = cv2.cvtColor(bgr_out.astype(np.uint8), cv2.COLOR_BGR2RGB)
    rgba = np.dstack([rgb, alpha])
    return rgba


def split_4up_sheet(bgr: np.ndarray) -> List[np.ndarray]:
    """Find cleanest vertical background valleys to split a 4-figure studio sheet."""
    h, w = bgr.shape[:2]
    _, med_lab = estimate_bg_lab(bgr)
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    d_l = np.abs(lab[:, :, 0] - med_lab[0])
    d_ab = np.sqrt((lab[:, :, 1] - med_lab[1]) ** 2 + (lab[:, :, 2] - med_lab[2]) ** 2)
    fg_energy = (d_l * 0.85 + d_ab * 1.8).mean(axis=0)
    # Smooth energy curve
    fg_smooth = np.convolve(fg_energy, np.ones(15) / 15.0, mode="same")

    cuts = [0]
    for frac in [0.25, 0.50, 0.75]:
        center = int(w * frac)
        lo = max(0, center - int(w * 0.08))
        hi = min(w, center + int(w * 0.08))
        valley = lo + int(np.argmin(fg_smooth[lo:hi]))
        cuts.append(valley)
    cuts.append(w)

    strips = []
    for i in range(4):
        x0 = max(0, cuts[i] - 4)
        x1 = min(w, cuts[i + 1] + 4)
        strips.append(bgr[:, x0:x1])
    return strips


def align_to_canvas(rgba: np.ndarray) -> Tuple[Image.Image, Image.Image]:
    """Center figure head-to-shoe onto 540x1020 transparent RGBA canvas + 400x520 card crop."""
    alpha = rgba[:, :, 3]
    ys, xs = np.where(alpha > 40)
    if len(ys) == 0:
        empty = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
        return empty, Image.new("RGBA", (400, 520), (0, 0, 0, 0))

    y0, y1 = int(ys.min()), int(ys.max())
    x0, x1 = int(xs.min()), int(xs.max())
    crop = rgba[y0 : y1 + 1, x0 : x1 + 1]
    ch, cw = crop.shape[:2]

    # Align horizontal center to HEAD/UPPER-TORSO centroid (top 6%..24% of figure height)
    hy0 = int(ch * 0.05)
    hy1 = max(hy0 + 5, int(ch * 0.24))
    head_mask = crop[hy0:hy1, :, 3] > 60
    if np.any(head_mask):
        _, hxs = np.where(head_mask)
        head_cx = float(np.mean(hxs))
    else:
        head_cx = cw / 2.0

    target_h = CANVAS_H - TOP_MARGIN - BOT_MARGIN
    scale = target_h / max(1.0, float(ch))
    # Prevent extra-wide coat from overflowing canvas horizontally
    if cw * scale > CANVAS_W - 24:
        scale = (CANVAS_W - 24) / float(cw)

    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    pil_crop = Image.fromarray(crop, "RGBA").resize((nw, nh), Image.LANCZOS)

    canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    px = int(round(CANVAS_W / 2.0 - head_cx * scale))
    px = max(4, min(CANVAS_W - nw - 4, px))
    py = TOP_MARGIN + (target_h - nh) // 2
    canvas.paste(pil_crop, (px, py), pil_crop)

    # Editorial card crop: upper torso + outfit down past knees/waist (400x520)
    card_crop = canvas.crop((30, 12, CANVAS_W - 30, 820))
    card_img = card_crop.copy()
    card_img.thumbnail((380, 500), Image.LANCZOS)
    card_canvas = Image.new("RGBA", (400, 520), (0, 0, 0, 0))
    card_canvas.paste(card_img, ((400 - card_img.width) // 2, (520 - card_img.height) // 2), card_img)
    return canvas, card_canvas


def save_outfit(rgba: np.ndarray, outfit_id: str) -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    full_img, card_img = align_to_canvas(rgba)
    full_img.save(OUT_DIR / f"{outfit_id}.webp", "WEBP", quality=92, method=4)
    card_img.save(OUT_DIR / f"{outfit_id}_card.webp", "WEBP", quality=90, method=4)
    print(f"  [saved] {outfit_id}.webp + _card.webp")


def build_contact_sheet(ids: List[str], out_path: Path) -> None:
    bg = Image.open(BG_PREVIEW).convert("RGBA").resize((1600, 900), Image.LANCZOS)
    cols = min(7, max(1, len(ids)))
    rows = (len(ids) + cols - 1) // cols
    cell_w = bg.width // cols
    cell_h = bg.height // rows
    sheet = bg.copy()
    for i, oid in enumerate(ids):
        p = OUT_DIR / f"{oid}.webp"
        if not p.exists():
            continue
        fig = Image.open(p).convert("RGBA")
        fig.thumbnail((cell_w - 8, cell_h - 12), Image.LANCZOS)
        r = i // cols
        c = i % cols
        sheet.paste(fig, (c * cell_w + (cell_w - fig.width) // 2, r * cell_h + (cell_h - fig.height) // 2), fig)
    sheet.convert("RGB").save(out_path, quality=88)
    print(f"Contact sheet saved: {out_path}")


def main() -> None:
    if len(sys.argv) < 2:
        print("Usage: build_photo_wardrobe.py <config.json>")
        sys.exit(1)
    cfg = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    saved_ids: List[str] = []

    # 1) Real original front figure from user's 3-view photo
    orig = cfg.get("original")
    if orig and Path(orig["path"]).exists():
        print(f"Processing original real photo -> {orig['id']}")
        bgr = cv2.imread(orig["path"])
        w = bgr.shape[1]
        left_crop = bgr[:, : int(w * 0.34)]
        rgba = remove_studio_bg(left_crop)
        save_outfit(rgba, orig["id"])
        saved_ids.append(orig["id"])

    # 2) Generated 4-up studio sheets
    for sheet in cfg.get("sheets", []):
        sp = Path(sheet["path"])
        if not sp.exists():
            print(f"SKIP missing sheet: {sp}")
            continue
        print(f"Processing sheet {sp.name} -> {sheet['ids']}")
        bgr = cv2.imread(str(sp))
        strips = split_4up_sheet(bgr)
        for oid, strip in zip(sheet["ids"], strips):
            is_grey = oid in {"casual_grey_hoodie"}
            rgba = remove_studio_bg(strip, is_grey_garment=is_grey)
            save_outfit(rgba, oid)
            saved_ids.append(oid)

    if saved_ids:
        build_contact_sheet(saved_ids, OUT_DIR / "qa_contact_sheet.jpg")


if __name__ == "__main__":
    main()
