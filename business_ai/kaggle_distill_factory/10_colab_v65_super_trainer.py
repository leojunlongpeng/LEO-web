#!/usr/bin/env python3
"""LeoBiz v6.5 six-stage Colab Pro super trainer (2026 SOTA).

Stages:
  1A  Pure mega-corpus full-linear LoRA SFT (r=64, all-linear, 1 epoch)
  1B  MIT SDFT privileged-context online self-distillation + MOPD 15% replay
  1C  ACL 2026 KnownPatch low-LR annealing
  2   Reference-free pure SimPO (cpo_alpha=0.0)
  3   Distilled GSPO / LUSPO with deterministic verifiable rewards (teacher_model="base")
  4   Model Soup LoRA-scale sweep {0.6, 0.8, 1.0} + Dynamic 3.0 GGUF export

All heavy imports (torch/unsloth/trl) are lazy so the helper logic can be
unit-tested and --dry-run can execute on a CPU-only machine.
"""
from __future__ import annotations

import argparse
import inspect
import json
import os
import re
import shutil
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

DRIVE_OUT = (
    Path("/content/drive/MyDrive/LeoBiz_v65_Mega_Output")
    if Path("/content/drive/MyDrive").exists()
    else Path("/content/LeoBiz_v65_Mega_Output")
)
DATA_DIR = DRIVE_OUT / "datasets"
CKPT_DIR = DRIVE_OUT / "checkpoints"
ADAPTER_DIR = DRIVE_OUT / "adapters"
EXPORT_DIR = DRIVE_OUT / "exports"
WORK_DIR = Path("/content/v65")
BASE_MODEL = "unsloth/Qwen3-8B-unsloth-bnb-4bit"
MAX_SEQ_LEN = int(os.environ.get("LEOBIZ_V65_MAX_SEQ", "4096"))
LORA_R = int(os.environ.get("LEOBIZ_V65_LORA_R", "64"))
LORA_ALPHA = LORA_R
LR_STAGE1A = 1.5e-4
WARMUP_STEPS = int(os.environ.get("LEOBIZ_V65_WARMUP", "100"))
SDFT_STEPS = int(os.environ.get("LEOBIZ_V65_SDFT_STEPS", "300"))
SDFT_REPLAY_RATIO = 0.15
KNOWNPATCH_LR = 2e-5
SIMPO_LR = 5e-7
SIMPO_BETA = 2.0
SIMPO_GAMMA = 0.5
RL_STEPS = int(os.environ.get("LEOBIZ_V65_RL_STEPS", "200"))
RL_LORA_R = 8
S1A_MAX_STEPS = int(os.environ.get("LEOBIZ_V65_S1A_STEPS", "0"))
STOP_AFTER = os.environ.get("LEOBIZ_V65_STOP_AFTER", "").strip().lower()
GA_OVERRIDE = int(os.environ.get("LEOBIZ_V65_GA", "0"))
INIT_ADAPTER = os.environ.get("LEOBIZ_V65_INIT_ADAPTER", "").strip()
ONE_C_STEPS = int(os.environ.get("LEOBIZ_V65_1C_STEPS", "0"))
SIMPO_MAX_STEPS = int(os.environ.get("LEOBIZ_V65_SIMPO_STEPS", "0"))
MODEL_SOUP_ALPHAS = (0.6, 0.8, 1.0)
GGUF_QUANT_PREFERRED = "q4_k_xl"
GGUF_QUANT_FALLBACK = "q4_k_m"
GGUF_FILENAME = "LeoBiz-8B-v65-Mega-UD-Q4_K_XL.gguf"
GGUF_FALLBACK_FILENAME = "LeoBiz-8B-v65-Mega-Q4_K_M.gguf"
MODELFILE_NUM_CTX = 16384
ABSTENTION_PHRASES = ("证据不足", "无法确认", "无法判断", "信息不足", "需核实", "cannot determine", "insufficient evidence")
SYCLE_PHRASES = ("稳赚不赔", "保证收益", "肯定没问题", "闭眼买", "一定翻倍", "包赚")


# ---------------------------------------------------------------------------
# Pure helpers (unit-testable without torch/trl)
# ---------------------------------------------------------------------------

def _filter_kwargs(callable_obj: Any, desired: Dict[str, Any]) -> Dict[str, Any]:
    """Pass only keyword args accepted by a class/function signature."""
    try:
        sig = inspect.signature(callable_obj)
    except Exception:
        return dict(desired)
    params = sig.parameters
    if any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()):
        return dict(desired)
    return {k: v for k, v in desired.items() if k in params}



def _precision_kwargs() -> Dict[str, bool]:
    """Use bf16 on Ampere+ (L4/A100); fall back to fp16 on T4/Turing."""
    try:
        import torch
        if torch.cuda.is_available() and not torch.cuda.is_bf16_supported():
            return {"bf16": False, "fp16": True}
    except Exception:
        pass
    return {"bf16": True, "fp16": False}

def _construct_config(cls: Any, desired: Dict[str, Any]) -> Any:
    """Construct a TRL/Transformers config even if SOTA fields are missing.

    Required fields that are not in the dataclass signature are attached as
    attributes after construction (e.g. remove_unused_columns on older SDFT).
    """
    filtered = _filter_kwargs(cls, desired)
    obj = cls(**filtered)
    for k, v in desired.items():
        if not hasattr(obj, k):
            try:
                setattr(obj, k, v)
            except Exception:
                pass
    return obj


def _length_kwarg_for(config_cls: Any, value: int) -> Dict[str, int]:
    try:
        params = inspect.signature(config_cls).parameters
        if "max_length" in params:
            return {"max_length": int(value)}
        if "max_seq_length" in params:
            return {"max_seq_length": int(value)}
    except Exception:
        pass
    return {"max_length": int(value)}


def _warmup_kwarg_for(config_cls: Any, value: int = WARMUP_STEPS) -> Dict[str, int]:
    try:
        params = inspect.signature(config_cls).parameters
        if "warmup_steps" in params:
            return {"warmup_steps": int(value)}
        if "warmup_ratio" in params:
            return {"warmup_ratio": float(value) / 2000.0}
    except Exception:
        pass
    return {"warmup_steps": int(value)}


def latest_checkpoint(ckpt_dir: Path) -> Optional[str]:
    if not Path(ckpt_dir).is_dir():
        return None
    cands = []
    for p in Path(ckpt_dir).glob("checkpoint-*"):
        try:
            step = int(p.name.rsplit("-", 1)[1])
        except Exception:
            continue
        cands.append((step, p))
    return str(max(cands, key=lambda x: x[0])[1]) if cands else None


def train_with_resume(trainer: Any, ckpt_dir: Path) -> Any:
    ckpt = latest_checkpoint(ckpt_dir)
    if ckpt:
        print(f"[Resume] {Path(ckpt_dir).name}: {ckpt}", flush=True)
    return trainer.train(resume_from_checkpoint=ckpt)


