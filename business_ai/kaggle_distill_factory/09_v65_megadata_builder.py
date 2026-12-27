#!/usr/bin/env python3
"""LeoBiz v6.5 megadata builder (2026 SOTA pure high-IQ corpus).

Key guarantees:
  * 55k-65k pure main SFT corpus + independent KnownPatch + 6k-8k SimPO pairs.
  * Real Qwen3-8B tokenizer length gate (strict <= 4096; no mid-sequence slicing).
  * 3-gate data validation (domain relevance / self-containment / verifiability).
  * SHA-256 exact dedup + MinHash LSH (Jaccard >= 0.85) dedup.
  * Eval decontamination (locked 20 + C-Eval/CMMLU/FinEval/GSM8K isolated files).
  * HelpSteer3 [-3, +3] sign mapping locked by unit test.
  * Llama-Nemotron system 'detailed thinking on/off' cleanup -> Qwen3 /think / /no_think.
  * SDFT privileged-context rows for MIT SDFT Stage 1B.
  * Dry-run mode uses zero network access and exercises every gate/adapter.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import re
import sys
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, Iterable, Iterator, List, Optional, Set, Tuple

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

_WS = Path(__file__).resolve().parents[2]
_DISTILL_DATA = Path(__file__).resolve().parent / "data"
DEFAULT_OUT_DIR = Path("/content/drive/MyDrive/LeoBiz_v65_Mega_Output/datasets")
DEFAULT_BOOK_ZIP = Path("/content/drive/MyDrive/LeoBiz_v65_Mega_Output/v65_sa_books_core.zip")
DEFAULT_BOOK_CHUNKS = _WS / "business_ai" / "data" / "harvested" / "baidu_group_chunks.jsonl"
DEFAULT_SPA_FILE = Path("/content/drive/MyDrive/LeoBiz_v65_Mega_Output/spa_teacher_v65.jsonl")
DEFAULT_SIMPO_TEACHER = Path("/content/drive/MyDrive/LeoBiz_v65_Mega_Output/spa_simpo_v65.jsonl")
DEFAULT_EVAL_SUITE = Path(__file__).resolve().parent / "eval_suite_v50_locked.jsonl"

MAX_SEQ_LEN = 4096
MAIN_TARGET_TOTAL = 55_200
SFT_TOTAL_TARGET = 60_000
BUCKET_TARGETS = {
    "deep_cot": 15_600,      # 26 %
    "finance": 14_400,       # 24 %
    "book_spa": 12_000,      # 20 %
    "natural_chat": 13_200,  # 22 %
}
KNOWNPATCH_TARGET = 4_800    # 8 %
SIMPO_TARGET = 7_000
SDFT_TARGET = 3_500
RL_POOL_TARGET = 2_000
VAL_RATIO = 0.03

AI_CLICHE_PATTERNS: List[Tuple[str, str]] = [
    (r"值得注意的是[，,]?", ""),
    (r"总而言之[，,]?", ""),
    (r"综上所述[，,]?", ""),
    (r"毋庸置疑[，,]?", ""),
    (r"作为(?:一个)?(?:AI|人工智能)[，,]?", ""),
    (r"双刃剑", "风险与收益并存"),
    (r"赋能抓手", "落地手段"),
    (r"赋能", "支持"),
    (r"抓手", "落地路径"),
]

FINANCE_DOMAIN_TERMS: Tuple[str, ...] = (
    "估值", "市盈率", "现金流", "财报", "资产负债表", "利润表", "现金流量表", "ROE", "ROIC",
    "毛利率", "净利率", "折现率", "安全边际", "护城河", "投资", "基金", "证券", "股票", "债券",
    "期货", "期权", "杠杆", "回撤", "仓位", "资产配置", "并购", "私募", "风投", "公司理财",
    "财务", "会计", "审计", "资本", "货币", "利率", "宏观", "经济", "商业模式", "谈判", "BATNA",
    "定价权", "自由现金流", "净利润", "营收", "风险", "收益", "估值模型", "DCF", "EBITDA",
)

_CONTEXT_REF_RE = re.compile(
    r"(?:见上表|如上表|根据上述(?:表格|段落|材料|内容)|上述段落|文中表格|the table above|as shown above|given the passage above|based on the above passage)",
    re.I,
)
_CONTEXT_EMBED_MARKERS = ("[资料", "【资料", "《", "```", "材料：", "原文：", "表格：", "| ---", "表1")


# ---------------------------------------------------------------------------
# Tokenizer / protocol helpers
# ---------------------------------------------------------------------------

class CharFallbackTokenizer:
    """Deterministic dry-run-only fallback: 1 character = 1 token."""

    def apply_chat_template(self, messages: List[Dict[str, str]], tokenize: bool = False, add_generation_prompt: bool = False, **kwargs: Any) -> str:
        return "\n".join(f"{m.get('role')}:{m.get('content')}" for m in messages)

    def __call__(self, text: str, add_special_tokens: bool = False, **kwargs: Any) -> Dict[str, List[int]]:
        return {"input_ids": list(range(len(text)))}


class TokenLengthVerifier:
    def __init__(self, tokenizer: Any, max_len: int = MAX_SEQ_LEN):
        self.tokenizer = tokenizer
        self.max_len = int(max_len)

    def count_messages(self, messages: List[Dict[str, str]]) -> int:
        try:
            rendered = self.tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=False)
        except Exception:
            rendered = "\n".join(str(m.get("content") or "") for m in messages)
        try:
            enc = self.tokenizer(rendered, add_special_tokens=False)
            ids = enc["input_ids"] if isinstance(enc, dict) or hasattr(enc, "keys") else enc
            return len(ids)
        except Exception:
            return len(rendered)

    def fits(self, messages: List[Dict[str, str]]) -> Tuple[bool, int]:
        n = self.count_messages(messages)
        return n <= self.max_len, n


def load_qwen3_tokenizer() -> Any:
    """Load the real Qwen3-8B tokenizer; fail loudly if unavailable."""
    from transformers import AutoTokenizer  # type: ignore

    last_err: Optional[Exception] = None
    for name in ("Qwen/Qwen3-8B", "unsloth/Qwen3-8B-unsloth-bnb-4bit"):
        try:
            return AutoTokenizer.from_pretrained(name, trust_remote_code=True)
        except Exception as exc:
            last_err = exc
    raise RuntimeError(f"Unable to load real Qwen3-8B tokenizer: {last_err}")


def flush_think_pair(text: str) -> Tuple[bool, str, str]:
    """Return (closed_well, extracted_think, answer_without_think)."""
    t = str(text or "").strip()
    if t.count("<think>") != t.count("</think>"):
        return False, "", t
    m = re.search(r"<think>([\s\S]*?)</think>", t)
    if not m:
        return True, "", t
    think = m.group(1).strip()
    ans = (t[: m.start()] + t[m.end() :]).strip()
    return True, think, ans


def _has_ngram_loop(text: str, n: int = 12, max_repeat: int = 4) -> bool:
    s = re.sub(r"\s+", "", (text or "").lower())
    if len(s) < n * max_repeat:
        return False
    seen: Dict[str, int] = {}
    for i in range(0, min(len(s) - n, 8000), 4):
        g = s[i : i + n]
        seen[g] = seen.get(g, 0) + 1
        if seen[g] >= max_repeat:
            return True
    return False


def scrub_ai_cliches(text: str) -> str:
    t = str(text or "")
    for pat, repl in AI_CLICHE_PATTERNS:
        t = re.sub(pat, repl, t)
    t = re.sub(r"[，,]{2,}", "，", t)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()


# ---------------------------------------------------------------------------
# Gates
# ---------------------------------------------------------------------------

def gate_domain_relevant(bucket: str, rec: Dict[str, Any]) -> bool:
    if bucket not in {"finance", "book_spa"}:
        return True
    text = " ".join(str(rec.get(k) or "") for k in ("user_text", "answer_text", "think_text"))
    if not any(k in text for k in FINANCE_DOMAIN_TERMS):
        return False
    return True


def gate_self_contained(rec: Dict[str, Any]) -> bool:
    user = str(rec.get("user_text") or "")
    if rec.get("privileged_context"):
        return True
    if not _CONTEXT_REF_RE.search(user):
        return True
    # A reference to context is allowed only if the context itself is embedded.
    if any(m in user for m in _CONTEXT_EMBED_MARKERS):
        return True
    if len(user) >= 800 and len(re.findall(r"\d", user)) >= 12:
        return True
    return False


def gate_verifiable(rec: Dict[str, Any]) -> bool:
    """Deterministic verifiability marker used to route samples into Stage 3 RL."""
    if rec.get("expected_number") is not None:
        return True
    if rec.get("verifiable_answer") is not None:
        return True
    ans = str(rec.get("answer_text") or "")
    user = str(rec.get("user_text") or "")
    if re.search(r"(?:证据不足|无法确认|无法判断|信息不足|cannot determine|insufficient evidence)", ans, re.I):
        return True
    # Exact arithmetic / multiple choice / explicit numeric target patterns.
    if re.search(r"(?:多少|几|计算|求|等于|百分比|比率|毛利率|净利率|ROE|PE|P/E|资产负债率)", user) and re.search(r"-?\d+(?:\.\d+)?%?", ans):
        return True
    if re.search(r"(?:^|\n)\s*[A-D][.、)]", ans):
        return True
    return False


def verify_numeric_answer(answer: str, expected_number: float, tolerance: float = 0.05) -> bool:
    nums = []
    for s in re.findall(r"-?\d+(?:,\d{3})*(?:\.\d+)?", str(answer or "")):
        try:
            nums.append(float(s.replace(",", "")))
        except ValueError:
            pass
    return any(abs(x - float(expected_number)) <= tolerance for x in nums)


def format_dual_mode_record(
    rec: Dict[str, Any],
    verifier: TokenLengthVerifier,
) -> Tuple[Optional[Dict[str, Any]], str]:
    """Apply cliché cleanup + dual-mode protocol + 4096 token cap.

    Returns (row_or_none, reject_reason).
    """
    user = re.sub(r"\s*/(?:no_think|think)\s*$", "", str(rec.get("user_text") or "")).strip()
    think = str(rec.get("think_text") or "").strip()
    ans = str(rec.get("answer_text") or "").strip()
    use_think = bool(rec.get("use_thinking", False))

    if len(user) < 4 or len(ans) < 6:
        return None, "too_short"
    if "\ufffd" in user or "\ufffd" in ans or "\ufffd" in think:
        return None, "replacement_char"
    closed, extracted, ans_clean = flush_think_pair(ans)
    if not closed:
        return None, "unclosed_think_in_answer"
    if extracted:
        if use_think and not think:
            think = extracted
        ans = ans_clean
    if think.count("<think>") or think.count("</think>"):
        return None, "nested_think_tags"
    ans = scrub_ai_cliches(ans)
    think = scrub_ai_cliches(think)
    if _has_ngram_loop(think) or _has_ngram_loop(ans):
        return None, "repetition_loop"
    if use_think:
        if len(think) < 12:
            return None, "missing_think_chain"
        user_final = f"{user}\n/think"
        assistant_final = f"<think>\n{think}\n</think>\n\n{ans}"
    else:
        user_final = f"{user}\n/no_think"
        assistant_final = f"<think>\n\n</think>\n\n{ans}"
    messages = [
        {"role": "user", "content": user_final},
        {"role": "assistant", "content": assistant_final},
    ]
    ok, token_len = verifier.fits(messages)
    if not ok:
        return None, f"token_overflow:{token_len}"
    row = {
        "messages": messages,
        "source": rec.get("source", "unknown"),
        "bucket": rec.get("bucket", "unknown"),
        "use_thinking": use_think,
        "token_length": token_len,
        "gates": {
            "domain_relevant": gate_domain_relevant(str(rec.get("bucket", "")), rec),
            "self_contained": gate_self_contained(rec),
            "verifiable": gate_verifiable(rec),
        },
    }
    return row, "ok"


def validate_existing_messages(
    messages: List[Dict[str, str]],
    verifier: TokenLengthVerifier,
) -> Tuple[Optional[Dict[str, Any]], str]:
    """Validate preformatted SPA multi-turn rows (each turn already carries /think or /no_think)."""
    if not isinstance(messages, list) or len(messages) < 2:
        return None, "too_few_turns"
    cleaned: List[Dict[str, str]] = []
    saw_assistant = False
    use_think_all = True
    for m in messages:
        role = str(m.get("role") or "").strip()
        content = str(m.get("content") or "").strip()
        if role not in {"user", "assistant"} or not content:
            return None, "invalid_message"
        if "\ufffd" in content:
            return None, "replacement_char"
        if role == "user":
            if content.endswith("/no_think"):
                use_think_all = False
            elif not content.endswith("/think"):
                return None, "user_missing_mode_suffix"
        else:
            saw_assistant = True
            closed, thk, ans = flush_think_pair(content)
            if not closed:
                return None, "unclosed_think"
            if "<think>" in ans or "</think>" in ans:
                return None, "nested_think_tags"
            mode_think = not content.startswith("<think>\n\n</think>") and bool(thk)
            if content.startswith("<think>\n\n</think>") and thk:
                return None, "no_think_nonempty_think"
            if not content.startswith("<think>\n\n</think>") and not mode_think:
                return None, "empty_think_in_think_mode"
            if mode_think and len(thk) < 12:
                return None, "missing_think_chain"
            if _has_ngram_loop(thk) or _has_ngram_loop(ans):
                return None, "repetition_loop"
            content = scrub_ai_cliches(content)
        cleaned.append({"role": role, "content": content})
    if not saw_assistant:
        return None, "no_assistant"
    ok, token_len = verifier.fits(cleaned)
    if not ok:
        return None, f"token_overflow:{token_len}"
    all_text = " ".join(m["content"] for m in cleaned)
    return {
        "messages": cleaned,
        "source": "spa_teacher_v65",
        "bucket": "book_spa",
        "use_thinking": use_think_all,
        "token_length": token_len,
        "gates": {
            "domain_relevant": any(k in all_text for k in FINANCE_DOMAIN_TERMS),
            "self_contained": ("《" in all_text) or ("证据不足" in all_text) or len(all_text) > 400,
            "verifiable": bool(re.search(r"\d", all_text)),
        },
    }, "ok"


# ---------------------------------------------------------------------------
# Dedup / decontamination
# ---------------------------------------------------------------------------

def _norm(text: str) -> str:
    return re.sub(r"\s+", "", str(text or "").lower())


def _shingles(text: str, k: int = 5, cap: int = 120) -> Set[int]:
    s = _norm(text)
    if len(s) < k:
        return {hash(s)} if s else set()
    arr = [s[i : i + k] for i in range(len(s) - k + 1)]
    if len(arr) > cap:
        step = len(arr) / cap
        arr = [arr[int(i * step)] for i in range(cap)]
    return {hash(x) & 0xFFFFFFFF for x in arr}


def _jaccard(a: Set[int], b: Set[int]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


class MinHashLSH:
    """16-permutation MinHash + 4 LSH bands (Jaccard threshold default 0.85)."""

    def __init__(self, threshold: float = 0.85, num_perm: int = 16, bands: int = 4) -> None:
        self.threshold = float(threshold)
        self.num_perm = int(num_perm)
        self.bands = int(bands)
        self.rows = max(1, num_perm // bands)
        self._seeds = [(1103515245 * (i + 1) + 12345) & 0x7FFFFFFF for i in range(num_perm)]
        self._buckets: List[Dict[Tuple[int, ...], List[int]]] = [defaultdict(list) for _ in range(bands)]
        self._shingle_sets: List[Set[int]] = []
        self._exact_sha256: Set[str] = set()

    def _sig(self, shingles: Set[int]) -> Tuple[int, ...]:
        if not shingles:
            return tuple([0] * self.num_perm)
        vals = []
        for seed in self._seeds:
            m = 0xFFFFFFFF
            for h in shingles:
                v = ((h * seed) + 0x9E3779B1) & 0xFFFFFFFF
                if v < m:
                    m = v
            vals.append(m)
        return tuple(vals)

    def query(self, text: str) -> Optional[int]:
        sh = _shingles(text)
        sig = self._sig(sh)
        seen: Set[int] = set()
        for b in range(self.bands):
            key = tuple(sig[b * self.rows : (b + 1) * self.rows])
            for idx in self._buckets[b].get(key, []):
                if idx in seen:
                    continue
                seen.add(idx)
                if _jaccard(sh, self._shingle_sets[idx]) >= self.threshold:
                    return idx
        return None

    def add(self, text: str) -> bool:
        """Insert text; return False when it is an exact SHA-256 or LSH >= threshold duplicate."""
        digest = hashlib.sha256(_norm(text).encode("utf-8")).hexdigest()
        if digest in self._exact_sha256:
            return False
        if self.query(text) is not None:
            return False
        self._exact_sha256.add(digest)
        sh = _shingles(text)
        sig = self._sig(sh)
        idx = len(self._shingle_sets)
        self._shingle_sets.append(sh)
        for b in range(self.bands):
            key = tuple(sig[b * self.rows : (b + 1) * self.rows])
            self._buckets[b][key].append(idx)
        return True


class DecontamIndex:
    def __init__(self, prompts: Iterable[str], threshold: float = 0.75) -> None:
        self.exact: Set[str] = set()
        self.lsh = MinHashLSH(threshold=threshold)
        for p in prompts:
            n = _norm(p)
            if not n:
                continue
            if n in self.exact:
                continue
            self.exact.add(n)
            self.lsh.add(n)

    def is_contaminated(self, user_text: str) -> bool:
        n = _norm(user_text)
        if not n:
            return False
        if n in self.exact:
            return True
        return self.lsh.query(n) is not None


def load_eval_decontam_prompts(extra_paths: Optional[List[Path]] = None) -> List[str]:
    paths: List[Path] = [DEFAULT_EVAL_SUITE]
    iso = _DISTILL_DATA / "eval_isolated"
    if iso.is_dir():
        paths.extend(sorted(iso.glob("*.jsonl")))
    if extra_paths:
        paths.extend(extra_paths)
    prompts: List[str] = []
    qkeys = ("question", "prompt", "query", "input", "problem", "instruction")
    for path in paths:
        if not path.is_file():
            continue
        try:
            if path.suffix.lower() == ".jsonl":
                for ln in path.read_text(encoding="utf-8").splitlines():
                    if not ln.strip():
                        continue
                    try:
                        obj = json.loads(ln)
                    except Exception:
                        continue
                    for k in qkeys:
                        if isinstance(obj.get(k), str) and len(obj[k].strip()) >= 8:
                            prompts.append(obj[k].strip())
                            break
            elif path.suffix.lower() == ".json":
                data = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(data, list):
                    for obj in data:
                        if isinstance(obj, dict):
                            for k in qkeys:
                                if isinstance(obj.get(k), str) and len(obj[k].strip()) >= 8:
                                    prompts.append(obj[k].strip())
                                    break
        except Exception:
            continue
    return prompts


# ---------------------------------------------------------------------------
# Source adapters (curated 2026 vetted registry)
# ---------------------------------------------------------------------------

def _extract_conv_messages(row: Dict[str, Any]) -> List[Dict[str, str]]:
    conv = row.get("messages") or row.get("conversations") or []
    out: List[Dict[str, str]] = []
    if not isinstance(conv, list):
        return out
    for m in conv:
        if not isinstance(m, dict):
            continue
        role = str(m.get("role") or m.get("from") or "").lower()
        if role in {"human", "user"}:
            role = "user"
        elif role in {"gpt", "assistant", "ai", "model"}:
            role = "assistant"
        elif role in {"system"}:
            role = "system"
        else:
            continue
        content = m.get("content")
        if content is None:
            content = m.get("value")
        if isinstance(content, list):
            content = "\n".join(str(x.get("text", x)) if isinstance(x, dict) else str(x) for x in content)
        out.append({"role": role, "content": str(content or "").strip()})
    return out


def _clean_nemotron_system(msgs: List[Dict[str, str]]) -> Tuple[List[Dict[str, str]], Optional[bool]]:
    """Strip Llama-Nemotron 'detailed thinking on/off' system directive.

    Returns (messages_without_that_system, use_thinking_flag_or_None).
    """
    cleaned: List[Dict[str, str]] = []
    think_flag: Optional[bool] = None
    for m in msgs:
        if m.get("role") == "system":
            low = str(m.get("content") or "").lower()
            if "detailed thinking on" in low:
                think_flag = True
                continue
            if "detailed thinking off" in low:
                think_flag = False
                continue
        cleaned.append(m)
    return cleaned, think_flag


def adapt_row(row: Dict[str, Any], spec: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Adapt a raw upstream row into a common record with extracted CoT."""
    adapter = spec.get("adapter", "generic_chat")
    bucket = spec.get("bucket", "unknown")
    sid = spec.get("id", "unknown")
    use_think_default = bool(spec.get("use_thinking", bucket != "natural_chat"))

    if adapter == "am_r1_0528":
        info = row.get("info") or {}
        if isinstance(info, dict) and info.get("verify_score") is not None:
            try:
                if float(info["verify_score"]) < 0.9:
                    return None
            except Exception:
                return None
        msgs = _extract_conv_messages(row)
        if len(msgs) < 2:
            return None
        user = next((m["content"] for m in msgs if m["role"] == "user"), "")
        ans_raw = next((m["content"] for m in reversed(msgs) if m["role"] == "assistant"), "")
        closed, thk, ans = flush_think_pair(ans_raw)
        if not thk:
            thk = str(row.get("reasoning_content") or "").strip()
        return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": user, "think_text": thk, "answer_text": ans or ans_raw}

    if adapter == "congliu_r1":
        sc = row.get("score")
        if sc is not None:
            try:
                if float(sc) < 8.0:
                    return None
            except Exception:
                return None
        return {
            "source": sid,
            "bucket": bucket,
            "use_thinking": True,
            "user_text": str(row.get("input") or row.get("question") or row.get("prompt") or "").strip(),
            "think_text": str(row.get("reasoning_content") or row.get("reasoning") or "").strip(),
            "answer_text": str(row.get("content") or row.get("answer") or row.get("output") or "").strip(),
        }

    if adapter == "jackrong_q3":
        return {
            "source": sid,
            "bucket": bucket,
            "use_thinking": True,
            "user_text": str(row.get("Input") or row.get("input") or "").strip(),
            "think_text": str(row.get("CoT_content") or row.get("reasoning_content") or "").strip(),
            "answer_text": str(row.get("Answer_content") or row.get("answer") or "").strip(),
        }

    if adapter in {"openthoughts", "generic_chat"}:
        msgs = _extract_conv_messages(row)
        if len(msgs) >= 2:
            user = next((m["content"] for m in msgs if m["role"] == "user"), "")
            ans_raw = next((m["content"] for m in reversed(msgs) if m["role"] == "assistant"), "")
            closed, thk, ans = flush_think_pair(ans_raw)
            return {"source": sid, "bucket": bucket, "use_thinking": use_think_default, "user_text": user, "think_text": thk, "answer_text": ans or ans_raw}
        u = str(row.get("instruction") or row.get("question") or row.get("prompt") or row.get("query") or "").strip()
        inp = str(row.get("input") or "").strip()
        if inp:
            u = f"{u}\n{inp}".strip()
        a = str(row.get("output") or row.get("answer") or row.get("response") or row.get("completion") or "").strip()
        if not u or not a:
            return None
        return {"source": sid, "bucket": bucket, "use_thinking": use_think_default, "user_text": u, "think_text": "", "answer_text": a}

    if adapter in {"limo", "s1k"}:
        u = str(row.get("question") or row.get("prompt") or "").strip()
        thk = row.get("thinking_trajectories")
        if isinstance(thk, list):
            thk = "\n".join(str(x) for x in thk)
        thk = str(thk or row.get("deepseek_thinking_trajectory") or "").strip()
        ans = str(row.get("answer") or row.get("solution") or row.get("attempt") or "").strip()
        if not thk:
            _, thk, ans = flush_think_pair(ans)
        return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": u, "think_text": thk, "answer_text": ans}

    if adapter == "nemotron_post":
        # Actual 2026 Llama-Nemotron Post-Training schema (SFT/RL splits):
        #   input: [{"role":"user","content":...}], output: str, reasoning: "on"/"off", system_prompt: str
        if "input" in row and ("output" in row or "args" in row):
            inp = row.get("input")
            if isinstance(inp, list):
                user = next((str(m.get("content") or "") for m in inp if isinstance(m, dict) and m.get("role") == "user"), "")
            else:
                user = str(inp or "")
            ass = str(row.get("output") or "").strip()
            reasoning = str(row.get("reasoning") or "").strip().lower()
            sysp = str(row.get("system_prompt") or "").lower()
            use_think = (reasoning == "on") or ("detailed thinking on" in sysp) or ("<think>" in ass)
            if reasoning in {"off", "false", "no"} or "detailed thinking off" in sysp:
                use_think = False
            closed, thk, ans = flush_think_pair(ass)
            if not use_think:
                thk = ""
            return {"source": sid, "bucket": bucket, "use_thinking": use_think, "user_text": user, "think_text": thk, "answer_text": ans or ass}
        msgs = _extract_conv_messages(row)
        if not msgs:
            return None
        cleaned, think_flag = _clean_nemotron_system(msgs)
        user = next((m["content"] for m in cleaned if m["role"] == "user"), "")
        ass = next((m["content"] for m in reversed(cleaned) if m["role"] == "assistant"), "")
        if not user or not ass:
            return None
        use_think = True if think_flag is None else bool(think_flag)
        closed, thk, ans = flush_think_pair(ass)
        if not thk:
            thk = str(row.get("reasoning_content") or "").strip()
        if not use_think:
            thk = ""
        return {"source": sid, "bucket": bucket, "use_thinking": use_think, "user_text": user, "think_text": thk, "answer_text": ans or ass}

    if adapter == "nemotron_finance":
        if row.get("question") and row.get("answer") and not row.get("messages"):
            return {"source": sid, "bucket": bucket, "use_thinking": False, "user_text": str(row["question"]).strip(), "think_text": "", "answer_text": str(row["answer"]).strip()}
        msgs = _extract_conv_messages(row)
        if len(msgs) >= 2:
            user = next((m["content"] for m in msgs if m["role"] == "user"), "")
            a_m = next((m for m in reversed(msgs) if m["role"] == "assistant"), {})
            ass = str(a_m.get("content") or "")
            thk = str(a_m.get("reasoning_content") or "").strip()
            if not thk:
                _, thk, ass = flush_think_pair(ass)
            return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": user, "think_text": thk, "answer_text": ass}
        u = str(row.get("prompt") or row.get("question") or row.get("input") or "").strip()
        ans = str(row.get("response") or row.get("answer") or row.get("output") or "").strip()
        thk = str(row.get("reasoning") or row.get("reasoning_content") or "").strip()
        if not thk:
            _, thk, ans = flush_think_pair(ans)
        return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": u, "think_text": thk, "answer_text": ans}

    if adapter in {"oda_fin", "fin_cfa", "dianjin"}:
        # Fin-CFA-GraphGen schema: user + assistant + optional quality scores.
        if row.get("user") is not None and row.get("assistant") is not None:
            if adapter == "fin_cfa":
                try:
                    if row.get("is_fin_score") is not None and float(row["is_fin_score"]) < 0.5:
                        return None
                    if row.get("is_selfcont_score") is not None and float(row["is_selfcont_score"]) < 0.5:
                        return None
                except Exception:
                    pass
            ass = str(row.get("assistant") or "").strip()
            closed, thk, ans = flush_think_pair(ass)
            return {"source": sid, "bucket": bucket, "use_thinking": bool(thk), "user_text": str(row.get("user") or "").strip(), "think_text": thk, "answer_text": ans or ass}
        # ODA-Fin-RL-12k schema: prompt list + reward_model.ground_truth / extra_info.answer
        if isinstance(row.get("prompt"), list):
            user = next((str(m.get("content") or "") for m in row["prompt"] if isinstance(m, dict) and m.get("role") == "user"), "")
            rm = row.get("reward_model") or {}
            extra = row.get("extra_info") or {}
            ans = str(extra.get("answer") or (rm.get("ground_truth") if isinstance(rm, dict) else "") or "").strip()
            if user and ans:
                return {"source": sid, "bucket": bucket, "use_thinking": False, "user_text": user, "think_text": "", "answer_text": ans}
        msgs = _extract_conv_messages(row)
        if len(msgs) >= 2:
            user = next((m["content"] for m in msgs if m["role"] == "user"), "")
            a_m = next((m for m in reversed(msgs) if m["role"] == "assistant"), {})
            ass = str(a_m.get("content") or "")
            thk = str(a_m.get("reasoning_content") or "").strip()
            if not thk:
                _, thk, ass = flush_think_pair(ass)
            return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": user, "think_text": thk, "answer_text": ass}
        u = str(row.get("instruction") or row.get("question") or row.get("prompt") or row.get("query") or "").strip()
        inp = str(row.get("input") or "").strip()
        if inp and inp not in u:
            u = f"{u}\n{inp}".strip()
        a = str(row.get("output") or row.get("answer") or row.get("response") or row.get("completion") or "").strip()
        thk = str(row.get("reasoning_content") or row.get("rationale") or "").strip()
        if not thk:
            _, thk, a = flush_think_pair(a)
        return {"source": sid, "bucket": bucket, "use_thinking": True, "user_text": u, "think_text": thk, "answer_text": a}

    if adapter == "nemotron_chat_v4":
        msgs = _extract_conv_messages(row)
        meta = row.get("metadata") or {}
        mask = meta.get("train_turns_mask") if isinstance(meta, dict) else None
        if len(msgs) < 2:
            return None
        for idx in range(len(msgs) - 1, -1, -1):
            if msgs[idx]["role"] != "assistant":
                continue
            if isinstance(mask, list) and idx < len(mask) and not mask[idx]:
                continue
            if idx > 0 and msgs[idx - 1]["role"] == "user":
                _, _, ans_clean = flush_think_pair(msgs[idx]["content"])
                return {"source": sid, "bucket": bucket, "use_thinking": False, "user_text": msgs[idx - 1]["content"], "think_text": "", "answer_text": ans_clean}
        return None

    if adapter == "alpaca":
        u = str(row.get("instruction") or row.get("prompt") or "").strip()
        inp = str(row.get("input") or "").strip()
        if inp:
            u = f"{u}\n{inp}".strip()
        a = str(row.get("output") or row.get("response") or "").strip()
        return {"source": sid, "bucket": bucket, "use_thinking": use_think_default, "user_text": u, "think_text": "", "answer_text": a}

    return None


