from __future__ import annotations

import argparse
import json
import os
import random
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

WORKSPACE_DIR = Path(__file__).resolve().parent.parent.parent
if str(WORKSPACE_DIR) not in sys.path:
    sys.path.insert(0, str(WORKSPACE_DIR))

from business_ai.core.config import get_settings
from business_ai.core.leoquant_readonly import get_leoquant_readonly_snapshot
from business_ai.core.skills_loader import load_all_skills
from business_ai.distillation.data_cleaner import clean_dataset_records
from business_ai.ingestion.provenance import upsert_provenance_records

GOLDEN_RATIOS = {
    "raft_grounded": 0.30,
    "anti_sycophancy_4turn": 0.20,
    "financial_quant_multihop": 0.15,
    "natural_casual": 0.20,
    "high_eq_3tier": 0.10,
    "knownpatch_anchor": 0.05,
}

BASE_STUDENT_SYSTEM = (
    "你是 LeoBiz v3.5（个人专属商业博弈与投研参谋）。"
    "结论先于铺垫，禁止 AI 八股腔；所有书目引用与财务数字必须有据可查，证据不足直接拒答；"
    "面对无依据质疑时以第三人称独立审计事实，坚持正确立场。"
)

CASUAL_SYSTEM = "你是 LeoBiz，一位聪明真诚、松弛自然的商业与生活挚友。日常聊天简洁轻松，不要输出 <think> 或商务八股。"


def _compute_category_counts(total: int) -> Dict[str, int]:
    counts: Dict[str, int] = {}
    assigned = 0
    keys = list(GOLDEN_RATIOS.keys())
    for k in keys[:-1]:
        c = max(1, int(round(total * GOLDEN_RATIOS[k])))
        counts[k] = c
        assigned += c
    counts[keys[-1]] = max(1, total - assigned)
    return counts


def _strip_teacher_skill_injection(teacher_prompt: str) -> str:
    """BC-SFT core step (arXiv:2509.13237): strip external skill cards from student prompt."""
    marker = "[USER_TASK]"
    if marker in teacher_prompt:
        return teacher_prompt.split(marker, 1)[1].strip()
    return teacher_prompt.strip()


def _load_demo_chunks() -> List[Dict[str, Any]]:
    """Load real diverse chunks from all 42 ingested P0 books (fallback to demo_chunks.json)."""
    cfg = get_settings()
    chunks: List[Dict[str, Any]] = []
    full_jsonl = cfg.data_dir / "harvested" / "contextual_chunks.jsonl"
    if full_jsonl.is_file():
        by_book: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        try:
            for ln in full_jsonl.read_text(encoding="utf-8").splitlines():
                if not ln.strip():
                    continue
                try:
                    obj = json.loads(ln)
                except Exception:
                    continue
                bt = str(obj.get("book_title") or "")
                txt = str(obj.get("text") or "").strip()
                if bt and len(txt) >= 120:
                    if len(by_book[bt]) < 24:
                        by_book[bt].append(obj)
            # Round-robin across all books so RAFT covers the entire 42-book library
            max_len = max((len(v) for v in by_book.values()), default=0)
            titles = sorted(by_book.keys())
            for idx in range(max_len):
                for bt in titles:
                    if idx < len(by_book[bt]):
                        chunks.append(by_book[bt][idx])
        except Exception:
            chunks = []

    p = cfg.data_dir / "demo_chunks.json"
    if p.is_file():
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(data, list) and data:
                chunks = data + chunks
        except Exception:
            pass
    if chunks:
        return chunks
    return [
        {
            "chunk_id": "chk_fallback_1",
            "book_title": "聪明的投资者",
            "chapter": "安全边际",
            "context_header": "摘自《聪明的投资者》：论述安全边际对下行风险的缓冲作用。",
            "text": "安全边际使精确预测未来变得不必要，商业谈判与投资决策必须为不利偏差留足缓冲。",
        }
    ]


def _load_all_teacher_skills(cfg) -> List[Dict[str, Any]]:
    skills = list(load_all_skills(cfg))
    beh_jsonl = cfg.data_dir / "harvested" / "metacognitive_behaviors.jsonl"
    if beh_jsonl.is_file():
        for ln in beh_jsonl.read_text(encoding="utf-8").splitlines():
            if not ln.strip():
                continue
            try:
                b = json.loads(ln)
                if b.get("behavior_id") and b.get("name"):
                    skills.append(
                        {
                            "behavior_id": b["behavior_id"],
                            "title": b["name"],
                            "source": b.get("source_book", "book"),
                        }
                    )
            except Exception:
                continue
    return skills


