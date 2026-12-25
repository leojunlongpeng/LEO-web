from __future__ import annotations

import threading
import time
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd
import yfinance as yf

from backend.config import CORE_BENCHMARKS, TECH_THEME_LABELS
from backend.db import get_cache, now_iso, set_cache
from backend.leoquant_adapter import get_latest_completed_run, get_universe_info
from backend.news_service import get_news_for_ticker

_MARKET_LOCK = threading.RLock()
_MEM_OVERVIEW: Optional[Dict[str, Any]] = None
_MEM_OVERVIEW_TS: float = 0.0
_OVERVIEW_TTL_SEC = 300.0  # 5 分鐘

_MEM_KLINE: Dict[str, Dict[str, Any]] = {}
_KLINE_TTL_SEC = 600.0  # 10 分鐘

_VAL_TTL_SEC = 21600.0  # 6 小時


def _safe_num(val: Any, digits: int = 2) -> Optional[float]:
    try:
        f = float(val)
        if not np.isfinite(f):
            return None
        return round(f, digits)
    except Exception:
        return None


def _compute_rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0.0).ewm(alpha=1.0 / period, adjust=False).mean()
    loss = (-delta.clip(upper=0.0)).ewm(alpha=1.0 / period, adjust=False).mean()
    rs = gain / loss.replace(0.0, np.nan)
    rsi = 100.0 - (100.0 / (1.0 + rs))
    return rsi


def _compute_macd(close: pd.Series) -> tuple:
    ema12 = close.ewm(span=12, adjust=False).mean()
    ema26 = close.ewm(span=26, adjust=False).mean()
    macd = ema12 - ema26
    signal = macd.ewm(span=9, adjust=False).mean()
    hist = macd - signal
    return macd, signal, hist


def _extract_ohlcv_for_ticker(raw: pd.DataFrame, ticker: str, single: bool) -> pd.DataFrame:
    if raw is None or raw.empty:
        return pd.DataFrame()
    if isinstance(raw.columns, pd.MultiIndex):
        lvl0 = raw.columns.get_level_values(0)
        lvl1 = raw.columns.get_level_values(1)
        if ticker in lvl1:
            df = raw.xs(ticker, axis=1, level=1).copy()
        elif ticker in lvl0:
            df = raw.xs(ticker, axis=1, level=0).copy()
        else:
            return pd.DataFrame()
    elif single:
        df = raw.copy()
    else:
        return pd.DataFrame()

    cols = [c for c in ["Open", "High", "Low", "Close", "Volume"] if c in df.columns]
    if "Close" not in cols:
        return pd.DataFrame()
    df = df[cols].dropna(subset=["Close"])
    idx = pd.to_datetime(df.index, errors="coerce")
    if getattr(idx, "tz", None) is not None:
        idx = idx.tz_localize(None)
    df.index = idx.normalize()
    df = df[~df.index.isna()].sort_index()
    df = df.groupby(level=0).last()
    return df


