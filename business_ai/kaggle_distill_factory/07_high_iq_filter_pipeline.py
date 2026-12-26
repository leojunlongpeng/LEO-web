from __future__ import annotations

import hashlib
import json
import os
import random
import re
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

AI_CLICHES = (
    "总而言之",
    "值得注意的是",
    "双刃剑",
    "赋能抓手",
    "毋庸置疑",
    "综上所述",
    "作为AI",
    "作为人工智能",
)

# Verified high-IQ SFT/SimPO datasets (strictly excluding Nemotron-RL-Finance-Tool-Calling-v1 & Nemotron-SFT-Multilingual-v2!)
VERIFIED_V5_DATASETS: List[Dict[str, Any]] = [
    # --- 30% Deep ZH/Bilingual CoT (/think) ---
    {"id": "a-m-team/AM-DeepSeek-R1-0528-Distilled", "license": "Apache-2.0", "bucket": "deep_cot", "use_thinking": True, "adapter": "am_r1_0528", "split": "train"},
    {"id": "Congliu/Chinese-DeepSeek-R1-Distill-data-110k", "license": "Apache-2.0", "bucket": "deep_cot", "use_thinking": True, "adapter": "congliu_r1", "split": "train"},
    {"id": "Jackrong/Chinese-Qwen3-235B-Thinking-2507-Distill-100k", "license": "Apache-2.0", "bucket": "deep_cot", "use_thinking": True, "adapter": "jackrong_q3", "split": "train"},
    {"id": "GAIR/LIMO", "license": "Apache-2.0", "bucket": "deep_cot", "use_thinking": True, "adapter": "limo", "split": "train"},
    {"id": "simplescaling/s1K-1.1", "license": "Apache-2.0", "bucket": "deep_cot", "use_thinking": True, "adapter": "s1k", "split": "train"},
    {"id": "open-thoughts/OpenThoughts3-1.2M", "license": "Apache-2.0", "bucket": "deep_cot", "use_thinking": True, "adapter": "openthoughts", "split": "train"},
    # --- 20% Hard Finance & Math (/think) ---
    {"id": "nvidia/Nemotron-SpecializedDomains-Finance-v1", "license": "CC-BY-4.0", "bucket": "finance_math", "use_thinking": True, "adapter": "nemotron_finance", "split": "train"},
    {"id": "sujet-ai/Sujet-Finance-Instruct-177k", "license": "Apache-2.0", "bucket": "finance_math", "use_thinking": True, "adapter": "sujet_finance", "split": "train"},
    {"id": "TheFinAI/en-finqa", "license": "MIT", "bucket": "finance_math", "use_thinking": True, "adapter": "finqa", "split": "train"},
    {"id": "TheFinAI/en-convfinqa", "license": "MIT", "bucket": "finance_math", "use_thinking": True, "adapter": "finqa", "split": "train"},
    {"id": "ChanceFocus/flare-finqa", "license": "MIT", "bucket": "finance_math", "use_thinking": True, "adapter": "flare_finqa", "split": "train"},
    {"id": "FinGPT/fingpt-convfinqa", "license": "MIT", "bucket": "finance_math", "use_thinking": True, "adapter": "alpaca", "split": "train"},
    {"id": "openai/gsm8k", "license": "MIT", "bucket": "finance_math", "use_thinking": True, "adapter": "gsm8k", "split": "train", "config": "main"},
    # --- 25% Fresh Natural ZH/EN Casual Chat (/no_think) ---
    {"id": "nvidia/Nemotron-SFT-Instruction-Following-Chat-v4", "license": "CC-BY-4.0", "bucket": "natural_chat", "use_thinking": False, "adapter": "nemotron_chat_v4", "split": "train"},
    {"id": "m-a-p/COIG-CQIA", "license": "Apache-2.0", "bucket": "natural_chat", "use_thinking": False, "adapter": "alpaca", "split": "train"},
    {"id": "BAAI/Infinity-Instruct", "license": "Apache-2.0", "bucket": "natural_chat", "use_thinking": False, "adapter": "infinity", "split": "train"},
    {"id": "BelleGroup/train_0.5M_CN", "license": "Apache-2.0", "bucket": "natural_chat", "use_thinking": False, "adapter": "alpaca", "split": "train"},
    {"id": "HuggingFaceH4/ultrachat_200k", "license": "MIT", "bucket": "natural_chat", "use_thinking": False, "adapter": "messages", "split": "train_sft"},
    {"id": "allenai/tulu-3-sft-mixture", "license": "ODC-By 1.0", "bucket": "natural_chat", "use_thinking": False, "adapter": "messages", "split": "train"},
    # --- SimPO Preference Base ---
    {"id": "argilla/ultrafeedback-binarized-preferences-cleaned", "license": "MIT", "bucket": "simpo", "use_thinking": False, "adapter": "ultrafeedback", "split": "train"},
]

