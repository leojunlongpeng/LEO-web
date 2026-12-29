from __future__ import annotations

import csv
import io
import json
import secrets
from datetime import datetime
from typing import Any, Dict, List

from flask import Flask, Response, jsonify, redirect, request, send_from_directory

from backend.config import (
    DEFAULT_QUANT_PARAMS,
    FRONTEND_DIR,
    HOST,
    LEOQUANT_DIR,
    NEWS_MARKET_LABELS,
    NEWS_THEME_LABELS,
    PORT,
    TECH_THEME_LABELS,
)
from backend.db import execute, init_db, now_iso, query_all, query_one
from backend.leoquant_adapter import (
    get_backtest_summary,
    get_latest_completed_run,
    get_run_detail,
    get_run_status,
    list_runs,
    trigger_run_async,
)
from backend.market_service import (
    fetch_market_overview,
    get_cached_price_map,
    get_kline,
    get_ticker_valuation,
)
from backend.news_service import get_news, get_news_article, refresh_news
from backend.backtest_service import (
    CRISIS_PRESETS,
    delete_backtest_history,
    list_backtest_history,
    run_custom_backtest,
    run_stress_test,
)
from backend.scheduler import get_scheduler_status, start_scheduler
from backend.opend_service import (
    get_opend_portfolio,
    ingest_pushed_snapshot,
    refresh_from_local_opend,
)
from backend.wallet_service import (
    buy_wardrobe_item,
    get_wallet_snapshot,
    rebalance_wallet,
    reset_wallet,
)
from backend.fart_raft_service import (
    create_room as fr_create_room,
    join_room as fr_join_room,
    leave_room as fr_leave_room,
    list_public_rooms as fr_list_public_rooms,
    sync_room as fr_sync_room,
    update_room_or_player as fr_update_room_or_player,
)
from backend.buffett_service import (
    get_chapter as bf_get_chapter,
    get_manifest as bf_get_manifest,
    search_library as bf_search_library,
)
from backend.study_service import (
    get_book_chapter as st_get_book_chapter,
    get_book_toc as st_get_book_toc,
    get_catalog as st_get_catalog,
    search_study as st_search_study,
)
from backend.futu_quote_service import (
    clear_drawings as pro_clear_drawings,
    delete_drawing as pro_delete_drawing,
    get_indices_strip as pro_get_indices_strip,
    get_pro_kline as pro_get_kline,
    get_pro_quote_detail as pro_get_quote_detail,
    get_ticker_intel as pro_get_ticker_intel,
    get_tv_home_bundle as pro_get_tv_home_bundle,
    list_drawings as pro_list_drawings,
    search_symbols as pro_search_symbols,
    upsert_drawing as pro_upsert_drawing,
)

app = Flask(__name__, static_folder=str(FRONTEND_DIR), static_url_path="")
app.config["JSON_AS_ASCII"] = False

init_db()
start_scheduler()


@app.before_request
def _handle_options():
    if request.method == "OPTIONS":
        resp = app.make_response(("", 204))
        resp.headers["Access-Control-Allow-Origin"] = "*"
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
        resp.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
        return resp


@app.after_request
def _add_headers(resp: Response) -> Response:
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    resp.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
    return resp


@app.route("/favicon.ico")
def favicon():
    return ("", 204)


@app.route("/healthz")
def healthz():
    return jsonify({
        "ok": True,
        "mode": "local" if (LEOQUANT_DIR / "leo_quant_2.py").exists() else "cloud",
        "ts": now_iso(),
    })


@app.errorhandler(Exception)
def _handle_err(exc: Exception):
    return (
        jsonify({"ok": False, "error": f"服務暫時異常：{str(exc)[:180]}"}),
        500,
    )


# ---------------------------------------------------------------------------
# LEO 主題網頁路由
# ---------------------------------------------------------------------------
@app.route("/")
@app.route("/leo")
@app.route("/leo-pulse")
@app.route("/leo-quant")
def index():
    return send_from_directory(str(FRONTEND_DIR), "index.html")


@app.route("/assets/<path:filename>")
def serve_assets(filename: str):
    return send_from_directory(str(FRONTEND_DIR / "assets"), filename)


# J.P. Morgan 獨立子分頁路由（與主頁 CSS 100% 隔離）
@app.route("/leo/booking")
def jpm_booking():
    return send_from_directory(str(FRONTEND_DIR / "jpm"), "booking.html")


@app.route("/leo/insights")
def jpm_insights():
    return send_from_directory(str(FRONTEND_DIR / "jpm"), "insights.html")


@app.route("/leo/strategy")
def jpm_strategy():
    return send_from_directory(str(FRONTEND_DIR / "jpm"), "strategy.html")


@app.route("/leo/orders")
def jpm_orders():
    return send_from_directory(str(FRONTEND_DIR / "jpm"), "orders.html")


@app.route("/leo/about")
def jpm_about():
    return send_from_directory(str(FRONTEND_DIR / "jpm"), "about.html")


@app.route("/leo/lab")
def jpm_lab():
    return send_from_directory(str(FRONTEND_DIR / "jpm"), "lab.html")


@app.route("/leo/news")
def jpm_news():
    return send_from_directory(str(FRONTEND_DIR / "jpm"), "news.html")


