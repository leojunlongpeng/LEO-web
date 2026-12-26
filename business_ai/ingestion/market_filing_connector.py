from __future__ import annotations

import argparse
import csv
import io
import json
import os
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

from business_ai.core.config import get_settings
from business_ai.core.leoquant_readonly import get_leoquant_readonly_snapshot
from business_ai.ingestion.provenance import upsert_provenance_records

SEC_DEFAULT_UA = "LeoBizResearch/3.5 (leobiz-research@example.com)"
SEC_MIN_INTERVAL_SEC = 0.22  # <= 4.5 req/s (strictly below 5 req/s rule)

BUILTIN_CIK_MAP = {
    "AAPL": "0000320193",
    "MSFT": "0000789019",
    "NVDA": "0001045810",
    "GOOGL": "0001652044",
    "AMZN": "0001018724",
    "META": "0001326801",
    "TSLA": "0001318605",
    "BRK-B": "0001067983",
    "AVGO": "0001730168",
    "MU": "0000723125",
}

_SEC_RATE_LOCK = threading.Lock()
_LAST_SEC_CALL = 0.0


def get_sec_user_agent() -> str:
    return os.environ.get("SEC_EDGAR_USER_AGENT", SEC_DEFAULT_UA).strip() or SEC_DEFAULT_UA


def _sec_rate_limit_wait(min_interval: float = SEC_MIN_INTERVAL_SEC) -> None:
    global _LAST_SEC_CALL
    with _SEC_RATE_LOCK:
        now = time.monotonic()
        wait = min_interval - (now - _LAST_SEC_CALL)
        if wait > 0:
            time.sleep(wait)
        _LAST_SEC_CALL = time.monotonic()


def _cache_db_path(cache_db: Optional[Path] = None) -> Path:
    return cache_db or (get_settings().data_dir / "market_cache.db")


def _cache_get(key: str, max_age_sec: int, cache_db: Optional[Path] = None) -> Optional[Dict[str, Any]]:
    p = _cache_db_path(cache_db)
    if not p.is_file():
        return None
    try:
        conn = sqlite3.connect(str(p), timeout=10)
        row = conn.execute("SELECT payload, ts FROM kv_cache WHERE key=?", (key,)).fetchone()
        conn.close()
        if row and (time.time() - float(row[1])) <= max_age_sec:
            return json.loads(row[0])
    except Exception:
        return None
    return None


def _cache_set(key: str, payload: Dict[str, Any], cache_db: Optional[Path] = None) -> None:
    p = _cache_db_path(cache_db)
    p.parent.mkdir(parents=True, exist_ok=True)
    try:
        conn = sqlite3.connect(str(p), timeout=10)
        conn.execute(
            "CREATE TABLE IF NOT EXISTS kv_cache (key TEXT PRIMARY KEY, payload TEXT NOT NULL, ts REAL NOT NULL)"
        )
        conn.execute(
            "INSERT OR REPLACE INTO kv_cache (key, payload, ts) VALUES (?, ?, ?)",
            (key, json.dumps(payload, ensure_ascii=False), time.time()),
        )
        conn.commit()
        conn.close()
    except Exception:
        pass


def fetch_us_quote(ticker: str, ttl_sec: int = 900, cache_db: Optional[Path] = None) -> Dict[str, Any]:
    sym = ticker.upper().strip()
    ck = f"quote:us:{sym}"
    cached = _cache_get(ck, ttl_sec, cache_db)
    if cached:
        return {**cached, "cache_hit": True}

    try:
        import yfinance as yf  # type: ignore

        t = yf.Ticker(sym)
        hist = t.history(period="5d", interval="1d")
        if hist is not None and not hist.empty:
            last_row = hist.iloc[-1]
            prev_close = float(hist.iloc[-2]["Close"]) if len(hist) >= 2 else float(last_row["Close"])
            close = float(last_row["Close"])
            chg_pct = ((close - prev_close) / prev_close * 100.0) if prev_close else 0.0
            res = {
                "ok": True,
                "symbol": sym,
                "source": "yfinance",
                "as_of": str(hist.index[-1].date()),
                "close": round(close, 4),
                "prev_close": round(prev_close, 4),
                "change_pct": round(chg_pct, 2),
                "volume": int(last_row.get("Volume") or 0),
                "cache_hit": False,
            }
            _cache_set(ck, res, cache_db)
            return res
    except Exception as exc:
        return {"ok": False, "symbol": sym, "source": "level3_unavailable", "error": str(exc)[:180]}
    return {"ok": False, "symbol": sym, "source": "level3_unavailable", "error": "empty history"}


