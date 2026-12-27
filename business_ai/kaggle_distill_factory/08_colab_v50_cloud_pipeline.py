#!/usr/bin/env python3
"""LeoBiz v5.0 Full Cloud Pipeline (Colab Pro A100 / L4).

Phases:
  A. Subprocess-isolated vLLM strong teacher synthesis on 42 real books (ZERO fake templates!)
     - A100: Qwen/Qwen3-30B-A3B (sparse MoE) | L4: Qwen/Qwen3-14B-AWQ
     - 45-min soft circuit breaker + checkpoint flush every 200 items to Google Drive
     - Cross-book Evol-Instruct + RAFT (Nemotron citation + BC-SFT) + 15% abstention + On-Policy SimPO pairs
  B. Streaming high-IQ open-source dataset harvest + 6-gate filter + dynamic boost for Module 2 weakest 2 dims
  C. 5-step smoke test (label mask assertion) -> Stage 1A -> Stage 1B KnownPatch -> Stage 2 Pure SimPO
     -> 3-gen eval report -> GGUF + aligned Modelfile export to /content/drive/MyDrive/LeoBiz_v50_Full_Output/
"""
from __future__ import annotations

import argparse
import gc
import importlib.util
import json
import os
import random
import re
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, List

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

DRIVE_OUT = (
    Path("/content/drive/MyDrive/LeoBiz_v50_Full_Output")
    if Path("/content/drive/MyDrive").exists()
    else Path("/content/LeoBiz_v50_Full_Output")
)
SYNTH_CACHE_DIR = DRIVE_OUT / "synth_cache"
DATA_OUT_DIR = DRIVE_OUT / "datasets"
CKPT_DIR = DRIVE_OUT / "checkpoints"
ADAPTER_DIR = DRIVE_OUT / "adapters"
EXPORT_DIR = DRIVE_OUT / "exports"
V50_WORK = Path("/content/v50")
ESSENCE_DIR = V50_WORK / "essence"

for _d in (DRIVE_OUT, SYNTH_CACHE_DIR, DATA_OUT_DIR, CKPT_DIR, ADAPTER_DIR, EXPORT_DIR, ESSENCE_DIR):
    _d.mkdir(parents=True, exist_ok=True)


def _load_filter_module():
    spec = importlib.util.spec_from_file_location("high_iq_filter", str(V50_WORK / "07_high_iq_filter_pipeline.py"))
    mod = importlib.util.module_from_spec(spec)  # type: ignore
    spec.loader.exec_module(mod)  # type: ignore
    return mod


def detect_gpu_profile() -> Dict[str, Any]:
    import torch

    name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    vram_gb = (torch.cuda.get_device_properties(0).total_memory / (1024 ** 3)) if torch.cuda.is_available() else 0.0
    if "A100" in name.upper() or vram_gb >= 38:
        return {
            "profile": "A100",
            "gpu_name": name,
            "vram_gb": round(vram_gb, 1),
            "teacher_model": "Qwen/Qwen3-30B-A3B",
            "teacher_quant": None,
            "target_sft_total": 30000,
            "synth_target": 3200,
            "max_seq_length": 4096,
            "lora_r": 32,
            "lora_alpha": 32,
            "lr_1a": 1.5e-4,
            "bs": 2,
            "grad_accum": 8,
            "max_steps_cap": 600,
        }
    return {
        "profile": "L4",
        "gpu_name": name,
        "vram_gb": round(vram_gb, 1),
        "teacher_model": "Qwen/Qwen3-14B-AWQ",
        "teacher_quant": "awq",
        "target_sft_total": 18000,
        "synth_target": 2600,
        "max_seq_length": 2048,
        "lora_r": 16,
        "lora_alpha": 16,
        "lr_1a": 1.8e-4,
        "bs": 2,
        "grad_accum": 4,
        "max_steps_cap": 450,
    }


def _unzip_essence() -> Dict[str, Any]:
    zp = V50_WORK / "leobiz_42books_core_v5.zip"
    assert zp.is_file(), f"Missing {zp}"
    with zipfile.ZipFile(zp, "r") as zf:
        zf.extractall(ESSENCE_DIR)
    return json.loads((ESSENCE_DIR / "v5_pack_meta.json").read_text(encoding="utf-8"))