@app.route("/leo/portfolio")
def jpm_portfolio():
    return send_from_directory(str(FRONTEND_DIR / "jpm"), "portfolio.html")


# 放屁漂流大作戰（獨立多人小遊戲，與主站 CSS 100% 隔離）
@app.route("/fart-raft")
@app.route("/leo/fart-raft")
def fart_raft_game():
    return send_from_directory(str(FRONTEND_DIR / "games" / "fart-raft"), "index.html")


# 维港豪车 · 香港维多利亚港 3D 开放世界（原地升级复用 /neon-bay，新增 /hk-harbour 别名，与主站 CSS 100% 隔離）
@app.route("/neon-bay")
@app.route("/neon-bay/")
@app.route("/hk-harbour")
@app.route("/hk-harbour/")
@app.route("/leo/neon-bay")
@app.route("/leo/hk-harbour")
def neon_bay_index():
    return send_from_directory(str(FRONTEND_DIR / "games" / "neon-bay"), "index.html")


@app.route("/api/neon-bay/assets")
def neon_bay_asset_manifest():
    nb_dir = FRONTEND_DIR / "games" / "neon-bay"
    return jsonify({
        "ok": True,
        "rollsRoyceGlb": (nb_dir / "models" / "rolls_royce_phantom.glb").is_file(),
        "playerGlb": (nb_dir / "models" / "player.glb").is_file(),
        "hkNightHdr": (nb_dir / "hdr" / "hk_night.hdr").is_file(),
        "hkOsmMap": (nb_dir / "data" / "hk_central_map.json").is_file(),
    })


@app.route("/neon-bay/<path:subpath>")
@app.route("/hk-harbour/<path:subpath>")
def neon_bay_assets(subpath: str):
    nb_dir = FRONTEND_DIR / "games" / "neon-bay"
    target = nb_dir / subpath
    if target.is_file():
        low = subpath.lower()
        if low.endswith(".wasm"):
            return send_from_directory(str(nb_dir), subpath, mimetype="application/wasm")
        if low.endswith(".glb"):
            return send_from_directory(str(nb_dir), subpath, mimetype="model/gltf-binary")
        if low.endswith(".hdr"):
            return send_from_directory(str(nb_dir), subpath, mimetype="application/octet-stream")
        if low.endswith(".json"):
            return send_from_directory(str(nb_dir), subpath, mimetype="application/json")
        return send_from_directory(str(nb_dir), subpath)
    return send_from_directory(str(nb_dir), "index.html")


# IRON SLIP 3D · 第一人称写实拳击（纯鼠标操作，与主站 CSS 100% 隔离）
@app.route("/iron-slip")
@app.route("/leo/iron-slip")
def iron_slip_redirect():
    return redirect("/iron-slip/")


@app.route("/iron-slip/")
def iron_slip_index():
    return send_from_directory(str(FRONTEND_DIR / "games" / "iron-slip"), "index.html")


@app.route("/iron-slip/<path:subpath>")
def iron_slip_assets(subpath: str):
    is_dir = FRONTEND_DIR / "games" / "iron-slip"
    target = is_dir / subpath
    if target.is_file():
        low = subpath.lower()
        if low.endswith(".js") or low.endswith(".mjs"):
            return send_from_directory(str(is_dir), subpath, mimetype="application/javascript")
        if low.endswith(".css"):
            return send_from_directory(str(is_dir), subpath, mimetype="text/css")
        if low.endswith(".hdr"):
            return send_from_directory(str(is_dir), subpath, mimetype="application/octet-stream")
        if low.endswith(".glb"):
            return send_from_directory(str(is_dir), subpath, mimetype="model/gltf-binary")
        if low.endswith(".json"):
            return send_from_directory(str(is_dir), subpath, mimetype="application/json")
        return send_from_directory(str(is_dir), subpath)
    return ("Not Found", 404)


# 巴菲特全集·十卷本 私人書房閱讀器（獨立 CSS 100% 隔離）
@app.route("/buffett")
@app.route("/library")
@app.route("/leo/buffett")
def buffett_library_page():
    return send_from_directory(str(FRONTEND_DIR / "buffett"), "index.html")


# 【书房】综合价值投资经典书房（独立 CSS 100% 隔离）
@app.route("/study")
@app.route("/shufang")
@app.route("/leo/study")
def study_room_page():
    return send_from_directory(str(FRONTEND_DIR / "study"), "index.html")


# 獨立 TradingView 風格看圖面板（Superchart）
@app.route("/chart")
@app.route("/chart/<path:symbol>")
def tv_chart_page(symbol: str = ""):
    # Serve static chart assets cleanly without colliding with tickers like 0700.HK / 600519.SS
    if symbol and symbol.lower().endswith((".css", ".js", ".map", ".svg", ".png", ".jpg", ".webp")):
        cand = FRONTEND_DIR / "chart" / symbol
        if cand.is_file():
            return send_from_directory(str(FRONTEND_DIR / "chart"), symbol)
    return send_from_directory(str(FRONTEND_DIR / "chart"), "index.html")


# 舊試衣間路徑統一導回主頁（頂部即試衣間＋下方 TradingView 行情）
@app.route("/leo/wardrobe")
@app.route("/wardrobe")
def wardrobe_page():
    return redirect("/", code=302)


