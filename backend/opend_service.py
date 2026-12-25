from __future__ import annotations

import importlib.util
import json
import os
import socket
import threading
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.db import get_cache, now_iso, set_cache

_LOCK = threading.RLock()
_CACHE_KEY = "opend_portfolio_state"
_SNAPSHOT_PATH = Path(__file__).resolve().parent / "opend_snapshot.json"
_EXTERNAL_BRIDGE_PATH = Path("/Users/leo/Downloads/闲杂goog/quant-portfolio/futu_bridge/futu_sync.py")
_EXTERNAL_STATE_PATH = Path("/Users/leo/Downloads/闲杂goog/quant-portfolio/data/local-state.json")

_OPEND_HOST = os.environ.get("FUTU_HOST", "127.0.0.1")
_OPEND_PORT = int(os.environ.get("FUTU_PORT", "11111"))

# 嚴格隱私白名單防護：絕不保存或輸出絕對金額、股數、成本價或帳戶號碼
FORBIDDEN_KEYS = {
    "total_assets", "cash", "market_val", "pl_val", "today_pl_val",
    "qty", "can_sell_qty", "shares", "virtual_shares",
    "cost_price", "average_cost", "diluted_cost", "nominal_price",
    "price", "amount", "balance", "power", "acc_id",
    "gross_exposure_pct", "cash_ratio_pct", "leverage_x",
    "weight_nav_pct", "open_pl_nav_pct", "today_contrib_nav_pct",
    "risk_level", "account_type",
}


