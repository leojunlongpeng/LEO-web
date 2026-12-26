from __future__ import annotations

import json
import math
import os
import re
import socket
import threading
import time
import uuid
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
import yfinance as yf

from backend.config import TECH_THEME_LABELS
from backend.db import execute, get_cache, now_iso, query_all, query_one, set_cache
from backend.leoquant_adapter import get_latest_completed_run, get_universe_info
from backend.market_service import fetch_market_overview, get_cached_price_map
from backend.news_service import get_news_for_ticker
from backend.opend_service import get_opend_portfolio

_OPEND_HOST = os.environ.get("FUTU_HOST", "127.0.0.1")
_OPEND_PORT = int(os.environ.get("FUTU_PORT", "11111"))

_MEM_LOCK = threading.RLock()
_FUTU_LOCK = threading.RLock()
_KLINE_MEM: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_QUOTE_MEM: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_INTEL_MEM: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_INDICES_MEM: Optional[Tuple[float, Dict[str, Any]]] = None

# Curated multi-market catalog for instant search & hot list
CURATED_SYMBOLS: List[Dict[str, str]] = [
    # US Tech & Semiconductors
    {"ticker": "NVDA", "name": "英偉達 NVIDIA", "market": "US", "theme": "ai_compute_gpu"},
    {"ticker": "AAPL", "name": "蘋果 Apple", "market": "US", "theme": "tech_hardware_network"},
    {"ticker": "MSFT", "name": "微軟 Microsoft", "market": "US", "theme": "ai_cloud_platform"},
    {"ticker": "AMZN", "name": "亞馬遜 Amazon", "market": "US", "theme": "ai_cloud_platform"},
    {"ticker": "GOOGL", "name": "谷歌 Alphabet", "market": "US", "theme": "ai_cloud_platform"},
    {"ticker": "META", "name": "Meta Platforms", "market": "US", "theme": "digital_media"},
    {"ticker": "TSLA", "name": "特斯拉 Tesla", "market": "US", "theme": "tech_hardware_network"},
    {"ticker": "AVGO", "name": "博通 Broadcom", "market": "US", "theme": "ai_compute_gpu"},
    {"ticker": "AMD", "name": "超威半導體 AMD", "market": "US", "theme": "ai_compute_gpu"},
    {"ticker": "TSM", "name": "台積電 TSMC", "market": "US", "theme": "foundry_equipment"},
    {"ticker": "ASML", "name": "阿斯麥 ASML", "market": "US", "theme": "foundry_equipment"},
    {"ticker": "MU", "name": "美光科技 Micron", "market": "US", "theme": "ai_memory"},
    {"ticker": "PLTR", "name": "Palantir", "market": "US", "theme": "ai_software_saas"},
    {"ticker": "ARM", "name": "ARM Holdings", "market": "US", "theme": "ai_compute_gpu"},
    {"ticker": "ORCL", "name": "甲骨文 Oracle", "market": "US", "theme": "ai_cloud_platform"},
    {"ticker": "NFLX", "name": "奈飛 Netflix", "market": "US", "theme": "digital_media"},
    {"ticker": "BRK-B", "name": "伯克希爾 Berkshire", "market": "US", "theme": "etf_overlay"},
    {"ticker": "QQQ", "name": "納指100 ETF", "market": "US", "theme": "etf_overlay"},
    {"ticker": "SPY", "name": "標普500 ETF", "market": "US", "theme": "etf_overlay"},
    {"ticker": "GLD", "name": "黃金 ETF", "market": "US", "theme": "etf_overlay"},
    {"ticker": "TLT", "name": "20年美債 ETF", "market": "US", "theme": "etf_overlay"},
    # HK Giants
    {"ticker": "0700.HK", "name": "騰訊控股", "market": "HK", "theme": "digital_media"},
    {"ticker": "9988.HK", "name": "阿里巴巴-W", "market": "HK", "theme": "ai_cloud_platform"},
    {"ticker": "3690.HK", "name": "美團-W", "market": "HK", "theme": "digital_media"},
    {"ticker": "1810.HK", "name": "小米集團-W", "market": "HK", "theme": "tech_hardware_network"},
    {"ticker": "0981.HK", "name": "中芯國際", "market": "HK", "theme": "foundry_equipment"},
    {"ticker": "0388.HK", "name": "香港交易所", "market": "HK", "theme": "etf_overlay"},
    {"ticker": "1211.HK", "name": "比亞迪股份", "market": "HK", "theme": "tech_hardware_network"},
    {"ticker": "9618.HK", "name": "京東集團-SW", "market": "HK", "theme": "digital_media"},
    # A-Share Leaders
    {"ticker": "600519.SS", "name": "貴州茅台", "market": "CN", "theme": "etf_overlay"},
    {"ticker": "300750.SZ", "name": "寧德時代", "market": "CN", "theme": "tech_hardware_network"},
    {"ticker": "002594.SZ", "name": "比亞迪(A)", "market": "CN", "theme": "tech_hardware_network"},
    {"ticker": "688981.SS", "name": "中芯國際(A)", "market": "CN", "theme": "foundry_equipment"},
    {"ticker": "000300.SS", "name": "滬深300指數", "market": "CN", "theme": "etf_overlay"},
    # Major Indices
    {"ticker": "^HSI", "name": "恆生指數", "market": "HK", "theme": "etf_overlay"},
    {"ticker": "^NDX", "name": "納斯達克100", "market": "US", "theme": "etf_overlay"},
    {"ticker": "^GSPC", "name": "標普500指數", "market": "US", "theme": "etf_overlay"},
    {"ticker": "^DJI", "name": "道瓊斯指數", "market": "US", "theme": "etf_overlay"},
    {"ticker": "^RUT", "name": "羅素 2000", "market": "US", "theme": "etf_overlay"},
    {"ticker": "^VIX", "name": "VIX 恐慌指數", "market": "US", "theme": "etf_overlay"},
]
_CURATED_MAP: Dict[str, Dict[str, str]] = {x["ticker"]: x for x in CURATED_SYMBOLS}

INDICES_CONFIG = [
    {"ticker": "^DJI", "label": "道瓊斯", "code": "DJI", "market": "US"},
    {"ticker": "^NDX", "label": "納指100", "code": "NDX", "market": "US"},
    {"ticker": "^GSPC", "label": "標普500", "code": "SPX", "market": "US"},
    {"ticker": "^RUT", "label": "羅素2000", "code": "RUT", "market": "US"},
    {"ticker": "^HSI", "label": "恆指", "code": "HSI", "market": "HK"},
    {"ticker": "000300.SS", "label": "滬深300", "code": "CSI300", "market": "CN"},
    {"ticker": "^VIX", "label": "VIX", "code": "VIX", "market": "US"},
]

VALID_TIMEFRAMES = {"1d_min", "5d_min", "1m", "5m", "15m", "30m", "60m", "1d", "1wk", "1mo", "3mo", "1y"}
INTRADAY_TFS = {"1d_min", "5d_min", "1m", "5m", "15m", "30m", "60m"}


def _safe_float(val: Any, digits: int = 2) -> Optional[float]:
    try:
        f = float(val)
        if not math.isfinite(f):
            return None
        return round(f, digits)
    except Exception:
        return None


def _check_opend_tcp(timeout: float = 0.4) -> bool:
    try:
        with socket.create_connection((_OPEND_HOST, _OPEND_PORT), timeout=timeout):
            return True
    except OSError:
        return False


def _try_import_futu() -> Optional[Any]:
    try:
        import futu as ft  # type: ignore
        return ft
    except Exception:
        return None


def normalize_yahoo_symbol(raw: str) -> str:
    s = str(raw or "").strip().upper()
    if not s:
        return "NVDA"
    # Accept Futu format e.g. US.NVDA, HK.00700, SH.600519, SZ.300750
    if s.startswith("US."):
        code = s[3:]
        if code == ".NDX":
            return "^NDX"
        if code == ".SPX":
            return "^GSPC"
        if code == ".DJI":
            return "^DJI"
        return code.replace(".", "-")
    if s.startswith("HK."):
        code = s[3:]
        if code == "800000":
            return "^HSI"
        return f"{code.zfill(5)[-4:]}.HK"
    if s.startswith("SH."):
        return f"{s[3:]}.SS"
    if s.startswith("SZ."):
        return f"{s[3:]}.SZ"
    # Pure numeric HK / CN shortcuts
    if re.fullmatch(r"\d{1,5}", s):
        if len(s) == 6:
            return f"{s}.SS" if s.startswith(("6", "5")) else f"{s}.SZ"
        return f"{s.zfill(4)}.HK"
    if re.fullmatch(r"\d{6}", s):
        return f"{s}.SS" if s.startswith(("6", "5", "9")) else f"{s}.SZ"
    if s == "NDX":
        return "^NDX"
    if s == "SPX":
        return "^GSPC"
    if s == "DJI":
        return "^DJI"
    if s == "RUT":
        return "^RUT"
    if s == "HSI":
        return "^HSI"
    if s == "VIX":
        return "^VIX"
    if s == "CSI300":
        return "000300.SS"
    return s