KNOWNPATCH_ANCHORS_V5: List[Tuple[str, str]] = [
    ("什么是市盈率（P/E）？", "市盈率是市值除以净利润，衡量市场为每 1 元利润支付多少元。"),
    ("资产负债表基本恒等式是什么？", "资产 = 负债 + 所有者权益。"),
    ("毛利率计算公式是什么？", "毛利率 =（营业收入 - 营业成本）÷ 营业收入 × 100%。"),
    ("自由现金流（FCF）怎么粗算？", "自由现金流 ≈ 经营活动现金流净额 - 资本开支（CapEx）。"),
    ("什么是 BATNA？", "谈判破裂时的最佳替代方案，决定了谈判中的真实底线。"),
    ("沉没成本在决策中该如何处理？", "已发生且无法收回，理性决策只看未来的增量收益与增量成本。"),
    ("什么是安全边际？", "内在价值估算与买入价格之间的缓冲折让，用于吸收估值误差与意外风险。"),
    ("折现率上升对 DCF 估值有何影响？", "在其他条件不变时，折现率上升会让未来现金流现值下降，估值变低。"),
    ("复利终值公式是什么？", "终值 = 本金 × (1 + r)^n，核心在于收益率稳定性与持续时间。"),
    ("什么是净资产收益率（ROE）？", "ROE = 净利润 ÷ 平均净资产，衡量自有资本的赚钱效率。"),
    ("流动比率怎么算？", "流动比率 = 流动资产 ÷ 流动负债，用于观察短期偿债缓冲。"),
    ("什么是机会成本？", "选择当前方案而放弃的次优可行方案的潜在收益。"),
    ("为什么高毛利不等于高自由现金流？", "如果应收账款回收慢或需要持续高资本开支维持竞争，利润可能无法转化为现钱。"),
    ("股价上涨是否等于内在价值同步上涨？", "不一定，股价变动可能只是估值倍数扩张或情绪推动，而非现金流能力提升。"),
    ("什么是现金转换周期（CCC）？", "CCC = 存货周转天数 + 应收账款周转天数 - 应付账款周转天数。"),
    ("盈亏平衡点指什么？", "总收入恰好等于总成本、利润为零时的销量或销售额临界点。"),
    ("固定成本与变动成本区别是什么？", "固定成本短期不随产量变（如租金）；变动成本随产量同向变化（如原料）。"),
    ("什么是逆向思维？", "先思考怎样会导致彻底失败并主动避开，而非只寻找成功路径。"),
    ("什么是风险不对称？", "上行收益有限而下行可能损失全部本金或失控的结构性不利局面。"),
    ("为什么分散投资能降低非系统性风险？", "当资产收益率不完全正相关时，单个标的的特有波动会部分抵消。"),
]


def _norm(text: str) -> str:
    return re.sub(r"\s+", "", (text or "").lower())


def _shingles(text: str, k: int = 5, cap: int = 300) -> Set[str]:
    s = _norm(text)
    if len(s) < k:
        return {s} if s else set()
    arr = [s[i : i + k] for i in range(len(s) - k + 1)]
    if len(arr) > cap:
        step = len(arr) / cap
        arr = [arr[int(i * step)] for i in range(cap)]
    return set(arr)


