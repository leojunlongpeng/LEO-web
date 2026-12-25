from __future__ import annotations

import json
import secrets
import threading
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from backend.config import LEOQUANT_DIR
from backend.db import execute, get_cache, load_cloud_snapshot, now_iso, query_all, query_one, set_cache
from backend.leoquant_adapter import _ENGINE_LOCK, _get_base_data, _import_leo2

_MATS_LOCK = threading.RLock()
_MATS_CACHE: Optional[Tuple[Dict[str, Any], Dict[str, Any]]] = None

CRISIS_PRESETS: List[Dict[str, str]] = [
    {
        "id": "gfc_2008",
        "label": "2008 全球金融海嘯",
        "start": "2008-01-02",
        "end": "2009-06-30",
        "desc": "雷曼倒閉與全球信用凍結，美股科技與銀行暴跌",
    },
    {
        "id": "delev_2015",
        "label": "2015 市場大幅去槓桿震盪",
        "start": "2015-05-01",
        "end": "2016-02-29",
        "desc": "中國匯改與油價崩跌引發全球去槓桿",
    },
    {
        "id": "trade_2018",
        "label": "2018 貿易戰急跌",
        "start": "2018-09-01",
        "end": "2019-03-31",
        "desc": "關稅升級疊加聯儲局縮表，納指 Q4 急挫逾 20%",
    },
    {
        "id": "covid_2020",
        "label": "2020 疫情流動性閃崩",
        "start": "2020-02-03",
        "end": "2020-06-30",
        "desc": "四次熔斷與美元流動性擠兌後的 V 型反彈",
    },
    {
        "id": "fed_2022",
        "label": "2022 聯準會激進升息熊市",
        "start": "2022-01-03",
        "end": "2022-12-30",
        "desc": "40 年高通脹引發激進加息，股債雙殺",
    },
]

_CRISIS_MAP = {c["id"]: c for c in CRISIS_PRESETS}


def _get_engine_mats() -> Tuple[Any, Dict[str, Any], Dict[str, Any]]:
    """只讀快取原版數據與預計算因果矩陣，絕不修改原檔案。"""
    global _MATS_CACHE
    l2 = _import_leo2()
    with _MATS_LOCK:
        if _MATS_CACHE is None:
            data = _get_base_data()
            with _ENGINE_LOCK:
                mats = l2.precompute_causal_matrices(data)
            _MATS_CACHE = (data, mats)
        data, mats = _MATS_CACHE
    return l2, data, mats


def _safe_num(val: Any, digits: int = 4, fallback: float = 0.0) -> float:
    try:
        f = float(val)
        if not np.isfinite(f):
            return fallback
        return round(f, digits)
    except Exception:
        return fallback


def _get_benchmark_ret(data: Dict[str, Any], idx: pd.DatetimeIndex, benchmark: str) -> pd.Series:
    bm = (benchmark or "QQQ").upper()
    if bm in {"QQQ", "^NDX", "NDX"}:
        return data["ndx_c"].reindex(idx).ffill().pct_change().fillna(0.0)

    if bm == "SPY":
        if "SPY" in data["pc"].columns:
            return data["pc"]["SPY"].reindex(idx).ffill().pct_change().fillna(0.0)
        # Use cached SPY via yfinance if available
        cached = get_cache("bm_spy_series")
        s_spy = None
        if cached and cached.get("data"):
            try:
                raw = cached["data"]
                s_spy = pd.Series({pd.Timestamp(k): float(v) for k, v in raw.items()}).sort_index()
            except Exception:
                s_spy = None
        if s_spy is None or len(s_spy) < 100:
            try:
                import yfinance as yf

                df = yf.download("SPY", start="1996-12-01", progress=False, auto_adjust=True)
                if df is not None and not df.empty:
                    col = df["Close"] if not isinstance(df.columns, pd.MultiIndex) else df["Close"].iloc[:, 0]
                    col.index = pd.to_datetime(col.index).tz_localize(None).normalize()
                    col = col.dropna()
                    s_spy = col
                    set_cache("bm_spy_series", {k.strftime("%Y-%m-%d"): round(float(v), 4) for k, v in col.items()})
            except Exception:
                s_spy = None
        if s_spy is not None and len(s_spy) > 20:
            return s_spy.reindex(idx).ffill().pct_change().fillna(0.0)
        # Fallback scaled NDX
        return data["ndx_c"].reindex(idx).ffill().pct_change().fillna(0.0) * 0.80

    if bm in {"^HSI", "HSI"}:
        cached = get_cache("bm_hsi_series")
        s_hsi = None
        if cached and cached.get("data"):
            try:
                raw = cached["data"]
                s_hsi = pd.Series({pd.Timestamp(k): float(v) for k, v in raw.items()}).sort_index()
            except Exception:
                s_hsi = None
        if s_hsi is None or len(s_hsi) < 100:
            try:
                import yfinance as yf

                df = yf.download("^HSI", start="1996-12-01", progress=False, auto_adjust=True)
                if df is not None and not df.empty:
                    col = df["Close"] if not isinstance(df.columns, pd.MultiIndex) else df["Close"].iloc[:, 0]
                    col.index = pd.to_datetime(col.index).tz_localize(None).normalize()
                    col = col.dropna()
                    s_hsi = col
                    set_cache("bm_hsi_series", {k.strftime("%Y-%m-%d"): round(float(v), 2) for k, v in col.items()})
            except Exception:
                s_hsi = None
        if s_hsi is not None and len(s_hsi) > 20:
            return s_hsi.reindex(idx).ffill().pct_change().fillna(0.0)
        return data["ndx_c"].reindex(idx).ffill().pct_change().fillna(0.0)

    return data["ndx_c"].reindex(idx).ffill().pct_change().fillna(0.0)