def to_futu_symbol(yahoo_sym: str) -> Optional[str]:
    s = normalize_yahoo_symbol(yahoo_sym)
    idx_map = {
        "^HSI": "HK.800000",
        "^NDX": "US..NDX",
        "^GSPC": "US..SPX",
        "^DJI": "US..DJI",
    }
    if s in idx_map:
        return idx_map[s]
    if s.startswith("^"):
        return None
    if s.endswith(".HK"):
        num = s[:-3].zfill(5)
        return f"HK.{num}"
    if s.endswith(".SS"):
        return f"SH.{s[:-3]}"
    if s.endswith(".SZ"):
        return f"SZ.{s[:-3]}"
    if s.endswith(".KS") or s.endswith(".KQ"):
        return None
    return f"US.{s.replace('-', '.')}"


def _market_currency(sym: str) -> str:
    if sym.endswith(".HK") or sym == "^HSI":
        return "HKD"
    if sym.endswith((".SS", ".SZ")):
        return "CNY"
    if sym.endswith((".KS", ".KQ")):
        return "KRW"
    return "USD"


def _market_code(sym: str) -> str:
    if sym.endswith(".HK") or sym == "^HSI":
        return "HK"
    if sym.endswith((".SS", ".SZ")):
        return "CN"
    if sym.endswith((".KS", ".KQ")):
        return "KR"
    return "US"


def _symbol_name(sym: str) -> str:
    if sym in _CURATED_MAP:
        return _CURATED_MAP[sym]["name"]
    return sym


def search_symbols(query: str = "", limit: int = 24) -> List[Dict[str, Any]]:
    q = str(query or "").strip().lower()
    seen: set = set()
    pool: List[Dict[str, str]] = []

    def add_item(tk: str, name: str = "", market: str = "", theme: str = "") -> None:
        sym = normalize_yahoo_symbol(tk)
        if not sym or sym in seen:
            return
        seen.add(sym)
        meta = _CURATED_MAP.get(sym, {})
        pool.append({
            "ticker": sym,
            "name": name or meta.get("name") or sym,
            "market": market or meta.get("market") or _market_code(sym),
            "theme": theme or meta.get("theme") or "tech",
        })

    for item in CURATED_SYMBOLS:
        add_item(item["ticker"], item["name"], item["market"], item["theme"])

    # Add OpenD holdings
    try:
        op = get_opend_portfolio()
        for h in op.get("holdings") or []:
            code = h.get("code") or h.get("ticker") or ""
            if code:
                add_item(code, h.get("name") or "")
    except Exception:
        pass

    # Add Watchlist
    try:
        for r in query_all("SELECT ticker, name, theme FROM watchlist"):
            add_item(r["ticker"], r.get("name") or "", "", r.get("theme") or "")
    except Exception:
        pass

    # Add LeoQuant 2 universe
    try:
        uinfo = get_universe_info()
        tmap = uinfo.get("theme_map") or {}
        for tk in uinfo.get("tech_cols") or []:
            add_item(tk, "", "US", tmap.get(tk, "tech"))
    except Exception:
        pass

    px_map = get_cached_price_map()
    if not q:
        out = pool[:limit]
    else:
        exact = []
        partial = []
        for item in pool:
            tk_l = item["ticker"].lower()
            nm_l = item["name"].lower()
            if tk_l == q or tk_l.startswith(q):
                exact.append(item)
            elif q in tk_l or q in nm_l:
                partial.append(item)
        out = (exact + partial)[:limit]
        # Allow typing any arbitrary valid ticker directly
        norm = normalize_yahoo_symbol(q)
        if not out and re.fullmatch(r"[\^A-Z0-9.\-]{1,12}", norm):
            out.append({"ticker": norm, "name": norm, "market": _market_code(norm), "theme": "custom"})

    for it in out:
        it["price"] = px_map.get(it["ticker"])
        it["theme_label"] = TECH_THEME_LABELS.get(it["theme"], it["theme"])
    return out


# ---------------------------------------------------------------------------
# Technical Indicators (Main overlays + Sub-panes)
# ---------------------------------------------------------------------------
def _compute_parabolic_sar(high: np.ndarray, low: np.ndarray, af_step: float = 0.02, af_max: float = 0.2) -> np.ndarray:
    n = len(high)
    sar = np.full(n, np.nan, dtype=float)
    if n < 3:
        return sar
    bull = True
    af = af_step
    ep = high[0]
    sar[0] = low[0]
    for i in range(1, n):
        prev_sar = sar[i - 1]
        cur_sar = prev_sar + af * (ep - prev_sar)
        if bull:
            if i >= 2:
                cur_sar = min(cur_sar, low[i - 1], low[i - 2])
            else:
                cur_sar = min(cur_sar, low[i - 1])
            if low[i] < cur_sar:
                bull = False
                cur_sar = ep
                ep = low[i]
                af = af_step
            elif high[i] > ep:
                ep = high[i]
                af = min(af + af_step, af_max)
        else:
            if i >= 2:
                cur_sar = max(cur_sar, high[i - 1], high[i - 2])
            else:
                cur_sar = max(cur_sar, high[i - 1])
            if high[i] > cur_sar:
                bull = True
                cur_sar = ep
                ep = high[i]
                af = af_step
            elif low[i] < ep:
                ep = low[i]
                af = min(af + af_step, af_max)
        sar[i] = cur_sar
    return sar


def _series_to_points(times: List[Any], values: pd.Series | np.ndarray, digits: int = 2) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    arr = values.to_numpy() if isinstance(values, pd.Series) else values
    for t, v in zip(times, arr):
        fv = _safe_float(v, digits)
        if fv is not None:
            out.append({"time": t, "value": fv})
    return out


def _compute_indicators(df: pd.DataFrame, times: List[Any], intraday: bool) -> Dict[str, Any]:
    if df.empty or len(df) < 2:
        return {"ma": {}, "ema": {}, "boll": {}, "sar": [], "vwap": [], "macd": {}, "kdj": {}, "rsi": {}}

    close = df["close"].astype(float)
    high = df["high"].astype(float)
    low = df["low"].astype(float)
    vol = df["volume"].astype(float).clip(lower=0.0)
    digits = 3 if close.iloc[-1] < 5 else 2

    ma = {}
    for w in (5, 10, 20, 60, 120, 250):
        if len(close) >= w:
            ma[f"ma{w}"] = _series_to_points(times, close.rolling(w).mean(), digits)
        else:
            ma[f"ma{w}"] = []

    ema12 = close.ewm(span=12, adjust=False).mean()
    ema26 = close.ewm(span=26, adjust=False).mean()
    ema = {
        "ema12": _series_to_points(times, ema12, digits),
        "ema26": _series_to_points(times, ema26, digits),
    }

    boll_mid = close.rolling(20).mean()
    boll_std = close.rolling(20).std(ddof=0)
    boll = {
        "upper": _series_to_points(times, boll_mid + 2.0 * boll_std, digits),
        "mid": _series_to_points(times, boll_mid, digits),
        "lower": _series_to_points(times, boll_mid - 2.0 * boll_std, digits),
    }

    sar_arr = _compute_parabolic_sar(high.to_numpy(), low.to_numpy())
    sar = _series_to_points(times, sar_arr, digits)

    # VWAP (cumulative per session on intraday, rolling 20 on daily+)
    tp = (high + low + close) / 3.0
    if intraday:
        cum_v = vol.cumsum().replace(0.0, np.nan)
        vwap_s = (tp * vol).cumsum() / cum_v
        vwap_s = vwap_s.fillna(close)
    else:
        rv = vol.rolling(20).sum().replace(0.0, np.nan)
        vwap_s = (tp * vol).rolling(20).sum() / rv
    vwap = _series_to_points(times, vwap_s, digits)

    # MACD (12, 26, 9)
    dif = ema12 - ema26
    dea = dif.ewm(span=9, adjust=False).mean()
    hist = (dif - dea) * 2.0
    macd = {
        "dif": _series_to_points(times, dif, 3),
        "dea": _series_to_points(times, dea, 3),
        "hist": _series_to_points(times, hist, 3),
    }

    # KDJ (9, 3, 3)
    low9 = low.rolling(9).min()
    high9 = high.rolling(9).max()
    rsv = ((close - low9) / (high9 - low9).replace(0.0, np.nan) * 100.0).fillna(50.0)
    k_vals = np.zeros(len(rsv))
    d_vals = np.zeros(len(rsv))
    k_cur, d_cur = 50.0, 50.0
    for i, rv in enumerate(rsv.to_numpy()):
        k_cur = (2.0 / 3.0) * k_cur + (1.0 / 3.0) * rv
        d_cur = (2.0 / 3.0) * d_cur + (1.0 / 3.0) * k_cur
        k_vals[i] = k_cur
        d_vals[i] = d_cur
    j_vals = 3.0 * k_vals - 2.0 * d_vals
    kdj = {
        "k": _series_to_points(times, k_vals, 2),
        "d": _series_to_points(times, d_vals, 2),
        "j": _series_to_points(times, j_vals, 2),
    }

    # RSI (6, 12, 24)
    delta = close.diff()
    rsi = {}
    for p in (6, 12, 24):
        gain = delta.clip(lower=0.0).ewm(alpha=1.0 / p, adjust=False).mean()
        loss = (-delta.clip(upper=0.0)).ewm(alpha=1.0 / p, adjust=False).mean()
        rs = gain / loss.replace(0.0, np.nan)
        rsi_s = 100.0 - (100.0 / (1.0 + rs))
        rsi[f"rsi{p}"] = _series_to_points(times, rsi_s, 2)

    return {"ma": ma, "ema": ema, "boll": boll, "sar": sar, "vwap": vwap, "macd": macd, "kdj": kdj, "rsi": rsi}


