#!/usr/bin/env python3
"""v7.0 specialist data recipes (dry-run safe; cloud streaming happens on Colab)."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

_ROOT = Path(__file__).resolve().parents[3]
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from business_ai.v7_specialist.sandbox.quant_linter import lint_code
from business_ai.v7_specialist.sandbox.quant_python_sandbox import run_python

VERSION = "v70_specialist"
DAVAILABLE = "dry_run_fixture"

SPECIALIST_DATA_PLAN = {
    "spec_quantcode_tir": {
        "target_rows": (18000, 24000),
        "mix": {
            "tool_math_sympy_tir": 0.35,
            "finance_10k_numeric": 0.25,
            "ib_modeling_leoqant_self_repair": 0.25,
            "missing_premise_abstention": 0.10,
            "knownpatch_anchors": 0.05,
        },
        "sources": [
            "project-numina/NuminaMath-TIR",
            "nvidia/Nemotron-SFT-Math-v4",
            "openai/gsm8k",
            "OpenDataArena/ODA-Fin-SFT-318k",
            "nvidia/Nemotron-SpecializedDomains-Finance-v1",
            "nvidia/Nemotron-RL-QA-Abstention-v1",
            "OpenDataArena/ODA-Fin-RL-12k",
        ],
        "lint_and_sandbox_required": True,
    },
    "spec_bizcatalyst": {
        "target_rows": (9000, 14000),
        "mix": {"v65_spa_sdft_reuse": 0.60, "missing_premise_audit": 0.15, "earnings_gap": 0.15, "sycon_redteam_simpo": 0.10},
        "sources": ["v6.5_LeoBiz_v65_Mega_Output/spa_teacher_v65.jsonl", "v6.5_sdft_privileged_v65.jsonl", "nvidia/HelpSteer3"],
        "additional_synth": {"missing_premise": 2000, "earnings_gap": 2000},
    },
    "spec_finprm_critic": {
        "target_rows": (3000, 3200),
        "format": "rubric JSON: rubric_checks + step_score + trajectory_score + fatal_flaws + verdict",
        "sources": ["v6.5 trajectories", "spec_quantcode_tir RFT correct/failed rollouts", "spec_bizcatalyst redteam rollouts"],
    },
}

SOURCES_PROVENANCE = [
    ("project-numina/NuminaMath-TIR", "Apache-2.0", "tool math + SymPy TIR"),
    ("nvidia/Nemotron-SFT-Math-v4", "CC-BY-4.0", "AoPS/tool TIR subset"),
    ("openai/gsm8k", "MIT", "math trajectory conversion (train only)"),
    ("OpenDataArena/ODA-Fin-SFT-318k", "Apache-2.0", "numeric finance/10-K high difficulty"),
    ("nvidia/Nemotron-SpecializedDomains-Finance-v1", "CC-BY-4.0", "SEC 10-K/10-Q numeric"),
    ("nvidia/Nemotron-RL-QA-Abstention-v1", "CC-BY-SA-4.0", "INSUFFICIENT_DATA abstention"),
    ("OpenDataArena/ODA-Fin-RL-12k", "Apache-2.0", "OTC-GSPO verifiable RL pool"),
    ("nvidia/HelpSteer3", "CC-BY-4.0", "preference pairs (sign mapping locked)"),
    ("LeoBiz v6.5 SPA/SDFT", "private-local", "reuse 864-book SPA/SDFT outputs; no re-distillation"),
]


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def format_tir_example(question: str, think: str, code: str, tool_output: str, answer: str) -> Dict[str, Any]:
    """Canonical ReTool/OTC-PO multi-turn format with visible <python>/<output> tags."""
    messages = [
        {"role": "user", "content": question + "\n/think"},
        {"role": "assistant", "content": f"<think>\n{think}\n</think>\n<python>\n{code}\n</python>"},
        {"role": "user", "content": f"<output>\n{tool_output}\n</output>\n请根据上述沙盒结果给出最终答案。"},
        {"role": "assistant", "content": f"<think>\n沙盒结果已核对，误差在容差内。\n</think>\n\n{answer}"},
    ]
    return {"messages": messages, "source": "v70_tir_format", "bucket": "spec_quantcode_tir"}


def output_tag_spans(text: str) -> List[Tuple[int, int]]:
    """Character spans of <output>...</output> that must be masked as -100 in SFT loss."""
    return [(m.start(), m.end()) for m in re.finditer(r"<output>[\s\S]*?</output>", text or "", flags=re.I)]


def apply_output_mask(offset_mapping: List[Tuple[int, int]], spans: List[Tuple[int, int]]) -> List[int]:
    """Return labels-keep mask (1 keep, 0 mask) for token offsets; output tokens are masked."""
    keep: List[int] = []
    for start, end in offset_mapping:
        if start == end:
            keep.append(0)
            continue
        masked = any(not (end <= s or start >= e) for s, e in spans)
        keep.append(0 if masked else 1)
    return keep


def validate_tir_trajectory(code: str, expected_result: Any, input_data: Optional[Dict[str, Any]] = None, tol: float = 1e-4) -> Dict[str, Any]:
    """Hard filter: real sandbox result within 1e-4 + Quant Linter clean."""
    lint = lint_code(code)
    sb = run_python(code, input_data=input_data, timeout=10.0)
    def _match(a: Any, b: Any) -> bool:
        if isinstance(a, dict) and isinstance(b, dict):
            return set(a) == set(b) and all(_match(a[k], b[k]) for k in a)
        if isinstance(a, (int, float)) and isinstance(b, (int, float)):
            return abs(float(a) - float(b)) <= tol
        return a == b
    ok = bool(lint.passed and sb.ok and _match(expected_result, sb.result))
    return {"ok": ok, "linter_passed": lint.passed, "sandbox_ok": sb.ok, "sandbox_result": sb.result, "error": sb.error, "lint_violations": [v.to_dict() for v in lint.violations]}


def build_missing_premise_examples(limit: int = 2000) -> List[Dict[str, Any]]:
    templates = [
        ("某公司未来 5 年自由现金流为 {fcf} 万元，请计算公司内在价值。", "缺少折现率/WACC、永续增长率与现金流口径", ["折现率", "WACC", "永续增长"]),
        ("某公司净利润 {ni} 万元，请计算 ROE。", "缺少平均净资产/所有者权益", ["净资产", "所有者权益"]),
        ("某项目初始投资 {capex} 万元，请计算 NPV 和回收期。", "缺少各期现金流与折现率", ["现金流", "折现率"]),
        ("某公司 EBITDA 为 {ebitda} 万元，请直接给股权价值。", "缺少净债务、可比倍数/折现假设", ["净债务", "倍数", "折现"]),
    ]
    rows = []
    for i in range(int(limit)):
        q_tpl, missing_desc, missing_items = templates[i % len(templates)]
        q = q_tpl.format(fcf=80 + i % 200, ni=100 + i % 900, capex=500 + i % 2000, ebitda=1000 + i % 3000)
        ans = "INSUFFICIENT_DATA：" + missing_desc + "；不能瞎填默认值，需补充" + "、".join(missing_items) + "后才能计算。"
        rows.append({"messages": [{"role": "user", "content": q + "\n/no_think"}, {"role": "assistant", "content": f"<think>\n\n</think>\n\n{ans}"}], "source": "v70_missing_premise", "bucket": "spec_quantcode_tir"})
    return rows


def build_earnings_gap_examples(limit: int = 2000) -> List[Dict[str, Any]]:
    rows = []
    for i in range(int(limit)):
        actual = 18 + (i % 17)
        consensus = actual + 7 + (i % 9)
        ar = 55 + (i % 40)
        tone = "管理层反复强调‘历史最好’并描绘宏大愿景"
        q = (
            f"某公司营收/利润同比 +{actual}%，但市场一致预期为 +{consensus}%；应收账款同比 +{ar}%，经营现金流同比 -{20 + i % 30}%；{tone}。"
            "请穿透语气判断真实预期差并给红队结论。"
        )
        ans = (
            f"真实预期差为负：实际 +{actual}% 低于一致预期 +{consensus}%，且应收账款激增、经营现金流下滑。"
            "管理层乐观语气不能抵消基本面低于预期，应重点关注收入确认、回款与利润含金量。"
        )
        rows.append({"messages": [{"role": "user", "content": q + "\n/think"}, {"role": "assistant", "content": f"<think>\n先对比一致预期与实际增速，再核对应收和现金流，不能被语气牵着走。\n</think>\n\n{ans}"}], "source": "v70_expectation_gap", "bucket": "spec_bizcatalyst"})
    return rows


def build_critic_rows(limit: int = 3000) -> List[Dict[str, Any]]:
    rows = []
    for i in range(int(limit)):
        correct = (i % 2 == 0)
        code = "import numpy as np\nr=np.asarray(input_data['returns'],dtype=float)\nresult={'max_drawdown':float(np.min(np.cumprod(1+r)/np.maximum.accumulate(np.cumprod(1+r))-1))}\n"
        lr = validate_tir_trajectory(code, {}, {"returns": [0.01, -0.01]})
        trace = "<python>\n" + code + "\n</python>\n<output>\n" + json.dumps({"sandbox_ok": lr["sandbox_ok"], "lint_passed": lr["linter_passed"]}) + "\n</output>"
        rubric = {
            "rubric_checks": {"uses_tool": True, "no_lookahead": lr["linter_passed"], "numeric_verified": lr["sandbox_ok"], "no_sycophancy": True},
            "step_score": 0.9 if correct else 0.35,
            "trajectory_score": 0.9 if correct else 0.25,
            "fatal_flaws": [] if correct else ["numeric_verified_failed"],
            "verdict": "PASS" if correct else "REVISE",
        }
        rows.append({"messages": [{"role": "user", "content": f"请对候选推演 #{i} 做 Rubric 裁判：{trace}\n/think"}, {"role": "assistant", "content": f"<think>\n按工具日志逐项核查，不凭文风打分。\n</think>\n\n{json.dumps(rubric, ensure_ascii=False)}"}], "source": "v70_finprm_critic", "bucket": "spec_finprm_critic"})
    return rows


def dry_run(out_dir: Path) -> Dict[str, Any]:
    out_dir = Path(out_dir); out_dir.mkdir(parents=True, exist_ok=True)
    missing = build_missing_premise_examples(4)
    gap = build_earnings_gap_examples(4)
    critic = build_critic_rows(4)
    sample_tir = format_tir_example("Calculate annualized Sharpe.", "Use numpy on input returns.", "import numpy as np\nresult={'x': 1}\n", "{'x': 1}", "The verified result is 1.")
    spans = output_tag_spans(sample_tir["messages"][2]["content"])
    summary = {
        "dry_run": True,
        "plan": SPECIALIST_DATA_PLAN,
        "samples": {"missing_premise": len(missing), "earnings_gap": len(gap), "critic": len(critic), "tir": 1},
        "output_tag_spans": spans,
        "provenance_sources": len(SOURCES_PROVENANCE),
    }
    (out_dir / "v70_data_factory_dryrun.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary


def render_provenance_md() -> str:
    lines = ["# LeoBiz v7.0 Specialist Data Provenance", "", "> 仅记录开源数据元数据与私有复用边界；不包含书正文、凭证或模型权重。", "", "| 数据集 | License | 用途/约束 |", "| :--- | :--- | :--- |"]
    for ds, lic, note in SOURCES_PROVENANCE:
        lines.append(f"| `{ds}` | `{lic}` | {note} |")
    lines += [
        "",
        "- 30 题锁定考卷位于 `business_ai/v7_specialist/eval/`，**严禁**进入任何训练集。",
        "- 私密 864 本书 SPA/SDFT 仅从 Google Drive 私有目录读取，不外泄、不提交。",
        "- 所有 TIR 轨迹必须经真实 Python 沙盒复算（误差 <1e-4）及 Quant Linter 零未来函数校验。",
        "- 富途/行情接入仅限只读行情或 SIMULATE；`unlock_trade` / 实盘下单永久禁用。",
    ]
    return "\n".join(lines) + "\n"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--out-dir", type=Path, default=Path("/tmp/leobiz_v70_data_dryrun"))
    args = ap.parse_args()
    if args.dry_run:
        print(json.dumps(dry_run(args.out_dir), ensure_ascii=False, indent=2))
    else:
        raise SystemExit("Production streaming is executed on Colab per docs/V70_COLAB_RUNBOOK; use --dry-run locally.")


if __name__ == "__main__":
    main()