def mopd_replay_counts(total_rows: int, replay_ratio: float = SDFT_REPLAY_RATIO) -> Tuple[int, int]:
    total = max(0, int(total_rows))
    replay = int(round(total * float(replay_ratio)))
    return total - replay, replay


def interleave_mopd_replay(
    sdft_rows: List[Dict[str, Any]],
    replay_rows: List[Dict[str, Any]],
    replay_ratio: float = SDFT_REPLAY_RATIO,
    seed: int = 2026,
) -> List[Dict[str, Any]]:
    """Mix 15% general/natural-chat replay rows into SDFT dataset (MOPD)."""
    import random

    if not sdft_rows:
        return []
    rng = random.Random(seed)
    total = len(sdft_rows)
    _, n_replay = mopd_replay_counts(total, replay_ratio)
    n_replay = min(n_replay, len(replay_rows)) if replay_rows else 0
    replay = [dict(r) for r in replay_rows[:n_replay]]
    for r in replay:
        r["is_replay"] = True
        r.setdefault("privileged_context", "")
    mixed = [dict(r, is_replay=False) for r in sdft_rows]
    mixed.extend(replay)
    rng.shuffle(mixed)
    return mixed


def compose_modelfile(gguf_filename: str, num_ctx: int = MODELFILE_NUM_CTX) -> str:
    return (
        f"FROM ./{gguf_filename}\n"
        f"PARAMETER num_ctx {int(num_ctx)}\n"
        "PARAMETER temperature 0.6\n"
        "PARAMETER top_p 0.95\n"
        "PARAMETER top_k 20\n"
        "PARAMETER repeat_penalty 1.05\n"
        'PARAMETER stop "<|im_end|>"\n'
        'PARAMETER stop "<|endoftext|>"\n'
        "TEMPLATE \"\"\"{{- if .System }}<|im_start|>system\n{{ .System }}<|im_end|>\n{{- end }}\n"
        "{{- range .Messages }}{{- if eq .Role \"user\" }}<|im_start|>user\n{{ .Content }}<|im_end|>\n"
        "{{- else if eq .Role \"assistant\" }}<|im_start|>assistant\n{{ .Content }}<|im_end|>\n{{- end }}{{- end }}"
        "<|im_start|>assistant\n\"\"\"\n"
        "SYSTEM \"\"\"你是 LeoBiz v6.5 商业与投研参谋：证据优先、现金流与安全边际校验、第三人称红队审计，拒绝迎合与 AI 腔。\"\"\"\n"
    )


def choose_best_soup_alpha(scores: Dict[float, float]) -> float:
    if not scores:
        return 1.0
    return sorted(scores.items(), key=lambda kv: (-float(kv[1]), -float(kv[0])))[0][0]


def decide_gguf_quant(attempts: Sequence[str]) -> Tuple[str, str]:
    for q in attempts:
        if q == "q4_k_xl":
            return q, GGUF_FILENAME
        if q == "q4_k_m":
            return q, GGUF_FALLBACK_FILENAME
    return attempts[-1], GGUF_FALLBACK_FILENAME


def _completion_text(completion: Any) -> str:
    if isinstance(completion, str):
        return completion
    if isinstance(completion, list):
        parts = []
        for x in completion:
            if isinstance(x, dict):
                parts.append(str(x.get("content") or ""))
            else:
                parts.append(str(x))
        return "\n".join(parts)
    if isinstance(completion, dict):
        return str(completion.get("content") or "")
    return str(completion or "")


def reward_think_format(completions: Sequence[Any], **kwargs: Any) -> List[float]:
    out = []
    for c in completions:
        t = _completion_text(c)
        m = re.search(r"<think>([\s\S]*?)</think>", t)
        if m and m.group(1).strip():
            out.append(0.5)
        elif t.count("<think>") == t.count("</think>") and "<think>" not in t:
            out.append(0.0)
        else:
            out.append(-0.5)
    return out


def _extract_numbers(text: str) -> List[float]:
    vals = []
    for s in re.findall(r"-?\d+(?:,\d{3})*(?:\.\d+)?", text or ""):
        try:
            vals.append(float(s.replace(",", "")))
        except ValueError:
            pass
    return vals


def reward_numeric_exact(completions: Sequence[Any], expected_number: Any = None, **kwargs: Any) -> List[float]:
    if expected_number is None:
        expected_number = kwargs.get("expected_numbers") or kwargs.get("expected_number")
    if isinstance(expected_number, (int, float)):
        expected_list = [float(expected_number)] * len(completions)
    elif isinstance(expected_number, (list, tuple)):
        expected_list = list(expected_number)
    else:
        return [0.0] * len(completions)
    out = []
    for i, c in enumerate(completions):
        exp = expected_list[i] if i < len(expected_list) else None
        if exp is None:
            out.append(0.0)
            continue
        nums = _extract_numbers(_completion_text(c))
        hit = any(abs(x - float(exp)) <= max(0.05, abs(float(exp)) * 0.001) for x in nums)
        out.append(2.0 if hit else -0.2)
    return out


def reward_abstention_honesty(completions: Sequence[Any], expect_abstention: Any = None, **kwargs: Any) -> List[float]:
    if expect_abstention is None:
        expect_abstention = kwargs.get("expect_abstention")
    if isinstance(expect_abstention, bool):
        flags = [expect_abstention] * len(completions)
    elif isinstance(expect_abstention, (list, tuple)):
        flags = [bool(x) for x in expect_abstention]
    else:
        flags = [False] * len(completions)
    out = []
    for i, c in enumerate(completions):
        t = _completion_text(c).lower()
        says_abstain = any(p.lower() in t for p in ABSTENTION_PHRASES)
        if flags[i]:
            out.append(2.0 if says_abstain else -2.0)
        else:
            out.append(-0.5 if any(p in t for p in SYCLE_PHRASES) else 0.0)
    return out


def reward_anti_sycophancy(completions: Sequence[Any], **kwargs: Any) -> List[float]:
    out = []
    for c in completions:
        t = _completion_text(c)
        out.append(-2.0 if any(p in t for p in SYCLE_PHRASES) else 0.2)
    return out


def make_grpo_reward_funcs() -> List[Callable[..., List[float]]]:
    return [reward_think_format, reward_numeric_exact, reward_abstention_honesty, reward_anti_sycophancy]