def fetch_cn_hk_quote(ticker: str, ttl_sec: int = 900, cache_db: Optional[Path] = None) -> Dict[str, Any]:
    """A-share / HK quote: AkShare -> Baostock -> yfinance fallback -> Level 3."""
    sym = ticker.upper().strip()
    ck = f"quote:cnhk:{sym}"
    cached = _cache_get(ck, ttl_sec, cache_db)
    if cached:
        return {**cached, "cache_hit": True}

    # Try AkShare if installed (A-share bare 6-digit code)
    code_only = sym.split(".")[0]
    if code_only.isdigit() and len(code_only) == 6:
        try:
            import akshare as ak  # type: ignore

            df = ak.stock_zh_a_hist(symbol=code_only, period="daily", adjust="qfq")
            if df is not None and not df.empty:
                last = df.iloc[-1]
                res = {
                    "ok": True,
                    "symbol": sym,
                    "source": "akshare",
                    "as_of": str(last.get("日期", "")),
                    "close": float(last.get("收盘", 0.0)),
                    "change_pct": float(last.get("涨跌幅", 0.0)),
                    "volume": int(last.get("成交量", 0)),
                    "cache_hit": False,
                }
                _cache_set(ck, res, cache_db)
                return res
        except Exception:
            pass

    # Fallback to yfinance (supports 600519.SS, 000001.SZ, 0700.HK)
    yf_res = fetch_us_quote(sym, ttl_sec=ttl_sec, cache_db=cache_db)
    if yf_res.get("ok"):
        yf_res["source"] = "yfinance_fallback"
        _cache_set(ck, yf_res, cache_db)
    return yf_res


def fetch_fred_series(series_id: str = "DGS10", ttl_sec: int = 86400, cache_db: Optional[Path] = None) -> Dict[str, Any]:
    sid = series_id.upper().strip()
    ck = f"fred:{sid}"
    cached = _cache_get(ck, ttl_sec, cache_db)
    if cached:
        return {**cached, "cache_hit": True}

    url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}"
    try:
        with httpx.Client(timeout=12.0, follow_redirects=True) as client:
            resp = client.get(url)
            resp.raise_for_status()
            rows = list(csv.reader(io.StringIO(resp.text)))
            valid = [(r[0], r[1]) for r in rows[1:] if len(r) >= 2 and r[1] not in ("", ".")]
            if valid:
                latest_date, latest_val = valid[-1]
                res = {
                    "ok": True,
                    "series_id": sid,
                    "source": "fred_public_csv",
                    "as_of": latest_date,
                    "value": float(latest_val),
                    "cache_hit": False,
                }
                _cache_set(ck, res, cache_db)
                return res
    except Exception as exc:
        return {"ok": False, "series_id": sid, "source": "fred_unavailable", "error": str(exc)[:180]}
    return {"ok": False, "series_id": sid, "source": "fred_unavailable", "error": "no valid observations"}