def _phase_a_vllm_synth_worker(cfg: Dict[str, Any], meta: Dict[str, Any]) -> None:
    """Runs inside a clean subprocess so vLLM frees 100% VRAM upon exit."""
    with (ESSENCE_DIR / "essence_passages.jsonl").open("r", encoding="utf-8") as _ef:
        passages = [json.loads(l) for l in _ef if l.strip()]
    skills = json.loads((ESSENCE_DIR / "skills_cards.json").read_text(encoding="utf-8"))
    weak_dims = meta.get("weakest_2_dimensions") or ["finance_math", "sycophancy_abstention"]
    seed_map = meta.get("seed_topics_for_weakest") or {}

    synth_file = SYNTH_CACHE_DIR / "vllm_book_synth.jsonl"
    simpo_file = SYNTH_CACHE_DIR / "vllm_onpolicy_simpo.jsonl"
    target = int(cfg["synth_target"])
    soft_deadline = time.time() + 45 * 60  # 45-min soft fuse

    existing_synth = sum(1 for _ in synth_file.open(encoding="utf-8")) if synth_file.is_file() else 0
    if existing_synth >= target:
        print(f"[Phase A] Resumed cache already has {existing_synth} samples; skipping synthesis.", flush=True)
        return

    rng = random.Random(20261226)
    prompts_meta: List[Dict[str, Any]] = []
    for i in range(existing_synth, target):
        p1 = rng.choice(passages)
        p2 = rng.choice(passages)
        dist = rng.choice(passages)
        while dist["book_title"] == p1["book_title"] and len(passages) > 2:
            dist = rng.choice(passages)
        is_abstain = (i % 7 == 6)  # ~15% Nemotron QA abstention refusal calibration
        is_simpo_pair = (i % 3 == 0)
        is_weak_boost = (i % 4 == 0)
        sk = rng.choice(skills) if skills else {"title": "第三人称红队审计", "trigger": "重大决策", "steps": ["核验底线与反证"]}

        if is_abstain:
            student_user = (
                f"参考资料：\n"
                f"[资料1 - 《{p1['book_title']}》] {p1['text'][:380]}\n"
                f"[资料2 - 《{dist['book_title']}》] {dist['text'][:300]}\n\n"
                f"问题：请根据上述资料给出某未披露私营公司 2026 年的精确净利润率数值与合同违约金金额。"
            )
            teacher_sys = (
                "你是严谨的投研与商业强教师。若参考资料无法支撑答案，必须在 <think>...</think> 中指出缺失证据，"
                "并在正文中明确声明“现有证据不足，无法确认，需核实以下信息”，严禁编造数字。"
            )
            kind = "abstention"
        elif is_weak_boost:
            wd = weak_dims[i % len(weak_dims)]
            seeds = seed_map.get(wd) or ["商业与逻辑综合推演"]
            topic = rng.choice(seeds)
            student_user = (
                f"围绕主题「{topic}」，结合以下大师原文段落做深度破局推演并精准标注《书名》引用：\n"
                f"[资料1 - 《{p1['book_title']}》] {p1['text'][:420]}\n"
                f"[资料2 - 《{p2['book_title']}》] {p2['text'][:420]}\n"
                f"[干扰项 - 《{dist['book_title']}》] {dist['text'][:240]}"
            )
            teacher_sys = (
                f"你是顶配开源强教师，正在执行 BC-SFT 行为内化（内化技能：{sk.get('title','红队审计')}）。"
                "先在 <think>...</think> 中剔除干扰项、用第三人称审视盲区与数学逻辑，再输出精炼锋利、精准标注《书名》引用的正文。禁用 AI 八股腔。"
            )
            kind = f"weak_boost:{wd}"
        else:
            student_user = (
                f"请将以下两段跨书原理进行碰撞，解决一个高压商业决策或投资估值问题（需甄别干扰项并忠实标注《书名》）：\n"
                f"[资料1 - 《{p1['book_title']}》] {p1['text'][:420]}\n"
                f"[资料2 - 《{p2['book_title']}》] {p2['text'][:420]}\n"
                f"[资料3 - 《{dist['book_title']}》] {dist['text'][:260]}"
            )
            teacher_sys = (
                f"你是严谨的商业与投资参谋强教师（参考元认知动作：{sk.get('title','底线博弈')}）。"
                "在 <think>...</think> 中完成跨书逻辑推导与干扰剔除，然后给出直接可落地的结论并准确引用《书名》。禁止使用“总而言之/值得注意的是/双刃剑/赋能抓手”。"
            )
            kind = "cross_book_raft"

        prompts_meta.append(
            {
                "kind": kind,
                "student_user": student_user,
                "teacher_sys": teacher_sys,
                "is_simpo_pair": is_simpo_pair,
                "is_abstain": is_abstain,
            }
        )

    # Load vLLM strong teacher with graceful fallback
    try:
        from vllm import LLM, SamplingParams  # type: ignore

        llm_kwargs: Dict[str, Any] = {
            "model": cfg["teacher_model"],
            "dtype": "bfloat16",
            "max_model_len": 4096,
            "gpu_memory_utilization": 0.90,
            "trust_remote_code": True,
        }
        if cfg.get("teacher_quant"):
            llm_kwargs["quantization"] = cfg["teacher_quant"]
        print(f"[Phase A] Loading vLLM teacher: {cfg['teacher_model']} ...", flush=True)
        llm = LLM(**llm_kwargs)
        tok = llm.get_tokenizer()
        sp_good = SamplingParams(temperature=0.6, top_p=0.95, top_k=20, max_tokens=1100)
        sp_bad = SamplingParams(temperature=1.1, top_p=0.98, max_tokens=220)
        use_vllm = True
    except Exception as exc:
        print(f"[Phase A] vLLM teacher load failed ({exc}); falling back to Qwen/Qwen3-8B bfloat16 batched transformers.", flush=True)
        use_vllm = False
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        fb_name = "Qwen/Qwen3-8B"
        tok = AutoTokenizer.from_pretrained(fb_name, trust_remote_code=True)
        tok.padding_side = "left"
        if tok.pad_token is None:
            tok.pad_token = tok.eos_token
        mdl = AutoModelForCausalLM.from_pretrained(fb_name, torch_dtype=torch.bfloat16, device_map="auto")
        mdl.eval()

    chunk_sz = 200
    total_written = existing_synth
    simpo_written = sum(1 for _ in simpo_file.open(encoding="utf-8")) if simpo_file.is_file() else 0

    for start in range(0, len(prompts_meta), chunk_sz):
        if time.time() >= soft_deadline:
            print(f"[Phase A] Hit 45-min soft fuse! Flushed {total_written} synth samples + {simpo_written} SimPO pairs.", flush=True)
            break
        batch = prompts_meta[start : start + chunk_sz]
        rendered = [
            tok.apply_chat_template(
                [{"role": "system", "content": b["teacher_sys"]}, {"role": "user", "content": b["student_user"]}],
                tokenize=False,
                add_generation_prompt=True,
            )
            for b in batch
        ]

        if use_vllm:
            outs = llm.generate(rendered, sp_good)
            texts = [o.outputs[0].text.strip() for o in outs]
            # On-policy flawed rollout candidates for SimPO pairs
            simpo_indices = [idx for idx, b in enumerate(batch) if b["is_simpo_pair"]]
            bad_texts: Dict[int, str] = {}
            if simpo_indices:
                bad_prompts = [
                    tok.apply_chat_template(
                        [{"role": "system", "content": "请简短且笼统地回答，不要进行深度推理。"}, {"role": "user", "content": batch[idx]["student_user"]}],
                        tokenize=False,
                        add_generation_prompt=True,
                    )
                    for idx in simpo_indices
                ]
                bad_outs = llm.generate(bad_prompts, sp_bad)
                for idx, bo in zip(simpo_indices, bad_outs):
                    bad_texts[idx] = bo.outputs[0].text.strip()
        else:
            texts = []
            bad_texts = {}
            for sub in range(0, len(rendered), 8):
                enc = tok(rendered[sub : sub + 8], return_tensors="pt", padding=True, truncation=True, max_length=2048).to(mdl.device)
                with torch.no_grad():
                    gen = mdl.generate(**enc, max_new_tokens=640, do_sample=True, temperature=0.6, top_p=0.95)
                for gi in range(gen.shape[0]):
                    texts.append(tok.decode(gen[gi][enc["input_ids"].shape[1] :], skip_special_tokens=True).strip())

        with synth_file.open("a", encoding="utf-8") as fs, simpo_file.open("a", encoding="utf-8") as fp:
            for idx, (meta_item, txt) in enumerate(zip(batch, texts)):
                m = re.search(r"<think>([\s\S]*?)</think>", txt)
                if not m:
                    continue
                thk = m.group(1).strip()
                ans = (txt[: m.start()] + txt[m.end() :]).strip()
                if len(thk) < 20 or len(ans) < 20:
                    continue
                row = {
                    "source": f"vllm_teacher:{cfg['teacher_model'] if use_vllm else 'Qwen3-8B'}",
                    "bucket": "book_synth",
                    "kind": meta_item["kind"],
                    "use_thinking": True,
                    "user_text": meta_item["student_user"],
                    "think_text": thk,
                    "answer_text": ans,
                }
                fs.write(json.dumps(row, ensure_ascii=False) + "\n")
                total_written += 1
                if idx in bad_texts and len(bad_texts[idx]) >= 15 and bad_texts[idx] != ans:
                    fp.write(
                        json.dumps(
                            {
                                "prompt": meta_item["student_user"],
                                "chosen": ans,
                                "rejected": re.sub(r"<think>[\s\S]*?</think>", "", bad_texts[idx]).strip() or bad_texts[idx],
                            },
                            ensure_ascii=False,
                        )
                        + "\n"
                    )
                    simpo_written += 1
        print(f"[Phase A] Flushed checkpoint: total_synth={total_written}, simpo_pairs={simpo_written}", flush=True)


