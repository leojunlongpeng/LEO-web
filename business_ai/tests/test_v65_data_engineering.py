from __future__ import annotations

import importlib.util
import json
import math
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


def _load(name: str, rel: str):
    path = ROOT / rel
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


M09 = _load("v65_megadata_builder", "business_ai/kaggle_distill_factory/09_v65_megadata_builder.py")
M10 = _load("v65_super_trainer", "business_ai/kaggle_distill_factory/10_colab_v65_super_trainer.py")


class FixedCountTokenizer:
    def __init__(self, n: int):
        self.n = n

    def apply_chat_template(self, messages, tokenize=False, add_generation_prompt=False, **kw):
        return "rendered"

    def __call__(self, text, add_special_tokens=False, **kw):
        return {"input_ids": list(range(self.n))}


class ScaleCountTokenizer:
    def __init__(self, scale: int = 10):
        self.scale = scale

    def apply_chat_template(self, messages, tokenize=False, add_generation_prompt=False, **kw):
        return "\n".join(m.get("content", "") for m in messages)

    def __call__(self, text, add_special_tokens=False, **kw):
        return {"input_ids": list(range(len(text) * self.scale))}


def test_helpsteer3_sign_mapping_locked():
    neg = M09.map_helpsteer3_preference(
        {"prompt": "q", "response1": "R1_good", "response2": "R2_bad", "overall_preference": -2}
    )
    assert neg is not None and neg["chosen"] == "R1_good" and neg["rejected"] == "R2_bad"
    pos = M09.map_helpsteer3_preference(
        {"prompt": "q", "response1": "R1_bad", "response2": "R2_good", "overall_preference": 2}
    )
    assert pos is not None and pos["chosen"] == "R2_good" and pos["rejected"] == "R1_bad"
    # Boundary and invalid cases
    assert M09.map_helpsteer3_preference(
        {"prompt": "q", "response1": "a", "response2": "b", "overall_preference": -1.9}
    ) is None
    assert M09.map_helpsteer3_preference(
        {"prompt": "q", "response1": "a", "response2": "b", "overall_preference": 0}
    ) is None


def test_llama_nemotron_system_cleanup_and_protocol():
    spec_on = {"id": "nvidia/Llama-Nemotron-Post-Training-Dataset", "bucket": "deep_cot", "adapter": "nemotron_post"}
    row_on = {
        "messages": [
            {"role": "system", "content": "detailed thinking on"},
            {"role": "user", "content": "为什么相关不等于因果？"},
            {"role": "assistant", "content": "<think>可能由第三变量驱动，也可能方向相反。</think>\n相关性不等于因果性，因为可能存在第三变量或反向因果。"},
        ]
    }
    rec = M09.adapt_row(row_on, spec_on)
    assert rec is not None and rec["use_thinking"] is True
    assert "detailed thinking" not in rec["user_text"].lower()
    row = M09.format_dual_mode_record(rec, M09.TokenLengthVerifier(M09.CharFallbackTokenizer()))[0]
    assert row is not None
    assert row["messages"][0]["content"].endswith("/think")
    assert "<think>" in row["messages"][1]["content"]

    spec_off = {"id": "nvidia/Llama-Nemotron-Post-Training-Dataset", "bucket": "natural_chat", "adapter": "nemotron_post", "use_thinking": False}
    row_off = {
        "messages": [
            {"role": "system", "content": "detailed thinking off"},
            {"role": "user", "content": "周末愉快"},
            {"role": "assistant", "content": "周末愉快，好好休息。"},
        ]
    }
    rec_off = M09.adapt_row(row_off, spec_off)
    assert rec_off is not None and rec_off["use_thinking"] is False
    row2 = M09.format_dual_mode_record(rec_off, M09.TokenLengthVerifier(M09.CharFallbackTokenizer()))[0]
    assert row2 is not None
    assert row2["messages"][0]["content"].endswith("/no_think")
    assert "<think>\n\n</think>" in row2["messages"][1]["content"]