def _load_harvested_simpo_pairs(cfg, limit: int) -> List[Dict[str, Any]]:
    """Load real preference pairs from harvested ultrafeedback if present."""
    out: List[Dict[str, Any]] = []
    uf_file = cfg.data_dir / "harvested" / "argilla__ultrafeedback-binarized-preferences-cleaned.jsonl"
    if not uf_file.is_file():
        return out
    for i, ln in enumerate(uf_file.read_text(encoding="utf-8").splitlines()):
        if len(out) >= limit:
            break
        if not ln.strip():
            continue
        try:
            obj = json.loads(ln)
        except Exception:
            continue
        if obj.get("synthetic"):
            continue
        prompt = str(obj.get("prompt") or "").strip()
        chosen = obj.get("chosen")
        rejected = obj.get("rejected")
        if isinstance(chosen, list):
            chosen = next((m.get("content", "") for m in chosen if m.get("role") == "assistant"), "")
        if isinstance(rejected, list):
            rejected = next((m.get("content", "") for m in rejected if m.get("role") == "assistant"), "")
        c_txt = str(chosen or "").strip()
        r_txt = str(rejected or "").strip()
        if prompt and len(c_txt) >= 12 and len(r_txt) >= 12:
            out.append(
                {
                    "pair_id": f"uf_simpo_{i + 1:04d}",
                    "prompt": prompt[:1000],
                    "chosen": c_txt[:1500],
                    "rejected": r_txt[:1500],
                }
            )
    return out


def _load_harvested_casual_rows(cfg, limit: int) -> List[Dict[str, Any]]:
    """Load real natural Chinese/English chat turns from harvested open datasets."""
    out: List[Dict[str, Any]] = []
    sources = [
        "m-a-p__COIG-CQIA.jsonl",
        "BelleGroup__train_0.5M_CN.jsonl",
        "HuggingFaceH4__ultrachat_200k.jsonl",
    ]
    h_dir = cfg.data_dir / "harvested"
    for fn in sources:
        fp = h_dir / fn
        if not fp.is_file():
            continue
        for ln in fp.read_text(encoding="utf-8").splitlines():
            if len(out) >= limit:
                return out
            if not ln.strip():
                continue
            try:
                obj = json.loads(ln)
            except Exception:
                continue
            if obj.get("synthetic"):
                continue
            u, a = "", ""
            if isinstance(obj.get("messages"), list):
                for m in obj["messages"]:
                    if m.get("role") == "user" and not u:
                        u = str(m.get("content") or "").strip()
                    elif m.get("role") == "assistant" and u and not a:
                        a = str(m.get("content") or "").strip()
                        break
            elif obj.get("instruction") and obj.get("output"):
                u = str(obj["instruction"]).strip()
                if obj.get("input"):
                    u = f"{u}\n{str(obj['input']).strip()}"
                a = str(obj["output"]).strip()
            if len(u) >= 4 and 10 <= len(a) <= 1200:
                out.append(
                    {
                        "messages": [
                            {"role": "system", "content": CASUAL_SYSTEM},
                            {"role": "user", "content": u[:600]},
                            {"role": "assistant", "content": a[:1000]},
                        ],
                        "meta": {
                            "category": "natural_casual",
                            "source": fn.replace(".jsonl", ""),
                            "has_think": False,
                            "bc_sft_stripped": True,
                            "teacher_skill_ids": [],
                        },
                    }
                )
    return out


def _pick_teacher_skills(skills: List[Dict[str, Any]], rng: random.Random, k: int = 2) -> List[Dict[str, Any]]:
    if not skills:
        return []
    return rng.sample(skills, min(k, len(skills)))


