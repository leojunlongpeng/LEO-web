from __future__ import annotations

import csv
import json
import re
from pathlib import Path
from typing import Any, Dict, List, Tuple

from business_ai.core.config import get_settings
from business_ai.ingestion.book_parser import (
    _slugify,
    build_summary_card,
    chunk_with_context,
    extract_book_chapters,
    extract_metacognitive_behaviors,
    merge_into_knowledge_graph,
)

# Strictly high-signal local cap per book for the low-RAM PPR + BM25 runtime index
MAX_LITE_CHUNKS_PER_BOOK = 4


def _blocks_to_text(blocks: List[Dict[str, Any]]) -> str:
    parts: List[str] = []
    for b in blocks or []:
        t = str(b.get("text") or "").strip()
        if t:
            parts.append(t)
    return "\n".join(parts)


def _load_study_book_chapters(book_dir: Path) -> List[Tuple[str, str]]:
    toc_path = book_dir / "toc.json"
    if not toc_path.is_file():
        return []
    toc = json.loads(toc_path.read_text(encoding="utf-8"))
    chapters: List[Tuple[str, str]] = []
    for cm in toc.get("chapters") or []:
        cid = cm.get("id")
        if not cid:
            continue
        ch_path = book_dir / "chapters" / f"{cid}.json"
        if not ch_path.is_file():
            continue
        ch_data = json.loads(ch_path.read_text(encoding="utf-8"))
        txt = _blocks_to_text(ch_data.get("blocks") or [])
        if txt:
            chapters.append((str(ch_data.get("title") or cm.get("title") or cid), txt))
    return chapters


def _load_buffett_volume_chapters(vol_id: str, manifest_path: Path) -> List[Tuple[str, str]]:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    target_vol = next((v for v in manifest.get("volumes") or [] if v.get("id") == vol_id), None)
    if not target_vol:
        return []
    chapters: List[Tuple[str, str]] = []
    ch_dir = manifest_path.parent / "chapters"
    for cm in target_vol.get("chapters") or []:
        cid = cm.get("id")
        if not cid:
            continue
        ch_path = ch_dir / f"{cid}.json"
        if not ch_path.is_file():
            continue
        ch_data = json.loads(ch_path.read_text(encoding="utf-8"))
        txt = _blocks_to_text(ch_data.get("blocks") or [])
        if txt:
            yr = ch_data.get("year") or ""
            ctitle = str(ch_data.get("title") or cid)
            label = f"{ctitle} ({yr})" if yr else ctitle
            chapters.append((label, txt))
    return chapters


def _select_top_signal_chunks(chunks: List[Dict[str, Any]], k: int = MAX_LITE_CHUNKS_PER_BOOK) -> List[Dict[str, Any]]:
    scored = sorted(
        chunks,
        key=lambda c: (len(c.get("entities") or []), len(c.get("text") or "")),
        reverse=True,
    )
    picked = [c for c in scored if c.get("entities")][:k]
    if len(picked) < k:
        seen = {c["chunk_id"] for c in picked}
        for c in chunks:
            if c["chunk_id"] not in seen:
                picked.append(c)
                seen.add(c["chunk_id"])
            if len(picked) >= k:
                break
    return picked