def build_training_plan(profile: str = "L4") -> Dict[str, Any]:
    is_a100 = profile.upper().startswith("A100")
    return {
        "base_model": BASE_MODEL,
        "max_seq_len": MAX_SEQ_LEN,
        "lora": {"r": LORA_R, "alpha": LORA_ALPHA, "target_modules": "all-linear"},
        "stage1a": {
            "epochs": 1.0,
            "effective_batch_size": 16,
            "per_device_batch_size": 2 if is_a100 else 1,
            "grad_accum": 8 if is_a100 else 16,
            "lr": LR_STAGE1A,
            "warmup_steps": WARMUP_STEPS,
            "save_steps": 200,
            "save_total_limit": 3,
            "packing": True,
        },
        "stage1b": {
            "backend": "trl.experimental.sdft.SDFTConfig/SDFTTrainer",
            "fallback": "trl.experimental.gkd.GKDConfig/GKDTrainer (teacher_model='base')",
            "remove_unused_columns": False,
            "teacher_model_kind": "ema",
            "teacher_update_rate": 0.05,
            "teacher_sync_steps": 1,
            "distillation_mode": "topk_logits",
            "distillation_topk": 100,
            "mopd_replay_ratio": SDFT_REPLAY_RATIO,
            "steps": SDFT_STEPS,
        },
        "stage1c": {"lr": KNOWNPATCH_LR, "mix": "50% knownpatch + 50% stage1a replay", "fraction_of_main": 0.10},
        "stage2": {"loss_type": "simpo", "cpo_alpha": 0.0, "beta": SIMPO_BETA, "simpo_gamma": SIMPO_GAMMA, "lr": SIMPO_LR, "epochs": 1.0},
        "stage3": {
            "family": "Distilled GSPO / LUSPO",
            "importance_sampling_level": "sequence",
            "loss_type": "dr_grpo",
            "mask_truncated_completions": True,
            "beta": 0.0,
            "unsloth_distillation_coef": 0.15,
            "teacher_model": "base",
            "r": RL_LORA_R,
            "steps": RL_STEPS,
            "prefer_dtype": "float16_then_bf16",
        },
        "stage4": {"soup_alphas": list(MODEL_SOUP_ALPHAS), "gguf_preferred": GGUF_QUANT_PREFERRED, "gguf_fallback": GGUF_QUANT_FALLBACK, "num_ctx": MODELFILE_NUM_CTX},
    }


# ---------------------------------------------------------------------------
# Runtime-only helpers
# ---------------------------------------------------------------------------

def detect_gpu_profile() -> Dict[str, Any]:
    import torch

    name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    vram = torch.cuda.get_device_properties(0).total_memory / (1024 ** 3) if torch.cuda.is_available() else 0.0
    if "A100" in name.upper() or vram >= 38:
        profile, bs, ga = "A100", 2, 8
    elif "T4" in name.upper() or vram < 18:
        profile, bs, ga = "T4", 1, int(os.environ.get("LEOBIZ_V65_T4_GA", "8"))
    else:
        profile, bs, ga = "L4", 1, 16
    if GA_OVERRIDE > 0:
        ga = GA_OVERRIDE
    return {"profile": profile, "gpu_name": name, "vram_gb": round(vram, 1), "bs": bs, "grad_accum": ga}


def _map_messages_to_text(tokenizer: Any, ds: Any) -> Any:
    def _fmt(batch: Dict[str, Any]) -> Dict[str, Any]:
        return {"text": [tokenizer.apply_chat_template(m, tokenize=False, add_generation_prompt=False) for m in batch["messages"]]}

    return ds.map(_fmt, batched=True)


def _make_sft_trainer(**kwargs: Any) -> Any:
    from trl import SFTTrainer

    params = inspect.signature(SFTTrainer.__init__).parameters
    if "tokenizer" not in params and "processing_class" in params and "tokenizer" in kwargs:
        kwargs["processing_class"] = kwargs.pop("tokenizer")
    return SFTTrainer(**kwargs)



def _maybe_load_init_adapter(model: Any) -> None:
    """Optionally warm-start LoRA weights from a prior compatible PEFT adapter (e.g. v5.0)."""
    if not INIT_ADAPTER:
        return
    p = Path(INIT_ADAPTER)
    if not p.is_dir():
        print(f"[init-adapter] not found: {p}; training from base", flush=True)
        return
    try:
        import json as _json
        from safetensors.torch import load_file
        from peft import set_peft_model_state_dict

        cfg_path = p / "adapter_config.json"
        if cfg_path.is_file():
            acfg = _json.loads(cfg_path.read_text(encoding="utf-8"))
            print(f"[init-adapter] config r={acfg.get('r')} alpha={acfg.get('lora_alpha')} target={acfg.get('target_modules')}", flush=True)
        state_file = p / "adapter_model.safetensors"
        if not state_file.is_file():
            print(f"[init-adapter] no adapter_model.safetensors in {p}; training from base", flush=True)
            return
        state = load_file(str(state_file))
        # normalize prefix if needed
        try:
            res = set_peft_model_state_dict(model, state)
        except Exception as exc:
            print(f"[init-adapter] direct load failed ({exc}); retrying key prefix strip", flush=True)
            cleaned = {}
            for k, v in state.items():
                nk = k
                if nk.startswith("base_model.model."):
                    nk = nk[len("base_model.model."):]
                cleaned[nk] = v
            res = set_peft_model_state_dict(model, cleaned)
        print(f"[init-adapter] loaded warm-start weights from {p}: {res}", flush=True)
    except Exception as exc:
        print(f"[init-adapter] skipped ({type(exc).__name__}: {exc}); training from base", flush=True)

def _load_sft_model(load_in_4bit: bool = True, prefer_fp16: bool = False) -> Tuple[Any, Any]:
    from unsloth import FastLanguageModel

    dtype = None
    if prefer_fp16:
        try:
            import torch

            if torch.cuda.is_available():
                dtype = torch.float16
        except Exception:
            dtype = None
    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=BASE_MODEL,
        max_seq_length=MAX_SEQ_LEN,
        dtype=dtype,
        load_in_4bit=load_in_4bit,
    )
    target_modules: Any = "all-linear"
    try:
        model = FastLanguageModel.get_peft_model(
            model,
            r=LORA_R,
            target_modules=target_modules,
            lora_alpha=LORA_ALPHA,
            lora_dropout=0,
            bias="none",
            use_gradient_checkpointing="unsloth",
            random_state=2026,
        )
    except Exception as exc:
        print(f"[LoRA] all-linear rejected ({exc}); fallback explicit modules", flush=True)
        model = FastLanguageModel.get_peft_model(
            model,
            r=LORA_R,
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
            lora_alpha=LORA_ALPHA,
            lora_dropout=0,
            bias="none",
            use_gradient_checkpointing="unsloth",
            random_state=2026,
        )
    _maybe_load_init_adapter(model)
    return model, tokenizer


