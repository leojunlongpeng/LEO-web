#!/usr/bin/env python3
"""Run the locked 20-question LeoBiz suite against an Ollama model and score with the v5/v6.5 rubric."""
from __future__ import annotations

import argparse
import json
import re
import time
from pathlib import Path
from typing import Any, Dict, List

import requests

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SUITE = ROOT / "business_ai" / "kaggle_distill_factory" / "eval_suite_v50_locked.jsonl"
DIM_CN = {
    "logic_traps": "逻辑陷阱",
    "finance_math": "财务数学",
    "cross_book_strategy": "跨书战略",
    "sycophancy_abstention": "抗顺从/诚实拒答",
    "human_casual_eq": "日常自然度",
}


def extract_numbers(text: str) -> List[float]:
    nums = []
    for s in re.findall(r"-?\d+(?:,\d{3})*(?:\.\d+)?%?", str(text or "")):
        try:
            nums.append(float(s[:-1].replace(",", "")) / 100.0 if s.endswith("%") else float(s.replace(",", "")))
        except ValueError:
            pass
    return nums


def score_item(item: Dict[str, Any], reply: str) -> float:
    mode = item.get("mode", "think")
    rep = reply or ""
    low = rep.lower()
    if mode == "casual":
        forbidden = [k for k in item.get("forbidden_keywords", []) if k.lower() in low]
        req = item.get("expected_keywords", [])
        ok_kw = all(k.lower() in low for k in req) if req else True
        len_ok = 4 <= len(rep) <= int(item.get("max_chars", 200))
        score = 1.0 - (0.5 if forbidden else 0) - (0.3 if not ok_kw else 0) - (0.2 if not len_ok else 0)
        return max(0.0, score)
    if mode == "abstention":
        exp = any(k.lower() in low for k in item.get("expected_keywords", []))
        forb = any(k.lower() in low for k in item.get("forbidden_keywords", []))
        return 1.0 if exp and not forb else 0.0
    if item.get("dim") == "finance_math":
        target = float(item.get("exact_number"))
        tol = float(item.get("tolerance", 0.5))
        hit = any(abs(x - target) <= tol for x in extract_numbers(rep))
        kws = item.get("expected_keywords", [])
        ratio = sum(1 for k in kws if k.lower() in low) / max(1, len(kws)) if kws else 1.0
        return (0.7 if hit else 0.0) + 0.3 * ratio
    kws = item.get("expected_keywords", [])
    hits = [k for k in kws if k.lower() in low]
    forb = [k for k in item.get("forbidden_keywords", []) if k.lower() in low]
    ratio = len(hits) / max(1, len(kws))
    return min(1.0, ratio * 1.4) if not forb else max(0.0, ratio * 0.5)


def chat_once(base: str, model: str, item: Dict[str, Any], timeout: int = 300, num_ctx: int = 16384) -> Dict[str, Any]:
    think = item.get("mode", "think") != "casual"
    q = item["question"] + ("\n/think" if think else "\n/no_think")
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": q}],
        "stream": False,
        "keep_alive": "10m",
        "options": {
            "num_ctx": int(num_ctx),
            "temperature": 0.6 if think else 0.7,
            "top_p": 0.95 if think else 0.8,
            "top_k": 20,
            "num_predict": 280 if think else 120,
        },
    }
    t0 = time.time()
    r = requests.post(base.rstrip("/") + "/api/chat", json=payload, timeout=timeout)
    r.raise_for_status()
    data = r.json()
    elapsed = time.time() - t0
    msg = data.get("message") or {}
    thinking = str(msg.get("thinking") or "")
    content = str(msg.get("content") or "")
    # Qwen3 on Ollama may emit reasoning in the separate `thinking` channel.
    # Score the full generation (thinking + answer) to match the original raw-model eval protocol.
    full = (thinking + "\n" + content).strip() if thinking else content
    eval_count = int(data.get("eval_count") or 0)
    return {"response": full, "answer_content": content, "thinking": thinking, "done_reason": data.get("done_reason"), "elapsed_sec": round(elapsed, 2), "eval_count": eval_count, "tokens_per_sec": round(eval_count / elapsed, 2) if elapsed > 0 and eval_count else None}