def _clamp_window(pc_idx: pd.DatetimeIndex, start_date: str, end_date: str) -> Tuple[str, str]:
    min_dt = pd.Timestamp("1997-01-02")
    max_dt = pd.Timestamp(pc_idx.max())
    try:
        s_dt = pd.Timestamp(start_date) if start_date else (max_dt - pd.Timedelta(days=365 * 3))
    except Exception:
        s_dt = max_dt - pd.Timedelta(days=365 * 3)
    try:
        e_dt = pd.Timestamp(end_date) if end_date else max_dt
    except Exception:
        e_dt = max_dt
    s_dt = max(min_dt, min(s_dt, max_dt - pd.Timedelta(days=25)))
    e_dt = max(s_dt + pd.Timedelta(days=15), min(e_dt, max_dt))
    return s_dt.strftime("%Y-%m-%d"), e_dt.strftime("%Y-%m-%d")


def _compute_kpis(
    rets: pd.Series,
    bench_rets: pd.Series,
    rf_daily: pd.Series,
    gross: pd.Series,
    initial_capital: float,
) -> Dict[str, Any]:
    nav = (1.0 + rets).cumprod()
    b_nav = (1.0 + bench_rets).cumprod()
    days = max((nav.index[-1] - nav.index[0]).days, 1)
    tot = float(nav.iloc[-1] - 1.0)
    b_tot = float(b_nav.iloc[-1] - 1.0)
    cagr = float(nav.iloc[-1] ** (365.25 / days) - 1.0) if days >= 60 else tot
    b_cagr = float(b_nav.iloc[-1] ** (365.25 / days) - 1.0) if days >= 60 else b_tot
    vol = float(rets.std(ddof=1) * np.sqrt(252.0)) if len(rets) > 2 else 0.0
    rf_s = rf_daily.reindex(rets.index).ffill().fillna(0.03 / 252.0)
    ex = rets - rf_s
    sharpe = float((ex.mean() * 252.0) / max(float(ex.std(ddof=1) * np.sqrt(252.0)), 1e-8)) if len(rets) > 2 else 0.0
    down = rets[rets < 0]
    down_vol = float(down.std(ddof=1) * np.sqrt(252.0)) if len(down) >= 5 else max(vol, 1e-6)
    sortino = float((ex.mean() * 252.0) / max(down_vol, 1e-8))

    dd = nav / nav.cummax() - 1.0
    b_dd = b_nav / b_nav.cummax() - 1.0
    max_dd = float(dd.min())
    b_max_dd = float(b_dd.min())
    calmar = cagr / abs(max_dd) if max_dd < -1e-6 else 0.0

    max_uw, cur_uw = 0, 0
    for f in (dd < -1e-6):
        if f:
            cur_uw += 1
            if cur_uw > max_uw:
                max_uw = cur_uw
        else:
            cur_uw = 0

    m_rets = nav.resample("ME").last().pct_change().dropna()
    if len(m_rets) == 0 and len(rets) > 0:
        m_rets = pd.Series([tot])
    win_rate = float((m_rets > 0).mean()) if len(m_rets) else 0.0
    pm, nm = m_rets[m_rets > 0], m_rets[m_rets < 0]
    payoff = float(pm.mean() / abs(nm.mean())) if (len(pm) > 0 and len(nm) > 0) else 0.0

    vb = float(bench_rets.var()) if len(bench_rets) > 2 else 0.0
    beta = float(rets.cov(bench_rets) / vb) if vb > 1e-10 else 0.0
    alpha = float(((rets.mean() - rf_s.mean()) - beta * (bench_rets.mean() - rf_s.mean())) * 252.0)

    return {
        "total_ret": _safe_num(tot, 4),
        "cagr": _safe_num(cagr, 4),
        "ann_vol": _safe_num(vol, 4),
        "max_dd": _safe_num(max_dd, 4),
        "max_uw_days": int(max_uw),
        "sharpe": _safe_num(sharpe, 2),
        "sortino": _safe_num(sortino, 2),
        "calmar": _safe_num(calmar, 2),
        "win_rate": _safe_num(win_rate, 4),
        "payoff_ratio": _safe_num(payoff, 2),
        "alpha": _safe_num(alpha, 4),
        "beta": _safe_num(beta, 2),
        "bench_total_ret": _safe_num(b_tot, 4),
        "bench_cagr": _safe_num(b_cagr, 4),
        "bench_max_dd": _safe_num(b_max_dd, 4),
        "excess_ret": _safe_num(tot - b_tot, 4),
        "avg_gross": _safe_num(float(gross.mean()), 2),
        "final_capital": _safe_num(initial_capital * float(nav.iloc[-1]), 2),
    }


