from __future__ import annotations

import secrets
import threading
from datetime import datetime
from typing import Any, Dict, List, Optional

from backend.config import (
    DEFAULT_OWNED_OUTFIT_ID,
    TECH_THEME_LABELS,
    WALLET_INITIAL_CAPITAL_HKD,
    WALLET_STRATEGY_ALLOC_HKD,
)
from backend.db import execute, executemany, get_cache, now_iso, query_all, query_one, set_cache
from backend.leoquant_adapter import get_latest_completed_run
from backend.market_service import get_cached_price_map

_WALLET_LOCK = threading.RLock()
_FX_TTL_SEC = 1800.0
_VALID_SIZES = {"S", "M", "L", "XL"}


def _ensure_wallet_row() -> Dict[str, Any]:
    row = query_one("SELECT * FROM wallet_state WHERE id = 1")
    if row:
        return row
    ts = now_iso()
    reserve = WALLET_INITIAL_CAPITAL_HKD - WALLET_STRATEGY_ALLOC_HKD
    execute(
        """
        INSERT OR IGNORE INTO wallet_state (
            id, initial_capital_hkd, strategy_alloc_hkd, cash_reserve_hkd,
            spent_wardrobe_hkd, realized_pnl_hkd, fx_usd_hkd,
            last_run_id, last_rebalance_at, updated_at
        ) VALUES (1, ?, ?, ?, 0.0, 0.0, 7.78, '', NULL, ?)
        """,
        (WALLET_INITIAL_CAPITAL_HKD, WALLET_STRATEGY_ALLOC_HKD, reserve, ts),
    )
    return query_one("SELECT * FROM wallet_state WHERE id = 1") or {
        "id": 1,
        "initial_capital_hkd": WALLET_INITIAL_CAPITAL_HKD,
        "strategy_alloc_hkd": WALLET_STRATEGY_ALLOC_HKD,
        "cash_reserve_hkd": reserve,
        "spent_wardrobe_hkd": 0.0,
        "realized_pnl_hkd": 0.0,
        "fx_usd_hkd": 7.78,
        "last_run_id": "",
        "last_rebalance_at": None,
        "updated_at": ts,
    }


def get_usd_hkd_rate() -> float:
    cached = get_cache("fx_usd_hkd")
    if cached and cached.get("updated_at"):
        try:
            age = (datetime.now() - datetime.strptime(cached["updated_at"], "%Y-%m-%d %H:%M:%S")).total_seconds()
            rate = float((cached.get("data") or {}).get("rate") or 0)
            if age < _FX_TTL_SEC and 7.0 <= rate <= 8.5:
                return rate
        except Exception:
            pass
    try:
        import yfinance as yf

        tk = yf.Ticker("HKD=X")
        rate = None
        try:
            fi = tk.fast_info
            rate = float(fi.get("lastPrice") or fi.get("previousClose") or 0)
        except Exception:
            rate = None
        if not rate or not (7.0 <= rate <= 8.5):
            hist = tk.history(period="5d")
            if hist is not None and not hist.empty:
                rate = float(hist["Close"].dropna().iloc[-1])
        if rate and 7.0 <= rate <= 8.5:
            rate = round(rate, 4)
            set_cache("fx_usd_hkd", {"rate": rate})
            return rate
    except Exception:
        pass
    if cached:
        try:
            rate = float((cached.get("data") or {}).get("rate") or 7.78)
            if 7.0 <= rate <= 8.5:
                return rate
        except Exception:
            pass
    return 7.78


def _mark_positions(
    rows: List[Dict[str, Any]],
    px_map: Dict[str, float],
    fx: float,
) -> Dict[str, Any]:
    total_cost = 0.0
    total_mv = 0.0
    details: List[Dict[str, Any]] = []
    for r in rows:
        tk = r["ticker"]
        shares = float(r.get("shares") or 0.0)
        entry_px = float(r.get("entry_price_usd") or 0.0)
        cost_hkd = float(r.get("entry_cost_hkd") or 0.0)
        cur_px = px_map.get(tk)
        if cur_px is None or cur_px <= 0:
            cur_px = entry_px
        else:
            cur_px = float(cur_px)
        mv_hkd = shares * cur_px * fx if (shares > 0 and cur_px > 0) else cost_hkd
        pnl_hkd = mv_hkd - cost_hkd
        pnl_pct = (pnl_hkd / cost_hkd) if cost_hkd > 0 else 0.0
        total_cost += cost_hkd
        total_mv += mv_hkd
        theme = r.get("theme") or "tech"
        details.append(
            {
                "ticker": tk,
                "sleeve": r.get("sleeve") or "",
                "theme": theme,
                "theme_label": TECH_THEME_LABELS.get(theme, theme),
                "target_weight": round(float(r.get("target_weight") or 0.0), 4),
                "shares": round(shares, 4),
                "entry_price_usd": round(entry_px, 2),
                "current_price_usd": round(cur_px, 2),
                "cost_hkd": round(cost_hkd, 2),
                "market_value_hkd": round(mv_hkd, 2),
                "pnl_hkd": round(pnl_hkd, 2),
                "pnl_pct": round(pnl_pct, 4),
            }
        )
    details.sort(key=lambda x: -x["market_value_hkd"])
    return {
        "positions": details,
        "total_cost_hkd": round(total_cost, 2),
        "total_mv_hkd": round(total_mv, 2),
        "unrealized_pnl_hkd": round(total_mv - total_cost, 2),
    }