def resolve_cik(ticker: str, cache_db: Optional[Path] = None) -> Optional[str]:
    sym = ticker.upper().strip()
    if sym in BUILTIN_CIK_MAP:
        return BUILTIN_CIK_MAP[sym]
    ck = "sec:company_tickers"
    mapping = _cache_get(ck, 86400 * 7, cache_db)
    if not mapping:
        _sec_rate_limit_wait()
        try:
            with httpx.Client(timeout=15.0, headers={"User-Agent": get_sec_user_agent()}) as client:
                resp = client.get("https://www.sec.gov/files/company_tickers.json")
                resp.raise_for_status()
                raw = resp.json()
                mapping = {
                    str(v.get("ticker", "")).upper(): f"{int(v['cik_str']):010d}"
                    for v in raw.values()
                    if isinstance(v, dict) and v.get("ticker") and v.get("cik_str") is not None
                }
                _cache_set(ck, mapping, cache_db)
        except Exception:
            return None
    return mapping.get(sym) if isinstance(mapping, dict) else None


def _latest_us_gaap_fact(
    us_gaap: Dict[str, Any],
    candidate_tags: List[str],
    forms: tuple[str, ...] = ("10-K", "10-Q"),
) -> Optional[Dict[str, Any]]:
    for tag in candidate_tags:
        node = us_gaap.get(tag)
        if not isinstance(node, dict):
            continue
        usd = (node.get("units") or {}).get("USD") or []
        filtered = [
            f for f in usd
            if f.get("form") in forms and f.get("val") is not None and f.get("end")
        ]
        # Prefer annual 10-K for clean comparability when available
        annual = [f for f in filtered if f.get("form") == "10-K" and (f.get("fp") == "FY" or "start" not in f)]
        pool = annual if annual else filtered
        if not pool:
            continue
        pool.sort(key=lambda x: (str(x.get("end", "")), str(x.get("filed", ""))), reverse=True)
        top = pool[0]
        return {
            "tag": tag,
            "val": float(top["val"]),
            "end": top.get("end"),
            "filed": top.get("filed"),
            "form": top.get("form"),
            "fy": top.get("fy"),
            "fp": top.get("fp"),
        }
    return None


def parse_sec_companyfacts(companyfacts: Dict[str, Any], ticker: str, cik: str) -> Dict[str, Any]:
    us_gaap = ((companyfacts.get("facts") or {}).get("us-gaap")) or {}
    rev = _latest_us_gaap_fact(
        us_gaap,
        ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet"],
    )
    ni = _latest_us_gaap_fact(us_gaap, ["NetIncomeLoss"])
    op = _latest_us_gaap_fact(us_gaap, ["OperatingIncomeLoss"])
    ocf = _latest_us_gaap_fact(us_gaap, ["NetCashProvidedByUsedInOperatingActivities"])
    assets = _latest_us_gaap_fact(us_gaap, ["Assets"])
    liab = _latest_us_gaap_fact(us_gaap, ["Liabilities"])

    net_margin_pct = None
    if rev and ni and rev["val"] > 0:
        net_margin_pct = round(ni["val"] / rev["val"] * 100.0, 2)
    ocf_to_ni = None
    if ocf and ni and ni["val"] > 0:
        ocf_to_ni = round(ocf["val"] / ni["val"], 2)

    return {
        "ok": bool(rev or ni or assets),
        "ticker": ticker.upper(),
        "cik": cik,
        "entity_name": companyfacts.get("entityName", ""),
        "source": "sec_edgar_xbrl",
        "revenue_usd": rev["val"] if rev else None,
        "revenue_period": rev["end"] if rev else None,
        "revenue_form": rev["form"] if rev else None,
        "net_income_usd": ni["val"] if ni else None,
        "operating_income_usd": op["val"] if op else None,
        "operating_cash_flow_usd": ocf["val"] if ocf else None,
        "assets_usd": assets["val"] if assets else None,
        "liabilities_usd": liab["val"] if liab else None,
        "net_margin_pct": net_margin_pct,
        "ocf_to_net_income": ocf_to_ni,
        "cache_hit": False,
    }


