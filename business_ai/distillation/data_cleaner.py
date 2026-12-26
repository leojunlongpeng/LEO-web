from __future__ import annotations

import hashlib
import re
from collections import defaultdict
from typing import Any, Dict, List, Set, Tuple

AI_CLICHE_PATTERNS: List[Tuple[re.Pattern[str], str]] = [
    (re.compile(r"值得注意的是[，,：:\s]*"), ""),
    (re.compile(r"总而言之[，,：:\s]*"), "结论："),
    (re.compile(r"综上所述[，,：:\s]*"), "结论："),
    (re.compile(r"不言而喻[，,：:\s]*"), ""),
    (re.compile(r"显而易见[，,：:\s]*"), ""),
    (re.compile(r"赋能抓手"), "核心方法"),
    (re.compile(r"赋能"), "支撑"),
    (re.compile(r"抓手"), "切入点"),
    (re.compile(r"双刃剑"), "利弊并存"),
]

_VALID_ROLES = {"system", "user", "assistant"}
_MERSENNE_PRIME = (1 << 61) - 1


def _normalize_text_for_hash(record: Dict[str, Any]) -> str:
    msgs = record.get("messages") or []
    parts = [f"{m.get('role', '').strip()}:{re.sub(r'\s+', ' ', str(m.get('content', '')).strip())}" for m in msgs]
    return "\n".join(parts)


def _shingles(text: str, k: int = 3) -> Set[str]:
    norm = re.sub(r"\s+", "", (text or "").lower())
    if not norm:
        return set()
    if len(norm) < k:
        return {norm}
    return {norm[i : i + k] for i in range(len(norm) - k + 1)}


def _exact_jaccard(a: Set[str], b: Set[str]) -> float:
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def clean_ai_cliches(text: str, is_casual: bool = False) -> Tuple[str, int]:
    """Remove/replace robotic AI clichés from assistant replies. Returns (cleaned, count)."""
    out = text or ""
    hits = 0
    for pat, repl in AI_CLICHE_PATTERNS:
        out, n = pat.subn(repl, out)
        hits += n
    if not is_casual:
        out = re.sub(r"结论：\s*结论：", "结论：", out)
    return out.strip(), hits


def is_valid_chatml(record: Dict[str, Any]) -> Tuple[bool, str]:
    msgs = record.get("messages")
    if not isinstance(msgs, list) or len(msgs) < 2:
        return False, "invalid_messages_list"
    has_user = False
    has_asst = False
    for m in msgs:
        if not isinstance(m, dict):
            return False, "non_dict_message"
        role = m.get("role")
        content = str(m.get("content") or "")
        if role not in _VALID_ROLES:
            return False, f"bad_role:{role}"
        if not content.strip():
            return False, "empty_content"
        # Gibberish replacement-char check
        if content.count("\ufffd") / max(1, len(content)) > 0.02:
            return False, "gibberish_chars"
        if role == "user":
            has_user = True
        if role == "assistant":
            has_asst = True
            if len(content.strip()) < 8:
                return False, "assistant_too_short"
            if content.count("<think>") != content.count("</think>"):
                return False, "unclosed_think_tag"
    if not (has_user and has_asst):
        return False, "missing_user_or_assistant"
    return True, "ok"


def sha256_dedup(records: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], int]:
    seen: Set[str] = set()
    kept: List[Dict[str, Any]] = []
    removed = 0
    for r in records:
        sig = hashlib.sha256(_normalize_text_for_hash(r).encode("utf-8")).hexdigest()
        if sig in seen:
            removed += 1
            continue
        seen.add(sig)
        kept.append(r)
    return kept, removed


