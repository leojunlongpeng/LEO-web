from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx

_WS = Path(__file__).resolve().parents[2]
if str(_WS) not in sys.path:
    sys.path.insert(0, str(_WS))

# Enforce HF mirror fallback default before any HF Hub / datasets import
os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

from business_ai.kaggle_distill_factory.provenance import DATA_DIR, upsert_records

RAW_OUT_DIR = DATA_DIR / "raw_sources"
EVAL_ISOLATED_DIR = DATA_DIR / "eval_isolated"
LOCAL_MAX_CACHE_BYTES = 500 * 1024 * 1024  # 500 MB hard local_sample cap
REQUEST_HEADERS = {
    "User-Agent": "LeoBizResearch/3.5 (compliant open-dataset harvester)",
}

# Unified 8-source registry (verified open licenses only)
SOURCE_SPECS: List[Dict[str, Any]] = [
    # --- Source 1: Top Chinese CoT distillation datasets (use_thinking=True) ---
    {
        "source_id": "Congliu/Chinese-DeepSeek-R1-Distill-data-110k",
        "mirror_id": "AI-ModelScope/Chinese-DeepSeek-R1-Distill-data-110k",
        "url": "https://huggingface.co/datasets/Congliu/Chinese-DeepSeek-R1-Distill-data-110k",
        "license": "Apache-2.0",
        "category": "top_zh_cot_distill",
        "bucket": "train",
        "use_thinking": True,
        "split": "train",
        "filter_mode": "r1_score_ge_8",
        "purpose": "满血 DeepSeek-R1-671B 中文 CoT（强制过滤 score>=8）",
    },
    {
        "source_id": "Jackrong/Chinese-Qwen3-235B-Thinking-2507-Distill-100k",
        "mirror_id": "AI-ModelScope/Chinese-Qwen3-235B-Thinking-2507-Distill-100k",
        "url": "https://huggingface.co/datasets/Jackrong/Chinese-Qwen3-235B-Thinking-2507-Distill-100k",
        "license": "Apache-2.0",
        "category": "top_zh_cot_distill",
        "bucket": "train",
        "use_thinking": True,
        "split": "train",
        "filter_mode": "qwen3_clean_think",
        "purpose": "Qwen3-235B-Thinking 中文蒸馏（过滤截断与死循环绕圈）",
    },
    # --- Source 3: Natural ZH/EN casual chat (use_thinking=False) ---
    {
        "source_id": "m-a-p/COIG-CQIA",
        "mirror_id": "AI-ModelScope/COIG-CQIA",
        "url": "https://huggingface.co/datasets/m-a-p/COIG-CQIA",
        "license": "Apache-2.0",
        "category": "natural_chat",
        "bucket": "train",
        "use_thinking": False,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "中文自然多轮对话（/no_think 防机械客服）",
    },
    {
        "source_id": "BAAI/Infinity-Instruct",
        "mirror_id": "BAAI/Infinity-Instruct",
        "url": "https://huggingface.co/datasets/BAAI/Infinity-Instruct",
        "license": "Apache-2.0",
        "category": "natural_chat",
        "bucket": "train",
        "use_thinking": False,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "中英文自然多轮对话子集（/no_think）",
    },
    {
        "source_id": "BelleGroup/train_0.5M_CN",
        "mirror_id": "AI-ModelScope/train_0.5M_CN",
        "url": "https://huggingface.co/datasets/BelleGroup/train_0.5M_CN",
        "license": "Apache-2.0",
        "category": "natural_chat",
        "bucket": "train",
        "use_thinking": False,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "中文日常指令与自然交流手感（/no_think）",
    },
    {
        "source_id": "HuggingFaceH4/ultrachat_200k",
        "mirror_id": "HuggingFaceH4/ultrachat_200k",
        "url": "https://huggingface.co/datasets/HuggingFaceH4/ultrachat_200k",
        "license": "MIT",
        "category": "natural_chat",
        "bucket": "train",
        "use_thinking": False,
        "split": "train_sft",
        "filter_mode": "basic",
        "purpose": "英文自然对话手感（/no_think）",
    },
    # --- Source 4: Finance, earnings QA, math & code logic (use_thinking=True) ---
    {
        "source_id": "sujet-ai/Sujet-Finance-Instruct-177k",
        "mirror_id": "sujet-ai/Sujet-Finance-Instruct-177k",
        "url": "https://huggingface.co/datasets/sujet-ai/Sujet-Finance-Instruct-177k",
        "license": "Apache-2.0",
        "category": "finance_math_code",
        "bucket": "train",
        "use_thinking": True,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "金融指令与财报推演",
    },
    {
        "source_id": "TheFinAI/en-finqa",
        "mirror_id": "TheFinAI/en-finqa",
        "url": "https://huggingface.co/datasets/TheFinAI/en-finqa",
        "license": "MIT",
        "category": "finance_math_code",
        "bucket": "train",
        "use_thinking": True,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "财报数值多步计算 QA",
    },
    {
        "source_id": "TheFinAI/en-convfinqa",
        "mirror_id": "TheFinAI/en-convfinqa",
        "url": "https://huggingface.co/datasets/TheFinAI/en-convfinqa",
        "license": "MIT",
        "category": "finance_math_code",
        "bucket": "train",
        "use_thinking": True,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "多轮财报问答推演",
    },
    {
        "source_id": "ChanceFocus/flare-finqa",
        "mirror_id": "ChanceFocus/flare-finqa",
        "url": "https://huggingface.co/datasets/ChanceFocus/flare-finqa",
        "license": "MIT",
        "category": "finance_math_code",
        "bucket": "train",
        "use_thinking": True,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "金融推理与数值校验",
    },
    {
        "source_id": "FinGPT/fingpt-convfinqa",
        "mirror_id": "FinGPT/fingpt-convfinqa",
        "url": "https://huggingface.co/datasets/FinGPT/fingpt-convfinqa",
        "license": "MIT",
        "category": "finance_math_code",
        "bucket": "train",
        "use_thinking": True,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "对话式财报分析",
    },
    {
        "source_id": "gbharti/finance-alpaca",
        "mirror_id": "gbharti/finance-alpaca",
        "url": "https://huggingface.co/datasets/gbharti/finance-alpaca",
        "license": "MIT",
        "category": "finance_math_code",
        "bucket": "train",
        "use_thinking": True,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "通用金融商业问答",
    },
    {
        "source_id": "openai/gsm8k",
        "mirror_id": "openai/gsm8k",
        "url": "https://huggingface.co/datasets/openai/gsm8k",
        "license": "MIT",
        "category": "finance_math_code",
        "bucket": "train",
        "use_thinking": True,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "严谨数学逻辑与数值校验（仅 train）",
    },
    {
        "source_id": "open-thoughts/OpenThoughts-114k",
        "mirror_id": "open-thoughts/OpenThoughts-114k",
        "url": "https://huggingface.co/datasets/open-thoughts/OpenThoughts-114k",
        "license": "Apache-2.0",
        "category": "finance_math_code",
        "bucket": "train",
        "use_thinking": True,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "高质量强逻辑推理链",
    },
    {
        "source_id": "iamtarun/python_code_instructions_18k_alpaca",
        "mirror_id": "iamtarun/python_code_instructions_18k_alpaca",
        "url": "https://huggingface.co/datasets/iamtarun/python_code_instructions_18k_alpaca",
        "license": "MIT",
        "category": "finance_math_code",
        "bucket": "train",
        "use_thinking": True,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "Python 数据分析与量化逻辑辅助",
    },
    # --- Source 7: Preference alignment for Stage 2 pure SimPO ---
    {
        "source_id": "argilla/ultrafeedback-binarized-preferences-cleaned",
        "mirror_id": "argilla/ultrafeedback-binarized-preferences-cleaned",
        "url": "https://huggingface.co/datasets/argilla/ultrafeedback-binarized-preferences-cleaned",
        "license": "MIT",
        "category": "preference_simpo",
        "bucket": "simpo",
        "use_thinking": False,
        "split": "train",
        "filter_mode": "basic",
        "purpose": "Stage 2 纯 SimPO 去 AI 腔偏好基座",
    },
    # --- Source 8: Strictly isolated public benchmarks (NEVER mixed into train!) ---
    {
        "source_id": "ceval/ceval-exam",
        "mirror_id": "ceval/ceval-exam",
        "url": "https://huggingface.co/datasets/ceval/ceval-exam",
        "license": "MIT",
        "category": "eval_benchmark",
        "bucket": "eval_isolated",
        "use_thinking": False,
        "split": "val",
        "filter_mode": "basic",
        "purpose": "公开评测隔离集（C-Eval 防污染与防遗忘）",
    },
    {
        "source_id": "haonan-li/cmmlu",
        "mirror_id": "haonan-li/cmmlu",
        "url": "https://huggingface.co/datasets/haonan-li/cmmlu",
        "license": "Apache-2.0",
        "category": "eval_benchmark",
        "bucket": "eval_isolated",
        "use_thinking": False,
        "split": "test",
        "filter_mode": "basic",
        "purpose": "公开评测隔离集（CMMLU 防污染与防遗忘）",
    },
    {
        "source_id": "SUFE-AIFLM-Lab/FinEval",
        "mirror_id": "SUFE-AIFLM-Lab/FinEval",
        "url": "https://huggingface.co/datasets/SUFE-AIFLM-Lab/FinEval",
        "license": "Apache-2.0",
        "category": "eval_benchmark",
        "bucket": "eval_isolated",
        "use_thinking": False,
        "split": "val",
        "filter_mode": "basic",
        "purpose": "公开评测隔离集（FinEval 金融防污染）",
    },
    {
        "source_id": "aliyun/cflue",
        "mirror_id": "aliyun/cflue",
        "url": "https://huggingface.co/datasets/aliyun/cflue",
        "license": "Apache-2.0",
        "category": "eval_benchmark",
        "bucket": "eval_isolated",
        "use_thinking": False,
        "split": "test",
        "filter_mode": "basic",
        "purpose": "公开评测隔离集（CFLUE 中文金融防污染）",
    },
    {
        "source_id": "openai/gsm8k::test",
        "dataset_id": "openai/gsm8k",
        "mirror_id": "openai/gsm8k",
        "url": "https://huggingface.co/datasets/openai/gsm8k",
        "license": "MIT",
        "category": "eval_benchmark",
        "bucket": "eval_isolated",
        "use_thinking": False,
        "split": "test",
        "filter_mode": "basic",
        "purpose": "公开评测隔离集（GSM8K test 防污染）",
    },
]