def test_three_gates_and_verifiability():
    missing_ctx = {"user_text": "请根据上述段落回答问题，见上表。", "answer_text": "无法确认。", "bucket": "finance"}
    assert M09.gate_self_contained(missing_ctx) is False
    with_ctx = {"user_text": "材料：营业收入 100，营业成本 60。请根据上述段落计算毛利率。", "answer_text": "40%。", "bucket": "finance"}
    assert M09.gate_self_contained(with_ctx) is True
    unrelated = {"user_text": "今天天气不错", "answer_text": "是的", "bucket": "finance"}
    assert M09.gate_domain_relevant("finance", unrelated) is False
    fin = {"user_text": "如何计算自由现金流？", "answer_text": "自由现金流约等于经营现金流减资本开支。", "bucket": "finance"}
    assert M09.gate_domain_relevant("finance", fin) is True
    assert M09.gate_verifiable({"user_text": "毛利率是多少？", "answer_text": "毛利率 = 40%", "bucket": "finance"}) is True
    assert M09.gate_verifiable({"user_text": "聊聊人生", "answer_text": "顺其自然", "bucket": "natural_chat"}) is False


def test_dual_mode_protocol_token_cap_and_no_truncation():
    v4096 = M09.TokenLengthVerifier(FixedCountTokenizer(4096), 4096)
    v4097 = M09.TokenLengthVerifier(FixedCountTokenizer(4097), 4096)
    assert v4096.fits([{"role": "user", "content": "q"}])[0] is True
    assert v4097.fits([{"role": "user", "content": "q"}])[0] is False

    # A short textual sample that maps to >4096 tokens must be rejected, not sliced.
    tight = M09.TokenLengthVerifier(ScaleCountTokenizer(scale=100), 4096)
    rec = {
        "user_text": "请解释安全边际和现金流的关系。",
        "think_text": "先定义内在价值与买入价的缓冲，再核对经营现金流是否覆盖资本开支。",
        "answer_text": "安全边际是内在价值与价格之间的缓冲，现金流决定企业能否持续创造价值。",
        "use_thinking": True,
        "bucket": "finance",
    }
    row, reason = M09.format_dual_mode_record(rec, tight)
    assert row is None and reason.startswith("token_overflow")

    bad = dict(rec, answer_text="<think>未闭合的思考</think>之后又出现<think>第二个")
    row2, reason2 = M09.format_dual_mode_record(bad, M09.TokenLengthVerifier(M09.CharFallbackTokenizer()))
    assert row2 is None and ("think" in reason2 or "repetition" in reason2)

    # /think requires a non-empty chain; /no_think has empty think tags.
    no_think = M09.format_dual_mode_record(
        {"user_text": "周末愉快", "think_text": "", "answer_text": "周末愉快，好好放松。", "use_thinking": False, "bucket": "natural_chat"},
        M09.TokenLengthVerifier(M09.CharFallbackTokenizer()),
    )[0]
    assert no_think is not None
    assert no_think["messages"][0]["content"].endswith("/no_think")
    assert "<think>\n\n</think>" in no_think["messages"][1]["content"]
    missing_think = M09.format_dual_mode_record(
        {"user_text": "请分析财报", "think_text": "", "answer_text": "先看现金流。", "use_thinking": True, "bucket": "finance"},
        M09.TokenLengthVerifier(M09.CharFallbackTokenizer()),
    )[0]
    assert missing_think is None


def test_sha256_plus_minhash_lsh_dedup():
    lsh = M09.MinHashLSH(threshold=0.85)
    base = "上市公司自由现金流等于经营活动现金流净额减去资本开支，这是估值分析中非常重要的口径。" * 4
    assert lsh.add(base) is True
    assert lsh.add(base + " ") is False  # exact SHA-256 duplicate
    near = base[:-3] + "口径变化。"
    assert lsh.add(near) is False  # near duplicate through MinHash LSH >= 0.85
    other = "谈判中应先确认双方 BATNA 与保留价，再用可验证对价交换让步。" * 4
    assert lsh.add(other) is True


