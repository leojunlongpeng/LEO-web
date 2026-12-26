from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Dict, List

from business_ai.core.config import AdvisorSettings, get_settings

_FIELD_RE = re.compile(r"-\s*\*\*([^*]+)\*\*:\s*(.+)")
_SAFE_SLUG_RE = re.compile(r"[^a-z0-9\-]+")


def _extract_section(text: str, field_name: str) -> str:
    """Extract bullet field value including multi-line indented items below it."""
    lines = text.splitlines()
    capture = False
    collected: List[str] = []
    prefix_pat = re.compile(rf"^\s*-\s*\*\*{re.escape(field_name)}\*\*:\s*(.*)$")
    next_field_pat = re.compile(r"^\s*-\s*\*\*[^*]+\*\*:\s*")
    for ln in lines:
        m = prefix_pat.match(ln)
        if m:
            val = m.group(1).strip().strip("`")
            if val:
                collected.append(val)
            capture = True
            continue
        if capture:
            if next_field_pat.match(ln) or ln.startswith(">") or ln.startswith("#"):
                break
            if ln.strip():
                collected.append(ln.strip())
    return "\n".join(collected).strip()


def parse_skill_card(path: Path) -> Dict[str, Any]:
    raw = path.read_text(encoding="utf-8")
    behavior_id = _extract_section(raw, "behavior_id") or path.stem
    title = _extract_section(raw, "技能名") or path.stem
    source = _extract_section(raw, "来源") or "local"
    scenarios_raw = _extract_section(raw, "适用场景")
    scenarios = [s.strip().strip("`") for s in re.split(r"[,，\s]+", scenarios_raw) if s.strip().strip("`")]
    trigger = _extract_section(raw, "触发场景信号")
    steps_raw = _extract_section(raw, "3-5 步原子执行动作")
    pitfall = _extract_section(raw, "致命反面陷阱")
    counterexample = _extract_section(raw, "验证反例")
    return {
        "behavior_id": behavior_id.strip("`"),
        "title": title.strip("`"),
        "source": source.strip("`"),
        "scenarios": scenarios,
        "trigger": trigger,
        "steps": steps_raw,
        "pitfall": pitfall,
        "counterexample": counterexample,
        "file": path.name,
        "raw": raw,
    }


def load_all_skills(settings: AdvisorSettings | None = None) -> List[Dict[str, Any]]:
    cfg = settings or get_settings()
    if not cfg.skills_dir.is_dir():
        return []
    cards: List[Dict[str, Any]] = []
    for p in sorted(cfg.skills_dir.glob("*.md")):
        try:
            cards.append(parse_skill_card(p))
        except Exception:
            continue
    return cards