def dir_size_bytes(directory: Path) -> int:
    if not directory.exists():
        return 0
    total = 0
    for p in directory.rglob("*"):
        if p.is_file():
            try:
                total += p.stat().st_size
            except OSError:
                pass
    return total


def _dedup_sha256(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    seen: set[str] = set()
    kept: List[Dict[str, Any]] = []
    for r in rows:
        key = hashlib.sha256(json.dumps(r, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()
        if key not in seen:
            seen.add(key)
            kept.append(r)
    return kept


def _extract_numeric_score(row: Dict[str, Any]) -> Optional[float]:
    """Dynamically find score field in DeepSeek-R1 distill dataset rows."""
    for key in ("score", "rating", "quality_score", "r1_score"):
        if key in row and row[key] is not None:
            try:
                return float(row[key])
            except (TypeError, ValueError):
                m = re.search(r"(\d+(?:\.\d+)?)", str(row[key]))
                if m:
                    return float(m.group(1))
    # Nested metadata fallback
    for key in ("meta", "metadata"):
        meta = row.get(key)
        if isinstance(meta, dict):
            nested = _extract_numeric_score(meta)
            if nested is not None:
                return nested
    return None


def _has_repetitive_ngram_loop(text: str, n: int = 12, max_repeat: int = 4) -> bool:
    clean = re.sub(r"\s+", "", text)
    if len(clean) < n * max_repeat:
        return False
    counts: Dict[str, int] = {}
    for i in range(0, min(len(clean) - n, 6000), 4):
        gram = clean[i : i + n]
        c = counts.get(gram, 0) + 1
        if c >= max_repeat:
            return True
        counts[gram] = c
    return False


def _filter_row(row: Dict[str, Any], filter_mode: str) -> Tuple[bool, str]:
    if filter_mode == "r1_score_ge_8":
        sc = _extract_numeric_score(row)
        if sc is not None and sc < 8.0:
            return False, f"score={sc}<8"
        # Check non-empty content
        raw_txt = json.dumps(row, ensure_ascii=False)
        if len(raw_txt) < 40:
            return False, "too_short"
        return True, f"score={sc}" if sc is not None else "no_score_col_kept"

    if filter_mode == "qwen3_clean_think":
        combined = " ".join(str(v) for v in row.values() if isinstance(v, str))
        if not combined:
            combined = json.dumps(row, ensure_ascii=False)
        # Filter truncated thinking blocks
        if "<think>" in combined and "</think>" not in combined:
            return False, "truncated_think"
        if len(combined) > 24000:
            return False, "excessive_length"
        if _has_repetitive_ngram_loop(combined):
            return False, "looping_cot"
        return True, "ok"

    return True, "ok"


def _fetch_hf_rows(
    dataset_id: str,
    preferred_split: str,
    target_fetch: int,
    timeout: float = 12.0,
) -> Tuple[List[Dict[str, Any]], str]:
    """Streaming REST fetch from HF Datasets Server; optional `datasets` streaming fallback."""
    with httpx.Client(timeout=timeout, follow_redirects=True, headers=REQUEST_HEADERS) as client:
        sp_resp = client.get("https://datasets-server.huggingface.co/splits", params={"dataset": dataset_id})
        if sp_resp.status_code == 200:
            splits = sp_resp.json().get("splits") or []
            if splits:
                chosen = next((s for s in splits if s.get("split") == preferred_split), splits[0])
                cfg, spl = chosen["config"], chosen["split"]
                rows: List[Dict[str, Any]] = []
                offset = 0
                while len(rows) < target_fetch:
                    batch = min(100, target_fetch - len(rows))
                    rr = client.get(
                        "https://datasets-server.huggingface.co/rows",
                        params={"dataset": dataset_id, "config": cfg, "split": spl, "offset": offset, "length": batch},
                    )
                    if rr.status_code != 200:
                        break
                    chunk = rr.json().get("rows") or []
                    if not chunk:
                        break
                    for item in chunk:
                        if isinstance(item, dict) and isinstance(item.get("row"), dict):
                            rows.append(item["row"])
                    offset += len(chunk)
                    if len(chunk) < batch:
                        break
                if rows:
                    return rows[:target_fetch], f"hf-datasets-server ({cfg}/{spl})"

    # Optional Python `datasets` library streaming fallback (used on Kaggle full)
    if importlib.util.find_spec("datasets") is not None:
        try:
            from datasets import load_dataset  # type: ignore

            ds = load_dataset(dataset_id, split=preferred_split, streaming=True)
            rows = []
            for item in ds:
                rows.append(dict(item))
                if len(rows) >= target_fetch:
                    break
            if rows:
                return rows, f"hf-datasets-streaming ({os.environ.get('HF_ENDPOINT', 'hf')})"
        except Exception:
            pass

    return [], "unavailable"


def _probe_mirror(dataset_id: str, timeout: float = 6.0) -> Tuple[bool, str]:
    mirror = os.environ.get("HF_ENDPOINT", "https://hf-mirror.com").rstrip("/")
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True, headers=REQUEST_HEADERS) as client:
            r = client.get(f"{mirror}/api/datasets/{dataset_id}")
            if r.status_code == 200:
                return True, f"hf-mirror-reachable ({mirror})"
    except Exception:
        pass
    return False, "mirror-unreachable"


def _write_jsonl(path: Path, rows: List[Dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def _safe_slug(source_id: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]+", "__", source_id)


def _ingest_source2_teacher_hook() -> Dict[str, Any]:
    path = DATA_DIR / "multi_teacher_distilled.jsonl"
    if not path.is_file():
        return {"count": 0, "status": "awaiting_stage2_multi_teacher_distiller"}
    rows = [json.loads(ln) for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip()]
    return {"count": len(rows), "status": "loaded"}


def _ingest_source6_local_or_kaggle() -> Dict[str, Any]:
    kaggle_input = Path("/kaggle/input")
    if kaggle_input.is_dir():
        files = [str(p) for p in kaggle_input.rglob("*") if p.is_file() and p.suffix in {".jsonl", ".json", ".csv", ".md"}]
        return {
            "source_id": "kaggle_input_mounted",
            "license": "private-local",
            "channel": "kaggle-input-native",
            "bucket": "private_rag",
            "sampled_count": len(files),
            "kept_count": len(files),
            "purpose": "Kaggle 原生零流量挂载（私密书库切片/行为卡/公开数据）",
        }
    chunks_path = _WS / "business_ai" / "data" / "harvested" / "contextual_chunks.jsonl"
    skills_path = _WS / "business_ai" / "data" / "harvested" / "skills_corpus.jsonl"
    n_chunks = sum(1 for ln in chunks_path.open("r", encoding="utf-8") if ln.strip()) if chunks_path.is_file() else 0
    n_skills = sum(1 for ln in skills_path.open("r", encoding="utf-8") if ln.strip()) if skills_path.is_file() else 0
    return {
        "source_id": "local_private_treasury_readonly_hook",
        "license": "private-local",
        "channel": "local-readonly-metadata-only",
        "bucket": "private_rag",
        "sampled_count": n_chunks + n_skills,
        "kept_count": n_chunks + n_skills,
        "purpose": "本地 42 本书库切片与元认知行为卡只读挂载计数（原文不外泄）",
    }


def harvest_all(
    mode: str = "local_sample",
    limit: int = 10,
    include_web: bool = False,
    only_ids: Optional[List[str]] = None,
) -> Dict[str, Any]:
    RAW_OUT_DIR.mkdir(parents=True, exist_ok=True)
    EVAL_ISOLATED_DIR.mkdir(parents=True, exist_ok=True)

    eff_limit = min(max(1, limit), 50) if mode == "local_sample" else max(1, limit)
    results: List[Dict[str, Any]] = []
    provenance_entries: List[Dict[str, Any]] = []
    schema_notes: Dict[str, Any] = {}

    for spec in SOURCE_SPECS:
        sid = spec["source_id"]
        if only_ids and sid not in only_ids:
            continue
        if mode == "local_sample" and dir_size_bytes(DATA_DIR) >= LOCAL_MAX_CACHE_BYTES:
            results.append({"source_id": sid, "status": "stopped_local_disk_cap"})
            break

        dataset_id = spec.get("dataset_id", sid)
        filter_mode = spec.get("filter_mode", "basic")
        # Over-fetch for score/quality filters so we get real filtered examples
        over_fetch = min(eff_limit * 4, 100) if filter_mode in {"r1_score_ge_8", "qwen3_clean_think"} else eff_limit
        if mode == "kaggle_full" and filter_mode in {"r1_score_ge_8", "qwen3_clean_think"}:
            over_fetch = min(eff_limit * 3, 20000)

        raw_rows, channel = _fetch_hf_rows(dataset_id, spec["split"], over_fetch)
        filtered_out: Dict[str, int] = {}
        passed_rows: List[Dict[str, Any]] = []

        if raw_rows:
            if filter_mode in {"r1_score_ge_8", "qwen3_clean_think"}:
                first_keys = sorted(list(raw_rows[0].keys()))
                schema_notes[sid] = {
                    "keys": first_keys,
                    "sample_score": _extract_numeric_score(raw_rows[0]) if filter_mode == "r1_score_ge_8" else None,
                }
            for r in raw_rows:
                ok, reason = _filter_row(r, filter_mode)
                if ok:
                    passed_rows.append(
                        {
                            "source": sid,
                            "category": spec["category"],
                            "bucket": spec["bucket"],
                            "use_thinking": bool(spec["use_thinking"]),
                            "row": r,
                        }
                    )
                    if len(passed_rows) >= eff_limit:
                        break
                else:
                    filtered_out[reason] = filtered_out.get(reason, 0) + 1
        else:
            ok_mirror, mirror_msg = _probe_mirror(dataset_id)
            channel = mirror_msg if ok_mirror else f"fallback-unreachable ({spec.get('mirror_id', sid)})"

        deduped = _dedup_sha256(passed_rows)
        target_dir = EVAL_ISOLATED_DIR if spec["bucket"] == "eval_isolated" else RAW_OUT_DIR
        out_file = target_dir / f"{_safe_slug(sid)}.jsonl"
        _write_jsonl(out_file, deduped)

        results.append(
            {
                "source_id": sid,
                "bucket": spec["bucket"],
                "use_thinking": bool(spec["use_thinking"]),
                "channel": channel,
                "sampled": len(raw_rows),
                "kept": len(deduped),
                "filtered_out": filtered_out,
                "output": str(out_file.relative_to(_WS)),
            }
        )
        provenance_entries.append(
            {
                "source_id": sid,
                "url": spec["url"],
                "license": spec["license"],
                "channel": channel,
                "bucket": spec["bucket"],
                "sampled_count": len(raw_rows),
                "kept_count": len(deduped),
                "purpose": spec["purpose"],
            }
        )

    # Source 2 hook
    s2 = _ingest_source2_teacher_hook()
    # Source 6 native mount / local metadata-only count
    s6 = _ingest_source6_local_or_kaggle()
    provenance_entries.append(s6)

    # Source 5 optional invoke
    if include_web:
        import importlib

        ext = importlib.import_module("business_ai.kaggle_distill_factory.02_open_web_knowledge_extractor")
        ch_a = ext.fetch_channel_a_knowledge(limit_per_source=min(eff_limit, 5))
        provenance_entries.extend(ch_a["provenance"])

    md_path = upsert_records(provenance_entries)
    total_mb = round(dir_size_bytes(DATA_DIR) / (1024 * 1024), 2)
    return {
        "mode": mode,
        "limit": eff_limit,
        "hf_endpoint": os.environ.get("HF_ENDPOINT"),
        "data_dir_mb": total_mb,
        "source2_hook": s2,
        "source6_mount": s6,
        "schema_notes": schema_notes,
        "provenance_md": str(md_path),
        "sources_count": len(results),
        "total_real_kept": sum(r["kept"] for r in results),
        "results": results,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="LeoBiz Kaggle Distill Factory — 8-Source Unified Harvester")
    parser.add_argument("--mode", choices=["local_sample", "kaggle_full"], default="local_sample")
    parser.add_argument("--limit", type=int, default=10)
    parser.add_argument("--include-web", action="store_true", help="Also run Source 5 Channel A extractor")
    parser.add_argument("--only", action="append", default=[], help="Optional specific source_id(s)")
    args = parser.parse_args()

    summary = harvest_all(
        mode=args.mode,
        limit=args.limit,
        include_web=args.include_web,
        only_ids=args.only or None,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