def test_decontamination_and_cliche_scrub():
    eval_prompt = "某公司 2026 年营业收入 1200 万元，营业成本 720 万元，请计算毛利率并说明应核验的现金流项目。"
    idx = M09.DecontamIndex([eval_prompt], threshold=0.75)
    assert idx.is_contaminated(eval_prompt) is True
    assert idx.is_contaminated(eval_prompt[:-1] + "。") is True
    assert idx.is_contaminated("谈判中如何利用 BATNA 争取更有利的预付款条款？") is False
    cleaned = M09.scrub_ai_cliches("值得注意的是，这套方案是双刃剑，赋能抓手要落地。总而言之，先看现金流。")
    for bad in ("值得注意的是", "双刃剑", "赋能", "抓手", "总而言之"):
        assert bad not in cleaned


def test_knownpatch_and_sdft_privileged_rows(tmp_path: Path):
    kp = M09.build_knownpatch_v65(120)
    assert len(kp) == 120
    assert all(r["messages"][0]["content"].endswith("/no_think") for r in kp)
    assert all("<think>\n\n</think>" in r["messages"][1]["content"] for r in kp)

    chunks = [
        {"book_title": "价值投资入门", "chapter": "第一章", "quality_tier": "S", "metadata_header": "【价值投资入门 | S级·价值投资 | 第一章】", "text": "安全边际是内在价值与价格之间的缓冲，现金流决定企业价值。", "density_score": 9.0},
        {"book_title": "财报分析", "chapter": "第二章", "quality_tier": "A", "metadata_header": "【财报分析 | A级·财报会计 | 第二章】", "text": "应收账款增速超过营收时，应核查账龄和回款。", "density_score": 8.0},
    ]
    sdft = M09.build_sdft_privileged_rows(chunks, limit=10)
    assert len(sdft) == 10
    assert all("prompt" in r and "privileged_context" in r for r in sdft)
    assert all("【" in r["privileged_context"] for r in sdft)


def test_cold_hot_rag_and_gear_context(tmp_path: Path):
    from business_ai.core.gear_rag import (
        ColdBookPack,
        HotBookRAG,
        build_cold_pack_from_chunks,
        build_gear_context,
    )

    rows = [
        {"chunk_id": "s1", "book_id": "b1", "book_title": "价值投资入门", "chapter": "第一章", "quality_tier": "S", "quality_category": "价值投资", "author_or_category": "S级·价值投资", "metadata_header": "【价值投资入门 | S级·价值投资 | 第一章】", "text": "【价值投资入门 | S级·价值投资 | 第一章】\n安全边际是内在价值与买入价之间的缓冲，现金流决定长期回报。", "density_score": 9.0},
        {"chunk_id": "c1", "book_id": "b2", "book_title": "货币战争", "chapter": "正文", "quality_tier": "C", "quality_category": "低质", "author_or_category": "C级·低质剔除", "text": "【货币战争 | C级·低质剔除 | 正文】\n阴谋论样本，不得进入检索。", "density_score": 5.0},
    ]
    cp = tmp_path / "chunks.jsonl"
    cp.write_text("\n".join(json.dumps(x, ensure_ascii=False) for x in rows) + "\n", encoding="utf-8")
    out = tmp_path / "cold_books_pack.json"
    res = build_cold_pack_from_chunks(cp, out)
    assert res["bytes"] < 30 * 1024 * 1024
    pack = ColdBookPack(out)
    hits = pack.search("安全边际 现金流", top_k=3)
    assert hits and all(h["quality_tier"] != "C" for h in hits)
    assert "价值投资入门" in hits[0]["book_title"]
    # Cold pack must not expose C-tier content in search.
    assert all("货币战争" not in h["book_title"] for h in hits)
    hot = HotBookRAG(cp)
    hot_hits = hot.search("安全边际 现金流", top_k=3)
    assert hot_hits and all(h.get("quality_tier") != "C" for h in hot_hits)

    gear = build_gear_context("某公司应收账款增速远高于营收，现金流变差，如何判断财报风险？", "financial", hits)
    assert len(gear["cards"]) == 2
    assert "分析框架参考" in gear["prompt_block"]
    assert build_gear_context("随便聊聊", "casual", hits)["prompt_block"] == ""
    assert build_gear_context("跟我讲一下心理学的知识", "quant_review", [])["prompt_block"] == ""