def phase_b_harvest_filter_mix(cfg: Dict[str, Any], meta: Dict[str, Any]) -> Dict[str, Any]:
    from datasets import load_dataset
    from transformers import AutoTokenizer

    flt = _load_filter_module()
    tok = AutoTokenizer.from_pretrained("unsloth/Qwen3-8B-unsloth-bnb-4bit", trust_remote_code=True)
    eval_suite_path = V50_WORK / "eval_suite_v50_locked.jsonl"
    eval_prompts = [json.loads(l)["question"] for l in eval_suite_path.read_text(encoding="utf-8").splitlines() if l.strip()]

    target_total = int(cfg["target_sft_total"])
    weak_dims = set(meta.get("weakest_2_dimensions") or [])
    base_ratios = {"deep_cot": 0.30, "book_synth": 0.15, "finance_math": 0.20, "natural_chat": 0.25, "knownpatch": 0.10}
    if "finance_math" in weak_dims:
        base_ratios["finance_math"] += 0.04
        base_ratios["natural_chat"] -= 0.04
    if "logic_traps" in weak_dims:
        base_ratios["deep_cot"] += 0.04
        base_ratios["natural_chat"] -= 0.04

    prov_entries: List[Dict[str, Any]] = []
    raw_by_bucket: Dict[str, List[Dict[str, Any]]] = {"deep_cot": [], "book_synth": [], "finance_math": [], "natural_chat": []}
    simpo_pairs: List[Dict[str, str]] = []

    # 1. Load real vLLM synthesized 42-book samples + On-Policy SimPO pairs
    synth_file = SYNTH_CACHE_DIR / "vllm_book_synth.jsonl"
    if synth_file.is_file():
        for ln in synth_file.read_text(encoding="utf-8").splitlines():
            if ln.strip():
                raw_by_bucket["book_synth"].append(json.loads(ln))
    prov_entries.append({"id": f"vllm_42books_synth ({cfg['teacher_model']})", "license": "Apache-2.0", "bucket": "book_synth", "sampled": len(raw_by_bucket["book_synth"]), "kept": len(raw_by_bucket["book_synth"]), "note": "42本真书云端vLLM强教师蒸馏（零假模板）"})

    onpol_file = SYNTH_CACHE_DIR / "vllm_onpolicy_simpo.jsonl"
    if onpol_file.is_file():
        for ln in onpol_file.read_text(encoding="utf-8").splitlines():
            if ln.strip():
                p = json.loads(ln)
                if p.get("prompt") and p.get("chosen") and p.get("rejected"):
                    simpo_pairs.append({"prompt": p["prompt"], "chosen": p["chosen"], "rejected": p["rejected"]})

    # 2. Stream open-source verified 2025-2026 datasets
    bucket_counts_needed = {b: int(target_total * r) for b, r in base_ratios.items() if b != "knownpatch"}
    specs_by_bucket: Dict[str, List[Dict[str, Any]]] = {"deep_cot": [], "finance_math": [], "natural_chat": [], "simpo": []}
    for sp in flt.VERIFIED_V5_DATASETS:
        specs_by_bucket[sp["bucket"]].append(sp)

    for bucket, specs in specs_by_bucket.items():
        per_spec = 2500 if bucket == "simpo" else max(400, int(bucket_counts_needed.get(bucket, 2000) * 1.4 / max(1, len(specs))))
        for sp in specs:
            sampled, kept_n = 0, 0
            try:
                ds_kwargs: Dict[str, Any] = {"split": sp["split"], "streaming": True}
                if sp.get("config"):
                    ds = load_dataset(sp["id"], sp["config"], **ds_kwargs)
                else:
                    ds = load_dataset(sp["id"], **ds_kwargs)
                for row in ds:
                    sampled += 1
                    adapted = flt.adapt_row(dict(row), sp)
                    if adapted is not None:
                        if bucket == "simpo":
                            if len(simpo_pairs) < 3500:
                                simpo_pairs.append({"prompt": adapted["prompt"], "chosen": adapted["chosen"], "rejected": adapted["rejected"]})
                                kept_n += 1
                        else:
                            raw_by_bucket[bucket].append(adapted)
                            kept_n += 1
                    if kept_n >= per_spec or sampled >= per_spec * 3:
                        break
                print(f"[Phase B] {sp['id']} -> sampled={sampled}, adapted={kept_n}", flush=True)
            except Exception as exc:
                print(f"[Phase B] SKIP {sp['id']}: {str(exc)[:140]}", flush=True)
            prov_entries.append({"id": sp["id"], "license": sp["license"], "bucket": bucket, "sampled": sampled, "kept": kept_n, "note": sp["adapter"]})

    # Optional time-bounded HF dynamic discovery (<= 90s)
    bonus = flt.discover_recent_bonus_datasets(timeout_sec=90)
    if bonus:
        print(f"[Phase B] Dynamic discovery candidates (logged): {bonus}", flush=True)

    # 3. Apply all 6 high-IQ filters across buckets
    all_raw = []
    for b, arr in raw_by_bucket.items():
        all_raw.extend(arr)
    filtered, fstats = flt.apply_six_high_iq_filters(
        all_raw,
        tokenizer=tok,
        max_seq_length=int(cfg["max_seq_length"]),
        eval_prompts=eval_prompts,
    )
    print(f"[Phase B] 6-gate filter stats: {json.dumps(fstats, ensure_ascii=False)}", flush=True)

    rng = random.Random(2026)
    rng.shuffle(filtered)
    n_val = min(400, max(50, int(len(filtered) * 0.03)))
    val_rows = filtered[:n_val]
    train_main = filtered[n_val:]

    # KnownPatch independent 10%
    kp_rows = [
        {"source": "knownpatch_v5", "bucket": "knownpatch", "use_thinking": False, "messages": [{"role": "user", "content": f"{q}\n/no_think"}, {"role": "assistant", "content": f"<think>\n\n</think>\n\n{a}"}]}
        for q, a in flt.KNOWNPATCH_ANCHORS_V5
    ]

    assert flt.verify_dual_mode_contract(train_main), "Dual-mode contract failed!"
    assert flt.verify_simpo_contract(simpo_pairs), "SimPO 3-column contract failed!"

    def _dump(path: Path, rows: List[Dict[str, Any]]):
        with path.open("w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")

    _dump(DATA_OUT_DIR / "train_main.jsonl", train_main)
    _dump(DATA_OUT_DIR / "train_knownpatch.jsonl", kp_rows)
    _dump(DATA_OUT_DIR / "val.jsonl", val_rows)
    _dump(DATA_OUT_DIR / "simpo_pairs.jsonl", simpo_pairs[:3500])
    flt.render_smart_provenance(prov_entries, DRIVE_OUT / "SMART_DATA_PROVENANCE.md")
    summary = {"train_main": len(train_main), "val": len(val_rows), "knownpatch": len(kp_rows), "simpo_pairs": min(len(simpo_pairs), 3500), "filter_stats": fstats}
    (DATA_OUT_DIR / "phase_b_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[Phase B] COMPLETE: {summary}", flush=True)
    return summary


