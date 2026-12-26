from __future__ import annotations

import re
from typing import Any, Dict, List, Set

_BOOK_RE = re.compile(r"《([^》]{2,40})》")
_NUM_RE = re.compile(r"(?<!\w)(\d{1,5}(?:\.\d+)?)\s*(%|倍|元|美元|港元|万|亿|bp)")
_THINK_RE = re.compile(r"<think>.*?</think>", flags=re.DOTALL | re.IGNORECASE)


def strip_thinking(text: str) -> str:
    return _THINK_RE.sub("", text or "").strip()


def _normalize_book(title: str) -> str:
    return re.sub(r"[\s·•、，,：:（）()\-_—]", "", (title or "").lower())


def verify_citations(
    response_text: str,
    retrieved_chunks: List[Dict[str, Any]],
    ppr_paths: List[Dict[str, Any]] | None = None,
    leoquant_snapshot: Dict[str, Any] | None = None,
    skill_cards: List[Dict[str, Any]] | None = None,
    extra_known_books: List[str] | None = None,
) -> Dict[str, Any]:
    """Deterministic citation & numeric grounding check against retrieved evidence."""
    visible = strip_thinking(response_text)

    allowed_books_raw: List[str] = []
    evidence_corpus_parts: List[str] = []

    for ch in retrieved_chunks or []:
        t = str(ch.get("book_title") or "")
        if t:
            allowed_books_raw.append(t)
        ch_txt = str(ch.get("text") or "")
        ch_hdr = str(ch.get("context_header") or "")
        evidence_corpus_parts.append(ch_txt)
        evidence_corpus_parts.append(ch_hdr)
        # Allow book titles literally referenced inside a retrieved passage
        for bm in _BOOK_RE.finditer(f"{ch_hdr} {ch_txt}"):
            allowed_books_raw.append(bm.group(1).strip())

    for p in ppr_paths or []:
        for key in ("from_book", "to_book", "book_title"):
            val = str(p.get(key) or "")
            if val:
                allowed_books_raw.append(val)
        evidence_corpus_parts.append(str(p.get("path_text") or ""))

    for sk in skill_cards or []:
        evidence_corpus_parts.append(str(sk.get("raw") or ""))

    if leoquant_snapshot:
        evidence_corpus_parts.append(str(leoquant_snapshot))

    for bk in extra_known_books or []:
        if bk:
            allowed_books_raw.append(str(bk))

    allowed_norm: Set[str] = {_normalize_book(b) for b in allowed_books_raw if b}
    evidence_corpus = " ".join(evidence_corpus_parts)

    # Check 《Book》 titles
    mentioned_books = []
    seen_b: Set[str] = set()
    for m in _BOOK_RE.finditer(visible):
        raw_t = m.group(1).strip()
        if raw_t not in seen_b:
            seen_b.add(raw_t)
            mentioned_books.append(raw_t)

    verified_books: List[str] = []
    unverified_books: List[str] = []
    for bk in mentioned_books:
        nb = _normalize_book(bk)
        matched = any(nb == ab or (len(nb) >= 2 and (nb in ab or ab in nb)) for ab in allowed_norm)
        if matched:
            verified_books.append(bk)
        else:
            unverified_books.append(bk)

    # Check key numeric claims (avoid flagging trivial rhetorical numbers like "1、2、3步" or "30%预付款" unless absent)
    raw_nums: List[str] = []
    seen_n: Set[str] = set()
    for m in _NUM_RE.finditer(visible):
        num_val = m.group(1)
        unit = m.group(2)
        token = f"{num_val}{unit}"
        if token in seen_n:
            continue
        seen_n.add(token)
        # Skip generic procedural anchors when no retrieval claims are asserted
        if num_val in {"0", "1", "2", "3", "4", "5"} and unit in {"倍"}:
            continue
        raw_nums.append(token)

    verified_numbers: List[str] = []
    unverified_numbers: List[str] = []
    for tok in raw_nums:
        num_only = re.match(r"(\d+(?:\.\d+)?)", tok)
        val = num_only.group(1) if num_only else tok
        # Check direct match or percentage representation in LeoQuant snapshot JSON (e.g. 0.1575 <-> 15.75%)
        found = val in evidence_corpus or tok in evidence_corpus
        if not found and tok.endswith("%"):
            try:
                dec = float(val) / 100.0
                for fmt in (f"{dec:.4f}", f"{dec:.3f}", f"{dec:.2f}"):
                    if fmt in evidence_corpus:
                        found = True
                        break
            except ValueError:
                pass
        if found:
            verified_numbers.append(tok)
        else:
            unverified_numbers.append(tok)

    has_issues = bool(unverified_books or unverified_numbers)
    status = "partial_verify" if has_issues else "verified"

    annotated_text = visible
    notes: List[str] = []
    if unverified_books:
        notes.append("书目未在本次检索切片命中：" + "、".join(f"《{b}》" for b in unverified_books))
    if unverified_numbers:
        notes.append("以下数值未在本次检索/快照中直接命中，建议二次核实：" + "、".join(unverified_numbers))
    if notes:
        annotated_text = (
            visible.rstrip()
            + "\n\n> **校验提示 [待核实]**："
            + "；".join(notes)
            + "。"
        )

    return {
        "status": status,
        "badge_label": "✅ 引用与数值校验通过" if status == "verified" else "⚠️ 含待核实引用/数值",
        "verified_books": verified_books,
        "unverified_books": unverified_books,
        "verified_numbers": verified_numbers,
        "unverified_numbers": unverified_numbers,
        "annotated_text": annotated_text,
    }