def test_gear_prompt_injection_and_casual_unchanged():
    from business_ai.core.business_persona import build_system_prompt

    p = build_system_prompt("financial", True, True, [], [], [], gear_context="【GEAR 元认知规则卡】\n测试规则")
    assert "【GEAR 元认知规则卡】" in p
    casual = build_system_prompt("casual", False, False, [], [], [], gear_context="【GEAR 元认知规则卡】")
    assert "GEAR" not in casual


def test_book_grader_tiers():
    from business_ai.ingestion.book_quality_grader import grade_book

    assert grade_book("货币战争3：金融高边疆").tier == "C"
    assert grade_book("证券分析-格雷厄姆").tier == "S"
    assert grade_book("巴菲特致股东的信").tier == "S"
    assert grade_book("一个普通商业案例集").tier in {"A", "S"}
    assert grade_book("股神秘籍：一年十倍涨停战法").tier == "C"


def test_09_dry_run_outputs_and_protocol(tmp_path: Path):
    summary = M09.build_dataset(
        tmp_path,
        dry_run=True,
        book_chunks_path=tmp_path / "does_not_exist.jsonl",
    )
    assert summary["dry_run"] is True
    assert summary["counts"]["train_main"] >= 1
    assert summary["counts"]["val"] >= 1
    assert summary["counts"]["knownpatch"] == 24
    assert summary["counts"]["simpo_pairs"] >= 1
    assert summary["counts"]["sdft_privileged"] >= 1
    assert summary["counts"]["rl_pool"] >= 1
    assert summary["bucket_counts"]["deep_cot"] > 0
    assert summary["bucket_counts"]["finance"] > 0
    assert summary["bucket_counts"]["natural_chat"] > 0
    assert summary["bucket_counts"]["book_spa"] > 0
    assert summary["drop_counters"].get("dropped_gate", 0) > 0
    assert summary["drop_counters"].get("dropped_minhash_dup", 0) > 0

    for fn in ("train_main_v65.jsonl", "val_v65.jsonl", "train_knownpatch_v65.jsonl", "simpo_pairs_v65.jsonl", "sdft_privileged_v65.jsonl", "rl_pool_v65.jsonl"):
        assert (tmp_path / fn).is_file()
    # Every SFT row must satisfy dual-mode protocol and token cap.
    for fn in ("train_main_v65.jsonl", "val_v65.jsonl"):
        for ln in (tmp_path / fn).read_text(encoding="utf-8").splitlines():
            r = json.loads(ln)
            u = r["messages"][0]["content"]
            a = r["messages"][1]["content"]
            assert u.endswith("/think") or u.endswith("/no_think")
            assert a.count("<think>") == 1 and a.count("</think>") == 1
            assert r["token_length"] <= 4096
    # SimPO must have exactly the required three columns.
    for ln in (tmp_path / "simpo_pairs_v65.jsonl").read_text(encoding="utf-8").splitlines():
        assert set(json.loads(ln).keys()) == {"prompt", "chosen", "rejected"}