# ---------------------------------------------------------------------------
# HelpSteer3 preference sign mapping (critical, unit-tested)
# ---------------------------------------------------------------------------

def map_helpsteer3_preference(row: Dict[str, Any]) -> Optional[Dict[str, str]]:
    """Map NVIDIA HelpSteer3 preference rows WITHOUT reversing sign.

    overall_preference is in [-3, +3]:
      * < 0  -> response 1 preferred  => chosen = response1, rejected = response2
      * > 0  -> response 2 preferred  => chosen = response2, rejected = response1
    Only |overall_preference| >= 2 are kept.
    """
    raw = row.get("overall_preference")
    if raw is None:
        raw = row.get("preference")
    try:
        score = float(raw)
    except (TypeError, ValueError):
        return None
    if abs(score) < 2.0:
        return None
    prompt = str(row.get("prompt") or row.get("question") or "").strip()
    if not prompt:
        ctx = row.get("context")
        if isinstance(ctx, list):
            for m in reversed(ctx):
                if isinstance(m, dict) and m.get("role") == "user":
                    prompt = str(m.get("content") or "").strip()
                    if prompt:
                        break
            if not prompt:
                prompt = "\n".join(str(m.get("content") or "") for m in ctx if isinstance(m, dict)).strip()
        elif ctx is not None:
            prompt = str(ctx).strip()
    r1 = str(row.get("response1") or row.get("response_1") or "").strip()
    r2 = str(row.get("response2") or row.get("response_2") or "").strip()
    if not prompt or not r1 or not r2 or r1 == r2:
        return None
    if score < 0:
        chosen, rejected = r1, r2
    else:
        chosen, rejected = r2, r1
    return {"prompt": prompt, "chosen": chosen, "rejected": rejected, "source": "nvidia/HelpSteer3"}