@app.route("/leo/<path:unknown>")
def leo_fallback(unknown: str):
    return send_from_directory(str(FRONTEND_DIR), "index.html")


# ---------------------------------------------------------------------------
# 系統健康與設定
# ---------------------------------------------------------------------------
@app.route("/api/health")
def api_health():
    return jsonify(
        {
            "ok": True,
            "app": "LEO PULSE · 每日財經量化工作台",
            "leoquant_dir": str(LEOQUANT_DIR),
            "leoquant_exists": (LEOQUANT_DIR / "leo_quant_2.py").exists(),
            "scheduler": get_scheduler_status(),
            "default_params": DEFAULT_QUANT_PARAMS,
            "tech_themes": TECH_THEME_LABELS,
            "news_themes": NEWS_THEME_LABELS,
            "news_markets": NEWS_MARKET_LABELS,
            "server_time": now_iso(),
        }
    )


# ---------------------------------------------------------------------------
# 模組 1：每日財經新聞與主題熱點（OpenD 多市場版）
# ---------------------------------------------------------------------------
@app.route("/api/news")
def api_news():
    theme = request.args.get("theme", "all")
    market = request.args.get("market", "all")
    lang = request.args.get("lang", "all")
    query = request.args.get("q", "")
    date_str = request.args.get("date", "")
    limit = request.args.get("limit", 80, type=int) or 80
    data = get_news(theme=theme, market=market, lang=lang, query=query, date_str=date_str, limit=limit)
    return jsonify({"ok": True, **data})


@app.route("/api/news/refresh", methods=["POST"])
def api_news_refresh():
    res = refresh_news()
    data = get_news(limit=100)
    return jsonify({"ok": True, "refresh": res, **data})


@app.route("/api/news/article/<news_id>")
def api_news_article(news_id: str):
    art = get_news_article(news_id)
    if not art:
        return jsonify({"ok": False, "error": "搵唔到該篇快訊或新聞"}), 404
    return jsonify({"ok": True, "article": art})


# ---------------------------------------------------------------------------
# 策略回測與壓力測試實驗室 API（唯讀呼叫 LeoQuant 2）
# ---------------------------------------------------------------------------
@app.route("/api/backtest/meta")
def api_backtest_meta():
    return jsonify({"ok": True, "crises": CRISIS_PRESETS, "default_params": DEFAULT_QUANT_PARAMS})


@app.route("/api/backtest/run", methods=["POST"])
def api_backtest_run():
    body = request.get_json(silent=True) or {}
    res = run_custom_backtest(body)
    return jsonify({"ok": True, **res})


@app.route("/api/backtest/stress", methods=["POST"])
def api_backtest_stress():
    body = request.get_json(silent=True) or {}
    res = run_stress_test(body)
    return jsonify({"ok": True, **res})


@app.route("/api/backtest/history", methods=["GET"])
def api_backtest_history():
    return jsonify({"ok": True, "items": list_backtest_history()})


@app.route("/api/backtest/history/<bt_id>", methods=["DELETE"])
def api_backtest_history_del(bt_id: str):
    delete_backtest_history(bt_id)
    return jsonify({"ok": True, "deleted": bt_id})


# ---------------------------------------------------------------------------
# 富途 OpenD 實盤實時盈虧 API（嚴格脫敏，零金額／零股數／零成本價）
# ---------------------------------------------------------------------------
@app.route("/api/opend/portfolio", methods=["GET"])
def api_opend_portfolio():
    return jsonify(get_opend_portfolio())


@app.route("/api/opend/refresh", methods=["POST"])
def api_opend_refresh():
    return jsonify(refresh_from_local_opend(write_snapshot_file=True))


@app.route("/api/opend/sync", methods=["POST"])
def api_opend_sync():
    import os

    expected = os.environ.get("OPEND_SYNC_TOKEN", "").strip()
    if expected:
        auth = request.headers.get("Authorization", "")
        if auth != f"Bearer {expected}":
            return jsonify({"ok": False, "error": "Unauthorized sync token"}), 401
    body = request.get_json(silent=True) or {}
    res = ingest_pushed_snapshot(body)
    return jsonify(res), (200 if res.get("ok") else 400)


# ---------------------------------------------------------------------------
# 模組 2：行情看板與 K 線
# ---------------------------------------------------------------------------
@app.route("/api/market/overview")
def api_market_overview():
    force = request.args.get("force", "0") in {"1", "true", "yes"}
    overview = fetch_market_overview(force=force)
    return jsonify({"ok": True, **overview})


@app.route("/api/market/kline/<ticker>")
def api_market_kline(ticker: str):
    range_str = request.args.get("range", "1y")
    payload = get_kline(ticker, range_str=range_str)
    return jsonify({"ok": True, **payload})


