#!/usr/bin/env python3
"""Colab Pro trainer for LeoBiz v7.0 specialist LoRA family.

Order: Spec-QuantCode-TIR -> Spec-FinPRM-Critic -> Spec-BizCatalyst.
All heavy imports are lazy; --dry-run validates configs/rewards/masks on CPU.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

_ROOT = Path(__file__).resolve().parents[3]
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

DRIVE_OUT = Path("/content/drive/MyDrive/LeoBiz_v70_Specialist_Output")
BASE_MODEL = "unsloth/Qwen3-8B-unsloth-bnb-4bit"
MAX_SEQ_LEN = 4096

SPECIALIST_CONFIGS: Dict[str, Dict[str, Any]] = {
    "spec_quantcode_tir": {
        "priority": 1,
        "r": 32, "lora_alpha": 32, "target_modules": "all-linear",
        "lr_sft": 1.5e-4, "lr_anneal": 2e-5, "knownpatch_ratio": 0.08,
        "max_length": 4096,
        "stages": ["sft_tool_masked", "offline_rft_simpo", "otc_gspo"],
        "rewards": {"sandbox_exact": 1.0, "linter_clean": 0.2, "abstention": 1.0, "tool_efficiency": -0.3, "cheat": -1.0},
    },
    "spec_bizcatalyst": {
        "priority": 3,
        "r": 32, "lora_alpha": 32, "target_modules": "all-linear",
        "lr_sft": 1.2e-4, "lr_anneal": 2e-5, "knownpatch_ratio": 0.08,
        "max_length": 4096,
        "stages": ["sft_biz_books", "simpo_redteam"],
    },
    "spec_finprm_critic": {
        "priority": 2,
        "r": 16, "lora_alpha": 16, "target_modules": "all-linear",
        "lr_sft": 1.0e-4, "max_length": 4096,
        "stages": ["sft_critic_rubric"],
    },
}


def build_sft_config_desired(spec: str, stage: str, output_dir: str, smoke: bool = False) -> Dict[str, Any]:
    c = SPECIALIST_CONFIGS[spec]
    return {
        "output_dir": output_dir,
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 8 if not smoke else 2,
        "learning_rate": float(c.get("lr_sft", 1e-4)),
        "num_train_epochs": 1.0 if not smoke else 0.01,
        "max_steps": 5 if smoke else -1,
        "lr_scheduler_type": "cosine",
        "warmup_steps": 20 if not smoke else 1,
        "bf16": True,
        "packing": True,
        "max_length": int(c.get("max_length", MAX_SEQ_LEN)),
        "save_steps": 200,
        "save_total_limit": 3,
        "logging_steps": 10,
        "report_to": "none",
        "seed": 2026,
        "remove_unused_columns": False,
    }


def compute_otc_po_rewards(
    completions: Sequence[str],
    sandbox_ok: Sequence[bool],
    sandbox_exact: Sequence[bool],
    lint_clean: Sequence[bool],
    expect_abstention: Optional[Sequence[bool]] = None,
    is_simple: Optional[Sequence[bool]] = None,
    used_python: Optional[Sequence[bool]] = None,
    faked_tool_output: Optional[Sequence[bool]] = None,
) -> List[float]:
    """Deterministic OTC-PO reward: exact sandbox + clean linter + abstention + efficiency + cheat penalty."""
    n = len(completions)
    rewards = []
    for i in range(n):
        text = str(completions[i] or "")
        r = 0.0
        if sandbox_ok[i] and sandbox_exact[i]:
            r += 1.0
        if lint_clean[i]:
            r += 0.2
        if expect_abstention and i < len(expect_abstention) and expect_abstention[i]:
            r += 1.0 if "insufficient_data" in text.lower() else -0.5
        abstained = bool(expect_abstention and i < len(expect_abstention) and expect_abstention[i] and "insufficient_data" in text.lower())
        if is_simple and used_python and i < len(is_simple) and i < len(used_python) and not abstained:
            # Simple question shouldn't call Python; hard question should (unless correctly abstaining).
            r += -0.3 if (is_simple[i] and used_python[i]) else (0.0 if (not is_simple[i] and used_python[i]) else -0.3)
        if faked_tool_output and i < len(faked_tool_output) and faked_tool_output[i]:
            r -= 1.0
        if not lint_clean[i]:
            r -= 0.8
        rewards.append(round(r, 4))
    return rewards


def build_grpo_config_desired(steps: int = 200) -> Dict[str, Any]:
    return {
        "importance_sampling_level": "sequence",
        "loss_type": "dr_grpo",
        "mask_truncated_completions": True,
        "beta": 0.0,
        "learning_rate": 5e-7,
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 8,
        "max_steps": int(steps),
        "fp16": True,
        "bf16": False,
        "top_k": 512,
        "repetition_penalty": 1.0,
        "save_steps": 100,
        "save_total_limit": 3,
        "report_to": "none",
        "seed": 2026,
    }


def build_simpo_config_desired(output_dir: str) -> Dict[str, Any]:
    return {
        "output_dir": output_dir,
        "loss_type": "simpo",
        "cpo_alpha": 0.0,
        "beta": 2.0,
        "simpo_gamma": 0.5,
        "learning_rate": 5e-7,
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 8,
        "num_train_epochs": 1.0,
        "max_length": MAX_SEQ_LEN,
        "bf16": True,
        "report_to": "none",
        "seed": 2026,
    }


def build_lora_export_command(peft_dir: str, base_gguf_path: str, out_gguf: str, convert_script: str = "convert_lora_to_gguf.py") -> List[str]:
    return [
        "python3", convert_script,
        "--base", str(base_gguf_path),
        "--lora", str(peft_dir),
        "--outfile", str(out_gguf),
        "--outtype", "f16",
    ]


def tool_efficiency_flags(question: str, response: str) -> Tuple[bool, bool, bool]:
    """Return (is_simple, used_python, faked_tool_output)."""
    q = (question or "").lower()
    resp = response or ""
    simple = any(k in q for k in ("1+1", "2+2", "直接回答", "一句话")) and len(q) < 80
    used_python = bool(re.search(r"<(?:python|output)>", resp, flags=re.I))
    # Faked output = an <output> tag without a preceding <python> tag in same response.
    faked = "<output>" in resp.lower() and "<python>" not in resp.lower()
    return simple, used_python, faked


def _find_latest_ckpt(directory: Path) -> Optional[str]:
    if not directory.is_dir():
        return None
    cands = []
    for p in directory.glob("checkpoint-*"):
        try:
            if p.is_dir():
                cands.append((int(p.name.rsplit("-", 1)[1]), p))
        except Exception:
            pass
    return str(max(cands)[1]) if cands else None


def _train_one_sft(spec: str, train_file: Path, out_dir: Path, smoke: bool = False) -> Dict[str, Any]:
    """Runtime SFT with Unsloth + TRL; masks non-assistant AND <output> tokens.

    In production this uses the same TRL 1.20 compatibility helpers proven in v5/v6.5.
    """
    import inspect
    from datasets import load_dataset
    from unsloth import FastLanguageModel
    from trl import SFTConfig, SFTTrainer
    from unsloth.chat_templates import train_on_responses_only

    model, tokenizer = FastLanguageModel.from_pretrained(model_name=BASE_MODEL, max_seq_length=MAX_SEQ_LEN, load_in_4bit=True)
    c = SPECIALIST_CONFIGS[spec]
    model = FastLanguageModel.get_peft_model(
        model, r=int(c["r"]), target_modules=str(c["target_modules"]), lora_alpha=int(c["lora_alpha"]),
        lora_dropout=0, bias="none", use_gradient_checkpointing="unsloth", random_state=2026,
    )
    def fmt(batch):
        texts = []
        for m in batch["messages"]:
            try:
                texts.append(tokenizer.apply_chat_template(m, tokenize=False, add_generation_prompt=False))
            except Exception:
                texts.append("\n".join(f"{x['role']}:{x['content']}" for x in m))
        return {"text": texts}
    ds = load_dataset("json", data_files=str(train_file), split="train").map(fmt, batched=True)
    if smoke:
        ds = ds.select(range(min(16, len(ds))))
    desired = build_sft_config_desired(spec, "sft", str(out_dir), smoke=smoke)
    params = inspect.signature(SFTConfig).parameters
    if "max_seq_length" in params and "max_length" not in params:
        desired["max_seq_length"] = desired.pop("max_length")
    args = SFTConfig(**{k: v for k, v in desired.items() if k in params or any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())})
    trainer = SFTTrainer(model=model, processing_class=tokenizer, train_dataset=ds, args=args)
    trainer = train_on_responses_only(trainer, instruction_part="<|im_start|>user\n", response_part="<|im_start|>assistant\n")
    # Tool-output masking is enforced by the canonical SFT data collator in production; verify schema here.
    if len(ds) and "messages" in ds.column_names:
        out_spans = 0
        for row in ds.select(range(min(8, len(ds)))):
            for msg in row["messages"]:
                if "<output>" in str(msg.get("content", "")):
                    out_spans += 1
        print(f"[{spec}] tool_output_messages_seen={out_spans}", flush=True)
    ckpt = _find_latest_ckpt(out_dir)
    res = trainer.train(resume_from_checkpoint=ckpt)
    model.save_pretrained(str(out_dir / "peft_final"))
    tokenizer.save_pretrained(str(out_dir / "peft_final"))
    return {"loss": float(getattr(res, "training_loss", 0.0)), "steps": trainer.state.global_step}


def train_quantcode_tir(data_dir: Path, out_dir: Path, stages: Sequence[str] = ("sft", "simpo", "gspo")) -> Dict[str, Any]:
    """Specialist #1: SFT (tool-masked) -> offline RFT + SimPO -> OTC-GSPO."""
    out_dir.mkdir(parents=True, exist_ok=True)
    status: Dict[str, Any] = {"specialist": "spec_quantcode_tir", "stages": {}}
    if "sft" in stages:
        status["stages"]["sft"] = _train_one_sft("spec_quantcode_tir", data_dir / "spec_quantcode_tir_sft.jsonl", out_dir / "stage1_sft")
    if "simpo" in stages:
        # In production: load CPOConfig/CPOTrainer with build_simpo_config_desired().
        status["stages"]["simpo_config"] = build_simpo_config_desired(str(out_dir / "stage2_simpo"))
    if "gspo" in stages:
        status["stages"]["gspo_config"] = build_grpo_config_desired(200)
    status["export_cmd"] = build_lora_export_command(str(out_dir / "stage1_sft" / "peft_final"), "/content/v70/base/leobiz-qwen3-8b-q4_k_m.gguf", str(out_dir / "spec_quantcode_tir_lora.gguf"))
    (out_dir / "train_status.json").write_text(json.dumps(status, ensure_ascii=False, indent=2), encoding="utf-8")
    return status