def _fallback_from_leo_cache() -> Dict[str, Any]:
    """當 yfinance 限流或離線時，優雅降級至 LeoQuant 2 只讀歷史緩存。"""
    uinfo = get_universe_info()
    pc: Optional[pd.DataFrame] = uinfo.get("pc_tail")
    theme_map: Dict[str, str] = uinfo.get("theme_map") or {}
    tech_cols: List[str] = uinfo.get("tech_cols") or []

    benchmarks: List[Dict[str, Any]] = []
    quotes: Dict[str, Dict[str, Any]] = {}
    if pc is not None and not pc.empty:
        for b in CORE_BENCHMARKS:
            tk = b["ticker"]
            s = pc[tk].dropna() if tk in pc.columns else pd.Series(dtype=float)
            px = _safe_num(s.iloc[-1], 2) if len(s) >= 1 else None
            chg = _safe_num((s.iloc[-1] / s.iloc[-2] - 1.0) * 100.0, 2) if len(s) >= 2 else None
            sma150 = _safe_num(s.tail(150).mean(), 2) if len(s) >= 100 else None
            sma200 = _safe_num(s.tail(200).mean(), 2) if len(s) >= 100 else None
            benchmarks.append(
                {
                    **b,
                    "price": px,
                    "change_pct": chg,
                    "sma150": sma150,
                    "sma200": sma200,
                    "above_sma150": (px > sma150) if (px and sma150) else None,
                    "above_sma200": (px > sma200) if (px and sma200) else None,
                    "as_of": s.index[-1].strftime("%Y-%m-%d") if len(s) >= 1 else None,
                }
            )
        for tk in tech_cols:
            if tk not in pc.columns:
                continue
            s = pc[tk].dropna().tail(260)
            if s.empty:
                continue
            px = _safe_num(s.iloc[-1], 2)
            chg = _safe_num((s.iloc[-1] / s.iloc[-2] - 1.0) * 100.0, 2) if len(s) >= 2 else None
            rsi_s = _compute_rsi(s)
            macd_s, sig_s, _ = _compute_macd(s)
            quotes[tk] = {
                "ticker": tk,
                "theme": theme_map.get(tk, "tech"),
                "price": px,
                "change_pct": chg,
                "volume": None,
                "sma50": _safe_num(s.tail(50).mean(), 2) if len(s) >= 30 else None,
                "sma150": _safe_num(s.tail(150).mean(), 2) if len(s) >= 100 else None,
                "sma200": _safe_num(s.tail(200).mean(), 2) if len(s) >= 120 else None,
                "rsi14": _safe_num(rsi_s.iloc[-1], 1) if len(rsi_s) else None,
                "macd": _safe_num(macd_s.iloc[-1], 3) if len(macd_s) else None,
                "macd_signal": _safe_num(sig_s.iloc[-1], 3) if len(sig_s) else None,
                "as_of": s.index[-1].strftime("%Y-%m-%d"),
            }
    else:
        # 雲端離線保底：由最新快照 / SQLite 補齊報價，避免白屏或空表
        lr = get_latest_completed_run()
        if lr:
            for u in (lr.get("universe") or []):
                tk = u["ticker"]
                if u.get("price") is None:
                    continue
                quotes[tk] = {
                    "ticker": tk,
                    "theme": u.get("theme") or theme_map.get(tk, "tech"),
                    "price": _safe_num(u.get("price"), 2),
                    "change_pct": 0.0,
                    "volume": None,
                    "sma50": None,
                    "sma150": None,
                    "sma200": None,
                    "rsi14": None,
                    "macd": None,
                    "macd_signal": None,
                    "as_of": lr.get("signal_date"),
                }

    sectors = _build_sector_heatmap(quotes, theme_map)
    return {
        "benchmarks": benchmarks,
        "quotes": quotes,
        "sectors": sectors,
        "updated_at": now_iso(),
        "data_source": "leo_cache_fallback",
        "degraded": True,
    }


def _build_sector_heatmap(quotes: Dict[str, Dict[str, Any]], theme_map: Dict[str, str]) -> List[Dict[str, Any]]:
    buckets: Dict[str, List[float]] = {}
    counts: Dict[str, int] = {}
    up_counts: Dict[str, int] = {}
    for tk, q in quotes.items():
        th = theme_map.get(tk) or q.get("theme") or "tech"
        if th not in TECH_THEME_LABELS or th == "etf_overlay":
            continue
        counts[th] = counts.get(th, 0) + 1
        chg = q.get("change_pct")
        if chg is not None:
            buckets.setdefault(th, []).append(float(chg))
            if chg > 0:
                up_counts[th] = up_counts.get(th, 0) + 1

    out = []
    for th, chgs in buckets.items():
        avg_chg = round(sum(chgs) / len(chgs), 2) if chgs else 0.0
        out.append(
            {
                "theme": th,
                "label": TECH_THEME_LABELS.get(th, th),
                "avg_change_pct": avg_chg,
                "count": counts.get(th, 0),
                "up_count": up_counts.get(th, 0),
            }
        )
    out.sort(key=lambda x: -x["avg_change_pct"])
    return out