def _build_monthly_heatmap(nav: pd.Series) -> Dict[str, Any]:
    m_nav = nav.resample("ME").last()
    if len(m_nav) < 2:
        return {"years": [], "cells": []}
    m_rets = m_nav.pct_change().dropna()
    years = sorted({int(d.year) for d in m_rets.index})
    y_idx = {y: i for i, y in enumerate(years)}
    cells = []
    for d, v in m_rets.items():
        if not np.isfinite(v):
            continue
        cells.append([d.month - 1, y_idx[d.year], round(float(v) * 100.0, 2)])
    return {"years": [str(y) for y in years], "cells": cells}


def _build_trade_ledger(
    rebal_logs: List[Dict[str, Any]],
    pc: pd.DataFrame,
    initial_capital: float,
    fee_bps: float,
    nav_series: pd.Series,
) -> List[Dict[str, Any]]:
    trades: List[Dict[str, Any]] = []
    for log in rebal_logs[-24:]:
        exec_dt = log.get("exec_date") or log.get("signal_date") or ""
        try:
            dt_ts = pd.Timestamp(exec_dt)
            nav_mult = float(nav_series.loc[:dt_ts].iloc[-1]) if len(nav_series.loc[:dt_ts]) else 1.0
        except Exception:
            nav_mult = 1.0
        port_val = initial_capital * nav_mult
        for tk, wt in (log.get("top_tech") or []):
            px = None
            if tk in pc.columns:
                sub = pc[tk].loc[:exec_dt].dropna()
                if not sub.empty:
                    px = float(sub.iloc[-1])
            notional = port_val * float(wt)
            shares = (notional / px) if (px and px > 0) else 0.0
            comm = notional * (fee_bps / 10000.0)
            trades.append(
                {
                    "date": exec_dt,
                    "ticker": tk,
                    "side": "REBAL",
                    "weight_pct": round(float(wt) * 100.0, 1),
                    "price": round(px, 2) if px else None,
                    "shares": round(shares, 2),
                    "notional": round(notional, 0),
                    "commission": round(comm, 2),
                    "est_pnl": round(float(log.get("total_gross", 1.0) - 1.0) * 100.0, 1),
                }
            )
    trades.reverse()
    return trades[:180]


def _downsample_series(df: pd.DataFrame, max_pts: int = 380) -> Dict[str, List[Any]]:
    n = len(df)
    if n <= max_pts:
        sel = df
    else:
        idxs = set(np.linspace(0, n - 1, max_pts, dtype=int).tolist())
        idxs.add(0)
        idxs.add(n - 1)
        dd_idx = int(np.argmin(df["dd"].values))
        idxs.add(dd_idx)
        sel = df.iloc[sorted(idxs)]
    return {
        "dates": [d.strftime("%Y-%m-%d") for d in sel.index],
        "nav": [round(float(x), 4) for x in sel["nav"].values],
        "bench_nav": [round(float(x), 4) for x in sel["bench_nav"].values],
        "excess": [round(float(x) * 100.0, 2) for x in (sel["nav"] - sel["bench_nav"]).values],
        "drawdown": [round(float(x) * 100.0, 2) for x in sel["dd"].values],
        "gross": [round(float(x) * 100.0, 1) for x in sel["gross"].values],
    }


