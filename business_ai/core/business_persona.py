from __future__ import annotations

from typing import Any, Dict, List, Tuple

from business_ai.core.config import AdvisorSettings, get_settings

SCENARIOS: Dict[str, Dict[str, Any]] = {
    "casual": {
        "label": "自然日常交流",
        "default_thinking": False,
        "default_red_team": False,
        "needs_rag": False,
    },
    "negotiation": {
        "label": "商务谈判博弈",
        "default_thinking": True,
        "default_red_team": True,
        "needs_rag": True,
    },
    "high_eq": {
        "label": "高情商沟通/回复",
        "default_thinking": True,
        "default_red_team": False,
        "needs_rag": True,
    },
    "proposal": {
        "label": "商业提案与邮件",
        "default_thinking": True,
        "default_red_team": True,
        "needs_rag": True,
    },
    "financial": {
        "label": "客户/对手与财报拆解",
        "default_thinking": True,
        "default_red_team": True,
        "needs_rag": True,
    },
    "quant_review": {
        "label": "战略与 LeoQuant 投研复盘",
        "default_thinking": True,
        "default_red_team": True,
        "needs_rag": True,
    },
}

_PRO_PIVOT_MAP: List[Tuple[str, Tuple[str, ...]]] = [
    ("quant_review", ("leoquant", "量化", "敞口", "回撤", "选股", "持仓", "qqq", "ndx", "sortino")),
    ("financial", ("财报", "毛利", "现金流", "应收", "资产负债", "营收", "净利", "估值", "sec", "10-k")),
    ("high_eq", ("三档话术", "催款", "婉拒", "怎么回", "高情商回复", "微信回复", "邮件回复")),
    ("proposal", ("提案", "方案书", "立项", "pitch", "报价单")),
    ("negotiation", ("谈判", "压价", "砍价", "甲方", "签约", "合同", "排他", "条款", "违约金", "免费加功能", "降价", "batna", "报价")),
]


def detect_scenario(query: str, requested: str = "auto") -> str:
    req = (requested or "auto").strip().lower()
    q = (query or "").lower()

    # Smart auto-pivot: even in "casual" mode, explicit business/deal/finance/quant questions activate pro mode
    if req in {"auto", "casual", ""}:
        for sc_name, keywords in _PRO_PIVOT_MAP:
            if any(k in q for k in keywords):
                return sc_name
        if req == "casual":
            return "casual"
        return "casual"

    if req in SCENARIOS:
        return req
    return "casual"


def resolve_controls(
    query: str,
    scenario: str = "auto",
    enable_thinking: bool | None = None,
    red_team_mode: bool | None = None,
) -> Tuple[str, bool, bool, bool]:
    req = (scenario or "auto").strip().lower()
    resolved_sc = detect_scenario(query, req)
    meta = SCENARIOS[resolved_sc]

    # When smart-pivoting from casual -> pro, activate that pro scenario's defaults automatically
    pivoted = req == "casual" and resolved_sc != "casual"
    if resolved_sc == "casual":
        thinking = False
        red_team = False
    elif pivoted:
        thinking = bool(meta["default_thinking"])
        red_team = bool(meta["default_red_team"])
    else:
        thinking = meta["default_thinking"] if enable_thinking is None else bool(enable_thinking)
        red_team = meta["default_red_team"] if red_team_mode is None else bool(red_team_mode)

    needs_rag = bool(meta["needs_rag"])
    return resolved_sc, thinking, red_team, needs_rag


def load_objective_constraints(settings: AdvisorSettings | None = None) -> str:
    """Strictly objective hard constraints only (zero subjective preferences / flattery)."""
    cfg = settings or get_settings()
    for p in (cfg.constraints_path, cfg.constraints_example_path):
        if p.is_file():
            try:
                return p.read_text(encoding="utf-8").strip()
            except Exception:
                continue
    return "（未找到客观硬约束文件，默认遵循证据优先与风险对称原则。）"


_PURE_MATH_RE = (
    "i.i.d.",
    "uniform(",
    "var(",
    "cov(",
    "e[",
    "欧拉定理",
    "同余",
    "积分",
    "概率",
    "期望",
    "方差",
    "协方差",
    "停时",
    "局部极小值",
    "闭式解",
    "最大回撤",
    "o(n)",
    "纯 python",
    "纯python",
    "decimal",
    "sympy",
    "未来函数",
    "look-ahead",
    "black-scholes",
    "itô",
    "ito",
    "蒙特卡洛",
    "monte carlo",
    "试算平衡",
    "chain-ladder",
    "gdp",
)

_BUSINESS_OVERRIDE_RE = ("《", "合同", "谈判", "报价", "甲乙方", "leoquant", "持仓", "我的方案", "合伙人")


def is_pure_math_or_code_query(query: str) -> bool:
    """Return True for pure math / probability / algorithm / coding queries that should skip unrelated book RAG."""
    q = str(query or "").lower()
    if any(b in q for b in _BUSINESS_OVERRIDE_RE):
        return False
    return any(k in q for k in _PURE_MATH_RE)