def rebalance_wallet(force: bool = False) -> Dict[str, Any]:
    with _WALLET_LOCK:
        ws = _ensure_wallet_row()
        fx = get_usd_hkd_rate()
        px_map = get_cached_price_map()
        latest_run = get_latest_completed_run(live_price_map=px_map)
        existing = query_all("SELECT * FROM wallet_positions")
        run_id = latest_run["run_id"] if latest_run else ""
        if not force and existing and run_id == (ws.get("last_run_id") or ""):
            return get_wallet_snapshot(auto_sync=False)

        ts = now_iso()
        realized_pnl = float(ws.get("realized_pnl_hkd") or 0.0)
        strat_alloc = float(ws.get("strategy_alloc_hkd") or WALLET_STRATEGY_ALLOC_HKD)
        is_first_seed = len(existing) == 0

        # If rebalancing an existing book, mark-to-market first to lock realized P&L
        if not is_first_seed and existing:
            mtm = _mark_positions(existing, px_map, fx)
            realized_pnl = round(realized_pnl + mtm["unrealized_pnl_hkd"], 2)

        picks = (latest_run.get("positions") or []) if latest_run else []
        valid_picks = [
            p for p in picks
            if float(p.get("target_weight") or 0) > 0
            and float(p.get("price") or px_map.get(p["ticker"]) or 0) > 0
        ]
        active_budget = max(0.0, round(strat_alloc + realized_pnl, 2))
        sum_w = sum(float(p["target_weight"]) for p in valid_picks)

        new_rows = []
        if valid_picks and sum_w > 0 and active_budget > 0:
            for p in valid_picks:
                tk = p["ticker"]
                norm_w = float(p["target_weight"]) / sum_w
                alloc_hkd = active_budget * norm_w
                # On very first seed, use signal price so live MTM reflects real post-signal P&L
                if is_first_seed and p.get("price") and float(p["price"]) > 0:
                    entry_px = float(p["price"])
                else:
                    entry_px = float(px_map.get(tk) or p.get("price") or 0)
                if entry_px <= 0:
                    continue
                shares = alloc_hkd / (entry_px * fx)
                new_rows.append(
                    (
                        tk,
                        p.get("sleeve") or "",
                        p.get("theme") or "tech",
                        round(norm_w, 4),
                        round(shares, 6),
                        round(entry_px, 4),
                        fx,
                        round(alloc_hkd, 2),
                        ts,
                    )
                )

        execute("DELETE FROM wallet_positions")
        executemany(
            """
            INSERT INTO wallet_positions (
                ticker, sleeve, theme, target_weight, shares,
                entry_price_usd, entry_fx, entry_cost_hkd, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            new_rows,
        )
        execute(
            """
            UPDATE wallet_state
            SET realized_pnl_hkd = ?, fx_usd_hkd = ?, last_run_id = ?,
                last_rebalance_at = ?, updated_at = ?
            WHERE id = 1
            """,
            (realized_pnl, fx, run_id, ts, ts),
        )
        return get_wallet_snapshot(auto_sync=False)


def get_wallet_snapshot(auto_sync: bool = True) -> Dict[str, Any]:
    with _WALLET_LOCK:
        ws = _ensure_wallet_row()
        existing = query_all("SELECT * FROM wallet_positions")
        if auto_sync and not existing:
            return rebalance_wallet(force=False)

        fx = float(ws.get("fx_usd_hkd") or 7.78)
        px_map = get_cached_price_map()
        init_cap = float(ws.get("initial_capital_hkd") or WALLET_INITIAL_CAPITAL_HKD)
        strat_alloc = float(ws.get("strategy_alloc_hkd") or WALLET_STRATEGY_ALLOC_HKD)
        cash_reserve = float(ws.get("cash_reserve_hkd") or (init_cap - strat_alloc))
        spent = float(ws.get("spent_wardrobe_hkd") or 0.0)
        realized = float(ws.get("realized_pnl_hkd") or 0.0)

        mtm = _mark_positions(existing, px_map, fx)
        if existing:
            strat_mv = mtm["total_mv_hkd"]
            unrealized = mtm["unrealized_pnl_hkd"]
        else:
            strat_mv = max(0.0, round(strat_alloc + realized, 2))
            unrealized = 0.0

        strat_total_pnl = round(realized + unrealized, 2)
        strat_pnl_pct = round(strat_total_pnl / strat_alloc, 4) if strat_alloc > 0 else 0.0
        total_equity = round(cash_reserve + strat_mv - spent, 2)
        buying_power = max(0.0, round(cash_reserve + strat_total_pnl - spent, 2))
        profit_buying_power = max(0.0, round(strat_total_pnl - spent, 2))

        owned_rows = query_all("SELECT DISTINCT item_id FROM wardrobe_orders")
        owned_ids = [DEFAULT_OWNED_OUTFIT_ID]
        for r in owned_rows:
            if r["item_id"] not in owned_ids:
                owned_ids.append(r["item_id"])

        order_cnt_row = query_one("SELECT COUNT(*) AS cnt FROM wardrobe_orders")
        order_cnt = int(order_cnt_row["cnt"]) if order_cnt_row else 0

        return {
            "initial_capital_hkd": round(init_cap, 2),
            "strategy_alloc_hkd": round(strat_alloc, 2),
            "cash_reserve_hkd": round(cash_reserve, 2),
            "strategy_market_value_hkd": round(strat_mv, 2),
            "strategy_realized_pnl_hkd": round(realized, 2),
            "strategy_unrealized_pnl_hkd": round(unrealized, 2),
            "strategy_total_pnl_hkd": strat_total_pnl,
            "strategy_pnl_pct": strat_pnl_pct,
            "spent_wardrobe_hkd": round(spent, 2),
            "total_equity_hkd": total_equity,
            "buying_power_hkd": buying_power,
            "profit_buying_power_hkd": profit_buying_power,
            "fx_usd_hkd": fx,
            "last_run_id": ws.get("last_run_id") or "",
            "last_rebalance_at": ws.get("last_rebalance_at"),
            "owned_item_ids": owned_ids,
            "wardrobe_order_count": order_cnt,
            "positions": mtm["positions"],
        }


def buy_wardrobe_item(payload: Dict[str, Any]) -> Dict[str, Any]:
    with _WALLET_LOCK:
        item_id = str(payload.get("item_id") or "").strip()
        item_name = str(payload.get("item_name") or "").strip()
        size = str(payload.get("size") or "M").strip().upper()
        swatch_name = str(payload.get("swatch_name") or "原版高定色").strip()[:60]
        card_img = str(payload.get("card_img") or "").strip()[:260]
        try:
            price_hkd = round(float(payload.get("price_hkd") or 0), 2)
        except Exception:
            price_hkd = 0.0

        if not item_id or not item_name or price_hkd <= 0:
            return {"ok": False, "error": "服裝資料無效，無法完成購買。"}
        if size not in _VALID_SIZES:
            size = "M"

        snap = get_wallet_snapshot(auto_sync=True)
        bp = float(snap["buying_power_hkd"])
        if item_id in snap["owned_item_ids"]:
            return {"ok": True, "already_owned": True, "wallet": snap, "message": f"「{item_name}」已經喺你衣櫥入面！"}
        if bp < price_hkd:
            diff = round(price_hkd - bp, 2)
            return {
                "ok": False,
                "error": (
                    f"策略可用購衣餘額不足（現有 HK${bp:,.0f}，需要 HK${price_hkd:,.0f}，"
                    f"仲差 HK${diff:,.0f}），請等 LeoQuant 2 策略盈利或調倉後再買！"
                ),
                "wallet": snap,
            }

        ws = _ensure_wallet_row()
        new_spent = round(float(ws.get("spent_wardrobe_hkd") or 0.0) + price_hkd, 2)
        ts = now_iso()
        order_id = f"LEO-WRD-{datetime.now().strftime('%Y%m%d')}-{secrets.token_hex(2).upper()}"
        execute(
            """
            INSERT INTO wardrobe_orders (
                order_id, item_id, item_name, size, swatch_name,
                price_hkd, card_img, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?)
            """,
            (order_id, item_id, item_name, size, swatch_name, price_hkd, card_img, ts),
        )
        execute(
            "UPDATE wallet_state SET spent_wardrobe_hkd = ?, updated_at = ? WHERE id = 1",
            (new_spent, ts),
        )
        order = query_one("SELECT * FROM wardrobe_orders WHERE order_id = ?", (order_id,))
        return {
            "ok": True,
            "order": order,
            "wallet": get_wallet_snapshot(auto_sync=False),
        }


def reset_wallet() -> Dict[str, Any]:
    with _WALLET_LOCK:
        ts = now_iso()
        reserve = WALLET_INITIAL_CAPITAL_HKD - WALLET_STRATEGY_ALLOC_HKD
        execute("DELETE FROM wardrobe_orders")
        execute("DELETE FROM wallet_positions")
        execute(
            """
            UPDATE wallet_state
            SET initial_capital_hkd = ?, strategy_alloc_hkd = ?, cash_reserve_hkd = ?,
                spent_wardrobe_hkd = 0.0, realized_pnl_hkd = 0.0, last_run_id = '',
                last_rebalance_at = NULL, updated_at = ?
            WHERE id = 1
            """,
            (WALLET_INITIAL_CAPITAL_HKD, WALLET_STRATEGY_ALLOC_HKD, reserve, ts),
        )
        return rebalance_wallet(force=True)