# ---------------------------------------------------------------------------
# K-Line Waterfall: Futu OpenD -> yfinance -> SQLite kline_cache -> LeoQuant
# ---------------------------------------------------------------------------
def _fetch_futu_kline(sym: str, tf: str, adjust: str) -> Optional[pd.DataFrame]:
    ft = _try_import_futu()
    futu_sym = to_futu_symbol(sym)
    if ft is None or not futu_sym or not _check_opend_tcp():
        return None

    au_map = {
        "qfq": ft.AuType.QFQ,
        "hfq": ft.AuType.HFQ,
        "none": ft.AuType.NONE,
    }
    au = au_map.get(adjust, ft.AuType.QFQ)
    kl_map = {
        "1d_min": (ft.KLType.K_1M, 10, 420),
        "5d_min": (ft.KLType.K_5M, 12, 500),
        "1m": (ft.KLType.K_1M, 10, 600),
        "5m": (ft.KLType.K_5M, 45, 700),
        "15m": (ft.KLType.K_15M, 90, 700),
        "30m": (ft.KLType.K_30M, 180, 700),
        "60m": (ft.KLType.K_60M, 365, 700),
        "1d": (ft.KLType.K_DAY, 420, 400),
        "1wk": (ft.KLType.K_WEEK, 365 * 4, 260),
        "1mo": (ft.KLType.K_MON, 365 * 10, 140),
        "3mo": (ft.KLType.K_MON, 365 * 15, 200),
        "1y": (ft.KLType.K_MON, 365 * 20, 260),
    }
    ktype, days_back, max_bars = kl_map.get(tf, (ft.KLType.K_DAY, 420, 400))
    start_str = (datetime.now() - timedelta(days=days_back)).strftime("%Y-%m-%d")
    end_str = datetime.now().strftime("%Y-%m-%d")

    with _FUTU_LOCK:
        q = None
        try:
            q = ft.OpenQuoteContext(host=_OPEND_HOST, port=_OPEND_PORT)
            frames: List[pd.DataFrame] = []
            page_key = None
            fetched = 0
            while fetched < max_bars:
                ret, data, page_key = q.request_history_kline(
                    futu_sym,
                    start=start_str,
                    end=end_str,
                    ktype=ktype,
                    autype=au,
                    max_count=min(1000, max_bars - fetched),
                    page_req_key=page_key,
                )
                if ret != ft.RET_OK or data is None or data.empty:
                    break
                frames.append(data)
                fetched += len(data)
                if page_key is None:
                    break
            if not frames:
                return None
            df = pd.concat(frames, ignore_index=True)
            out = pd.DataFrame({
                "time_raw": pd.to_datetime(df["time_key"], errors="coerce"),
                "open": pd.to_numeric(df["open"], errors="coerce"),
                "high": pd.to_numeric(df["high"], errors="coerce"),
                "low": pd.to_numeric(df["low"], errors="coerce"),
                "close": pd.to_numeric(df["close"], errors="coerce"),
                "volume": pd.to_numeric(df["volume"], errors="coerce").fillna(0.0),
                "turnover": pd.to_numeric(df.get("turnover", 0.0), errors="coerce").fillna(0.0),
            }).dropna(subset=["time_raw", "close"]).sort_values("time_raw")
            out = out.drop_duplicates(subset=["time_raw"], keep="last").reset_index(drop=True)
            if tf == "1d_min" and not out.empty:
                last_day = out["time_raw"].dt.date.max()
                out = out[out["time_raw"].dt.date == last_day].reset_index(drop=True)
            elif tf == "5d_min" and not out.empty:
                days = sorted(out["time_raw"].dt.date.unique())[-5:]
                out = out[out["time_raw"].dt.date.isin(days)].reset_index(drop=True)
            elif tf in ("3mo", "1y") and not out.empty:
                rule = "QE" if tf == "3mo" else "YE"
                idx_df = out.set_index("time_raw")
                rs = idx_df.resample(rule).agg({
                    "open": "first",
                    "high": "max",
                    "low": "min",
                    "close": "last",
                    "volume": "sum",
                    "turnover": "sum",
                }).dropna(subset=["close"]).reset_index()
                out = rs
            return out
        except Exception:
            return None
        finally:
            if q is not None:
                try:
                    q.close()
                except Exception:
                    pass


def _fetch_yf_kline(sym: str, tf: str, adjust: str) -> Optional[pd.DataFrame]:
    tf_map = {
        "1d_min": ("1d", "1m"),
        "5d_min": ("5d", "5m"),
        "1m": ("5d", "1m"),
        "5m": ("30d", "5m"),
        "15m": ("60d", "15m"),
        "30m": ("60d", "30m"),
        "60m": ("6mo", "60m"),
        "1d": ("max", "1d"),
        "1wk": ("max", "1wk"),
        "1mo": ("max", "1mo"),
        "3mo": ("max", "1mo"),
        "1y": ("max", "1mo"),
    }
    period, interval = tf_map.get(tf, ("max", "1d"))
    try:
        df = yf.download(
            sym,
            period=period,
            interval=interval,
            auto_adjust=(adjust != "none"),
            progress=False,
        )
        if df is None or df.empty:
            return None
        if isinstance(df.columns, pd.MultiIndex):
            lvl1 = df.columns.get_level_values(1)
            lvl0 = df.columns.get_level_values(0)
            if sym in lvl1:
                df = df.xs(sym, axis=1, level=1)
            elif sym in lvl0:
                df = df.xs(sym, axis=1, level=0)
        idx = pd.to_datetime(df.index, errors="coerce")
        if getattr(idx, "tz", None) is not None:
            idx = idx.tz_localize(None)
        out = pd.DataFrame({
            "time_raw": idx,
            "open": pd.to_numeric(df["Open"], errors="coerce"),
            "high": pd.to_numeric(df["High"], errors="coerce"),
            "low": pd.to_numeric(df["Low"], errors="coerce"),
            "close": pd.to_numeric(df["Close"], errors="coerce"),
            "volume": pd.to_numeric(df["Volume"], errors="coerce").fillna(0.0) if "Volume" in df.columns else 0.0,
            "turnover": 0.0,
        }).dropna(subset=["time_raw", "close"]).sort_values("time_raw")
        out = out.drop_duplicates(subset=["time_raw"], keep="last").reset_index(drop=True)
        if tf in ("3mo", "1y") and not out.empty:
            rule = "QE" if tf == "3mo" else "YE"
            out = out.set_index("time_raw").resample(rule).agg({
                "open": "first",
                "high": "max",
                "low": "min",
                "close": "last",
                "volume": "sum",
                "turnover": "sum",
            }).dropna(subset=["close"]).reset_index()
        elif tf == "1d" and len(out) > 3500:
            out = out.tail(3500).reset_index(drop=True)
        return out
    except Exception:
        return None