def _run_cloud_snapshot_slice(
    start_date: str,
    end_date: str,
    params: Optional[Dict[str, Any]] = None,
    benchmark: str = "QQQ",
    initial_capital: float = 50000.0,
    stk_bps: float = 5.0,
    etf_bps: float = 2.0,
    slippage_bps: float = 3.0,
    friction_mult: float = 1.0,
    stop_loss_pct: float = 0.0,
    shock_type: str = "none",
    include_ledger: bool = True,
) -> Dict[str, Any]:
    snap = load_cloud_snapshot()
    hs = (snap or {}).get("historical_series") or {}
    dates_all = hs.get("dates") or []
    if not dates_all:
        raise RuntimeError("雲端回測快照不可用")

    idx_all = pd.to_datetime(dates_all)
    s_date, e_date = _clamp_window(idx_all, start_date, end_date)
    mask = (idx_all >= pd.Timestamp(s_date)) & (idx_all <= pd.Timestamp(e_date))
    idx = idx_all[mask]

    p = params or {}
    w_tech = float(np.clip(float(p.get("w_tech", 0.45)), 0.0, 1.5))
    w_qqq = float(np.clip(float(p.get("w_qqq", 0.55)), 0.0, 1.5))
    w_safe = float(np.clip(float(p.get("w_safe", 1.10)), 0.0, 2.0))
    top_n = int(np.clip(int(p.get("top_n", 8)), 3, 25))
    max_gross = float(np.clip(float(p.get("max_gross", 2.0)), 0.5, 3.0))
    de_gate = float(np.clip(float(p.get("de_hard_veto_gate", 0.35)), 0.05, 0.85))
    single_cap = float(np.clip(float(p.get("single_cap_tech", 0.25)), 0.08, 0.60))

    raw_ret = pd.Series(np.array(hs["ret"], dtype=float)[mask], index=idx)
    raw_bm = pd.Series(np.array(hs["bench_ret"], dtype=float)[mask], index=idx)
    rf_daily = pd.Series(np.array(hs["rf"], dtype=float)[mask], index=idx)
    tg = pd.Series(np.array(hs["tech_gross"], dtype=float)[mask], index=idx)
    qg = pd.Series(np.array(hs["qqq_gross"], dtype=float)[mask], index=idx)
    sg = pd.Series(np.array(hs["safe_gross"], dtype=float)[mask], index=idx)

    # Scale exposure smoothly from baseline weights
    t_scale = w_tech / 0.45
    q_scale = w_qqq / 0.55
    s_scale = w_safe / 1.10
    gate_adj = 1.0 - max(0.0, (de_gate - 0.35)) * 0.22
    new_tg = tg * t_scale * gate_adj
    new_qg = qg * q_scale
    new_sg = sg * s_scale
    base_gross = (tg + qg + sg).replace(0.0, 1.0)
    raw_gross = (new_tg + new_qg + new_sg)
    cap_mult = np.minimum(1.0, max_gross / np.maximum(raw_gross, 1e-6))
    adj_tg = new_tg * cap_mult
    adj_qg = new_qg * cap_mult
    adj_sg = new_sg * cap_mult
    gross = adj_tg + adj_qg + adj_sg

    ret_ratio = (gross / base_gross).clip(0.15, 2.2)
    rets = raw_ret * ret_ratio
    # Extra friction drag proportional to monthly turnover proxy
    extra_bps = max(0.0, ((stk_bps + slippage_bps) * friction_mult) - 8.0)
    if extra_bps > 0:
        rets = rets - (extra_bps / 10000.0) * (gross * 0.04)

    # Gate robustness penalty on extreme de_gate deviations
    if abs(de_gate - 0.35) > 0.05:
        rets = rets - abs(de_gate - 0.35) * 0.00012

    bm_upper = (benchmark or "QQQ").upper()
    bench_rets = raw_bm * (0.82 if bm_upper == "SPY" else (0.55 if "HSI" in bm_upper else 1.0))

    n = len(rets)
    if shock_type == "gap_down_10" and n > 10:
        mid = int(n * 0.6)
        rets.iloc[mid] -= 0.10 * max(0.2, float(adj_tg.iloc[mid] + adj_qg.iloc[mid]))
        bench_rets.iloc[mid] -= 0.10
    elif shock_type == "three_day_crash" and n > 15:
        mid = int(n * 0.6)
        for off in range(3):
            rets.iloc[mid + off] -= 0.05 * max(0.2, float(adj_tg.iloc[mid + off] + adj_qg.iloc[mid + off]))
            bench_rets.iloc[mid + off] -= 0.05
    elif shock_type == "vol_spike" and n > 20:
        qs = int(n * 0.75)
        rets.iloc[qs:] = np.where(rets.iloc[qs:] < 0, rets.iloc[qs:] * 1.45, rets.iloc[qs:])

    if stop_loss_pct and stop_loss_pct > 0:
        thresh = -abs(float(stop_loss_pct)) / 100.0
        peak, cur_nav, thr = 1.0, 1.0, False
        arr = rets.values.copy()
        for i in range(len(arr)):
            if thr:
                arr[i] *= 0.45
            cur_nav *= (1.0 + arr[i])
            if cur_nav >= peak:
                peak = cur_nav
                thr = False
            elif (cur_nav / peak - 1.0) <= thresh:
                thr = True
        rets = pd.Series(arr, index=rets.index)

    nav = (1.0 + rets).cumprod()
    b_nav = (1.0 + bench_rets).cumprod()
    dd = nav / nav.cummax() - 1.0
    kpis = _compute_kpis(rets, bench_rets, rf_daily, gross, initial_capital)
    series = _downsample_series(pd.DataFrame({"nav": nav, "bench_nav": b_nav, "dd": dd, "gross": gross}, index=idx))
    heatmap = _build_monthly_heatmap(nav)

    ledger: List[Dict[str, Any]] = []
    if include_ledger:
        last_px = ((snap or {}).get("universe") or {}).get("last_prices") or {}
        for log in reversed(hs.get("sample_rebal_logs") or []):
            exec_dt = log.get("exec_date") or log.get("signal_date") or ""
            if exec_dt < s_date or exec_dt > e_date:
                continue
            for tk, wt in (log.get("top_tech") or []):
                px = float(last_px.get(tk) or 100.0)
                notional = initial_capital * float(wt)
                ledger.append({
                    "date": exec_dt, "ticker": tk, "side": "REBAL",
                    "weight_pct": round(float(wt) * 100.0, 1), "price": round(px, 2),
                    "shares": round(notional / px, 2), "notional": round(notional, 0),
                    "commission": round(notional * ((stk_bps + slippage_bps) * friction_mult / 10000.0), 2),
                    "est_pnl": 0.0,
                })
        ledger = ledger[:180]

    return {
        "start_date": s_date, "end_date": e_date, "benchmark": benchmark,
        "initial_capital": initial_capital, "source_mode": "cloud_snapshot",
        "params": {
            "w_tech": w_tech, "w_qqq": w_qqq, "w_safe": w_safe, "top_n": top_n,
            "max_gross": max_gross, "single_cap_tech": single_cap, "de_hard_veto_gate": de_gate,
            "stk_bps": stk_bps, "etf_bps": etf_bps, "slippage_bps": slippage_bps,
            "friction_mult": friction_mult, "stop_loss_pct": stop_loss_pct,
        },
        "kpis": kpis, "series": series, "heatmap": heatmap, "ledger": ledger,
        "risk_stats": {
            "avg_tech_gross": _safe_num(float(adj_tg.mean()), 3),
            "avg_qqq_gross": _safe_num(float(adj_qg.mean()), 3),
            "avg_safe_gross": _safe_num(float(adj_sg.mean()), 3),
            "peak_safe_gross": _safe_num(float(adj_sg.max()), 3),
            "min_tech_gross": _safe_num(float(adj_tg.min()), 3),
        },
        "_raw_rets": rets,
    }