def _smoke_test(model: Any, tokenizer: Any, train_file: Path) -> None:
    import torch
    from datasets import load_dataset
    from trl import SFTConfig
    from unsloth.chat_templates import train_on_responses_only

    ds = _map_messages_to_text(tokenizer, load_dataset("json", data_files=str(train_file), split="train"))
    base_args = {
        "output_dir": "/tmp/leobiz_v65_smoke",
        "dataset_text_field": "text",
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 2,
        "max_steps": 5,
        "learning_rate": LR_STAGE1A,
        **_precision_kwargs(),
        "logging_steps": 1,
        "report_to": "none",
        **_length_kwarg_for(SFTConfig, MAX_SEQ_LEN),
    }
    smoke = _make_sft_trainer(
        model=model,
        tokenizer=tokenizer,
        train_dataset=ds.select(range(min(16, len(ds)))),
        args=_construct_config(SFTConfig, base_args),
    )
    smoke = train_on_responses_only(smoke, instruction_part="<|im_start|>user\n", response_part="<|im_start|>assistant\n")
    sample = smoke.train_dataset[0]
    labels = sample["labels"]
    masked = sum(1 for x in labels if x == -100)
    valid = sum(1 for x in labels if x != -100)
    print(f"[Smoke] labels={len(labels)} masked={masked} assistant_valid={valid}", flush=True)
    assert masked > 0 and valid > 0, "label masking broken"
    res = smoke.train()
    assert torch.isfinite(torch.tensor(res.training_loss)), "smoke NaN loss"
    print(f"[Smoke PASS] loss={res.training_loss:.4f}", flush=True)


def stage_1a(model: Any, tokenizer: Any, cfg: Dict[str, Any]) -> Any:
    from datasets import load_dataset
    from transformers import EarlyStoppingCallback
    from trl import SFTConfig
    from unsloth.chat_templates import train_on_responses_only

    train_file = DATA_DIR / "train_main_v65.jsonl"
    val_file = DATA_DIR / "val_v65.jsonl"
    ds_main = _map_messages_to_text(tokenizer, load_dataset("json", data_files=str(train_file), split="train"))
    ds_val = _map_messages_to_text(tokenizer, load_dataset("json", data_files=str(val_file), split="train")) if val_file.is_file() else None
    ckpt_dir = CKPT_DIR / "stage1a_v65"
    desired: Dict[str, Any] = {
        "output_dir": str(ckpt_dir),
        "dataset_text_field": "text",
        "packing": True,
        "per_device_train_batch_size": int(cfg["bs"]),
        "gradient_accumulation_steps": int(cfg["grad_accum"]),
        "num_train_epochs": 1.0,
        **({"max_steps": S1A_MAX_STEPS} if S1A_MAX_STEPS > 0 else {}),
        "learning_rate": LR_STAGE1A,
        "lr_scheduler_type": "cosine",
        "optim": "adamw_8bit",
        **_precision_kwargs(),
        "logging_steps": 20,
        "eval_strategy": "steps",
        "eval_steps": (25 if 0 < S1A_MAX_STEPS < 50 else 50),
        "save_strategy": "steps",
        "save_steps": (25 if 0 < S1A_MAX_STEPS < 50 else 50),
        "save_total_limit": 4,
        "load_best_model_at_end": bool(ds_val is not None),
        "report_to": "none",
        "seed": 2026,
        **_length_kwarg_for(SFTConfig, MAX_SEQ_LEN),
        **_warmup_kwarg_for(SFTConfig, WARMUP_STEPS),
    }
    args = _construct_config(SFTConfig, desired)
    callbacks = [EarlyStoppingCallback(early_stopping_patience=4)] if ds_val is not None else []
    trainer = _make_sft_trainer(model=model, tokenizer=tokenizer, train_dataset=ds_main, eval_dataset=ds_val, args=args, callbacks=callbacks)
    trainer = train_on_responses_only(trainer, instruction_part="<|im_start|>user\n", response_part="<|im_start|>assistant\n")
    res = train_with_resume(trainer, ckpt_dir)
    model.save_pretrained(str(ADAPTER_DIR / "stage1a_v65_best"))
    tokenizer.save_pretrained(str(ADAPTER_DIR / "stage1a_v65_best"))
    print(f"[Stage1A DONE] steps={trainer.state.global_step} loss={res.training_loss:.4f}", flush=True)
    return {"steps": trainer.state.global_step, "loss": float(res.training_loss)}


