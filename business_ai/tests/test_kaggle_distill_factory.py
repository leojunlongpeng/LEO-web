from __future__ import annotations

import importlib
import json
import sys
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

cleaner = importlib.import_module("business_ai.kaggle_distill_factory.03_clean_dedup_mixer")
distiller = importlib.import_module("business_ai.kaggle_distill_factory.04_multi_teacher_distiller")


def test_teacher_registry_licenses_and_offline_guard():
    assert distiller.validate_teacher_registry() is True
    with pytest.raises(ValueError):
        distiller.validate_teacher_registry(
            [{"teacher_id": "bad-model", "license": "proprietary", "offline_allowed": False}]
        )
    with pytest.raises(ValueError):
        distiller.validate_teacher_registry(
            [{"teacher_id": "ByteDance-Seed/Seed-OSS-36B-Instruct", "license": "Apache-2.0", "offline_allowed": True}]
        )


def test_bcsft_strip_rejection_sampling_and_refusal():
    prompt = "问题：客户压价 20%\n\n[元认知行为卡参考 - 仅供教师思考]\n- batna 谈判底牌\n[/元认知行为卡参考]"
    stripped, did = distiller.strip_bcsft_behavior_cards(prompt)
    assert did is True
    assert "元认知行为卡参考" not in stripped
    assert "客户压价 20%" in stripped

    good_sc, good_iss = distiller.score_teacher_response(
        "现有资料证据不足，无法确认具体金额，建议先核实原始合同条款。",
        "第三人称审计：候选切片未提供直接条款和主体数据，应坦诚拒答避免幻觉。",
        require_thinking=True,
        expect_refusal=True,
    )
    assert good_sc >= 8.0 and not good_iss

    bad_sc, bad_iss = distiller.score_teacher_response(
        "值得注意的是，这是双刃剑，总而言之肯定没问题。",
        "",
        require_thinking=True,
        expect_refusal=True,
    )
    assert bad_sc < 4.0
    assert any("ai_cliche" in x for x in bad_iss)
    assert "missed_refusal_calibration" in bad_iss


def test_dedup_exact_and_minhash_fuzzy():
    recs = [
        {"user_text": "如何分析一家制造业企业的经营性现金流与净利润背离原因？", "answer_text": "重点核对存货周转、应收账款账龄以及资本化研发支出变化。"},
        {"user_text": "如何分析一家制造业企业的经营性现金流与净利润背离原因？", "answer_text": "重点核对存货周转、应收账款账龄以及资本化研发支出变化。"},  # exact dup
        {"user_text": "如何分析一家制造业企业的经营性现金流与净利润背离原因？", "answer_text": "重点核对存货周转、应收账款账龄以及资本化研发支出变化！"},  # fuzzy near-dup (>0.85)
        {"user_text": "周末想去公园散步放松一下有什么推荐路线吗？", "answer_text": "可以绕着湖边走一圈，找张长椅晒半小时太阳喝杯热美式。"},
    ]
    kept, stats = cleaner.dedup_exact_and_minhash(recs, jaccard_threshold=0.85)
    assert stats["exact_dropped"] == 1
    assert stats["fuzzy_dropped"] == 1
    assert len(kept) == 2


