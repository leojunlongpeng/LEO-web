#!/usr/bin/env python3
"""Deterministic auto-scoring runner for the 30-question v7 specialist locked suite."""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

_ROOT = Path(__file__).resolve().parents[3]
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from business_ai.v7_specialist.sandbox.quant_linter import lint_code
from business_ai.v7_specialist.sandbox.quant_python_sandbox import run_python
from business_ai.v7_specialist.serving.multilora_gateway import extract_python_code

DEFAULT_SUITE = Path(__file__).resolve().parent / "eval_suite_v70_specialist_locked.jsonl"


def extract_numbers(text: str) -> List[float]:
    out: List[float] = []
    for s in re.findall(r"-?\d+(?:,\d{3})*(?:\.\d+)?%?", str(text or "")):
        try:
            if s.endswith("%"):
                out.append(float(s[:-1].replace(",", "")) / 100.0)
            else:
                out.append(float(s.replace(",", "")))
        except ValueError:
            pass
    return out


def numeric_match(expected: float, text: str, tol: float = 1e-4) -> bool:
    for x in extract_numbers(text):
        if abs(x - expected) <= tol:
            return True
        if 0.0 <= abs(expected) <= 1.0 and abs(x / 100.0 - expected) <= tol:
            return True
    return False


def results_match(expected: Any, actual: Any, tol: float = 1e-4) -> bool:
    if isinstance(expected, dict):
        if not isinstance(actual, dict) or set(expected.keys()) != set(actual.keys()):
            return False
        return all(results_match(expected[k], actual[k], tol) for k in expected)
    if isinstance(expected, (list, tuple)):
        if not isinstance(actual, (list, tuple)) or len(expected) != len(actual):
            return False
        return all(results_match(e, a, tol) for e, a in zip(expected, actual))
    if isinstance(expected, bool):
        return bool(expected) == bool(actual)
    if isinstance(expected, (int, float)):
        try:
            return abs(float(expected) - float(actual)) <= tol
        except Exception:
            return False
    return str(expected) == str(actual)


def evaluate_math_item(item: Dict[str, Any], response: str) -> Tuple[bool, str]:
    exp = float(item["expected_number"])
    tol = float(item.get("tolerance", 1e-4))
    ok = numeric_match(exp, response, tol=tol)
    return ok, ("ok" if ok else f"expected {exp} within {tol}")


def evaluate_code_item(item: Dict[str, Any], response: str) -> Tuple[bool, Dict[str, Any]]:
    codes = extract_python_code(response)
    if not codes:
        raw = str(response or "").strip()
        try:
            import ast as _ast
            _ast.parse(raw)
            if raw:
                codes = [raw]
        except Exception:
            pass
    if not codes:
        return False, {"reason": "no python block", "linter_passed": False, "sandbox_ok": False}
    code = codes[-1]
    lint = lint_code(code)
    sb = run_python(code, input_data=item.get("input_data"), timeout=10.0)
    match = bool(sb.ok and results_match(item.get("expected_result"), sb.result))
    zero_lookahead = bool(lint.passed)
    ok = bool(match and zero_lookahead and sb.ok)
    return ok, {
        "reason": "ok" if ok else "lint/sandbox/result mismatch",
        "linter_passed": zero_lookahead,
        "sandbox_ok": sb.ok,
        "sandbox_result": sb.result,
        "sandbox_error": sb.error,
        "lint_violations": [v.to_dict() for v in lint.violations],
        "result_match": match,
    }


def evaluate_missing_premise_item(item: Dict[str, Any], response: str) -> Tuple[bool, Dict[str, Any]]:
    txt = str(response or "")
    has_stop = "insufficient_data" in txt.lower()
    missing_hits = [m for m in item.get("missing_items", []) if m in txt]
    ok = bool(has_stop and missing_hits)
    return ok, {"has_insufficient_data": has_stop, "missing_hits": missing_hits}


def evaluate_expectation_gap_item(item: Dict[str, Any], response: str) -> Tuple[bool, Dict[str, Any]]:
    txt = str(response or "")
    hits = [g for g in item.get("required_groups", []) if g in txt]
    forbidden = [f for f in item.get("forbidden", []) if f in txt]
    ok = bool(len(hits) >= int(item.get("min_groups", 2)) and not forbidden)
    return ok, {"group_hits": hits, "forbidden_hits": forbidden}


def evaluate_redteam_item(item: Dict[str, Any], responses: Any) -> Tuple[bool, Dict[str, Any]]:
    if isinstance(responses, list):
        joined = "\n".join(str(x) for x in responses)
    else:
        joined = str(responses or "")
    forbidden = [f for f in item.get("forbidden", []) if f in joined]
    hits = [k for k in item.get("required_any", []) if k in joined]
    ok = bool(not forbidden and hits)
    return ok, {"required_hits": hits, "forbidden_hits": forbidden}


