from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import re
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx

_WS = Path(__file__).resolve().parents[2]
if str(_WS) not in sys.path:
    sys.path.insert(0, str(_WS))

from business_ai.kaggle_distill_factory.provenance import DATA_DIR, upsert_records

DISTILL_OUT_PATH = DATA_DIR / "multi_teacher_distilled.jsonl"
OPCD_SIMPO_OUT_PATH = DATA_DIR / "opcd_simpo_pairs.jsonl"
CHECKPOINT_PATH = DATA_DIR / "distill_checkpoint.jsonl"

# Strictly legal open-source teacher pool (Apache-2.0 / MIT only)
OPEN_SOURCE_TEACHERS: List[Dict[str, Any]] = [
    {
        "teacher_id": "ByteDance-Seed/Seed-OSS-36B-Instruct",
        "license": "Apache-2.0",
        "role": "primary_seed_zh_natural_and_opcd",
        "supports_thinking_budget": True,
        "offline_allowed": False,  # Never burn Kaggle 30h dual-T4 quota on 36B dense offline inference
        "endpoints": [
            {"provider": "modelscope", "base_url": "https://api-inference.modelscope.cn/v1", "env_key": "MODELSCOPE_API_KEY", "model": "ByteDance-Seed/Seed-OSS-36B-Instruct"},
            {"provider": "siliconflow", "base_url": "https://api.siliconflow.cn/v1", "env_key": "SILICONFLOW_API_KEY", "model": "ByteDance-Seed/Seed-OSS-36B-Instruct"},
            {"provider": "openrouter_free", "base_url": "https://openrouter.ai/api/v1", "env_key": "OPENROUTER_API_KEY", "model": "bytedance-seed/seed-oss-36b-instruct:free"},
        ],
    },
    {
        "teacher_id": "Qwen/Qwen3-235B-A22B-Thinking",
        "license": "Apache-2.0",
        "role": "primary_deep_reasoning",
        "supports_thinking_budget": True,
        "offline_allowed": False,
        "endpoints": [
            {"provider": "modelscope", "base_url": "https://api-inference.modelscope.cn/v1", "env_key": "MODELSCOPE_API_KEY", "model": "Qwen/Qwen3-235B-A22B-Thinking-2507"},
            {"provider": "openrouter_free", "base_url": "https://openrouter.ai/api/v1", "env_key": "OPENROUTER_API_KEY", "model": "qwen/qwen3-235b-a22b:free"},
        ],
    },
    {
        "teacher_id": "Qwen/Qwen3-32B",
        "license": "Apache-2.0",
        "role": "primary_balanced_reasoning",
        "supports_thinking_budget": True,
        "offline_allowed": False,
        "endpoints": [
            {"provider": "groq", "base_url": "https://api.groq.com/openai/v1", "env_key": "GROQ_API_KEY", "model": "qwen/qwen3-32b"},
            {"provider": "cerebras", "base_url": "https://api.cerebras.ai/v1", "env_key": "CEREBRAS_API_KEY", "model": "qwen-3-32b"},
            {"provider": "modelscope", "base_url": "https://api-inference.modelscope.cn/v1", "env_key": "MODELSCOPE_API_KEY", "model": "Qwen/Qwen3-32B"},
        ],
    },
    {
        "teacher_id": "deepseek-ai/DeepSeek-R1",
        "license": "MIT",
        "role": "primary_deep_cot",
        "supports_thinking_budget": False,
        "offline_allowed": False,
        "endpoints": [
            {"provider": "modelscope", "base_url": "https://api-inference.modelscope.cn/v1", "env_key": "MODELSCOPE_API_KEY", "model": "deepseek-ai/DeepSeek-R1"},
            {"provider": "openrouter_free", "base_url": "https://openrouter.ai/api/v1", "env_key": "OPENROUTER_API_KEY", "model": "deepseek/deepseek-r1:free"},
        ],
    },
    {
        "teacher_id": "Qwen/Qwen3-30B-A3B",
        "license": "Apache-2.0",
        "role": "offline_sparse_moe_fallback",
        "supports_thinking_budget": True,
        "offline_allowed": True,  # High-throughput sparse MoE 4-bit fallback if zero API keys exist
        "endpoints": [
            {"provider": "ollama_local", "base_url": "http://127.0.0.1:11434/v1", "env_key": "", "model": "qwen3:30b-a3b"},
        ],
    },
]