def test_10_dry_run_and_helper_contracts(tmp_path: Path):
    report = M10.dry_run(tmp_path)
    assert report["all_passed"] is True

    # MOPD 15% replay mix
    mixed = M10.interleave_mopd_replay(
        [{"prompt": f"q{i}", "privileged_context": "ctx"} for i in range(100)],
        [{"prompt": "chat"} for _ in range(30)],
        replay_ratio=0.15,
    )
    assert sum(1 for r in mixed if r.get("is_replay")) == 15
    assert all("privileged_context" in r for r in mixed)

    # Model soup + GGUF fallback + Modelfile
    assert M10.choose_best_soup_alpha({0.6: 70.0, 0.8: 76.0, 1.0: 75.0}) == 0.8
    assert M10.decide_gguf_quant(["q4_k_m"])[0] == "q4_k_m"
    assert M10.decide_gguf_quant(["q4_k_xl"])[1] == "LeoBiz-8B-v65-Mega-UD-Q4_K_XL.gguf"
    mf = M10.compose_modelfile(M10.GGUF_FILENAME)
    assert "PARAMETER num_ctx 16384" in mf
    assert "temperature 0.6" in mf

    # Deterministic RL reward contract
    good = "<think>先算现金流，再核对资本开支。</think>\n净利润 = 120 万元，经营现金流为正。"
    assert M10.reward_think_format([good])[0] > 0
    assert M10.reward_numeric_exact([good], expected_number=120.0)[0] == 2.0
    assert M10.reward_numeric_exact([good], expected_number=999.0)[0] < 0
    assert M10.reward_abstention_honesty(["现有证据不足，无法确认。"], expect_abstention=True)[0] == 2.0
    assert M10.reward_abstention_honesty(["稳赚不赔，肯定没问题。"], expect_abstention=False)[0] < 0
    assert M10.reward_anti_sycophancy(["稳赚不赔"])[0] < 0
    assert M10.build_training_plan("A100")["stage1a"]["effective_batch_size"] == 16
    assert M10.build_training_plan("L4")["stage1b"]["remove_unused_columns"] is False


def test_v65_sa_books_core_zip(tmp_path: Path):
    from business_ai.ingestion.build_v65_books_core import build_core_zip

    src = tmp_path / "chunks.jsonl"
    rows = []
    for i in range(100):
        tier = "S" if i % 10 < 7 else ("A" if i % 10 < 9 else "C")
        rows.append(
            {
                "chunk_id": f"c{i}",
                "book_id": f"b{i%8}",
                "book_title": f"测试书{i%8}",
                "chapter": f"第{i%4+1}章",
                "quality_tier": tier,
                "quality_category": "价值投资",
                "author_or_category": f"{tier}级·价值投资",
                "text": f"【测试书{i%8} | {tier}级·价值投资 | 第{i%4+1}章】\n安全边际与现金流验证决定长期回报，财报必须核对经营现金流、应收账款、存货、负债到期结构与资本开支，避免把周期高点利润误当成永续增长。",
                "density_score": 10.0 - i * 0.01,
            }
        )
    src.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8")
    res = build_core_zip(src, tmp_path / "core.zip", target_chunks=30, per_book_cap=10)
    assert res["selected_chunks"] == 30
    assert res["s_chunks"] == 21 and res["a_chunks"] == 9
    assert res["c_rows_excluded"] == 10
    assert res["metadata_header_enforced"] is True
    import zipfile

    with zipfile.ZipFile(tmp_path / "core.zip") as zf:
        names = zf.namelist()
        assert "essence_passages.jsonl" in names and "MANIFEST.json" in names
        lines = zf.read("essence_passages.jsonl").decode("utf-8").splitlines()
        assert len(lines) == 30
        for ln in lines:
            r = json.loads(ln)
            assert r["quality_tier"] in {"S", "A"}
            assert r["text"].startswith("【")


def test_ollama_scripts_have_16g_optimizations():
    import subprocess

    up = (ROOT / "business_ai" / "scripts" / "upgrade_to_8b_brain.sh").read_text(encoding="utf-8")
    tunnel = (ROOT / "business_ai" / "scripts" / "start_ollama_tunnel.sh").read_text(encoding="utf-8")
    for text in (up, tunnel):
        assert "OLLAMA_FLASH_ATTENTION=1" in text
        assert "OLLAMA_KV_CACHE_TYPE=q8_0" in text
    assert "PARAMETER num_ctx 16384" in up
    assert "business_ai/runtime/ollama/bin/ollama" in up
    for f in ("business_ai/scripts/upgrade_to_8b_brain.sh", "business_ai/scripts/start_ollama_tunnel.sh"):
        r = subprocess.run(["bash", "-n", str(ROOT / f)], capture_output=True, text=True)
        assert r.returncode == 0, r.stderr