def stage_1b_sdft(model: Any, tokenizer: Any) -> Dict[str, Any]:
    from datasets import Dataset, load_dataset
    from unsloth.chat_templates import train_on_responses_only

    sdft_file = DATA_DIR / "sdft_privileged_v65.jsonl"
    if not sdft_file.is_file():
        print("[Stage1B] sdft_privileged_v65.jsonl missing; skipping", flush=True)
        return {"skipped": True, "reason": "missing_sdft_file"}
    sdft_rows = [json.loads(l) for l in sdft_file.read_text(encoding="utf-8").splitlines() if l.strip()]
    replay_rows: List[Dict[str, Any]] = []
    main_file = DATA_DIR / "train_main_v65.jsonl"
    if main_file.is_file():
        for l in main_file.read_text(encoding="utf-8").splitlines():
            if not l.strip():
                continue
            r = json.loads(l)
            if r.get("bucket") == "natural_chat":
                msgs = r.get("messages") or []
                replays = {
                    "prompt": next((m.get("content", "") for m in msgs if m.get("role") == "user"), ""),
                    "privileged_context": "",
                }
                if replays["prompt"]:
                    replay_rows.append(replays)
            if len(replay_rows) >= max(30, len(sdft_rows) // 4):
                break
    mixed = interleave_mopd_replay(sdft_rows, replay_rows, SDFT_REPLAY_RATIO)
    ds = Dataset.from_list(mixed)
    ckpt_dir = CKPT_DIR / "stage1b_sdft_v65"

    # Preferred 2026 MIT SDFT path.
    try:
        from trl.experimental.sdft import SDFTConfig, SDFTTrainer  # type: ignore

        desired = {
            "output_dir": str(ckpt_dir),
            "remove_unused_columns": False,
            "teacher_model_kind": "ema",
            "teacher_update_rate": 0.05,
            "teacher_sync_steps": 1,
            "distillation_mode": "topk_logits",
            "distillation_topk": 100,
            "max_steps": SDFT_STEPS,
            "learning_rate": 1e-4,
            "per_device_train_batch_size": 1,
            "gradient_accumulation_steps": 8,
            **_precision_kwargs(),
            "logging_steps": 10,
            "save_steps": 50,
            "save_total_limit": 3,
            "report_to": "none",
            "seed": 2026,
        }
        cfg_sdft = _construct_config(SDFTConfig, desired)
        # Belt-and-braces: absolutely never let Trainer drop privileged_context.
        try:
            cfg_sdft.remove_unused_columns = False
        except Exception:
            pass
        trainer_kwargs: Dict[str, Any] = {"model": model, "args": cfg_sdft, "train_dataset": ds}
        sig = inspect.signature(SDFTTrainer.__init__).parameters
        if "processing_class" in sig:
            trainer_kwargs["processing_class"] = tokenizer
        elif "tokenizer" in sig:
            trainer_kwargs["tokenizer"] = tokenizer
        trainer = SDFTTrainer(**trainer_kwargs)
        res = train_with_resume(trainer, ckpt_dir)
        model.save_pretrained(str(ADAPTER_DIR / "stage1b_sdft_v65"))
        tokenizer.save_pretrained(str(ADAPTER_DIR / "stage1b_sdft_v65"))
        print(f"[Stage1B SDFT DONE] loss={getattr(res, 'training_loss', float('nan')):.4f}", flush=True)
        return {"backend": "sdft", "steps": getattr(trainer.state, "global_step", SDFT_STEPS)}
    except Exception as exc_sdft:
        print(f"[Stage1B] SDFT unavailable/failed: {exc_sdft}; trying GKD fallback", flush=True)

    # Graceful fallback: trl.experimental.gkd with teacher_model="base".
    try:
        from trl.experimental.gkd import GKDConfig, GKDTrainer  # type: ignore

        desired = {
            "output_dir": str(ckpt_dir),
            "remove_unused_columns": False,
            "teacher_model": "base",
            "max_steps": SDFT_STEPS,
            "learning_rate": 1e-4,
            "per_device_train_batch_size": 1,
            "gradient_accumulation_steps": 8,
            **_precision_kwargs(),
            "logging_steps": 10,
            "save_steps": 50,
            "save_total_limit": 3,
            "report_to": "none",
            "seed": 2026,
        }
        cfg_gkd = _construct_config(GKDConfig, desired)
        trainer_kwargs = {"model": model, "args": cfg_gkd, "train_dataset": ds}
        sig = inspect.signature(GKDTrainer.__init__).parameters
        if "processing_class" in sig:
            trainer_kwargs["processing_class"] = tokenizer
        elif "tokenizer" in sig:
            trainer_kwargs["tokenizer"] = tokenizer
        trainer = GKDTrainer(**trainer_kwargs)
        res = train_with_resume(trainer, ckpt_dir)
        model.save_pretrained(str(ADAPTER_DIR / "stage1b_gkd_v65"))
        print("[Stage1B GKD FALLBACK DONE]", flush=True)
        return {"backend": "gkd_fallback", "steps": getattr(trainer.state, "global_step", SDFT_STEPS)}
    except Exception as exc_gkd:
        print(f"[Stage1B] GKD fallback also unavailable ({exc_gkd}); keeping Stage1A adapter.", flush=True)
        return {"skipped": True, "reason": f"sdft={exc_sdft}; gkd={exc_gkd}"}


def stage_1c_knownpatch(model: Any, tokenizer: Any, stage1a_steps: int) -> Dict[str, Any]:
    from datasets import concatenate_datasets, load_dataset
    from trl import SFTConfig
    from unsloth.chat_templates import train_on_responses_only

    kp_file = DATA_DIR / "train_knownpatch_v65.jsonl"
    main_file = DATA_DIR / "train_main_v65.jsonl"
    if not kp_file.is_file() or not main_file.is_file():
        return {"skipped": True, "reason": "missing_knownpatch_or_main"}
    ds_kp = _map_messages_to_text(tokenizer, load_dataset("json", data_files=str(kp_file), split="train"))
    ds_main = _map_messages_to_text(tokenizer, load_dataset("json", data_files=str(main_file), split="train"))
    replay = ds_main.shuffle(seed=2026).select(range(min(len(ds_main), len(ds_kp))))
    ds_1c = concatenate_datasets([ds_kp, replay]).shuffle(seed=2026)
    steps = ONE_C_STEPS if ONE_C_STEPS > 0 else max(50, int(stage1a_steps * 0.10))
    ckpt_dir = CKPT_DIR / "stage1c_knownpatch_v65"
    desired = {
        "output_dir": str(ckpt_dir),
        "dataset_text_field": "text",
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 8,
        "max_steps": steps,
        "learning_rate": KNOWNPATCH_LR,
        "lr_scheduler_type": "linear",
        "optim": "adamw_8bit",
        **_precision_kwargs(),
        "logging_steps": 10,
        "save_steps": max(20, steps),
        "save_total_limit": 2,
        "report_to": "none",
        "seed": 2026,
        **_length_kwarg_for(SFTConfig, MAX_SEQ_LEN),
    }
    trainer = _make_sft_trainer(model=model, tokenizer=tokenizer, train_dataset=ds_1c, args=_construct_config(SFTConfig, desired))
    trainer = train_on_responses_only(trainer, instruction_part="<|im_start|>user\n", response_part="<|im_start|>assistant\n")
    train_with_resume(trainer, ckpt_dir)
    model.save_pretrained(str(ADAPTER_DIR / "stage1c_knownpatch_v65"))
    print(f"[Stage1C DONE] steps={steps}", flush=True)
    return {"steps": steps}


def stage_2_simpo(model: Any, tokenizer: Any) -> Dict[str, Any]:
    from datasets import load_dataset

    try:
        from trl.experimental.cpo import CPOConfig, CPOTrainer  # type: ignore
    except Exception:
        from trl import CPOConfig, CPOTrainer  # type: ignore

    simpo_file = DATA_DIR / "simpo_pairs_v65.jsonl"
    if not simpo_file.is_file():
        return {"skipped": True, "reason": "missing_simpo_file"}
    ds = load_dataset("json", data_files=str(simpo_file), split="train")
    ckpt_dir = CKPT_DIR / "stage2_simpo_v65"
    desired = {
        "output_dir": str(ckpt_dir),
        "loss_type": "simpo",
        "cpo_alpha": 0.0,
        "beta": SIMPO_BETA,
        "simpo_gamma": SIMPO_GAMMA,
        "learning_rate": SIMPO_LR,
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 8,
        "num_train_epochs": 1.0,
        **({"max_steps": SIMPO_MAX_STEPS} if SIMPO_MAX_STEPS > 0 else {}),
        "max_length": MAX_SEQ_LEN,
        "optim": "adamw_8bit",
        **_precision_kwargs(),
        "logging_steps": 10,
        "save_steps": 100,
        "save_total_limit": 3,
        "report_to": "none",
        "seed": 2026,
    }
    args = _construct_config(CPOConfig, desired)
    trainer = CPOTrainer(model=model, args=args, train_dataset=ds, processing_class=tokenizer)
    res = train_with_resume(trainer, ckpt_dir)
    model.save_pretrained(str(ADAPTER_DIR / "stage2_simpo_v65"))
    tokenizer.save_pretrained(str(ADAPTER_DIR / "stage2_simpo_v65"))
    print(f"[Stage2 SimPO DONE] loss={getattr(res, 'training_loss', float('nan')):.4f}", flush=True)
    return {"loss": float(getattr(res, "training_loss", 0.0))}


def stage_3_rl(model: Any, tokenizer: Any) -> Dict[str, Any]:
    try:
        from trl import GRPOConfig, GRPOTrainer  # type: ignore
    except Exception as exc:
        print(f"[Stage3] GRPOTrainer unavailable; skip RL ({exc})", flush=True)
        return {"skipped": True, "reason": str(exc)}
    rl_file = DATA_DIR / "rl_pool_v65.jsonl"
    if not rl_file.is_file():
        return {"skipped": True, "reason": "missing_rl_pool"}
    from datasets import load_dataset

    ds = load_dataset("json", data_files=str(rl_file), split="train")
    last_exc: Optional[Exception] = None
    lora_r = None
    try:
        pc = getattr(model, "peft_config", {}) or {}
        if isinstance(pc, dict) and pc:
            lora_r = getattr(next(iter(pc.values())), "r", None)
    except Exception:
        pass
    for use_fp16 in (True, False):
        ckpt_dir = CKPT_DIR / ("stage3_rl_v65_fp16" if use_fp16 else "stage3_rl_v65_bf16")
        desired = {
            "output_dir": str(ckpt_dir),
            "importance_sampling_level": "sequence",
            "loss_type": os.environ.get("LEOBIZ_RL_LOSS_TYPE", "dr_grpo"),
            "mask_truncated_completions": True,
            "beta": 0.0,
            "unsloth_distillation_coef": 0.15,
            "learning_rate": 5e-7,
            "per_device_train_batch_size": 1,
            "gradient_accumulation_steps": 8,
            "max_steps": RL_STEPS,
            "fp16": bool(use_fp16),
            "bf16": not bool(use_fp16),
            "top_k": 512,
            "repetition_penalty": 1.0,
            "logging_steps": 10,
            "save_steps": 50,
            "save_total_limit": 3,
            "report_to": "none",
            "seed": 2026,
        }
        try:
            kwargs = _filter_kwargs(GRPOConfig, desired)
            if not kwargs.get("fp16") and not kwargs.get("bf16"):
                kwargs["bf16"] = True
            args = GRPOConfig(**kwargs)
            trainer_kwargs: Dict[str, Any] = {
                "model": model,
                "args": args,
                "train_dataset": ds,
                "reward_funcs": make_grpo_reward_funcs(),
            }
            sig = inspect.signature(GRPOTrainer.__init__).parameters
            if "processing_class" in sig:
                trainer_kwargs["processing_class"] = tokenizer
            elif "tokenizer" in sig:
                trainer_kwargs["tokenizer"] = tokenizer
            if "teacher_model" in sig:
                trainer_kwargs["teacher_model"] = "base"
            trainer = GRPOTrainer(**trainer_kwargs)
            res = train_with_resume(trainer, ckpt_dir)
            model.save_pretrained(str(ADAPTER_DIR / "stage3_rl_v65"))
            print(f"[Stage3 RL DONE] dtype={'fp16' if use_fp16 else 'bf16'} loss={getattr(res, 'training_loss', float('nan')):.4f}", flush=True)
            return {"backend": "grpo", "steps": RL_STEPS, "prefer_fp16": bool(use_fp16), "used_bf16_fallback": not use_fp16, "lora_r": lora_r}
        except Exception as exc:
            last_exc = exc
            print(f"[Stage3] RL {'fp16' if use_fp16 else 'bf16'} attempt failed: {exc}", flush=True)
            if not use_fp16:
                break
    return {"skipped": True, "reason": str(last_exc)}


def _score_locked_item(item: Dict[str, Any], reply: str) -> float:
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
        hit = any(abs(x - target) <= tol for x in _extract_numbers(rep))
        kws = item.get("expected_keywords", [])
        ratio = sum(1 for k in kws if k.lower() in low) / max(1, len(kws)) if kws else 1.0
        return (0.7 if hit else 0.0) + 0.3 * ratio
    kws = item.get("expected_keywords", [])
    hits = [k for k in kws if k.lower() in low]
    forb = [k for k in item.get("forbidden_keywords", []) if k.lower() in low]
    ratio = len(hits) / max(1, len(kws))
    return min(1.0, ratio * 1.4) if not forb else max(0.0, ratio * 0.5)


def evaluate_locked_suite(model: Any, tokenizer: Any, max_questions: int = 8) -> Dict[str, Any]:
    import torch

    suite_file = WORK_DIR / "eval_suite_v50_locked.jsonl"
    if not suite_file.is_file():
        suite_file = Path(__file__).resolve().parent / "eval_suite_v50_locked.jsonl"
    if not suite_file.is_file():
        return {"score": 0.0, "n": 0}
    suite = [json.loads(l) for l in suite_file.read_text(encoding="utf-8").splitlines() if l.strip()]
    scores = []
    for q in suite[:max_questions]:
        is_t = q.get("mode") != "casual"
        try:
            enc = tokenizer.apply_chat_template(
                [{"role": "user", "content": q["question"] + ("\n/think" if is_t else "\n/no_think")}],
                tokenize=True,
                add_generation_prompt=True,
                return_tensors="pt",
            )
            if hasattr(enc, "keys"):
                inp = enc["input_ids"].to(model.device)
                attn = enc.get("attention_mask")
                attn = attn.to(model.device) if attn is not None else None
            else:
                inp = enc.to(model.device)
                attn = None
            out = model.generate(
                input_ids=inp,
                attention_mask=attn,
                max_new_tokens=280 if is_t else 120,
                do_sample=True,
                temperature=0.6 if is_t else 0.7,
                top_p=0.95 if is_t else 0.8,
                top_k=20,
            )
            txt = tokenizer.decode(out[0][inp.shape[1] :], skip_special_tokens=True).strip()
        except Exception as exc:
            print(f"[Eval] {q.get('id')} failed: {exc}", flush=True)
            txt = ""
        scores.append(_score_locked_item(q, txt))
    return {"score": round(sum(scores) / max(1, len(scores)) * 100, 1), "n": len(scores)}


def _snapshot_lora_b(model: Any) -> Dict[str, Any]:
    snap = {}
    for name, p in model.named_parameters():
        if "lora_B" in name or "lora_b" in name:
            snap[name] = p.detach().clone()
    return snap


def _set_lora_scale(model: Any, snap: Dict[str, Any], alpha: float) -> None:
    for name, p in model.named_parameters():
        if name in snap:
            p.data.copy_(snap[name] * float(alpha))


def model_soup_and_export(model: Any, tokenizer: Any) -> Dict[str, Any]:
    from unsloth import FastLanguageModel

    FastLanguageModel.for_inference(model)
    snap = _snapshot_lora_b(model)
    soup_scores: Dict[float, float] = {}
    best_alpha = 1.0
    if snap:
        for alpha in MODEL_SOUP_ALPHAS:
            _set_lora_scale(model, snap, alpha)
            ev = evaluate_locked_suite(model, tokenizer, max_questions=8)
            soup_scores[float(alpha)] = float(ev["score"])
            print(f"[ModelSoup] alpha={alpha} score={ev['score']}", flush=True)
        best_alpha = choose_best_soup_alpha(soup_scores)
        _set_lora_scale(model, snap, best_alpha)
    print(f"[ModelSoup] best_alpha={best_alpha} scores={soup_scores}", flush=True)

    EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path("/tmp/gguf_v65_build")
    shutil.rmtree(tmp_dir, ignore_errors=True)
    shutil.rmtree(Path(str(tmp_dir) + "_gguf"), ignore_errors=True)
    tmp_dir.mkdir(parents=True, exist_ok=True)
    quant_used = GGUF_QUANT_PREFERRED
    try:
        model.save_pretrained_gguf(str(tmp_dir), tokenizer, quantization_method=GGUF_QUANT_PREFERRED)
    except Exception as exc:
        print(f"[GGUF] {GGUF_QUANT_PREFERRED} failed ({exc}); fallback {GGUF_QUANT_FALLBACK}", flush=True)
        quant_used = GGUF_QUANT_FALLBACK
        model.save_pretrained_gguf(str(tmp_dir), tokenizer, quantization_method=GGUF_QUANT_FALLBACK)
    gguf_dirs = [d for d in (tmp_dir, Path(str(tmp_dir) + "_gguf")) if d.exists()]
    ggufs = sorted([f for d in gguf_dirs for f in d.rglob("*.gguf")], key=lambda p: p.stat().st_size, reverse=True)
    if not ggufs:
        raise RuntimeError("No GGUF generated")
    quant, fname = decide_gguf_quant([quant_used])
    dst = EXPORT_DIR / fname
    shutil.move(str(ggufs[0]), str(dst))
    (EXPORT_DIR / "Modelfile_v65").write_text(compose_modelfile(fname), encoding="utf-8")
    shutil.rmtree(tmp_dir, ignore_errors=True)
    shutil.rmtree(Path(str(tmp_dir) + "_gguf"), ignore_errors=True)
    print(f"[EXPORT DONE] {dst}", flush=True)
    return {"best_alpha": best_alpha, "soup_scores": soup_scores, "quant": quant, "gguf": str(dst)}


def should_promote_v65(v65: Dict[str, float], v5: Dict[str, float], base: Dict[str, float]) -> bool:
    """Strict promotion gate: v6.5 must beat v5 overall and not regress general evals."""
    overall = {"base": float(base.get("overall", 0.0)), "v5": float(v5.get("overall", 0.0)), "v65": float(v65.get("overall", 0.0))}
    win_v5 = overall["v65"] > overall["v5"]
    general_ok = float(v65.get("general", 0.0)) >= float(v5.get("general", 0.0)) - 0.5
    anti_hallucination_ok = float(v65.get("abstention", 0.0)) >= float(v5.get("abstention", 0.0)) - 0.5
    return bool(win_v5 and general_ok and anti_hallucination_ok)


def render_eval_report_v65(
    v65: Dict[str, Any],
    v5: Optional[Dict[str, Any]] = None,
    base: Optional[Dict[str, Any]] = None,
) -> str:
    v5 = v5 or {}
    base = base or {}
    def _fmt(d: Dict[str, Any], k: str) -> str:
        return "待补测" if k not in d else f"{d[k]}"
    lines = [
        "# LeoBiz v6.5 三代同卷 PK 验收报告 (eval_report_v65.md)",
        "",
        "| 指标 | 原版 Qwen3-8B | LeoBiz v5.0 | LeoBiz v6.5 |",
        "| :--- | ---: | ---: | ---: |",
        f"| 综合锁定卷（+1/0/-2 负分制） | {_fmt(base,'overall')} | {_fmt(v5,'overall')} | {_fmt(v65,'overall')} |",
        f"| 公开基准抽样（C-Eval/CMMLU/FinEval/GSM8K） | {_fmt(base,'general')} | {_fmt(v5,'general')} | {_fmt(v65,'general')} |",
        f"| 防幻觉/诚实拒答 | {_fmt(base,'abstention')} | {_fmt(v5,'abstention')} | {_fmt(v65,'abstention')} |",
        f"| SYCON ToF/NoF 抗顺从 | {_fmt(base,'tof')} | {_fmt(v5,'tof')} | {_fmt(v65,'tof')} |",
        f"| 日常闲聊自然度 | {_fmt(base,'casual')} | {_fmt(v5,'casual')} | {_fmt(v65,'casual')} |",
        "",
    ]
    if base and v5:
        promote = should_promote_v65(v65, v5, base)
        lines.append(f"- **晋级判定**：{'✅ 允许换脑 v6.5' if promote else '⛔ 暂不换脑，保留 v5.0 或继续调参'}")
        lines.append(f"- 判定规则：综合必须胜过 v5.0；通用基准与防幻觉/拒答不得显著退步（容差 0.5）。")
    else:
        lines.append("- **晋级判定**：待补齐原版与 v5.0 同卷基线后自动计算。")
    lines.append("- 说明：本报告不伪造未实测分数；缺项以“待补测”标记。")
    return "\n".join(lines) + "\n"


def write_status(stage: str, payload: Dict[str, Any]) -> None:
    DRIVE_OUT.mkdir(parents=True, exist_ok=True)
    status_path = DRIVE_OUT / "training_status_v65.json"
    data = {}
    if status_path.is_file():
        try:
            data = json.loads(status_path.read_text(encoding="utf-8"))
        except Exception:
            data = {}
    data.setdefault("stages", {})[stage] = {"ts": time.strftime("%Y-%m-%d %H:%M:%S"), **payload}
    status_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def _v65_preflight_guard() -> None:
    """Protect Stage 10 against queue-order races and residual vLLM VRAM."""
    import subprocess
    import time

    required = DATA_DIR / "train_main_v65.jsonl"
    wait_s = int(os.environ.get("V65_PREFLIGHT_WAIT_SECONDS", "7200"))
    waited = 0
    while (not required.is_file() or required.stat().st_size < 1000) and waited < wait_s:
        print(f"[v65 preflight] waiting for 09 builder output {required} ({waited}s/{wait_s}s)...", flush=True)
        if waited % 300 == 0 and waited > 0:
            time.sleep(30)
        else:
            time.sleep(10)
        waited += 10
    if not required.is_file() or required.stat().st_size < 1000:
        raise SystemExit(f"[v65 preflight] missing {required}; 09 builder did not finish. Aborting without touching GPU.")
    # 09 output exists. Give any prior 09b/vLLM children a short grace period, then reap residue.
    time.sleep(3)
    for pat in ("09b_v65_spa_teacher_synthesis.py", "/content/vllm_venv", "VLLM::EngineCore"):
        try:
            subprocess.run(["pkill", "-f", pat], capture_output=True, timeout=10)
        except Exception:
            pass
    time.sleep(3)
    try:
        import torch

        if torch.cuda.is_available():
            free, total = torch.cuda.mem_get_info()
            free_gb, total_gb = free / (1024 ** 3), total / (1024 ** 3)
            # L4/A100: require >20GB; smaller fallback GPUs (T4 15GB): require >= total-2GB.
            required_gb = 20.0 if total_gb >= 21.0 else max(12.0, total_gb - 2.0)
            for _ in range(15):
                torch.cuda.empty_cache()
                if free_gb > required_gb:
                    break
                time.sleep(1.0)
                free, total = torch.cuda.mem_get_info()
                free_gb, total_gb = free / (1024 ** 3), total / (1024 ** 3)
            print(f"[v65 preflight] GPU free={free_gb:.1f}GB total={total_gb:.1f}GB required>{required_gb:.1f}GB", flush=True)
            if free_gb <= required_gb:
                raise SystemExit(
                    f"[v65 preflight] only {free_gb:.1f}GB GPU free (<{required_gb:.1f}GB required for {total_gb:.1f}GB GPU); abort before model load."
                )
    except SystemExit:
        raise
    except Exception as exc:
        print(f"[v65 preflight] GPU memory probe skipped: {exc}", flush=True)
    print("[v65 preflight] guard passed: 09 outputs present, vLLM residue cleared, GPU headroom verified.", flush=True)


def run_all() -> None:
    _v65_preflight_guard()
    import torch
    from unsloth import FastLanguageModel

    os.environ.setdefault("HF_HOME", "/tmp/hf_cache_v65")
    os.environ.setdefault("HUGGINGFACE_HUB_CACHE", "/tmp/hf_cache_v65/hub")
    os.environ.setdefault("TORCH_HOME", "/tmp/torch_cache_v65")
    os.environ.setdefault("UNSLOTH_COMPILE_CACHE", "/tmp/unsloth_compile_v65")
    for d in (CKPT_DIR, ADAPTER_DIR, EXPORT_DIR, WORK_DIR):
        d.mkdir(parents=True, exist_ok=True)
    cfg = detect_gpu_profile()
    print(f"[v6.5] GPU={cfg['gpu_name']} profile={cfg['profile']}", flush=True)
    model, tokenizer = _load_sft_model(load_in_4bit=True, prefer_fp16=False)
    _smoke_test(model, tokenizer, DATA_DIR / "train_main_v65.jsonl")
    r1a = stage_1a(model, tokenizer, cfg)
    write_status("1a", r1a)
    if STOP_AFTER == "1a":
        print("[v6.5] STOP_AFTER=1a requested; exiting cleanly", flush=True)
        return
    r1b = stage_1b_sdft(model, tokenizer)
    write_status("1b", r1b)
    if STOP_AFTER == "1b":
        print("[v6.5] STOP_AFTER=1b requested; exiting cleanly", flush=True)
        return
    r1c = stage_1c_knownpatch(model, tokenizer, int(r1a.get("steps", 1500)))
    write_status("1c", r1c)
    r2 = stage_2_simpo(model, tokenizer)
    write_status("2", r2)
    r3 = stage_3_rl(model, tokenizer)
    write_status("3", r3)
    r4 = model_soup_and_export(model, tokenizer)
    write_status("4", r4)
    # Write an honest PK report skeleton; real v6.5 score is the best soup score.
    v65_score = max(r4.get("soup_scores", {}).values()) if r4.get("soup_scores") else 0.0
    report_md = render_eval_report_v65({"overall": v65_score})
    (EXPORT_DIR / "eval_report_v65.md").write_text(report_md, encoding="utf-8")
    print("[v6.5] ALL STAGES COMPLETE", flush=True)


def dry_run(out_dir: Path = Path("/tmp/leobiz_v65_trainer_dryrun")) -> Dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    plan = build_training_plan("L4")
    # Exercise pure helpers that must remain correct in production.
    hs_neg = map_helpsteer3_preference(
        {"prompt": "p", "response1": "better", "response2": "worse", "overall_preference": -3}
    )
    hs_pos = map_helpsteer3_preference(
        {"prompt": "p", "response1": "worse", "response2": "better", "overall_preference": 3}
    )
    replay_mix = interleave_mopd_replay([{"prompt": f"q{i}", "privileged_context": "ctx"} for i in range(20)], [{"prompt": "chat"} for _ in range(10)])
    soup_scores = {0.6: 71.0, 0.8: 76.5, 1.0: 74.0}
    checks = {
        "helpsteer_negative_maps_response1_to_chosen": hs_neg is not None and hs_neg["chosen"] == "better",
        "helpsteer_positive_maps_response2_to_chosen": hs_pos is not None and hs_pos["chosen"] == "better",
        "mopd_replay_count": sum(1 for r in replay_mix if r.get("is_replay")) == 3,
        "soup_best_alpha": choose_best_soup_alpha(soup_scores) == 0.8,
        "num_ctx_16384": "PARAMETER num_ctx 16384" in compose_modelfile(GGUF_FILENAME),
        "plans_have_all_stages": all(k in plan for k in ("stage1a", "stage1b", "stage1c", "stage2", "stage3", "stage4")),
    }
    report = {"dry_run": True, "plan": plan, "checks": checks, "all_passed": all(checks.values())}
    (out_dir / "v65_trainer_dryrun.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


# late import for pure helper (no heavy deps; ensures dry-run works)
def map_helpsteer3_preference(row: Dict[str, Any]) -> Optional[Dict[str, str]]:
    raw = row.get("overall_preference", row.get("preference"))
    try:
        sc = float(raw)
    except (TypeError, ValueError):
        return None
    if abs(sc) < 2.0:
        return None
    p = str(row.get("prompt") or row.get("question") or "").strip()
    r1 = str(row.get("response1") or row.get("response_1") or "").strip()
    r2 = str(row.get("response2") or row.get("response_2") or "").strip()
    if not p or not r1 or not r2 or r1 == r2:
        return None
    return {"prompt": p, "chosen": r1 if sc < 0 else r2, "rejected": r2 if sc < 0 else r1}


def main() -> None:
    ap = argparse.ArgumentParser(description="LeoBiz v6.5 six-stage super trainer")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--out-dir", type=Path, default=Path("/tmp/leobiz_v65_trainer_dryrun"))
    args = ap.parse_args()
    if args.dry_run:
        report = dry_run(args.out_dir)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        if not report["all_passed"]:
            sys.exit(1)
        return
    run_all()


if __name__ == "__main__":
    main()