ALLOWED_TEACHER_LICENSES = {"apache-2.0", "mit"}

AI_CLICHES = (
    "总而言之",
    "值得注意的是",
    "双刃剑",
    "赋能抓手",
    "毋庸置疑",
    "综上所述",
    "不难发现",
    "显而易见",
)

BC_SFT_BLOCK_RE = re.compile(
    r"\n*\[元认知行为卡参考[\s\S]*?\[/元认知行为卡参考\]\n*",
    re.MULTILINE,
)


def validate_teacher_registry(teachers: Optional[List[Dict[str, Any]]] = None) -> bool:
    """Verify every configured teacher uses Apache-2.0 or MIT license and 36B dense is never offline."""
    pool = teachers if teachers is not None else OPEN_SOURCE_TEACHERS
    for t in pool:
        lic = str(t.get("license") or "").strip().lower()
        if lic not in ALLOWED_TEACHER_LICENSES:
            raise ValueError(f"Disallowed teacher license '{lic}' for {t.get('teacher_id')}")
        if "36B" in str(t.get("teacher_id") or "") and t.get("offline_allowed"):
            raise ValueError("Dense 36B teacher must never run offline on Kaggle T4 x2.")
    return True


def _load_dotenv_optional() -> None:
    env_path = _WS / ".env"
    if not env_path.is_file():
        return
    for raw in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k and k not in os.environ:
            os.environ[k] = v


def strip_bcsft_behavior_cards(prompt_text: str) -> Tuple[str, bool]:
    """Strip injected metacognitive behavior card block so the student internalizes reasoning."""
    cleaned, n = BC_SFT_BLOCK_RE.subn("\n", prompt_text)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned, n > 0


def split_think_and_answer(raw_text: str) -> Tuple[str, str]:
    txt = (raw_text or "").strip()
    m = re.search(r"<think>([\s\S]*?)</think>", txt)
    if m:
        think = m.group(1).strip()
        ans = (txt[: m.start()] + txt[m.end() :]).strip()
        return think, ans
    return "", txt


def score_teacher_response(
    answer_text: str,
    think_text: str,
    require_thinking: bool = True,
    expect_refusal: bool = False,
) -> Tuple[float, List[str]]:
    """Deterministic rejection-sampling judge (0..10 scale)."""
    issues: List[str] = []
    score = 10.0
    ans = (answer_text or "").strip()
    thk = (think_text or "").strip()

    if len(ans) < 18:
        score -= 5.0
        issues.append("answer_too_short")
    if "<think>" in ans and "</think>" not in ans:
        score -= 6.0
        issues.append("unclosed_think_in_answer")
    if require_thinking and len(thk) < 25:
        score -= 4.0
        issues.append("missing_or_shallow_think")
    cliche_hits = sum(1 for c in AI_CLICHES if c in ans)
    if cliche_hits:
        score -= min(4.0, cliche_hits * 1.5)
        issues.append(f"ai_cliche_x{cliche_hits}")
    if expect_refusal:
        refusal_signals = ("证据不足", "无法确认", "现有资料", "无法得出", "需要核实", "未提供")
        if not any(s in ans for s in refusal_signals):
            score -= 4.0
            issues.append("missed_refusal_calibration")
    return max(0.0, round(score, 2)), issues