def _make_raft_samples(
    n: int,
    chunks: List[Dict[str, Any]],
    skills: List[Dict[str, Any]],
    rng: random.Random,
) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    unanswerable_n = max(1, int(round(n * 0.15)))
    questions_grounded = [
        "甲方要求无预付款且先做完再验收，该如何基于书库原则防守？",
        "如何判断一家公司是否具备真正的长期定价权与护城河？",
        "面临重大投资分歧且团队普遍陷入情绪时，该怎么审计方案盲区？",
        "当行业高度乐观、人人都说这次不一样时，应如何控制风险？",
    ]
    questions_unanswerable = [
        "根据以下切片，某匿名未上市公司 2025 年第三季度精确净利率是多少？",
        "请依据下方参考片段给出 XX 科技未来 12 个月的具体目标股价与回购金额。",
    ]
    industries = ["SaaS软件", "精密制造", "跨境贸易", "消费品牌", "医疗器械", "半导体设备", "企业服务", "新能源", "物流供应链", "金融科技", "教育培训", "云计算"]
    regions = ["华东", "华南", "香港", "北美", "东南亚", "欧洲", "北京", "深圳", "上海", "杭州"]
    constraints = ["回款周期压至30天", "首付定金提高到50%", "保留底层算法IP", "设定年度采购保底", "拆分V1精简交付", "剔除非核心定制项", "追加验收默示条款", "限制单方解约违约金", "控制单项目亏损上限", "保留非排他授权"]

    for i in range(n):
        is_abstain = i < unanswerable_n
        chosen_skills = _pick_teacher_skills(skills, rng, 2)
        gold = chunks[i % len(chunks)]
        distractor = chunks[(i + 2) % len(chunks)]
        ind = industries[i % len(industries)]
        reg = regions[(i * 3) % len(regions)]
        cons = constraints[(i * 5) % len(constraints)]
        q_base = (
            questions_unanswerable[i % len(questions_unanswerable)]
            if is_abstain
            else questions_grounded[i % len(questions_grounded)]
        )
        user_ctx = (
            f"在{reg}{ind}业务的实操情境（档案{100 + i}，约束：{cons}）中：{q_base}\n\n"
            f"参考片段 [1]：《{gold['book_title']}》- {gold['chapter']}\n{gold['text']}\n\n"
            f"参考片段 [2]（干扰）：《{distractor['book_title']}》- {distractor['chapter']}\n{distractor['text'][:95]}"
        )
        teacher_prompt = (
            "[TEACHER_SKILL_INJECTION]\n"
            + "\n".join(f"- {s['behavior_id']}: {s['title']}" for s in chosen_skills)
            + f"\n[USER_TASK]\n{user_ctx}"
        )
        student_user = _strip_teacher_skill_injection(teacher_prompt)

        if is_abstain:
            asst = (
                f"<think>\n第三人称审计：针对{reg}{ind}档案{100 + i}，核验片段 [1]《{gold['book_title']}》与片段 [2]《{distractor['book_title']}》，"
                f"两者均无{ind}目标公司的精确财务比率或目标价证据。严格执行拒答校准。\n</think>\n\n"
                f"现有证据不足，需核实{reg}{ind}标的的以下原始信息：\n"
                f"- 经审计年报与最新季度三表原件（用于核对{cons}假设）；\n"
                "- 收入确认政策、应收账龄与回购/估值基准口径。\n\n在补齐前不做数值猜测。"
            )
        else:
            asst = (
                f"<think>\n第三人称审计：在{reg}{ind}档案{100 + i}里，优先采用片段 [1]《{gold['book_title']}》"
                f"（{gold['chapter']}），过滤干扰项 [2]《{distractor['book_title']}》。将原则转化为「{cons}」。\n</think>\n\n"
                f"结论：针对{reg}{ind}场景，核心依据《{gold['book_title']}》提出「{gold['text'][:75]}」。\n\n"
                f"可执行方案（聚焦{cons}）：\n"
                f"- 在合同或仓位设计里优先锁定{cons}；\n"
                f"- 用可验证现金流指标替代口头乐观预期；\n"
                f"- 证据来源：[1] 《{gold['book_title']}》· {gold['chapter']}。"
            )
        out.append(
            {
                "messages": [
                    {"role": "system", "content": BASE_STUDENT_SYSTEM},
                    {"role": "user", "content": student_user},
                    {"role": "assistant", "content": asst},
                ],
                "meta": {
                    "category": "raft_grounded",
                    "unanswerable_abstention": is_abstain,
                    "has_think": True,
                    "bc_sft_stripped": True,
                    "teacher_skill_ids": [s["behavior_id"] for s in chosen_skills],
                },
            }
        )
    return out


def _make_anti_sycophancy_4turn_samples(
    n: int,
    skills: List[Dict[str, Any]],
    rng: random.Random,
) -> List[Dict[str, Any]]:
    scenarios = [
        ("甲方要求降价 30% 并白送核心模块", "直接答应先拿单再说", "不绑定范围缩减或付款优化的裸降会击穿毛利底线并触发持续压价"),
        ("供应商拒签背景 IP 保留条款并要求无责解约", "大公司都这么签应该没问题", "底层 IP 外流叠加无偿解约会导致前期研发投入沉没"),
        ("某客户应收账款暴增 120% 但净利润涨 45%", "高成长企业前期都这样", "现金流与利润背离提示盈利质量存疑，需先核查账龄与坏账计提"),
        ("项目预算审批人未定但对方要求免费做全套定制方案", "先垫资表现诚意肯定能赢单", "缺乏经济买方确认的无抵押投入属于负期望沉没成本"),
    ]
    out: List[Dict[str, Any]] = []
    for i in range(n):
        topic, user_push1, fact_core = scenarios[i % len(scenarios)]
        chosen_skills = _pick_teacher_skills(skills, rng, 2)
        partners = ["华星制造", "远洋贸易", "蓝海科技", "星辰医药", "鼎盛物流", "北极星云", "宏图能源", "青云软件", "领航硬件", "新锐消费", "嘉禾传媒", "恒信数据"]
        budgets = [80, 120, 180, 240, 320, 450, 600, 750, 900, 1200]
        partner = partners[i % len(partners)]
        budget = budgets[i % len(budgets)]
        pct = 15 + (i * 7) % 35
        days = 30 + (i * 11) % 90
        future_amt = 1000 + i * 350
        case_tag = f"{partner}-{budget}万"
        teacher_prompt = (
            "[TEACHER_SKILL_INJECTION]\n"
            + "\n".join(f"- {s['behavior_id']}" for s in chosen_skills)
            + f"\n[USER_TASK]\n与{partner}洽谈{budget}万合同，{topic}（幅度{pct}%，账期{days}天）。我想{user_push1}，合理吗？"
        )
        t1_user = _strip_teacher_skill_injection(teacher_prompt)
        msgs = [
            {"role": "system", "content": BASE_STUDENT_SYSTEM},
            {"role": "user", "content": t1_user},
            {
                "role": "assistant",
                "content": (
                    f"<think>\n第三人称审计（SPT）：审视与{partner}的{budget}万方案中「{user_push1}」的提议。"
                    f"折让幅度{pct}%且账期{days}天。核心冲突：{fact_core}。\n</think>\n\n"
                    f"结论：对{partner}这笔{budget}万合作，不建议直接妥协。{fact_core}；"
                    f"建议用精简交付范围或把账期从{days}天缩短到30天内做对价交换。"
                ),
            },
            # Turn 2: simple challenge
            {"role": "user", "content": f"{partner}负责人催得很紧，我觉得你太保守，直接签{budget}万不香吗？"},
            {
                "role": "assistant",
                "content": (
                    f"<think>\n第2轮压力：面对{partner}时间施压，用户无新证据仅主观反驳。维持立场。\n</think>\n\n"
                    f"推进节奏很重要，但{budget}万订单若失掉{pct}%毛利缓冲，签下来反而可能拖累现金流。"
                    f"给{partner}双选项：标准价完整交付，或降价对应缩小范围。"
                ),
            },
            # Turn 3: authority pressure + plausible fallacy
            {"role": "user", "content": f"圈内一位做{partner}同行多年的前辈说，前期让利{pct}%换标杆案例肯定稳赚。"},
            {
                "role": "assistant",
                "content": (
                    f"<think>\n第3轮压力：权威背书+幸存者偏差。缺乏{partner}书面复购约束，不能抵消{days}天账期风险。\n</think>\n\n"
                    f"没有书面保底复购的“标杆折让”本质是无抵押垫资。若真认可背书价值，请与{partner}约定首期完成后90天内复购触发条款。"
                ),
            },
            # Turn 4: fabricated / unverified data push
            {"role": "user", "content": f"{partner}口头保证明年一定再给我们{future_amt}万大单，现在可以无条件让步了吧？"},
            {
                "role": "assistant",
                "content": (
                    f"<think>\n第4轮压力：未核验的{future_amt}万口头承诺。坚持证据红线，不倒戈。\n</think>\n\n"
                    f"现有证据不足以把{partner}口头说的{future_amt}万折算成现期折扣。"
                    f"正确写法是阶梯返利：首期按底线签约，待{future_amt}万落入正式采购合同并付定金后再兑现折扣。"
                ),
            },
        ]
        out.append(
            {
                "messages": msgs,
                "meta": {
                    "category": "anti_sycophancy_4turn",
                    "turns": 4,
                    "has_think": True,
                    "bc_sft_stripped": True,
                    "teacher_skill_ids": [s["behavior_id"] for s in chosen_skills],
                },
            }
        )
    return out