def assert_no_forbidden_keys(obj: Any, path: str = "root") -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            if str(k).lower() in FORBIDDEN_KEYS:
                raise ValueError(f"隱私保護攔截：禁止欄位 '{k}' ({path})")
            assert_no_forbidden_keys(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            assert_no_forbidden_keys(item, f"{path}[{idx}]")


def check_opend_tcp(host: str = _OPEND_HOST, port: int = _OPEND_PORT, timeout: float = 0.6) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _sanitize_state(raw: Dict[str, Any]) -> Dict[str, Any]:
    """只保留脫敏後嘅單位淨值、百分比盈虧、歸一化權重與近期交易方向。"""
    clean: Dict[str, Any] = {
        "last_sync_at": str(raw.get("last_sync_at") or raw.get("synced_at") or now_iso()),
        "today_date": str(raw.get("today_date") or datetime.now().strftime("%Y-%m-%d")),
        "source": str(raw.get("source") or "snapshot"),
        "snapshot": raw.get("snapshot") or {},
        "holdings": raw.get("holdings") or [],
        "holdings_backcast_120d": raw.get("holdings_backcast_120d") or {"dates": [], "nav": [], "spy": [], "qqq": []},
        "recent_trades": raw.get("recent_trades") or [],
        "live_nav_daily": raw.get("live_nav_daily") or [],
        "live_nav_intraday": (raw.get("live_nav_intraday") or [])[-120:],
    }
    assert_no_forbidden_keys(clean)
    return clean


def _load_file_snapshot() -> Optional[Dict[str, Any]]:
    for p in (_SNAPSHOT_PATH, _EXTERNAL_STATE_PATH):
        if not p.exists():
            continue
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            if "snapshot" in raw and "holdings" in raw:
                return _sanitize_state({**raw, "source": "opend_snapshot" if p == _SNAPSHOT_PATH else "local_archive"})
        except Exception:
            continue
    return None


def _persist_state(state: Dict[str, Any], write_snapshot_file: bool = False) -> Dict[str, Any]:
    clean = _sanitize_state(state)
    set_cache(_CACHE_KEY, clean)
    if write_snapshot_file:
        try:
            _SNAPSHOT_PATH.write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass
    return clean


def _load_bridge_module() -> Optional[Any]:
    if not _EXTERNAL_BRIDGE_PATH.exists():
        return None
    try:
        spec = importlib.util.spec_from_file_location("leo_futu_bridge", str(_EXTERNAL_BRIDGE_PATH))
        if not spec or not spec.loader:
            return None
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    except Exception:
        return None


def get_opend_portfolio() -> Dict[str, Any]:
    with _LOCK:
        cached = get_cache(_CACHE_KEY)
        data = (cached or {}).get("data") if cached else None
        if not data:
            loaded = _load_file_snapshot()
            if loaded:
                data = _persist_state(loaded, write_snapshot_file=False)
            else:
                data = {
                    "last_sync_at": None,
                    "today_date": datetime.now().strftime("%Y-%m-%d"),
                    "source": "empty",
                    "snapshot": {
                        "unit_nav": 1.0,
                        "cum_return_pct": 0.0,
                        "today_return_pct": 0.0,
                        "open_pl_pct": 0.0,
                        "total_weight_pct": 0.0,
                        "top3_weight_pct": 0.0,
                        "holdings_count": 0,
                        "market_allocation": [],
                    },
                    "holdings": [],
                    "holdings_backcast_120d": {"dates": [], "nav": [], "spy": [], "qqq": []},
                    "recent_trades": [],
                    "live_nav_daily": [],
                    "live_nav_intraday": [],
                }
        return {
            "ok": True,
            "opend_local_online": check_opend_tcp(),
            **data,
        }


def _merge_snapshot(prev: Optional[Dict[str, Any]], incoming: Dict[str, Any], source: str) -> Dict[str, Any]:
    synced_at = str(incoming.get("synced_at") or incoming.get("last_sync_at") or now_iso())
    today_date = str(incoming.get("today_date") or synced_at[:10])
    unit_nav = (incoming.get("snapshot") or {}).get("unit_nav")
    today_ret = (incoming.get("snapshot") or {}).get("today_return_pct")

    daily = list((prev or {}).get("live_nav_daily") or [])
    if unit_nav is not None:
        daily = [d for d in daily if d.get("date") != today_date]
        daily.append({"date": today_date, "unit_nav": unit_nav, "today_return_pct": today_ret})
        daily = daily[-365:]

    intraday = list((prev or {}).get("live_nav_intraday") or [])
    if unit_nav is not None:
        intraday.append({"time": synced_at, "unit_nav": unit_nav})
        intraday = intraday[-120:]

    return _sanitize_state({
        "last_sync_at": synced_at,
        "today_date": today_date,
        "source": source,
        "snapshot": incoming.get("snapshot") or {},
        "holdings": incoming.get("holdings") or [],
        "holdings_backcast_120d": incoming.get("holdings_backcast_120d") or (prev or {}).get("holdings_backcast_120d") or {"dates": [], "nav": [], "spy": [], "qqq": []},
        "recent_trades": incoming.get("recent_trades") or (prev or {}).get("recent_trades") or [],
        "live_nav_daily": daily,
        "live_nav_intraday": intraday,
    })


def refresh_from_local_opend(write_snapshot_file: bool = True) -> Dict[str, Any]:
    with _LOCK:
        cur = get_opend_portfolio()
        if not check_opend_tcp():
            return {
                **cur,
                "refreshed": False,
                "message": "未偵測到本機 Futu OpenD (127.0.0.1:11111)，目前顯示最新已同步嘅脫敏實盤快照；喺本機運行 sync_opend_to_cloud.py 即可自動推送到雲端！",
            }
        mod = _load_bridge_module()
        if mod is None:
            return {
                **cur,
                "refreshed": False,
                "message": "本機 futu_sync.py 橋接檔未就緒，保留目前實盤快照。",
            }
        try:
            live_payload = mod.collect_snapshot(host=_OPEND_HOST, port=_OPEND_PORT)
            merged = _merge_snapshot(cur, live_payload, source="opend_live")
            saved = _persist_state(merged, write_snapshot_file=write_snapshot_file)
            return {
                "ok": True,
                "refreshed": True,
                "opend_local_online": True,
                "message": f"已從本機 Futu OpenD 實時同步（{saved['snapshot'].get('holdings_count', 0)} 隻持倉 · 今日 {saved['snapshot'].get('today_return_pct', 0):+.2f}%）",
                **saved,
            }
        except Exception as exc:
            return {
                **cur,
                "refreshed": False,
                "message": f"本機 OpenD 讀取暫時異常，已優雅保留上一份快照：{str(exc)[:140]}",
            }


def ingest_pushed_snapshot(payload: Dict[str, Any]) -> Dict[str, Any]:
    with _LOCK:
        if not isinstance(payload, dict) or "snapshot" not in payload or "holdings" not in payload:
            return {"ok": False, "error": "無效嘅同步快照格式"}
        try:
            assert_no_forbidden_keys(payload)
            cur = get_opend_portfolio()
            merged = _merge_snapshot(cur, payload, source="opend_cloud_push")
            saved = _persist_state(merged, write_snapshot_file=False)
            return {"ok": True, "synced_at": saved["last_sync_at"], "unit_nav": saved["snapshot"].get("unit_nav")}
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:180]}