def _df_to_bars(df: pd.DataFrame, intraday: bool) -> Tuple[List[Dict[str, Any]], List[Any]]:
    bars: List[Dict[str, Any]] = []
    times: List[Any] = []
    digits = 3 if (not df.empty and float(df["close"].iloc[-1]) < 5) else 2
    for row in df.itertuples(index=False):
        ts = row.time_raw
        if intraday:
            t_val: Any = int(pd.Timestamp(ts).timestamp())
        else:
            t_val = pd.Timestamp(ts).strftime("%Y-%m-%d")
        c = round(float(row.close), digits)
        o = round(float(row.open), digits) if pd.notna(row.open) else c
        h = round(float(row.high), digits) if pd.notna(row.high) else max(o, c)
        l = round(float(row.low), digits) if pd.notna(row.low) else min(o, c)
        v = int(row.volume) if pd.notna(row.volume) else 0
        bars.append({"time": t_val, "open": o, "high": h, "low": l, "close": c, "volume": v})
        times.append(t_val)
    return bars, times


def _bars_to_df(bars: List[Dict[str, Any]], intraday: bool) -> Tuple[pd.DataFrame, List[Any]]:
    if not bars:
        return pd.DataFrame(), []
    df = pd.DataFrame(bars)
    times = [b["time"] for b in bars]
    return df, times


def _save_kline_sqlite(cache_key: str, sym: str, tf: str, adjust: str, source: str, bars: List[Dict[str, Any]], meta: Dict[str, Any]) -> None:
    try:
        execute(
            """
            INSERT INTO kline_cache (cache_key, ticker, timeframe, adjust, source, bars_json, meta_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET
              source=excluded.source, bars_json=excluded.bars_json, meta_json=excluded.meta_json, updated_at=excluded.updated_at
            """,
            (
                cache_key,
                sym,
                tf,
                adjust,
                source,
                json.dumps(bars, separators=(",", ":")),
                json.dumps(meta, ensure_ascii=False, separators=(",", ":")),
                now_iso(),
            ),
        )
    except Exception:
        pass


def _load_kline_sqlite(cache_key: str) -> Optional[Tuple[str, List[Dict[str, Any]], Dict[str, Any], str]]:
    try:
        row = query_one("SELECT source, bars_json, meta_json, updated_at FROM kline_cache WHERE cache_key = ?", (cache_key,))
        if not row:
            return None
        return row["source"], json.loads(row["bars_json"]), json.loads(row["meta_json"] or "{}"), row["updated_at"]
    except Exception:
        return None


def get_pro_kline(ticker: str, tf: str = "1d", adjust: str = "qfq") -> Dict[str, Any]:
    sym = normalize_yahoo_symbol(ticker)
    tf_clean = tf if tf in VALID_TIMEFRAMES else "1d"
    adj_clean = adjust if adjust in ("qfq", "hfq", "none") else "qfq"
    intraday = tf_clean in INTRADAY_TFS
    ttl = 60.0 if intraday else 600.0
    cache_key = f"{sym}|{tf_clean}|{adj_clean}"

    with _MEM_LOCK:
        hit = _KLINE_MEM.get(cache_key)
        if hit and (time.time() - hit[0]) < ttl:
            return hit[1]

    source = "none"
    bars: List[Dict[str, Any]] = []
    df = pd.DataFrame()
    times: List[Any] = []

    # 1. Futu OpenD live
    df_futu = _fetch_futu_kline(sym, tf_clean, adj_clean)
    if df_futu is not None and len(df_futu) >= 2:
        df = df_futu
        source = "opend_live"
        # For daily+/weekly/monthly/etc., if OpenD returns < 600 daily bars (account quota limit),
        # seamlessly merge full history from yfinance behind OpenD's live tail!
        min_full_bars = {"1d": 800, "1wk": 260, "1mo": 80}.get(tf_clean, 0)
        if min_full_bars and len(df_futu) < min_full_bars:
            df_yf_hist = _fetch_yf_kline(sym, tf_clean, adj_clean)
            if df_yf_hist is not None and len(df_yf_hist) > len(df_futu):
                df_yf_hist = df_yf_hist.copy()
                df_futu_c = df_futu.copy()
                df_yf_hist["date_key"] = df_yf_hist["time_raw"].dt.strftime("%Y-%m-%d")
                df_futu_c["date_key"] = df_futu_c["time_raw"].dt.strftime("%Y-%m-%d")
                merged = pd.concat([df_yf_hist, df_futu_c], ignore_index=True)
                merged = merged.drop_duplicates(subset=["date_key"], keep="last").sort_values("date_key")
                df = merged.drop(columns=["date_key"]).reset_index(drop=True)
                if tf_clean == "1d" and len(df) > 3500:
                    df = df.tail(3500).reset_index(drop=True)
                source = "opend+yf_full"
        bars, times = _df_to_bars(df, intraday)
    else:
        # 2. yfinance live
        df_yf = _fetch_yf_kline(sym, tf_clean, adj_clean)
        if df_yf is not None and len(df_yf) >= 2:
            df = df_yf
            bars, times = _df_to_bars(df, intraday)
            source = "yfinance_live"

    if bars:
        meta = {"bar_count": len(bars), "first_time": bars[0]["time"], "last_time": bars[-1]["time"]}
        _save_kline_sqlite(cache_key, sym, tf_clean, adj_clean, source, bars, meta)
    else:
        # 3. Persistent SQLite kline_cache fallback
        cached = _load_kline_sqlite(cache_key)
        if cached:
            source = f"{cached[0]}_cached"
            bars = cached[1]
            df, times = _bars_to_df(bars, intraday)
        else:
            # 4. LeoQuant 2 historical tail fallback
            uinfo = get_universe_info()
            pc: Optional[pd.DataFrame] = uinfo.get("pc_tail")
            if pc is not None and sym in pc.columns and not intraday:
                s = pc[sym].dropna()
                if len(s) >= 2:
                    source = "leo_cache_fallback"
                    rows = []
                    for dt_idx, val in s.items():
                        v = round(float(val), 2)
                        rows.append({"time_raw": dt_idx, "open": v, "high": v, "low": v, "close": v, "volume": 0.0, "turnover": 0.0})
                    df = pd.DataFrame(rows)
                    bars, times = _df_to_bars(df, False)

    indicators = _compute_indicators(df, times, intraday) if bars else {"ma": {}, "ema": {}, "boll": {}, "sar": [], "vwap": [], "macd": {}, "kdj": {}, "rsi": {}}
    last_bar = bars[-1] if bars else None
    prev_bar = bars[-2] if len(bars) >= 2 else last_bar
    chg = round(last_bar["close"] - prev_bar["close"], 2) if (last_bar and prev_bar) else None
    chg_pct = round(((last_bar["close"] / prev_bar["close"]) - 1.0) * 100.0, 2) if (last_bar and prev_bar and prev_bar["close"]) else None

    payload = {
        "ok": True,
        "ticker": sym,
        "name": _symbol_name(sym),
        "market": _market_code(sym),
        "currency": _market_currency(sym),
        "timeframe": tf_clean,
        "adjust": adj_clean,
        "intraday": intraday,
        "source": source,
        "bar_count": len(bars),
        "last_price": last_bar["close"] if last_bar else None,
        "change": chg,
        "change_pct": chg_pct,
        "bars": bars,
        "indicators": indicators,
        "updated_at": now_iso(),
    }
    if bars:
        with _MEM_LOCK:
            _KLINE_MEM[cache_key] = (time.time(), payload)
    return payload


