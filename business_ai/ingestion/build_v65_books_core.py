#!/usr/bin/env python3
"""Build the private v65_sa_books_core.zip (S 70% + A 30%, 10k-12k dense chunks).

Every selected chunk carries the mandatory header:
  【书名 | 作者/分类 | 章节】
C-tier books are never included.
"""
from __future__ import annotations

import argparse
import json
import re
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Tuple

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_INPUT = ROOT / "business_ai" / "data" / "harvested" / "baidu_group_chunks.jsonl"
DEFAULT_OUT = ROOT / "business_ai" / "data" / "harvested" / "v65_sa_books_core.zip"


def _header(row: Dict[str, Any]) -> str:
    title = str(row.get("book_title") or "未知书名")
    author_cat = str(row.get("author_or_category") or row.get("quality_category") or f"{row.get('quality_tier','A')}级·综合")
    chapter = str(row.get("chapter") or "正文").strip() or "正文"
    return f"【{title} | {author_cat} | {chapter}】"


def _ensure_header(row: Dict[str, Any]) -> str:
    txt = str(row.get("text") or "").strip()
    title = str(row.get("book_title") or "未知书名")
    if not txt.startswith(f"【{title} |"):
        txt = f"{_header(row)}\n{txt}"
    return txt


def _wave_order(by_book: Dict[str, List[Dict[str, Any]]], target: int) -> List[Dict[str, Any]]:
    """Round-robin stratified selection by book, then density within each wave."""
    for bid in by_book:
        by_book[bid].sort(key=lambda r: float(r.get("density_score") or 0.0), reverse=True)
    selected: List[Dict[str, Any]] = []
    wave = 0
    while len(selected) < target:
        added_this_wave = 0
        for bid in sorted(by_book.keys()):
            rows = by_book[bid]
            if wave < len(rows):
                selected.append(rows[wave])
                added_this_wave += 1
                if len(selected) >= target:
                    break
        if added_this_wave == 0:
            break
        wave += 1
    return selected


