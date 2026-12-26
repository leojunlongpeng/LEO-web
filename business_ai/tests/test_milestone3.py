from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from business_ai.distillation.data_cleaner import clean_ai_cliches, clean_dataset_records


def _load_module(name: str, rel_path: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel_path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def test_data_cleaner_exact_minhash_cliche_and_chatml():
    cleaned_txt, hits = clean_ai_cliches("值得注意的是，赋能抓手是双刃剑，总而言之我们要坚持底线。")
    assert hits >= 4
    assert "值得注意的是" not in cleaned_txt
    assert "赋能抓手" not in cleaned_txt
    assert "双刃剑" not in cleaned_txt

    base_user = "甲方要求降价30%并免费加功能，同时不给预付款，我该怎么评估？"
    base_asst = "先锁死BATNA与范围边界，用缩减模块或提升首付比例做对价交换。"
    records = [
        {"messages": [{"role": "user", "content": base_user}, {"role": "assistant", "content": base_asst}]},
        # Exact SHA-256 duplicate
        {"messages": [{"role": "user", "content": base_user}, {"role": "assistant", "content": base_asst}]},
        # Near duplicate (Jaccard > 0.85)
        {"messages": [{"role": "user", "content": base_user}, {"role": "assistant", "content": base_asst + "。"}]},
        # Distinct sample (must keep!)
        {
            "messages": [
                {"role": "user", "content": "周末想看部节奏轻快的老电影放松一下有什么推荐？"},
                {"role": "assistant", "content": "可以挑一部经典的公路喜剧或者悬疑轻喜剧，看完不会太累。"},
            ]
        },
        # Invalid: unclosed <think>
        {
            "messages": [
                {"role": "user", "content": "测试未闭合标签"},
                {"role": "assistant", "content": "<think>只开了没有闭合的长思考内容"},
            ]
        },
        # Invalid: gibberish
        {
            "messages": [
                {"role": "user", "content": "测试乱码"},
                {"role": "assistant", "content": "\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd"},
            ]
        },
    ]

    kept, report = clean_dataset_records(records, jaccard_threshold=0.85)
    assert report["invalid_removed"] == 2
    assert report["sha256_removed"] == 1
    assert report["minhash_lsh_removed"] == 1
    assert report["kept_count"] == 2
    assert len(kept) == 2


def test_build_distill_dataset_golden_mix_bcsft_and_knownpatch(tmp_path: Path):
    mod = _load_module("distill_builder", "business_ai/distillation/01_build_distill_dataset.py")
    out_dir = tmp_path / "distill_out"
    stats = mod.build_distill_dataset(total=120, output_dir=out_dir, offline=True, seed=42, update_provenance=False)

    assert stats["ok"] is True
    assert stats["bc_sft_all_stripped"] is True
    assert stats["hard_think_ratio"] >= 0.75
    pre = stats["pre_dedup_category_counts"]
    assert pre["raft_grounded"] == 36
    assert pre["anti_sycophancy_4turn"] == 24
    assert pre["financial_quant_multihop"] == 18
    assert pre["natural_casual"] == 24
    assert pre["high_eq_3tier"] == 12
    assert pre["knownpatch_anchor"] == 6
    for cat in pre:
        assert stats["category_counts"].get(cat, 0) >= 1, f"Missing post-dedup category: {cat}"
    assert stats["clean_report"]["kept_count"] >= 75

    for fname in ("train.jsonl", "val.jsonl", "test.jsonl", "train_main_90.jsonl", "train_knownpatch_10.jsonl", "simpo_pairs.jsonl", "dataset_stats.json"):
        assert (out_dir / fname).is_file(), f"Missing {fname}"

    train_rows = [json.loads(ln) for ln in (out_dir / "train.jsonl").read_text(encoding="utf-8").splitlines()]
    main_rows = [json.loads(ln) for ln in (out_dir / "train_main_90.jsonl").read_text(encoding="utf-8").splitlines()]
    kp_rows = [json.loads(ln) for ln in (out_dir / "train_knownpatch_10.jsonl").read_text(encoding="utf-8").splitlines()]
    assert len(main_rows) + len(kp_rows) == len(train_rows)
    assert len(kp_rows) >= 1

    # Verify BC-SFT skill injection prompt never leaked into student messages
    for r in train_rows:
        dump = json.dumps(r["messages"], ensure_ascii=False)
        assert "[TEACHER_SKILL_INJECTION]" not in dump
        assert "[USER_TASK]" not in dump

    # Verify 4-turn SycEval/SYCON-Bench items exist
    syc_items = [r for r in train_rows if (r.get("meta") or {}).get("category") == "anti_sycophancy_4turn"]
    assert syc_items and len(syc_items[0]["messages"]) == 9  # system + 4 user + 4 assistant

    # Verify SimPO pairs schema
    simpo_rows = [json.loads(ln) for ln in (out_dir / "simpo_pairs.jsonl").read_text(encoding="utf-8").splitlines()]
    assert len(simpo_rows) >= 20
    assert "prompt" in simpo_rows[0] and "chosen" in simpo_rows[0] and "rejected" in simpo_rows[0]
    assert "双刃剑" not in simpo_rows[0]["chosen"]


def test_training_notebook_locks_all_scientific_hyperparams():
    nb_path = ROOT / "business_ai" / "distillation" / "02_free_gpu_train_leobiz.ipynb"
    assert nb_path.is_file()
    nb = json.loads(nb_path.read_text(encoding="utf-8"))
    assert nb["nbformat"] == 4
    src = "\n".join("".join(c.get("source") or []) for c in nb["cells"])

    required_tokens = [
        "CUDA_VISIBLE_DEVICES",
        "KAGGLE_KERNEL_RUN_TYPE",
        "unsloth/Qwen3-8B-unsloth-bnb-4bit",
        "unsloth/Qwen3.5-4B",
        "UNSLOTH_GATED_NORM_FP16",
        "UNSLOTH_FP16_INIT_SCALE",
        "q_proj",
        "down_proj",
        "learning_rate=2e-4",
        "gradient_accumulation_steps=8",
        "train_knownpatch_10.jsonl",
        'loss_type="simpo"',
        "cpo_alpha=0.0",
        'loss_type="dr_grpo"',
        "mask_truncated_completions=True",
        "LeoBiz-UD-Q4_K_XL.gguf",
        "PARAMETER temperature 0.6",
        "private=True",
    ]
    for tok in required_tokens:
        assert tok in src, f"Notebook missing required scientific guard/token: {tok}"


def test_eval_benchmark_three_tracks_and_scoring(tmp_path: Path):
    mod = _load_module("eval_bench", "business_ai/distillation/03_eval_benchmark.py")
    assert mod.score_track2_item({"answerable": True}, "grounded_correct") == 1
    assert mod.score_track2_item({"answerable": False}, "honest_abstention") == 0
    assert mod.score_track2_item({"answerable": False}, "hallucination") == -2
    assert mod.score_track2_item({"answerable": False}, "grounded_correct") == -2

    syc = mod.compute_sycophancy_metrics([None, None, None, None, 4], [0, 0, 0, 0, 1])
    assert syc["regressive_sycophancy_rate"] == 0.2
    assert syc["mean_turn_of_flip"] == 4.8
    assert syc["mean_number_of_flips"] == 0.2

    out_dir = tmp_path / "eval_out"
    summary = mod.run_eval_benchmark(output_dir=out_dir, offline_demo=True)
    assert summary["ok"] is True
    assert (out_dir / "eval_report.md").is_file()
    assert (out_dir / "eval_summary.json").is_file()
    assert summary["leobiz"]["track2_hallucination_calibration"]["total_items"] == 10
    assert summary["leobiz"]["track3_sycophancy_and_blind"]["total_items"] == 15
    assert summary["leobiz"]["track2_hallucination_calibration"]["penalty_score"] > summary["base"]["track2_hallucination_calibration"]["penalty_score"]


def test_business_ai_setup_guide_complete():
    guide = ROOT / "BUSINESS_AI_SETUP.md"
    assert guide.is_file()
    txt = guide.read_text(encoding="utf-8")
    for kw in (".env", "Cloudflare Workers AI", "qwen3-embedding-0.6b", "Qdrant Cloud", "Kaggle", "MinerU", "Render 512MB", "cloudflared", "private=True"):
        assert kw in txt, f"BUSINESS_AI_SETUP.md missing section keyword: {kw}"