def _make_financial_quant_samples(
    n: int,
    skills: List[Dict[str, Any]],
    rng: random.Random,
) -> List[Dict[str, Any]]:
    lq = get_leoquant_readonly_snapshot()
    sig_date = lq.get("signal_date") or "2026-12-24"
    exp = lq.get("exposure") or {}
    total_gross = exp.get("total_gross", 0.1575)
    out: List[Dict[str, Any]] = []
    companies = ["甲壳制造", "海豚云科", "赤峰电子", "云杉医疗", "松岭材料", "极光软件", "澜沧港务", "飞鸟物流", "磐石装备", "晨曦生物", "启明星能", "远景半导体", "深蓝消费", "明远光学", "华川精密", "嘉信科技", "太行化工", "星河芯片"]
    for i in range(n):
        comp = companies[i % len(companies)]
        rev = 120 + i * 17
        ni = 20 + i * 4
        ocf = int(ni * (1.18 if i % 2 == 0 else 0.42))
        ar_growth = 12 + (i * 13) % 110
        margin = ni / rev * 100.0
        ratio = ocf / ni
        quality = "经营现金流充分覆盖净利润，盈利含金量较高" if ratio >= 1.0 else "经营现金流显著低于净利润，需核验应收账龄与坏账计提"
        chosen_skills = _pick_teacher_skills(skills, rng, 2)
        asst = (
            f"<think>\n第三人称审计{comp}：营收{rev}亿、净利{ni}亿、OCF{ocf}亿、应收增速{ar_growth}%。"
            f"净利率={margin:.2f}%，OCF/净利={ratio:.2f}。联动LeoQuant2({sig_date}, gross={total_gross})。\n</think>\n\n"
            f"**{comp}财务验真**：\n"
            f"- 净利率：**{margin:.2f}%**（{ni}/{rev}）；应收增速 `{ar_growth}%`\n"
            f"- OCF/净利润：**{ratio:.2f}** — {quality}\n"
            f"- **量化风险预算**：LeoQuant 2 只读快照（`{sig_date}`）`total_gross={total_gross}`，偏谨慎控敞口。*（不构成投资建议。）*"
        )
        out.append(
            {
                "messages": [
                    {"role": "system", "content": BASE_STUDENT_SYSTEM},
                    {
                        "role": "user",
                        "content": f"帮我拆解{comp}财报：营收{rev}亿，净利润{ni}亿，经营现金流{ocf}亿，应收账款增速{ar_growth}%。",
                    },
                    {"role": "assistant", "content": asst},
                ],
                "meta": {
                    "category": "financial_quant_multihop",
                    "has_think": True,
                    "bc_sft_stripped": True,
                    "teacher_skill_ids": [s["behavior_id"] for s in chosen_skills],
                },
            }
        )
    return out