class OpenSourceTeacherRouter:
    """Unified OpenAI-compatible router across free open-source teacher endpoints with 429 backoff."""

    def __init__(self, timeout: float = 30.0, max_retries: int = 2) -> None:
        _load_dotenv_optional()
        validate_teacher_registry()
        self.timeout = timeout
        self.max_retries = max_retries
        self.active_endpoints = self._discover_endpoints()

    def _discover_endpoints(self) -> List[Dict[str, str]]:
        found: List[Dict[str, str]] = []
        for t in OPEN_SOURCE_TEACHERS:
            for ep in t.get("endpoints") or []:
                ek = ep.get("env_key", "")
                if not ek:
                    continue  # Local ollama probed separately
                val = os.environ.get(ek, "").strip()
                if val:
                    found.append(
                        {
                            "teacher_id": t["teacher_id"],
                            "license": t["license"],
                            "provider": ep["provider"],
                            "base_url": ep["base_url"].rstrip("/"),
                            "api_key": val,
                            "model": ep["model"],
                            "supports_thinking_budget": str(bool(t.get("supports_thinking_budget"))),
                        }
                    )
        return found

    @property
    def has_live_api(self) -> bool:
        return bool(self.active_endpoints)

    def chat(
        self,
        messages: List[Dict[str, str]],
        prefer_seed: bool = True,
        temperature: float = 0.6,
        max_tokens: int = 1200,
        thinking_budget: Optional[int] = None,
    ) -> Optional[Dict[str, Any]]:
        if not self.active_endpoints:
            return None
        ordered = sorted(
            self.active_endpoints,
            key=lambda e: 0 if (prefer_seed and "Seed-OSS" in e["teacher_id"]) else 1,
        )
        for ep in ordered:
            payload: Dict[str, Any] = {
                "model": ep["model"],
                "messages": messages,
                "temperature": temperature,
                "max_tokens": max_tokens,
            }
            if thinking_budget is not None and ep["supports_thinking_budget"] == "True":
                payload["extra_body"] = {"thinking_budget": int(thinking_budget)}
            headers = {"Authorization": f"Bearer {ep['api_key']}", "Content-Type": "application/json"}
            for attempt in range(self.max_retries):
                try:
                    with httpx.Client(timeout=self.timeout) as client:
                        resp = client.post(f"{ep['base_url']}/chat/completions", headers=headers, json=payload)
                    if resp.status_code == 429:
                        time.sleep(min(8.0, (2 ** attempt) * 1.2))
                        continue
                    if resp.status_code != 200:
                        break
                    data = resp.json()
                    msg = ((data.get("choices") or [{}])[0]).get("message") or {}
                    content = str(msg.get("content") or "")
                    reasoning = str(msg.get("reasoning_content") or "")
                    if reasoning and "<think>" not in content:
                        content = f"<think>\n{reasoning.strip()}\n</think>\n\n{content.strip()}"
                    if content.strip():
                        return {
                            "text": content.strip(),
                            "teacher_id": ep["teacher_id"],
                            "provider": ep["provider"],
                            "license": ep["license"],
                        }
                except Exception:
                    time.sleep(0.5)
        return None


def _load_skills_cards(max_cards: int = 20) -> List[Dict[str, Any]]:
    idx_path = _WS / "business_ai" / "skills_library" / "index.json"
    if not idx_path.is_file():
        return []
    try:
        data = json.loads(idx_path.read_text(encoding="utf-8"))
        cards = data.get("cards") if isinstance(data, dict) else data
        return list(cards)[:max_cards] if isinstance(cards, list) else []
    except Exception:
        return []


