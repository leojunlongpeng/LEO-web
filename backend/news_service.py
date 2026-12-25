from __future__ import annotations

import hashlib
import html
import json
import re
import threading
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Dict, List, Optional, Tuple

import requests

from backend.config import CN_TICKER_ALIASES, NEWS_MARKET_LABELS, NEWS_THEME_LABELS
from backend.db import execute, executemany, get_cache, now_iso, query_all, query_one, set_cache
from backend.leoquant_adapter import get_universe_info

_REFRESH_LOCK = threading.Lock()
_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "application/json, text/xml, application/xml, */*",
}

_THEME_KEYWORDS = {
    "macro": [
        "fed", "fomc", "powell", "cpi", "pce", "inflation", "gdp", "jobs", "payroll",
        "tariff", "treasury", "rate cut", "rate hike", "interest rate", "ecb", "boj", "pboc",
        "美聯儲", "美联储", "聯儲", "联储", "息口", "減息", "减息", "加息", "通脹", "通胀",
        "CPI", "PCE", "非農", "非农", "關稅", "关税", "國債收益率", "国债收益率", "央行",
        "宏觀", "宏观", "貿易", "贸易", "經濟", "经济", "匯率", "汇率", "美元指數", "美元指数",
        "法案", "政策", "監管", "监管", "外交部", "商務部", "商务部",
    ],
    "ai_tech": [
        "ai", "artificial intelligence", "gpu", "nvidia", "chip", "semiconductor", "foundry",
        "cloud", "saas", "cybersecurity", "openai", "llm", "data center", "hbm", "dram",
        "software", "apple", "microsoft", "google", "meta", "amazon", "broadcom", "amd",
        "人工智能", "AI", "算力", "芯片", "晶片", "半導體", "半导体", "GPU", "大模型",
        "雲端", "云端", "數據中心", "数据中心", "軟件", "软件", "科技", "英偉達", "英伟达",
        "博通", "微軟", "微软", "蘋果", "苹果", "網絡安全", "网络安全", "台積電", "台积电",
        "光模塊", "光模块", "存儲", "存储", "機器人", "机器人",
    ],
    "earnings": [
        "earnings", "revenue", "guidance", "eps", "quarter", "q1", "q2", "q3", "q4",
        "beat", "miss", "upgrade", "downgrade", "price target", "buyback", "dividend",
        "surge", "plunge", "rally", "drop", "ipo", "acquisition", "merger",
        "財報", "财报", "業績", "业绩", "營收", "营收", "利潤", "利润", "淨利", "净利",
        "指引", "回購", "回购", "派息", "分紅", "分红", "收購", "收购", "併購", "并购",
        "漲超", "涨超", "跌超", "盤後", "盘后", "盤前", "盘前", "目標價", "目标价",
        "評級", "评级", "上調", "上调", "下調", "下调", "IPO", "復產", "复产", "異動", "异动",
    ],
    "commodities": [
        "gold", "silver", "oil", "crude", "brent", "wti", "opec", "bond", "yield",
        "treasury", "copper", "commodity", "gas", "energy", "uranium", "gld", "tlt", "ief",
        "黃金", "黄金", "金價", "金价", "白銀", "白银", "原油", "油價", "油價", "油价",
        "大宗商品", "美債", "美债", "國債", "国债", "債息", "债息", "銅", "铜", "天然氣", "天然气",
        "能源", "期貨", "期货", "避險", "避险",
    ],
    "sentiment": [
        "rally", "selloff", "bull", "bear", "vix", "volatility", "rotation", "fund flow",
        "etf", "nasdaq", "s&p", "dow", "wall street", "sentiment", "hedge fund", "retail",
        "牛市", "熊市", "情緒", "情绪", "恐慌", "波動", "波动", "主線", "主线", "資金", "资金",
        "外資", "外资", "美股", "納指", "纳指", "標普", "标普", "道指", "港股", "A股", "反彈", "反弹",
        "回調", "回调", "跳水", "新高", "創高", "创高", "ETF", "風險偏好", "风险偏好",
    ],
}

