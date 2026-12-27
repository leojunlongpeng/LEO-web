"""Deterministic book-quality grader for LeoBiz v6.5 data engineering.

Tiers:
  S — core finance / investment / accounting / valuation / economics / strategy
  A — quality business history, cases, biographies, general finance/economics
  C — conspiracy, market mysticism, clickbait success/marketing boilerplate
"""
from __future__ import annotations

import re
from dataclasses import dataclass, asdict
from typing import Dict, List, Tuple

# Patterns that are almost always low-signal for model distillation.
HARD_C_PATTERNS: Tuple[str, ...] = (
    "货币战争",
    "阴谋",
    "共济会",
    "罗斯柴尔德",
    "光明会",
    "末日",
    "玄学",
    "易经",
    "风水",
    "占卜",
    "算命",
    "股神",
    "涨停",
    "擒庄",
    "跟庄",
    "庄家",
    "暴富",
    "稳赚",
    "躺赚",
    "财富密码",
    "成功学",
    "鸡汤",
    "传销",
    "彩票",
    "赌博",
    "看盘口诀",
    "短线秘籍",
)

# Soft C signals: only C when they dominate and no strong S/A anchor exists.
SOFT_C_PATTERNS: Tuple[str, ...] = (
    "秘籍",
    "秘笈",
    "必胜",
    "翻倍",
    "一年十倍",
    "快速致富",
    "营销",
    "微商",
    "流量变现",
    "吸引力法则",
    "潜意识致富",
    "炒股入门",
    "从零开始学炒股",
    "分时图",
    "K线",
    "k线",
    "炒股技巧",
    "选股技巧",
)

S_PATTERNS: Tuple[str, ...] = (
    "价值投资",
    "证券分析",
    "聪明的投资者",
    "穷查理",
    "巴菲特",
    "格雷厄姆",
    "芒格",
    "彼得林奇",
    "彼得·林奇",
    "费雪",
    "达利欧",
    "霍华德·马克斯",
    "投资最重要的事",
    "安全边际",
    "护城河",
    "财务报表",
    "财报",
    "财务分析",
    "会计",
    "管理会计",
    "成本会计",
    "审计",
    "公司理财",
    "公司金融",
    "公司估值",
    "估值",
    "投资学",
    "金融学",
    "金融工程",
    "金融科技",
    "行为金融",
    "量化投资",
    "量化",
    "投资组合",
    "风险管理",
    "资产配置",
    "固定收益",
    "衍生品",
    "期权",
    "期货",
    "债券",
    "估值建模",
    "DCF",
    "ROIC",
    "现金流",
    "市盈率",
    "资产负债表",
    "利润表",
    "现金流量表",
    "货币银行",
    "货币金融",
    "宏观经济学",
    "微观经济学",
    "计量经济",
    "国际金融",
    "经济学原理",
    "经济学通识",
    "博弈论",
    "谈判",
    "竞争战略",
    "企业战略",
    "商业模式",
    "并购",
    "私募股权",
    "风险投资",
    "创业融资",
    "CFA",
    "证券投资",
    "投资分析",
    "投资心理",
    "周期",
    "债务危机",
    "大萧条",
    "金融危机",
    "穷爸爸富爸爸",
    "财务自由之路",
)

A_PATTERNS: Tuple[str, ...] = (
    "金融",
    "投资",
    "股票",
    "基金",
    "证券",
    "理财",
    "财务",
    "经济",
    "商业",
    "资本",
    "银行",
    "保险",
    "货币",
    "外汇",
    "黄金",
    "财富",
    "华尔街",
    "交易",
    "企业",
    "管理",
    "营销",
    "创业",
    "产业",
    "供应链",
    "经济学",
    "金融史",
    "商业史",
    "传记",
    "案例",
    "帝国",
    "王朝",
    "危机",
    "繁荣",
    "萧条",
    "泡沫",
    "改革",
    "贸易",
    "全球化",
)


@dataclass
class GradeResult:
    tier: str
    score: float
    category: str
    reasons: List[str]
    author_or_category: str

    def to_dict(self) -> Dict[str, object]:
        return asdict(self)


def _compact(text: str) -> str:
    return re.sub(r"\s+", "", str(text or ""))


def _dedupe_hits(patterns: Tuple[str, ...], haystack: str) -> List[str]:
    seen: List[str] = []
    for p in patterns:
        if p.lower() in haystack and p not in seen:
            seen.append(p)
    return seen