def _deterministic_minhash_sig(shingles: Set[str], num_perm: int = 128) -> List[int]:
    if not shingles:
        return [0] * num_perm
    # Cap shingles cleanly on very long docs for fast O(N) MinHash while preserving high Jaccard sensitivity
    if len(shingles) > 350:
        ordered = sorted(shingles)
        step = max(1, len(ordered) // 350)
        sh_sample = ordered[::step][:350]
    else:
        sh_sample = list(shingles)
    # Fast deterministic linear hashing mod 2^61-1
    hashed = [int(hashlib.blake2b(s.encode("utf-8"), digest_size=8).hexdigest(), 16) for s in sh_sample]
    sig: List[int] = []
    for i in range(num_perm):
        a = (i * 2654435761 + 17) % _MERSENNE_PRIME
        b = (i * 40503 + 1013904223) % _MERSENNE_PRIME
        min_v = _MERSENNE_PRIME
        for hv in hashed:
            val = (a * hv + b) % _MERSENNE_PRIME
            if val < min_v:
                min_v = val
        sig.append(min_v)
    return sig


def minhash_lsh_dedup(
    records: List[Dict[str, Any]],
    threshold: float = 0.85,
    num_perm: int = 128,
) -> Tuple[List[Dict[str, Any]], int]:
    """Fuzzy dedup using datasketch MinHashLSH when installed, else pure-Python banded LSH + exact Jaccard."""
    if len(records) <= 1:
        return list(records), 0

    try:
        from datasketch import MinHash, MinHashLSH  # type: ignore

        lsh = MinHashLSH(threshold=threshold, num_perm=num_perm)
        kept: List[Dict[str, Any]] = []
        removed = 0
        for idx, rec in enumerate(records):
            mh = MinHash(num_perm=num_perm)
            for sh in _shingles(_normalize_text_for_hash(rec)):
                mh.update(sh.encode("utf-8"))
            if lsh.query(mh):
                removed += 1
                continue
            lsh.insert(f"r{idx}", mh)
            kept.append(rec)
        return kept, removed
    except ImportError:
        pass

    # Pure-Python equivalent: 128-perm MinHash + 16-band LSH + exact Jaccard verification
    bands = 16
    rows_per_band = max(1, num_perm // bands)
    buckets: Dict[Tuple[int, Tuple[int, ...]], List[int]] = defaultdict(list)
    kept_shingles: Dict[int, Set[str]] = {}
    kept: List[Dict[str, Any]] = []
    removed = 0

    for idx, rec in enumerate(records):
        sh = _shingles(_normalize_text_for_hash(rec))
        sig = _deterministic_minhash_sig(sh, num_perm=num_perm)
        candidates: Set[int] = set()
        band_keys = []
        for b in range(bands):
            bk = (b, tuple(sig[b * rows_per_band : (b + 1) * rows_per_band]))
            band_keys.append(bk)
            candidates.update(buckets.get(bk, []))

        is_dup = any(_exact_jaccard(sh, kept_shingles[c]) >= threshold for c in candidates)
        if is_dup:
            removed += 1
            continue
        kept_shingles[idx] = sh
        kept.append(rec)
        for bk in band_keys:
            buckets[bk].append(idx)

    return kept, removed


def clean_dataset_records(
    records: List[Dict[str, Any]],
    jaccard_threshold: float = 0.85,
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    input_count = len(records)
    sanitized: List[Dict[str, Any]] = []
    invalid_removed = 0
    invalid_reasons: Dict[str, int] = defaultdict(int)
    cliches_cleaned = 0

    for rec in records:
        rec_copy = {**rec}
        category = str((rec_copy.get("meta") or {}).get("category") or "")
        is_casual = category == "natural_casual"
        new_msgs = []
        for m in rec_copy.get("messages") or []:
            if not isinstance(m, dict):
                new_msgs.append(m)
                continue
            content = str(m.get("content") or "")
            if m.get("role") == "assistant":
                content, hits = clean_ai_cliches(content, is_casual=is_casual)
                cliches_cleaned += hits
            new_msgs.append({**m, "content": content})
        rec_copy["messages"] = new_msgs

        ok, reason = is_valid_chatml(rec_copy)
        if not ok:
            invalid_removed += 1
            invalid_reasons[reason] += 1
            continue
        sanitized.append(rec_copy)

    after_sha, sha_removed = sha256_dedup(sanitized)
    after_lsh, lsh_removed = minhash_lsh_dedup(after_sha, threshold=jaccard_threshold)

    report = {
        "input_count": input_count,
        "invalid_removed": invalid_removed,
        "invalid_reasons": dict(invalid_reasons),
        "cliches_cleaned": cliches_cleaned,
        "sha256_removed": sha_removed,
        "minhash_lsh_removed": lsh_removed,
        "jaccard_threshold": jaccard_threshold,
        "kept_count": len(after_lsh),
    }
    return after_lsh, report