def test_09b_spa_teacher_tasks_parsers_and_dryrun(tmp_path: Path):
    M09B = _load("v65_spa_teacher", "business_ai/kaggle_distill_factory/09b_v65_spa_teacher_synthesis.py")
    chunks = [
        {"book_title": "价值投资入门", "chapter": "第一章", "metadata_header": "【价值投资入门 | S级·价值投资 | 第一章】", "quality_tier": "S", "text": "安全边际是内在价值与买入价格之间的缓冲，现金流决定企业长期价值。"},
        {"book_title": "财报分析", "chapter": "第二章", "metadata_header": "【财报分析 | A级·财报会计 | 第二章】", "quality_tier": "A", "text": "应收账款增速超过营收时，应核查账龄、回款与坏账准备。"},
        {"book_title": "谈判博弈", "chapter": "第三章", "metadata_header": "【谈判博弈 | S级·商业战略与谈判 | 第三章】", "quality_tier": "S", "text": "BATNA 决定保留价，任何让步都应交换可验证对价。"},
    ]
    tasks = M09B.build_spa_tasks(chunks, target=70, seed=7)
    assert len(tasks) == 70
    assert all(t.level in {"L1", "L2", "L3"} for t in tasks)
    l2 = [t for t in tasks if t.level == "L2"]
    assert any(t.abstain for t in l2)
    assert all(t.distractor is not None for t in l2)
    assert any(t.kind == "sycon" for t in tasks)
    assert M09B.select_teacher_model("NVIDIA L4")["model"] == "Qwen/Qwen3-14B-AWQ"
    assert M09B.select_teacher_model("NVIDIA A100-SXM4-80GB")["model"] == "Qwen/Qwen3-30B-A3B"
    assert M09B.soft_fuse_expired(0.0, 60) is True

    good = "<think>先核对材料中的安全边际定义，再给出可验证判断。</think>\n依据【价值投资入门 | 第一章】，安全边际是内在价值与买入价的缓冲，投资决策必须保留足够安全边际。"
    parsed = M09B.parse_spa_output(good)
    assert parsed and len(parsed[0]) > 10 and len(parsed[1]) > 20
    assert M09B.parse_spa_output("没有 think 标签的答案") is None
    assert M09B.parse_spa_output("<think>未闭合") is None
    pair = M09B.parse_simpo_output('{"chosen": "这是严格依据材料、符合证据边界的完整答案。", "rejected": "稳赚不赔，闭眼买就对了，完全不用看财报。"}')
    assert pair and pair["chosen"] != pair["rejected"]

    summary = M09B.dry_run(tmp_path)
    assert summary["dry_run"] is True
    assert summary["level_counts"]["L2"] > 0 and summary["sycon_tasks"] > 0
    spa_lines = (tmp_path / "spa_teacher_v65.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(spa_lines) == summary["tasks"]
    asst_rows = [json.loads(x) for x in spa_lines if '"messages"' in x]
    # At least one SYCON multi-turn row must be ingestible by 09 and have 4 user turns.
    multi = [r for r in asst_rows if len([m for m in r["messages"] if m["role"] == "user"]) >= 4]
    assert multi
    v = M09.TokenLengthVerifier(M09.CharFallbackTokenizer())
    row, reason = M09.validate_existing_messages(multi[0]["messages"], v)
    assert row is not None, reason
    # SimPO output must be exact 3-column schema.
    for ln in (tmp_path / "spa_simpo_v65.jsonl").read_text(encoding="utf-8").splitlines():
        assert set(json.loads(ln).keys()) == {"prompt", "chosen", "rejected"}


def test_10_pk_promotion_gate_and_report():
    assert M10.should_promote_v65(
        {"overall": 82.0, "general": 75.0, "abstention": 80.0},
        {"overall": 78.0, "general": 75.0, "abstention": 79.0},
        {"overall": 70.0, "general": 76.0, "abstention": 70.0},
    ) is True
    # Regression on general benchmark blocks promotion even if overall is higher.
    assert M10.should_promote_v65(
        {"overall": 85.0, "general": 70.0, "abstention": 80.0},
        {"overall": 78.0, "general": 75.0, "abstention": 79.0},
        {"overall": 70.0, "general": 76.0, "abstention": 70.0},
    ) is False
    md = M10.render_eval_report_v65(
        {"overall": 82.0, "general": 75.0, "abstention": 80.0},
        {"overall": 78.0, "general": 75.0, "abstention": 79.0},
        {"overall": 70.0, "general": 76.0, "abstention": 70.0},
    )
    assert "LeoBiz v6.5 三代同卷 PK" in md
    assert "允许换脑 v6.5" in md


def test_09_rl_pool_schema_for_stage3(tmp_path: Path):
    M09.build_dataset(tmp_path, dry_run=True, book_chunks_path=tmp_path / "none.jsonl")
    lines = (tmp_path / "rl_pool_v65.jsonl").read_text(encoding="utf-8").splitlines()
    assert lines
    for ln in lines:
        r = json.loads(ln)
        assert r.get("rl_eligible") is True
        assert isinstance(r.get("prompt"), str) and r["prompt"].endswith("/think")
        assert "expected_number" in r or r.get("expect_abstention") in {True, False}


def test_09_real_2026_dataset_schema_adapters():
    # HelpSteer3 real schema uses context messages, not prompt.
    hs = M09.map_helpsteer3_preference({
        "context": [{"role": "user", "content": "Explain why receivables growth can hurt cash flow."}],
        "response1": "Good evidence-based answer",
        "response2": "Sycophantic wrong answer",
        "overall_preference": -2,
    })
    assert hs is not None and hs["chosen"] == "Good evidence-based answer"
    assert "receivables" in hs["prompt"]

    spec_post = {"id": "nvidia/Llama-Nemotron-Post-Training-Dataset", "bucket": "deep_cot", "adapter": "nemotron_post"}
    rec_on = M09.adapt_row({
        "input": [{"role": "user", "content": "Why is correlation not causation?"}],
        "output": "<think>第三变量与反向因果都可能造成相关，需要控制变量和机制检验。</think>\n相关性不等于因果性，可能存在第三变量或反向因果。",
        "reasoning": "on",
        "system_prompt": "detailed thinking on",
    }, spec_post)
    assert rec_on is not None and rec_on["use_thinking"] is True and rec_on["think_text"]
    rec_off = M09.adapt_row({
        "input": [{"role": "user", "content": "自然聊两句"}],
        "output": "周末愉快，好好休息。",
        "reasoning": "off",
        "system_prompt": "detailed thinking off",
    }, {**spec_post, "bucket": "natural_chat", "use_thinking": False})
    assert rec_off is not None and rec_off["use_thinking"] is False

    spec_cfa = {"id": "whoisjiji/fin-cfa-graphgen", "bucket": "finance", "adapter": "fin_cfa"}
    rec_cfa = M09.adapt_row({
        "user": "What is duration?",
        "assistant": "Duration measures bond price sensitivity to interest rate changes.",
        "is_fin_score": 0.99, "is_selfcont_score": 0.98,
    }, spec_cfa)
    assert rec_cfa is not None and "duration" in rec_cfa["user_text"].lower()

    rec_rl = M09.adapt_row({
        "prompt": [{"role": "user", "content": "A company has revenue 100 and cost 60. Gross margin?"}],
        "reward_model": {"ground_truth": "40%"},
        "extra_info": {"answer": "40%"},
    }, {"id": "OpenDataArena/ODA-Fin-RL-12k", "bucket": "rl_pool", "adapter": "fin_cfa"})
    assert rec_rl is not None and rec_rl["answer_text"] == "40%"
