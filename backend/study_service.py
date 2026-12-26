from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.buffett_service import normalize_query, search_library as search_buffett_10v
from backend.config import FRONTEND_DIR

STUDY_DIR = FRONTEND_DIR / "data" / "study"
CATALOG_PATH = STUDY_DIR / "catalog.json"
BOOKS_DIR = STUDY_DIR / "books"

_SAFE_ID = re.compile(r"^[a-z0-9-]+$")
_LOCK = threading.RLock()
_CATALOG_CACHE: Optional[Dict[str, Any]] = None
_INDEX_CACHE: Optional[List[Dict[str, Any]]] = None


def get_catalog() -> Dict[str, Any]:
    global _CATALOG_CACHE
    with _LOCK:
        if _CATALOG_CACHE is None:
            if not CATALOG_PATH.exists():
                return {"ok": False, "error": "书房书库尚未建置"}
            _CATALOG_CACHE = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
        return _CATALOG_CACHE


def get_book_toc(book_id: str) -> Optional[Dict[str, Any]]:
    bid = str(book_id or "").strip()
    if not _SAFE_ID.match(bid):
        return None
    p = BOOKS_DIR / bid / "toc.json"
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


def get_book_chapter(book_id: str, ch_id: str) -> Optional[Dict[str, Any]]:
    bid = str(book_id or "").strip()
    cid = str(ch_id or "").strip()
    if not _SAFE_ID.match(bid) or not _SAFE_ID.match(cid):
        return None
    p = BOOKS_DIR / bid / "chapters" / f"{cid}.json"
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


def _ensure_index() -> List[Dict[str, Any]]:
    global _INDEX_CACHE
    with _LOCK:
        if _INDEX_CACHE is not None:
            return _INDEX_CACHE
        cat = get_catalog()
        docs: List[Dict[str, Any]] = []
        for book in cat.get("books", []):
            if book.get("external_route"):
                continue
            bid = book["id"]
            toc = get_book_toc(bid)
            if not toc:
                continue
            for cm in toc.get("chapters", []):
                ch = get_book_chapter(bid, cm["id"])
                if not ch:
                    continue
                raws = [b.get("text", "") for b in ch.get("blocks", [])]
                lows = [t.lower() for t in raws]
                docs.append({
                    "book_id": bid,
                    "book_title": book["title"],
                    "author": book["author"],
                    "category": book["category"],
                    "ch_id": ch["id"],
                    "ch_title": ch["title"],
                    "raws": raws,
                    "lows": lows,
                })
        _INDEX_CACHE = docs
        return _INDEX_CACHE


def search_study(
    query: str,
    book_id: str = "",
    category: str = "",
    limit: int = 80,
) -> Dict[str, Any]:
    raw_q = str(query or "").strip()
    if not raw_q:
        return {
            "ok": True,
            "query": "",
            "normalized_query": "",
            "elapsed_ms": 0.0,
            "total_matches": 0,
            "total_books_hit": 0,
            "groups": [],
        }

    t0 = time.perf_counter()
    norm_q = normalize_query(raw_q)
    terms = [t for t in norm_q.split() if t]
    if not terms:
        return {"ok": True, "query": raw_q, "normalized_query": "", "total_matches": 0, "total_books_hit": 0, "groups": []}

    docs = _ensure_index()
    clean_bid = str(book_id or "").strip()
    clean_cat = str(category or "").strip()
    groups_map: Dict[str, Dict[str, Any]] = {}
    total_matches = 0

    for d in docs:
        if clean_bid and clean_bid != "buffett-complete-10v" and d["book_id"] != clean_bid:
            continue
        if clean_bid == "buffett-complete-10v":
            continue
        if clean_cat and clean_cat != "all" and d["category"] != clean_cat:
            continue

        ch_hits = 0
        first_hit: Optional[Dict[str, Any]] = None
        for bidx, bl in enumerate(d["lows"]):
            if all(t in bl for t in terms):
                primary = terms[0]
                pos = bl.find(primary)
                if pos < 0:
                    continue
                cnt = bl.count(primary)
                ch_hits += cnt
                if first_hit is None:
                    raw_t = d["raws"][bidx]
                    s0 = max(0, pos - 36)
                    s1 = min(len(raw_t), pos + len(primary) + 64)
                    first_hit = {
                        "ch_id": d["ch_id"],
                        "ch_title": d["ch_title"],
                        "block_idx": bidx,
                        "snippet_before": ("…" if s0 > 0 else "") + raw_t[s0:pos],
                        "snippet_match": raw_t[pos:pos + len(primary)],
                        "snippet_after": raw_t[pos + len(primary):s1] + ("…" if s1 < len(raw_t) else ""),
                    }
        if ch_hits > 0 and first_hit is not None:
            total_matches += ch_hits
            first_hit["count"] = ch_hits
            g = groups_map.setdefault(d["book_id"], {
                "book_id": d["book_id"],
                "book_title": d["book_title"],
                "author": d["author"],
                "category": d["category"],
                "route_type": "study",
                "total_in_book": 0,
                "hits": [],
            })
            g["total_in_book"] += ch_hits
            if len(g["hits"]) < 6:
                g["hits"].append(first_hit)

    # Also cross-search the unabridged 10-volume 《巴菲特全集》 when appropriate!
    if (not clean_bid or clean_bid == "buffett-complete-10v") and (not clean_cat or clean_cat in ("all", "buffett_munger")):
        bf_res = search_buffett_10v(query=raw_q, limit=6)
        if bf_res.get("total_matches", 0) > 0:
            total_matches += bf_res["total_matches"]
            groups_map["buffett-complete-10v"] = {
                "book_id": "buffett-complete-10v",
                "book_title": "巴菲特全集·十卷本",
                "author": "沃伦·巴菲特 / 查理·芒格",
                "category": "buffett_munger",
                "route_type": "buffett",
                "total_in_book": bf_res["total_matches"],
                "hits": [
                    {
                        "ch_id": h["ch_id"],
                        "ch_title": f"VOL.{h['vol_num']:02d} · {h['title']}",
                        "block_idx": h["block_idx"],
                        "snippet_before": h["snippet_before"],
                        "snippet_match": h["snippet_match"],
                        "snippet_after": h["snippet_after"],
                        "count": h["match_count_in_ch"],
                    }
                    for h in bf_res.get("results", [])[:6]
                ],
            }

    groups = sorted(groups_map.values(), key=lambda g: -g["total_in_book"])
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
    return {
        "ok": True,
        "query": raw_q,
        "normalized_query": norm_q,
        "elapsed_ms": elapsed_ms,
        "total_matches": total_matches,
        "total_books_hit": len(groups),
        "groups": groups[:limit],
    }