def ingest_confirmed_p0_treasury(
    catalog_csv: Path | None = None,
    max_lite_per_book: int = MAX_LITE_CHUNKS_PER_BOOK,
) -> Dict[str, Any]:
    """Read-only 4-layer ingestion of all confirmed P0 entries (Study 29 + Buffett 10v + Downloads 3)."""
    cfg = get_settings()
    cat_path = catalog_csv or (cfg.data_dir / "books_catalog.csv")
    if not cat_path.is_file():
        return {"ok": False, "error": f"Missing {cat_path}"}

    buffett_manifest = cfg.study_catalog_path.parent.parent / "buffett" / "manifest.json"
    harvested_dir = cfg.data_dir / "harvested"
    cards_dir = cfg.data_dir / "book_cards"
    harvested_dir.mkdir(parents=True, exist_ok=True)
    cards_dir.mkdir(parents=True, exist_ok=True)

    full_chunks_path = harvested_dir / "contextual_chunks.jsonl"
    beh_path = harvested_dir / "metacognitive_behaviors.jsonl"
    lite_chunks_path = cfg.data_dir / "lite_chunks.json"
    kg_local_path = cfg.data_dir / "knowledge_graph_local.json"
    kg_base_path = cfg.data_dir / "knowledge_graph.json"

    # Seed local KG from public base demo graph (never mutates public knowledge_graph.json!)
    if kg_base_path.is_file():
        kg_local_path.write_text(kg_base_path.read_text(encoding="utf-8"), encoding="utf-8")

    all_lite_chunks: List[Dict[str, Any]] = []
    processed_books: List[Dict[str, Any]] = []
    total_chapters = 0
    total_chunks = 0
    total_behaviors = 0

    with full_chunks_path.open("w", encoding="utf-8") as fc, beh_path.open("w", encoding="utf-8") as fb:
        with cat_path.open("r", encoding="utf-8", newline="") as f:
            rows = list(csv.DictReader(f))

        for row in rows:
            action = row.get("recommended_action") or ""
            if action not in {"INCLUDE_P0_STUDY_JSON", "INCLUDE_P0_BUFFETT_JSON", "INCLUDE_P0"}:
                continue

            fname = row.get("filename") or ""
            rpath = Path(row.get("remote_path") or "")
            book_title = fname
            chapters: List[Tuple[str, str]] = []

            if action == "INCLUDE_P0_STUDY_JSON":
                # Skip external pointer to Buffett 10v (already ingested cleanly as buffett_10v_json)
                if not rpath.is_dir():
                    continue
                chapters = _load_study_book_chapters(rpath)
            elif action == "INCLUDE_P0_BUFFETT_JSON":
                m = re.search(r"_(v\d{2})_", fname)
                vol_id = m.group(1) if m else ""
                chapters = _load_buffett_volume_chapters(vol_id, buffett_manifest)
            elif action == "INCLUDE_P0":
                if not rpath.is_file():
                    continue
                st, chapters = extract_book_chapters(rpath)
                if st != "OK":
                    continue
                book_title = re.sub(r"^\d{2,6}[\s_\-]*", "", rpath.stem)
                book_title = re.sub(r"\[精品\]", "", book_title).strip("《》 ") or rpath.stem

            if not chapters:
                continue

            chunks = chunk_with_context(book_title, chapters, target_chars=820, overlap_chars=120)
            summary_md = build_summary_card(book_title, chapters, chunks)
            behaviors = extract_metacognitive_behaviors(book_title, chunks)

            # Layer 1: full contextual chunks (for Qdrant Cloud + Stage C distillation)
            for ch in chunks:
                fc.write(json.dumps(ch, ensure_ascii=False) + "\n")

            # Layer 2: macro book summary card
            card_path = cards_dir / f"{_slugify(book_title)}_summary_card.md"
            card_path.write_text(summary_md, encoding="utf-8")

            # Layer 3: atomic metacognitive behaviors
            for b in behaviors:
                fb.write(json.dumps(b, ensure_ascii=False) + "\n")

            # Layer 4: high-signal lite chunks & local PPR graph
            lite_sel = _select_top_signal_chunks(chunks, k=max_lite_per_book)
            all_lite_chunks.extend(lite_sel)
            merge_into_knowledge_graph(kg_local_path, lite_sel)

            total_chapters += len(chapters)
            total_chunks += len(chunks)
            total_behaviors += len(behaviors)
            processed_books.append(
                {
                    "title": book_title,
                    "group": row.get("source_group"),
                    "chapters": len(chapters),
                    "chunks": len(chunks),
                    "lite_chunks": len(lite_sel),
                    "behaviors": len(behaviors),
                }
            )

    lite_chunks_path.write_text(json.dumps(all_lite_chunks, ensure_ascii=False), encoding="utf-8")
    kg_data = json.loads(kg_local_path.read_text(encoding="utf-8")) if kg_local_path.is_file() else {"nodes": [], "edges": []}

    return {
        "ok": True,
        "books_processed": len(processed_books),
        "total_chapters": total_chapters,
        "total_full_chunks": total_chunks,
        "total_lite_chunks": len(all_lite_chunks),
        "total_behaviors": total_behaviors,
        "kg_local_nodes": len(kg_data.get("nodes") or []),
        "kg_local_edges": len(kg_data.get("edges") or []),
        "files": {
            "full_chunks_jsonl_mb": round(full_chunks_path.stat().st_size / (1024 * 1024), 2),
            "lite_chunks_json_kb": round(lite_chunks_path.stat().st_size / 1024, 1),
            "kg_local_json_kb": round(kg_local_path.stat().st_size / 1024, 1),
        },
        "sample_books": processed_books[:8] + processed_books[-4:],
    }


def main() -> None:
    print(json.dumps(ingest_confirmed_p0_treasury(), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