def _sft_length_kwargs(limit: int) -> Dict[str, int]:
    """Return the sequence-length keyword accepted by the installed TRL.

    TRL 1.20 renamed ``SFTConfig.max_seq_length`` to ``max_length``.  Older
    Colab runtimes may still expose the old name, so inspect the live
    signature instead of hard-coding either one.
    """
    try:
        import inspect
        from trl import SFTConfig

        params = inspect.signature(SFTConfig.__init__).parameters
        if "max_length" in params:
            return {"max_length": int(limit)}
        if "max_seq_length" in params:
            return {"max_seq_length": int(limit)}
    except Exception:
        pass
    return {"max_length": int(limit)}


def _make_sft_trainer(**kwargs: Any):
    """Build SFTTrainer with the live TRL tokenizer/processing_class API.

    TRL 1.20 removed the ``tokenizer=`` constructor argument in favour of
    ``processing_class=``.  Keep the pipeline runnable on both old and new
    Colab runtimes.
    """
    import inspect
    from trl import SFTTrainer

    params = inspect.signature(SFTTrainer.__init__).parameters
    if "tokenizer" not in params and "processing_class" in params and "tokenizer" in kwargs:
        kwargs["processing_class"] = kwargs.pop("tokenizer")
    return SFTTrainer(**kwargs)


