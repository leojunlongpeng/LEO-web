from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import random
import re
import subprocess
import sys
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

_WS = Path(__file__).resolve().parents[2]
if str(_WS) not in sys.path:
    sys.path.insert(0, str(_WS))

from business_ai.kaggle_distill_factory.provenance import DATA_DIR, upsert_records

RAW_DIR = DATA_DIR / "raw_sources"
EVAL_ISOLATED_DIR = DATA_DIR / "eval_isolated"
WEB_MD_PATH = DATA_DIR / "open_web_markdown.jsonl"
DISTILLED_PATH = DATA_DIR / "multi_teacher_distilled.jsonl"
OPCD_SIMPO_PATH = DATA_DIR / "opcd_simpo_pairs.jsonl"
MIXED_OUT_DIR = DATA_DIR / "mixed_out"

AI_CLICHE_PATTERNS = [
    "总而言之",
    "值得注意的是",
    "双刃剑",
    "赋能抓手",
    "毋庸置疑",
    "综上所述",
]

# Golden mixture ratios (must sum to 1.0)
GOLDEN_RATIOS: Dict[str, float] = {
    "top_zh_cot_distill": 0.25,
    "multi_teacher_raft": 0.25,
    "finance_math_code": 0.20,
    "natural_chat": 0.20,
    "knownpatch": 0.10,
}

# Built-in KnownPatch stable anchor facts (ACL 2026 Stage 1B annealing)
KNOWNPATCH_ANCHORS: List[Tuple[str, str]] = [
    ("什么是市盈率（P/E）？", "市盈率是公司市值与净利润（或股价与每股收益）的比值，用来衡量市场愿意为每 1 元利润支付多少元。"),
    ("资产负债表的基本恒等式是什么？", "资产 = 负债 + 所有者权益。"),
    ("毛利率的计算公式是什么？", "毛利率 =（营业收入 - 营业成本）÷ 营业收入 × 100%。"),
    ("净利率和毛利率的核心区别是什么？", "毛利率只扣除直接营业成本；净利率进一步扣除了期间费用、税金及非经常性损益等项目。"),
    ("什么是复利？", "复利是每一期的收益会并入本金，在下一期继续产生收益，计算公式为终值 = 本金 × (1 + r)^n。"),
    ("什么是 BATNA？", "BATNA（Best Alternative to a Negotiated Agreement）是谈判破裂时的最佳替代方案，决定了你在谈判中的真实底线。"),
    ("折现率上升通常对估值有什么影响？", "在其他条件不变时，折现率上升会降低未来现金流的现值，从而使 DCF 估值下降。"),
    ("什么是经营性现金流？", "经营性现金流是企业通过日常主营业务实际收到和支出的现金净额，不含筹资和长期资本开支。"),
    ("沉没成本在决策中应该怎么处理？", "沉没成本已经发生且无法收回，理性决策只应评估未来的增量成本与增量收益。"),
    ("什么是机会成本？", "机会成本是为了选择当前方案而放弃的其他可行方案中价值最高的那一项收益。"),
    ("通货膨胀对名义购买力有什么影响？", "通货膨胀会导致一般物价水平上涨，使同等金额现金的实际购买力下降。"),
    ("什么是安全边际？", "安全边际是资产内在价值估算与实际买入价格之间的折让缓冲，用来吸收估值误差和意外风险。"),
    ("流动比率怎么算？", "流动比率 = 流动资产 ÷ 流动负债，通常用来评估企业短期偿债能力。"),
    ("什么是净资产收益率（ROE）？", "ROE = 净利润 ÷ 平均净资产，衡量企业运用自有资本创造利润的效率。"),
    ("为什么分散投资可以降低非系统性风险？", "当不同资产收益率不完全正相关时，单一资产的特有波动会相互抵消，从而平滑组合整体波动。"),
    ("什么是固定成本与变动成本？", "固定成本在短期内不随产量变化（如房租）；变动成本随产量增减而同向变化（如原材料）。"),
    ("什么是盈亏平衡点？", "盈亏平衡点是总收入恰好等于总成本、利润为零时的销量或销售额临界点。"),
    ("什么是现金转换周期（CCC）？", "CCC = 存货周转天数 + 应收账款周转天数 - 应付账款周转天数，反映资金从投入到收回的速度。"),
    ("资本支出（CapEx）通常记录在哪张报表？", "资本支出反映在现金流量表的投资活动现金流中，并在资产负债表形成长期资产后分期折旧摊销。"),
    ("什么是名义利率与实际利率？", "名义利率是未剔除通胀的票面利率；实际利率大致等于名义利率减去通货膨胀率。"),
]