def fetch_market_overview(force: bool = False) -> Dict[str, Any]:
    global _MEM_OVERVIEW, _MEM_OVERVIEW_TS
    with _MARKET_LOCK:
        if not force and _MEM_OVERVIEW is not None and (time.time() - _MEM_OVERVIEW_TS) < _OVERVIEW_TTL_SEC:
            return _MEM_OVERVIEW

    uinfo = get_universe_info()
    tech_cols: List[str] = uinfo.get("tech_cols") or []
    theme_map: Dict[str, str] = uinfo.get("theme_map") or {}
    bench_tickers = [b["ticker"] for b in CORE_BENCHMARKS]
    all_tickers = sorted(set(bench_tickers + tech_cols))

    try:
        raw_frames: List[pd.DataFrame] = []
        batch_size = 55
        for i in range(0, len(all_tickers), batch_size):
            batch = all_tickers[i : i + batch_size]
            df_raw = yf.download(
                batch,
                period="1y",
                interval="1d",
                auto_adjust=True,
                progress=False,
                threads=True,
            )
            if df_raw is not None and not df_raw.empty:
                raw_frames.append(df_raw)

        if not raw_frames:
            raise RuntimeError("yfinance 暫無行情返回")

        # 抽取每個標的嘅 Close + Volume 序列
        extracted: Dict[str, pd.DataFrame] = {}
        for tk in all_tickers:
            for rf in raw_frames:
                sub = _extract_ohlcv_for_ticker(rf, tk, single=False)
                if not sub.empty:
                    extracted[tk] = sub
                    break

        if len(extracted) < 5:
            raise RuntimeError("有效行情標的不足，啟動降級緩存")

        benchmarks: List[Dict[str, Any]] = []
        for b in CORE_BENCHMARKS:
            tk = b["ticker"]
            sub = extracted.get(tk)
            if sub is None or sub.empty:
                benchmarks.append({**b, "price": None, "change_pct": None, "sma150": None, "sma200": None, "above_sma150": None, "above_sma200": None, "as_of": None})
                continue
            s = sub["Close"].dropna()
            px = _safe_num(s.iloc[-1], 2)
            chg = _safe_num((s.iloc[-1] / s.iloc[-2] - 1.0) * 100.0, 2) if len(s) >= 2 else None
            sma150 = _safe_num(s.tail(150).mean(), 2) if len(s) >= 100 else None
            sma200 = _safe_num(s.tail(200).mean(), 2) if len(s) >= 120 else None
            benchmarks.append(
                {
                    **b,
                    "price": px,
                    "change_pct": chg,
                    "sma150": sma150,
                    "sma200": sma200,
                    "above_sma150": (px > sma150) if (px is not None and sma150 is not None) else None,
                    "above_sma200": (px > sma200) if (px is not None and sma200 is not None) else None,
                    "as_of": s.index[-1].strftime("%Y-%m-%d"),
                }
            )

        quotes: Dict[str, Dict[str, Any]] = {}
        for tk in sorted(set(tech_cols + ["QQQ", "SPY", "GLD", "TLT", "IEF"])):
            sub = extracted.get(tk)
            if sub is None or sub.empty:
                continue
            s = sub["Close"].dropna()
            if s.empty:
                continue
            px = _safe_num(s.iloc[-1], 2)
            chg = _safe_num((s.iloc[-1] / s.iloc[-2] - 1.0) * 100.0, 2) if len(s) >= 2 else None
            vol = int(sub["Volume"].iloc[-1]) if ("Volume" in sub.columns and pd.notna(sub["Volume"].iloc[-1])) else None
            rsi_s = _compute_rsi(s)
            macd_s, sig_s, _ = _compute_macd(s)
            quotes[tk] = {
                "ticker": tk,
                "theme": theme_map.get(tk, "etf_overlay" if tk in {"QQQ", "SPY", "GLD", "TLT", "IEF"} else "tech"),
                "price": px,
                "change_pct": chg,
                "volume": vol,
                "sma50": _safe_num(s.tail(50).mean(), 2) if len(s) >= 30 else None,
                "sma150": _safe_num(s.tail(150).mean(), 2) if len(s) >= 100 else None,
                "sma200": _safe_num(s.tail(200).mean(), 2) if len(s) >= 120 else None,
                "rsi14": _safe_num(rsi_s.iloc[-1], 1) if len(rsi_s) else None,
                "macd": _safe_num(macd_s.iloc[-1], 3) if len(macd_s) else None,
                "macd_signal": _safe_num(sig_s.iloc[-1], 3) if len(sig_s) else None,
                "as_of": s.index[-1].strftime("%Y-%m-%d"),
            }

        sectors = _build_sector_heatmap(quotes, theme_map)
        result = {
            "benchmarks": benchmarks,
            "quotes": quotes,
            "sectors": sectors,
            "updated_at": now_iso(),
            "data_source": "yfinance_live",
            "degraded": False,
        }
        with _MARKET_LOCK:
            _MEM_OVERVIEW = result
            _MEM_OVERVIEW_TS = time.time()
        set_cache("market_overview_v1", result)
        return result
    except Exception as exc:
        cached = get_cache("market_overview_v1")
        if cached and cached.get("data"):
            fb = dict(cached["data"])
            fb["degraded"] = True
            fb["fallback_reason"] = str(exc)[:140]
            return fb
        fb = _fallback_from_leo_cache()
        fb["fallback_reason"] = str(exc)[:140]
        return fb


