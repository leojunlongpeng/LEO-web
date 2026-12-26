#!/usr/bin/env python3
"""Read-only parser converting all 10 volumes of 《巴菲特全集_十卷本》 into
lightweight per-chapter JSON files + manifest for the Private Library web reader.

Never modifies, moves, or deletes any file on ~/Desktop.
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Tuple

import fitz  # PyMuPDF

SRC_DIR = Path("/Users/leo/Desktop/巴菲特全集_十卷本")
OUT_DIR = Path("/Users/leo/.gemini/antigravity/scratch/leoquant-daily-hub/frontend/data/buffett")
CHAPTERS_DIR = OUT_DIR / "chapters"

VOL_META = {
    1: ("奥马哈的复利起点", "巴菲特合伙企业致合伙人信（1957–1970）", "1957–1970"),
    2: ("从纺织厂到资本帝国", "伯克希尔早期与成长期致股东信（1969–1990）", "1969–1990"),
    3: ("股东的信·复利的中场", "伯克希尔年度致股东信（1991–2005）", "1991–2005"),
    4: ("股东的信·世纪的答卷", "伯克希尔年度致股东信（2006–2023）", "2006–2023"),
    5: ("奥马哈的朝圣", "伯克希尔年度股东大会问答全录（1994–1998）", "1994–1998"),
    6: ("危机的年代", "伯克希尔年度股东大会问答全录（1999–2004）", "1999–2004"),
    7: ("泡沫与重建", "伯克希尔年度股东大会问答全录（2005–2009）", "2005–2009"),
    8: ("复苏与传承", "伯克希尔年度股东大会问答全录（2010–2014）", "2010–2014"),
    9: ("最后的谢幕", "伯克希尔年度股东大会问答全录（2015–2020）", "2015–2020"),
    10: ("巴菲特的思想边界", "罕见报刊专栏、演讲与宏观测算（1951–2018）", "1951–2018"),
}

SPEAKER_RE = re.compile(
    r"^(沃伦[·•]?巴菲特|巴菲特|查理[·•]?芒格|芒格|提问者(?:\s*\d+)?|股东(?:\s*\d+)?|"
    r"观众|主持人|格雷格[·•]?阿贝尔|阿贝尔|阿吉特[·•]?贾恩|贾恩|贝基[·•]?奎克|"
    r"卡罗尔[·•]?卢米斯|安德鲁[·•]?罗斯[·•]?索尔金)[：:]\s*(.+)$"
)
SUBHEAD_RE = re.compile(
    r"^(?:"
    r"\d{1,2}[\.、．]\s*\S.{1,38}|"
    r"[一二三四五六七八九十]{1,3}[、\.．]\s*\S.{1,38}|"
    r"第[一二三四五六七八九十\d]+[部分章节回篇卷].{0,32}|"
    r"\d{4}年[^\s，。；：！？]{2,26}|"
    r"Q\d+[：:].{1,42}"
    r")$"
)
QUOTE_START_RE = re.compile(r"^(?:注[：:（(]|编者按[：:]|附注[：:]|备注[：:]|来源[：:])")
PAGE_NUM_RE = re.compile(r"^[\-\s—·]*\d{1,4}[\-\s—·]*$")
YEAR_RE = re.compile(r"(19[5-9]\d|20[0-2]\d)")
SKIP_TITLES = {"封面", "本卷目录", "目录", "总目录", "全书总目录"}


def is_cjk(ch: str) -> bool:
    code = ord(ch)
    return (
        0x4E00 <= code <= 0x9FFF
        or 0x3400 <= code <= 0x4DBF
        or 0x3000 <= code <= 0x303F
        or 0xFF00 <= code <= 0xFFEF
    )


def join_lines(prev: str, nxt: str) -> str:
    if not prev:
        return nxt
    if not nxt:
        return prev
    if is_cjk(prev[-1]) or is_cjk(nxt[0]):
        return prev + nxt
    if prev.endswith("-") and nxt[0].isascii() and nxt[0].isalpha():
        return prev[:-1] + nxt
    return prev + " " + nxt


def normalize_heading_key(s: str) -> str:
    return re.sub(r"[\s·•—\-:：、，。\(\)（）]", "", s)


def extract_page_lines(page: fitz.Page, running_keys: set) -> List[Dict[str, Any]]:
    """Extract ordered text lines with font size, bold flag, and bounding boxes."""
    h = page.rect.height
    d = page.get_text("dict")
    lines_out: List[Dict[str, Any]] = []
    for blk in d.get("blocks", []):
        if blk.get("type") != 0:
            continue
        for ln in blk.get("lines", []):
            bbox = ln.get("bbox", [0, 0, 0, 0])
            y0, y1 = bbox[1], bbox[3]
            spans = ln.get("spans", [])
            if not spans:
                continue
            text = "".join(sp.get("text", "") for sp in spans).strip()
            if not text:
                continue
            # Filter standalone page number footers
            if y0 > h - 62 and PAGE_NUM_RE.match(text):
                continue
            if y1 < 50 and PAGE_NUM_RE.match(text):
                continue
            # Filter repeated running headers at very top
            if y1 < 58 and normalize_heading_key(text) in running_keys:
                continue
            max_sz = max((sp.get("size", 10.0) for sp in spans), default=10.0)
            is_bold = any(
                (sp.get("flags", 0) & 16) != 0
                or "bold" in str(sp.get("font", "")).lower()
                or "heavy" in str(sp.get("font", "")).lower()
                or "black" in str(sp.get("font", "")).lower()
                for sp in spans
            )
            lines_out.append({
                "text": text,
                "x0": bbox[0],
                "x1": bbox[2],
                "y0": y0,
                "y1": y1,
                "size": round(max_sz, 2),
                "bold": is_bold,
            })
    return lines_out


def lines_to_blocks(
    lines: List[Dict[str, Any]],
    chapter_title: str,
    body_size: float,
    page_left_margin: float,
    page_right_edge: float,
) -> List[Dict[str, Any]]:
    """Group soft-wrapped PDF lines into clean semantic blocks."""
    if not lines:
        return []

    ch_key = normalize_heading_key(chapter_title)
    blocks: List[Dict[str, Any]] = []
    cur_text = ""
    cur_x0 = 0.0
    cur_prev_y1 = 0.0
    cur_prev_x1 = 0.0
    cur_prev_page = -1

    def flush_cur(force_quote: bool = False) -> None:
        nonlocal cur_text, cur_x0
        t = re.sub(r"\s{2,}", " ", cur_text).strip()
        if not t:
            cur_text = ""
            return
        # Skip duplicate chapter title right at very top of chapter
        if len(blocks) == 0 and normalize_heading_key(t) == ch_key:
            cur_text = ""
            return
        sp_m = SPEAKER_RE.match(t)
        if sp_m:
            blocks.append({"type": "qa", "speaker": sp_m.group(1), "text": sp_m.group(2).strip()})
        elif force_quote or QUOTE_START_RE.match(t):
            blocks.append({"type": "quote", "text": t})
        else:
            blocks.append({"type": "p", "text": t})
        cur_text = ""

    # Determine typical line width to spot intentional short-line paragraph breaks
    content_width = max(200.0, page_right_edge - page_left_margin)

    for ln in lines:
        t = ln["text"]
        sz = ln["size"]
        bold = ln["bold"]
        x0 = ln["x0"]
        x1 = ln["x1"]
        y0 = ln["y0"]
        y1 = ln["y1"]
        pg = ln["page"]

        # Skip exact duplicate title line inside first 2 lines
        if len(blocks) == 0 and not cur_text and normalize_heading_key(t) == ch_key:
            continue

        is_big_heading = (sz >= body_size + 1.4 and len(t) <= 68)
        is_bold_subhead = (
            bold
            and len(t) <= 44
            and not t.endswith(("。", "，", "；", "、"))
            and not SPEAKER_RE.match(t)
        )
        is_pat_subhead = (
            len(t) <= 38
            and SUBHEAD_RE.match(t) is not None
            and not t.endswith(("。", "，", "；"))
            and not cur_text.endswith(("，", "、", "（", "("))
        )

        if is_big_heading or is_bold_subhead or is_pat_subhead:
            flush_cur()
            htype = "h2" if (sz >= body_size + 2.0 or bold) else "h3"
            if not (blocks and blocks[-1]["type"] in ("h2", "h3") and blocks[-1]["text"] == t):
                blocks.append({"type": htype, "text": t})
            cur_prev_y1 = y1
            cur_prev_x1 = x1
            cur_prev_page = pg
            continue

        # New speaker turn always starts a fresh block
        if SPEAKER_RE.match(t):
            flush_cur()
            cur_text = t
            cur_x0 = x0
            cur_prev_y1 = y1
            cur_prev_x1 = x1
            cur_prev_page = pg
            continue

        # Determine if line starts a new paragraph
        new_para = False
        if not cur_text:
            new_para = True
        elif pg != cur_prev_page:
            # Across page boundary: break only if previous line ended sentence cleanly
            if cur_text[-1] in "。！？；：”’」』)" and (x0 - page_left_margin >= 10 or (cur_prev_x1 - page_left_margin) < content_width * 0.80):
                new_para = True
        else:
            ygap = y0 - cur_prev_y1
            if ygap > body_size * 1.15:
                new_para = True
            elif (x0 - page_left_margin) >= body_size * 1.25 and cur_text[-1] in "。！？；：”’」』":
                new_para = True
            elif (cur_prev_x1 - page_left_margin) < content_width * 0.72 and cur_text[-1] in "。！？：；”’」』":
                new_para = True

        if new_para:
            flush_cur()
            cur_text = t
            cur_x0 = x0
        else:
            cur_text = join_lines(cur_text, t)

        cur_prev_y1 = y1
        cur_prev_x1 = x1
        cur_prev_page = pg

    flush_cur()
    return blocks


def parse_chapter_list(doc: fitz.Document, vol_num: int, vol_title: str) -> List[Tuple[str, int, int]]:
    """Build complete non-overlapping (title, start_page_1idx, end_page_1idx) list."""
    toc = doc.get_toc()
    n_pages = len(doc)
    entries: List[Tuple[int, str, int]] = []
    for lvl, title, page in toc:
        t = title.strip()
        if not t or t in SKIP_TITLES:
            continue
        p = max(1, min(n_pages, int(page)))
        entries.append((lvl, t, p))

    if not entries:
        return [(f"{vol_title}（全卷）", 1, n_pages)]

    # Keep level-2+ chapters, plus level-1 items that either have no children right after
    # or contain actual pages before their first level-2 child.
    kept: List[Tuple[str, int]] = []
    for i, (lvl, title, page) in enumerate(entries):
        if lvl == 1:
            if i + 1 < len(entries) and entries[i + 1][0] > 1:
                # Keep section header only if it spans >= 1 full body page before first child
                if entries[i + 1][2] - page >= 2:
                    kept.append((title, page))
            else:
                kept.append((title, page))
        else:
            kept.append((title, page))

    # Deduplicate same start page + title
    dedup: List[Tuple[str, int]] = []
    for t, p in kept:
        if dedup and dedup[-1][0] == t and dedup[-1][1] == p:
            continue
        dedup.append((t, p))

    # Convert to exact inclusive page ranges
    ranges: List[Tuple[str, int, int]] = []
    for i, (t, start_p) in enumerate(dedup):
        if i + 1 < len(dedup):
            next_p = dedup[i + 1][1]
            # If next chapter starts on same page, keep 1 page overlap rather than dropping
            end_p = max(start_p, next_p - 1) if next_p > start_p else start_p
        else:
            end_p = n_pages
        ranges.append((t, start_p, end_p))
    return ranges


def detect_volume_typography(doc: fitz.Document) -> Tuple[float, float, float]:
    """Detect median body font size, left margin, and right edge across sample pages."""
    sizes: List[float] = []
    x0s: List[float] = []
    x1s: List[float] = []
    step = max(1, len(doc) // 18)
    for i in range(0, len(doc), step):
        d = doc[i].get_text("dict")
        for blk in d.get("blocks", []):
            if blk.get("type") != 0:
                continue
            for ln in blk.get("lines", []):
                bbox = ln.get("bbox", [0, 0, 0, 0])
                txt = "".join(sp.get("text", "") for sp in ln.get("spans", [])).strip()
                if len(txt) < 16:
                    continue
                for sp in ln.get("spans", []):
                    sizes.append(round(sp.get("size", 10.0), 1))
                x0s.append(bbox[0])
                x1s.append(bbox[2])
    sizes.sort()
    x0s.sort()
    x1s.sort()
    body_sz = sizes[len(sizes) // 2] if sizes else 10.5
    left_m = x0s[max(0, int(len(x0s) * 0.12))] if x0s else 60.0
    right_e = x1s[min(len(x1s) - 1, int(len(x1s) * 0.90))] if x1s else 520.0
    return body_sz, left_m, right_e


def main() -> None:
    CHAPTERS_DIR.mkdir(parents=True, exist_ok=True)
    # Remove any stale JSON from earlier runs (never touches Desktop source)
    for old in CHAPTERS_DIR.glob("*.json"):
        old.unlink()

    vol_files = sorted(
        f for f in SRC_DIR.iterdir()
        if f.is_file() and f.suffix.lower() == ".pdf" and f.name[:2].isdigit()
    )
    if len(vol_files) != 10:
        raise RuntimeError(f"Expected 10 volume PDFs, found {len(vol_files)}")

    manifest_volumes: List[Dict[str, Any]] = []
    all_chapter_records: List[Dict[str, Any]] = []
    grand_raw_chars = 0
    grand_out_chars = 0
    grand_pages = 0
    max_file_bytes = 0

    for vf in vol_files:
        vol_num = int(vf.name[:2])
        vol_id = f"v{vol_num:02d}"
        meta_title, meta_sub, meta_span = VOL_META.get(vol_num, (vf.stem, "", ""))
        doc = fitz.open(str(vf))
        n_pages = len(doc)
        grand_pages += n_pages

        body_sz, left_m, right_e = detect_volume_typography(doc)
        running_keys = {normalize_heading_key(meta_title)}
        for lvl, title, _ in doc.get_toc():
            if lvl == 1:
                running_keys.add(normalize_heading_key(title))

        # Track raw characters across whole volume (for integrity check)
        raw_vol_chars = sum(len(doc[p].get_text("text").strip()) for p in range(n_pages))
        grand_raw_chars += raw_vol_chars

        ranges = parse_chapter_list(doc, vol_num, meta_title)
        vol_chapters_meta: List[Dict[str, Any]] = []
        vol_out_chars = 0

        for cidx, (ch_title, start_p, end_p) in enumerate(ranges, start=1):
            ch_id = f"{vol_id}-c{cidx:03d}"
            collected_lines: List[Dict[str, Any]] = []
            for pno in range(start_p, end_p + 1):
                page_lines = extract_page_lines(doc[pno - 1], running_keys)
                for ln in page_lines:
                    ln["page"] = pno
                    collected_lines.append(ln)

            blocks = lines_to_blocks(collected_lines, ch_title, body_sz, left_m, right_e)
            ch_chars = sum(len(b.get("text", "")) + len(b.get("speaker", "")) for b in blocks)
            vol_out_chars += ch_chars

            # Extract representative preview snippet
            preview = ""
            for b in blocks:
                if b["type"] in ("p", "qa") and len(b["text"]) >= 24:
                    preview = b["text"][:110].strip()
                    break

            ym = YEAR_RE.search(ch_title)
            year_val = ym.group(1) if ym else meta_span

            ch_payload = {
                "id": ch_id,
                "vol_id": vol_id,
                "vol_num": vol_num,
                "vol_title": meta_title,
                "title": ch_title,
                "year": year_val,
                "start_page": start_p,
                "end_page": end_p,
                "char_count": ch_chars,
                "read_min": max(1, round(ch_chars / 480)),
                "prev_id": None,
                "next_id": None,
                "blocks": blocks,
            }
            all_chapter_records.append(ch_payload)
            vol_chapters_meta.append({
                "id": ch_id,
                "num_in_vol": cidx,
                "title": ch_title,
                "year": year_val,
                "start_page": start_p,
                "end_page": end_p,
                "char_count": ch_chars,
                "read_min": ch_payload["read_min"],
                "preview": preview,
            })

        doc.close()
        grand_out_chars += vol_out_chars
        manifest_volumes.append({
            "id": vol_id,
            "num": vol_num,
            "title": meta_title,
            "subtitle": meta_sub,
            "year_span": meta_span,
            "pages": n_pages,
            "char_count": vol_out_chars,
            "chapter_count": len(vol_chapters_meta),
            "chapters": vol_chapters_meta,
        })
        print(
            f"[VOL {vol_num:02d}] {meta_title}: {n_pages} pp, {len(vol_chapters_meta)} ch, "
            f"{vol_out_chars:,} chars ({vol_out_chars / max(1, raw_vol_chars) * 100:.1f}% of raw)"
        )

    # Link prev_id / next_id seamlessly across all 10 volumes
    for i, ch in enumerate(all_chapter_records):
        ch["prev_id"] = all_chapter_records[i - 1]["id"] if i > 0 else None
        ch["next_id"] = all_chapter_records[i + 1]["id"] if i + 1 < len(all_chapter_records) else None
        out_path = CHAPTERS_DIR / f"{ch['id']}.json"
        raw_json = json.dumps(ch, ensure_ascii=False, separators=(",", ":"))
        out_path.write_text(raw_json, encoding="utf-8")
        sz = out_path.stat().st_size
        if sz > max_file_bytes:
            max_file_bytes = sz

    total_json_bytes = sum(p.stat().st_size for p in CHAPTERS_DIR.glob("*.json"))
    manifest = {
        "title": "沃伦·巴菲特全集（十卷本）",
        "year_span": "1951–2023",
        "total_volumes": len(manifest_volumes),
        "total_chapters": len(all_chapter_records),
        "total_pages": grand_pages,
        "total_chars": grand_out_chars,
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "volumes": manifest_volumes,
    }
    manifest_path = OUT_DIR / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    retention = grand_out_chars / max(1, grand_raw_chars) * 100
    print("\n=== BUILD COMPLETE ===")
    print(f"Volumes:        {len(manifest_volumes)}")
    print(f"Chapters:       {len(all_chapter_records)}")
    print(f"Pages:          {grand_pages:,}")
    print(f"Raw chars:      {grand_raw_chars:,}")
    print(f"Extracted chars:{grand_out_chars:,} ({retention:.2f}% retained)")
    print(f"Manifest size:  {manifest_path.stat().st_size / 1024:.1f} KB")
    print(f"Chapters total: {total_json_bytes / 1024 / 1024:.2f} MB")
    print(f"Max single file:{max_file_bytes / 1024:.1f} KB")


if __name__ == "__main__":
    main()