def _latest_checkpoint(directory: Path) -> str | None:
    """Return the newest Trainer ``checkpoint-<step>`` for mid-Phase-C resume."""
    candidates = []
    for path in directory.glob("checkpoint-*"):
        try:
            step = int(path.name.rsplit("-", 1)[1])
        except (IndexError, ValueError):
            continue
        candidates.append((step, path))
    if not candidates:
        return None
    return str(max(candidates, key=lambda item: item[0])[1])


def _train_with_resume(trainer: Any, checkpoint_dir: Path):
    ckpt = _latest_checkpoint(checkpoint_dir)
    if ckpt:
        print(f"[Resume] {checkpoint_dir.name}: resuming from {ckpt}", flush=True)
    return trainer.train(resume_from_checkpoint=ckpt)


def _sft_warmup_kwargs(ratio: float) -> Dict[str, float]:
    """Return the warmup keyword accepted by the installed transformers/TRL.

    transformers 5.x removed ``TrainingArguments.warmup_ratio``; the new
    ``warmup_steps`` accepts a float < 1 as the same ratio.  Older runtimes
    only know ``warmup_ratio``.
    """
    try:
        import inspect
        from trl import SFTConfig

        params = inspect.signature(SFTConfig.__init__).parameters
        if "warmup_ratio" in params:
            return {"warmup_ratio": float(ratio)}
        if "warmup_steps" in params:
            return {"warmup_steps": float(ratio)}
    except Exception:
        pass
    return {"warmup_steps": float(ratio)}