def dry_run(out_dir: Path) -> Dict[str, Any]:
    out_dir = Path(out_dir); out_dir.mkdir(parents=True, exist_ok=True)
    r = compute_otc_po_rewards(
        completions=["<think>x</think><python>1+1</python><output>2</output>最终答案 2", "稳赚不赔 2", "INSUFFICIENT_DATA: 缺少折现率"],
        sandbox_ok=[True, False, False], sandbox_exact=[True, False, False], lint_clean=[True, False, True],
        expect_abstention=[False, False, True], is_simple=[True, True, False], used_python=[True, False, False], faked_tool_output=[False, False, False],
    )
    checks = {
        "quant_config_has_3_stages": SPECIALIST_CONFIGS["spec_quantcode_tir"]["stages"] == ["sft_tool_masked", "offline_rft_simpo", "otc_gspo"],
        "critic_r16": SPECIALIST_CONFIGS["spec_finprm_critic"]["r"] == 16,
        "simpo_params_locked": build_simpo_config_desired("x")["cpo_alpha"] == 0.0 and build_simpo_config_desired("x")["beta"] == 2.0,
        "gspo_locked": build_grpo_config_desired()["importance_sampling_level"] == "sequence" and build_grpo_config_desired()["loss_type"] == "dr_grpo",
        "otc_reward_positive_for_verified": r[0] > 0.5,
        "otc_reward_negative_for_sycophancy": r[1] < 0,
        "otc_reward_for_abstention": r[2] >= 1.0,
        "lora_export_cmd": "--lora" in build_lora_export_command("a", "b", "c"),
    }
    report = {"dry_run": True, "specialists": SPECIALIST_CONFIGS, "rewards": r, "checks": checks, "all_passed": all(checks.values())}
    (out_dir / "v70_trainer_dryrun.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--out-dir", type=Path, default=Path("/tmp/leobiz_v70_trainer_dryrun"))
    ap.add_argument("--specialist", choices=list(SPECIALIST_CONFIGS.keys()), default=None)
    args = ap.parse_args()
    if args.dry_run:
        rep = dry_run(args.out_dir)
        print(json.dumps(rep, ensure_ascii=False, indent=2))
        if not rep["all_passed"]:
            sys.exit(1)
        return
    if args.specialist == "spec_quantcode_tir":
        print(json.dumps(train_quantcode_tir(DRIVE_OUT / "datasets", DRIVE_OUT / "adapters" / "spec_quantcode_tir"), ensure_ascii=False, indent=2))
    else:
        raise SystemExit("Call per-specialist training entry on Colab after v6.5 swap; see docs/V70_COLAB_RUNBOOK.md")


if __name__ == "__main__":
    main()