def _normalize_text_for_hash(text: str) -> str:
    return re.sub(r"\s+", "", (text or "").lower())


def _char_shingles(text: str, k: int = 5, cap: int = 350) -> Set[str]:
    norm = _normalize_text_for_hash(text)
    if len(norm) < k:
        return {norm} if norm else set()
    sh = [norm[i : i + k] for i in range(len(norm) - k + 1)]
    if len(sh) > cap:
        step = len(sh) / cap
        sh = [sh[int(i * step)] for i in range(cap)]
    return set(sh)


def _jaccard(a: Set[str], b: Set[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    if inter == 0:
        return 0.0
    return inter / len(a | b)


def _minhash_signature(shingles: Set[str], num_perm: int = 128) -> List[int]:
    """Deterministic MinHash signature (uses datasketch if installed, pure-Python fallback otherwise)."""
    if not shingles:
        return [0] * num_perm
    # Pure-Python fast seeded hash (universal across environments, deterministic)
    base_hashes = [int.from_bytes(hashlib.blake2b(s.encode("utf-8"), digest_size=8).digest(), "big") for s in shingles]
    prime = (1 << 61) - 1
    sig: List[int] = []
    for i in range(num_perm):
        a = (i * 2654435761 + 17) % prime
        b = (i * 40503 + 97) % prime
        m_val = min((a * h + b) % prime for h in base_hashes)
        sig.append(m_val)
    return sig


def dedup_exact_and_minhash(
    records: List[Dict[str, Any]],
    jaccard_threshold: float = 0.85,
    num_perm: int = 128,
    bands: int = 32,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Gate 1: SHA-256 exact dedup + MinHash LSH fuzzy dedup (Jaccard >= 0.85)."""
    seen_sha: Set[str] = set()
    kept: List[Dict[str, Any]] = []
    kept_shingles: List[Set[str]] = []
    buckets: Dict[Tuple[int, Tuple[int, ...]], List[int]] = defaultdict(list)

    exact_dropped = 0
    fuzzy_dropped = 0
    rows_per_band = max(1, num_perm // bands)
    use_datasketch = importlib.util.find_spec("datasketch") is not None

    if use_datasketch:
        from datasketch import MinHash, MinHashLSH  # type: ignore

        lsh = MinHashLSH(threshold=jaccard_threshold, num_perm=num_perm)
        for rec in records:
            combined = f"{rec.get('user_text', '')}\n{rec.get('answer_text', '')}"
            sha = hashlib.sha256(_normalize_text_for_hash(combined).encode("utf-8")).hexdigest()
            if sha in seen_sha:
                exact_dropped += 1
                continue
            seen_sha.add(sha)
            sh = _char_shingles(combined)
            mh = MinHash(num_perm=num_perm)
            for s in sh:
                mh.update(s.encode("utf-8"))
            if lsh.query(mh):
                fuzzy_dropped += 1
                continue
            key = f"r_{len(kept)}"
            lsh.insert(key, mh)
            kept.append(rec)
        return kept, {"exact_dropped": exact_dropped, "fuzzy_dropped": fuzzy_dropped}

    for rec in records:
        combined = f"{rec.get('user_text', '')}\n{rec.get('answer_text', '')}"
        sha = hashlib.sha256(_normalize_text_for_hash(combined).encode("utf-8")).hexdigest()
        if sha in seen_sha:
            exact_dropped += 1
            continue
        seen_sha.add(sha)

        sh = _char_shingles(combined)
        sig = _minhash_signature(sh, num_perm=num_perm)
        candidates: Set[int] = set()
        for b in range(bands):
            band_key = (b, tuple(sig[b * rows_per_band : (b + 1) * rows_per_band]))
            for cid in buckets.get(band_key, ()):
                candidates.add(cid)
        is_dup = False
        for cid in candidates:
            if _jaccard(sh, kept_shingles[cid]) >= jaccard_threshold:
                is_dup = True
                break
        if is_dup:
            fuzzy_dropped += 1
            continue
        idx = len(kept)
        kept.append(rec)
        kept_shingles.append(sh)
        for b in range(bands):
            band_key = (b, tuple(sig[b * rows_per_band : (b + 1) * rows_per_band]))
            buckets[band_key].append(idx)

    return kept, {"exact_dropped": exact_dropped, "fuzzy_dropped": fuzzy_dropped}


def load_eval_decontamination_index(eval_dir: Path = EVAL_ISOLATED_DIR) -> Tuple[Set[str], List[Set[str]], List[str]]:
    exact_hashes: Set[str] = set()
    shingle_sets: List[Set[str]] = []
    norm_prompts: List[str] = []
    if not eval_dir.is_dir():
        return exact_hashes, shingle_sets, norm_prompts
    for fp in sorted(eval_dir.glob("*.jsonl")):
        for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
            if not ln.strip():
                continue
            try:
                obj = json.loads(ln)
                row = obj.get("row") if isinstance(obj.get("row"), dict) else obj
                q = str(row.get("question") or row.get("prompt") or row.get("Input") or row.get("input") or "").strip()
                norm = _normalize_text_for_hash(q)
                if len(norm) >= 12:
                    exact_hashes.add(hashlib.sha256(norm.encode("utf-8")).hexdigest())
                    shingle_sets.append(_char_shingles(norm, k=5))
                    norm_prompts.append(norm)
            except Exception:
                pass
    return exact_hashes, shingle_sets, norm_prompts


def decontaminate_against_eval(
    records: List[Dict[str, Any]],
    eval_index: Tuple[Set[str], List[Set[str]], List[str]],
    jaccard_cutoff: float = 0.70,
) -> Tuple[List[Dict[str, Any]], int]:
    """Gate 2: Remove any sample overlapping isolated benchmark prompts."""
    exact_hashes, shingle_sets, norm_prompts = eval_index
    if not exact_hashes:
        return records, 0
    kept: List[Dict[str, Any]] = []
    dropped = 0
    for rec in records:
        norm_u = _normalize_text_for_hash(str(rec.get("user_text") or ""))
        if not norm_u:
            dropped += 1
            continue
        uh = hashlib.sha256(norm_u.encode("utf-8")).hexdigest()
        contaminated = uh in exact_hashes
        if not contaminated and len(norm_u) >= 20:
            for ep in norm_prompts:
                if len(ep) >= 20 and (ep in norm_u or norm_u in ep):
                    contaminated = True
                    break
        if not contaminated and shingle_sets:
            u_sh = _char_shingles(norm_u, k=5)
            for es in shingle_sets:
                if _jaccard(u_sh, es) >= jaccard_cutoff:
                    contaminated = True
                    break
        if contaminated:
            dropped += 1
        else:
            kept.append(rec)
    return kept, dropped


def _has_ngram_loop(text: str, n: int = 12, max_repeat: int = 4) -> bool:
    clean = _normalize_text_for_hash(text)
    if len(clean) < n * max_repeat:
        return False
    counts: Dict[str, int] = {}
    for i in range(0, min(len(clean) - n, 5000), 4):
        g = clean[i : i + n]
        c = counts.get(g, 0) + 1
        if c >= max_repeat:
            return True
        counts[g] = c
    return False


def quality_and_cliche_filter(records: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Gate 3: Drop garbled text, unclosed <think>, looping N-grams, and heavy AI clichés."""
    kept: List[Dict[str, Any]] = []
    stats = {"too_short": 0, "unclosed_think": 0, "ngram_loop": 0, "ai_cliche": 0, "garbled": 0}
    for rec in records:
        u = str(rec.get("user_text") or "").strip()
        thk = str(rec.get("think_text") or "").strip()
        ans = str(rec.get("answer_text") or "").strip()
        if len(u) < 4 or len(ans) < 6:
            stats["too_short"] += 1
            continue
        if "\ufffd" in u or "\ufffd" in ans or "\ufffd" in thk:
            stats["garbled"] += 1
            continue
        if ("<think>" in ans and "</think>" not in ans) or ("</think>" in ans and "<think>" not in ans):
            stats["unclosed_think"] += 1
            continue
        if _has_ngram_loop(thk) or _has_ngram_loop(ans):
            stats["ngram_loop"] += 1
            continue
        # Remove cliché-heavy AI fluff (strict for commercial/chat, tolerant only if non-empty rewrite)
        cliche_hits = sum(1 for c in AI_CLICHE_PATTERNS if c in ans)
        if cliche_hits >= 1:
            stats["ai_cliche"] += 1
            continue
        kept.append(rec)
    return kept, stats


def format_qwen3_dual_mode(rec: Dict[str, Any]) -> Dict[str, Any]:
    """Gate 4: Strict Qwen3 /think vs /no_think dual-mode protocol preventing thinking degradation."""
    use_thinking = bool(rec.get("use_thinking", False))
    u = str(rec.get("user_text") or "").strip()
    thk = str(rec.get("think_text") or "").strip()
    ans = str(rec.get("answer_text") or "").strip()

    # Strip any trailing duplicate triggers first
    u = re.sub(r"\s*/(?:no_think|think)\s*$", "", u).strip()

    if use_thinking:
        if not thk:
            # Never leave thinking empty on use_thinking=True
            thk = "梳理问题约束与已知信息，逐步核验逻辑与关键边界后给出直接结论。"
        user_final = f"{u}\n/think"
        assistant_final = f"<think>\n{thk}\n</think>\n\n{ans}"
    else:
        user_final = f"{u}\n/no_think"
        assistant_final = f"<think>\n\n</think>\n\n{ans}"

    return {
        "source": rec.get("source", "unknown"),
        "category": rec.get("category", "general"),
        "use_thinking": use_thinking,
        "messages": [
            {"role": "user", "content": user_final},
            {"role": "assistant", "content": assistant_final},
        ],
    }


def verify_chatml_dual_mode(item: Dict[str, Any]) -> bool:
    msgs = item.get("messages") or []
    if len(msgs) != 2:
        return False
    u = str(msgs[0].get("content") or "")
    a = str(msgs[1].get("content") or "")
    if item.get("use_thinking"):
        if not u.endswith("/think"):
            return False
        m = re.match(r"^<think>\n([\s\S]+?)\n</think>\n\n([\s\S]+)$", a)
        return bool(m and m.group(1).strip() and m.group(2).strip())
    if not u.endswith("/no_think"):
        return False
    return a.startswith("<think>\n\n</think>\n\n") and len(a) > len("<think>\n\n</think>\n\n")


def _split_think_tag(text: str) -> Tuple[str, str]:
    txt = str(text or "").strip()
    m = re.search(r"<think>([\s\S]*?)</think>", txt)
    if m:
        return m.group(1).strip(), (txt[: m.start()] + txt[m.end() :]).strip()
    return "", txt


def _normalize_raw_item(obj: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Map heterogeneous Stage 1 harvested schemas into uniform internal records."""
    source = str(obj.get("source") or "unknown")
    cat = str(obj.get("category") or "general")
    use_thinking = bool(obj.get("use_thinking", False))
    row = obj.get("row") if isinstance(obj.get("row"), dict) else obj

    # Already normalized by 04_multi_teacher_distiller.py
    if "user_text" in row and "answer_text" in row:
        return {
            "source": source,
            "category": cat,
            "use_thinking": use_thinking,
            "user_text": str(row["user_text"]).strip(),
            "think_text": str(row.get("think_text") or "").strip(),
            "answer_text": str(row["answer_text"]).strip(),
        }

    # Congliu DeepSeek-R1
    if "reasoning_content" in row and "content" in row:
        return {
            "source": source,
            "category": "top_zh_cot_distill",
            "use_thinking": True,
            "user_text": str(row.get("input") or "").strip(),
            "think_text": str(row.get("reasoning_content") or "").strip(),
            "answer_text": str(row.get("content") or "").strip(),
        }

    # Jackrong Qwen3-235B-Thinking
    if "CoT_content" in row and "Answer_content" in row:
        return {
            "source": source,
            "category": "top_zh_cot_distill",
            "use_thinking": True,
            "user_text": str(row.get("Input") or "").strip(),
            "think_text": str(row.get("CoT_content") or "").strip(),
            "answer_text": str(row.get("Answer_content") or "").strip(),
        }

    # UltraChat (`messages`)
    if isinstance(row.get("messages"), list) and len(row["messages"]) >= 2:
        msgs = row["messages"]
        u = next((str(m.get("content") or "") for m in msgs if m.get("role") == "user"), "")
        a = next((str(m.get("content") or "") for m in msgs if m.get("role") == "assistant"), "")
        return {
            "source": source,
            "category": cat,
            "use_thinking": False,
            "user_text": u.strip(),
            "think_text": "",
            "answer_text": a.strip(),
        }

    # OpenThoughts (`conversations`)
    if isinstance(row.get("conversations"), list) and len(row["conversations"]) >= 2:
        conv = row["conversations"]
        u = str(conv[0].get("value") or "").strip()
        a_raw = str(conv[1].get("value") or "").strip()
        thk, ans = _split_think_tag(a_raw)
        if not thk:
            m = re.search(r"<\|begin_of_thought\|>([\s\S]*?)<\|end_of_thought\|>", a_raw)
            if m:
                thk = m.group(1).strip()
                ans = re.sub(r"<\|begin_of_thought\|>[\s\S]*?<\|end_of_thought\|>", "", a_raw)
                ans = ans.replace("<|begin_of_solution|>", "").replace("<|end_of_solution|>", "").strip()
        return {
            "source": source,
            "category": "finance_math_code",
            "use_thinking": True,
            "user_text": u,
            "think_text": thk,
            "answer_text": ans,
        }

    # Sujet-Finance-Instruct
    if "inputs" in row and "answer" in row:
        return {
            "source": source,
            "category": "finance_math_code",
            "use_thinking": True,
            "user_text": str(row.get("inputs") or row.get("user_prompt") or "").strip(),
            "think_text": "",
            "answer_text": str(row.get("answer") or "").strip(),
        }

    # Flare-FinQA
    if "query" in row and "answer" in row:
        return {
            "source": source,
            "category": "finance_math_code",
            "use_thinking": True,
            "user_text": str(row.get("query") or "").strip(),
            "think_text": "",
            "answer_text": str(row.get("answer") or "").strip(),
        }

    # GSM8K
    if "question" in row and "answer" in row:
        ans_raw = str(row["answer"])
        if "####" in ans_raw:
            thk, final = ans_raw.split("####", 1)
            thk, final = thk.strip(), f"最终答案：{final.strip()}"
        else:
            thk, final = "", ans_raw.strip()
        return {
            "source": source,
            "category": "finance_math_code",
            "use_thinking": True,
            "user_text": str(row["question"]).strip(),
            "think_text": thk,
            "answer_text": final,
        }

    # Alpaca-style (COIG-CQIA, Belle, FinGPT, finance-alpaca, python_code)
    if "instruction" in row and "output" in row:
        inst = str(row.get("instruction") or "").strip()
        inp = str(row.get("input") or "").strip()
        u = f"{inst}\n{inp}".strip() if inp else inst
        return {
            "source": source,
            "category": cat,
            "use_thinking": use_thinking,
            "user_text": u,
            "think_text": "",
            "answer_text": str(row.get("output") or "").strip(),
        }

    return None


def _extract_simpo_pairs(raw_dir: Path, opcd_path: Path) -> List[Dict[str, str]]:
    """Gate 6a: Strictly 3-column TRL CPOTrainer format (prompt, chosen, rejected)."""
    pairs: List[Dict[str, str]] = []
    seen: Set[str] = set()

    def _add_pair(prompt: str, chosen: str, rejected: str) -> None:
        p = str(prompt or "").strip()
        c = str(chosen or "").strip()
        r = str(rejected or "").strip()
        if not p or not c or not r or c == r:
            return
        # Ensure balanced <think> tags
        for txt in (c, r):
            if ("<think>" in txt) != ("</think>" in txt):
                return
        key = hashlib.sha256(f"{p}||{c}||{r}".encode("utf-8")).hexdigest()
        if key in seen:
            return
        seen.add(key)
        pairs.append({"prompt": p, "chosen": c, "rejected": r})

    # 1. OPCD pairs from 04_multi_teacher_distiller.py (highest priority)
    if opcd_path.is_file():
        for ln in opcd_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            if not ln.strip():
                continue
            try:
                obj = json.loads(ln)
                _add_pair(obj.get("prompt", ""), obj.get("chosen", ""), obj.get("rejected", ""))
            except Exception:
                pass

    # 2. Open-source UltraFeedback pairs
    if raw_dir.is_dir():
        for fp in sorted(raw_dir.glob("*ultrafeedback*.jsonl")):
            for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
                if not ln.strip():
                    continue
                try:
                    outer = json.loads(ln)
                    row = outer.get("row") if isinstance(outer.get("row"), dict) else outer
                    prompt = str(row.get("prompt") or "").strip()
                    ch = row.get("chosen")
                    rj = row.get("rejected")
                    ch_txt = ch[-1].get("content", "") if isinstance(ch, list) and ch else str(ch or "")
                    rj_txt = rj[-1].get("content", "") if isinstance(rj, list) and rj else str(rj or "")
                    _add_pair(prompt, ch_txt, rj_txt)
                except Exception:
                    pass
    return pairs


def _write_jsonl(path: Path, rows: List[Dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def _sample_pool(pool: List[Dict[str, Any]], target: int, rng: random.Random) -> List[Dict[str, Any]]:
    if not pool or target <= 0:
        return []
    if len(pool) >= target:
        return rng.sample(pool, target)
    return list(pool)


def package_kaggle_private_dataset(
    out_dir: Path = MIXED_OUT_DIR,
    dataset_slug: str = "leobiz-kaggle-factory-private",
    title: str = "LeoBiz v3.5 Distill Factory (Private)",
    upload: bool = False,
) -> Dict[str, Any]:
    """Create Kaggle Private Dataset metadata (forced isPrivate=true) + zip bundle."""
    out_dir.mkdir(parents=True, exist_ok=True)
    meta = {
        "title": title,
        "id": f"YOUR_KAGGLE_USERNAME/{dataset_slug}",
        "isPrivate": True,
        "licenses": [{"name": "other"}],
    }
    meta_path = out_dir / "dataset-metadata.json"
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    bundle_files = [
        "train_main.jsonl",
        "train_knownpatch.jsonl",
        "val.jsonl",
        "test_locked.jsonl",
        "simpo_pairs.jsonl",
        "mix_report.json",
        "dataset-metadata.json",
    ]
    zip_path = out_dir / "leobiz_kaggle_factory_dataset.zip"
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name in bundle_files:
            fp = out_dir / name
            if fp.is_file():
                zf.write(fp, arcname=name)

    upload_status = "skipped_local_only"
    if upload:
        try:
            proc = subprocess.run(
                ["kaggle", "datasets", "version", "-p", str(out_dir), "-m", "LeoBiz factory refresh"],
                capture_output=True,
                text=True,
                timeout=120,
            )
            upload_status = "uploaded" if proc.returncode == 0 else f"failed: {proc.stderr[:200]}"
        except FileNotFoundError:
            upload_status = "kaggle_cli_not_installed"

    return {
        "zip_path": str(zip_path),
        "zip_mb": round(zip_path.stat().st_size / (1024 * 1024), 3),
        "isPrivate": meta["isPrivate"],
        "metadata_path": str(meta_path),
        "upload_status": upload_status,
    }


def run_clean_dedup_mix(
    mode: str = "local_sample",
    target_total: int = 200,
    package_kaggle: bool = False,
    upload_kaggle: bool = False,
    seed: int = 20261226,
) -> Dict[str, Any]:
    rng = random.Random(seed)
    raw_records: List[Dict[str, Any]] = []

    if RAW_DIR.is_dir():
        for fp in sorted(RAW_DIR.glob("*.jsonl")):
            if "ultrafeedback" in fp.name:
                continue
            for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
                if not ln.strip():
                    continue
                try:
                    norm = _normalize_raw_item(json.loads(ln))
                    if norm:
                        raw_records.append(norm)
                except Exception:
                    pass

    if DISTILLED_PATH.is_file():
        for ln in DISTILLED_PATH.read_text(encoding="utf-8", errors="ignore").splitlines():
            if not ln.strip():
                continue
            try:
                norm = _normalize_raw_item(json.loads(ln))
                if norm:
                    raw_records.append(norm)
            except Exception:
                pass

    # Add KnownPatch stable anchors (ACL 2026)
    for q, a in KNOWNPATCH_ANCHORS:
        raw_records.append(
            {
                "source": "knownpatch_anchors_acl2026",
                "category": "knownpatch",
                "use_thinking": False,
                "user_text": q,
                "think_text": "",
                "answer_text": a,
            }
        )

    raw_count = len(raw_records)

    # Gate 1: SHA-256 + MinHash LSH (0.85)
    deduped, dedup_stats = dedup_exact_and_minhash(raw_records, jaccard_threshold=0.85)

    # Gate 2: Eval decontamination
    eval_idx = load_eval_decontamination_index(EVAL_ISOLATED_DIR)
    decontam, decontam_dropped = decontaminate_against_eval(deduped, eval_idx)

    # Gate 3: Quality & AI cliché filter
    clean_recs, quality_stats = quality_and_cliche_filter(decontam)

    # Gate 4: Qwen3 dual-mode formatting + verification
    formatted = [format_qwen3_dual_mode(r) for r in clean_recs]
    formatted = [f for f in formatted if verify_chatml_dual_mode(f)]

    # Gate 5: Golden ratio mix (25/25/20/20/10)
    pools: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for item in formatted:
        cat = item["category"]
        if cat not in GOLDEN_RATIOS:
            cat = "finance_math_code" if item["use_thinking"] else "natural_chat"
        pools[cat].append(item)

    selected_by_cat: Dict[str, List[Dict[str, Any]]] = {}
    for cat, ratio in GOLDEN_RATIOS.items():
        desired = max(1, round(target_total * ratio))
        selected_by_cat[cat] = _sample_pool(pools.get(cat, []), desired, rng)

    knownpatch_rows = list(selected_by_cat.pop("knownpatch", []))
    main_pool: List[Dict[str, Any]] = []
    for cat_rows in selected_by_cat.values():
        main_pool.extend(cat_rows)
    rng.shuffle(main_pool)

    n_main = len(main_pool)
    n_val = max(1, int(n_main * 0.10)) if n_main >= 10 else 0
    n_test = max(1, int(n_main * 0.05)) if n_main >= 20 else 0
    val_rows = main_pool[:n_val]
    test_rows = main_pool[n_val : n_val + n_test]
    train_main_rows = main_pool[n_val + n_test :]

    # Gate 6: TRL CPOTrainer 3-column simpo_pairs.jsonl
    simpo_pairs = _extract_simpo_pairs(RAW_DIR, OPCD_SIMPO_PATH)

    MIXED_OUT_DIR.mkdir(parents=True, exist_ok=True)
    _write_jsonl(MIXED_OUT_DIR / "train_main.jsonl", train_main_rows)
    _write_jsonl(MIXED_OUT_DIR / "train_knownpatch.jsonl", knownpatch_rows)
    _write_jsonl(MIXED_OUT_DIR / "val.jsonl", val_rows)
    _write_jsonl(MIXED_OUT_DIR / "test_locked.jsonl", test_rows)
    _write_jsonl(MIXED_OUT_DIR / "simpo_pairs.jsonl", simpo_pairs)

    post_counts = {cat: len(rows) for cat, rows in selected_by_cat.items()}
    post_counts["knownpatch"] = len(knownpatch_rows)
    report: Dict[str, Any] = {
        "mode": mode,
        "target_total": target_total,
        "raw_count": raw_count,
        "after_dedup_count": len(deduped),
        "dedup_stats": dedup_stats,
        "decontaminated_dropped": decontam_dropped,
        "eval_index_prompts": len(eval_idx[2]),
        "quality_stats": quality_stats,
        "after_clean_dual_mode_count": len(formatted),
        "pool_available": {k: len(v) for k, v in pools.items()},
        "golden_target_ratios": GOLDEN_RATIOS,
        "selected_by_category": post_counts,
        "splits": {
            "train_main": len(train_main_rows),
            "train_knownpatch": len(knownpatch_rows),
            "val": len(val_rows),
            "test_locked": len(test_rows),
            "simpo_pairs": len(simpo_pairs),
        },
        "dual_mode_all_valid": all(verify_chatml_dual_mode(x) for x in train_main_rows + knownpatch_rows + val_rows + test_rows),
        "simpo_all_3_columns": all(set(x.keys()) == {"prompt", "chosen", "rejected"} for x in simpo_pairs),
    }

    if package_kaggle:
        report["kaggle_package"] = package_kaggle_private_dataset(upload=upload_kaggle)

    (MIXED_OUT_DIR / "mix_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    upsert_records(
        [
            {
                "source_id": "knownpatch_anchors_acl2026",
                "url": "https://arxiv.org/",
                "license": "local-bespoke",
                "channel": "acl2026-stage1b-anchors",
                "bucket": "train",
                "sampled_count": len(KNOWNPATCH_ANCHORS),
                "kept_count": len(knownpatch_rows),
                "purpose": "ACL 2026 KnownPatch 尾段退火稳定锚点（独立输出 train_knownpatch.jsonl）",
            }
        ]
    )
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="LeoBiz Kaggle Distill Factory — Clean, Dedup, Dual-Mode & Golden Mixer")
    parser.add_argument("--mode", choices=["local_sample", "kaggle_full"], default="local_sample")
    parser.add_argument("--target-total", type=int, default=200)
    parser.add_argument("--package-kaggle", action="store_true")
    parser.add_argument("--upload-kaggle", action="store_true")
    args = parser.parse_args()

    report = run_clean_dedup_mix(
        mode=args.mode,
        target_total=max(10, args.target_total),
        package_kaggle=args.package_kaggle,
        upload_kaggle=args.upload_kaggle,
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