def _category_for(title: str, s_hits: List[str]) -> str:
    t = title.lower()
    if any(k in t for k in ("财报", "财务", "会计", "审计", "资产负债表", "利润表", "现金流")):
        return "财报会计"
    if any(k in t for k in ("估值", "dcf", "市盈率", "安全边际")):
        return "公司估值"
    if any(k in t for k in ("价值投资", "巴菲特", "格雷厄姆", "芒格", "彼得林奇", "证券分析")):
        return "价值投资"
    if any(k in t for k in ("量化", "期权", "期货", "衍生品", "固定收益", "风险管理", "投资组合", "债券")):
        return "量化与风险管理"
    if any(k in t for k in ("宏观", "货币", "经济学", "周期", "债务危机", "大萧条")):
        return "宏观经济"
    if any(k in t for k in ("并购", "私募", "风投", "创业融资", "公司金融", "公司理财")):
        return "公司金融与并购"
    if any(k in t for k in ("博弈", "谈判", "战略", "商业模式", "竞争")):
        return "商业战略与谈判"
    if any(k in t for k in ("行为金融", "投资心理")):
        return "行为金融"
    if any(k in t for k in ("金融史", "华尔街", "商业史", "传记", "案例")):
        return "金融史与商业案例"
    if any(k in t for k in ("理财", "财富", "财务自由", "基金")):
        return "个人理财与资产配置"
    if s_hits:
        return "金融投资综合"
    return "商业经济综合"


def grade_book(title: str, path: str = "", content_sample: str = "") -> GradeResult:
    """Deterministically grade a book into S / A / C.

    Content sample is optional; when provided it can rescue a weak title or
    push a title-heavy low-density book into C.
    """
    title_norm = _compact(title)
    hay = _compact(f"{title} {path}")
    reasons: List[str] = []

    hard_c = _dedupe_hits(HARD_C_PATTERNS, hay)
    if hard_c:
        return GradeResult(
            tier="C",
            score=0.0,
            category="低质/阴谋论/玄学成功学",
            reasons=[f"hard_c:{x}" for x in hard_c[:5]],
            author_or_category="C级·低质剔除",
        )

    s_hits = _dedupe_hits(S_PATTERNS, hay)
    a_hits = _dedupe_hits(A_PATTERNS, hay)
    soft_c = _dedupe_hits(SOFT_C_PATTERNS, hay)

    score = 30.0 + min(len(s_hits), 4) * 16.0 + min(len(a_hits), 4) * 5.0 - min(len(soft_c), 4) * 12.0
    if len(s_hits) >= 2:
        score += 8.0
    if content_sample:
        sample = _compact(content_sample)[:5000]
        if any(k in sample for k in ("自由现金流", "安全边际", "资本配置", "资产负债表", "护城河", "估值", "ROIC", "折现率")):
            score += 8.0
            reasons.append("content:finance_signal")
        if len(re.findall(r"[\u4e00-\u9fff]", sample)) < 100 and len(re.findall(r"[A-Za-z]{3,}", sample)) < 50:
            score -= 20.0
            reasons.append("content:low_text_density")

    if soft_c and not s_hits and score < 18:
        return GradeResult(
            tier="C",
            score=max(0.0, round(score, 1)),
            category="标题党/低质成功学",
            reasons=[f"soft_c:{x}" for x in soft_c[:5]] + reasons,
            author_or_category="C级·低质剔除",
        )

    if s_hits and score >= 46.0:
        tier = "S"
    elif score >= 30.0 or a_hits or s_hits:
        tier = "A"
    else:
        tier = "C"
    category = _category_for(title_norm, s_hits)
    if tier == "C":
        category = "低质/低相关"
        author_or_category = "C级·低质剔除"
    else:
        author_or_category = f"{tier}级·{category}"
    reasons.extend([f"S:{x}" for x in s_hits[:4]])
    reasons.extend([f"A:{x}" for x in a_hits[:3]])
    reasons.extend([f"softC:{x}" for x in soft_c[:3]])
    return GradeResult(
        tier=tier,
        score=round(score, 1),
        category=category,
        reasons=reasons[:10],
        author_or_category=author_or_category,
    )


def grade_manifest_item(item: Dict[str, object]) -> GradeResult:
    from urllib.parse import unquote

    title = str(item.get("server_filename") or item.get("title") or "")
    path = unquote(str(item.get("path") or ""))
    return grade_book(title=title, path=path)