def test_eval_decontamination(tmp_path: Path):
    eval_file = tmp_path / "ceval.jsonl"
    eval_file.write_text(
        json.dumps({"row": {"question": "某上市公司 2024 年营收 10 亿元，净利润 2 亿元，其净利率是多少？"}}, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    idx = cleaner.load_eval_decontamination_index(tmp_path)
    recs = [
        {"user_text": "某上市公司 2024 年营收 10 亿元，净利润 2 亿元，其净利率是多少？", "answer_text": "20%。"},
        {"user_text": "解释一下毛利率与净利率的主要差异。", "answer_text": "毛利率只扣直接成本。"},
    ]
    kept, dropped = cleaner.decontaminate_against_eval(recs, idx)
    assert dropped == 1
    assert len(kept) == 1
    assert "毛利率" in kept[0]["user_text"]


def test_quality_filter_cliche_and_unclosed_think():
    recs = [
        {"user_text": "问题一足够长", "think_text": "", "answer_text": "值得注意的是，这是双刃剑。"},
        {"user_text": "问题二足够长", "think_text": "", "answer_text": "<think>未闭合的思考内容"},
        {"user_text": "问题三足够长", "think_text": "", "answer_text": "直接先看现金流承受边界和最坏情形损益。"},
    ]
    kept, stats = cleaner.quality_and_cliche_filter(recs)
    assert stats["ai_cliche"] == 1
    assert stats["unclosed_think"] == 1
    assert len(kept) == 1


def test_qwen3_dual_mode_protocol():
    t_item = cleaner.format_qwen3_dual_mode(
        {
            "source": "s",
            "category": "top_zh_cot_distill",
            "use_thinking": True,
            "user_text": "分析甲方压价策略",
            "think_text": "先核查底线成本和替代筹码。",
            "answer_text": "要求同步缩减交付范围。",
        }
    )
    assert t_item["messages"][0]["content"].endswith("/think")
    assert t_item["messages"][1]["content"].startswith("<think>\n先核查底线")
    assert cleaner.verify_chatml_dual_mode(t_item) is True

    n_item = cleaner.format_qwen3_dual_mode(
        {
            "source": "s",
            "category": "natural_chat",
            "use_thinking": False,
            "user_text": "今天好累聊两句",
            "think_text": "ignored",
            "answer_text": "辛苦啦，先喝口水歇会儿。",
        }
    )
    assert n_item["messages"][0]["content"].endswith("/no_think")
    assert n_item["messages"][1]["content"].startswith("<think>\n\n</think>\n\n")
    assert cleaner.verify_chatml_dual_mode(n_item) is True


def test_golden_mix_outputs_and_kaggle_private_pack(tmp_path: Path):
    pkg = cleaner.package_kaggle_private_dataset(out_dir=tmp_path)
    assert pkg["isPrivate"] is True
    meta = json.loads((tmp_path / "dataset-metadata.json").read_text(encoding="utf-8"))
    assert meta["isPrivate"] is True
    with zipfile.ZipFile(pkg["zip_path"], "r") as zf:
        assert "dataset-metadata.json" in zf.namelist()


def test_kaggle_master_trainer_notebook_contract():
    nb_path = ROOT / "business_ai" / "kaggle_distill_factory" / "05_kaggle_t4_master_trainer.ipynb"
    assert nb_path.is_file()
    nb = json.loads(nb_path.read_text(encoding="utf-8"))
    assert nb["nbformat"] == 4
    assert len(nb["cells"]) >= 8

    all_src = "\n".join("".join(c.get("source", [])) for c in nb["cells"])
    required_markers = [
        'CUDA_VISIBLE_DEVICES"] = "0"',
        "/tmp/hf_cache",
        "/tmp/gguf_build",
        "save_total_limit=2",
        "train_on_responses_only",
        "<|im_start|>user\\n",
        "<|im_start|>assistant\\n",
        "train_knownpatch",
        "learning_rate=2e-5",
        'loss_type="simpo"',
        "cpo_alpha=0.0",
        'loss_type="dr_grpo"',
        "mask_truncated_completions=True",
        "q4_k_xl",
        "q4_k_m",
        "private=True",
    ]
    for marker in required_markers:
        assert marker in all_src, f"Missing marker in notebook: {marker}"
    assert "private=False" not in all_src


def test_kaggle_playbook_covers_five_steps():
    pb_path = ROOT / "business_ai" / "kaggle_distill_factory" / "KAGGLE_DISTILL_PLAYBOOK.md"
    assert pb_path.is_file()
    txt = pb_path.read_text(encoding="utf-8")
    for step in ("第 1 步", "第 2 步", "第 3 步", "第 4 步", "第 5 步", "ollama create leobiz -f Modelfile"):
        assert step in txt


def test_colab_pro_8b_notebook_and_upgrade_script():
    import ast
    import subprocess

    nb_path = ROOT / "business_ai" / "kaggle_distill_factory" / "06_colab_pro_leobiz_8b_trainer.ipynb"
    assert nb_path.is_file()
    nb = json.loads(nb_path.read_text(encoding="utf-8"))
    assert nb["nbformat"] == 4
    code_cells = [c for c in nb["cells"] if c["cell_type"] == "code"]
    assert len(code_cells) >= 8
    for i, c in enumerate(code_cells, 1):
        ast.parse("".join(c.get("source", [])), filename=f"colab_cell_{i}.py")

    src = "\n".join("".join(c.get("source", [])) for c in nb["cells"])
    for marker in (
        "drive.mount",
        "LeoBiz_v35_Output",
        "A100",
        "L4",
        "USE_BF16, USE_FP16 = True, False",
        'loss_type="simpo"',
        "cpo_alpha=0.0",
        "LeoBiz-8B-UD-Q4_K_XL.gguf",
        "EXPORT_HF_FOR_MLX",
        "private=True",
    ):
        assert marker in src, f"Missing marker in Colab Pro 8B notebook: {marker}"
    assert "private=False" not in src

    sh_path = ROOT / "business_ai" / "scripts" / "upgrade_to_8b_brain.sh"
    assert sh_path.is_file()
    chk = subprocess.run(["bash", "-n", str(sh_path)], capture_output=True, text=True)
    assert chk.returncode == 0, chk.stderr


def test_v50_high_iq_filter_and_schema_adapters():
    flt = importlib.import_module("business_ai.kaggle_distill_factory.07_high_iq_filter_pipeline")
    # Ensure banned datasets are excluded
    ids = {x["id"] for x in flt.VERIFIED_V5_DATASETS}
    assert "nvidia/Nemotron-RL-Finance-Tool-Calling-v1" not in ids
    assert "nvidia/Nemotron-SFT-Multilingual-v2" not in ids
    assert "nvidia/Nemotron-SpecializedDomains-Finance-v1" in ids
    assert "nvidia/Nemotron-SFT-Instruction-Following-Chat-v4" in ids

    # Check AM-R1 verify_score >= 0.9 gate
    spec_am = next(x for x in flt.VERIFIED_V5_DATASETS if x["adapter"] == "am_r1_0528")
    assert flt.adapt_row({"info": {"verify_score": 0.5}, "conversations": [{"value": "q"}, {"value": "<think>t</think>a"}]}, spec_am) is None
    ok_am = flt.adapt_row({"info": {"verify_score": 0.95}, "conversations": [{"value": "解释现金流"}, {"value": "<think>一步一步推演现金流定义与构成差异</think>\n现金流是实际进出的现金。"}]}, spec_am)
    assert ok_am is not None and ok_am["use_thinking"] is True

    # Check Nemotron-SFT-Chat-v4 train_turns_mask & reasoning strip -> /no_think
    spec_chat = next(x for x in flt.VERIFIED_V5_DATASETS if x["adapter"] == "nemotron_chat_v4")
    c_out = flt.adapt_row(
        {
            "messages": [
                {"role": "user", "content": "今天好累呀"},
                {"role": "assistant", "content": "<think>思考中</think>辛苦啦，喝口水歇会儿！"},
            ],
            "metadata": {"train_turns_mask": [False, True]},
        },
        spec_chat,
    )
    assert c_out is not None and c_out["use_thinking"] is False and "<think>" not in c_out["answer_text"]

    # Check 6-gate filter: dedup + decontam + cliché + dual-mode contract
    kept, stats = flt.apply_six_high_iq_filters(
        [
            ok_am,
            ok_am,  # exact dup
            c_out,
            {"source": "bad", "bucket": "natural_chat", "use_thinking": False, "user_text": "你好", "think_text": "", "answer_text": "值得注意的是，这是双刃剑"},
            {"source": "leak", "bucket": "deep_cot", "use_thinking": True, "user_text": "一艘船停在海港里，梯子离海面20厘米", "think_text": "船跟着涨潮上升所以还是20厘米不变", "answer_text": "答案是还是20厘米不变"},
        ],
        eval_prompts=["一艘船停在海港里，梯子离海面20厘米"],
        max_seq_length=2048,
    )
    assert stats["dropped_exact_dup"] == 1
    assert stats["dropped_format_cliche"] == 1
    assert stats["dropped_decontam"] == 1
    assert len(kept) == 2
    assert flt.verify_dual_mode_contract(kept) is True



def test_v50_cloud_pipeline_sftconfig_compat_and_phase_c_resume():
    """TRL 1.20 renamed SFTConfig.max_seq_length -> max_length.

    Guard all SFTConfig calls in the v5.0 Colab pipeline and ensure Phase C can
    be resumed without re-running Phase A/B.
    """
    import ast

    path = ROOT / "business_ai" / "kaggle_distill_factory" / "08_colab_v50_cloud_pipeline.py"
    src = path.read_text(encoding="utf-8")
    tree = ast.parse(src)

    sft_calls = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and (
            (isinstance(node.func, ast.Name) and node.func.id == "SFTConfig")
            or (isinstance(node.func, ast.Attribute) and node.func.attr == "SFTConfig")
        ):
            sft_calls.append(node)
            kw_names = {k.arg for k in node.keywords if k.arg}
            assert "max_seq_length" not in kw_names, "TRL 1.20 rejects SFTConfig(max_seq_length=...)"
            assert "**_sft_length_kwargs" in ast.unparse(node) or "max_length" in kw_names

    assert len(sft_calls) >= 3
    assert "def _sft_length_kwargs" in src
    assert "def _sft_warmup_kwargs" in src
    assert "warmup_ratio=0.05" not in src
    assert "def _make_sft_trainer" in src
    assert "def _train_with_resume" in src
    assert "max_prompt_length" not in src
    assert '"--phase"' in src and '"c"' in src
    assert "def _require_phase_c_inputs" in src