def rebuild_skills_index(settings: AdvisorSettings | None = None) -> Dict[str, Any]:
    cfg = settings or get_settings()
    cards = load_all_skills(cfg)
    index_data = {
        "schema_version": "leobiz-v3.5-metacognitive-skill-v1",
        "total_cards": len(cards),
        "third_party_provenance": [
            {
                "repo": "https://github.com/louisblythe/Sales-Skills",
                "license": "MIT",
                "usage": "提纯 5 张定价/竞品/提问/诊断/销售心理中文行为卡",
            },
            {
                "repo": "https://github.com/OneWave-AI/claude-skills",
                "license": "MIT",
                "usage": "提纯 7 张交易复盘/财报/现金流/专家辩论/提案/竞品定价/通用合同排雷中文行为卡",
            },
            {
                "repo": "https://github.com/lawve-ai/awesome-legal-skills",
                "license": "CC BY-NC-ND 4.0",
                "usage": "仅作个人商业合规结构核对参考，未复制或衍生再分发其受限文本；合同卡基于 MIT 协议结构编写并剔除欧美法域条文",
            },
        ],
        "cards": [
            {
                "behavior_id": c["behavior_id"],
                "title": c["title"],
                "source": c["source"],
                "scenarios": c["scenarios"],
                "file": c["file"],
            }
            for c in cards
        ],
    }
    cfg.skills_dir.mkdir(parents=True, exist_ok=True)
    (cfg.skills_dir / "index.json").write_text(
        json.dumps(index_data, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return index_data


def _tokenize_simple(text: str) -> List[str]:
    low = (text or "").lower()
    words = re.findall(r"[a-z0-9_]+|[\u4e00-\u9fff]{2,}", low)
    # Add bigrams for Chinese recall
    out = list(words)
    for w in words:
        if len(w) > 2 and re.match(r"^[\u4e00-\u9fff]+$", w):
            out.extend(w[i : i + 2] for i in range(len(w) - 1))
    return out


def retrieve_skills(
    query: str,
    scenario: str = "negotiation",
    top_k: int = 3,
    settings: AdvisorSettings | None = None,
) -> List[Dict[str, Any]]:
    cards = load_all_skills(settings)
    if not cards or scenario == "casual":
        return []
    q_tokens = set(_tokenize_simple(query))
    scored: List[tuple[float, Dict[str, Any]]] = []
    for c in cards:
        score = 0.0
        if scenario in c["scenarios"]:
            score += 3.0
        c_tokens = set(_tokenize_simple(f"{c['title']} {c['trigger']} {c['steps']} {c['pitfall']}"))
        overlap = len(q_tokens & c_tokens)
        score += float(overlap)
        # Prioritize bespoke red-team card when red-team / negotiation / quant review triggers
        if c["behavior_id"] == "local-devils-advocate-redteam" and scenario in {"negotiation", "quant_review", "financial"}:
            score += 2.2
        if c["behavior_id"] == "local-high-eq-reply-rewriter" and scenario == "high_eq":
            score += 3.5
        if c["behavior_id"] == "local-batna-game-theory" and scenario == "negotiation":
            score += 2.0
        if score > 0:
            scored.append((score, c))
    scored.sort(key=lambda x: x[0], reverse=True)
    return [c for _, c in scored[:top_k]]


def distill_and_save_skill(
    title: str,
    trigger: str,
    steps: List[str],
    pitfall: str,
    counterexample: str,
    scenario: str = "negotiation",
    slug_hint: str = "",
    settings: AdvisorSettings | None = None,
) -> Dict[str, Any]:
    cfg = settings or get_settings()
    cfg.skills_dir.mkdir(parents=True, exist_ok=True)
    base_slug = _SAFE_SLUG_RE.sub("-", (slug_hint or title).lower()).strip("-")
    if not base_slug:
        import hashlib

        base_slug = "custom-" + hashlib.sha1(title.encode("utf-8")).hexdigest()[:8]
    filename = f"distilled-{base_slug[:40]}.md"
    behavior_id = f"distilled-{base_slug[:40]}"
    steps_md = "\n".join(f"  {i + 1}. {s.strip()}" for i, s in enumerate(steps[:5]) if s.strip())
    md = (
        f"# 元认知行为卡：{title.strip()}\n\n"
        f"- **behavior_id**: `{behavior_id}`\n"
        f"- **技能名**: `{title.strip()}`\n"
        f"- **来源**: `user-distilled-reflection`\n"
        f"- **适用场景**: `{scenario.strip() or 'negotiation'}`\n"
        f"- **触发场景信号**: {trigger.strip()}\n"
        f"- **3-5 步原子执行动作**:\n{steps_md}\n"
        f"- **致命反面陷阱**: {pitfall.strip()}\n"
        f"- **验证反例**: {counterexample.strip()}\n"
    )
    path = cfg.skills_dir / filename
    path.write_text(md, encoding="utf-8")
    idx = rebuild_skills_index(cfg)
    card = parse_skill_card(path)
    return {"ok": True, "card": card, "total_cards": idx["total_cards"]}