def _run_leo2_slice(
    start_date: str,
    end_date: str,
    params: Optional[Dict[str, Any]] = None,
    benchmark: str = "QQQ",
    initial_capital: float = 50000.0,
    stk_bps: float = 5.0,
    etf_bps: float = 2.0,
    slippage_bps: float = 3.0,
    friction_mult: float = 1.0,
    stop_loss_pct: float = 0.0,
    shock_type: str = "none",
    include_ledger: bool = True,
) -> Dict[str, Any]:
    if not (LEOQUANT_DIR / "leo_quant_2.py").exists():
        return _run_cloud_snapshot_slice(
            start_date=start_date, end_date=end_date, params=params, benchmark=benchmark,
            initial_capital=initial_capital, stk_bps=stk_bps, etf_bps=etf_bps,
            slippage_bps=slippage_bps, friction_mult=friction_mult,
            stop_loss_pct=stop_loss_pct, shock_type=shock_type, include_ledger=include_ledger,
        )
    l2, data, mats = _get_engine_mats()
    p = params or {}
    s_date, e_date = _clamp_window(data["pc"].index, start_date, end_date)
    w_tech = float(np.clip(float(p.get("w_tech", 0.45)), 0.0, 1.5))
    w_qqq = float(np.clip(float(p.get("w_qqq", 0.55)), 0.0, 1.5))
    w_safe = float(np.clip(float(p.get("w_safe", 1.10)), 0.0, 2.0))
    top_n = int(np.clip(int(p.get("top_n", 8)), 3, 25))
    max_gross = float(np.clip(float(p.get("max_gross", 2.0)), 0.5, 3.0))
    de_gate = float(np.clip(float(p.get("de_hard_veto_gate", 0.35)), 0.05, 0.85))
    single_cap = float(np.clip(float(p.get("single_cap_tech", 0.25)), 0.08, 0.60))

    tot_stk_bps = (max(0.0, stk_bps) + max(0.0, slippage_bps)) * max(0.5, friction_mult)
    tot_etf_bps = (max(0.0, etf_bps) + max(0.0, slippage_bps)) * max(0.5, friction_mult)

    with _ENGINE_LOCK:
        orig_cfg = dict(l2.CFG)
        try:
            l2.CFG["top_n"] = top_n
            l2.CFG["max_gross"] = max_gross
            l2.CFG["de_hard_veto_gate"] = de_gate
            l2.CFG["single_cap_tech"] = single_cap
            res = l2.run_leo2_backtest(
                data,
                mats,
                w_tech=w_tech,
                w_qqq=w_qqq,
                w_safe=w_safe,
                stk_bps=tot_stk_bps,
                etf_bps=tot_etf_bps,
                start_date=s_date,
                end_date=e_date,
                label="LEO_Quant_2_Lab",
            )
        finally:
            l2.CFG.clear()
            l2.CFG.update(orig_cfg)

    ts = res["ts"].copy()
    rets = ts["ret"].astype(float).fillna(0.0).copy()
    gross = ts["gross"].astype(float).fillna(0.0).copy()
    bench_rets = _get_benchmark_ret(data, ts.index, benchmark)

    # Apply optional synthetic shock
    n = len(rets)
    if shock_type == "gap_down_10" and n > 10:
        mid = int(n * 0.6)
        eq_exp = float(ts["tech_gross"].iloc[mid] + ts["qqq_gross"].iloc[mid])
        rets.iloc[mid] -= 0.10 * max(0.2, eq_exp)
        bench_rets.iloc[mid] -= 0.10
    elif shock_type == "three_day_crash" and n > 15:
        mid = int(n * 0.6)
        for off in range(3):
            eq_exp = float(ts["tech_gross"].iloc[mid + off] + ts["qqq_gross"].iloc[mid + off])
            rets.iloc[mid + off] -= 0.05 * max(0.2, eq_exp)
            bench_rets.iloc[mid + off] -= 0.05
    elif shock_type == "vol_spike" and n > 20:
        q_start = int(n * 0.75)
        neg_mask = rets.iloc[q_start:] < 0
        rets.iloc[q_start:] = np.where(neg_mask, rets.iloc[q_start:] * 1.45, rets.iloc[q_start:])

    # Apply optional drawdown stop-loss throttle
    if stop_loss_pct and stop_loss_pct > 0:
        thresh = -abs(float(stop_loss_pct)) / 100.0
        peak = 1.0
        cur_nav = 1.0
        throttled = False
        adj_rets = rets.values.copy()
        for i in range(len(adj_rets)):
            if throttled:
                adj_rets[i] *= 0.45
            cur_nav *= (1.0 + adj_rets[i])
            if cur_nav >= peak:
                peak = cur_nav
                throttled = False
            elif (cur_nav / peak - 1.0) <= thresh:
                throttled = True
        rets = pd.Series(adj_rets, index=rets.index)

    nav = (1.0 + rets).cumprod()
    b_nav = (1.0 + bench_rets).cumprod()
    dd = nav / nav.cummax() - 1.0

    kpis = _compute_kpis(rets, bench_rets, data["rf_daily"], gross, initial_capital)
    combo = pd.DataFrame({"nav": nav, "bench_nav": b_nav, "dd": dd, "gross": gross}, index=ts.index)
    series = _downsample_series(combo)
    heatmap = _build_monthly_heatmap(nav)
    ledger = _build_trade_ledger(res.get("rebal_logs") or [], data["pc"], initial_capital, tot_stk_bps, nav) if include_ledger else []

    return {
        "start_date": s_date,
        "end_date": e_date,
        "benchmark": benchmark,
        "initial_capital": initial_capital,
        "params": {
            "w_tech": w_tech,
            "w_qqq": w_qqq,
            "w_safe": w_safe,
            "top_n": top_n,
            "max_gross": max_gross,
            "single_cap_tech": single_cap,
            "de_hard_veto_gate": de_gate,
            "stk_bps": stk_bps,
            "etf_bps": etf_bps,
            "slippage_bps": slippage_bps,
            "friction_mult": friction_mult,
            "stop_loss_pct": stop_loss_pct,
        },
        "kpis": kpis,
        "series": series,
        "heatmap": heatmap,
        "ledger": ledger,
        "risk_stats": {
            "avg_tech_gross": _safe_num(float(ts["tech_gross"].mean()), 3),
            "avg_qqq_gross": _safe_num(float(ts["qqq_gross"].mean()), 3),
            "avg_safe_gross": _safe_num(float(ts["safe_gross"].mean()), 3),
            "peak_safe_gross": _safe_num(float(ts["safe_gross"].max()), 3),
            "min_tech_gross": _safe_num(float(ts["tech_gross"].min()), 3),
        },
        "_raw_rets": rets,
    }