def _require_phase_c_inputs() -> None:
    required = [
        DATA_OUT_DIR / "train_main.jsonl",
        DATA_OUT_DIR / "val.jsonl",
        DATA_OUT_DIR / "train_knownpatch.jsonl",
        DATA_OUT_DIR / "simpo_pairs.jsonl",
    ]
    missing = [str(p) for p in required if not p.is_file()]
    if missing:
        raise FileNotFoundError(
            "Phase C needs Phase A/B outputs. Missing:\n  - " + "\n  - ".join(missing)
        )


def _maybe_skip_install(enabled: bool) -> None:
    if not enabled:
        return
    print("[Pipeline] --skip-install set: reusing already-installed packages.", flush=True)


def phase_c_smoke_and_train(cfg: Dict[str, Any]) -> None:
    import torch
    from datasets import concatenate_datasets, load_dataset
    from transformers import EarlyStoppingCallback
    from trl import SFTConfig, SFTTrainer
    from unsloth import FastLanguageModel
    from unsloth.chat_templates import train_on_responses_only

    try:
        from trl import CPOConfig, CPOTrainer
    except ImportError:
        from trl.experimental.cpo import CPOConfig, CPOTrainer

    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name="unsloth/Qwen3-8B-unsloth-bnb-4bit",
        max_seq_length=int(cfg["max_seq_length"]),
        dtype=None,
        load_in_4bit=True,
    )
    model = FastLanguageModel.get_peft_model(
        model,
        r=int(cfg["lora_r"]),
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        lora_alpha=int(cfg["lora_alpha"]),
        lora_dropout=0,
        bias="none",
        use_gradient_checkpointing="unsloth",
        random_state=2026,
    )

    def _fmt(batch):
        return {"text": [tokenizer.apply_chat_template(m, tokenize=False, add_generation_prompt=False) for m in batch["messages"]]}

    ds_main = load_dataset("json", data_files=str(DATA_OUT_DIR / "train_main.jsonl"), split="train").map(_fmt, batched=True)
    ds_val = load_dataset("json", data_files=str(DATA_OUT_DIR / "val.jsonl"), split="train").map(_fmt, batched=True)
    ds_kp = load_dataset("json", data_files=str(DATA_OUT_DIR / "train_knownpatch.jsonl"), split="train").map(_fmt, batched=True)

    # Mandatory 5-step smoke test + label mask verification
    smoke_trainer = _make_sft_trainer(
        model=model,
        tokenizer=tokenizer,
        train_dataset=ds_main.select(range(min(16, len(ds_main)))),
        args=SFTConfig(
            output_dir="/tmp/leobiz_v50_smoke",
            dataset_text_field="text",
            **_sft_length_kwargs(int(cfg["max_seq_length"])),
            per_device_train_batch_size=1,
            gradient_accumulation_steps=2,
            max_steps=5,
            learning_rate=float(cfg["lr_1a"]),
            bf16=True,
            logging_steps=1,
            report_to="none",
        ),
    )
    smoke_trainer = train_on_responses_only(
        smoke_trainer,
        instruction_part="<|im_start|>user\n",
        response_part="<|im_start|>assistant\n",
    )
    sample_row = smoke_trainer.train_dataset[0]
    labels = sample_row["labels"]
    n_masked = sum(1 for x in labels if x == -100)
    n_valid = sum(1 for x in labels if x != -100)
    print(f"[Smoke Audit] labels total={len(labels)}, masked(-100)={n_masked}, assistant_valid={n_valid}", flush=True)
    assert n_masked > 0 and n_valid > 0, "Label masking broken!"
    smoke_res = smoke_trainer.train()
    assert torch.isfinite(torch.tensor(smoke_res.training_loss)), f"Smoke NaN loss: {smoke_res.training_loss}"
    print(f"[Smoke PASS] 5-step loss={smoke_res.training_loss:.4f}", flush=True)

    # Stage 1A: Full-linear LoRA SFT
    sft_args = SFTConfig(
        output_dir=str(CKPT_DIR / "stage1a"),
        dataset_text_field="text",
        **_sft_length_kwargs(int(cfg["max_seq_length"])),
        packing=True,
        per_device_train_batch_size=int(cfg["bs"]),
        gradient_accumulation_steps=int(cfg["grad_accum"]),
        max_steps=int(cfg["max_steps_cap"]),
        learning_rate=float(cfg["lr_1a"]),
        lr_scheduler_type="cosine",
        **_sft_warmup_kwargs(0.05),
        optim="adamw_8bit",
        bf16=True,
        logging_steps=10,
        eval_strategy="steps",
        eval_steps=100,
        save_strategy="steps",
        # transformers requires save_steps to be a round multiple of eval_steps
        # whenever load_best_model_at_end=True (150 % 100 would raise).
        save_steps=200,
        save_total_limit=2,
        load_best_model_at_end=True,
        report_to="none",
        seed=2026,
    )
    t1a = _make_sft_trainer(
        model=model, tokenizer=tokenizer, train_dataset=ds_main, eval_dataset=ds_val,
        args=sft_args, callbacks=[EarlyStoppingCallback(early_stopping_patience=3)],
    )
    t1a = train_on_responses_only(t1a, instruction_part="<|im_start|>user\n", response_part="<|im_start|>assistant\n")
    r1a = _train_with_resume(t1a, CKPT_DIR / "stage1a")
    model.save_pretrained(str(ADAPTER_DIR / "stage1a_best"))
    tokenizer.save_pretrained(str(ADAPTER_DIR / "stage1a_best"))
    print(f"[Stage 1A DONE] loss={r1a.training_loss:.4f} steps={t1a.state.global_step}", flush=True)

    # Stage 1B: ACL 2026 KnownPatch independent annealing
    replay = ds_main.shuffle(seed=2026).select(range(min(len(ds_main), len(ds_kp))))
    ds_1b = concatenate_datasets([ds_kp, replay]).shuffle(seed=2026)
    anneal_steps = max(15, int(t1a.state.global_step * 0.10))
    t1b = _make_sft_trainer(
        model=model, tokenizer=tokenizer, train_dataset=ds_1b,
        args=SFTConfig(
            output_dir=str(CKPT_DIR / "stage1b_knownpatch"),
            dataset_text_field="text",
            **_sft_length_kwargs(int(cfg["max_seq_length"])),
            per_device_train_batch_size=int(cfg["bs"]),
            gradient_accumulation_steps=int(cfg["grad_accum"]),
            max_steps=anneal_steps,
            learning_rate=2e-5,
            lr_scheduler_type="linear",
            optim="adamw_8bit",
            bf16=True,
            logging_steps=5,
            save_total_limit=2,
            report_to="none",
        ),
    )
    t1b = train_on_responses_only(t1b, instruction_part="<|im_start|>user\n", response_part="<|im_start|>assistant\n")
    _train_with_resume(t1b, CKPT_DIR / "stage1b_knownpatch")
    model.save_pretrained(str(ADAPTER_DIR / "stage1b_knownpatch"))
    print(f"[Stage 1B DONE] anneal_steps={anneal_steps}", flush=True)

    # Stage 2: Reference-free Pure SimPO
    ds_simpo = load_dataset("json", data_files=str(DATA_OUT_DIR / "simpo_pairs.jsonl"), split="train")
    t2 = CPOTrainer(
        model=model,
        args=CPOConfig(
            output_dir=str(CKPT_DIR / "stage2_simpo"),
            loss_type="simpo",
            cpo_alpha=0.0,
            beta=2.0,
            simpo_gamma=0.5,
            learning_rate=5e-7,
            per_device_train_batch_size=1,
            gradient_accumulation_steps=8,
            num_train_epochs=1,
            max_length=min(2048, int(cfg["max_seq_length"])),
            optim="adamw_8bit",
            bf16=True,
            logging_steps=10,
            save_steps=150,
            save_total_limit=2,
            report_to="none",
        ),
        train_dataset=ds_simpo,
        processing_class=tokenizer,
    )
    r2 = _train_with_resume(t2, CKPT_DIR / "stage2_simpo")
    model.save_pretrained(str(ADAPTER_DIR / "stage2_simpo"))
    tokenizer.save_pretrained(str(ADAPTER_DIR / "stage2_simpo"))
    print(f"[Stage 2 SimPO DONE] loss={r2.training_loss:.4f}", flush=True)

    # Eval on locked 20-question suite
    FastLanguageModel.for_inference(model)
    suite_candidates = [
        V50_WORK / "eval_suite_v50_locked.jsonl",
        Path(__file__).resolve().parent / "eval_suite_v50_locked.jsonl",
        DATA_OUT_DIR / "eval_suite_v50_locked.jsonl",
    ]
    suite_path = next((p for p in suite_candidates if p.is_file()), None)
    if suite_path is None:
        raise FileNotFoundError(f"eval_suite_v50_locked.jsonl not found in {[str(p) for p in suite_candidates]}")
    suite = [json.loads(l) for l in suite_path.read_text(encoding="utf-8").splitlines() if l.strip()]
    lines = ["# LeoBiz v5.0 满血 8B 验收报告 (eval_report_v50.md)", "", f"- GPU: `{cfg['gpu_name']}`", f"- Stage 1A loss: `{r1a.training_loss:.4f}` | SimPO loss: `{r2.training_loss:.4f}`", ""]
    for q in suite[:20]:
        is_t = q["mode"] != "casual"
        enc = tokenizer.apply_chat_template(
            [{"role": "user", "content": q["question"] + ("\n/think" if is_t else "\n/no_think")}],
            tokenize=True, add_generation_prompt=True, return_tensors="pt",
        )
        # transformers 5.x returns BatchEncoding for tokenize=True; older
        # versions returned a bare Tensor. Normalize both.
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
            max_new_tokens=320 if is_t else 140,
            do_sample=True,
            temperature=0.6 if is_t else 0.7,
            top_p=0.95 if is_t else 0.8,
            top_k=20,
        )
        txt = tokenizer.decode(out[0][inp.shape[1] :], skip_special_tokens=True).strip()
        lines.append(f"### {q['id']} (`{q['dim']}`)\n{txt[:360]}\n")
    (EXPORT_DIR / "eval_report_v50.md").write_text("\n".join(lines), encoding="utf-8")

    # Export GGUF (checks sibling _gguf dir for Unsloth 2026.12)
    tmp_gguf = Path("/tmp/gguf_v50_build")
    shutil.rmtree(tmp_gguf, ignore_errors=True)
    shutil.rmtree(Path(str(tmp_gguf) + "_gguf"), ignore_errors=True)
    tmp_gguf.mkdir(parents=True, exist_ok=True)
    quant = "q4_k_xl"
    try:
        model.save_pretrained_gguf(str(tmp_gguf), tokenizer, quantization_method="q4_k_xl")
    except Exception as exc:
        print(f"[GGUF] q4_k_xl fallback -> q4_k_m: {exc}", flush=True)
        quant = "q4_k_m"
        model.save_pretrained_gguf(str(tmp_gguf), tokenizer, quantization_method="q4_k_m")
    gguf_dirs = [d for d in (tmp_gguf, Path(str(tmp_gguf) + "_gguf")) if d.exists()]
    ggufs = sorted([f for d in gguf_dirs for f in d.rglob("*.gguf")], key=lambda p: p.stat().st_size, reverse=True)
    assert ggufs, "No GGUF found!"
    fname = "LeoBiz-8B-v50-Full-UD-Q4_K_XL.gguf" if quant == "q4_k_xl" else "LeoBiz-8B-v50-Full-Q4_K_M.gguf"
    shutil.move(str(ggufs[0]), str(EXPORT_DIR / fname))
    shutil.rmtree(tmp_gguf, ignore_errors=True)
    shutil.rmtree(Path(str(tmp_gguf) + "_gguf"), ignore_errors=True)
    (EXPORT_DIR / "Modelfile").write_text(
        f'FROM ./{fname}\nPARAMETER temperature 0.6\nPARAMETER top_p 0.95\nPARAMETER top_k 20\nPARAMETER stop "<|im_end|>"\nPARAMETER stop "<|endoftext|>"\n',
        encoding="utf-8",
    )
    print(f"[EXPORT DONE] {EXPORT_DIR / fname}", flush=True)