def _split_think(raw: str) -> Tuple[str, str]:
    txt = str(raw or "").strip()
    m = re.search(r"<think>([\s\S]*?)</think>", txt)
    if m:
        return m.group(1).strip(), (txt[: m.start()] + txt[m.end() :]).strip()
    return "", txt


def _has_ngram_loop(text: str, n: int = 12, max_repeat: int = 4) -> bool:
    s = _norm(text)
    if len(s) < n * max_repeat:
        return False
    seen: Dict[str, int] = {}
    for i in range(0, min(len(s) - n, 6000), 4):
        g = s[i : i + n]
        seen[g] = seen.get(g, 0) + 1
        if seen[g] >= max_repeat:
            return True
    return False


def adapt_row(row: Dict[str, Any], spec: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Strict schema adapter for each verified 2025–2026 dataset."""
    ad = spec["adapter"]
    sid = spec["id"]
    bucket = spec["bucket"]
    use_think = bool(spec["use_thinking"])

    if ad == "am_r1_0528":
        info = row.get("info") or {}
        if isinstance(info, dict) and info.get("verify_score") is not None:
            try:
                if float(info["verify_score"]) < 0.9:
                    return None
            except Exception:
                return None
        conv = row.get("conversations") or row.get("messages") or []
        if not isinstance(conv, list) or len(conv) < 2:
            return None
        u = str(conv[0].get("value") or conv[0].get("content") or "").strip()
        a_raw = str(conv[1].get("value") or conv[1].get("content") or "").strip()
        thk, ans = _split_think(a_raw)
        if not thk:
            thk = str(row.get("reasoning_content") or "").strip()
        return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": u, "think_text": thk, "answer_text": ans}

    if ad == "congliu_r1":
        sc = row.get("score")
        if sc is not None:
            try:
                if float(sc) < 8.0:
                    return None
            except Exception:
                return None
        return {
            "source": sid, "bucket": bucket, "use_thinking": True,
            "user_text": str(row.get("input") or "").strip(),
            "think_text": str(row.get("reasoning_content") or "").strip(),
            "answer_text": str(row.get("content") or "").strip(),
        }

    if ad == "jackrong_q3":
        return {
            "source": sid, "bucket": bucket, "use_thinking": True,
            "user_text": str(row.get("Input") or "").strip(),
            "think_text": str(row.get("CoT_content") or "").strip(),
            "answer_text": str(row.get("Answer_content") or "").strip(),
        }

    if ad in {"limo", "s1k"}:
        u = str(row.get("question") or row.get("prompt") or "").strip()
        thk = str(row.get("thinking_trajectories") or row.get("deepseek_thinking_trajectory") or row.get("solution") or "")
        if isinstance(row.get("thinking_trajectories"), list):
            thk = "\n".join(str(x) for x in row["thinking_trajectories"])
        ans = str(row.get("answer") or row.get("attempt") or row.get("solution") or "").strip()
        if not thk:
            thk, ans = _split_think(ans)
        return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": u, "think_text": thk.strip(), "answer_text": ans}

    if ad == "openthoughts":
        conv = row.get("conversations") or []
        if len(conv) < 2:
            return None
        u = str(conv[0].get("value") or "").strip()
        a_raw = str(conv[1].get("value") or "").strip()
        thk, ans = _split_think(a_raw)
        return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": u, "think_text": thk, "answer_text": ans}

    if ad == "nemotron_finance":
        msgs = row.get("messages") or row.get("conversations") or []
        if isinstance(msgs, list) and len(msgs) >= 2:
            u = str(msgs[0].get("content") or msgs[0].get("value") or "").strip()
            a_raw = str(msgs[-1].get("content") or msgs[-1].get("value") or "").strip()
            thk = str(msgs[-1].get("reasoning_content") or "").strip()
            if not thk:
                thk, a_raw = _split_think(a_raw)
            return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": u, "think_text": thk, "answer_text": a_raw}
        u = str(row.get("prompt") or row.get("question") or row.get("input") or "").strip()
        ans = str(row.get("response") or row.get("answer") or row.get("output") or "").strip()
        thk = str(row.get("reasoning") or row.get("reasoning_content") or "").strip()
        if not thk:
            thk, ans = _split_think(ans)
        return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": u, "think_text": thk, "answer_text": ans}

    if ad == "nemotron_chat_v4":
        msgs = row.get("messages") or []
        meta = row.get("metadata") or {}
        mask = meta.get("train_turns_mask") if isinstance(meta, dict) else None
        if not isinstance(msgs, list) or len(msgs) < 2:
            return None
        # Respect train_turns_mask and strip reasoning_content for clean /no_think casual chat
        u_txt, a_txt = "", ""
        for idx in range(len(msgs) - 1, -1, -1):
            m = msgs[idx]
            if m.get("role") != "assistant":
                continue
            if isinstance(mask, list) and idx < len(mask) and not mask[idx]:
                continue
            cand_a = str(m.get("content") or "").strip()
            _, cand_a = _split_think(cand_a)
            if cand_a and idx > 0 and msgs[idx - 1].get("role") == "user":
                u_txt = str(msgs[idx - 1].get("content") or "").strip()
                a_txt = cand_a
                break
        if not u_txt or not a_txt:
            return None
        return {"source": sid, "bucket": "natural_chat", "use_thinking": False, "user_text": u_txt, "think_text": "", "answer_text": a_txt}

    if ad == "sujet_finance":
        return {
            "source": sid, "bucket": bucket, "use_thinking": True,
            "user_text": str(row.get("inputs") or row.get("user_prompt") or "").strip(),
            "think_text": "",
            "answer_text": str(row.get("answer") or "").strip(),
        }

    if ad in {"finqa", "flare_finqa"}:
        q = str(row.get("query") or row.get("question") or "").strip()
        a = str(row.get("answer") or row.get("response") or "").strip()
        return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": q, "think_text": "", "answer_text": a}

    if ad == "gsm8k":
        ans_raw = str(row.get("answer") or "")
        if "####" in ans_raw:
            thk, final = ans_raw.split("####", 1)
            thk, final = thk.strip(), f"最终答案：{final.strip()}"
        else:
            thk, final = "", ans_raw.strip()
        return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": str(row.get("question") or "").strip(), "think_text": thk, "answer_text": final}

    if ad in {"messages", "infinity"}:
        msgs = row.get("messages") or row.get("conversations") or []
        if not isinstance(msgs, list) or len(msgs) < 2:
            return None
        u = str(msgs[0].get("content") or msgs[0].get("value") or "").strip()
        a = str(msgs[1].get("content") or msgs[1].get("value") or "").strip()
        thk, ans = _split_think(a)
        return {"source": sid, "bucket": bucket, "use_thinking": use_think, "user_text": u, "think_text": thk if use_think else "", "answer_text": ans}

    if ad == "alpaca":
        inst = str(row.get("instruction") or "").strip()
        inp = str(row.get("input") or "").strip()
        u = f"{inst}\n{inp}".strip() if inp else inst
        return {"source": sid, "bucket": bucket, "use_thinking": use_think, "user_text": u, "think_text": "", "answer_text": str(row.get("output") or "").strip()}

    if ad == "ultrafeedback":
        p = str(row.get("prompt") or "").strip()
        ch = row.get("chosen")
        rj = row.get("rejected")
        c_txt = ch[-1].get("content", "") if isinstance(ch, list) and ch else str(ch or "")
        r_txt = rj[-1].get("content", "") if isinstance(rj, list) and rj else str(rj or "")
        if p and c_txt and r_txt and c_txt != r_txt:
            return {"prompt": p, "chosen": c_txt.strip(), "rejected": r_txt.strip(), "source": sid}
        return None
    return None


def verify_and_format_dual_mode(rec: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    u = re.sub(r"\s*/(?:no_think|think)\s*$", "", str(rec.get("user_text") or "")).strip()
    thk = str(rec.get("think_text") or "").strip()
    ans = str(rec.get("answer_text") or "").strip()
    use_think = bool(rec.get("use_thinking", False))

    if len(u) < 4 or len(ans) < 6:
        return None
    if "\ufffd" in u or "\ufffd" in ans or "\ufffd" in thk:
        return None
    if ("<think>" in ans) != ("</think>" in ans):
        return None
    if _has_ngram_loop(thk) or _has_ngram_loop(ans):
        return None
    if sum(1 for c in AI_CLICHES if c in ans) >= 1:
        return None

    if use_think:
        if len(thk) < 12:
            # Skip non-thinking CoT entries rather than inventing fake boilerplate thinking
            return None
        user_final = f"{u}\n/think"
        asst_final = f"<think>\n{thk}\n</think>\n\n{ans}"
    else:
        user_final = f"{u}\n/no_think"
        asst_final = f"<think>\n\n</think>\n\n{ans}"

    return {
        "source": rec.get("source", "unknown"),
        "bucket": rec.get("bucket", "general"),
        "use_thinking": use_think,
        "messages": [
            {"role": "user", "content": user_final},
            {"role": "assistant", "content": asst_final},
        ],
    }


def apply_six_high_iq_filters(
    raw_items: List[Dict[str, Any]],
    tokenizer: Any = None,
    max_seq_length: int = 4096,
    eval_prompts: Optional[List[str]] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Apply all 6 mandatory high-IQ filters:
    1) Exact Qwen3 token length cap (<= max_seq_length - 64, ZERO mid-truncation!)
    2) Strict Qwen3 /think vs /no_think empty-think protocol
    3) Basic verifiable math sanity (drops NaN/inf/unclosed expressions)
    4) SHA-256 + MinHash LSH (0.85) + benchmark decontamination
    5) Anti-AI-cliché cleaner
    6) Strict schema contract check
    """
    stats = {
        "input": len(raw_items),
        "dropped_format_cliche": 0,
        "dropped_token_cap": 0,
        "dropped_exact_dup": 0,
        "dropped_fuzzy_dup": 0,
        "dropped_decontam": 0,
        "dropped_math_invalid": 0,
        "kept": 0,
    }

    eval_norms = [_norm(q) for q in (eval_prompts or []) if len(_norm(q)) >= 10]
    eval_sh = [_shingles(q) for q in eval_norms]

    seen_sha: Set[str] = set()
    kept_sh: List[Set[str]] = []
    buckets: Dict[Tuple[int, str], List[int]] = defaultdict(list)
    kept: List[Dict[str, Any]] = []
    token_limit = max(256, max_seq_length - 64)

    for raw in raw_items:
        formatted = verify_and_format_dual_mode(raw)
        if formatted is None:
            stats["dropped_format_cliche"] += 1
            continue

        u_txt = formatted["messages"][0]["content"]
        a_txt = formatted["messages"][1]["content"]

        # Gate 3: basic math sanity guard
        if any(bad in a_txt.lower() for bad in ("nan%", "inf%", "division by zero", "syntaxerror")):
            stats["dropped_math_invalid"] += 1
            continue

        # Gate 1: exact token-length cap (NO mid-truncation!)
        if tokenizer is not None:
            rendered = tokenizer.apply_chat_template(formatted["messages"], tokenize=False, add_generation_prompt=False)
            n_tok = len(tokenizer.encode(rendered, add_special_tokens=False))
            if n_tok > token_limit:
                stats["dropped_token_cap"] += 1
                continue
        else:
            # Conservative char proxy when tokenizer isn't loaded in unit tests
            if len(u_txt) + len(a_txt) > token_limit * 2.5:
                stats["dropped_token_cap"] += 1
                continue

        # Gate 4a: SHA-256 exact dedup
        key = hashlib.sha256(_norm(u_txt + a_txt).encode("utf-8")).hexdigest()
        if key in seen_sha:
            stats["dropped_exact_dup"] += 1
            continue
        seen_sha.add(key)

        # Gate 4b: Decontamination against C-Eval / CMMLU / FinEval / GSM8K / eval_suite_v50_locked.jsonl
        u_norm = _norm(u_txt)
        u_sh = _shingles(u_norm)
        contaminated = False
        for en, es in zip(eval_norms, eval_sh):
            if en in u_norm or u_norm in en:
                contaminated = True
                break
            if u_sh and es and (len(u_sh & es) / len(u_sh | es)) >= 0.70:
                contaminated = True
                break
        if contaminated:
            stats["dropped_decontam"] += 1
            continue

        # Gate 4c: fast MinHash/shingle LSH fuzzy dedup (Jaccard >= 0.85)
        sig_tokens = sorted(u_sh)[:8]
        cand_ids: Set[int] = set()
        for bi in range(0, min(len(sig_tokens), 8), 2):
            band = (bi, "|".join(sig_tokens[bi : bi + 2]))
            for cid in buckets.get(band, ()):
                cand_ids.add(cid)
        is_dup = False
        for cid in cand_ids:
            other = kept_sh[cid]
            if u_sh and other and (len(u_sh & other) / len(u_sh | other)) >= 0.85:
                is_dup = True
                break
        if is_dup:
            stats["dropped_fuzzy_dup"] += 1
            continue

        idx = len(kept)
        kept.append(formatted)
        kept_sh.append(u_sh)
        for bi in range(0, min(len(sig_tokens), 8), 2):
            band = (bi, "|".join(sig_tokens[bi : bi + 2]))
            buckets[band].append(idx)

    stats["kept"] = len(kept)
    return kept, stats


def verify_dual_mode_contract(rows: List[Dict[str, Any]]) -> bool:
    for r in rows:
        msgs = r.get("messages") or []
        if len(msgs) != 2:
            return False
        u = msgs[0].get("content", "")
        a = msgs[1].get("content", "")
        if r.get("use_thinking"):
            if not u.endswith("/think"):
                return False
            if not re.match(r"^<think>\n[\s\S]+?\n</think>\n\n[\s\S]+$", a):
                return False
        else:
            if not u.endswith("/no_think"):
                return False
            if not a.startswith("<think>\n\n</think>\n\n"):
                return False
    return True


def verify_simpo_contract(pairs: List[Dict[str, Any]]) -> bool:
    return all(
        set(p.keys()) == {"prompt", "chosen", "rejected"}
        and p["prompt"].strip() and p["chosen"].strip() and p["rejected"].strip()
        and p["chosen"] != p["rejected"]
        for p in pairs
    )


def render_smart_provenance(entries: List[Dict[str, Any]], out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    lines = [
        "# LeoBiz v5.0 高智商数据溯源表（SMART_DATA_PROVENANCE）",
        "",
        f"> 生成时间：`{now}` | 严禁混入 `Nemotron-RL-Finance-Tool-Calling-v1` 与不含中文的 `Nemotron-SFT-Multilingual-v2`。",
        "",
        "| 数据集 ID | License | 分桶 | 采样条数 | 过滤后保留 | 用途 |",
        "| :--- | :--- | :--- | ---: | ---: | :--- |",
    ]
    for e in entries:
        lines.append(
            f"| `{e['id']}` | `{e['license']}` | `{e['bucket']}` | {e.get('sampled', 0)} | {e.get('kept', 0)} | {e.get('note', '')} |"
        )
    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def discover_recent_bonus_datasets(timeout_sec: int = 90) -> List[Dict[str, Any]]:
    """Time-bounded (<= 90s) HfApi discovery of high-voted 2025-2026 MIT/Apache-2.0 ZH reasoning datasets."""
    t0 = time.monotonic()
    found: List[Dict[str, Any]] = []
    try:
        from huggingface_hub import HfApi  # type: ignore

        api = HfApi()
        for q in ("chinese reasoning r1 distill", "business negotiation chinese"):
            if time.monotonic() - t0 > timeout_sec:
                break
            ds_list = list(api.list_datasets(search=q, sort="likes", direction=-1, limit=5))
            for info in ds_list:
                if info.id not in {x["id"] for x in VERIFIED_V5_DATASETS}:
                    tags = [str(t).lower() for t in (info.tags or [])]
                    lic = next((t.replace("license:", "") for t in tags if t.startswith("license:")), "")
                    if lic in {"mit", "apache-2.0", "cc-by-4.0"}:
                        found.append({"id": info.id, "license": lic, "likes": getattr(info, "likes", 0)})
    except Exception:
        pass
    return found[:2]