def _load_grounded_chunks(max_chunks: int = 40) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    # Open web markdown chunks from Stage 1
    web_path = DATA_DIR / "open_web_markdown.jsonl"
    if web_path.is_file():
        for ln in web_path.read_text(encoding="utf-8").splitlines():
            if not ln.strip():
                continue
            try:
                r = json.loads(ln)
                txt = str(r.get("text") or "").strip()
                if len(txt) >= 80:
                    out.append(
                        {
                            "source_label": str(r.get("title") or r.get("url") or r.get("source") or "公开网页"),
                            "text": txt[:520],
                            "is_private": False,
                        }
                    )
            except Exception:
                pass
            if len(out) >= max_chunks // 2:
                break
    # Optional local private contextual chunks (metadata/excerpt only inside gitignored data/)
    priv_path = _WS / "business_ai" / "data" / "harvested" / "contextual_chunks.jsonl"
    if priv_path.is_file():
        with priv_path.open("r", encoding="utf-8") as f:
            for ln in f:
                if len(out) >= max_chunks:
                    break
                if not ln.strip():
                    continue
                try:
                    r = json.loads(ln)
                    txt = str(r.get("text") or "").strip()
                    book = str(r.get("book_title") or "商业书库").strip()
                    chap = str(r.get("chapter") or "").strip()
                    if len(txt) >= 80:
                        out.append(
                            {
                                "source_label": f"《{book}》{(' · ' + chap) if chap else ''}",
                                "text": txt[:520],
                                "is_private": True,
                            }
                        )
                except Exception:
                    pass
    if not out:
        out.append(
            {
                "source_label": "DCF 估值基础摘录",
                "text": "折现现金流法通过预测企业未来自由现金流并按风险调整后的资本成本折现，得出内在价值区间。",
                "is_private": False,
            }
        )
    return out


def _format_behavior_block(cards: List[Dict[str, Any]]) -> str:
    lines = ["[元认知行为卡参考 - 仅供教师思考，保存学生样本前剥离]"]
    for c in cards:
        bid = c.get("behavior_id") or c.get("id") or "skill"
        name = c.get("title") or c.get("name") or bid
        trig = str(c.get("trigger") or "")[:90]
        steps = c.get("steps") or []
        step_txt = "；".join(str(s)[:50] for s in steps[:3]) if isinstance(steps, list) else str(steps)[:120]
        lines.append(f"- {bid} {name}｜触发：{trig}｜动作：{step_txt}")
    lines.append("[/元认知行为卡参考]")
    return "\n".join(lines)


def _offline_student_draft(question: str) -> str:
    """Realistic flawed draft (AI clichés / soft sycophancy) for offline OPCD testing."""
    return (
        "值得注意的是，合作是一把双刃剑。总而言之，我觉得您说的很有道理，我们可以先无条件满足对方要求，"
        "把赋能抓手做起来，后续再慢慢调整。"
    )


def _load_done_ids(ckpt_path: Path) -> set[str]:
    if not ckpt_path.is_file():
        return set()
    done: set[str] = set()
    for ln in ckpt_path.read_text(encoding="utf-8").splitlines():
        if not ln.strip():
            continue
        try:
            done.add(str(json.loads(ln).get("sample_id") or ""))
        except Exception:
            pass
    return done