# ---------------------------------------------------------------------------
# 自選觀察池 (Watchlist)
# ---------------------------------------------------------------------------
@app.route("/api/watchlist", methods=["GET"])
def api_watchlist_get():
    rows = query_all("SELECT * FROM watchlist ORDER BY added_at DESC")
    px_map = get_cached_price_map()
    latest_run = get_latest_completed_run()
    factor_map = {}
    if latest_run:
        for u in latest_run.get("universe") or []:
            factor_map[u["ticker"]] = u

    items = []
    for r in rows:
        tk = r["ticker"]
        cur_px = px_map.get(tk)
        added_px = r.get("added_price")
        since_ret = None
        if cur_px and added_px and added_px > 0:
            since_ret = round((float(cur_px) / float(added_px)) - 1.0, 4)
        qf = factor_map.get(tk)
        items.append(
            {
                **r,
                "theme_label": TECH_THEME_LABELS.get(r.get("theme") or "tech", r.get("theme") or ""),
                "current_price": round(float(cur_px), 2) if cur_px else None,
                "since_added_ret": since_ret,
                "score": qf.get("score") if qf else None,
                "de_gate": qf.get("de_gate") if qf else None,
                "selected": qf.get("selected") if qf else False,
            }
        )
    return jsonify({"ok": True, "items": items})


@app.route("/api/watchlist", methods=["POST"])
def api_watchlist_add():
    body = request.get_json(silent=True) or {}
    ticker = str(body.get("ticker") or "").strip().upper()
    if not ticker or len(ticker) > 12:
        return jsonify({"ok": False, "error": "請輸入有效美股代碼"}), 400
    px_map = get_cached_price_map()
    added_px = body.get("price") or px_map.get(ticker)
    name = body.get("name") or ""
    theme = body.get("theme") or ""
    note = str(body.get("note") or "")[:140]
    if not added_px or not name:
        val = get_ticker_valuation(ticker)
        name = name or val.get("name") or ticker
        if not added_px:
            try:
                kl = get_kline(ticker, range_str="3mo")
                added_px = (kl.get("technicals") or {}).get("price")
            except Exception:
                pass
    execute(
        """
        INSERT INTO watchlist (ticker, name, theme, added_at, added_price, note)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(ticker) DO UPDATE SET note=excluded.note, name=COALESCE(NULLIF(excluded.name, ''), watchlist.name)
        """,
        (ticker, name, theme, now_iso(), float(added_px) if added_px else None, note),
    )
    return jsonify({"ok": True, "ticker": ticker})


@app.route("/api/watchlist/<ticker>", methods=["DELETE"])
def api_watchlist_del(ticker: str):
    sym = ticker.strip().upper()
    execute("DELETE FROM watchlist WHERE ticker = ?", (sym,))
    return jsonify({"ok": True, "deleted": sym})


# ---------------------------------------------------------------------------
# 模組 3：LeoQuant 2 引擎控制台與歷史存檔
# ---------------------------------------------------------------------------
@app.route("/api/quant/latest")
def api_quant_latest():
    px_map = get_cached_price_map()
    run = get_latest_completed_run(live_price_map=px_map)
    return jsonify(
        {
            "ok": True,
            "run": run,
            "default_params": DEFAULT_QUANT_PARAMS,
            "scheduler": get_scheduler_status(),
        }
    )


@app.route("/api/quant/runs")
def api_quant_runs():
    limit = request.args.get("limit", 30, type=int) or 30
    return jsonify({"ok": True, "runs": list_runs(limit=limit)})


@app.route("/api/quant/runs/<run_id>")
def api_quant_run_detail(run_id: str):
    px_map = get_cached_price_map()
    run = get_run_detail(run_id, live_price_map=px_map)
    if not run:
        return jsonify({"ok": False, "error": "搵唔到呢筆歷史跑批記錄"}), 404
    return jsonify({"ok": True, "run": run})


@app.route("/api/quant/run", methods=["POST"])
def api_quant_run():
    body = request.get_json(silent=True) or {}
    mode = str(body.get("mode") or "live_incremental")
    params = body.get("params") or {}
    started = trigger_run_async(mode=mode, raw_params=params)
    return jsonify({"ok": True, **started})


@app.route("/api/quant/status/<run_id>")
def api_quant_status(run_id: str):
    st = get_run_status(run_id)
    if not st:
        return jsonify({"ok": False, "error": "搵唔到呢個任務 ID"}), 404
    return jsonify({"ok": True, **st})


@app.route("/api/quant/backtest")
def api_quant_backtest():
    return jsonify({"ok": True, **get_backtest_summary()})