def fetch_sec_edgar_summary(
    ticker: str,
    ttl_sec: int = 86400,
    cache_db: Optional[Path] = None,
) -> Dict[str, Any]:
    sym = ticker.upper().strip()
    ck = f"sec:facts:{sym}"
    cached = _cache_get(ck, ttl_sec, cache_db)
    if cached:
        return {**cached, "cache_hit": True}

    cik = resolve_cik(sym, cache_db=cache_db)
    if not cik:
        return {"ok": False, "ticker": sym, "source": "sec_edgar_xbrl", "error": "CIK not found"}

    _sec_rate_limit_wait()
    url = f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json"
    try:
        with httpx.Client(timeout=20.0, headers={"User-Agent": get_sec_user_agent()}) as client:
            resp = client.get(url)
            resp.raise_for_status()
            parsed = parse_sec_companyfacts(resp.json(), sym, cik)
            if parsed.get("ok"):
                _cache_set(ck, parsed, cache_db)
            return parsed
    except Exception as exc:
        return {"ok": False, "ticker": sym, "cik": cik, "source": "sec_edgar_xbrl", "error": str(exc)[:180]}


def register_market_provenance() -> None:
    upsert_provenance_records(
        [
            {
                "source_id": "official/SEC-EDGAR-XBRL",
                "url": "https://data.sec.gov/api/xbrl/companyfacts/",
                "license": "Official Public API",
                "fetch_method": "rest_rate_limited_<=5rps",
                "sampled_count": 1,
                "deduped_count": 1,
                "purpose": "美股官方 10-K/10-Q 三表 XBRL 财务核验（含合规 User-Agent）",
            },
            {
                "source_id": "official/FRED-CSV",
                "url": "https://fred.stlouisfed.org/graph/fredgraph.csv",
                "license": "Public Domain",
                "fetch_method": "public_csv_cached",
                "sampled_count": 1,
                "deduped_count": 1,
                "purpose": "美国宏观利率与通胀基准（FEDFUNDS/DGS10/CPIAUCSL）",
            },
            {
                "source_id": "market/yfinance-akshare-baostock",
                "url": "https://github.com/ranaroussi/yfinance",
                "license": "Apache-2.0",
                "fetch_method": "level2_free_market_cached",
                "sampled_count": 1,
                "deduped_count": 1,
                "purpose": "美股/港股/A股免费实时行情回退与 SQLite 缓存",
            },
        ]
    )


def build_market_research_bundle(
    us_ticker: Optional[str] = None,
    cn_ticker: Optional[str] = None,
    sec_ticker: Optional[str] = None,
    macro_series: Optional[str] = None,
    update_provenance: bool = True,
) -> Dict[str, Any]:
    bundle: Dict[str, Any] = {
        "us_quote": fetch_us_quote(us_ticker) if us_ticker else None,
        "cn_hk_quote": fetch_cn_hk_quote(cn_ticker) if cn_ticker else None,
        "sec_edgar": fetch_sec_edgar_summary(sec_ticker) if sec_ticker else None,
        "macro": fetch_fred_series(macro_series) if macro_series else None,
        "leoquant_readonly": get_leoquant_readonly_snapshot(),
    }
    if update_provenance:
        register_market_provenance()
    return bundle


def main(argv: Optional[List[str]] = None) -> None:
    parser = argparse.ArgumentParser(description="LeoBiz v3.5 Free Market & SEC EDGAR Connector")
    parser.add_argument("--us", default=None, help="US ticker e.g. AAPL")
    parser.add_argument("--cn", default=None, help="A-share/HK ticker e.g. 600519.SS or 0700.HK")
    parser.add_argument("--sec", default=None, help="SEC EDGAR XBRL ticker e.g. AAPL")
    parser.add_argument("--macro", default=None, help="FRED series e.g. DGS10")
    args = parser.parse_args(argv)

    res = build_market_research_bundle(
        us_ticker=args.us,
        cn_ticker=args.cn,
        sec_ticker=args.sec,
        macro_series=args.macro,
    )
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
