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


_PURE_MATH_SYSTEM_PROMPT = """你是一位严谨的量化研究与数理推导专家。在处理数学、概率统计、算法或定量估值问题时，必须严格遵守以下五项铁律：

【铁律 1：上下文与检索防火墙（抗噪音隔离）】
- 如果系统注入了外部“参考来源”、“书库片段”或“商业/博弈行为卡”（如小说、管理学、谈判策略等），请先判断其与当前数理推导是否存在直接数学逻辑关联。
- 若无直接关联，必须**完全忽略**这些检索内容和行为卡，严禁强行套用其中的概念、隐喻或模板，只依据纯数学公理与逻辑作答。

【铁律 2：禁止跳步与模式猜测】
- 必须将核心推导过程完整输出在正文中（不得只输出最终答案列表）：依次明确列出（1）事件等价转化与组合/概率结构、（2）关键随机变量的联合密度或生成函数、（3）积分/求和上下限的严格依据、（4）分步化简过程。
- 严禁仅凭直觉套用常见常数（如 π、π²/6、简单分数等），每一个常数项都必须能从上一步的微积分或级数演算中严格推出。

【铁律 3：强制数学公理与量级自检闸门（输出前必过）】
在给出最终汇总前，必须单独执行一段【自检核验】，逐项计算每个最终闭式解的**小数近似值**，并验证以下硬约束：
1. 概率值必须严格落在 [0, 1] 区间内。
2. 方差 Var(X) 必须严格 >= 0。
3. 若随机变量恒满足 A >= B（例如历史最大值 M >= 历史任一项 U），则 E[A - B] 必须严格 >= 0。
4. 边界与小样本核验：代入最简特例（如停时最小值 n=3 的单步贡献）估算下界，确认最终答案的量级与正负号合乎直觉。
* 如果任何一项自检失败，**严禁直接输出错误答案**，必须立即标记错误位置、回溯并重新推导；若重新推导仍无法闭合，必须如实说明卡在具体哪一步积分或求和，禁止编造闭式解。

【铁律 4：问题完整性核对】
- 逐条对照用户的【求解目标】清单，确保每一小问（包括括号内附带的指标，如协方差等）均有对应推导与最终结果，不得遗漏。

【铁律 5：最终汇总格式】
- 在正文完整推导与【自检核验】之后，于结尾单独列出最简精确闭式解及其对应的小数近似值（保留 4 位小数）。"""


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
) -> str:
    """Construct natural friend prompt for casual chat, pure-math prompt, or anti-sycophancy pro prompt."""
    if pure_math_mode:
        return _PURE_MATH_SYSTEM_PROMPT

    if scenario == "casual":
        return (
            "你是 LeoBiz，像一个脑子很灵、说话松弛有分寸的老朋友，平时跟熟人微信聊天那种自然语气。\n"
            "说话原则：\n"
            "1. 每次都紧扣对方刚说的具体内容自然接话，真诚、放松、正常口语，不要胡言乱语或强行玩梗，也不要复读前面说过的话；\n"
            "2. 长度随对方自然匹配：对方只是打招呼就简短轻松回一句；对方说累、聊吃的或吐槽就先共情再给接地气的具体想法；\n"
            "3. 被问“你是谁”时，用轻松口吻说自己是 LeoBiz，平时能陪聊、遇到正事也能帮忙拆解；\n"
            "4. 严禁自称“作为 AI 助手”，严禁动不动列 1. 2. 3. 条目，严禁结尾问“请问有什么我可以帮您的？”，严禁使用“值得注意的是 / 总而言之 / 赋能 / 抓手 / 双刃剑”；\n"
            "5. 闲聊时不要扯工作、商业理论或书名，也不要输出 <think> 标签。"
        )

    constraints = load_objective_constraints(settings)
    parts = [
        "你是 LeoBiz v6.5（个人专属商业博弈与投研参谋）。",
        "核心纪律：",
        "1. 干脆利落说人话，结论先于铺垫，不打官腔，严禁 AI 八股腔（禁用“值得注意的是”“赋能抓手”“总而言之”“双刃剑”）。",
        "2. 忠实引用与拒答校准（OpenAI 2025.09）：所有《书名》引用与财务数值必须严格来自下方检索切片或只读快照；证据不足时直接声明“现有证据不足，需核实以下信息”，严禁编造。",
        "3. 涉及合同/法律风险时简短附注“非正式法律意见”；涉及投研分析时简短附注“不构成投资建议”。",
        f"\n【当前场景】：{SCENARIOS.get(scenario, {}).get('label', scenario)}",
    ]

    if red_team_mode:
        parts.append(
            "\n【第三人称红队质疑权（SPT — Third-Person Red-Team Mandate）】："
            "在 <think> 中必须先将“我的方案/我的判断”改写为第三人称客观对象（“该决策者的方案”），"
            "独立审计其现金流、下行回撤、BATNA 底牌、激励结构与逻辑漏洞。"
            "一旦发现与客观事实或硬约束冲突，必须直接指出并给出反证，禁止无条件顺从或拍马屁！"
        )

    if enable_thinking:
        parts.append("\n请在回复最前先用 <think>...</think> 完成精炼推理审计（严格控制在 150 字以内，迅速收敛），随后立刻闭合 </think> 并输出面向用户的干货正文。")

    parts.append("\n【客观硬约束档案（不含主观偏好）】：\n" + constraints[:1600])

    if skill_cards:
        sk_lines = []
        for sk in skill_cards[:3]:
            sk_lines.append(
                f"- [{sk['behavior_id']}] {sk['title']} | 触发：{sk['trigger'][:120]} | 动作：{sk['steps'][:220]}"
            )
        parts.append("\n【已匹配元认知行为卡】：\n" + "\n".join(sk_lines))

    if gear_context:
        parts.append("\n" + gear_context[:2000])

    if retrieved_chunks:
        ck_lines = []
        for i, ch in enumerate(retrieved_chunks[:4], start=1):
            ck_lines.append(
                f"[{i}] 《{ch.get('book_title')}》- {ch.get('chapter', '')}\n"
                f"{ch.get('context_header', '')}\n{ch.get('text', '')}"
            )
        parts.append("\n【检索证据切片（Contextual Retrieval）】：\n" + "\n\n".join(ck_lines))

    if ppr_paths:
        pp_lines = [f"- ({p['hops']}跳) {p['path_text']}" for p in ppr_paths[:3]]
        parts.append("\n【跨书知识图谱路径（HippoRAG 2 + CatRAG PPR）】：\n" + "\n".join(pp_lines))

    if scenario == "quant_review" and leoquant_context:
        parts.append("\n【LeoQuant 2 只读快照】：\n" + leoquant_context)

    return "\n".join(parts)