_STOP_TICKERS = {
    "AI", "IT", "US", "UK", "EU", "CN", "HK", "IP", "ID", "TV", "PC", "EV", "ON", "AN",
    "AT", "BE", "BY", "DO", "GO", "IF", "IN", "IS", "NO", "OF", "OR", "SO", "TO", "UP",
    "ALL", "NOW", "NEW", "BIG", "TOP", "LOW", "KEY", "ONE", "TWO", "OUT", "DAY", "FED",
    "GDP", "CPI", "PCE", "EPS", "IPO", "ETF", "SEC", "CEO", "CFO", "CTO", "USD", "EUR",
    "JPY", "CNY", "HKD", "OIL", "WTI", "YOY", "QOQ", "MOM", "AMP", "NET", "APP", "RUN",
    "FOR", "AND", "THE", "ARE", "HAS", "NOT", "BUT", "CAN", "MAY", "SEE", "HIT", "SET",
    "BUY", "PUT", "CALL", "DOW", "SPX", "NDX", "VIX", "NYSE", "PE", "PB", "PS", "ROE",
    "ROA", "ROIC", "SMA", "RSI", "MACD", "FIP", "DRAM", "HBM", "GPU", "CPU", "LLM", "API",
}


def _strip_html(text: str) -> str:
    if not text:
        return ""
    s = re.sub(r"<[^>]+>", " ", text)
    s = html.unescape(s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _make_id(source: str, title: str, url: str) -> str:
    raw = f"{source}|{title[:80]}|{url[:120]}"
    return hashlib.sha1(raw.encode("utf-8", errors="ignore")).hexdigest()[:20]


def _classify_theme(title: str, summary: str) -> Tuple[str, int]:
    blob = f"{title} {summary}"
    blob_low = blob.lower()
    scores: Dict[str, int] = {}
    for theme, kw_list in _THEME_KEYWORDS.items():
        sc = 0
        for kw in kw_list:
            if kw.isascii():
                if len(kw) <= 3:
                    if re.search(rf"\b{re.escape(kw.lower())}\b", blob_low):
                        sc += 2
                elif kw.lower() in blob_low:
                    sc += 2
            else:
                if kw in blob:
                    sc += 2
        scores[theme] = sc

    best_theme = "sentiment"
    best_sc = 0
    for theme in ["ai_tech", "macro", "earnings", "commodities", "sentiment"]:
        if scores.get(theme, 0) > best_sc:
            best_sc = scores[theme]
            best_theme = theme

    # 計算重要度 1~5（供 Top 5 晨報排序）
    imp = 1
    if best_sc >= 6:
        imp += 2
    elif best_sc >= 2:
        imp += 1
    high_impact_words = [
        "美聯儲", "美联储", "fed", "fomc", "powell", "cpi", "pce", "非農", "非农",
        "關稅", "关税", "nvidia", "英偉達", "英伟达", "芯片", "晶片", "財報", "财报",
        "earnings", "guidance", "降息", "減息", "减息", "加息", "break", "record", "新高",
        "crash", "surge", "plunge", "暴跌", "大漲", "大涨", "歷史", "历史", "rate cut",
        "chip", "tariff", "qqq", "nasdaq", "s&p", "標普", "标普", "納指", "纳指",
    ]
    if any(w in blob_low or w in blob for w in high_impact_words):
        imp += 1
    return best_theme, min(5, imp)


def _extract_tickers(text: str, universe_set: set) -> List[str]:
    found: List[str] = []
    seen = set()
    # 1) 中文別名
    for alias, sym in CN_TICKER_ALIASES.items():
        if alias in text and sym not in seen:
            found.append(sym)
            seen.add(sym)
    # 2) $AAPL 或括號代碼
    for m in re.findall(r"\$([A-Z]{1,5})\b", text):
        if m in universe_set and m not in seen:
            found.append(m)
            seen.add(m)
    # 3) 港股 / 韓股代碼
    for m in re.findall(r"\b(\d{4}\.HK|\d{6}\.KS)\b", text.upper()):
        if m not in seen:
            found.append(m)
            seen.add(m)
    # 4) 英文全大寫獨立 ticker（僅限科技核心池及核心 ETF，減少誤報）
    safe_pool = universe_set | {"QQQ", "SPY", "GLD", "TLT", "IEF", "NVDA", "TSLA", "AAPL", "MSFT", "GOOGL", "AMZN", "META", "TSM", "ASML", "MU", "AMD", "AVGO", "EWY"}
    for m in re.findall(r"\b([A-Z]{2,5})\b", text):
        if m in _STOP_TICKERS:
            continue
        if m in safe_pool and m not in seen:
            found.append(m)
            seen.add(m)
    return found[:6]


def _infer_market(title: str, summary: str, default_market: str = "us_semi") -> str:
    if default_market in {"hk", "kr", "cn_a"}:
        return default_market
    blob = f"{title} {summary}"
    blob_low = blob.lower()
    if any(k in blob or k in blob_low for k in ["sk海力士", "海力士", "hynix", "三星電子", "samsung", "kospi", "韓股", "韩股", "korea"]):
        return "kr"
    if any(k in blob or k in blob_low for k in ["恒指", "恆指", "港股", "港交所", "0700.hk", "9988.hk", "hang seng"]):
        return "hk"
    if any(k in blob for k in ["A股", "上證", "上证", "滬深", "沪深", "深成指", "創業板", "创业板", "北向"]):
        return "cn_a"
    if default_market == "global":
        if any(k in blob or k in blob_low for k in ["nvidia", "英偉達", "英伟达", "半導體", "半导体", "semiconductor", "tsmc", "台積電", "台积电", "asml", "芯片", "晶片", "hbm"]):
            return "us_semi"
    return default_market


def _format_ts_from_epoch(ts: Any) -> str:
    try:
        dt = datetime.fromtimestamp(float(ts))
        return dt.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return now_iso()


def _format_rss_date(date_str: str) -> str:
    if not date_str:
        return now_iso()
    try:
        dt = parsedate_to_datetime(date_str)
        if dt.tzinfo is not None:
            dt = dt.astimezone().replace(tzinfo=None)
        return dt.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return now_iso()


def _fetch_wscn(channel: str, source_label: str, universe_set: set, market: str = "us_semi", limit: int = 18) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    url = f"https://api-one-wscn.awtmt.com/apiv1/content/lives?channel={channel}&client=pc&limit={limit}"
    items: List[Dict[str, Any]] = []
    try:
        r = requests.get(url, headers=_HEADERS, timeout=6)
        r.raise_for_status()
        payload = r.json()
        raw_items = (payload.get("data") or {}).get("items") or []
        for x in raw_items:
            content = _strip_html(x.get("content_text") or x.get("content") or "")
            title = _strip_html(x.get("title") or "")
            if not title:
                title = content[:42] + ("…" if len(content) > 42 else "")
            if not title:
                continue
            summary = content[:220] + ("…" if len(content) > 220 else "")
            link = x.get("uri") or ""
            if link and not link.startswith("http"):
                link = f"https://wallstreetcn.com{link}"
            pub = _format_ts_from_epoch(x.get("display_time"))
            theme, imp = _classify_theme(title, summary)
            if int(x.get("score") or 1) >= 2:
                imp = min(5, imp + 1)
            tickers = _extract_tickers(f"{title} {summary}", universe_set)
            mkt = _infer_market(title, summary, market)
            items.append(
                {
                    "id": _make_id(source_label, title, link or str(x.get("id", ""))),
                    "title": title,
                    "summary": summary,
                    "url": link,
                    "source": source_label,
                    "language": "zh",
                    "theme": theme,
                    "market": mkt,
                    "importance": imp,
                    "tickers": tickers,
                    "published_at": pub,
                }
            )
        return items, {"source": source_label, "ok": True, "count": len(items), "market": market}
    except Exception as exc:
        return [], {"source": source_label, "ok": False, "count": 0, "market": market, "error": str(exc)[:120]}


def _fetch_eastmoney(fast_col: str, source_label: str, universe_set: set, market: str = "us_semi", limit: int = 16) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    url = (
        f"https://np-listapi.eastmoney.com/comm/web/getFastNewsList"
        f"?client=web&biz=web_724&fastColumn={fast_col}&sortEnd=&pageSize={limit}&req_trace=1"
    )
    items: List[Dict[str, Any]] = []
    try:
        r = requests.get(url, headers=_HEADERS, timeout=6)
        r.raise_for_status()
        payload = r.json()
        raw_items = (payload.get("data") or {}).get("fastNewsList") or []
        for x in raw_items:
            title = _strip_html(x.get("title") or "")
            summary = _strip_html(x.get("summary") or "")
            if not title and summary:
                title = summary[:42]
            if not title:
                continue
            code = str(x.get("code") or "")
            link = f"https://kuaixun.eastmoney.com/" if not code else f"https://finance.eastmoney.com/a/{code}.html"
            pub = str(x.get("showTime") or now_iso())
            theme, imp = _classify_theme(title, summary)
            if int(x.get("titleColor") or 0) == 1:
                imp = min(5, imp + 1)
            tickers = _extract_tickers(f"{title} {summary}", universe_set)
            mkt = _infer_market(title, summary, market)
            items.append(
                {
                    "id": _make_id(source_label, title, code or link),
                    "title": title,
                    "summary": summary[:220] + ("…" if len(summary) > 220 else ""),
                    "url": link,
                    "source": source_label,
                    "language": "zh",
                    "theme": theme,
                    "market": mkt,
                    "importance": imp,
                    "tickers": tickers,
                    "published_at": pub,
                }
            )
        return items, {"source": source_label, "ok": True, "count": len(items), "market": market}
    except Exception as exc:
        return [], {"source": source_label, "ok": False, "count": 0, "market": market, "error": str(exc)[:120]}


def _fetch_rss(url: str, source_label: str, universe_set: set, market: str = "us_semi", limit: int = 16) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    try:
        r = requests.get(url, headers=_HEADERS, timeout=6)
        r.raise_for_status()
        root = ET.fromstring(r.content)
        nodes = root.findall(".//item")[:limit]
        for node in nodes:
            title = _strip_html(node.findtext("title") or "")
            desc = _strip_html(node.findtext("description") or "")
            link = (node.findtext("link") or "").strip()
            pub_raw = node.findtext("pubDate") or ""
            if not title:
                continue
            summary = desc[:220] + ("…" if len(desc) > 220 else "")
            pub = _format_rss_date(pub_raw)
            theme, imp = _classify_theme(title, summary)
            tickers = _extract_tickers(f"{title} {summary}", universe_set)
            mkt = _infer_market(title, summary, market)
            img_url = ""
            for child in node:
                tag = child.tag.lower()
                if tag.endswith("content") or tag.endswith("thumbnail") or tag == "enclosure":
                    u = child.attrib.get("url") or ""
                    if u.startswith("http") and ("image" in child.attrib.get("type", "image") or any(ext in u.lower() for ext in (".jpg", ".jpeg", ".png", ".webp", "img", "media"))):
                        img_url = u
                        break
            items.append(
                {
                    "id": _make_id(source_label, title, link),
                    "title": title,
                    "summary": summary,
                    "url": link,
                    "image_url": img_url,
                    "source": source_label,
                    "language": "en",
                    "theme": theme,
                    "market": mkt,
                    "importance": imp,
                    "tickers": tickers,
                    "published_at": pub,
                }
            )
        return items, {"source": source_label, "ok": True, "count": len(items), "market": market}
    except Exception as exc:
        return [], {"source": source_label, "ok": False, "count": 0, "market": market, "error": str(exc)[:120]}


def refresh_news() -> Dict[str, Any]:
    """並發抓取多市場財經快訊（美股半導體為主 + 港股 + 韓股 + 全球 + 少量 A 股），單源異常自動降級。"""
    if not _REFRESH_LOCK.acquire(blocking=False):
        return {"ok": True, "status": "already_running", "message": "新聞更新緊，請稍候再試"}
    try:
        uinfo = get_universe_info()
        universe_set = set(uinfo.get("tech_cols") or [])
        tasks = [
            # 美股與半導體（核心）
            (_fetch_wscn, ("us-stock-channel", "華爾街見聞·美股", universe_set, "us_semi", 18)),
            (_fetch_wscn, ("tech-channel", "華爾街見聞·科技半導體", universe_set, "us_semi", 14)),
            (_fetch_eastmoney, ("103", "東方財富·美股", universe_set, "us_semi", 14)),
            (_fetch_rss, ("https://www.cnbc.com/id/20910258/device/rss/rss.html", "CNBC Markets", universe_set, "us_semi", 12)),
            (_fetch_rss, ("https://www.cnbc.com/id/19854910/device/rss/rss.html", "CNBC Tech", universe_set, "us_semi", 12)),
            (_fetch_rss, ("https://news.google.com/rss/search?q=semiconductor+OR+NVIDIA+OR+TSMC+OR+ASML&hl=en-US&gl=US&ceid=US:en", "半導體專線 RSS", universe_set, "us_semi", 16)),
            # 港股
            (_fetch_wscn, ("hk-stock-channel", "華爾街見聞·港股", universe_set, "hk", 14)),
            (_fetch_eastmoney, ("104", "東方財富·港股", universe_set, "hk", 14)),
            (_fetch_rss, ("https://news.google.com/rss/search?q=Hang+Seng+OR+Tencent+OR+Alibaba+stock&hl=en-US&gl=US&ceid=US:en", "港股專線 RSS", universe_set, "hk", 12)),
            # 韓股
            (_fetch_rss, ("https://news.google.com/rss/search?q=KOSPI+OR+Samsung+OR+SK+Hynix+stock&hl=en-US&gl=US&ceid=US:en", "韓股科技 RSS", universe_set, "kr", 14)),
            (_fetch_rss, ("https://news.google.com/rss/search?q=Korea+HBM+OR+Samsung+Electronics+earnings&hl=en-US&gl=US&ceid=US:en", "韓國存儲專線", universe_set, "kr", 10)),
            # 全球宏觀
            (_fetch_wscn, ("global-channel", "華爾街見聞·全球", universe_set, "global", 12)),
            (_fetch_eastmoney, ("102", "東方財富·全球", universe_set, "global", 10)),
            (_fetch_rss, ("https://feeds.content.dowjones.io/public/rss/mw_topstories", "MarketWatch 全球", universe_set, "global", 10)),
            # 少量 A 股精選
            (_fetch_wscn, ("a-stock-channel", "華爾街見聞·A股", universe_set, "cn_a", 8)),
        ]

        all_items: List[Dict[str, Any]] = []
        source_status: List[Dict[str, Any]] = []

        with ThreadPoolExecutor(max_workers=6) as pool:
            futs = [pool.submit(fn, *args) for fn, args in tasks]
            for fut in as_completed(futs):
                got_items, st = fut.result()
                all_items.extend(got_items)
                source_status.append(st)

        # 去重寫入 SQLite
        fetched_at = now_iso()
        seen_titles = set()
        rows_to_insert = []
        for it in all_items:
            tkey = it["title"][:40].lower()
            if tkey in seen_titles:
                continue
            seen_titles.add(tkey)
            rows_to_insert.append(
                (
                    it["id"],
                    it["title"],
                    it["summary"],
                    it["url"],
                    it.get("image_url") or "",
                    it["source"],
                    it["language"],
                    it["theme"],
                    it.get("market") or "us_semi",
                    int(it["importance"]),
                    json.dumps(it["tickers"], ensure_ascii=False),
                    it["published_at"],
                    fetched_at,
                )
            )

        executemany(
            """
            INSERT INTO news_items (
                id, title, summary, url, image_url, source, language, theme, market, importance,
                tickers_json, published_at, fetched_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                market=excluded.market,
                image_url=CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE news_items.image_url END,
                importance=MAX(news_items.importance, excluded.importance),
                tickers_json=excluded.tickers_json,
                fetched_at=excluded.fetched_at
            """,
            rows_to_insert,
        )

        # 清理超過 2000 條嘅舊新聞保持 DB 輕量
        execute(
            """
            DELETE FROM news_items WHERE id NOT IN (
                SELECT id FROM news_items ORDER BY published_at DESC LIMIT 2000
            )
            """
        )

        meta = {
            "last_refresh": fetched_at,
            "fetched_count": len(rows_to_insert),
            "sources": sorted(source_status, key=lambda x: x["source"]),
            "ok_sources": sum(1 for x in source_status if x["ok"]),
            "total_sources": len(source_status),
        }
        set_cache("news_refresh_meta", meta)
        return {"ok": True, **meta}
    finally:
        _REFRESH_LOCK.release()


def _format_row(r: Dict[str, Any]) -> Dict[str, Any]:
    try:
        tickers = json.loads(r.get("tickers_json") or "[]")
    except Exception:
        tickers = []
    theme = r.get("theme") or "sentiment"
    market = r.get("market") or "us_semi"
    return {
        "id": r["id"],
        "title": r["title"],
        "summary": r.get("summary") or "",
        "url": r.get("url") or "",
        "image_url": r.get("image_url") or "",
        "source": r.get("source") or "",
        "language": r.get("language") or "zh",
        "theme": theme,
        "theme_label": NEWS_THEME_LABELS.get(theme, theme),
        "market": market,
        "market_label": NEWS_MARKET_LABELS.get(market, market),
        "importance": int(r.get("importance") or 1),
        "tickers": tickers,
        "published_at": r.get("published_at") or "",
    }


def get_news(
    theme: str = "all",
    market: str = "all",
    lang: str = "all",
    query: str = "",
    date_str: str = "",
    limit: int = 80,
) -> Dict[str, Any]:
    sql = "SELECT * FROM news_items WHERE 1=1"
    params: List[Any] = []
    if theme and theme != "all":
        sql += " AND theme = ?"
        params.append(theme)
    if market and market != "all":
        sql += " AND COALESCE(market, 'us_semi') = ?"
        params.append(market)
    if lang in {"zh", "en"}:
        sql += " AND language = ?"
        params.append(lang)
    if date_str:
        sql += " AND substr(published_at, 1, 10) = ?"
        params.append(date_str)
    if query:
        q = f"%{query.strip()}%"
        sql += " AND (title LIKE ? OR summary LIKE ? OR tickers_json LIKE ?)"
        params.extend([q, q, q])
    sql += " ORDER BY published_at DESC LIMIT ?"
    params.append(max(10, min(200, int(limit))))

    items = [_format_row(r) for r in query_all(sql, tuple(params))]

    # 今日晨報 Top 5（優先近期高重要度 + 優先覆蓋不同主題）
    recent_rows = [
        _format_row(r)
        for r in query_all(
            "SELECT * FROM news_items ORDER BY published_at DESC LIMIT 200"
        )
    ]
    recent_sorted = sorted(
        recent_rows,
        key=lambda x: (x["importance"], x["language"] == "zh", x["published_at"]),
        reverse=True,
    )
    top5: List[Dict[str, Any]] = []
    theme_used = set()
    for it in recent_sorted:
        if len(top5) >= 5:
            break
        if it["theme"] not in theme_used or len(recent_sorted) <= 8:
            top5.append(it)
            theme_used.add(it["theme"])
    for it in recent_sorted:
        if len(top5) >= 5:
            break
        if it not in top5:
            top5.append(it)

    # 當日市場主線熱度 & 地區覆蓋統計（市場統計直接查全表確保精準）
    theme_counts: Dict[str, int] = {k: 0 for k in NEWS_THEME_LABELS.keys()}
    ticker_counts: Dict[str, int] = {}
    for it in recent_rows:
        tk = it["theme"]
        theme_counts[tk] = theme_counts.get(tk, 0) + 1
        for sym in it["tickers"]:
            ticker_counts[sym] = ticker_counts.get(sym, 0) + 1

    market_counts: Dict[str, int] = {k: 0 for k in NEWS_MARKET_LABELS.keys()}
    for mr in query_all("SELECT COALESCE(market, 'us_semi') AS mk, COUNT(*) AS cnt FROM news_items GROUP BY mk"):
        market_counts[mr["mk"]] = int(mr["cnt"])

    theme_summary = sorted(
        [
            {"theme": k, "label": NEWS_THEME_LABELS.get(k, k), "count": v}
            for k, v in theme_counts.items()
        ],
        key=lambda x: -x["count"],
    )
    market_summary = [
        {"market": k, "label": NEWS_MARKET_LABELS[k], "count": market_counts.get(k, 0)}
        for k in ["us_semi", "hk", "kr", "global", "cn_a"]
    ]
    hot_tickers = [
        {"ticker": k, "count": v}
        for k, v in sorted(ticker_counts.items(), key=lambda x: -x[1])[:10]
    ]

    meta_entry = get_cache("news_refresh_meta")
    meta = meta_entry["data"] if meta_entry else {"last_refresh": None, "sources": []}
    total_cnt_row = query_all("SELECT COUNT(*) AS cnt FROM news_items")
    total_cnt = int(total_cnt_row[0]["cnt"]) if total_cnt_row else 0

    return {
        "items": items,
        "top5": top5,
        "theme_summary": theme_summary,
        "market_summary": market_summary,
        "hot_tickers": hot_tickers,
        "total_stored": total_cnt,
        "refresh_meta": meta,
    }


def get_news_for_ticker(ticker: str, limit: int = 8) -> List[Dict[str, Any]]:
    sym = ticker.strip().upper()
    q = f'%"{sym}"%'
    rows = query_all(
        "SELECT * FROM news_items WHERE tickers_json LIKE ? OR UPPER(title) LIKE ? ORDER BY published_at DESC LIMIT ?",
        (q, f"%{sym}%", limit),
    )
    return [_format_row(r) for r in rows]


def get_news_article(news_id: str) -> Optional[Dict[str, Any]]:
    """站內直接提取文章正文並快取於 SQLite（零跳轉外部網站）。"""
    row = query_one("SELECT * FROM news_items WHERE id = ?", (news_id.strip(),))
    if not row:
        return None
    item = _format_row(row)
    cached_txt = (row.get("full_content") or "").strip()
    paragraphs: List[str] = []
    extracted_img = item.get("image_url") or ""

    if cached_txt:
        try:
            paragraphs = json.loads(cached_txt)
        except Exception:
            paragraphs = [p.strip() for p in cached_txt.split("\n\n") if p.strip()]
    else:
        url = (row.get("url") or "").strip()
        if url.startswith("http") and "news.google.com" not in url:
            try:
                from bs4 import BeautifulSoup

                resp = requests.get(url, headers=_HEADERS, timeout=5)
                if resp.status_code == 200 and "text/html" in (resp.headers.get("Content-Type") or ""):
                    soup = BeautifulSoup(resp.text, "html.parser")
                    if not extracted_img:
                        og = soup.find("meta", property="og:image")
                        if og and og.get("content", "").startswith("http"):
                            extracted_img = og["content"]
                    for tag in soup.select("script, style, nav, footer, header, aside, form, noscript"):
                        tag.decompose()
                    root = soup.find("article") or soup.find("main") or soup
                    seen_p = set()
                    for p in root.find_all("p"):
                        txt = re.sub(r"\s+", " ", p.get_text(" ", strip=True))
                        if len(txt) < 28 or txt in seen_p:
                            continue
                        if any(noise in txt.lower() for noise in ("all rights reserved", "subscribe to", "sign in to", "cookie policy", "terms of service")):
                            continue
                        seen_p.add(txt)
                        paragraphs.append(txt)
                        if len(paragraphs) >= 16:
                            break
            except Exception:
                paragraphs = []

        if not paragraphs:
            base = item["summary"] or item["title"]
            paragraphs = [
                base,
                f"本條要聞歸類於「{item['market_label']} · {item['theme_label']}」，情報來源：{item['source']}（發布時間 {item['published_at']}）。",
                "站內引擎已即時擷取摘要與關聯標的，避免跳轉外部網站中斷閱讀體驗；如涉及重大財報、央行利率或半導體產能變動，建議配合回測實驗室檢視策略承壓能力。",
            ]
        else:
            execute(
                "UPDATE news_items SET full_content = ?, image_url = CASE WHEN ? != '' THEN ? ELSE image_url END WHERE id = ?",
                (json.dumps(paragraphs, ensure_ascii=False), extracted_img, extracted_img, item["id"]),
            )

    rel_rows = query_all(
        "SELECT * FROM news_items WHERE COALESCE(market, 'us_semi') = ? AND id != ? ORDER BY published_at DESC LIMIT 5",
        (item["market"], item["id"]),
    )
    related = [_format_row(r) for r in rel_rows]

    return {
        **item,
        "image_url": extracted_img,
        "paragraphs": paragraphs,
        "extraction_mode": "full" if len(paragraphs) >= 4 else "digest",
        "related": related,
    }