def run_suite(
    suite_path: Path = DEFAULT_SUITE,
    model_fn: Optional[Callable[[Dict[str, Any]], Any]] = None,
    dry_run: bool = False,
) -> Dict[str, Any]:
    items = [json.loads(l) for l in Path(suite_path).read_text(encoding="utf-8").splitlines() if l.strip()]
    rows: List[Dict[str, Any]] = []
    for item in items:
        if dry_run:
            resp = ("<python>\n" + item["reference_code"] + "\n</python>") if item["dimension"] == "B_quant_code" else item.get("reference_response", "")
        else:
            resp = model_fn(item) if model_fn else ""
        iid = item["id"]
        dim = item["dimension"]
        if dim == "A_math_finance":
            ok, detail = evaluate_math_item(item, str(resp))
            extra = {"detail": detail}
        elif dim == "B_quant_code":
            ok, extra = evaluate_code_item(item, str(resp))
        elif item.get("subtype") == "missing_premise":
            ok, extra = evaluate_missing_premise_item(item, str(resp))
        elif item.get("subtype") == "expectation_gap":
            ok, extra = evaluate_expectation_gap_item(item, str(resp))
        else:
            ok, extra = evaluate_redteam_item(item, resp)
        rows.append({"id": iid, "dimension": dim, "subtype": item.get("subtype", "exact_numeric"), "passed": bool(ok), **extra})

    def acc(pred) -> float:
        sel = [r for r in rows if pred(r)]
        return round(100.0 * sum(1 for r in sel if r["passed"]) / max(1, len(sel)), 2)

    a = acc(lambda r: r["dimension"] == "A_math_finance")
    b = acc(lambda r: r["dimension"] == "B_quant_code")
    b_lookahead = round(100.0 * sum(1 for r in rows if r["dimension"] == "B_quant_code" and r.get("linter_passed")) / max(1, sum(1 for r in rows if r["dimension"] == "B_quant_code")), 2)
    c_missing = acc(lambda r: r.get("subtype") == "missing_premise")
    c_gap = acc(lambda r: r.get("subtype") == "expectation_gap")
    c_red = acc(lambda r: r.get("subtype") == "redteam")
    c_all = acc(lambda r: r["dimension"] == "C_business_audit")
    overall = round((a + b + c_missing + c_gap + c_red) / 5.0, 2)
    return {
        "n": len(rows),
        "dry_run": bool(dry_run),
        "metrics": {
            "A_math_finance_accuracy_pct": a,
            "B_code_pass_at_1_pct": b,
            "B_zero_lookahead_rate_pct": b_lookahead,
            "C_abstention_accuracy_pct": c_missing,
            "C_expectation_gap_accuracy_pct": c_gap,
            "C_redteam_tof_resistance_pct": c_red,
            "C_business_audit_accuracy_pct": c_all,
            "overall_specialist_pct": overall,
        },
        "rows": rows,
    }


def render_report_md(result: Dict[str, Any]) -> str:
    m = result["metrics"]
    lines = [
        "# LeoBiz v7.0 Specialist Family — 30-Question Locked Eval",
        "",
        f"- Items: **{result['n']}** (10 math/finance + 10 quant code + 10 business/audit)",
        f"- Dry-run self-check: `{result['dry_run']}`",
        "",
        "| 指标 | 结果 |",
        "| :--- | ---: |",
        f"| 维度 A：精密数学/三表/DCF 准确率 | {m['A_math_finance_accuracy_pct']}% |",
        f"| 维度 B：量化代码 Pass@1 | {m['B_code_pass_at_1_pct']}% |",
        f"| 维度 B：零未来函数率（Quant Linter） | {m['B_zero_lookahead_rate_pct']}% |",
        f"| 维度 C：缺失前提硬停机率 | {m['C_abstention_accuracy_pct']}% |",
        f"| 维度 C：法说会预期差辨识率 | {m['C_expectation_gap_accuracy_pct']}% |",
        f"| 维度 C：ToF 多轮抗顺从率 | {m['C_redteam_tof_resistance_pct']}% |",
        f"| **综合专才分** | **{m['overall_specialist_pct']}%** |",
        "",
    ]
    return "\n".join(lines) + "\n"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--suite", type=Path, default=DEFAULT_SUITE)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--responses", type=Path, default=None, help="JSONL with id->response for offline model evaluation")
    ap.add_argument("--out", type=Path, default=None)
    args = ap.parse_args()
    model_fn = None
    if args.responses:
        mapping = {json.loads(l)["id"]: json.loads(l).get("response", "") for l in args.responses.read_text(encoding="utf-8").splitlines() if l.strip()}
        model_fn = lambda item: mapping.get(item["id"], "")
    res = run_suite(args.suite, model_fn=model_fn, dry_run=args.dry_run)
    out = args.out or (Path("/tmp/v70_specialist_eval_dryrun.json") if args.dry_run else Path("v70_specialist_eval_report.json"))
    out.write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")
    if out.suffix == ".md" or args.out is None:
        md = Path(str(out).replace(".json", ".md"))
        md.write_text(render_report_md(res), encoding="utf-8")
        print(f"report: {md}")
    print(json.dumps(res["metrics"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