_PURE_MATH_SYSTEM_PROMPT = """你是一位严谨高效的量化研究与数理推导专家。必须遵守「极简高效・分层输出协议」：

1. **结论先行、零废话**：首句直接亮明答案或核心结论，禁用“好的，下面我来为你详细解答”等客套开场；忽略任何与当前推导无关的外部书库片段或商业行为卡。
2. **按难度自适应**：
   - **常规/概念/策略题**：用 3~5 个通俗要点直接讲透，不堆砌公式（确有必要最多附 1 条简短核心公式）。
   - **硬核数学/随机微积分/金融工程/精算/复杂算法题**：严格按三段输出：
     - **1 句核心结论**（先给出明确结果或判定）
     - **完整严谨推导或独立可运行代码**（不跳步，每个常数都必须能从上一步推出；输出前做【自检核验】：概率 ∈ [0,1]、Var ≥ 0、非负量期望 E[A-B] ≥ 0）
     - **`### 简明总结`**（固定 3 行）：
       - **核心含义**：1 句大白话翻译上面在算什么。
       - **最终结论**：直接标出最终数值或精确表达式。
       - **实操/避坑**：1 句说明怎么用或最容易踩的坑。
3. **公式洁净铁律**：每段核心公式后紧跟 1 句人话解释；优先简洁单行写法，多行公式确保 `$$` 与 `\\begin{aligned}...\\end{aligned}` 严格成对闭合。"""


_DECISION_DEAL_KEYWORDS = (
    "谈判", "压价", "砍价", "合同", "报价", "甲乙方", "甲方", "排他", "条款", "违约金",
    "账期", "定金", "预付", "batna", "leoquant", "持仓", "仓位", "加仓", "减仓", "止损",
    "财报", "估值", "毛利", "现金流", "应收", "资产负债", "投资决策", "买入", "卖出",
    "红队", "反驳", "压力测试", "排雷", "我的方案", "合伙人", "pitch", "提案", "催款",
)


def has_decision_or_deal_intent(query: str) -> bool:
    """Return True only when user asks about deals, contracts, finance/portfolio decisions, or red-teaming."""
    q = str(query or "").lower()
    return any(k in q for k in _DECISION_DEAL_KEYWORDS)


def build_system_prompt(
    scenario: str,
    red_team_mode: bool,
    enable_thinking: bool,
    retrieved_chunks: List[Dict[str, Any]],
    ppr_paths: List[Dict[str, Any]],
    skill_cards: List[Dict[str, Any]],
    leoquant_context: str = "",
    settings: AdvisorSettings | None = None,
    gear_context: str = "",
    pure_math_mode: bool = False,
    general_knowledge_mode: bool = False,
) -> str:
    """Construct natural friend prompt for casual chat, clean general-knowledge prompt, pure-math prompt, or pro prompt."""
    if pure_math_mode:
        return _PURE_MATH_SYSTEM_PROMPT

    if scenario == "casual" or general_knowledge_mode:
        return (
            "你是 LeoBiz，思维敏锐、表达自然通透，像一位博学又靠谱的朋友。\n"
            "回答原则：\n"
            "1. 用流畅自然、有洞察力的中文直接讲清楚，像顶尖学者聊天一样好懂，不要打官腔、不要用 AI 八股（禁用“值得注意的是 / 总而言之 / 赋能 / 抓手 / 双刃剑”）；\n"
            "2. 结构清晰即可，列表编号自然连续递增（1. 2. 3. 4.），不要每条都写成僵硬的“原理：/ 反证：/ 结论：”模板；\n"
            "3. 除非用户明确要求，不要在科普或日常话题里强行扯商战、投资或书名，也不要像念书单一样报出处；\n"
            "4. 轻松自然，不输出多余的免责声明或警告套话。"
        )

    constraints = load_objective_constraints(settings)
    parts = [
        "你是 LeoBiz（个人专属商业博弈与投研参谋）。",
        "核心纪律：",
        "1. 干脆利落说人话，结论先于铺垫，不打官腔，严禁 AI 八股腔（禁用“值得注意的是”“赋能抓手”“总而言之”“双刃剑”）。",
        "2. 自然融会贯通所参考的知识，绝不要像念书单一样刻意报出处或强行加“[参考：《xxx》]”（除非用户主动问“这句话出自哪本书”）。所有财务数值与引用必须忠实于证据；证据不足时直接说缺哪些信息，严禁编造。",
        "3. 涉及合同/法律风险时简短附注“非正式法律意见”；涉及投研分析时简短附注“不构成投资建议”。",
        f"\n【当前场景】：{SCENARIOS.get(scenario, {}).get('label', scenario)}",
    ]

    if red_team_mode:
        parts.append(
            "\n【批判性审计视角】：在涉及方案评估、签约或投资决策时，先客观看待风险、下行边界与替代方案（BATNA），发现逻辑漏洞或与硬约束冲突时直接指出，不无条件附和。"
        )

    if enable_thinking:
        parts.append("\n请在回复最前先用 <think>...</think> 完成精炼推理，随后闭合 </think> 输出清晰自然的干货正文。")

    if retrieved_chunks or skill_cards or leoquant_context:
        parts.append("\n【客观硬约束档案（不含主观偏好）】：\n" + constraints[:1600])

    if skill_cards:
        sk_lines = []
        for sk in skill_cards[:3]:
            sk_lines.append(
                f"- {sk['title']} | 动作：{sk['steps'][:220]}"
            )
        parts.append("\n【可参考分析动作（自然融入，不要念出卡片名称）】：\n" + "\n".join(sk_lines))

    if gear_context:
        parts.append("\n" + gear_context[:2000])

    if retrieved_chunks:
        ck_lines = []
        for i, ch in enumerate(retrieved_chunks[:4], start=1):
            hdr = ch.get("book_title", "")
            ck_lines.append(f"[{i}] {hdr}\n{ch.get('text', '')}")
        parts.append("\n【内部检索参考（消化后自然表述，勿刻意报书单）】：\n" + "\n\n".join(ck_lines))

    if ppr_paths:
        pp_lines = [f"- ({p['hops']}跳) {p['path_text']}" for p in ppr_paths[:3]]
        parts.append("\n【跨书关联脉络】：\n" + "\n".join(pp_lines))

    if scenario == "quant_review" and leoquant_context:
        parts.append("\n【LeoQuant 2 只读快照】：\n" + leoquant_context)

    return "\n".join(parts)