# ---------------------------------------------------------------------------
# 模組 4：互動式量化篩選器（融合 LeoQuant 2 全量 90 股因子 + 即時行情指標）
# ---------------------------------------------------------------------------
def _build_screener_rows(run_id: str = "") -> Dict[str, Any]:
    overview = fetch_market_overview(force=False)
    quotes = overview.get("quotes") or {}
    px_map = {tk: q["price"] for tk, q in quotes.items() if q.get("price") is not None}

    run = get_run_detail(run_id, live_price_map=px_map) if run_id else get_latest_completed_run(live_price_map=px_map)
    watch_set = {r["ticker"] for r in query_all("SELECT ticker FROM watchlist")}

    rows: List[Dict[str, Any]] = []
    if run:
        for u in run.get("universe") or []:
            tk = u["ticker"]
            q = quotes.get(tk) or {}
            rows.append(
                {
                    "ticker": tk,
                    "sleeve": u.get("sleeve"),
                    "theme": u.get("theme"),
                    "theme_label": u.get("theme_label") or TECH_THEME_LABELS.get(u.get("theme") or "tech", ""),
                    "selected": bool(u.get("selected")),
                    "de_veto": bool(u.get("de_veto")),
                    "above_sma200": bool(u.get("above_sma200")),
                    "target_weight": u.get("target_weight") or 0.0,
                    "signal_price": u.get("price"),
                    "price": q.get("price") if q.get("price") is not None else u.get("price"),
                    "change_pct": q.get("change_pct"),
                    "volume": q.get("volume"),
                    "rsi14": q.get("rsi14"),
                    "macd": q.get("macd"),
                    "macd_signal": q.get("macd_signal"),
                    "score": u.get("score"),
                    "m12_1": u.get("m12_1"),
                    "m6": u.get("m6"),
                    "m3": u.get("m3"),
                    "vol_60d": u.get("vol_60d"),
                    "fip": u.get("fip"),
                    "near_hi": u.get("near_hi"),
                    "sortino_252d": u.get("sortino_252d"),
                    "z_de": u.get("z_de"),
                    "de_gate": u.get("de_gate"),
                    "pit_rev_yoy": u.get("pit_rev_yoy"),
                    "pit_gm": u.get("pit_gm"),
                    "pit_roic": u.get("pit_roic"),
                    "since_pick_ret": u.get("since_pick_ret"),
                    "in_watchlist": tk in watch_set,
                }
            )
    return {
        "run_id": run["run_id"] if run else None,
        "signal_date": run["signal_date"] if run else None,
        "market_updated_at": overview.get("updated_at"),
        "market_degraded": overview.get("degraded", False),
        "rows": rows,
    }


@app.route("/api/screener")
def api_screener():
    run_id = request.args.get("run_id", "")
    data = _build_screener_rows(run_id=run_id)
    return jsonify({"ok": True, **data})


@app.route("/api/screener/export")
def api_screener_export():
    run_id = request.args.get("run_id", "")
    tickers_filter = request.args.get("tickers", "").strip()
    allow_set = {x.strip().upper() for x in tickers_filter.split(",") if x.strip()} if tickers_filter else None

    data = _build_screener_rows(run_id=run_id)
    rows = data["rows"]
    if allow_set is not None:
        rows = [r for r in rows if r["ticker"] in allow_set]

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "代碼", "科技主題", "狀態", "目標權重(%)", "現價", "日漲跌(%)", "LEO2綜合分",
            "12M-1M動量(%)", "6M動量(%)", "3M動量(%)", "60D波動率(%)", "FIP漂移",
            "52W新高臨近度", "Sortino", "司馬光德行Gate", "RSI14", "MACD",
            "PIT營收YoY(%)", "PIT毛利率(%)", "PIT ROIC(%)",
        ]
    )
    def pct(v: Any) -> str:
        return f"{float(v)*100:.2f}" if v is not None else ""

    for r in rows:
        status_txt = "LEO2入選" if r["selected"] else ("德行否決" if r["de_veto"] else ("站上SMA200" if r["above_sma200"] else "SMA200下"))
        writer.writerow(
            [
                r["ticker"],
                r["theme_label"],
                status_txt,
                pct(r["target_weight"]),
                r["price"] if r["price"] is not None else "",
                f"{r['change_pct']:.2f}" if r["change_pct"] is not None else "",
                r["score"] if r["score"] is not None else "",
                pct(r["m12_1"]),
                pct(r["m6"]),
                pct(r["m3"]),
                pct(r["vol_60d"]),
                r["fip"] if r["fip"] is not None else "",
                pct(r["near_hi"]),
                r["sortino_252d"] if r["sortino_252d"] is not None else "",
                r["de_gate"] if r["de_gate"] is not None else "",
                r["rsi14"] if r["rsi14"] is not None else "",
                r["macd"] if r["macd"] is not None else "",
                pct(r["pit_rev_yoy"]),
                pct(r["pit_gm"]),
                pct(r["pit_roic"]),
            ]
        )

    csv_bytes = ("\ufeff" + buf.getvalue()).encode("utf-8")
    fname = f"LEO_PULSE_Screener_{data.get('signal_date') or datetime.now().strftime('%Y%m%d')}.csv"
    return Response(
        csv_bytes,
        mimetype="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


# ---------------------------------------------------------------------------
# 自定義篩選方案 (Presets)
# ---------------------------------------------------------------------------
@app.route("/api/presets", methods=["GET"])
def api_presets_get():
    rows = query_all("SELECT id, name, filters_json, created_at FROM screener_presets ORDER BY id ASC")
    items = []
    for r in rows:
        try:
            flt = json.loads(r["filters_json"])
        except Exception:
            flt = {}
        items.append({"id": r["id"], "name": r["name"], "filters": flt, "created_at": r["created_at"]})
    return jsonify({"ok": True, "items": items})


@app.route("/api/presets", methods=["POST"])
def api_presets_add():
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or "").strip()[:40]
    filters = body.get("filters") or {}
    if not name:
        return jsonify({"ok": False, "error": "請輸入方案名稱"}), 400
    execute(
        """
        INSERT INTO screener_presets (name, filters_json, created_at)
        VALUES (?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET filters_json=excluded.filters_json
        """,
        (name, json.dumps(filters, ensure_ascii=False), now_iso()),
    )
    row = query_one("SELECT id, name, filters_json, created_at FROM screener_presets WHERE name = ?", (name,))
    return jsonify({"ok": True, "item": {**row, "filters": json.loads(row["filters_json"])}})