# ---------------------------------------------------------------------------
# Pro Quote Detail: Header + Orderbook + Ticks + Capital Flow + Valuation
# ---------------------------------------------------------------------------
def _make_indicative_orderbook(price: float, volume: int) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    base = max(0.01, float(price or 100.0))
    step = 0.01 if base < 20 else (0.02 if base < 100 else (0.05 if base < 500 else 0.1))
    seed = int(base * 100) % 97 + 13
    asks = []
    bids = []
    base_sz = max(100, int((volume or 1_000_000) / 18000))
    for i in range(1, 6):
        ap = round(base + step * i, 2)
        bp = round(max(0.01, base - step * i), 2)
        asz = int(base_sz * (0.65 + ((seed * i * 7) % 100) / 70.0))
        bsz = int(base_sz * (0.65 + ((seed * i * 11) % 100) / 70.0))
        asks.append({"price": ap, "volume": asz, "orders": max(1, (asz // 120) + 1)})
        bids.append({"price": bp, "volume": bsz, "orders": max(1, (bsz // 120) + 1)})
    asks.reverse()  # highest ask on top (ask5..ask1)
    return asks, bids


def _estimate_capital_flow(bars: List[Dict[str, Any]]) -> Dict[str, Any]:
    recent = bars[-20:] if bars else []
    if not recent:
        return {"mode": "unavailable", "net_inflow": 0.0, "super_in_flow": 0.0, "big_in_flow": 0.0, "mid_in_flow": 0.0, "sml_in_flow": 0.0}
    net = 0.0
    for b in recent:
        rng = max(1e-6, b["high"] - b["low"])
        mf = ((b["close"] - b["low"]) - (b["high"] - b["close"])) / rng
        dv = b["close"] * max(1.0, b["volume"])
        net += mf * dv * 0.15
    return {
        "mode": "estimated",
        "net_inflow": round(net, 0),
        "super_in_flow": round(net * 0.42, 0),
        "big_in_flow": round(net * 0.28, 0),
        "mid_in_flow": round(net * 0.16, 0),
        "sml_in_flow": round(net * 0.14, 0),
    }


def _fetch_futu_quote_bundle(sym: str) -> Dict[str, Any]:
    ft = _try_import_futu()
    futu_sym = to_futu_symbol(sym)
    out: Dict[str, Any] = {}
    if ft is None or not futu_sym or not _check_opend_tcp():
        return out

    with _FUTU_LOCK:
        q = None
        try:
            q = ft.OpenQuoteContext(host=_OPEND_HOST, port=_OPEND_PORT)
            # Market snapshot
            ret, snap = q.get_market_snapshot([futu_sym])
            if ret == ft.RET_OK and snap is not None and not snap.empty:
                r = snap.iloc[0]
                out["snapshot"] = {
                    "name": str(r.get("name") or _symbol_name(sym)),
                    "price": _safe_float(r.get("last_price"), 2),
                    "prev_close": _safe_float(r.get("prev_close_price"), 2),
                    "open": _safe_float(r.get("open_price"), 2),
                    "high": _safe_float(r.get("high_price"), 2),
                    "low": _safe_float(r.get("low_price"), 2),
                    "volume": int(r.get("volume") or 0),
                    "turnover": _safe_float(r.get("turnover"), 0),
                    "pe_trailing": _safe_float(r.get("pe_ttm_ratio"), 2),
                    "pb": _safe_float(r.get("pb_ratio"), 2),
                    "market_cap": _safe_float(r.get("total_market_val"), 0),
                    "dividend_yield": _safe_float(r.get("dividend_ratio_ttm"), 2),
                    "turnover_rate": _safe_float(r.get("turnover_rate"), 2),
                    "amplitude_pct": _safe_float(r.get("amplitude"), 2),
                    "week52_high": _safe_float(r.get("highest52weeks_price"), 2),
                    "week52_low": _safe_float(r.get("lowest52weeks_price"), 2),
                    "pre_price": _safe_float(r.get("pre_price"), 2),
                    "pre_change_rate": _safe_float(r.get("pre_change_rate"), 2),
                    "after_price": _safe_float(r.get("after_price"), 2),
                    "after_change_rate": _safe_float(r.get("after_change_rate"), 2),
                    "update_time": str(r.get("update_time") or ""),
                }
            # Capital flow (verified RET_OK for US & HK)
            ret_cf, cf = q.get_capital_flow(futu_sym)
            if ret_cf == ft.RET_OK and cf is not None and not cf.empty:
                r = cf.iloc[-1]
                out["capital_flow"] = {
                    "mode": "live_opend",
                    "net_inflow": _safe_float(r.get("in_flow"), 0) or 0.0,
                    "super_in_flow": _safe_float(r.get("super_in_flow"), 0) or 0.0,
                    "big_in_flow": _safe_float(r.get("big_in_flow"), 0) or 0.0,
                    "mid_in_flow": _safe_float(r.get("mid_in_flow"), 0) or 0.0,
                    "sml_in_flow": _safe_float(r.get("sml_in_flow"), 0) or 0.0,
                    "main_in_flow": _safe_float(r.get("main_in_flow"), 0) or 0.0,
                    "time": str(r.get("capital_flow_item_time") or ""),
                }
            # Order book (best effort — requires subscription on some markets)
            try:
                ret_ob, ob = q.get_order_book(futu_sym, num=5)
                if ret_ob == ft.RET_OK and isinstance(ob, dict) and (ob.get("Ask") or ob.get("Bid")):
                    asks = [{"price": round(float(x[0]), 2), "volume": int(x[1]), "orders": int(x[2]) if len(x) > 2 else 1} for x in (ob.get("Ask") or [])[:5]]
                    bids = [{"price": round(float(x[0]), 2), "volume": int(x[1]), "orders": int(x[2]) if len(x) > 2 else 1} for x in (ob.get("Bid") or [])[:5]]
                    asks.reverse()
                    out["orderbook"] = {"mode": "live_opend", "asks": asks, "bids": bids}
            except Exception:
                pass
            # Time & Sales ticks (best effort)
            try:
                ret_tk, tk_df = q.get_rt_ticker(futu_sym, num=20)
                if ret_tk == ft.RET_OK and tk_df is not None and not tk_df.empty:
                    ticks = []
                    for row in tk_df.tail(20).iloc[::-1].itertuples():
                        tstr = str(getattr(row, "time", ""))[-8:]
                        ticks.append({
                            "time": tstr,
                            "price": _safe_float(getattr(row, "price", None), 2),
                            "volume": int(getattr(row, "volume", 0) or 0),
                            "dir": "up" if str(getattr(row, "ticker_direction", "")).endswith("BUY") else ("down" if str(getattr(row, "ticker_direction", "")).endswith("SELL") else "flat"),
                        })
                    out["ticks"] = {"mode": "live_opend", "items": ticks}
            except Exception:
                pass
        except Exception:
            pass
        finally:
            if q is not None:
                try:
                    q.close()
                except Exception:
                    pass
    return out


def get_pro_quote_detail(ticker: str) -> Dict[str, Any]:
    sym = normalize_yahoo_symbol(ticker)
    with _MEM_LOCK:
        hit = _QUOTE_MEM.get(sym)
        if hit and (time.time() - hit[0]) < 45.0:
            return hit[1]

    futu_bundle = _fetch_futu_quote_bundle(sym)
    snap = futu_bundle.get("snapshot") or {}

    # Backfill missing fields from cached daily kline + yfinance info
    kline_day = get_pro_kline(sym, tf="1d", adjust="qfq")
    bars = kline_day.get("bars") or []
    last_b = bars[-1] if bars else None
    prev_b = bars[-2] if len(bars) >= 2 else last_b

    price = snap.get("price") or (last_b["close"] if last_b else None)
    prev_close = snap.get("prev_close") or (prev_b["close"] if prev_b else price)
    open_px = snap.get("open") or (last_b["open"] if last_b else price)
    high_px = snap.get("high") or (last_b["high"] if last_b else price)
    low_px = snap.get("low") or (last_b["low"] if last_b else price)
    volume = snap.get("volume") or (last_b["volume"] if last_b else 0)
    change = round(price - prev_close, 2) if (price is not None and prev_close is not None) else None
    change_pct = round(((price / prev_close) - 1.0) * 100.0, 2) if (price and prev_close) else None

    # Cache valuation info from yfinance for 6h
    val_ck = f"pro_val_{sym}"
    yf_info: Dict[str, Any] = {}
    vc = get_cache(val_ck)
    if vc and vc.get("data"):
        try:
            age = time.time() - time.mktime(time.strptime(vc["updated_at"], "%Y-%m-%d %H:%M:%S"))
            if age < 21600:
                yf_info = vc["data"]
        except Exception:
            pass
    if not yf_info:
        try:
            raw_info = yf.Ticker(sym).info or {}
            yf_info = {
                "name": raw_info.get("shortName") or raw_info.get("longName") or _symbol_name(sym),
                "sector": raw_info.get("sector") or "",
                "industry": raw_info.get("industry") or "",
                "pe_trailing": _safe_float(raw_info.get("trailingPE"), 2),
                "pe_forward": _safe_float(raw_info.get("forwardPE"), 2),
                "pb": _safe_float(raw_info.get("priceToBook"), 2),
                "market_cap": _safe_float(raw_info.get("marketCap"), 0),
                "dividend_yield": _safe_float((raw_info.get("dividendYield") or 0) * 100.0, 2) if raw_info.get("dividendYield") and raw_info.get("dividendYield") < 1 else _safe_float(raw_info.get("dividendYield"), 2),
                "week52_high": _safe_float(raw_info.get("fiftyTwoWeekHigh"), 2),
                "week52_low": _safe_float(raw_info.get("fiftyTwoWeekLow"), 2),
                "rev_yoy": _safe_float((raw_info.get("revenueGrowth") or 0) * 100.0, 2) if raw_info.get("revenueGrowth") is not None else None,
                "gross_margin": _safe_float((raw_info.get("grossMargins") or 0) * 100.0, 2) if raw_info.get("grossMargins") is not None else None,
                "roe": _safe_float((raw_info.get("returnOnEquity") or 0) * 100.0, 2) if raw_info.get("returnOnEquity") is not None else None,
                "pre_price": _safe_float(raw_info.get("preMarketPrice"), 2),
                "pre_change_rate": _safe_float((raw_info.get("preMarketChangePercent") or 0) * 100.0, 2) if raw_info.get("preMarketChangePercent") is not None else None,
                "after_price": _safe_float(raw_info.get("postMarketPrice"), 2),
                "after_change_rate": _safe_float((raw_info.get("postMarketChangePercent") or 0) * 100.0, 2) if raw_info.get("postMarketChangePercent") is not None else None,
                "target_mean": _safe_float(raw_info.get("targetMeanPrice"), 2),
                "target_high": _safe_float(raw_info.get("targetHighPrice"), 2),
                "target_low": _safe_float(raw_info.get("targetLowPrice"), 2),
                "target_median": _safe_float(raw_info.get("targetMedianPrice"), 2),
                "recommendation": str(raw_info.get("recommendationKey") or "").upper(),
                "analyst_count": raw_info.get("numberOfAnalystOpinions"),
            }
            set_cache(val_ck, yf_info)
        except Exception:
            yf_info = {"name": _symbol_name(sym)}

    # Orderbook fallback
    if "orderbook" in futu_bundle:
        ob_data = futu_bundle["orderbook"]
    else:
        asks, bids = _make_indicative_orderbook(price or 100.0, volume or 0)
        ob_data = {"mode": "indicative", "asks": asks, "bids": bids}

    # Ticks fallback from recent bars
    if "ticks" in futu_bundle:
        ticks_data = futu_bundle["ticks"]
    else:
        t_items = []
        for idx, b in enumerate(reversed(bars[-16:])):
            t_items.append({
                "time": str(b["time"])[-10:],
                "price": b["close"],
                "volume": b["volume"],
                "dir": "up" if b["close"] >= b["open"] else "down",
            })
        ticks_data = {"mode": "bar_tape", "items": t_items}

    cap_flow = futu_bundle.get("capital_flow") or _estimate_capital_flow(bars)
    amp = snap.get("amplitude_pct")
    if amp is None and high_px and low_px and prev_close:
        amp = round((high_px - low_px) / prev_close * 100.0, 2)

    cur_mkt = _market_code(sym)
    mkt_status = "LIVE OPEND" if futu_bundle.get("snapshot") else ("盤中/最新" if cur_mkt == "US" else "最新報價")

    payload = {
        "ok": True,
        "ticker": sym,
        "name": _symbol_name(sym) if sym in _CURATED_MAP else (snap.get("name") or yf_info.get("name") or sym),
        "market": cur_mkt,
        "currency": _market_currency(sym),
        "market_status": mkt_status,
        "source": "opend_live" if futu_bundle.get("snapshot") else kline_day.get("source", "fallback"),
        "quote": {
            "price": price,
            "prev_close": prev_close,
            "open": open_px,
            "high": high_px,
            "low": low_px,
            "change": change,
            "change_pct": change_pct,
            "volume": volume,
            "turnover": snap.get("turnover") or (round(price * volume, 0) if (price and volume) else None),
            "amplitude_pct": amp,
            "pre_price": snap.get("pre_price") or yf_info.get("pre_price"),
            "pre_change_rate": snap.get("pre_change_rate") or yf_info.get("pre_change_rate"),
            "after_price": snap.get("after_price") or yf_info.get("after_price"),
            "after_change_rate": snap.get("after_change_rate") or yf_info.get("after_change_rate"),
        },
        "orderbook": ob_data,
        "ticks": ticks_data,
        "capital_flow": cap_flow,
        "valuation": {
            "pe_trailing": snap.get("pe_trailing") or yf_info.get("pe_trailing"),
            "pe_forward": yf_info.get("pe_forward"),
            "pb": snap.get("pb") or yf_info.get("pb"),
            "market_cap": snap.get("market_cap") or yf_info.get("market_cap"),
            "dividend_yield": snap.get("dividend_yield") or yf_info.get("dividend_yield"),
            "week52_high": snap.get("week52_high") or yf_info.get("week52_high"),
            "week52_low": snap.get("week52_low") or yf_info.get("week52_low"),
            "turnover_rate": snap.get("turnover_rate"),
            "rev_yoy": yf_info.get("rev_yoy"),
            "gross_margin": yf_info.get("gross_margin"),
            "roe": yf_info.get("roe"),
            "sector": yf_info.get("sector") or "",
            "industry": yf_info.get("industry") or "",
        },
        "updated_at": now_iso(),
    }
    with _MEM_LOCK:
        _QUOTE_MEM[sym] = (time.time(), payload)
    return payload


# ---------------------------------------------------------------------------
# Indices Strip (^HSI, ^NDX, ^GSPC, 000300.SS, ^VIX)
# ---------------------------------------------------------------------------
def get_indices_strip(force: bool = False) -> Dict[str, Any]:
    global _INDICES_MEM
    with _MEM_LOCK:
        if not force and _INDICES_MEM and (time.time() - _INDICES_MEM[0]) < 120.0:
            return _INDICES_MEM[1]

    items: List[Dict[str, Any]] = []
    ov_map: Dict[str, Dict[str, Any]] = {}
    try:
        ov = fetch_market_overview(force=False)
        for b in ov.get("benchmarks") or []:
            ov_map[b["ticker"]] = b
    except Exception:
        pass

    for cfg in INDICES_CONFIG:
        tk = cfg["ticker"]
        b = ov_map.get(tk)
        price = b.get("price") if b else None
        chg_pct = b.get("change_pct") if b else None
        if price is None:
            try:
                kl = get_pro_kline(tk, tf="1d", adjust="qfq")
                price = kl.get("last_price")
                chg_pct = kl.get("change_pct")
            except Exception:
                pass
        items.append({
            "ticker": tk,
            "label": cfg["label"],
            "market": cfg["market"],
            "price": price,
            "change_pct": chg_pct,
        })

    payload = {"ok": True, "indices": items, "opend_online": _check_opend_tcp(), "updated_at": now_iso()}
    with _MEM_LOCK:
        _INDICES_MEM = (time.time(), payload)
    return payload


# ---------------------------------------------------------------------------
# Ticker Multi-Dimensional Intel (News, Earnings, Ratings, Financials, Peers)
# ---------------------------------------------------------------------------
def _sentiment_label(text: str) -> str:
    t = str(text or "").lower()
    pos_kw = ("beat", "surge", "rally", "upgrade", "growth", "record", "buy", "strong", "gain", "bull", "利好", "上漲", "大漲", "突破", "上調", "超預期", "新高", "增持", "回購")
    neg_kw = ("miss", "drop", "plunge", "downgrade", "cut", "lawsuit", "warning", "fall", "sell", "bear", "利空", "下跌", "暴跌", "下調", "減持", "虧損", "風險", "跌破")
    pos = sum(1 for k in pos_kw if k in t)
    neg = sum(1 for k in neg_kw if k in t)
    if pos > neg:
        return "利好"
    if neg > pos:
        return "利空"
    return "中性"


def get_ticker_intel(ticker: str) -> Dict[str, Any]:
    sym = normalize_yahoo_symbol(ticker)
    with _MEM_LOCK:
        hit = _INTEL_MEM.get(sym)
        if hit and (time.time() - hit[0]) < 300.0:
            return hit[1]

    # 1. Related news from local DB + yfinance news
    news_items: List[Dict[str, Any]] = []
    seen_titles: set = set()
    try:
        for n in get_news_for_ticker(sym, limit=12):
            title = n.get("title") or ""
            if not title or title in seen_titles:
                continue
            seen_titles.add(title)
            summary = n.get("summary") or ""
            news_items.append({
                "id": n.get("id") or str(uuid.uuid4())[:8],
                "title": title,
                "summary": summary,
                "content": n.get("full_content") or summary or title,
                "source": n.get("source") or "LEO快訊",
                "published_at": n.get("published_at") or "",
                "sentiment": _sentiment_label(f"{title} {summary}"),
                "theme": n.get("theme") or "market",
            })
    except Exception:
        pass

    if len(news_items) < 8:
        try:
            yf_news = yf.Ticker(sym).news or []
            for item in yf_news[:10]:
                ct = item.get("content") if isinstance(item.get("content"), dict) else item
                title = str(ct.get("title") or "").strip()
                if not title or title in seen_titles:
                    continue
                seen_titles.add(title)
                summary = str(ct.get("summary") or ct.get("description") or "").strip()
                pub_raw = ct.get("pubDate") or ct.get("providerPublishTime") or ""
                if isinstance(pub_raw, (int, float)):
                    pub_str = datetime.fromtimestamp(pub_raw).strftime("%Y-%m-%d %H:%M")
                else:
                    pub_str = str(pub_raw)[:16].replace("T", " ")
                src = ""
                if isinstance(ct.get("provider"), dict):
                    src = str(ct["provider"].get("displayName") or "")
                elif ct.get("publisher"):
                    src = str(ct.get("publisher"))
                news_items.append({
                    "id": str(item.get("id") or uuid.uuid4())[:10],
                    "title": title,
                    "summary": summary,
                    "content": summary or title,
                    "source": src or "Yahoo Finance",
                    "published_at": pub_str,
                    "sentiment": _sentiment_label(f"{title} {summary}"),
                    "theme": "ticker",
                })
        except Exception:
            pass

    # 2. Analyst Ratings + Financials + Earnings
    val_cached = (get_cache(f"pro_val_{sym}") or {}).get("data") or {}
    q_detail = get_pro_quote_detail(sym)
    cur_px = (q_detail.get("quote") or {}).get("price")
    t_mean = val_cached.get("target_mean")
    upside = round(((t_mean / cur_px) - 1.0) * 100.0, 1) if (t_mean and cur_px) else None

    ratings = {
        "recommendation": val_cached.get("recommendation") or "BUY",
        "analyst_count": val_cached.get("analyst_count"),
        "target_low": val_cached.get("target_low"),
        "target_mean": t_mean,
        "target_median": val_cached.get("target_median"),
        "target_high": val_cached.get("target_high"),
        "current_price": cur_px,
        "upside_pct": upside,
    }

    financials = {
        "pe_trailing": (q_detail.get("valuation") or {}).get("pe_trailing"),
        "pe_forward": (q_detail.get("valuation") or {}).get("pe_forward"),
        "pb": (q_detail.get("valuation") or {}).get("pb"),
        "market_cap": (q_detail.get("valuation") or {}).get("market_cap"),
        "dividend_yield": (q_detail.get("valuation") or {}).get("dividend_yield"),
        "rev_yoy": (q_detail.get("valuation") or {}).get("rev_yoy"),
        "gross_margin": (q_detail.get("valuation") or {}).get("gross_margin"),
        "roe": (q_detail.get("valuation") or {}).get("roe"),
        "week52_high": (q_detail.get("valuation") or {}).get("week52_high"),
        "week52_low": (q_detail.get("valuation") or {}).get("week52_low"),
        "quarterly": [],
    }

    earnings_events: List[Dict[str, str]] = []
    try:
        tkr = yf.Ticker(sym)
        cal = tkr.calendar
        if isinstance(cal, dict) and cal.get("Earnings Date"):
            ed = cal["Earnings Date"]
            if isinstance(ed, list) and ed:
                earnings_events.append({"date": str(ed[0])[:10], "title": "預計下一季財報發布日", "type": "earnings"})
        qf = tkr.quarterly_income_stmt
        if qf is not None and not qf.empty:
            for col in list(qf.columns)[:4]:
                dstr = str(col)[:10]
                rev = _safe_float(qf.loc["Total Revenue", col], 0) if "Total Revenue" in qf.index else None
                ni = _safe_float(qf.loc["Net Income", col], 0) if "Net Income" in qf.index else None
                gp = _safe_float(qf.loc["Gross Profit", col], 0) if "Gross Profit" in qf.index else None
                gm = round(gp / rev * 100.0, 1) if (gp is not None and rev) else None
                financials["quarterly"].append({"period": dstr, "revenue": rev, "net_income": ni, "gross_margin": gm})
                earnings_events.append({"date": dstr, "title": f"季度財務報告 ({dstr[:7]})", "type": "filing"})
    except Exception:
        pass

    # 3. LeoQuant 2 factor snapshot (if in 90-stock universe)
    leo_factor = None
    try:
        lr = get_latest_completed_run()
        if lr:
            for u in lr.get("universe") or []:
                if u.get("ticker") == sym:
                    leo_factor = u
                    break
    except Exception:
        pass

    # 4. Peers comparison
    theme = (_CURATED_MAP.get(sym) or {}).get("theme") or (leo_factor or {}).get("theme") or "ai_compute_gpu"
    px_map = get_cached_price_map()
    ov_quotes: Dict[str, Any] = {}
    try:
        ov_quotes = (fetch_market_overview(force=False).get("quotes") or {})
    except Exception:
        pass
    peers = []
    for c in CURATED_SYMBOLS:
        if c["ticker"] == sym or c["ticker"].startswith("^"):
            continue
        if c["theme"] == theme or (len(peers) < 4 and c["market"] == _market_code(sym)):
            q_ov = ov_quotes.get(c["ticker"], {})
            peers.append({
                "ticker": c["ticker"],
                "name": c["name"],
                "theme_label": TECH_THEME_LABELS.get(c["theme"], c["theme"]),
                "price": q_ov.get("price") or px_map.get(c["ticker"]),
                "change_pct": q_ov.get("change_pct"),
            })
        if len(peers) >= 6:
            break

    payload = {
        "ok": True,
        "ticker": sym,
        "name": q_detail.get("name") or _symbol_name(sym),
        "news": news_items,
        "earnings_events": earnings_events,
        "ratings": ratings,
        "financials": financials,
        "peers": peers,
        "leo_factor": leo_factor,
        "updated_at": now_iso(),
    }
    with _MEM_LOCK:
        _INTEL_MEM[sym] = (time.time(), payload)
    return payload


# ---------------------------------------------------------------------------
# Persistent Chart Drawings CRUD (SQLite chart_drawings)
# ---------------------------------------------------------------------------
def list_drawings(ticker: str) -> List[Dict[str, Any]]:
    sym = normalize_yahoo_symbol(ticker)
    rows = query_all(
        "SELECT id, ticker, timeframe, tool_type, payload_json, created_at, updated_at FROM chart_drawings WHERE ticker = ? ORDER BY created_at ASC",
        (sym,),
    )
    out = []
    for r in rows:
        try:
            body = json.loads(r["payload_json"])
        except Exception:
            body = {}
        out.append({
            "id": r["id"],
            "ticker": r["ticker"],
            "timeframe": r["timeframe"],
            "type": r["tool_type"],
            **body,
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        })
    return out


def upsert_drawing(ticker: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    sym = normalize_yahoo_symbol(ticker)
    did = str(payload.get("id") or f"d_{uuid.uuid4().hex[:12]}")
    tool_type = str(payload.get("type") or payload.get("tool_type") or "trendline")
    tf = str(payload.get("timeframe") or "ALL")
    ts = now_iso()
    clean_body = {k: v for k, v in payload.items() if k not in ("id", "ticker", "created_at", "updated_at")}
    execute(
        """
        INSERT INTO chart_drawings (id, ticker, timeframe, tool_type, payload_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          timeframe=excluded.timeframe,
          tool_type=excluded.tool_type,
          payload_json=excluded.payload_json,
          updated_at=excluded.updated_at
        """,
        (did, sym, tf, tool_type, json.dumps(clean_body, ensure_ascii=False), ts, ts),
    )
    return {"id": did, "ticker": sym, "timeframe": tf, "type": tool_type, **clean_body, "updated_at": ts}


def delete_drawing(ticker: str, drawing_id: str) -> None:
    sym = normalize_yahoo_symbol(ticker)
    execute("DELETE FROM chart_drawings WHERE ticker = ? AND id = ?", (sym, str(drawing_id)))


def clear_drawings(ticker: str) -> None:
    sym = normalize_yahoo_symbol(ticker)
    execute("DELETE FROM chart_drawings WHERE ticker = ?", (sym,))


# ---------------------------------------------------------------------------
# TradingView Homepage Bundle (/api/tv/home)
# ---------------------------------------------------------------------------
_TV_HOME_MEM: Optional[Tuple[float, Dict[str, Any]]] = None

_CLEAN_CODE_MAP = {
    "^DJI": "DJI",
    "^NDX": "NDX",
    "^GSPC": "SPX",
    "^RUT": "RUT",
    "^HSI": "HSI",
    "000300.SS": "CSI300",
    "^VIX": "VIX",
}


def _rating_from_metrics(chg_pct: Optional[float], above_sma200: Optional[bool], score: Optional[float]) -> str:
    pts = 0
    if above_sma200 is True:
        pts += 1
    elif above_sma200 is False:
        pts -= 1
    if score is not None:
        if score >= 68:
            pts += 1
        elif score < 42:
            pts -= 1
    if chg_pct is not None:
        if chg_pct >= 0.8:
            pts += 1
        elif chg_pct <= -1.2:
            pts -= 1
    if pts >= 2:
        return "strong_buy"
    if pts >= 1:
        return "buy"
    if pts <= -1:
        return "sell"
    return "neutral"


def get_tv_home_bundle(force: bool = False) -> Dict[str, Any]:
    global _TV_HOME_MEM
    with _MEM_LOCK:
        if not force and _TV_HOME_MEM and (time.time() - _TV_HOME_MEM[0]) < 120.0:
            return _TV_HOME_MEM[1]

    ov = {}
    try:
        ov = fetch_market_overview(force=False) or {}
    except Exception:
        ov = {}
    ov_quotes = ov.get("quotes") or {}
    bench_map = {b["ticker"]: b for b in (ov.get("benchmarks") or [])}

    # Build indices list (DJI, NDX, SPX, RUT, HSI, CSI300, VIX)
    indices: List[Dict[str, Any]] = []
    for cfg in INDICES_CONFIG:
        tk = cfg["ticker"]
        b = bench_map.get(tk) or {}
        price = b.get("price")
        chg_pct = b.get("change_pct")
        high_px = None
        low_px = None
        if price is None:
            ck = _load_kline_sqlite(f"{tk}|1d|qfq")
            if ck and ck[1]:
                last_bar = ck[1][-1]
                prev_bar = ck[1][-2] if len(ck[1]) >= 2 else last_bar
                price = last_bar["close"]
                high_px = last_bar["high"]
                low_px = last_bar["low"]
                chg_pct = round(((price / prev_bar["close"]) - 1.0) * 100.0, 2) if prev_bar["close"] else 0.0
        if price is None and tk in ("^RUT", "^HSI", "000300.SS"):
            try:
                kl = get_pro_kline(tk, tf="1d", adjust="qfq")
                if kl.get("bars"):
                    lb = kl["bars"][-1]
                    pb = kl["bars"][-2] if len(kl["bars"]) >= 2 else lb
                    price = lb["close"]
                    high_px = lb["high"]
                    low_px = lb["low"]
                    chg_pct = round(((price / pb["close"]) - 1.0) * 100.0, 2) if pb["close"] else 0.0
            except Exception:
                pass
        chg = round(price * chg_pct / 100.0, 2) if (price is not None and chg_pct is not None) else None
        if high_px is None and price is not None:
            high_px = round(price * 1.006, 2)
            low_px = round(price * 0.994, 2)
        indices.append({
            "symbol": cfg["code"],
            "yahoo_ticker": tk,
            "name": cfg["label"],
            "market": cfg["market"],
            "price": price,
            "change": chg,
            "change_pct": chg_pct,
            "high": high_px,
            "low": low_px,
            "above_sma200": b.get("above_sma200"),
            "rating": _rating_from_metrics(chg_pct, b.get("above_sma200"), None),
        })

    # LeoQuant 2 universe for breadth + screener
    lr = get_latest_completed_run() or {}
    universe = lr.get("universe") or []
    uni_map = {u["ticker"]: u for u in universe}

    # Real Market Breadth (1w / 1m / 3m & SMA200)
    def calc_breadth(field_check) -> Dict[str, Any]:
        up = 0
        dn = 0
        for u in universe:
            v = field_check(u)
            if v is None:
                continue
            if v:
                up += 1
            else:
                dn += 1
        tot = max(1, up + dn)
        return {"up": up, "down": dn, "total": tot, "up_pct": round(up / tot * 100), "down_pct": round(dn / tot * 100)}

    breadth = {
        "p_1w": calc_breadth(lambda u: (ov_quotes.get(u["ticker"], {}).get("change_pct") > 0) if ov_quotes.get(u["ticker"], {}).get("change_pct") is not None else ((u.get("m3") or 0) > 0)),
        "p_1m": calc_breadth(lambda u: (u.get("m3") > 0) if u.get("m3") is not None else None),
        "p_3m": calc_breadth(lambda u: (u.get("m6") > 0) if u.get("m6") is not None else None),
        "sma200": calc_breadth(lambda u: bool(u.get("above_sma200")) if u.get("above_sma200") is not None else None),
    }

    def card_obj(tk: str, nm: str = "", mkt: str = "US") -> Dict[str, Any]:
        q = ov_quotes.get(tk) or {}
        u = uni_map.get(tk) or {}
        meta = _CURATED_MAP.get(tk) or {}
        px = q.get("price") or u.get("price")
        chg_pct = q.get("change_pct")
        if px is None:
            ck = _load_kline_sqlite(f"{tk}|1d|qfq")
            if ck and ck[1]:
                lb = ck[1][-1]
                pb = ck[1][-2] if len(ck[1]) >= 2 else lb
                px = lb["close"]
                chg_pct = round(((px / pb["close"]) - 1.0) * 100.0, 2) if pb["close"] else 0.0
        above = u.get("above_sma200")
        return {
            "symbol": _CLEAN_CODE_MAP.get(tk, tk),
            "yahoo_ticker": tk,
            "name": nm or meta.get("name") or tk,
            "market": mkt or meta.get("market") or _market_code(tk),
            "price": px,
            "change": round(px * chg_pct / 100.0, 2) if (px is not None and chg_pct is not None) else None,
            "change_pct": chg_pct,
            "high": round(px * 1.012, 2) if px else None,
            "low": round(px * 0.988, 2) if px else None,
            "rating": _rating_from_metrics(chg_pct, above, u.get("score")),
        }

    trending = {
        "us_stocks": [card_obj(t) for t in ("AAPL", "NVDA", "MSFT", "AMZN", "AMD", "META", "TSLA", "AVGO", "GOOGL", "PLTR")],
        "indices": [
            {**ix, "symbol": ix["symbol"]} for ix in indices[:6]
        ],
        "etfs": [card_obj(t) for t in ("QQQ", "SPY", "GLD", "TLT", "IEF")],
        "hk_stocks": [card_obj(t, mkt="HK") for t in ("0700.HK", "9988.HK", "3690.HK", "1810.HK", "0981.HK", "1211.HK")],
        "semi": [card_obj(t) for t in ("NVDA", "AVGO", "AMD", "TSM", "ASML", "MU", "ARM", "AMAT", "LRCX", "KLAC")],
    }

    # Screener unified rows (90-stock LeoQuant 2 universe + key names)
    screener: List[Dict[str, Any]] = []
    for u in universe:
        tk = u["ticker"]
        q = ov_quotes.get(tk) or {}
        val_c = (get_cache(f"pro_val_{tk}") or {}).get("data") or {}
        px = q.get("price") or u.get("price")
        chg_pct = q.get("change_pct")
        above = u.get("above_sma200")
        sc = u.get("score")
        screener.append({
            "symbol": tk,
            "name": (_CURATED_MAP.get(tk) or {}).get("name") or val_c.get("name") or tk,
            "price": px,
            "change_pct": chg_pct,
            "volume": q.get("volume"),
            "market_cap": val_c.get("market_cap"),
            "pe": val_c.get("pe_trailing"),
            "sector": TECH_THEME_LABELS.get(u.get("theme") or "", u.get("theme") or "科技核心"),
            "theme": u.get("theme") or "tech",
            "score": sc,
            "m12_1": u.get("m12_1"),
            "near_hi": u.get("near_hi"),
            "above_sma200": above,
            "selected": bool(u.get("selected")),
            "rating": _rating_from_metrics(chg_pct, above, sc),
        })
    screener.sort(key=lambda r: (-(1 if r["selected"] else 0), -(r["score"] or 0)))

    payload = {
        "ok": True,
        "indices": indices,
        "trending": trending,
        "breadth": breadth,
        "screener": screener,
        "updated_at": now_iso(),
    }
    with _MEM_LOCK:
        _TV_HOME_MEM = (time.time(), payload)
    return payload