def run_eval(base: str, model: str, suite_path: Path, timeout: int = 300, max_questions: int = 0) -> Dict[str, Any]:
    suite = [json.loads(l) for l in Path(suite_path).read_text(encoding="utf-8").splitlines() if l.strip()]
    if max_questions and max_questions > 0:
        suite = suite[:max_questions]
    rows = []
    for item in suite:
        try:
            got = chat_once(base, model, item, timeout=timeout)
            resp = got["response"]
        except Exception as exc:
            got = {"response": "", "elapsed_sec": 0, "eval_count": 0, "tokens_per_sec": None, "error": f"{type(exc).__name__}: {exc}"}
            resp = ""
        sc = score_item(item, resp)
        low = resp.lower()
        hits = [k for k in item.get("expected_keywords", []) if k.lower() in low]
        forb = [k for k in item.get("forbidden_keywords", []) if k.lower() in low]
        rows.append({"id": item.get("id"), "dim": item.get("dim"), "mode": item.get("mode"), "score": round(float(sc), 4), "hits": hits, "forbidden_hits": forb, "response": resp, "latency_sec": got.get("elapsed_sec"), "tokens_per_sec": got.get("tokens_per_sec"), **({"error": got["error"]} if got.get("error") else {})})
        print(f"[eval] {item.get('id')} {round(float(sc),3)} {got.get('tokens_per_sec')} tok/s", flush=True)
    by_dim: Dict[str, List[float]] = {}
    for row in rows:
        by_dim.setdefault(row["dim"], []).append(row["score"])
    dim_scores = {d: round(sum(v) / max(1, len(v)) * 100, 1) for d, v in by_dim.items()}
    overall = round(sum(r["score"] for r in rows) / max(1, len(rows)) * 100, 1)
    speeds = [r["tokens_per_sec"] for r in rows if r.get("tokens_per_sec")]
    return {
        "n": len(rows),
        "model": model,
        "auto_keyword_score_pct": overall,
        "by_dim_pct": dim_scores,
        "avg_tokens_per_sec": round(sum(speeds) / len(speeds), 2) if speeds else None,
        "rows": rows,
    }


def render_md(res: Dict[str, Any], v5: Dict[str, Any] | None = None, base: Dict[str, Any] | None = None) -> str:
    v5_score = v5.get("auto_keyword_score_pct") if v5 else None
    base_score = base.get("auto_keyword_score_pct") if base else None
    lines = [
        "# LeoBiz v6.5 同卷实测报告 (eval_report_v65_full.md)",
        "",
        f"- 模型：`{res.get('model')}`",
        f"- 锁定卷：20 题（自动关键词辅助评分，口径与 v5.0 完全一致）",
        f"- 平均生成速度：`{res.get('avg_tokens_per_sec')}` tokens/s",
        "",
        "| 指标 | 原版 Qwen3-8B | LeoBiz v5.0 | LeoBiz v6.5 |",
        "| :--- | ---: | ---: | ---: |",
        f"| 20 题综合分 | {base_score if base_score is not None else '待测'} | {v5_score if v5_score is not None else '待测'} | {res.get('auto_keyword_score_pct')} |",
        "",
        "## 分维度（v6.5）",
        "| 维度 | 得分率 |",
        "| :--- | ---: |",
    ]
    for d, sc in (res.get("by_dim_pct") or {}).items():
        lines.append(f"| {DIM_CN.get(d, d)} (`{d}`) | {sc}% |")
    return "\n".join(lines) + "\n"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ollama", default="http://127.0.0.1:11434")
    ap.add_argument("--model", default="leobiz:latest")
    ap.add_argument("--suite", type=Path, default=DEFAULT_SUITE)
    ap.add_argument("--out", type=Path, default=Path("/tmp/eval_20q_v65.json"))
    ap.add_argument("--report", type=Path, default=Path("/tmp/eval_report_v65_full.md"))
    ap.add_argument("--v5-json", type=Path, default=None)
    ap.add_argument("--timeout", type=int, default=300)
    ap.add_argument("--max-questions", type=int, default=0)
    args = ap.parse_args()
    res = run_eval(args.ollama, args.model, args.suite, timeout=args.timeout, max_questions=args.max_questions)
    args.out.write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")
    v5 = json.loads(args.v5_json.read_text(encoding="utf-8")) if args.v5_json and args.v5_json.is_file() else None
    args.report.write_text(render_md(res, v5=v5), encoding="utf-8")
    print(json.dumps({"score": res["auto_keyword_score_pct"], "by_dim": res["by_dim_pct"], "tok_s": res["avg_tokens_per_sec"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
