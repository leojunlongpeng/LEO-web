"""FinStep-AI / Alpha-R1 style economic-logic semantic gate + hash-chained audit ledger."""
from __future__ import annotations

import hashlib
import json
import math
import time
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd


@dataclass
class LogicCard:
    factor_name: str
    economic_rationale: str
    required_regime: List[str]
    invalidation_conditions: List[str]
    lookahead_checked: bool
    code_hash: str
    data_hash: str


@dataclass
class MarketState:
    regime: str
    annualized_vol: float
    trend_20d: float
    drawdown_60d: float
    liquidity_proxy: float

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def market_state_from_ohlcv(df: pd.DataFrame) -> MarketState:
    close = pd.to_numeric(df["close"], errors="coerce").dropna().astype(float)
    volume = pd.to_numeric(df["volume"], errors="coerce").fillna(0.0) if "volume" in df else pd.Series(0.0, index=close.index)
    ret = close.pct_change().dropna()
    vol = float(ret.tail(60).std(ddof=1) * math.sqrt(252)) if len(ret) > 2 else 0.0
    trend = float(close.iloc[-1] / close.iloc[max(0, len(close) - 20)] - 1.0) if len(close) >= 2 else 0.0
    peak = close.tail(60).cummax()
    dd = float((close.tail(60) / peak - 1.0).min()) if len(close) else 0.0
    liq = float(volume.tail(20).mean()) if len(volume) else 0.0
    if vol >= 0.35:
        regime = "high_vol"
    elif trend > 0.05:
        regime = "trend_up"
    elif trend < -0.05:
        regime = "trend_down"
    else:
        regime = "range_low_vol"
    return MarketState(regime, round(vol, 4), round(trend, 4), round(dd, 4), liq)


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def build_logic_card(
    factor_name: str,
    description: str,
    code: str,
    market_data: pd.DataFrame,
    required_regime: Optional[List[str]] = None,
    invalidation_conditions: Optional[List[str]] = None,
    lookahead_checked: bool = False,
) -> LogicCard:
    data_sig = _sha256_text(market_data.to_csv(index=False) if isinstance(market_data, pd.DataFrame) else str(market_data))
    return LogicCard(
        factor_name=factor_name,
        economic_rationale=description.strip(),
        required_regime=list(required_regime or ["trend_up", "range_low_vol"]),
        invalidation_conditions=list(invalidation_conditions or ["high_vol", "liquidity_collapse", "lookahead_violation"]),
        lookahead_checked=bool(lookahead_checked),
        code_hash=_sha256_text(code),
        data_hash=data_sig,
    )


def semantic_gate(card: LogicCard, state: MarketState, linter_passed: bool = False) -> Dict[str, Any]:
    reasons: List[str] = []
    score = 0.0
    if linter_passed:
        score += 0.35
        reasons.append("linter_passed")
    else:
        reasons.append("linter_failed")
    if state.regime in card.required_regime:
        score += 0.35
        reasons.append(f"regime_match:{state.regime}")
    else:
        reasons.append(f"regime_mismatch:{state.regime}")
    if state.annualized_vol >= 0.35 and "high_vol" in card.invalidation_conditions:
        score -= 0.25
        reasons.append("vol_invalidation")
    if card.economic_rationale and len(card.economic_rationale) >= 12:
        score += 0.25
        reasons.append("rationale_present")
    if not card.lookahead_checked:
        score -= 0.2
        reasons.append("lookahead_unverified")
    eligible = bool(score >= 0.6 and linter_passed and state.regime in card.required_regime)
    return {"eligible": eligible, "score": round(max(0.0, min(1.0, score)), 3), "reasons": reasons}


def _last_hash(path: Path) -> str:
    if not path.is_file():
        return "GENESIS"
    lines = [l for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]
    if not lines:
        return "GENESIS"
    try:
        return str(json.loads(lines[-1]).get("entry_hash") or "GENESIS")
    except Exception:
        return "GENESIS"


def append_audit_entry(path: Path, payload: Dict[str, Any], human_confirmed: bool = False) -> Dict[str, Any]:
    """Append-only hash-chained decision ledger. Human confirmation stays False by default."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    prev = _last_hash(path)
    entry = {
        "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "input_market_hash": str(payload.get("input_market_hash") or ""),
        "code_hash": str(payload.get("code_hash") or ""),
        "sandbox_ok": bool(payload.get("sandbox_ok", False)),
        "linter_passed": bool(payload.get("linter_passed", False)),
        "factor_name": str(payload.get("factor_name") or ""),
        "decision": str(payload.get("decision") or "observe_only"),
        "human_confirmed": bool(human_confirmed),
        "prev_hash": prev,
    }
    body = json.dumps(entry, ensure_ascii=False, sort_keys=True)
    entry["entry_hash"] = _sha256_text(prev + "|" + body)
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return entry


def verify_audit_ledger(path: Path) -> bool:
    path = Path(path)
    if not path.is_file():
        return True
    prev = "GENESIS"
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        e = json.loads(line)
        if e.get("prev_hash") != prev:
            return False
        body = {k: e[k] for k in e if k != "entry_hash"}
        if e.get("entry_hash") != _sha256_text(prev + "|" + json.dumps(body, ensure_ascii=False, sort_keys=True)):
            return False
        prev = e["entry_hash"]
    return True


def forbid_live_trading(code: str) -> None:
    low = (code or "").lower()
    for token in ("unlock_trade", "place_order", "trdenv.real", "submit_order", "cancel_order"):
        if token in low:
            raise PermissionError(f"live trading is permanently forbidden: {token}")