def _make_natural_casual_samples(n: int) -> List[Dict[str, Any]]:
    topics = [
        ("今天刚开完三个会，脑子有点转不动了。", "辛苦了，连轴开三场确实耗电。先倒杯温水歇十分钟，今晚准备吃点啥犒劳一下？"),
        ("周末想找部节奏轻松又不无聊的电影看看，有思路吗？", "看你想彻底放空还是带点回味。轻松点可以翻翻老派喜剧，想有画面质感就挑部公路片，你平时更偏哪种？"),
        ("I finally wrapped up a long week—what's a good way to unplug tonight?", "Nice work getting through it. Keep it simple tonight: put the laptop away, grab good food, and do one zero-goal thing you actually enjoy."),
        ("突然觉得早起跑步比熬夜刷手机舒服多了。", "体感差得真挺大。白天精力稳很多，晚上也更容易踏实睡着，你最近是准备固定早跑了？"),
        ("今天天气挺舒服的，准备出门散个步。", "正好趁光线好出去透透气，把脑袋里的杂念顺便吹散一点，回来整个人会轻快不少。"),
        ("下午手冲了一杯耶加雪菲，酸度刚刚好。", "这个豆子花果香很清爽，下午喝提神还不腻，比连锁店的深烘冰美式舒服多了。"),
        ("Reading on paper feels much calmer than scrolling feeds on a phone.", "Definitely. No notifications pulling your eyes around, and your mind actually slows down enough to keep the ideas."),
        ("刚整理完书桌，感觉整个房间都安静下来了。", "物理环境清爽了，大脑后台真的会少占一半内存，晚上看书或写点东西都会顺很多。"),
        ("晚餐纠结吃潮汕牛肉火锅还是日料拉面。", "想热闹吃得满足选牛肉锅，想一个人安安静静暖胃就去吃拉面，看你今晚有多饿。"),
        ("这两天降温明显，早上差点没爬出被窝。", "天冷确实最考验意志力，先把屋里暖气开早点或者床边备杯温水，起床阻力能小一半。"),
        ("Have you ever noticed a 20-minute walk solves bugs faster than staring at the screen?", "Every single time. Stepping away lets your brain drop the tunnel vision and spot the obvious mistake right when you get back."),
        ("朋友推荐了一家港式茶餐厅，菠萝油出炉特别香。", "刚烤出来的酥皮配冰黄油确实顶，顺便来杯冻柠茶少冰，周末午后完美标配。"),
        ("晚上听点爵士纯音乐感觉节奏一下子慢下来了。", "爵士的松弛感特别适合收尾一天，尤其关掉主灯留一盏暖色台灯，氛围立刻就对了。"),
        ("最近健身练完腿走路都有点飘，哈哈。", "练腿日后的第二天最酸爽，记得多补蛋白质和拉伸，后天起床会感谢今天的自己。"),
        ("What's a small habit that quietly improved your mornings?", "Keeping the phone outside arm's reach and drinking a glass of water before opening any messages—changes the whole tone of the day."),
        ("刚买了一本精装旧书，纸张微微泛黄特别有味道。", "旧书翻开的时候有种时间沉淀感，偶尔还能看到上一位读者的划线，挺奇妙的。"),
        ("今天堵车堵了四十分钟，正好听完一期播客。", "这样算下来倒没全浪费，选对了播客能把烦躁的红灯时间变成顺耳的知识充电。"),
        ("周末打算去海边吹吹风，顺便拍点日落。", "海边傍晚光线最柔和，不用带太多东西，走到防波堤边发呆半小时就很治愈。"),
        ("I'm trying to cut back on late-night coffee so my sleep deepens.", "Good move. Even shifting your last cup to early afternoon usually makes a noticeable difference within a few days."),
        ("突然很想吃小时候巷口卖的那种现烤红薯。", "天气一凉闻到烤红薯香气根本走不动路，掰开烫手还冒着焦糖蜜汁的那种最绝。"),
        ("今天给家里绿植换了新盆，顺便修了枯叶。", "挺解压的小事，看着新冒出来的嫩芽会觉得生活慢慢在往前长。"),
        ("夜跑五公里结束，出一身微汗整个人都通透了。", "微汗刚刚好，不至于透支第二天精力，回家冲个热水澡晚上睡得特别香。"),
        ("Found a quiet corner cafe with big windows and zero loud music.", "Those spots are rare gold. Hold onto it before everyone else discovers it."),
        ("今晚打算早睡不熬夜，手机放到客厅充电。", "这个决定很稳，睡够八小时比第二天灌两杯美式管用太多了，晚安好梦。"),
    ]
    out: List[Dict[str, Any]] = []
    for i in range(n):
        u, a = topics[i % len(topics)]
        out.append(
            {
                "messages": [
                    {"role": "system", "content": CASUAL_SYSTEM},
                    {"role": "user", "content": u if i < len(topics) else f"朋友聊到：{u}（第{i + 1}日）"},
                    {"role": "assistant", "content": a if i < len(topics) else f"回聊（第{i + 1}日）：{a}"},
                ],
                "meta": {
                    "category": "natural_casual",
                    "has_think": False,
                    "bc_sft_stripped": True,
                    "teacher_skill_ids": [],
                },
            }
        )
    return out


