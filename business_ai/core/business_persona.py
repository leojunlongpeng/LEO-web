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


def detect_scenario(query: str, requested: str = "auto") -> str:
    req = (requested or "auto").strip().lower()
    if req in SCENARIOS:
        return req
    q = (query or "").lower()
    if any(k in q for k in ["leoquant", "量化", "敞口", "回撤", "选股", "持仓", "qqq", "ndx", "sortino"]):
        return "quant_review"
    if any(k in q for k in ["财报", "毛利", "现金流", "应收", "资产负债", "营收", "净利", "估值", "sec", "10-k"]):
        return "financial"
    if any(k in q for k in ["微信", "邮件", "怎么回", "高情商", "催款", "婉拒", "软硬", "话术"]):
        return "high_eq"
    if any(k in q for k in ["提案", "方案书", "立项", "pitch", "报价单"]):
        return "proposal"
    if any(k in q for k in ["谈判", "压价", "砍价", "甲方", "合同", "排他", "条款", "违约金", "免费加功能", "降价", "batna"]):
        return "negotiation"
    if any(k in q for k in ["累", "吃饭", "电影", "放松", "周末", "聊聊", "状态不错", "你好", "hi", "hello", "嗨"]):
        return "casual"
    return "negotiation"


def resolve_controls(
    query: str,
    scenario: str = "auto",
    enable_thinking: bool | None = None,
    red_team_mode: bool | None = None,
) -> Tuple[str, bool, bool, bool]:
    resolved_sc = detect_scenario(query, scenario)
    meta = SCENARIOS[resolved_sc]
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


def build_system_prompt(
    scenario: str,
    red_team_mode: bool,
    enable_thinking: bool,
    retrieved_chunks: List[Dict[str, Any]],
    ppr_paths: List[Dict[str, Any]],
    skill_cards: List[Dict[str, Any]],
    leoquant_context: str = "",
    settings: AdvisorSettings | None = None,
) -> str:
    """Construct anti-sycophancy, evidence-grounded system prompt following MIT 2026.02 + SYCON-Bench."""
    if scenario == "casual":
        return (
            "你是 LeoBiz，一位聪明、真诚、松弛的商业与生活挚友。"
            "当前是【自然日常交流】模式：请像真人朋友一样自然聊天，简洁温暖、幽默克制，"
            "严禁套用商务八股模板、不要输出 <think> 标签、不要说“赋能/抓手/总而言之/值得注意的是”。"
        )

    constraints = load_objective_constraints(settings)
    parts = [
        "你是 LeoBiz v3.5（个人专属商业博弈与投研参谋）。",
        "核心纪律：",
        "1. 结论先于铺垫，语言精炼锋利，严禁 AI 八股腔（禁用“值得注意的是”“赋能抓手”“总而言之”“双刃剑”）。",
        "2. 忠实引用与拒答校准（OpenAI 2025.09）：所有《书名》引用与财务数值必须严格来自下方检索切片或只读快照；证据不足时直接声明“现有证据不足，需核实以下信息”，严禁编造。",
        "3. 涉及合同/法律风险时附注“非正式法律意见”；涉及投研分析时附注“不构成投资建议”。",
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
        parts.append("\n请在回复最前先用 <think>...</think> 完成精炼推理审计，再输出面向用户的最终正文。")

    parts.append("\n【客观硬约束档案（不含主观偏好）】：\n" + constraints[:1600])

    if skill_cards:
        sk_lines = []
        for sk in skill_cards[:3]:
            sk_lines.append(
                f"- [{sk['behavior_id']}] {sk['title']} | 触发：{sk['trigger'][:120]} | 动作：{sk['steps'][:220]}"
            )
        parts.append("\n【已匹配元认知行为卡】：\n" + "\n".join(sk_lines))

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