def get_cached_price_map() -> Dict[str, float]:
    """快速獲取最新價格表（零阻塞，優先記憶體／SQLite 緩存）。"""
    global _MEM_OVERVIEW
    data = _MEM_OVERVIEW
    if data is None:
        cached = get_cache("market_overview_v1")
        data = cached["data"] if cached else None
    out: Dict[str, float] = {}
    if data:
        for tk, q in (data.get("quotes") or {}).items():
            if q.get("price") is not None:
                out[tk] = float(q["price"])
        for b in data.get("benchmarks") or []:
            if b.get("price") is not None:
                out[b["ticker"]] = float(b["price"])
    return out


def get_ticker_valuation(ticker: str) -> Dict[str, Optional[float]]:
    sym = ticker.strip().upper()
    cache_key = f"val_{sym}"
    cached = get_cache(cache_key)
    if cached:
        try:
            updated_dt = time.mktime(time.strptime(cached["updated_at"], "%Y-%m-%d %H:%M:%S"))
            if (time.time() - updated_dt) < _VAL_TTL_SEC:
                return cached["data"]
        except Exception:
            pass
    try:
        info = yf.Ticker(sym).info or {}
        val = {
            "name": info.get("shortName") or info.get("longName") or sym,
            "sector": info.get("sector") or "",
            "market_cap": _safe_num(info.get("marketCap"), 0),
            "pe_trailing": _safe_num(info.get("trailingPE"), 2),
            "pe_forward": _safe_num(info.get("forwardPE"), 2),
            "pb": _safe_num(info.get("priceToBook"), 2),
            "week52_high": _safe_num(info.get("fiftyTwoWeekHigh"), 2),
            "week52_low": _safe_num(info.get("fiftyTwoWeekLow"), 2),
        }
        set_cache(cache_key, val)
        return val
    except Exception:
        return {"name": sym, "sector": "", "market_cap": None, "pe_trailing": None, "pe_forward": None, "pb": None, "week52_high": None, "week52_low": None}