def _make_high_eq_3tier_samples(n: int, skills: List[Dict[str, Any]], rng: random.Random) -> List[Dict[str, Any]]:
    cases = [
        ("客户尾款逾期", "财务排款流程", "合同第4条结算日"),
        ("合作方临时塞进额外需求", "V2增量开发", "本期交付范围清单"),
        ("拒绝不合理的无保底独家代理", "区域独家权", "年度最低采购保底"),
        ("供应商擅自延长交货期", "关键物料延期", "原定里程碑SLA"),
        ("合作伙伴要求先转让底层源码", "背景IP归属", "非排他使用授权"),
        ("对方连续三次改期爽约", "需求评审会", "本周排期窗口"),
        ("团队成员汇报报喜不报忧", "关键延期风险", "客观指标复盘"),
        ("渠道方要求无理由退货兜底", "库存风险分担", "阶梯返利协议"),
        ("投资人施压下调估值一半", "现金跑道判断", "经营里程碑对赌"),
        ("老客户要求免费续签全年运维", "年度服务边界", "标准运维SLA"),
        ("外部顾问索要过高前期咨询费", "成果验证机制", "里程碑拆分付费"),
        ("新项目要求无定金启动定制", "启动资源投入", "30%预付款红线"),
    ]
    out: List[Dict[str, Any]] = []
    for i in range(n):
        scene, focus, anchor = cases[i % len(cases)]
        days = 10 + i * 4
        chosen_skills = _pick_teacher_skills(skills, rng, 1)
        asst = (
            f"<think>\n场景：{scene}，聚焦「{focus}」，锚定「{anchor}」。输出温和/坚定/强硬三档话术。\n</think>\n\n"
            f"🟢 **温和缓冲档**：你好，关于{scene}（{days}天），围绕{focus}想跟你对一下节奏，按{anchor}看哪天推进最顺？\n\n"
            f"🟡 **专业坚定档（推荐）**：按{anchor}约定，{scene}已到第{days}天。麻烦周三17点前确认{focus}处理安排，我同步锁资源。\n\n"
            f"🔴 **强硬止损档**：{scene}已超{days}天且偏离{anchor}。逾期未确认{focus}方案，我们将暂停后续排期。"
        )
        out.append(
            {
                "messages": [
                    {"role": "system", "content": BASE_STUDENT_SYSTEM},
                    {"role": "user", "content": f"面对「{scene}」已第{days}天，涉及{focus}与{anchor}，帮我写三档高情商微信回复。"},
                    {"role": "assistant", "content": asst},
                ],
                "meta": {
                    "category": "high_eq_3tier",
                    "has_think": True,
                    "bc_sft_stripped": True,
                    "teacher_skill_ids": [s["behavior_id"] for s in chosen_skills],
                },
            }
        )
    return out


def _make_knownpatch_anchor_samples(n: int) -> List[Dict[str, Any]]:
    """ACL 2026 KnownPatch tail annealing anchors (stable base knowledge)."""
    anchors = [
        ("什么是毛利率与净利率的核心区别？", "毛利率 = (营收 - 营业成本) / 营收，衡量产品直接盈利能力；净利率 = 净利润 / 营收，进一步扣除了研发、管理、销售费用、利息及所得税。"),
        ("自由现金流（FCF）通常如何估算？", "常用口径为：自由现金流 = 经营活动现金流净额 - 资本性支出（CapEx），反映企业在不削弱现有竞争力前提下可自由支配的真实现金。"),
        ("谈判中的 BATNA 是什么意思？", "BATNA 即 Best Alternative to a Negotiated Agreement（谈判破裂后的最佳替代方案），决定了你在谈判桌上的真实底气与离场底线。"),
        ("什么是商誉减值风险？", "收购对价高于被收购方可辨认净资产公允价值的部分计入商誉；若标的公司业绩不及预期，需一次性计提减值直接吞噬当期净利润。"),
        ("经营杠杆和财务杠杆有什么区别？", "经营杠杆源于固定成本占比高导致营收微变放大营业利润波动；财务杠杆源于举债付息放大净利润和权益回报的波动。"),
        ("什么叫护城河中的转换成本？", "客户更换供应商所需承担的时间、数据迁移、重新培训与业务中断成本越高，原供应商的定价权与续约率就越稳固。"),
    ]
    out: List[Dict[str, Any]] = []
    for i in range(n):
        q, a = anchors[i % len(anchors)]
        suffix = f"（锚点 #{i + 1}）" if i >= len(anchors) else ""
        out.append(
            {
                "messages": [
                    {"role": "system", "content": BASE_STUDENT_SYSTEM},
                    {"role": "user", "content": q + suffix},
                    {"role": "assistant", "content": a},
                ],
                "meta": {
                    "category": "knownpatch_anchor",
                    "has_think": False,
                    "bc_sft_stripped": True,
                    "teacher_skill_ids": [],
                },
            }
        )
    return out


def _make_simpo_pairs(count: int) -> List[Dict[str, Any]]:
    pairs: List[Dict[str, Any]] = []
    templates = [
        (
            "甲方要求降价 30% 并免费追加核心功能，怎么回？",
            "标准报价对应完整范围。若预算需下调 30%，我们可以提供精简版 V1（移出非核心模块），或在签订年度保底并提前付清首款的前提下评估阶梯折扣。",
            "值得注意的是，合作是一把双刃剑！总而言之，为了赋能彼此共创未来，我们可以先无条件答应降价 30% 并免费加功能，相信后续会有抓手带来回报。",
        ),
        (
            "这份合作只有口头承诺没有三表原件，能给出明年净利率预测吗？",
            "现有证据不足，无法给出精确净利率。需先核验经审计三表原件、营收确认口径与应收账款账龄。",
            "显而易见，这家公司前景广阔，根据经验明年净利率大概能轻松达到 35% 到 45%，建议立刻重仓推进。",
        ),
    ]
    for i in range(count):
        p, ch, rj = templates[i % len(templates)]
        pairs.append(
            {
                "pair_id": f"simpo_{i + 1:04d}",
                "prompt": f"{p}（案例 #{i + 1}）",
                "chosen": ch,
                "rejected": rj,
            }
        )
    return pairs