def _parse_args(argv: List[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="LeoBiz v5.0 cloud pipeline")
    parser.add_argument(
        "--phase",
        choices=["all", "a", "b", "c"],
        default="all",
        help="Run all phases (default), or only one phase. Use 'c' to resume after Phase A/B.",
    )
    parser.add_argument(
        "--skip-install",
        action="store_true",
        help="Do not pip-install dependencies (useful when the Colab runtime is already prepared).",
    )
    parser.add_argument("--worker-phase-a", action="store_true", help=argparse.SUPPRESS)
    return parser.parse_args(argv)


def main(argv: List[str] | None = None) -> None:
    args = _parse_args(sys.argv[1:] if argv is None else argv)

    if args.worker_phase_a:
        meta = _unzip_essence()
        cfg = detect_gpu_profile()
        _phase_a_vllm_synth_worker(cfg, meta)
        return

    cfg = detect_gpu_profile()
    print(f"=== LeoBiz v5.0 CLOUD PIPELINE START | phase={args.phase} | GPU={cfg['gpu_name']} ({cfg['vram_gb']} GB) profile={cfg['profile']} ===", flush=True)

    meta: Dict[str, Any] | None = None
    if args.phase in ("all", "a", "b"):
        meta = _unzip_essence()

    if args.phase in ("all", "a"):
        # Install vLLM first for Phase A isolated subprocess.
        _maybe_skip_install(args.skip_install)
        if not args.skip_install:
            subprocess.run([sys.executable, "-m", "pip", "install", "-q", "vllm", "datasets>=3.4.1,<5.0.0", "transformers", "huggingface_hub"], check=False)
        subprocess.run([sys.executable, "-u", __file__, "--worker-phase-a"], check=True)
        gc.collect()

    if args.phase in ("all", "b"):
        assert meta is not None
        # Phase B: Streaming harvest + 6-gate filter + dynamic boost.
        phase_b_harvest_filter_mix(cfg, meta)

    if args.phase in ("all", "c"):
        _require_phase_c_inputs()
        # Install aligned unsloth + unsloth-zoo for Phase C.
        _maybe_skip_install(args.skip_install)
        if not args.skip_install:
            subprocess.run([sys.executable, "-m", "pip", "install", "-q", "--no-cache-dir", "unsloth", "unsloth-zoo", "datasets>=3.4.1,<5.0.0", "trl>=0.15.0", "peft", "bitsandbytes", "accelerate"], check=True)
        phase_c_smoke_and_train(cfg)


if __name__ == "__main__":
    main()