def build_core_zip(
    chunks_path: Path = DEFAULT_INPUT,
    out_zip: Path = DEFAULT_OUT,
    target_chunks: int = 11000,
    s_ratio: float = 0.70,
    per_book_cap: int = 30,
) -> Dict[str, Any]:
    s_pool: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    a_pool: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    total_rows = 0
    c_rows = 0
    with Path(chunks_path).open("r", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            total_rows += 1
            try:
                row = json.loads(line)
            except Exception:
                continue
            tier = str(row.get("quality_tier") or "A")
            if tier == "C":
                c_rows += 1
                continue
            if tier not in {"S", "A"}:
                continue
            if len(str(row.get("text") or "")) < 80:
                continue
            bid = str(row.get("book_id") or row.get("book_title") or "")
            if not bid:
                continue
            bucket = s_pool if tier == "S" else a_pool
            bucket[bid].append(row)

    # Cap ultra-long books so the pool remains stratified across the library.
    for pool in (s_pool, a_pool):
        for bid, rows in list(pool.items()):
            rows.sort(key=lambda r: float(r.get("density_score") or 0.0), reverse=True)
            d = {}
            for r in rows[:per_book_cap]:
                d.setdefault(str(r.get("book_id") or bid), []).append(r)
            # keep key simple
            pool[bid] = rows[:per_book_cap]

    s_total = sum(len(v) for v in s_pool.values())
    a_total = sum(len(v) for v in a_pool.values())
    target = max(1, int(target_chunks))
    want_s = int(round(target * s_ratio))
    want_a = target - want_s
    sel_s = _wave_order({k: list(v) for k, v in s_pool.items()}, min(want_s, s_total))
    sel_a = _wave_order({k: list(v) for k, v in a_pool.items()}, min(want_a, a_total))
    # Fill any shortfall from the other tier.
    if len(sel_s) + len(sel_a) < target:
        rem = target - len(sel_s) - len(sel_a)
        extra_a = _wave_order({k: [r for r in v if r not in sel_a] for k, v in a_pool.items()}, rem)
        sel_a.extend(extra_a)
        if len(sel_s) + len(sel_a) < target:
            rem = target - len(sel_s) - len(sel_a)
            extra_s = _wave_order({k: [r for r in v if r not in sel_s] for k, v in s_pool.items()}, rem)
            sel_s.extend(extra_s)
    selected = sel_s + sel_a
    # Deterministic order by tier, book title, density desc.
    selected.sort(key=lambda r: (str(r.get("quality_tier")), str(r.get("book_title")), -float(r.get("density_score") or 0.0)))

    out_zip = Path(out_zip)
    out_zip.parent.mkdir(parents=True, exist_ok=True)
    passage_path = out_zip.with_suffix(".jsonl")
    book_ids = set()
    with passage_path.open("w", encoding="utf-8") as pf:
        for i, r in enumerate(selected):
            book_ids.add(str(r.get("book_id") or r.get("book_title") or ""))
            txt = _ensure_header(r)
            head = _header(r)
            rec = {
                "chunk_id": r.get("chunk_id") or f"sa_{i:06d}",
                "book_id": r.get("book_id"),
                "book_title": r.get("book_title") or "未知书名",
                "chapter": r.get("chapter") or "正文",
                "quality_tier": r.get("quality_tier"),
                "quality_category": r.get("quality_category"),
                "author_or_category": r.get("author_or_category"),
                "metadata_header": head,
                "context_header": head,
                "text": txt,
                "density_score": r.get("density_score", 0.0),
            }
            pf.write(json.dumps(rec, ensure_ascii=False) + "\n")
    manifest = {
        "schema": "leobiz_v65_sa_books_core",
        "selected_chunks": len(selected),
        "s_chunks": len(sel_s),
        "a_chunks": len(sel_a),
        "books_covered": len(book_ids),
        "source_rows": total_rows,
        "c_rows_excluded": c_rows,
        "s_ratio_target": s_ratio,
        "s_ratio_actual": round(len(sel_s) / max(1, len(selected)), 4),
        "metadata_header_enforced": True,
        "privacy": "private; do not commit or upload publicly",
    }
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        zf.write(passage_path, arcname="essence_passages.jsonl")
        zf.writestr("MANIFEST.json", json.dumps(manifest, ensure_ascii=False, indent=2))
    passage_path.unlink(missing_ok=True)
    return {"out": str(out_zip), "bytes": out_zip.stat().st_size, **manifest}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--chunks", type=Path, default=DEFAULT_INPUT)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--target", type=int, default=11000)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    if args.dry_run:
        import tempfile

        td = Path(tempfile.mkdtemp(prefix="sa_books_dry_"))
        src = td / "chunks.jsonl"
        rows = []
        for i in range(60):
            tier = "S" if i % 10 < 7 else "A"
            rows.append(
                {
                    "chunk_id": f"c{i}",
                    "book_id": f"b{i%6}",
                    "book_title": f"测试书{i%6}",
                    "chapter": f"第{i%3+1}章",
                    "quality_tier": tier,
                    "quality_category": "价值投资",
                    "author_or_category": f"{tier}级·价值投资",
                    "text": f"【测试书{i%6} | {tier}级·价值投资 | 第{i%3+1}章】\n安全边际是内在价值与买入价格之间的缓冲，现金流验证决定企业长期价值，估值时必须核对应收账款、存货与资本开支。真正可靠的投研结论必须同时检查利润含金量、自由现金流与负债到期结构，避免把周期高点利润当成永续增长。段落编号 {i}",
                    "density_score": 10.0 - i * 0.01,
                }
            )
        src.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8")
        res = build_core_zip(src, td / "core.zip", target_chunks=20)
        print(json.dumps({"dry_run": True, **res}, ensure_ascii=False))
        return
    print(json.dumps(build_core_zip(args.chunks, args.out, target_chunks=args.target), ensure_ascii=False))


if __name__ == "__main__":
    main()