@app.route("/api/presets/<int:pid>", methods=["DELETE"])
def api_presets_del(pid: int):
    execute("DELETE FROM screener_presets WHERE id = ?", (pid,))
    return jsonify({"ok": True, "deleted": pid})


# ---------------------------------------------------------------------------
# HK$50,000 / HK$15,000 策略實時調倉錢包 ↔ 購衣閉環 API
# ---------------------------------------------------------------------------
@app.route("/api/wallet", methods=["GET"])
def api_wallet_get():
    return jsonify({"ok": True, "wallet": get_wallet_snapshot(auto_sync=True)})


@app.route("/api/wallet/rebalance", methods=["POST"])
def api_wallet_rebalance():
    wallet = rebalance_wallet(force=True)
    return jsonify({"ok": True, "wallet": wallet})


@app.route("/api/wallet/buy", methods=["POST"])
def api_wallet_buy():
    body = request.get_json(silent=True) or {}
    res = buy_wardrobe_item(body)
    code = 200 if res.get("ok") else 400
    return jsonify(res), code


@app.route("/api/wallet/reset", methods=["POST"])
def api_wallet_reset():
    wallet = reset_wallet()
    return jsonify({"ok": True, "wallet": wallet})


# ---------------------------------------------------------------------------
# J.P. Morgan 私享席位訂票系統、我的訂單與禮賓查詢 API
# ---------------------------------------------------------------------------
_PROMO_RULES = {
    "LEO2026": {"type": "pct", "value": 0.15, "label": "85 折峰會早鳥禮遇"},
    "PRIVATEVIP": {"type": "flat", "value": 1500.0, "label": "私人銀行立減 HK$1,500"},
    "QUANT10": {"type": "pct", "value": 0.10, "label": "量化會員 9 折優惠"},
}


def _fmt_booking_row(r: Dict[str, Any]) -> Dict[str, Any]:
    try:
        seats = json.loads(r.get("seat_codes_json") or "[]")
    except Exception:
        seats = []
    return {**r, "seat_codes": seats}


@app.route("/api/bookings", methods=["GET"])
def api_bookings_get():
    rows = query_all("SELECT * FROM bookings ORDER BY created_at DESC")
    return jsonify({"ok": True, "items": [_fmt_booking_row(r) for r in rows]})


@app.route("/api/bookings", methods=["POST"])
def api_bookings_create():
    body = request.get_json(silent=True) or {}
    guest_name = str(body.get("guest_name") or "").strip()[:80]
    guest_email = str(body.get("guest_email") or "").strip()[:120]
    guest_phone = str(body.get("guest_phone") or "").strip()[:40]
    if not guest_name or not guest_email or "@" not in guest_email or not guest_phone:
        return jsonify({"ok": False, "error": "請完整填寫賓客姓名、有效電子郵箱及聯絡電話。"}), 400

    try:
        quantity = max(1, min(6, int(body.get("quantity") or 1)))
        unit_price = max(0.0, float(body.get("unit_price_hkd") or 0))
    except Exception:
        return jsonify({"ok": False, "error": "席次數量或票價無效。"}), 400

    seat_codes = body.get("seat_codes") or []
    if not isinstance(seat_codes, list):
        seat_codes = []
    seat_codes = [str(s)[:16] for s in seat_codes[:6]]

    subtotal = round(unit_price * quantity, 2)
    promo_code = str(body.get("promo_code") or "").strip().upper()
    discount = 0.0
    if promo_code in _PROMO_RULES:
        rule = _PROMO_RULES[promo_code]
        if rule["type"] == "pct":
            discount = round(subtotal * rule["value"], 2)
        else:
            discount = round(min(subtotal, rule["value"]), 2)
    else:
        promo_code = ""
    total = round(max(0.0, subtotal - discount), 2)

    booking_id = f"JPM-LEO-{datetime.now().strftime('%Y%m%d')}-{secrets.token_hex(2).upper()}"
    ts = now_iso()
    execute(
        """
        INSERT INTO bookings (
            booking_id, event_title, session_label, session_date,
            tier_id, tier_name, seat_zone, seat_codes_json, quantity,
            unit_price_hkd, promo_code, discount_hkd, total_hkd,
            guest_name, guest_email, guest_phone, company, dietary_note,
            status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?)
        """,
        (
            booking_id,
            str(body.get("event_title") or "LEO.QUANT 2026 維港年度量化峰會")[:120],
            str(body.get("session_label") or "")[:120],
            str(body.get("session_date") or "")[:40],
            str(body.get("tier_id") or "institutional")[:40],
            str(body.get("tier_name") or "")[:80],
            str(body.get("seat_zone") or "")[:60],
            json.dumps(seat_codes, ensure_ascii=False),
            quantity,
            unit_price,
            promo_code,
            discount,
            total,
            guest_name,
            guest_email,
            guest_phone,
            str(body.get("company") or "")[:100],
            str(body.get("dietary_note") or "")[:200],
            ts,
        ),
    )
    row = query_one("SELECT * FROM bookings WHERE booking_id = ?", (booking_id,))
    return jsonify({"ok": True, "booking": _fmt_booking_row(row)})