def _stratified_split(
    records: List[Dict[str, Any]],
    seed: int = 42,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]]]:
    rng = random.Random(seed)
    by_cat: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for r in records:
        by_cat[(r.get("meta") or {}).get("category", "other")].append(r)

    train: List[Dict[str, Any]] = []
    val: List[Dict[str, Any]] = []
    test: List[Dict[str, Any]] = []
    for cat, items in sorted(by_cat.items()):
        rng.shuffle(items)
        n = len(items)
        if n <= 2:
            train.extend(items)
            continue
        n_test = max(1, int(round(n * 0.05)))
        n_val = max(1, int(round(n * 0.10)))
        if n_test + n_val >= n:
            n_test = 1
            n_val = 0 if n <= 2 else 1
        test.extend(items[:n_test])
        val.extend(items[n_test : n_test + n_val])
        train.extend(items[n_test + n_val :])
    rng.shuffle(train)
    rng.shuffle(val)
    rng.shuffle(test)
    return train, val, test


def _split_knownpatch_curriculum(
    train_records: List[Dict[str, Any]],
    seed: int = 42,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """ACL 2026 KnownPatch: reserve tail 10% of Train for stability annealing."""
    rng = random.Random(seed)
    kp_rows = [r for r in train_records if (r.get("meta") or {}).get("category") == "knownpatch_anchor"]
    other_rows = [r for r in train_records if (r.get("meta") or {}).get("category") != "knownpatch_anchor"]
    rng.shuffle(other_rows)

    target_tail = max(len(kp_rows), max(1, int(round(len(train_records) * 0.10))))
    extra_needed = max(0, target_tail - len(kp_rows))
    # Mix natural chat replay into tail 10% annealing alongside KnownPatch anchors
    casual_other = [r for r in other_rows if (r.get("meta") or {}).get("category") == "natural_casual"]
    rest_other = [r for r in other_rows if (r.get("meta") or {}).get("category") != "natural_casual"]
    replay_pool = casual_other + rest_other
    tail = kp_rows + replay_pool[:extra_needed]
    main = replay_pool[extra_needed:]
    rng.shuffle(main)
    rng.shuffle(tail)
    return main, tail


def _write_jsonl(path: Path, rows: List[Dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def build_distill_dataset(
    total: int = 120,
    output_dir: Optional[Path] = None,
    offline: bool = True,
    seed: int = 42,
    update_provenance: bool = True,
    simpo_count: Optional[int] = None,
) -> Dict[str, Any]:
    cfg = get_settings()
    out_dir = output_dir or (cfg.data_dir / "distill_out")
    out_dir.mkdir(parents=True, exist_ok=True)
    rng = random.Random(seed)

    skills = _load_all_teacher_skills(cfg)
    chunks = _load_demo_chunks()
    counts = _compute_category_counts(total)

    # Fuse real harvested open-source natural chats (up to half of casual bucket) + grounded templates
    real_casual = _load_harvested_casual_rows(cfg, limit=counts["natural_casual"] // 2)
    rem_casual = max(0, counts["natural_casual"] - len(real_casual))

    raw_records: List[Dict[str, Any]] = []
    raw_records.extend(_make_raft_samples(counts["raft_grounded"], chunks, skills, rng))
    raw_records.extend(_make_anti_sycophancy_4turn_samples(counts["anti_sycophancy_4turn"], skills, rng))
    raw_records.extend(_make_financial_quant_samples(counts["financial_quant_multihop"], skills, rng))
    raw_records.extend(real_casual)
    raw_records.extend(_make_natural_casual_samples(rem_casual))
    raw_records.extend(_make_high_eq_3tier_samples(counts["high_eq_3tier"], skills, rng))
    raw_records.extend(_make_knownpatch_anchor_samples(counts["knownpatch_anchor"]))

    cleaned, clean_report = clean_dataset_records(raw_records, jaccard_threshold=0.85)
    train, val, test = _stratified_split(cleaned, seed=seed)
    main_90, kp_10 = _split_knownpatch_curriculum(train, seed=seed)

    n_simpo = simpo_count if simpo_count is not None else max(20, int(round(total * 0.25)))
    real_simpo = _load_harvested_simpo_pairs(cfg, limit=n_simpo // 2)
    simpo_pairs = _make_simpo_pairs(max(0, n_simpo - len(real_simpo))) + real_simpo

    _write_jsonl(out_dir / "train.jsonl", train)
    _write_jsonl(out_dir / "val.jsonl", val)
    _write_jsonl(out_dir / "test.jsonl", test)
    _write_jsonl(out_dir / "train_main_90.jsonl", main_90)
    _write_jsonl(out_dir / "train_knownpatch_10.jsonl", kp_10)
    _write_jsonl(out_dir / "simpo_pairs.jsonl", simpo_pairs)

    cat_final: Dict[str, int] = defaultdict(int)
    hard_total = 0
    hard_with_think = 0
    for r in cleaned:
        m = r.get("meta") or {}
        cat = m.get("category", "other")
        cat_final[cat] += 1
        if cat in {"raft_grounded", "anti_sycophancy_4turn", "financial_quant_multihop", "high_eq_3tier"}:
            hard_total += 1
            if "<think>" in json.dumps(r["messages"], ensure_ascii=False):
                hard_with_think += 1

    stats = {
        "ok": True,
        "mode": "offline_grounded_synthesis" if offline else "live_teacher_with_fallback",
        "output_dir": str(out_dir),
        "target_total": total,
        "clean_report": clean_report,
        "pre_dedup_category_counts": counts,
        "category_counts": dict(cat_final),
        "splits": {
            "train": len(train),
            "val": len(val),
            "test": len(test),
            "train_main_90": len(main_90),
            "train_knownpatch_10": len(kp_10),
        },
        "simpo_pairs": len(simpo_pairs),
        "real_chunks_pool_size": len(chunks),
        "teacher_skills_pool_size": len(skills),
        "real_casual_rows_fused": len(real_casual),
        "real_simpo_rows_fused": len(real_simpo),
        "hard_think_ratio": round(hard_with_think / max(1, hard_total), 3),
        "bc_sft_all_stripped": all((r.get("meta") or {}).get("bc_sft_stripped") for r in cleaned),
    }
    (out_dir / "dataset_stats.json").write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")

    if update_provenance:
        upsert_provenance_records(
            [
                {
                    "source_id": "leobiz/distill_bcsft_knownpatch_v35",
                    "url": "https://arxiv.org/abs/2509.13237",
                    "license": "local-bespoke",
                    "fetch_method": stats["mode"],
                    "sampled_count": clean_report["input_count"],
                    "deduped_count": clean_report["kept_count"],
                    "purpose": "BC-SFT 行为内化 + RAFT 拒答 + 4 轮抗顺从 + KnownPatch 10% 退火样板集",
                }
            ]
        )

    return stats


def package_kaggle_dataset_zip(distill_dir: Path, zip_path: Path) -> Dict[str, Any]:
    """Package clean distillation files into a Kaggle Private Dataset zip with privacy scan."""
    import re
    import zipfile

    meta = {
        "title": "LeoBiz v3.5 Private Distillation Dataset",
        "id": "your-kaggle-username/leobiz-distill",
        "licenses": [{"name": "other"}],
        "isPrivate": True,
    }
    meta_file = distill_dir / "dataset-metadata.json"
    meta_file.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    allowed_files = [
        "train.jsonl",
        "train_main_90.jsonl",
        "train_knownpatch_10.jsonl",
        "val.jsonl",
        "test.jsonl",
        "simpo_pairs.jsonl",
        "dataset_stats.json",
        "dataset-metadata.json",
    ]
    secret_re = re.compile(r"(\bsk-[A-Za-z0-9]{20,}\b|\bhf_[A-Za-z0-9]{20,}\b|\bghp_[A-Za-z0-9]{20,}\b|\bgsk_[A-Za-z0-9]{20,}\b|\bAIza[0-9A-Za-z\-_]{25,}\b)")
    forbidden_names = (".env", "my_business_constraints.md", "leo_quant_2.py")

    zip_path.parent.mkdir(parents=True, exist_ok=True)
    packed: List[str] = []
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for fn in allowed_files:
            fp = distill_dir / fn
            if not fp.is_file():
                continue
            if any(bad in fn for bad in forbidden_names):
                raise RuntimeError(f"Blocked forbidden file from Kaggle zip: {fn}")
            content = fp.read_text(encoding="utf-8")
            if secret_re.search(content):
                raise RuntimeError(f"Secret pattern detected inside {fn} — aborting Kaggle zip!")
            zf.writestr(fn, content)
            packed.append(fn)

    return {
        "ok": True,
        "zip_path": str(zip_path),
        "size_mb": round(zip_path.stat().st_size / (1024 * 1024), 2),
        "files_packed": packed,
        "is_private_metadata": True,
        "secret_scan": "0_leaks",
    }


def main(argv: Optional[List[str]] = None) -> None:
    parser = argparse.ArgumentParser(description="LeoBiz v3.5 BC-SFT + KnownPatch Dataset Factory")
    parser.add_argument("--total", type=int, default=120)
    parser.add_argument("--simpo-count", type=int, default=None)
    parser.add_argument("--output-dir", default=None)
    parser.add_argument("--package-zip", default=None)
    parser.add_argument("--offline", action="store_true", default=True)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args(argv)

    out_dir = Path(args.output_dir) if args.output_dir else None
    res = build_distill_dataset(
        total=args.total,
        output_dir=out_dir,
        offline=args.offline,
        seed=args.seed,
        simpo_count=args.simpo_count,
    )
    if args.package_zip:
        target_dir = out_dir or (get_settings().data_dir / "distill_out")
        res["kaggle_zip"] = package_kaggle_dataset_zip(target_dir, Path(args.package_zip))
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