def map_ultrafeedback_preference(row: Dict[str, Any]) -> Optional[Dict[str, str]]:
    p = str(row.get("prompt") or "").strip()
    ch = row.get("chosen")
    rj = row.get("rejected")
    def _txt(x: Any) -> str:
        if isinstance(x, list) and x:
            last = x[-1]
            return str(last.get("content", "")) if isinstance(last, dict) else str(last)
        if isinstance(x, dict):
            return str(x.get("content") or "")
        return str(x or "")
    c_txt, r_txt = _txt(ch).strip(), _txt(rj).strip()
    if p and c_txt and r_txt and c_txt != r_txt:
        return {"prompt": p, "chosen": c_txt, "rejected": r_txt, "source": "argilla/ultrafeedback-binarized-preferences-cleaned"}
    return None


# ---------------------------------------------------------------------------
# KnownPatch + finance math RL generators
# ---------------------------------------------------------------------------

CANONICAL_ANCHORS_V65: List[Tuple[str, str]] = [
    ("资产负债表基本恒等式是什么？", "资产 = 负债 + 所有者权益。"),
    ("毛利率计算公式是什么？", "毛利率 =（营业收入 - 营业成本）÷ 营业收入 × 100%。"),
    ("自由现金流怎么粗算？", "自由现金流 ≈ 经营活动现金流净额 - 资本开支（CapEx）。"),
    ("什么是 BATNA？", "谈判破裂时的最佳替代方案，决定谈判中的真实保留价。"),
    ("沉没成本在决策中如何处理？", "已发生且不可收回，理性决策只看未来增量收益与增量成本。"),
    ("什么是安全边际？", "内在价值估算与买入价格之间的缓冲折让，用于吸收估值误差与意外风险。"),
    ("折现率上升对 DCF 估值有什么影响？", "其他条件不变时，未来现金流现值下降，估值变低。"),
    ("ROE 怎么计算？", "ROE = 净利润 ÷ 平均净资产，衡量股东资本的盈利效率。"),
    ("什么是机会成本？", "选择当前方案而放弃的次优可行方案的潜在收益。"),
    ("高毛利为什么不等于高自由现金流？", "若应收账款回收慢或需持续高资本开支，利润可能无法转化为现金。"),
    ("流动比率怎么算？", "流动比率 = 流动资产 ÷ 流动负债。"),
    ("现金转换周期怎么算？", "CCC = 存货周转天数 + 应收账款周转天数 - 应付账款周转天数。"),
    ("什么是盈亏平衡点？", "总收入等于总成本、利润为零时的销量或销售额。"),
    ("固定成本与变动成本有什么区别？", "固定成本短期不随产量变化；变动成本随产量同向变化。"),
    ("净现值 NPV 的决策规则是什么？", "独立项目在 NPV > 0 时创造价值；互斥项目优先选 NPV 更高者。"),
    ("什么是风险不对称？", "上行收益有限而下行可能损失全部本金或失控的结构性局面。"),
    ("为什么分散投资能降低非系统性风险？", "资产收益不完全正相关时，个别标的的特有波动会被部分抵消。"),
    ("什么是第三人称红队审计？", "把“我的方案”改写为“该方案”，独立寻找反证、失败路径和隐藏前提。"),
    ("证据不足时应该怎么回答？", "明确说明现有证据不足、无法确认，并列出需要核实的资料。"),
    ("市盈率 P/E 的含义是什么？", "市值 ÷ 净利润，表示市场为每 1 元利润支付的价格。"),
    ("市净率 P/B 的含义是什么？", "市值 ÷ 净资产，常用于重资产或金融企业估值比较。"),
    ("EV/EBITDA 解决了什么问题？", "把资本结构差异和折旧政策影响部分剥离，便于跨公司比较。"),
    ("什么是护城河？", "企业长期抵御竞争、维持超额回报的结构性优势，如转换成本、网络效应、成本优势。"),
    ("什么是能力圈？", "只在自己真正理解并可验证的领域做决策，边界外保持克制。"),
    ("为什么相关性不等于因果性？", "两个变量同时变化可能由第三变量驱动，也可能只是巧合。"),
    ("什么是条件概率？", "在已知某事件发生的条件下，另一事件发生的概率。"),
    ("什么是幸存者偏差？", "只看到成功样本而忽略失败样本，导致对成功概率的高估。"),
    ("为什么不能只看净利润？", "利润含应计项目，必须核对经营现金流、应收存货和资本开支。"),
    ("谈判中为什么不能单边让步？", "让步若未换取可验证对价，会降低对方预期并削弱后续谈判地位。"),
    ("什么是代理问题？", "管理层与股东目标不一致时产生的激励扭曲与监督成本。"),
]