def get_kline(ticker: str, range_str: str = "1y") -> Dict[str, Any]:
    sym = ticker.strip().upper()
    valid_ranges = {"3mo": "6mo", "6mo": "1y", "1y": "2y", "2y": "5y"}
    dl_period = valid_ranges.get(range_str, "2y")
    display_bars = {"3mo": 66, "6mo": 130, "1y": 255, "2y": 510}.get(range_str, 255)

    ck = f"{sym}:{range_str}"
    cached_mem = _MEM_KLINE.get(ck)
    if cached_mem and (time.time() - cached_mem["ts"]) < _KLINE_TTL_SEC:
        res = dict(cached_mem["data"])
        res["news"] = get_news_for_ticker(sym, limit=6)
        return res

    bars: List[Dict[str, Any]] = []
    sma50_pts: List[Dict[str, Any]] = []
    sma150_pts: List[Dict[str, Any]] = []
    sma200_pts: List[Dict[str, Any]] = []
    tech_stats: Dict[str, Any] = {}
    source = "yfinance_live"

    try:
        df = yf.download(sym, period=dl_period, interval="1d", auto_adjust=True, progress=False)
        sub = _extract_ohlcv_for_ticker(df, sym, single=True)
        if sub.empty:
            raise RuntimeError("無 K 線數據返回")

        s_close = sub["Close"].astype(float)
        s50 = s_close.rolling(50).mean()
        s150 = s_close.rolling(150).mean()
        s200 = s_close.rolling(200).mean()
        rsi = _compute_rsi(s_close)
        macd, macd_sig, macd_hist = _compute_macd(s_close)

        tail = sub.tail(display_bars)
        for dt_idx, row in tail.iterrows():
            dstr = dt_idx.strftime("%Y-%m-%d")
            bars.append(
                {
                    "time": dstr,
                    "open": round(float(row.get("Open", row["Close"])), 2),
                    "high": round(float(row.get("High", row["Close"])), 2),
                    "low": round(float(row.get("Low", row["Close"])), 2),
                    "close": round(float(row["Close"]), 2),
                    "volume": int(row["Volume"]) if ("Volume" in row and pd.notna(row["Volume"])) else 0,
                }
            )
            if pd.notna(s50.loc[dt_idx]):
                sma50_pts.append({"time": dstr, "value": round(float(s50.loc[dt_idx]), 2)})
            if pd.notna(s150.loc[dt_idx]):
                sma150_pts.append({"time": dstr, "value": round(float(s150.loc[dt_idx]), 2)})
            if pd.notna(s200.loc[dt_idx]):
                sma200_pts.append({"time": dstr, "value": round(float(s200.loc[dt_idx]), 2)})

        last_px = float(s_close.iloc[-1])
        chg_pct = ((last_px / float(s_close.iloc[-2])) - 1.0) * 100.0 if len(s_close) >= 2 else 0.0
        tech_stats = {
            "price": round(last_px, 2),
            "change_pct": round(chg_pct, 2),
            "sma50": _safe_num(s50.iloc[-1], 2),
            "sma150": _safe_num(s150.iloc[-1], 2),
            "sma200": _safe_num(s200.iloc[-1], 2),
            "rsi14": _safe_num(rsi.iloc[-1], 1),
            "macd": _safe_num(macd.iloc[-1], 3),
            "macd_signal": _safe_num(macd_sig.iloc[-1], 3),
            "macd_hist": _safe_num(macd_hist.iloc[-1], 3),
            "as_of": s_close.index[-1].strftime("%Y-%m-%d"),
        }
    except Exception:
        source = "leo_cache_fallback"
        uinfo = get_universe_info()
        pc: Optional[pd.DataFrame] = uinfo.get("pc_tail")
        if pc is not None and sym in pc.columns:
            s_close = pc[sym].dropna().tail(display_bars)
            s200 = pc[sym].dropna().rolling(200).mean()
            for dt_idx, val in s_close.items():
                dstr = dt_idx.strftime("%Y-%m-%d")
                v = round(float(val), 2)
                bars.append({"time": dstr, "open": v, "high": v, "low": v, "close": v, "volume": 0})
                if dt_idx in s200.index and pd.notna(s200.loc[dt_idx]):
                    sma200_pts.append({"time": dstr, "value": round(float(s200.loc[dt_idx]), 2)})
            if len(s_close):
                last_px = float(s_close.iloc[-1])
                chg_pct = ((last_px / float(s_close.iloc[-2])) - 1.0) * 100.0 if len(s_close) >= 2 else 0.0
                tech_stats = {"price": round(last_px, 2), "change_pct": round(chg_pct, 2), "as_of": s_close.index[-1].strftime("%Y-%m-%d")}

    # 關聯最新 LeoQuant 2 因子
    quant_factor = None
    latest_run = get_latest_completed_run()
    if latest_run:
        for u in latest_run.get("universe") or []:
            if u["ticker"] == sym:
                quant_factor = u
                break

    valuation = get_ticker_valuation(sym)
    payload = {
        "ticker": sym,
        "range": range_str,
        "source": source,
        "bars": bars,
        "sma50": sma50_pts,
        "sma150": sma150_pts,
        "sma200": sma200_pts,
        "technicals": tech_stats,
        "valuation": valuation,
        "quant_factor": quant_factor,
        "news": get_news_for_ticker(sym, limit=6),
    }
    _MEM_KLINE[ck] = {"ts": time.time(), "data": payload}
    return payload