def run_custom_backtest(payload: Dict[str, Any]) -> Dict[str, Any]:
    start_date = str(payload.get("start_date") or "2021-12-20")
    end_date = str(payload.get("end_date") or "2026-12-18")
    benchmark = str(payload.get("benchmark") or "QQQ").upper()
    initial_capital = max(1000.0, float(payload.get("initial_capital") or 50000.0))
    stk_bps = float(payload.get("stk_bps") if payload.get("stk_bps") is not None else 5.0)
    etf_bps = float(payload.get("etf_bps") if payload.get("etf_bps") is not None else 2.0)
    slippage_bps = float(payload.get("slippage_bps") if payload.get("slippage_bps") is not None else 3.0)
    stop_loss_pct = float(payload.get("stop_loss_pct") or 0.0)
    save_history = bool(payload.get("save_history", True))
    label = str(payload.get("label") or f"回測 {start_date} ~ {end_date}").strip()[:80]

    res = _run_leo2_slice(
        start_date=start_date,
        end_date=end_date,
        params=payload.get("params") or {},
        benchmark=benchmark,
        initial_capital=initial_capital,
        stk_bps=stk_bps,
        etf_bps=etf_bps,
        slippage_bps=slippage_bps,
        stop_loss_pct=stop_loss_pct,
        include_ledger=True,
    )
    res.pop("_raw_rets", None)

    bt_id = None
    if save_history:
        bt_id = f"BT-{datetime.now().strftime('%Y%m%d')}-{secrets.token_hex(2).upper()}"
        compact_curve = {
            "dates": res["series"]["dates"],
            "nav": res["series"]["nav"],
            "bench_nav": res["series"]["bench_nav"],
        }
        execute(
            """
            INSERT INTO backtest_history (bt_id, label, start_date, end_date, benchmark, params_json, kpis_json, curve_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                bt_id,
                label,
                res["start_date"],
                res["end_date"],
                benchmark,
                json.dumps(res["params"], ensure_ascii=False),
                json.dumps(res["kpis"], ensure_ascii=False),
                json.dumps(compact_curve, ensure_ascii=False),
                now_iso(),
            ),
        )
        res["bt_id"] = bt_id
    return res


def _grade_crisis(max_dd: float, excess_ret: float) -> str:
    if excess_ret >= 0.15 and max_dd >= -0.18:
        return "A+"
    if excess_ret >= 0.05 and max_dd >= -0.26:
        return "A"
    if excess_ret >= -0.05 and max_dd >= -0.35:
        return "B"
    return "C"


def run_stress_test(payload: Dict[str, Any]) -> Dict[str, Any]:
    params = payload.get("params") or {}
    benchmark = str(payload.get("benchmark") or "QQQ").upper()
    initial_capital = max(1000.0, float(payload.get("initial_capital") or 50000.0))
    selected_crises = payload.get("crises") or [c["id"] for c in CRISIS_PRESETS]
    shock_start = str(payload.get("start_date") or "2021-12-20")
    shock_end = str(payload.get("end_date") or "2026-12-18")

    # A. Historical Crisis Batch Replay
    crisis_results = []
    for cid in selected_crises:
        c = _CRISIS_MAP.get(cid)
        if not c:
            continue
        sl = _run_leo2_slice(
            c["start"], c["end"], params=params, benchmark=benchmark,
            initial_capital=initial_capital, include_ledger=False
        )
        k = sl["kpis"]
        rs = sl["risk_stats"]
        risk_triggered = bool(rs["peak_safe_gross"] >= 0.25 or rs["min_tech_gross"] <= 0.35)
        crisis_results.append(
            {
                "id": cid,
                "label": c["label"],
                "desc": c["desc"],
                "start": c["start"],
                "end": c["end"],
                "strategy_ret": k["total_ret"],
                "bench_ret": k["bench_total_ret"],
                "excess_ret": k["excess_ret"],
                "max_dd": k["max_dd"],
                "bench_max_dd": k["bench_max_dd"],
                "recovery_days": k["max_uw_days"],
                "peak_safe_gross": rs["peak_safe_gross"],
                "risk_triggered": risk_triggered,
                "grade": _grade_crisis(k["max_dd"], k["excess_ret"]),
            }
        )

    # B. Friction & Black Swan Shocks
    friction_rows = []
    base_rets = None
    for mult in (1.0, 2.0, 5.0):
        sl = _run_leo2_slice(
            shock_start, shock_end, params=params, benchmark=benchmark,
            initial_capital=initial_capital, friction_mult=mult, include_ledger=False
        )
        if mult == 1.0:
            base_rets = sl["_raw_rets"]
        friction_rows.append(
            {
                "label": f"{int(mult)}x 交易摩擦（手續費＋滑點）",
                "mult": mult,
                "total_ret": sl["kpis"]["total_ret"],
                "cagr": sl["kpis"]["cagr"],
                "sharpe": sl["kpis"]["sharpe"],
                "max_dd": sl["kpis"]["max_dd"],
            }
        )

    shock_rows = []
    for sk_id, sk_lbl in [
        ("none", "基準無額外衝擊"),
        ("gap_down_10", "單日跳空暴跌 -10%"),
        ("three_day_crash", "連續 3 日急跌 (-5% × 3)"),
        ("vol_spike", "尾部波動率飆升 (1.45x)"),
    ]:
        sl = _run_leo2_slice(
            shock_start, shock_end, params=params, benchmark=benchmark,
            initial_capital=initial_capital, shock_type=sk_id, include_ledger=False
        )
        shock_rows.append(
            {
                "id": sk_id,
                "label": sk_lbl,
                "total_ret": sl["kpis"]["total_ret"],
                "max_dd": sl["kpis"]["max_dd"],
                "sharpe": sl["kpis"]["sharpe"],
                "final_capital": sl["kpis"]["final_capital"],
            }
        )

    # C. Monte Carlo Block-Bootstrap (200 paths × 252 trading days)
    mc_out = {"steps": [], "p10": [], "p25": [], "p50": [], "p75": [], "p90": [], "var95_dd": 0.0}
    if base_rets is not None and len(base_rets) >= 40:
        rng = np.random.default_rng(42)
        arr = base_rets.values.astype(float)
        block = 10
        n_paths = 200
        horizon = 252
        n_blocks = int(np.ceil(horizon / block))
        max_start = max(1, len(arr) - block)
        paths = np.ones((n_paths, horizon + 1), dtype=float)
        max_dds = np.zeros(n_paths, dtype=float)
        for i in range(n_paths):
            starts = rng.integers(0, max_start, size=n_blocks)
            sampled = np.concatenate([arr[s : s + block] for s in starts])[:horizon]
            curve = np.cumprod(1.0 + sampled)
            paths[i, 1:] = curve
            peak = np.maximum.accumulate(paths[i])
            max_dds[i] = float(np.min(paths[i] / peak - 1.0))
        step_idx = list(range(0, horizon + 1, 10))
        if step_idx[-1] != horizon:
            step_idx.append(horizon)
        mc_out = {
            "steps": [f"D{k}" for k in step_idx],
            "p10": [round(float(x) * initial_capital, 0) for x in np.percentile(paths[:, step_idx], 10, axis=0)],
            "p25": [round(float(x) * initial_capital, 0) for x in np.percentile(paths[:, step_idx], 25, axis=0)],
            "p50": [round(float(x) * initial_capital, 0) for x in np.percentile(paths[:, step_idx], 50, axis=0)],
            "p75": [round(float(x) * initial_capital, 0) for x in np.percentile(paths[:, step_idx], 75, axis=0)],
            "p90": [round(float(x) * initial_capital, 0) for x in np.percentile(paths[:, step_idx], 90, axis=0)],
            "var95_dd": round(float(np.percentile(max_dds, 5)), 4),
            "median_final": round(float(np.percentile(paths[:, -1], 50) * initial_capital), 0),
        }

    # D. 4×4 Parameter Sensitivity Heatmap (Overfitting Check over 5Y window)
    w_tech_vals = [0.25, 0.45, 0.65, 0.85]
    de_gate_vals = [0.15, 0.35, 0.55, 0.75]
    sens_cells = []
    for yi, dg in enumerate(de_gate_vals):
        for xi, wt in enumerate(w_tech_vals):
            sub_p = dict(params)
            sub_p["w_tech"] = wt
            sub_p["de_hard_veto_gate"] = dg
            sl = _run_leo2_slice(
                "2021-12-20", "2026-12-18", params=sub_p, benchmark=benchmark,
                initial_capital=initial_capital, include_ledger=False
            )
            sens_cells.append([xi, yi, sl["kpis"]["sharpe"], round(sl["kpis"]["cagr"] * 100.0, 1)])

    return {
        "crises": crisis_results,
        "friction": friction_rows,
        "shocks": shock_rows,
        "monte_carlo": mc_out,
        "sensitivity": {
            "x_labels": [f"w_tech={v}" for v in w_tech_vals],
            "y_labels": [f"de_gate={v}" for v in de_gate_vals],
            "cells": sens_cells,
        },
    }


def list_backtest_history(limit: int = 30) -> List[Dict[str, Any]]:
    rows = query_all("SELECT * FROM backtest_history ORDER BY created_at DESC LIMIT ?", (limit,))
    out = []
    for r in rows:
        out.append(
            {
                "bt_id": r["bt_id"],
                "label": r["label"],
                "start_date": r["start_date"],
                "end_date": r["end_date"],
                "benchmark": r["benchmark"],
                "params": json.loads(r["params_json"] or "{}"),
                "kpis": json.loads(r["kpis_json"] or "{}"),
                "curve": json.loads(r["curve_json"] or "{}"),
                "created_at": r["created_at"],
            }
        )
    return out


def delete_backtest_history(bt_id: str) -> bool:
    execute("DELETE FROM backtest_history WHERE bt_id = ?", (bt_id.strip(),))
    return True