@app.route("/api/bookings/<booking_id>", methods=["DELETE"])
def api_bookings_cancel(booking_id: str):
    bid = booking_id.strip()
    existing = query_one("SELECT booking_id FROM bookings WHERE booking_id = ?", (bid,))
    if not existing:
        return jsonify({"ok": False, "error": "搵唔到呢筆預約紀錄"}), 404
    execute("UPDATE bookings SET status = 'cancelled' WHERE booking_id = ?", (bid,))
    return jsonify({"ok": True, "booking_id": bid, "status": "cancelled"})


@app.route("/api/orders", methods=["GET"])
def api_orders_get():
    bookings = [_fmt_booking_row(r) for r in query_all("SELECT * FROM bookings ORDER BY created_at DESC")]
    wardrobe_orders = query_all("SELECT * FROM wardrobe_orders ORDER BY created_at DESC")
    wallet = get_wallet_snapshot(auto_sync=True)
    return jsonify(
        {
            "ok": True,
            "wallet": wallet,
            "bookings": bookings,
            "wardrobe_orders": wardrobe_orders,
        }
    )


@app.route("/api/contact", methods=["POST"])
def api_contact_submit():
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or "").strip()[:80]
    email = str(body.get("email") or "").strip()[:120]
    topic = str(body.get("topic") or "私人投研查詢").strip()[:80]
    message = str(body.get("message") or "").strip()[:1500]
    if not name or not email or "@" not in email or not message:
        return jsonify({"ok": False, "error": "請填寫姓名、有效電郵及查詢內容。"}), 400
    inq_id = f"LEO-INQ-{datetime.now().strftime('%Y%m%d')}-{secrets.token_hex(2).upper()}"
    execute(
        """
        INSERT INTO concierge_inquiries (inquiry_id, name, email, topic, message, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (inq_id, name, email, topic, message, now_iso()),
    )
    return jsonify({"ok": True, "inquiry_id": inq_id})


# ---------------------------------------------------------------------------
# 【放屁漂流大作戰】多人即時房間中繼 API
# ---------------------------------------------------------------------------
@app.route("/api/fart-raft/rooms", methods=["GET"])
def api_fr_list_rooms():
    return jsonify({"ok": True, "rooms": fr_list_public_rooms()})


@app.route("/api/fart-raft/rooms", methods=["POST"])
def api_fr_create_room():
    body = request.get_json(silent=True) or {}
    res = fr_create_room(
        name=body.get("name"),
        avatar=body.get("avatar", "hippo"),
        accessory=body.get("accessory", "none"),
        fart_color=body.get("fart_color", "toxic"),
        mode=body.get("mode", "coop"),
        is_public=bool(body.get("is_public", True)),
    )
    return jsonify(res), 201 if res.get("ok") else 400


@app.route("/api/fart-raft/rooms/<code>/join", methods=["POST"])
def api_fr_join_room(code: str):
    body = request.get_json(silent=True) or {}
    res = fr_join_room(
        code=code,
        name=body.get("name"),
        avatar=body.get("avatar", "capybara"),
        accessory=body.get("accessory", "none"),
        fart_color=body.get("fart_color", "pink"),
        team=body.get("team"),
    )
    return jsonify(res), 200 if res.get("ok") else 400


@app.route("/api/fart-raft/rooms/<code>/update", methods=["POST"])
def api_fr_update_room(code: str):
    body = request.get_json(silent=True) or {}
    player_id = str(body.get("player_id") or "").strip()
    res = fr_update_room_or_player(code=code, player_id=player_id, payload=body)
    return jsonify(res), 200 if res.get("ok") else 400


@app.route("/api/fart-raft/rooms/<code>/sync", methods=["POST"])
def api_fr_sync_room(code: str):
    body = request.get_json(silent=True) or {}
    player_id = str(body.get("player_id") or "").strip()
    res = fr_sync_room(code=code, player_id=player_id, payload=body)
    return jsonify(res), 200 if res.get("ok") else 404


@app.route("/api/fart-raft/rooms/<code>/leave", methods=["POST"])
def api_fr_leave_room(code: str):
    body = request.get_json(silent=True) or {}
    player_id = str(body.get("player_id") or "").strip()
    return jsonify(fr_leave_room(code=code, player_id=player_id))


# ---------------------------------------------------------------------------
# 《巴菲特全集·十卷本》私人書房 API（全量搜尋＋按章節懶載入）
# ---------------------------------------------------------------------------
@app.route("/api/buffett/manifest", methods=["GET"])
def api_buffett_manifest():
    m = bf_get_manifest()
    if m.get("ok") is False:
        return jsonify(m), 503
    return jsonify(m)


@app.route("/api/buffett/chapter/<ch_id>", methods=["GET"])
def api_buffett_chapter(ch_id: str):
    ch = bf_get_chapter(ch_id)
    if not ch:
        return jsonify({"ok": False, "error": "搵唔到指定章節"}), 404
    return jsonify({"ok": True, "chapter": ch})


@app.route("/api/buffett/search", methods=["GET"])
def api_buffett_search():
    q = request.args.get("q", "")
    vol = request.args.get("vol", "")
    try:
        limit = int(request.args.get("limit", "60"))
    except ValueError:
        limit = 60
    return jsonify(bf_search_library(query=q, vol_id=vol, limit=limit))


# ---------------------------------------------------------------------------
# 【书房】跨书房价值投资经典 API
# ---------------------------------------------------------------------------
@app.route("/api/study/catalog", methods=["GET"])
def api_study_catalog():
    cat = st_get_catalog()
    if cat.get("ok") is False:
        return jsonify(cat), 503
    return jsonify(cat)


@app.route("/api/study/book/<book_id>/toc", methods=["GET"])
def api_study_book_toc(book_id: str):
    toc = st_get_book_toc(book_id)
    if not toc:
        return jsonify({"ok": False, "error": "未找到该书目录"}), 404
    return jsonify({"ok": True, "toc": toc})


@app.route("/api/study/book/<book_id>/chapter/<ch_id>", methods=["GET"])
def api_study_book_chapter(book_id: str, ch_id: str):
    ch = st_get_book_chapter(book_id, ch_id)
    if not ch:
        return jsonify({"ok": False, "error": "未找到该章节"}), 404
    return jsonify({"ok": True, "chapter": ch})


@app.route("/api/study/search", methods=["GET"])
def api_study_search():
    q = request.args.get("q", "")
    book_id = request.args.get("book", "")
    category = request.args.get("category", "")
    try:
        limit = int(request.args.get("limit", "80"))
    except ValueError:
        limit = 80
    return jsonify(st_search_study(query=q, book_id=book_id, category=category, limit=limit))


# ---------------------------------------------------------------------------
# 富途牛牛專業看盤終端 API（全歷史 K 線、盤口、資金流、多維資訊、畫線持久化）
# ---------------------------------------------------------------------------
@app.route("/api/pro/indices", methods=["GET"])
def api_pro_indices():
    force = request.args.get("force", "0") in {"1", "true", "yes"}
    return jsonify(pro_get_indices_strip(force=force))


@app.route("/api/tv/home", methods=["GET"])
def api_tv_home():
    force = request.args.get("force", "0") in {"1", "true", "yes"}
    return jsonify(pro_get_tv_home_bundle(force=force))


@app.route("/api/pro/search", methods=["GET"])
def api_pro_search():
    q = request.args.get("q", "")
    limit = request.args.get("limit", 24, type=int) or 24
    return jsonify({"ok": True, "items": pro_search_symbols(q, limit=limit)})


@app.route("/api/pro/kline/<ticker>", methods=["GET"])
def api_pro_kline(ticker: str):
    tf = request.args.get("tf", "1d")
    adjust = request.args.get("adjust", "qfq")
    return jsonify(pro_get_kline(ticker, tf=tf, adjust=adjust))


@app.route("/api/pro/quote/<ticker>", methods=["GET"])
def api_pro_quote(ticker: str):
    return jsonify(pro_get_quote_detail(ticker))


@app.route("/api/pro/intel/<ticker>", methods=["GET"])
def api_pro_intel(ticker: str):
    return jsonify(pro_get_ticker_intel(ticker))


@app.route("/api/pro/drawings/<ticker>", methods=["GET"])
def api_pro_drawings_list(ticker: str):
    return jsonify({"ok": True, "items": pro_list_drawings(ticker)})


@app.route("/api/pro/drawings/<ticker>", methods=["POST"])
def api_pro_drawings_upsert(ticker: str):
    body = request.get_json(silent=True) or {}
    saved = pro_upsert_drawing(ticker, body)
    return jsonify({"ok": True, "item": saved})


@app.route("/api/pro/drawings/<ticker>", methods=["DELETE"])
def api_pro_drawings_clear(ticker: str):
    pro_clear_drawings(ticker)
    return jsonify({"ok": True})


@app.route("/api/pro/drawings/<ticker>/<drawing_id>", methods=["DELETE"])
def api_pro_drawings_del(ticker: str, drawing_id: str):
    pro_delete_drawing(ticker, drawing_id)
    return jsonify({"ok": True, "deleted": drawing_id})


# ---------------------------------------------------------------------------
# LeoBiz v3.5 商业参谋 /advisor 无损容错挂载（失败绝不影响主站）
# ---------------------------------------------------------------------------
try:
    from business_ai.backend.flask_bridge import advisor_bp

    app.register_blueprint(advisor_bp)
except Exception as _adv_exc:  # pragma: no cover
    print(f"[LeoBiz] advisor_bp mount skipped: {_adv_exc}")


if __name__ == "__main__":
    print(f"\n🚀 LEO PULSE · 每日財經量化工作台已啟動！")
    print(f"   專屬網址：http://{HOST}:{PORT}/leo")
    print(f"   備用網址：http://{HOST}:{PORT}/")
    print(f"   LeoQuant 2 唯讀目錄：{LEOQUANT_DIR}")
    print(f"   每日自動跑批時間：{get_scheduler_status()['daily_run_time']}\n")
    app.run(host=HOST, port=PORT, debug=False, threaded=True)