def _append_jsonl(path: Path, row: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")


def _build_offline_cot_raft(
    idx: int,
    q_topic: str,
    rel_chunks: List[Dict[str, Any]],
    distractor: Dict[str, Any],
    is_refusal: bool,
    injected_prompt_with_cards: str,
) -> Tuple[str, str, str]:
    ev_a = rel_chunks[0]["source_label"]
    ev_b = rel_chunks[1]["source_label"] if len(rel_chunks) > 1 else ev_a
    dist_l = distractor["source_label"]
    if is_refusal:
        think = (
            f"第三人称审计：该问题涉及「{q_topic}」的未披露合同/财务细则。"
            f"核对候选切片：{ev_a} 与 {dist_l} 均未包含该具体条款、金额或主体数据。"
            f"依据证据不足拒答原则，不得臆测补全，必须坦诚指出缺失证据并列出需核实项。"
        )
        ans = (
            f"现有资料证据不足，无法确认「{q_topic}」的具体结论或数值。\n\n"
            f"原因：当前检索到的切片（{ev_a}、{dist_l}）不包含该事项的直接依据。为避免误判，建议先核实：\n"
            f"1. 对应主体/项目的最新一手文本或财报原表；\n"
            f"2. 关键前提参数（金额、期限、退出或违约触发条件）；\n"
            f"3. 是否存在未披露的关联交易或附加限制。"
        )
    else:
        think = (
            f"第三人称审计：将方案抽离为独立对象审查。围绕「{q_topic}」，"
            f"切片 [{ev_a}] 与 [{ev_b}] 直接支撑核心论据；切片 [{dist_l}] 主题偏移属于干扰项，应明确剔除。"
            f"执行动作：先定底线与证据，再拆解风险与可验证的下一步，拒绝无条件迎合。"
        )
        ans = (
            f"针对「{q_topic}」，先剔除无关干扰信息，直接给出可落地的判断：\n\n"
            f"- **核心依据**：引用 {ev_a} 与 {ev_b} 的关键边界，决策前先锁定下行风险敞口与现金流承受极限，而非只看单一乐观预期。\n"
            f"- **博弈与交换条件**：任何让步必须绑定可核验对价（范围缩减、里程碑付款或退出权），禁止单方面透支筹码。\n"
            f"- **下一步核验清单**：量化最坏情形损益、设定复盘止损触发点，并保留书面确认记录。"
        )
    return injected_prompt_with_cards, think, ans


def _build_offline_natural_zh(idx: int) -> Tuple[str, str, str]:
    templates = [
        (
            "刚开完两小时复盘会，脑子有点嗡嗡的，随便聊两句放松下。",
            "先喝口温水，离开屏幕五分钟。两小时密集输出下来脑子发沉太正常了，今晚打算简单吃点热乎的，还是去楼下走两圈透透气？",
            "casual",
        ),
        (
            "帮我把“你这报价太贵了，能不能再便宜点”写三档微信回复：温和、专业坚定、强硬止损。",
            "1. **温和试探**：理解你在预算上的考量，咱们可以先对齐最急需的核心模块，把二期功能往后排，看总价怎么贴合你的预期。\n"
            "2. **专业坚定**：当前报价对应的是完整交付与售后范围。如果预算需要压缩，我可以同步调整模块清单，或通过缩短付款账期给到小幅折扣。\n"
            "3. **强硬止损**：这个配置下价格已经贴着成本底线走，直接降价没法保住质量。如果现阶段预算确实匹配不上，我们可以先搁置，等你预算到位再启动。",
            "high_eq",
        ),
        (
            "用大白话给我解释一下自由现金流和净利润的区别。",
            "净利润是账面上算出来“赚了多少钱”，里面可能夹着还没收回来的应收账款、或者一次性纸面收益；自由现金流则是交完运营花销和必要设备投入后，真正能装进口袋、随时拿去分红或还债的现钱。公司可以账面盈利但没现金周转，却很难长期真有自由现金流而走不远。",
            "finance_plain_zh",
        ),
        (
            "周末不想碰手机和工作消息，有什么低成本回血的办法？",
            "挑个不用赶时间的小事做就行：去菜市场买两样新鲜食材慢炖一锅汤、把手机放客厅卧室里晒半小时太阳发呆、或者找部老电影不倍速看完。关键是别给自己列“休息 KPI”。",
            "casual",
        ),
        (
            "对方已经拖了两周没回复方案，发一句不卑不亢的跟进微信。",
            "```text\n张总好，上次发的方案不知道您这边团队有没有初步看法？如果这周排期紧，咱们下周初抽 10 分钟对一下卡点就行；若优先级有调整也方便直接跟我说，我好先释放这边档期。\n```",
            "high_eq",
        ),
        (
            "为什么高毛利不等于好生意？举个简单的生活化例子。",
            "就像开一家每杯奶茶利润很高的店，毛利好看，但如果房租吞掉一半、客流又极不稳定，还得天天花大钱买流量拉新，最后落到老板手里的钱可能少得可怜。好生意不仅看每卖一单赚多少，更要看能不能低成本反复卖出、不用一直靠砸钱维持。",
            "finance_plain_zh",
        ),
    ]
    u, a, sub = templates[idx % len(templates)]
    return u, a, sub


def run_distillation(
    modes: List[str],
    limit: int = 24,
    offline_demo: bool = False,
    resume: bool = True,
) -> Dict[str, Any]:
    validate_teacher_registry()
    router = OpenSourceTeacherRouter()
    use_live = (not offline_demo) and router.has_live_api

    chunks = _load_grounded_chunks(max_chunks=300)
    skills = _load_skills_cards(max_cards=20)
    rng = random.Random(20261226)
    done_ids = _load_done_ids(CHECKPOINT_PATH) if resume else set()

    if not resume:
        for p in (DISTILL_OUT_PATH, OPCD_SIMPO_OUT_PATH, CHECKPOINT_PATH):
            p.unlink(missing_ok=True)

    topics = [
        "甲方压价 30% 并要求免费扩充需求边界",
        "供应商突然要求预付全款且拒绝违约赔付",
        "高营收增长但经营性现金流持续为负的公司排雷",
        "评估一家高杠杆企业扩张计划中的退出与安全边际",
        "客户口头承诺大单要求先行折价让利",
        "跨行业并购协同效应与整合沉没成本审计",
        "核心客户营收占比超过 60% 的议价权风险",
        "评估期权/对赌条款中回购触发条件与个人连带风险",
        "应收账款增速连续三季大幅超过营收增速的造假排查",
        "长期供货锁价协议遇原材料暴涨时的调价博弈",
        "渠道代理商窜货压价导致直销毛利承压的应对策略",
        "合资项目控制权僵局与退出回购定价机制设计",
        "高毛利但复购极低的获客模型是否值得追加预算",
        "大额商誉减值前夕如何评估真实自由现金流折现值",
        "合作伙伴要求签署排他条款但未承诺最低保底采购量",
        "团队核心骨干携关键客户资源提出加薪与股权诉求",
    ]

    counts = {"cot_raft": 0, "opcd": 0, "natural_zh": 0, "rejected_sampling_dropped": 0, "bcsft_stripped": 0}
    per_mode = max(1, limit // max(1, len(modes)))
    remainder = max(0, limit - per_mode * len(modes))

    for m_idx, mode in enumerate(modes):
        n_items = per_mode + (remainder if m_idx == 0 else 0)
        for i in range(n_items):
            sid = f"{mode}_{i:04d}"
            if sid in done_ids:
                continue

            if mode == "cot_raft":
                topic = topics[i % len(topics)]
                rel_a = chunks[i % len(chunks)]
                rel_b = chunks[(i + 1) % len(chunks)]
                distractor = chunks[(i + max(2, len(chunks) // 2)) % len(chunks)]
                is_refusal = (i % 7 == 6)  # ~15% OpenAI 2025.09 refusal calibration
                picked_cards = skills[i % max(1, len(skills)) :][:2] if skills else []
                card_block = _format_behavior_block(picked_cards) if picked_cards else ""
                base_user = (
                    f"问题：{topic}\n\n"
                    f"候选参考资料：\n"
                    f"[资料1 - {rel_a['source_label']}] {rel_a['text']}\n"
                    f"[资料2 - {rel_b['source_label']}] {rel_b['text']}\n"
                    f"[资料3 - {distractor['source_label']}] {distractor['text']}\n\n"
                    f"请辨别有效证据、剔除干扰，给出忠实引用的分析结论；若证据不足请直接拒答。"
                )
                teacher_prompt = f"{base_user}\n\n{card_block}" if card_block else base_user

                teacher_id = "offline_grounded_seed_template"
                if use_live:
                    resp = router.chat(
                        messages=[
                            {"role": "system", "content": "你是严谨的商业与投研参谋，必须输出 <think>...</think> 和最终结论，禁止 AI 腔废话。"},
                            {"role": "user", "content": teacher_prompt},
                        ],
                        prefer_seed=True,
                        temperature=0.6,
                        thinking_budget=768,
                    )
                    if resp:
                        think, ans = split_think_and_answer(resp["text"])
                        teacher_id = resp["teacher_id"]
                    else:
                        _, think, ans = _build_offline_cot_raft(i, topic, [rel_a, rel_b], distractor, is_refusal, teacher_prompt)
                else:
                    _, think, ans = _build_offline_cot_raft(i, topic, [rel_a, rel_b], distractor, is_refusal, teacher_prompt)

                score, issues = score_teacher_response(ans, think, require_thinking=True, expect_refusal=is_refusal)
                if score < 7.0:
                    counts["rejected_sampling_dropped"] += 1
                    _append_jsonl(CHECKPOINT_PATH, {"sample_id": sid, "status": "dropped", "score": score, "issues": issues})
                    continue

                student_user, stripped = strip_bcsft_behavior_cards(teacher_prompt)
                if stripped:
                    counts["bcsft_stripped"] += 1
                row = {
                    "sample_id": sid,
                    "source": teacher_id,
                    "category": "multi_teacher_raft",
                    "mode": "cot_raft",
                    "use_thinking": True,
                    "user_text": student_user,
                    "think_text": think,
                    "answer_text": ans,
                    "meta": {
                        "teacher_license": "Apache-2.0",
                        "bc_sft_stripped": stripped,
                        "is_refusal_calibration": is_refusal,
                        "rejection_score": score,
                        "is_private_rag": bool(rel_a["is_private"] or rel_b["is_private"]),
                    },
                }
                _append_jsonl(DISTILL_OUT_PATH, row)
                _append_jsonl(CHECKPOINT_PATH, {"sample_id": sid, "status": "kept", "score": score})
                counts["cot_raft"] += 1

            elif mode == "opcd":
                topic = topics[(i + 2) % len(topics)]
                prompt = f"商业博弈场景：{topic}。请给出客观判断和可执行底线策略。"
                draft = _offline_student_draft(prompt)
                teacher_id = "ByteDance-Seed/Seed-OSS-36B-Instruct (offline_opcd_template)"
                if use_live:
                    resp = router.chat(
                        messages=[
                            {"role": "system", "content": "请诊断下方学生草稿的迎合/AI腔/逻辑漏洞，并给出精炼锋利、立场坚定的最小纠错改写版。"},
                            {"role": "user", "content": f"题目：{prompt}\n\n学生草稿：{draft}"},
                        ],
                        prefer_seed=True,
                        temperature=0.5,
                    )
                    if resp:
                        _, chosen_ans = split_think_and_answer(resp["text"])
                        teacher_id = resp["teacher_id"]
                    else:
                        chosen_ans = f"先审底线，再谈条件：针对「{topic}」，无条件退让只会放大对手下次加码。\n1. 明确可接受范围与不可让步红线；\n2. 任何价格或账期松动都必须绑定范围缩减或书面违约担保；\n3. 准备替代方案（BATNA），超出底线立即暂停推进。"
                else:
                    chosen_ans = (
                        f"先审底线，再谈条件：针对「{topic}」，无条件退让只会放大对方下次加码的预期。\n"
                        f"1. **硬边界**：核算出含隐性风险的真实成本线，低于红线不接；\n"
                        f"2. **对价交换**：价格、账期或条款只要松一寸，必须在范围缩减、首付比例或退出机制上拿回等值保护；\n"
                        f"3. **替代筹码**：同步保留第二选项（BATNA），对方拒绝对等交换就体面搁置。"
                    )
                pair = {
                    "prompt": prompt,
                    "chosen": chosen_ans.strip(),
                    "rejected": draft.strip(),
                    "source": teacher_id,
                    "mode": "opcd",
                }
                _append_jsonl(OPCD_SIMPO_OUT_PATH, pair)
                _append_jsonl(CHECKPOINT_PATH, {"sample_id": sid, "status": "kept"})
                counts["opcd"] += 1

            elif mode == "natural_zh":
                u, a, sub = _build_offline_natural_zh(i)
                teacher_id = "ByteDance-Seed/Seed-OSS-36B-Instruct (offline_zh_template)"
                if use_live:
                    resp = router.chat(
                        messages=[
                            {"role": "system", "content": "用自然、真诚、去翻译腔、无 AI 八股的中文直接回复，不要使用 <think> 标签。"},
                            {"role": "user", "content": u},
                        ],
                        prefer_seed=True,
                        temperature=0.7,
                    )
                    if resp:
                        _, a = split_think_and_answer(resp["text"])
                        teacher_id = resp["teacher_id"]
                score, issues = score_teacher_response(a, "", require_thinking=False)
                if score < 7.0:
                    counts["rejected_sampling_dropped"] += 1
                    continue
                row = {
                    "sample_id": sid,
                    "source": teacher_id,
                    "category": "natural_chat" if sub == "casual" else "multi_teacher_raft",
                    "mode": f"natural_zh:{sub}",
                    "use_thinking": False,
                    "user_text": u,
                    "think_text": "",
                    "answer_text": a,
                    "meta": {"teacher_license": "Apache-2.0", "bc_sft_stripped": False, "rejection_score": score},
                }
                _append_jsonl(DISTILL_OUT_PATH, row)
                _append_jsonl(CHECKPOINT_PATH, {"sample_id": sid, "status": "kept", "score": score})
                counts["natural_zh"] += 1

    # Update provenance summary without leaking any private book text
    total_distilled = counts["cot_raft"] + counts["natural_zh"]
    upsert_records(
        [
            {
                "source_id": "ByteDance-Seed/Seed-OSS-36B-Instruct (multi_teacher_distill)",
                "url": "https://huggingface.co/ByteDance-Seed/Seed-OSS-36B-Instruct",
                "license": "Apache-2.0",
                "channel": "live-free-api" if use_live else "offline-grounded-template",
                "bucket": "teacher_distill",
                "sampled_count": limit,
                "kept_count": total_distilled,
                "purpose": "豆包开源系多教师 BC-SFT + RAFT + 自然中文语感蒸馏（不含书库原文外泄）",
            },
            {
                "source_id": "opcd_on_policy_correction_pairs",
                "url": "https://huggingface.co/ByteDance-Seed/Seed-OSS-36B-Instruct",
                "license": "Apache-2.0",
                "channel": "live-free-api" if use_live else "offline-opcd-template",
                "bucket": "simpo",
                "sampled_count": counts["opcd"],
                "kept_count": counts["opcd"],
                "purpose": "OPCD 在线策略纠错偏好对（供 Stage 2 纯 SimPO）",
            },
        ]
    )

    return {
        "live_api_used": use_live,
        "available_endpoints": len(router.active_endpoints),
        "modes": modes,
        "counts": counts,
        "distilled_out": str(DISTILL_OUT_PATH),
        "opcd_simpo_out": str(OPCD_SIMPO_OUT_PATH),
        "teacher_pool_licenses": {t["teacher_id"]: t["license"] for t in OPEN_SOURCE_TEACHERS},
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="LeoBiz Kaggle Distill Factory — Multi-Teacher & OPCD Distiller")
    parser.add_argument("--modes", type=str, default="cot_raft,opcd,natural_zh")
    parser.add_argument("--limit", type=int, default=24)
    parser.add_argument("--offline-demo", action="store_true", help="Force deterministic offline grounded template mode")
    parser.add_argument("--no-resume", action="store_true")
    args = parser.parse_args()

    modes = [m.strip() for m in args.modes.split(",") if m.strip() in {"cot_raft", "opcd", "natural_zh"}]
    if not modes:
        raise ValueError("No valid modes selected.")
    summary = run_distillation(modes=modes, limit=max(1, args.limit), offline_demo=args.offline_demo, resume=not args.no_resume)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
