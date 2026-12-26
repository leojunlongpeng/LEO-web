from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

from business_ai.core.config import AdvisorSettings, get_settings


def _safe_load_json(path: Path) -> Dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def get_leoquant_readonly_snapshot(settings: AdvisorSettings | None = None) -> Dict[str, Any]:
    """Read-only adapter for LeoQuant 2 outputs. Never imports or modifies strategy source."""
    cfg = settings or get_settings()

    cloud = _safe_load_json(cfg.cloud_snapshot_path)
    opend = _safe_load_json(cfg.opend_snapshot_path)
    local_sig = _safe_load_json(cfg.local_leoquant_signal_path)

    latest_run = cloud.get("latest_run") or {}
    meta = latest_run.get("meta") or {}
    picks = latest_run.get("picks") or []
    selected_picks: List[Dict[str, Any]] = [
        {
            "ticker": p.get("ticker"),
            "sleeve": p.get("sleeve"),
            "theme": p.get("theme"),
            "target_weight": p.get("target_weight"),
            "price": p.get("price"),
            "score": p.get("score"),
            "m12_1": p.get("m12_1"),
            "sortino_252d": p.get("sortino_252d"),
            "pit_rev_yoy": p.get("pit_rev_yoy"),
            "pit_gm": p.get("pit_gm"),
        }
        for p in picks
        if p.get("selected") == 1
    ]
    selected_picks.sort(key=lambda x: float(x.get("target_weight") or 0.0), reverse=True)

    backtest = cloud.get("backtest_summary") or {}
    horizons = backtest.get("horizons") or {}

    return {
        "available": bool(cloud or local_sig),
        "readonly_verified": True,
        "source_mode": "local_plus_cloud_snapshot" if local_sig else ("cloud_snapshot" if cloud else "unavailable"),
        "signal_date": latest_run.get("signal_date") or local_sig.get("signal_date") or "",
        "regime": {
            "in_bear_200": meta.get("in_bear_200"),
            "qqq_uptrend_150": meta.get("qqq_uptrend_150"),
            "ndx_close": meta.get("ndx_close"),
            "qqq_ma_level": meta.get("qqq_ma_level"),
            "tech_pvol": meta.get("tech_pvol"),
        },
        "exposure": {
            "tech_gross": meta.get("tech_gross"),
            "qqq_gross": meta.get("qqq_gross"),
            "safe_gross": meta.get("safe_gross"),
            "total_gross": meta.get("total_gross"),
            "n_scored_tech": meta.get("n_scored_tech"),
            "n_selected": meta.get("n_selected"),
            "de_veto_count": meta.get("de_veto_count"),
        },
        "selected_picks": selected_picks[:10],
        "backtest_period": backtest.get("period", ""),
        "backtest_horizons": list(horizons.keys())[:4] if isinstance(horizons, dict) else [],
        "opend_snapshot_available": bool(opend),
        "opend_updated_at": opend.get("updated_at") or opend.get("exported_at") or "",
    }


def format_leoquant_context(snapshot: Dict[str, Any]) -> str:
    if not snapshot.get("available"):
        return "（当前未检测到可用的 LeoQuant 2 只读快照。）"
    reg = snapshot.get("regime") or {}
    exp = snapshot.get("exposure") or {}
    picks = snapshot.get("selected_picks") or []
    lines = [
        f"LeoQuant 2 只读快照（信号日期：{snapshot.get('signal_date') or '未知'}，来源：{snapshot.get('source_mode')}）",
        (
            f"- 市场状态：NDX 收盘 {reg.get('ndx_close')}，QQQ_MA150 基准 {reg.get('qqq_ma_level')}，"
            f"in_bear_200={reg.get('in_bear_200')}，qqq_uptrend_150={reg.get('qqq_uptrend_150')}"
        ),
        (
            f"- 目标敞口：total_gross={exp.get('total_gross')}，"
            f"tech_gross={exp.get('tech_gross')}，qqq_gross={exp.get('qqq_gross')}，"
            f"safe_gross={exp.get('safe_gross')}；评分池 {exp.get('n_scored_tech')} 只，"
            f"入选 {exp.get('n_selected')} 只，去风险否决(de_veto) {exp.get('de_veto_count')} 只"
        ),
    ]
    if picks:
        pick_strs = []
        for p in picks[:6]:
            wt = p.get("target_weight")
            wt_pct = f"{float(wt) * 100:.2f}%" if wt is not None else "N/A"
            pick_strs.append(
                f"{p.get('ticker')}(权重 {wt_pct}, 价 {p.get('price')}, 评分 {p.get('score')}, Sortino {p.get('sortino_252d')})"
            )
        lines.append("- 当前入选标的：" + "；".join(pick_strs))
    return "\n".join(lines)