def build_knownpatch_v65(limit: int = KNOWNPATCH_TARGET) -> List[Dict[str, Any]]:
    """Deterministic stable anchor annealing set (dual-mode /no_think)."""
    rows: List[Dict[str, Any]] = []
    n = max(0, int(limit))
    for i in range(n):
        mode = i % 5
        if mode == 0:
            q, a = CANONICAL_ANCHORS_V65[(i // 5) % len(CANONICAL_ANCHORS_V65)]
        elif mode == 1:
            rev = 1000 + (i * 37) % 8000
            cogs = int(rev * (40 + (i * 7) % 35) / 100)
            gm = round((rev - cogs) / rev * 100, 1)
            q, a = f"某公司营业收入 {rev} 万元，营业成本 {cogs} 万元，毛利率是多少？", f"毛利率 = ({rev} - {cogs}) ÷ {rev} × 100% = {gm}%。"
        elif mode == 2:
            ni = 50 + (i * 11) % 500
            eq = 500 + (i * 23) % 4000
            roe = round(ni / eq * 100, 1)
            q, a = f"某公司净利润 {ni} 万元，平均净资产 {eq} 万元，ROE 是多少？", f"ROE = {ni} ÷ {eq} × 100% = {roe}%。"
        elif mode == 3:
            ocf = 120 + (i * 13) % 800
            capex = 30 + (i * 9) % 300
            fcf = ocf - capex
            q, a = f"某公司经营现金流净额 {ocf} 万元，资本开支 {capex} 万元，自由现金流是多少？", f"自由现金流 ≈ {ocf} - {capex} = {fcf} 万元。"
        else:
            price = round(10 + (i * 1.7) % 80, 1)
            eps = round(0.5 + (i * 0.3) % 5, 2)
            pe = round(price / eps, 1)
            q, a = f"某股票价格 {price} 元，每股收益 {eps} 元，市盈率约为多少？", f"市盈率 = {price} ÷ {eps} ≈ {pe} 倍。"
        rows.append(
            {
                "messages": [
                    {"role": "user", "content": q + "\n/no_think"},
                    {"role": "assistant", "content": f"<think>\n\n</think>\n\n{a}"},
                ],
                "source": "knownpatch_v65",
                "bucket": "knownpatch",
                "use_thinking": False,
            }
        )
    return rows


def build_finance_math_rl(limit: int = 400) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for i in range(limit):
        rev = 2000 + (i * 53) % 12000
        margin = 12 + (i * 7) % 45
        profit = round(rev * margin / 100, 2)
        q = (
            f"某公司 2026 年营业收入 {rev} 万元，净利率 {margin}%。"
            "请计算净利润，并说明如果应收账款的增速明显高于营收增速，应重点核查什么。"
        )
        a = f"净利润 = {rev} × {margin}% = {profit} 万元。若应收账款增速显著高于营收，应核查收入确认政策、账龄结构、回款与坏账准备，警惕利润含金量下降。"
        rows.append(
            {
                "user_text": q,
                "think_text": f"先计算净利润：{rev}×{margin}%={profit} 万元；再检查应收增速与收入质量。",
                "answer_text": a,
                "expected_number": profit,
                "source": "finance_math_exact_v65",
                "bucket": "finance",
                "use_thinking": True,
                "verifiable_answer": profit,
            }
        )
    return rows


# ---------------------------------------------------------------------------
# SDFT privileged context + SPA teacher loading
# ---------------------------------------------------------------------------

def _extract_zip_chunks(zip_path: Path) -> List[Dict[str, Any]]:
    if not zip_path.is_file():
        return []
    chunks: List[Dict[str, Any]] = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        names = [n for n in zf.namelist() if n.lower().endswith(".jsonl")]
        for nm in names:
            if "essence" not in nm.lower() and "chunk" not in nm.lower() and len(names) > 1:
                continue
            for ln in zf.read(nm).decode("utf-8", errors="ignore").splitlines():
                if not ln.strip():
                    continue
                try:
                    chunks.append(json.loads(ln))
                except Exception:
                    continue
    return chunks


def build_sdft_privileged_rows(book_chunks: List[Dict[str, Any]], limit: int = SDFT_TARGET) -> List[Dict[str, Any]]:
    if not book_chunks:
        return []
    rows: List[Dict[str, Any]] = []
    templates = [
        "围绕「{term}」，请设计一套可用于企业投研/商业决策的判断框架，并说明关键验证指标与常见误判。",
        "在评估一家公司的「{term}」时，应该重点核对哪些证据？请给出结论形成步骤和反证条件。",
        "请用「{term}」框架分析一个真实商业场景：先列假设，再指出现金流或风险上的核验点。",
    ]
    for i in range(limit):
        ch = book_chunks[i % len(book_chunks)]
        txt = str(ch.get("text") or "")
        title = str(ch.get("book_title") or "未知书名")
        chapter = str(ch.get("chapter") or "正文")
        tier = str(ch.get("quality_tier") or "A")
        if tier == "C":
            ch = book_chunks[(i + 1) % len(book_chunks)]
            txt = str(ch.get("text") or "")
            title = str(ch.get("book_title") or "未知书名")
            chapter = str(ch.get("chapter") or "正文")
            tier = str(ch.get("quality_tier") or "A")
        term = next((k for k in FINANCE_DOMAIN_TERMS if k in txt), title)
        header = str(ch.get("metadata_header") or f"【{title} | {tier}级 | {chapter}】")
        prompt = templates[i % len(templates)].format(term=term)
        rows.append(
            {
                "prompt": prompt,
                "privileged_context": f"{header}\n{txt}",
                "book_title": title,
                "chapter": chapter,
                "quality_tier": tier,
                "source": "sdft_privileged_books_v65",
            }
        )
    return rows


def load_jsonl(path: Path, limit: int = 0) -> List[Dict[str, Any]]:
    if not path.is_file():
        return []
    rows = []
    with path.open("r", encoding="utf-8") as f:
        for ln in f:
            if not ln.strip():
                continue
            try:
                rows.append(json.loads(ln))
            except Exception:
                continue
            if limit and len(rows) >= limit:
                break
    return rows


def load_spa_records(spa_file: Path, limit: int = 0) -> List[Dict[str, Any]]:
    raw = load_jsonl(spa_file, limit)
    out = []
    for r in raw:
        if r.get("messages"):
            out.append({
                "source": r.get("source", "spa_teacher_v65"),
                "bucket": "book_spa",
                "preformatted": True,
                "messages": r["messages"],
                "spa_level": r.get("spa_level", ""),
                "book_title": r.get("book_title", ""),
                "abstain": r.get("abstain", False),
            })
        else:
            out.append(
                {
                    "source": r.get("source", "spa_teacher_v65"),
                    "bucket": "book_spa",
                    "use_thinking": bool(r.get("use_thinking", True)),
                    "user_text": r.get("user_text") or r.get("prompt") or "",
                    "think_text": r.get("think_text") or r.get("thinking") or "",
                    "answer_text": r.get("answer_text") or r.get("answer") or "",
                }
            )
    return out


# ---------------------------------------------------------------------------
# Streaming source registry (Colab production path)
# ---------------------------------------------------------------------------

STREAM_SPECS: List[Dict[str, Any]] = [
    # Deep CoT 26% (per-source targets sum > 15,600 bucket quota)
    {"id": "a-m-team/AM-DeepSeek-R1-0528-Distilled", "license": "Apache-2.0", "bucket": "deep_cot", "adapter": "am_r1_0528", "split": "train", "use_thinking": True, "target": 4000},
    {"id": "Congliu/Chinese-DeepSeek-R1-Distill-data-110k", "license": "Apache-2.0", "bucket": "deep_cot", "adapter": "congliu_r1", "split": "train", "use_thinking": True, "target": 3800},
    {"id": "Jackrong/Chinese-Qwen3-235B-Thinking-2507-Distill-100k", "license": "Apache-2.0", "bucket": "deep_cot", "adapter": "jackrong_q3", "split": "train", "use_thinking": True, "target": 3000},
    {"id": "open-thoughts/OpenThoughts3-1.2M", "license": "Apache-2.0", "bucket": "deep_cot", "adapter": "openthoughts", "split": "train", "use_thinking": True, "target": 2600},
    {"id": "nvidia/Llama-Nemotron-Post-Training-Dataset", "license": "CC-BY-4.0", "bucket": "deep_cot", "adapter": "nemotron_post", "config": "SFT", "split": "math", "use_thinking": True, "target": 1000},
    {"id": "nvidia/Llama-Nemotron-Post-Training-Dataset", "license": "CC-BY-4.0", "bucket": "deep_cot", "adapter": "nemotron_post", "config": "SFT", "split": "science", "use_thinking": True, "target": 800},
    {"id": "GAIR/LIMO", "license": "Apache-2.0", "bucket": "deep_cot", "adapter": "limo", "split": "train", "use_thinking": True, "target": 700},
    {"id": "simplescaling/s1K-1.1", "license": "MIT", "bucket": "deep_cot", "adapter": "s1k", "split": "train", "use_thinking": True, "target": 700},
    # Finance 24%
    {"id": "OpenDataArena/ODA-Fin-SFT-318k", "license": "Apache-2.0", "bucket": "finance", "adapter": "oda_fin", "config": "default", "split": "train", "use_thinking": True, "target": 6500},
    {"id": "whoisjiji/fin-cfa-graphgen", "license": "Apache-2.0", "bucket": "finance", "adapter": "fin_cfa", "config": "default", "split": "train", "use_thinking": True, "target": 4000},
    {"id": "nvidia/Nemotron-SpecializedDomains-Finance-v1", "license": "CC-BY-4.0", "bucket": "finance", "adapter": "nemotron_finance", "config": "default", "split": "train", "use_thinking": True, "target": 3000},
    {"id": "DianJin/DianJin-R1-Data", "license": "Apache-2.0", "bucket": "finance", "adapter": "dianjin", "split": "train", "use_thinking": True, "target": 900},
    # Natural chat 22% (overflow targets absorb any unavailable source such as gated Infinity)
    {"id": "nvidia/Nemotron-SFT-Instruction-Following-Chat-v4", "license": "CC-BY-4.0", "bucket": "natural_chat", "adapter": "nemotron_chat_v4", "config": "default", "split": "chat", "use_thinking": False, "target": 3200},
    {"id": "m-a-p/COIG-CQIA", "license": "Apache-2.0", "bucket": "natural_chat", "adapter": "alpaca", "config": "douban", "split": "train", "use_thinking": False, "target": 2200},
    {"id": "BAAI/Infinity-Instruct", "license": "Apache-2.0", "bucket": "natural_chat", "adapter": "generic_chat", "split": "train", "use_thinking": False, "target": 1000},
    {"id": "BelleGroup/train_0.5M_CN", "license": "Apache-2.0", "bucket": "natural_chat", "adapter": "alpaca", "config": "default", "split": "train", "use_thinking": False, "target": 2200},
    {"id": "HuggingFaceH4/ultrachat_200k", "license": "MIT", "bucket": "natural_chat", "adapter": "generic_chat", "config": "default", "split": "train_sft", "use_thinking": False, "target": 1800},
    {"id": "allenai/tulu-3-sft-mixture", "license": "ODC-By 1.0", "bucket": "natural_chat", "adapter": "generic_chat", "config": "default", "split": "train", "use_thinking": False, "target": 2200},
    {"id": "nvidia/Llama-Nemotron-Post-Training-Dataset", "license": "CC-BY-4.0", "bucket": "natural_chat", "adapter": "nemotron_post", "config": "SFT", "split": "chat", "use_thinking": False, "target": 1800},
]

RL_SPECS: List[Dict[str, Any]] = [
    {"id": "OpenDataArena/ODA-Fin-RL-12k", "license": "Apache-2.0", "bucket": "rl_pool", "adapter": "fin_cfa", "split": "train", "use_thinking": True, "target": 700},
    {"id": "nvidia/Nemotron-RL-QA-Abstention-v1", "license": "CC-BY-4.0", "bucket": "rl_pool", "adapter": "nemotron_finance", "split": "train", "use_thinking": True, "target": 700},
]


def _iter_json_array_url(url: str, max_rows: int = 8000, max_bytes: int = 180 * 1024 * 1024) -> Iterator[Dict[str, Any]]:
    """Memory-light reader for the first N objects of a huge remote JSON array."""
    import requests

    dec = json.JSONDecoder()
    with requests.get(url, headers={"Range": f"bytes=0-{max_bytes - 1}"}, stream=True, timeout=120) as r:
        r.raise_for_status()
        buf = ""
        started = False
        pos = 0
        count = 0
        for raw in r.iter_content(chunk_size=1 << 20, decode_unicode=False):
            if not raw:
                continue
            buf += raw.decode("utf-8", errors="ignore")
            if not started:
                i = buf.find("[")
                if i < 0:
                    continue
                buf = buf[i + 1 :]
                started = True
            while pos < len(buf):
                while pos < len(buf) and buf[pos] in " \t\r\n,":
                    pos += 1
                if pos >= len(buf):
                    break
                try:
                    obj, end = dec.raw_decode(buf, pos)
                except json.JSONDecodeError:
                    break
                if isinstance(obj, dict):
                    yield obj
                    count += 1
                    if count >= max_rows:
                        return
                pos = end
            if pos > 1_000_000:
                buf = buf[pos:]
                pos = 0


def _try_stream_dataset(spec: Dict[str, Any]) -> Optional[Iterator[Dict[str, Any]]]:
    """Streaming fetch with mirror fallback; never raises to the caller."""
    try:
        from datasets import load_dataset  # type: ignore
    except Exception:
        return None
    # ODA-Fin-SFT-318k ships a single train.json (no parquet auto-config).
    if spec.get("id") == "OpenDataArena/ODA-Fin-SFT-318k":
        for base in ("https://huggingface.co", os.environ.get("HF_ENDPOINT", "https://hf-mirror.com")):
            try:
                url = f"{base}/datasets/OpenDataArena/ODA-Fin-SFT-318k/resolve/main/train.json"
                it = _iter_json_array_url(url, max_rows=max(100, int(spec.get("target") or 6500) + 500), max_bytes=180 * 1024 * 1024)
                # Probe first object so an invalid mirror falls through to the next base.
                first = next(it)
                def _chain(first_obj: Dict[str, Any], rest: Iterator[Dict[str, Any]]) -> Iterator[Dict[str, Any]]:
                    yield first_obj
                    yield from rest
                return _chain(first, it)
            except Exception:
                continue
    splits = []
    if spec.get("split"):
        splits.append(spec["split"])
    splits.extend([s for s in ("train", "test", "validation") if s not in splits])
    for split in splits:
        for endpoint in (os.environ.get("HF_ENDPOINT", "https://hf-mirror.com"), "https://huggingface.co"):
            try:
                os.environ["HF_ENDPOINT"] = endpoint
                kwargs: Dict[str, Any] = {"split": split, "streaming": True}
                if spec.get("config"):
                    ds = load_dataset(spec["id"], spec["config"], **kwargs)
                else:
                    ds = load_dataset(spec["id"], **kwargs)
                return iter(ds)
            except Exception:
                continue
    return None


def _dry_run_source_rows(spec: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Small deterministic fixture rows that exercise each adapter without network."""
    adapter = spec.get("adapter")
    sid = spec["id"]
    if adapter == "am_r1_0528":
        return [{"info": {"verify_score": 0.95}, "conversations": [{"from": "human", "value": "解释安全边际并给一个估值例子。"}, {"from": "gpt", "value": "<think>先定义内在价值与价格差，再说明误差缓冲。</think>\n安全边际是内在价值与买入价之间的缓冲，用于吸收估值误差。"}]}]
    if adapter == "congliu_r1":
        return [{"score": 9, "input": "为什么利润增长但现金流下降值得警惕？", "reasoning_content": "核对应收、存货与资本开支。", "content": "因为利润可能来自赊销或应计项目，现金回款未同步。"}]
    if adapter == "jackrong_q3":
        return [{"Input": "如何拆解 ROE？", "CoT_content": "用杜邦分解为净利率、周转率和权益乘数。", "Answer_content": "ROE = 净利率 × 资产周转率 × 权益乘数。"}]
    if adapter in {"openthoughts", "generic_chat"}:
        return [{"conversations": [{"from": "human", "value": "用两句话说明折现率与估值关系。"}, {"from": "gpt", "value": "<think>折现率上升，未来现金流现值下降。</think>\n折现率上升时，未来现金流现值下降，估值通常降低。"}]}]
    if adapter in {"limo", "s1k"}:
        return [{"question": "高毛利是否一定代表好生意？", "thinking_trajectories": ["还要看资本开支与复购。", "现金流和获客成本决定质量。"], "answer": "不一定，高毛利但复购低、获客成本高且资本开支重，未必创造自由现金流。"}]
    if adapter == "nemotron_post":
        return [{"messages": [{"role": "system", "content": "detailed thinking on"}, {"role": "user", "content": "为什么相关不等于因果？"}, {"role": "assistant", "content": "<think>可能存在第三变量与反向因果。</think>\n因为两个变量同时变化可能由第三变量驱动，也可能方向相反。"}]}]
    if adapter == "nemotron_finance":
        return [{"messages": [{"role": "user", "content": "经营现金流低于净利润时应核查什么？"}, {"role": "assistant", "content": "<think>先核对经营现金流与净利润的差距，再逐项检查应收账款、存货、预付款和收入确认政策是否推高了账面利润。</think>\n重点核查应收账款、存货、预付款和收入确认政策。"}]}]
    if adapter in {"oda_fin", "fin_cfa", "dianjin"}:
        return [{"instruction": "某公司营收增长 20%，应收账款增长 50%，分析财报风险。", "output": "<think>先比较营收、应收账款与经营现金流的增速差，再检查账龄和坏账准备，判断利润含金量是否下降。</think>\n应收账款增速远超营收，需核查账龄、坏账准备和收入确认；若经营现金流恶化，应给利润质量折价。"}]
    if adapter == "nemotron_chat_v4":
        return [{"messages": [{"role": "user", "content": "今天有点累，想随便聊聊。"}, {"role": "assistant", "content": "<think>别给大道理。</think>\n辛苦啦，先喝口水歇一会儿，别硬扛。"}], "metadata": {"train_turns_mask": [False, True]}}]
    if adapter == "alpaca":
        return [{"instruction": "用一句自然的话回复朋友：周末愉快。", "input": "", "output": "周末愉快，好好放松一下，别把自己排太满。"}]
    return []


def _dedupe_records(records: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], int]:
    lsh = MinHashLSH(threshold=0.85)
    out = []
    dropped = 0
    for r in records:
        blob = " ".join(str(m.get("content") or "") for m in r.get("messages") or [])
        if lsh.add(blob):
            out.append(r)
        else:
            dropped += 1
    return out, dropped


# ---------------------------------------------------------------------------
# Main build
# ---------------------------------------------------------------------------

def _write_jsonl(path: Path, rows: Iterable[Dict[str, Any]]) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with path.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
            n += 1
    return n


def render_provenance_md(entries: List[Dict[str, Any]], out_path: Path) -> None:
    lines = [
        "# LeoBiz v6.5 SMART_DATA_PROVENANCE",
        "",
        "> 仅记录开源数据集元数据与保留计数；不包含任何私密书正文或凭证。",
        "",
        "| 数据集 ID | License | 分区 | 抽样 | 保留 | 用途 | 备注 |",
        "| :--- | :--- | :--- | ---: | ---: | :--- | :--- |",
    ]
    for e in entries:
        lines.append(
            f"| `{e.get('id','')}` | `{e.get('license','')}` | `{e.get('bucket','')}` | {e.get('sampled',0)} | {e.get('kept',0)} | {e.get('note','')} | {e.get('status','')} |"
        )
    lines.extend(
        [
            "",
            "- **防幻觉三元门控**：Domain Relevance + Self-Containment + Verifiability。",
            "- **长度门控**：真实 Qwen3-8B tokenizer 精确测长，超过 4096 直接丢弃，不做中间截断。",
            "- **双模协议**：`/think` 完整闭合且思考链非空；`/no_think` 配空 `<think>\\n\\n</think>`。",
            "- **HelpSteer3 正负号**：`overall_preference < 0` → response1 为 chosen；`> 0` → response2 为 chosen；仅保留 |score| >= 2。",
            "- **去重**：SHA-256 exact + MinHash LSH (16 perms, 4 bands, Jaccard 0.85)。",
            "- **评测防污染**：锁定 20 题 + C-Eval / CMMLU / FinEval / GSM8K 隔离集 MinHash LSH 剔除。",
        ]
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def build_dataset(
    out_dir: Path,
    dry_run: bool = False,
    verifier: Optional[TokenLengthVerifier] = None,
    max_per_source: int = 0,
    book_zip: Path = DEFAULT_BOOK_ZIP,
    book_chunks_path: Path = DEFAULT_BOOK_CHUNKS,
    spa_file: Path = DEFAULT_SPA_FILE,
    simpo_teacher_file: Path = DEFAULT_SIMPO_TEACHER,
    update_local_provenance: bool = False,
) -> Dict[str, Any]:
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    if verifier is None:
        if dry_run:
            verifier = TokenLengthVerifier(CharFallbackTokenizer(), MAX_SEQ_LEN)
        else:
            verifier = TokenLengthVerifier(load_qwen3_tokenizer(), MAX_SEQ_LEN)

    eval_prompts = load_eval_decontam_prompts()
    decontam = DecontamIndex(eval_prompts, threshold=0.75)
    provenance: List[Dict[str, Any]] = []
    counters: Counter = Counter()

    # ---- main SFT buckets ----
    bucket_rows: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    bucket_targets = {k: (max(2, min(v, max_per_source)) if dry_run and max_per_source else v) for k, v in BUCKET_TARGETS.items()}
    if dry_run:
        # tiny fixture budget; covers all four buckets + book SPA
        bucket_targets = {"deep_cot": 3, "finance": 3, "book_spa": 3, "natural_chat": 3}

    # 1) book SPA teacher file (or dry-run fixture)
    spa_recs = load_spa_records(spa_file, limit=(max_per_source or 0) if max_per_source else 0)
    if dry_run and not spa_recs:
        spa_recs = [
            {
                "source": "spa_teacher_v65",
                "bucket": "book_spa",
                "use_thinking": True,
                "user_text": "结合《价值投资入门》说明安全边际与仓位控制的关系，并指出一个常见误判。",
                "think_text": "先定义安全边际，再联系仓位和估值误差；误判是把低市盈率直接当安全边际。",
                "answer_text": "安全边际是内在价值与买入价的缓冲。仓位应随估值误差和下行风险调整；低市盈率若来自周期高点利润并非安全边际。",
            }
        ]
    spa_kept = 0
    for rec in spa_recs:
        if len(bucket_rows["book_spa"]) >= bucket_targets["book_spa"]:
            break
        if rec.get("preformatted") and rec.get("messages"):
            row, reason = validate_existing_messages(rec["messages"], verifier)
            if not row:
                counters[f"dropped_{reason.split(':')[0]}"] += 1
                continue
            if not row["gates"].get("domain_relevant", True) or not row["gates"].get("self_contained", True):
                counters["dropped_gate"] += 1
                continue
            first_user = next((m.get("content", "") for m in rec["messages"] if m.get("role") == "user"), "")
            if decontam.is_contaminated(first_user):
                counters["dropped_decontam"] += 1
                continue
            row["spa_level"] = rec.get("spa_level", "")
            row["book_title"] = rec.get("book_title", "")
            row["abstain"] = bool(rec.get("abstain", False))
            bucket_rows["book_spa"].append(row)
            spa_kept += 1
            continue
        rec["bucket"] = "book_spa"
        if not gate_domain_relevant("book_spa", rec) or not gate_self_contained(rec):
            counters["dropped_gate"] += 1
            continue
        row, reason = format_dual_mode_record(rec, verifier)
        if not row:
            counters[f"dropped_{reason.split(':')[0]}"] += 1
            continue
        if decontam.is_contaminated(rec.get("user_text", "")):
            counters["dropped_decontam"] += 1
            continue
        bucket_rows["book_spa"].append(row)
        spa_kept += 1
    provenance.append({"id": "spa_teacher_v65 (864 books)", "license": "private-local-synthetic", "bucket": "book_spa", "sampled": len(spa_recs), "kept": spa_kept, "note": "SPA 三层认知进化教师合成", "status": "ok" if spa_kept else "missing_or_empty"})
    print(f"[09] book_spa <- spa_teacher_v65 sampled={len(spa_recs)} kept={spa_kept} target={bucket_targets['book_spa']}", flush=True)

    # 2) Streamed open-source buckets (or dry-run fixtures)
    for spec in STREAM_SPECS:
        bucket = spec["bucket"]
        target = bucket_targets.get(bucket, 0)
        if len(bucket_rows[bucket]) >= target:
            continue
        raw_rows: List[Dict[str, Any]] = []
        if dry_run:
            raw_rows = _dry_run_source_rows(spec)
            # add one deliberately bad >4096 row and one missing-context row once per bucket
            if spec is STREAM_SPECS[0]:
                raw_rows.append(
                    {
                        "info": {"verify_score": 0.95},
                        "conversations": [
                            {"from": "human", "value": "超长测试" + "长" * 5000},
                            {"from": "gpt", "value": "<think>短思考但整体超长。</think>\n" + "答" * 4500},
                        ],
                    }
                )
            if spec is STREAM_SPECS[1]:
                raw_rows.append({"score": 9, "input": "请根据上述段落回答问题，见上表。", "reasoning_content": "没有提供上下文。", "content": "无法确认。"})
        else:
            it = _try_stream_dataset(spec)
            if it is None:
                provenance.append({"id": spec["id"], "license": spec["license"], "bucket": bucket, "sampled": 0, "kept": 0, "note": spec.get("adapter", ""), "status": "unavailable"})
                continue
            lim = int(spec.get("target", 0)) or 10**9
            if max_per_source:
                lim = min(lim, max_per_source)
            for i, raw in enumerate(it):
                if i >= lim:
                    break
                raw_rows.append(raw)
        sampled = len(raw_rows)
        kept_here = 0
        for raw in raw_rows:
            if len(bucket_rows[bucket]) >= target:
                break
            rec = adapt_row(raw, spec)
            if rec is None:
                counters["dropped_adapter"] += 1
                continue
            rec["bucket"] = bucket
            if not gate_domain_relevant(bucket, rec) or not gate_self_contained(rec):
                counters["dropped_gate"] += 1
                continue
            if decontam.is_contaminated(rec.get("user_text", "")):
                counters["dropped_decontam"] += 1
                continue
            row, reason = format_dual_mode_record(rec, verifier)
            if not row:
                counters[f"dropped_{reason.split(':')[0]}"] += 1
                continue
            # Light per-bucket dedup (global dedup happens below).
            bucket_rows[bucket].append(row)
            kept_here += 1
        provenance.append({"id": spec["id"], "license": spec["license"], "bucket": bucket, "sampled": sampled, "kept": kept_here, "note": spec.get("adapter", ""), "status": "ok" if kept_here else "empty"})
        print(f"[09] {bucket} <- {spec['id']} ({spec.get('config') or '-'}/{spec.get('split')}) sampled={sampled} kept={kept_here} bucket_total={len(bucket_rows[bucket])}/{target}", flush=True)

    # 3) Deduplicate main buckets globally
    main_rows: List[Dict[str, Any]] = []
    for b in ("deep_cot", "finance", "book_spa", "natural_chat"):
        main_rows.extend(bucket_rows[b])
    main_rows, dup_dropped = _dedupe_records(main_rows)
    counters["dropped_minhash_dup"] += dup_dropped
    # Keep only rows that passed all hard gates
    main_rows = [r for r in main_rows if r["gates"].get("domain_relevant", True) and r["gates"].get("self_contained", True)]
    random.Random(20261227).shuffle(main_rows)
    n_val = min(max(1, int(len(main_rows) * VAL_RATIO)), max(0, len(main_rows) - 1)) if main_rows else 0
    val_rows = main_rows[:n_val]
    train_rows = main_rows[n_val:]

    # 4) KnownPatch independent file
    kp_limit = 24 if dry_run else KNOWNPATCH_TARGET
    kp_rows = build_knownpatch_v65(kp_limit)

    # 5) SimPO preference pairs
    simpo_rows: List[Dict[str, str]] = []
    teacher_pairs = load_jsonl(simpo_teacher_file, limit=(8 if dry_run else 0))
    if dry_run and not teacher_pairs:
        teacher_pairs = [
            {"prompt": "某公司应收增速远高于营收，如何判断？", "chosen": "先核对账龄、坏账准备与经营现金流，再判断利润质量。", "rejected": "反正营收增长，利润肯定没问题。"}
        ]
    for p in teacher_pairs:
        ch = str(p.get("chosen") or "").strip()
        rj = str(p.get("rejected") or "").strip()
        pr = str(p.get("prompt") or "").strip()
        if pr and ch and rj and ch != rj:
            simpo_rows.append({"prompt": pr, "chosen": ch, "rejected": rj})
    hs_rows = []
    if dry_run:
        hs_fixture = [
            {"prompt": "为什么高应收意味着现金流风险？", "response1": "先看账龄结构和回款速度，警惕利润含金量下降。", "response2": "应收多说明卖得好，完全不用担心。", "overall_preference": -2.5},
            {"prompt": "谈判中要不要先降价？", "response1": "直接降到底，客户就会签。", "response2": "先确认 BATNA，再用降价交换锁量或预付款。", "overall_preference": 2.5},
            {"prompt": "低分边界", "response1": "A", "response2": "B", "overall_preference": 1.0},
        ]
        hs_rows = [m for m in (map_helpsteer3_preference(r) for r in hs_fixture) if m]
    else:
        it = _try_stream_dataset({"id": "nvidia/HelpSteer3", "config": "preference", "split": "train"})
        if it is not None:
            for i, raw in enumerate(it):
                if i >= 8000:
                    break
                m = map_helpsteer3_preference(raw)
                if m:
                    hs_rows.append(m)
    simpo_rows.extend({"prompt": m["prompt"], "chosen": m["chosen"], "rejected": m["rejected"]} for m in hs_rows)
    uf_kept = 0
    if not dry_run and len(simpo_rows) < SIMPO_TARGET:
        it = _try_stream_dataset({"id": "argilla/ultrafeedback-binarized-preferences-cleaned", "split": "train"})
        if it is not None:
            for i, raw in enumerate(it):
                if i >= 8000 or len(simpo_rows) >= SIMPO_TARGET:
                    break
                m = map_ultrafeedback_preference(raw)
                if m:
                    simpo_rows.append({"prompt": m["prompt"], "chosen": m["chosen"], "rejected": m["rejected"]})
                    uf_kept += 1
    provenance.append({"id": "argilla/ultrafeedback-binarized-preferences-cleaned", "license": "MIT", "bucket": "simpo", "sampled": 0, "kept": uf_kept, "note": "ultrafeedback fallback preference pairs", "status": "ok" if uf_kept else "not_needed_or_unavailable"})
    if dry_run:
        simpo_rows = simpo_rows[:8]
    else:
        simpo_rows = simpo_rows[:SIMPO_TARGET]

    # 6) SDFT privileged-context rows
    chunks = _extract_zip_chunks(book_zip) if not dry_run else []
    if not chunks and book_chunks_path.is_file() and not dry_run:
        chunks = load_jsonl(book_chunks_path, limit=0)
    if dry_run and not chunks:
        chunks = [
            {"book_title": "价值投资入门", "chapter": "第一章", "quality_tier": "S", "metadata_header": "【价值投资入门 | S级·价值投资 | 第一章】", "text": "安全边际是内在价值与价格之间的缓冲，估值误差越大所需安全边际越高。", "density_score": 9.0},
            {"book_title": "财报分析", "chapter": "第二章", "quality_tier": "S", "metadata_header": "【财报分析 | S级·财报会计 | 第二章】", "text": "经营现金流长期低于净利润时，应核查应收账款、存货和收入确认政策。", "density_score": 8.5},
        ]
    sdft_rows = build_sdft_privileged_rows(chunks, limit=(6 if dry_run else SDFT_TARGET))

    # 7) RL pool: self-built exact finance math + ODA-Fin-RL-12k + Nemotron-RL-QA-Abstention-v1
    rl_rows = build_finance_math_rl(4 if dry_run else 400)
    if not dry_run:
        for spec in RL_SPECS:
            need = RL_POOL_TARGET - len(rl_rows)
            if need <= 0:
                break
            it = _try_stream_dataset(spec)
            kept_rl = 0
            if it is not None:
                lim = int(spec.get("target", 0)) or need
                for i, raw in enumerate(it):
                    if i >= lim or len(rl_rows) >= RL_POOL_TARGET:
                        break
                    rec = adapt_row(raw, spec)
                    if rec is None:
                        continue
                    if "Abstention" not in spec.get("id", "") and not gate_domain_relevant("finance", rec):
                        continue
                    if not gate_self_contained(rec):
                        continue
                    rec["bucket"] = "rl_pool"
                    rl_rows.append(rec)
                    kept_rl += 1
            provenance.append({"id": spec["id"], "license": spec.get("license", ""), "bucket": "rl_pool", "sampled": 0, "kept": kept_rl, "note": spec.get("adapter", ""), "status": "ok" if kept_rl else "unavailable"})
            print(f"[09] rl_pool <- {spec['id']} kept={kept_rl} total={len(rl_rows)}/{RL_POOL_TARGET}", flush=True)
    rl_out = []
    for rec in rl_rows:
        user = re.sub(r"\s*/(?:no_think|think)\s*$", "", str(rec.get("user_text") or "")).strip()
        ans = str(rec.get("answer_text") or "").strip()
        if len(user) < 4:
            continue
        rec_bucket = str(rec.get("bucket") or "finance")
        # Finance RL sources must be domain-relevant; abstention dataset is intentionally general.
        if "Abstention" not in str(rec.get("source") or ""):
            if not gate_domain_relevant("finance", rec):
                counters["dropped_rl_domain"] += 1
                continue
        if not gate_self_contained(rec):
            counters["dropped_gate"] += 1
            continue
        prompt = f"{user}\n/think"
        ok, token_len = verifier.fits([{"role": "user", "content": prompt}])
        if not ok:
            counters["dropped_token_overflow"] += 1
            continue
        row = {
            "prompt": prompt,
            "source": rec.get("source", "rl_pool"),
            "bucket": "rl_pool",
            "expected_answer": ans,
            "expect_abstention": bool(re.search(r"证据不足|无法确认|无法判断|cannot determine|insufficient evidence|not enough information", ans, re.I)),
            "rl_eligible": True,
            "token_length": token_len,
            "gates": {
                "domain_relevant": True,
                "self_contained": True,
                "verifiable": gate_verifiable(rec),
            },
        }
        if rec.get("expected_number") is not None:
            row["expected_number"] = rec["expected_number"]
        rl_out.append(row)

    # 8) Write outputs
    files = {
        "train_main_v65.jsonl": _write_jsonl(out_dir / "train_main_v65.jsonl", train_rows),
        "val_v65.jsonl": _write_jsonl(out_dir / "val_v65.jsonl", val_rows),
        "train_knownpatch_v65.jsonl": _write_jsonl(out_dir / "train_knownpatch_v65.jsonl", kp_rows),
        "simpo_pairs_v65.jsonl": _write_jsonl(out_dir / "simpo_pairs_v65.jsonl", simpo_rows),
        "sdft_privileged_v65.jsonl": _write_jsonl(out_dir / "sdft_privileged_v65.jsonl", sdft_rows),
        "rl_pool_v65.jsonl": _write_jsonl(out_dir / "rl_pool_v65.jsonl", rl_out),
    }
    render_provenance_md(provenance, out_dir / "SMART_DATA_PROVENANCE_V65.md")
    summary = {
        "dry_run": bool(dry_run),
        "counts": {
            "train_main": len(train_rows),
            "val": len(val_rows),
            "knownpatch": len(kp_rows),
            "simpo_pairs": len(simpo_rows),
            "sdft_privileged": len(sdft_rows),
            "rl_pool": len(rl_out),
            "main_total_with_val": len(main_rows),
        },
        "bucket_counts": {k: len(v) for k, v in bucket_rows.items()},
        "drop_counters": dict(counters),
        "tokenizer": type(verifier.tokenizer).__name__,
        "max_seq_len": verifier.max_len,
        "eval_decontam_prompts": len(eval_prompts),
        "files": files,
        "provenance_entries": len(provenance),
    }
    (out_dir / "v65_dataset_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    if update_local_provenance:
        docs = _WS / "docs" / "KAGGLE_DATA_PROVENANCE.md"
        # Preserve existing file; append a v6.5 section only once.
        marker = "## LeoBiz v6.5 数据源追加"
        existing = docs.read_text(encoding="utf-8") if docs.is_file() else ""
        if marker not in existing:
            lines = ["", "", marker, ""]
            for e in provenance:
                lines.append(f"- `{e['id']}` | `{e['license']}` | {e['bucket']} | sampled={e['sampled']} | kept={e['kept']} | {e['note']}")
            docs.write_text(existing + "\n".join(lines) + "\n", encoding="utf-8")
    return summary


def main() -> None:
    ap = argparse.ArgumentParser(description="LeoBiz v6.5 megadata builder")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--out-dir", type=Path, default=None)
    ap.add_argument("--max-per-source", type=int, default=0)
    ap.add_argument("--book-zip", type=Path, default=DEFAULT_BOOK_ZIP)
    ap.add_argument("--book-chunks", type=Path, default=DEFAULT_BOOK_CHUNKS)
    ap.add_argument("--spa-file", type=Path, default=DEFAULT_SPA_FILE)
    ap.add_argument("--simpo-teacher-file", type=Path, default=DEFAULT_SIMPO_TEACHER)
    ap.add_argument("--update-local-provenance", action="store_true")
    args = ap.parse_args()
    out_dir = args.out_dir or (Path("/tmp/leobiz_v65_dryrun") if args.dry_run else DEFAULT_OUT_DIR)
    summary = build_dataset(
        out_dir=out_dir,
        dry_run=args.dry_run,
        max_per_source=args.max_per_source,
        book_zip=args.book_zip,
        book_chunks_path=args.book_chunks,
        spa_file=args.spa_file,
        simpo_teacher_file=args.simpo_teacher_file,
        update_local_provenance=args.update_local_provenance,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
