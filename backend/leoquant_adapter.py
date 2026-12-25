from __future__ import annotations

import json
import sys
import threading
import time
import traceback
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
import yfinance as yf

from backend.config import (
    DEFAULT_QUANT_PARAMS,
    LEOQUANT_DIR,
    LOGS_DIR,
    TECH_THEME_LABELS,
)
from backend.db import execute, executemany, load_cloud_snapshot, now_iso, query_all, query_one

_ENGINE_LOCK = threading.RLock()
_MODULE_CACHE: Optional[Any] = None
_BASE_DATA_CACHE: Optional[Dict[str, Any]] = None
_ACTIVE_RUNS: Dict[str, Dict[str, Any]] = {}


def _import_leo2() -> Any:
    """只讀導入原版 leo_quant_2.py，絕不修改原文件亦絕不調用 main()。"""
    global _MODULE_CACHE
    with _ENGINE_LOCK:
        if _MODULE_CACHE is not None:
            return _MODULE_CACHE
        if not LEOQUANT_DIR.exists():
            raise FileNotFoundError(f"搵唔到 LeoQuant 2 目錄：{LEOQUANT_DIR}")
        entry = LEOQUANT_DIR / "leo_quant_2.py"
        if not entry.exists():
            raise FileNotFoundError(f"搵唔到核心檔案：{entry}")
        leo_str = str(LEOQUANT_DIR)
        if leo_str not in sys.path:
            sys.path.insert(0, leo_str)
        import leo_quant_2 as l2  # type: ignore

        _MODULE_CACHE = l2
        return l2


def _get_base_data(log_fn: Optional[Callable[[str], None]] = None) -> Dict[str, Any]:
    """加載原版只讀本地緩存到記憶體（絕不寫回原 .pkl）。"""
    global _BASE_DATA_CACHE
    l2 = _import_leo2()
    with _ENGINE_LOCK:
        if _BASE_DATA_CACHE is None:
            if log_fn:
                log_fn("正在以只讀模式載入 LeoQuant 2 歷史本地緩存 (.pkl)...")
            _BASE_DATA_CACHE = l2.load_all_local_data()
            if log_fn:
                pc = _BASE_DATA_CACHE["pc"]
                log_fn(
                    f"已載入 {pc.shape[0]} 個交易日 ({pc.index.min().date()} ~ {pc.index.max().date()})，"
                    f"科技核心池 {len(_BASE_DATA_CACHE['tech_cols'])} 隻。"
                )
        # 返回獨立 DataFrame 拷貝，避免增量拼接污染基礎緩存
        d = _BASE_DATA_CACHE
        return {
            "po": d["po"],
            "pc": d["pc"].copy(),
            "mc": d["mc"],
            "ndx_c": d["ndx_c"].copy(),
            "qqq_on": d["qqq_on"],
            "qqq_in": d["qqq_in"],
            "def_o": d["def_o"],
            "def_c": d["def_c"].copy(),
            "rf_daily": d["rf_daily"].copy(),
            "tech_cols": list(d["tech_cols"]),
            "theme_map": dict(d["theme_map"]),
            "date_added_map": dict(d["date_added_map"]),
            "fund_by_ticker": d["fund_by_ticker"],
        }


def get_universe_info() -> Dict[str, Any]:
    """供其他服務讀取 LeoQuant 2 科技核心池與主題映射（只讀；雲端自動回退脫敏快照）。"""
    if not (LEOQUANT_DIR / "leo_quant_2.py").exists():
        snap = load_cloud_snapshot()
        u = (snap or {}).get("universe") or {}
        return {
            "tech_cols": list(u.get("tech_cols") or []),
            "theme_map": dict(u.get("theme_map") or {}),
            "pc_last_date": ((snap or {}).get("latest_run") or {}).get("signal_date"),
            "pc_tail": None,
            "ndx_c": None,
            "cloud_mode": True,
        }
    try:
        data = _get_base_data()
        return {
            "tech_cols": data["tech_cols"],
            "theme_map": data["theme_map"],
            "pc_last_date": data["pc"].index.max().strftime("%Y-%m-%d"),
            "pc_tail": data["pc"],
            "ndx_c": data["ndx_c"],
        }
    except Exception as exc:
        snap = load_cloud_snapshot()
        u = (snap or {}).get("universe") or {}
        return {
            "tech_cols": list(u.get("tech_cols") or []),
            "theme_map": dict(u.get("theme_map") or {}),
            "error": str(exc),
        }


def _normalize_yf_close(raw: Any, tickers: List[str]) -> pd.DataFrame:
    if raw is None or (isinstance(raw, pd.DataFrame) and raw.empty):
        return pd.DataFrame()
    if isinstance(raw.columns, pd.MultiIndex):
        if "Close" in raw.columns.get_level_values(0):
            close_df = raw["Close"].copy()
        elif "Adj Close" in raw.columns.get_level_values(0):
            close_df = raw["Adj Close"].copy()
        else:
            return pd.DataFrame()
    else:
        col = "Close" if "Close" in raw.columns else ("Adj Close" if "Adj Close" in raw.columns else None)
        if col is None:
            return pd.DataFrame()
        t_name = tickers[0] if tickers else "TICKER"
        close_df = raw[[col]].rename(columns={col: t_name})

    idx = pd.to_datetime(close_df.index, errors="coerce")
    if getattr(idx, "tz", None) is not None:
        idx = idx.tz_localize(None)
    close_df.index = idx.normalize()
    close_df = close_df[~close_df.index.isna()].sort_index()
    close_df = close_df.groupby(level=0).last()
    return close_df


def _chain_incremental_live_prices(
    data: Dict[str, Any], log_fn: Callable[[str], None]
) -> Tuple[int, str]:
    """透過 yfinance 只讀拉取最新收市價，於記憶體尾部增量拼接（原 .pkl 絕對唯讀）。"""
    pc: pd.DataFrame = data["pc"]
    ndx_c: pd.Series = data["ndx_c"]
    def_c: pd.DataFrame = data["def_c"]
    rf_daily: pd.Series = data["rf_daily"]
    tech_cols: List[str] = data["tech_cols"]

    last_cached_dt = pd.Timestamp(pc.index.max()).normalize()
    yf_tickers = sorted(set(tech_cols + ["QQQ", "^NDX", "GLD", "TLT", "IEF", "^IRX"]))
    log_fn(
        f"正在經 yfinance 增量同步 {last_cached_dt.date()} 之後嘅最新收市價（共 {len(yf_tickers)} 個標的）..."
    )

    try:
        # 分批下載減低超時及限流風險
        frames: List[pd.DataFrame] = []
        batch_size = 50
        for i in range(0, len(yf_tickers), batch_size):
            batch = yf_tickers[i : i + batch_size]
            raw = yf.download(
                batch,
                period="25d",
                interval="1d",
                auto_adjust=True,
                progress=False,
                threads=True,
            )
            df_b = _normalize_yf_close(raw, batch)
            if not df_b.empty:
                frames.append(df_b)

        if not frames:
            log_fn("警告：yfinance 未返回新數據，自動沿用原版緩存數據。")
            return 0, last_cached_dt.strftime("%Y-%m-%d")

        yf_close = pd.concat(frames, axis=1)
        yf_close = yf_close.loc[:, ~yf_close.columns.duplicated()]
        # 剔除完全無股價（例如僅有 ^IRX）或空行
        eq_cols_present = [c for c in tech_cols if c in yf_close.columns]
        if eq_cols_present:
            yf_close = yf_close[yf_close[eq_cols_present].notna().sum(axis=1) >= max(10, len(eq_cols_present) // 3)]

        new_dates = yf_close.index[yf_close.index > last_cached_dt]
        if len(new_dates) == 0:
            log_fn(f"本地緩存已經係最新交易日 ({last_cached_dt.date()})，無需拼接。")
            return 0, last_cached_dt.strftime("%Y-%m-%d")

        # 1) 拼接個股 + QQQ（保留未更新列以 ffill 承接）
        pc_add = pd.DataFrame(index=new_dates, columns=pc.columns, dtype=float)
        for col in yf_close.columns:
            if col in pc_add.columns:
                pc_add[col] = yf_close.loc[new_dates, col].astype(float)
        pc_merged = pd.concat([pc, pc_add], axis=0)
        # 僅向後補空值（ffill，絕不用 bfill）
        fill_cols = [c for c in set(tech_cols + ["QQQ", "^NDX"]) if c in pc_merged.columns]
        pc_merged[fill_cols] = pc_merged[fill_cols].ffill()
        data["pc"] = pc_merged

        # 2) 按重疊基準日收益率鏈式拼接 ndx_c（保證 30 年總回報序列尺度連續）
        if "^NDX" in yf_close.columns:
            s_ndx_yf = yf_close["^NDX"].dropna()
            overlap_ndx = s_ndx_yf.index[s_ndx_yf.index <= last_cached_dt]
            if len(overlap_ndx) > 0:
                base_dt = overlap_ndx[-1]
                base_yf = float(s_ndx_yf.loc[base_dt])
                base_hist = float(ndx_c.loc[:base_dt].dropna().iloc[-1])
                if base_yf > 0:
                    add_vals = s_ndx_yf.loc[s_ndx_yf.index > last_cached_dt] * (base_hist / base_yf)
                    data["ndx_c"] = pd.concat([ndx_c, add_vals]).reindex(pc_merged.index).ffill()
            else:
                data["ndx_c"] = ndx_c.reindex(pc_merged.index).ffill()
        else:
            data["ndx_c"] = ndx_c.reindex(pc_merged.index).ffill()

        # 3) 按重疊基準日收益率鏈式拼接避險 ETF（GLD / TLT / IEF）
        def_map = {"DEF_GOLD": "GLD", "DEF_LT_BOND": "TLT", "DEF_MT_BOND": "IEF"}
        def_add = pd.DataFrame(index=new_dates, columns=def_c.columns, dtype=float)
        for def_col, etf_sym in def_map.items():
            if def_col not in def_c.columns or etf_sym not in yf_close.columns:
                continue
            s_yf = yf_close[etf_sym].dropna()
            ov = s_yf.index[s_yf.index <= last_cached_dt]
            if len(ov) > 0:
                b_dt = ov[-1]
                b_yf = float(s_yf.loc[b_dt])
                b_hist_s = def_c[def_col].loc[:b_dt].dropna()
                if b_yf > 0 and not b_hist_s.empty:
                    b_hist = float(b_hist_s.iloc[-1])
                    scaled = s_yf.loc[s_yf.index > last_cached_dt] * (b_hist / b_yf)
                    for nd, val in scaled.items():
                        if nd in def_add.index:
                            def_add.loc[nd, def_col] = float(val)
        def_merged = pd.concat([def_c, def_add], axis=0).ffill()
        data["def_c"] = def_merged

        # 4) 拼接無風險利率 ^IRX
        rf_add = pd.Series(np.nan, index=new_dates, dtype=float)
        if "^IRX" in yf_close.columns:
            s_irx = yf_close["^IRX"].dropna()
            for nd in new_dates:
                if nd in s_irx.index:
                    v = float(s_irx.loc[nd])
                    if v > 0.5:
                        v = v / 100.0
                    rf_add.loc[nd] = float(np.clip(v, 0.0, 0.12)) / 252.0
        data["rf_daily"] = pd.concat([rf_daily, rf_add]).ffill().fillna(0.03 / 252.0)

        new_last = pd.Timestamp(data["pc"].index.max()).strftime("%Y-%m-%d")
        log_fn(
            f"增量拼接成功：新增 {len(new_dates)} 個交易日，最新信號日推進至 {new_last}（原緩存檔保持唯讀未改動）。"
        )
        return int(len(new_dates)), new_last
    except Exception as exc:
        log_fn(f"增量行情抓取異常，自動降級使用本地緩存：{exc}")
        return 0, last_cached_dt.strftime("%Y-%m-%d")


def _extract_pit_fundamentals(fund_map: Dict[str, pd.DataFrame], ticker: str, dt: pd.Timestamp) -> Tuple[Optional[float], Optional[float], Optional[float]]:
    rev_yoy, gm, roic = None, None, None
    g = fund_map.get(ticker)
    if g is None or g.empty:
        return rev_yoy, gm, roic
    try:
        hq = (
            g[g["available_date"] <= dt]
            .drop_duplicates("period_end", keep="last")
            .sort_values("period_end")
        )
        if len(hq) >= 5:
            r4 = float(hq.tail(4)["revenue"].sum())
            gp4 = float(hq.tail(4)["gross_profit"].sum())
            oi4 = float(hq.tail(4)["operating_income"].sum())
            r0 = float(hq.iloc[-5]["revenue"])
            if r0 > 0:
                rev_yoy = round(float(hq.iloc[-1]["revenue"]) / r0 - 1.0, 4)
            if r4 > 0:
                gm = round(gp4 / r4, 4)
            f_last = hq.iloc[-1]
            ic = (
                float(f_last.get("equity", 0) or 0)
                + float(f_last.get("total_debt", 0) or 0)
                - float(f_last.get("cash", 0) or 0)
            )
            if ic > 0:
                roic = round(float(np.clip((oi4 * 0.79) / ic, -0.5, 1.5)), 4)
    except Exception:
        pass
    return rev_yoy, gm, roic


def _safe_float(val: Any, digits: int = 4) -> Optional[float]:
    try:
        f = float(val)
        if not np.isfinite(f):
            return None
        return round(f, digits)
    except Exception:
        return None


def _sanitize_params(raw_params: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    out = dict(DEFAULT_QUANT_PARAMS)
    if not raw_params:
        return out
    bounds = {
        "w_tech": (0.0, 1.5, float),
        "w_qqq": (0.0, 1.5, float),
        "w_safe": (0.0, 2.0, float),
        "top_n": (3, 25, int),
        "max_gross": (0.5, 3.0, float),
        "de_hard_veto_gate": (0.05, 0.85, float),
        "qqq_ma_win": (50, 250, int),
    }
    for k, (lo, hi, cast_fn) in bounds.items():
        if k in raw_params and raw_params[k] not in (None, ""):
            try:
                v = cast_fn(raw_params[k])
                out[k] = max(lo, min(hi, v))
            except Exception:
                pass
    return out


def execute_quant_run(
    run_id: str,
    mode: str = "live_incremental",
    raw_params: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """同步執行一次 LeoQuant 2 只讀跑批並寫入 SQLite（一般由背景線程調用）。"""
    t0 = time.time()
    logs: List[str] = []
    params = _sanitize_params(raw_params)

    def log(msg: str) -> None:
        stamp = datetime.now().strftime("%H:%M:%S")
        line = f"[{stamp}] {msg}"
        logs.append(line)
        if run_id in _ACTIVE_RUNS:
            _ACTIVE_RUNS[run_id]["logs"] = list(logs)
            _ACTIVE_RUNS[run_id]["progress_msg"] = msg

    try:
        # 雲端保護模式：本機策略原碼不在雲端，改用最新脫敏快照 + 即時 yfinance 價格刷新
        if not (LEOQUANT_DIR / "leo_quant_2.py").exists():
            log("[Cloud Mode] 雲端安全保護環境：原版策略碼留存於本機，自動以脫敏快照與即時市場數據同步。")
            snap = load_cloud_snapshot()
            lr = (snap or {}).get("latest_run")
            if not lr:
                raise FileNotFoundError("雲端快照檔缺失，無法更新組合。")
            picks = lr.get("picks") or []
            tickers = [p["ticker"] for p in picks if p.get("ticker")]
            live_px: Dict[str, float] = {}
            try:
                raw = yf.download(tickers[:95], period="5d", progress=False, auto_adjust=True, threads=True)
                cdf = _normalize_yf_close(raw, tickers[:95])
                if not cdf.empty:
                    for col in cdf.columns:
                        s = cdf[col].dropna()
                        if not s.empty:
                            live_px[col] = round(float(s.iloc[-1]), 2)
                log(f"[Cloud Mode] 已同步 {len(live_px)} 隻標的即時收市價。")
            except Exception as yf_exc:
                log(f"[Cloud Mode] yfinance 暫時限流，沿用快照基準價：{str(yf_exc)[:80]}")

            sig_dt = lr.get("signal_date") or datetime.now().strftime("%Y-%m-%d")
            pick_rows = []
            for p in picks:
                tk = p.get("ticker")
                pick_rows.append((
                    run_id, sig_dt, tk, p.get("sleeve"), p.get("theme"),
                    int(bool(p.get("selected"))), int(bool(p.get("de_veto"))), int(bool(p.get("above_sma200"))),
                    p.get("target_weight"), live_px.get(tk, p.get("price")), p.get("score"),
                    p.get("m12_1"), p.get("m6"), p.get("m3"), p.get("vol_60d"), p.get("fip"),
                    p.get("near_hi"), p.get("sortino_252d"), p.get("z_de"), p.get("de_gate"),
                    p.get("pit_rev_yoy"), p.get("pit_gm"), p.get("pit_roic"),
                ))
            executemany(
                """
                INSERT INTO quant_picks (
                    run_id, signal_date, ticker, sleeve, theme, selected, de_veto, above_sma200,
                    target_weight, price, score, m12_1, m6, m3, vol_60d, fip, near_hi,
                    sortino_252d, z_de, de_gate, pit_rev_yoy, pit_gm, pit_roic
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                pick_rows,
            )
            run_meta = dict(lr.get("meta") or {})
            run_meta["cloud_mode"] = True
            dur = round(time.time() - t0, 2)
            log(f"[Cloud Mode] 快照組合與評分更新完成（耗時 {dur}s）。")
            execute(
                "UPDATE quant_runs SET signal_date=?, status='completed', duration_sec=?, meta_json=?, logs_text=?, error_text='' WHERE run_id=?",
                (sig_dt, dur, json.dumps(run_meta, ensure_ascii=False), "\n".join(logs), run_id),
            )
            try:
                from backend.wallet_service import rebalance_wallet
                rebalance_wallet(force=True)
                log("[Wallet] 已同步調倉 HK$15,000 模擬策略倉！")
                execute("UPDATE quant_runs SET logs_text=? WHERE run_id=?", ("\n".join(logs), run_id))
            except Exception:
                pass
            if run_id in _ACTIVE_RUNS:
                _ACTIVE_RUNS[run_id].update({"status": "completed", "meta": run_meta, "duration_sec": dur, "signal_date": sig_dt})
            return {"run_id": run_id, "status": "completed", "signal_date": sig_dt, "meta": run_meta, "duration_sec": dur}

        log(f"啟動 LeoQuant 2 引擎（模式：{mode} · 嚴格唯讀保護已啟用）")
        log(f"今次參數：{json.dumps(params, ensure_ascii=False)}")

        l2 = _import_leo2()
        data = _get_base_data(log_fn=log)

        added_days = 0
        if mode == "live_incremental":
            added_days, latest_dt_str = _chain_incremental_live_prices(data, log)
        else:
            latest_dt_str = pd.Timestamp(data["pc"].index.max()).strftime("%Y-%m-%d")
            log(f"使用嚴格原版緩存校驗模式，信號基準日：{latest_dt_str}")

        pc = data["pc"]
        dt = pd.Timestamp(pc.index[-1])
        log(f"正在計算 {dt.strftime('%Y-%m-%d')} 全量科技核心池多因子分數與司馬光德行門控...")

        with _ENGINE_LOCK:
            orig_cfg = dict(l2.CFG)
            try:
                for k in ["w_tech", "w_qqq", "w_safe", "top_n", "max_gross", "de_hard_veto_gate", "qqq_ma_win"]:
                    l2.CFG[k] = params[k]
                w_map, sig_df, meta = l2.compute_target_weights_at(
                    dt,
                    pc,
                    data["ndx_c"],
                    data["def_c"],
                    data["rf_daily"],
                    data["tech_cols"],
                    data["date_added_map"],
                )
            finally:
                # 無論成敗，必還原原模組 CFG
                l2.CFG.clear()
                l2.CFG.update(orig_cfg)

        fund_map = data["fund_by_ticker"]
        theme_map = data["theme_map"]
        etf_live_map = dict(l2.ETF_LIVE_MAP)
        etf_set = set(l2.ETF_SET)
        chosen_tech = set(meta.get("chosen_tech", []))

        pick_rows: List[tuple] = []
        # 1) ETF 引擎二、引擎三持倉（如觸發）
        for t, w in sorted(w_map.items(), key=lambda x: -x[1]):
            if t not in etf_set:
                continue
            disp_t = etf_live_map.get(t, t)
            sleeve = "引擎二·QQQ趨勢" if t == "QQQ_sim" else "引擎三·雙動量避險"
            px = None
            if disp_t in pc.columns and pd.notna(pc[disp_t].iloc[-1]):
                px = _safe_float(pc[disp_t].iloc[-1], 2)
            pick_rows.append(
                (
                    run_id,
                    dt.strftime("%Y-%m-%d"),
                    disp_t,
                    sleeve,
                    "etf_overlay",
                    1,
                    0,
                    1,
                    round(float(w), 4),
                    px,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                )
            )

        # 2) 全量 90 隻科技核心池因子打分（供篩選器使用）
        if sig_df is not None and not sig_df.empty:
            for t, sr in sig_df.iterrows():
                ticker = str(t)
                selected = 1 if ticker in chosen_tech or ticker in w_map else 0
                w_val = float(w_map.get(ticker, 0.0))
                rev_yoy, gm, roic = _extract_pit_fundamentals(fund_map, ticker, dt)
                de_veto = 1 if bool(sr.get("de_veto", False)) else 0
                above_200 = 1 if bool(sr.get("above_sma200", False)) else 0
                sleeve = "引擎一·科技龍頭" if selected else "科技池候選"
                pick_rows.append(
                    (
                        run_id,
                        dt.strftime("%Y-%m-%d"),
                        ticker,
                        sleeve,
                        theme_map.get(ticker, "tech"),
                        selected,
                        de_veto,
                        above_200,
                        round(w_val, 4),
                        _safe_float(sr.get("price"), 2),
                        _safe_float(sr.get("composite"), 1),
                        _safe_float(sr.get("m12_1"), 4),
                        _safe_float(sr.get("m6"), 4),
                        _safe_float(sr.get("m3"), 4),
                        _safe_float(sr.get("vol_60d"), 4),
                        _safe_float(sr.get("fip"), 4),
                        _safe_float(sr.get("near_hi"), 4),
                        _safe_float(sr.get("sortino_252d"), 3),
                        _safe_float(sr.get("z_de"), 3),
                        _safe_float(sr.get("de_gate"), 3),
                        rev_yoy,
                        gm,
                        roic,
                    )
                )

        run_meta = {
            "tech_gross": round(float(meta["tech_gross"]), 4),
            "qqq_gross": round(float(meta["qqq_gross"]), 4),
            "safe_gross": round(float(meta["safe_gross"]), 4),
            "total_gross": round(float(meta["total_gross"]), 4),
            "tech_pvol": round(float(meta["tech_pvol"]), 4),
            "in_bear_200": bool(meta["in_bear_200"]),
            "qqq_uptrend_150": bool(meta.get("qqq_meta", {}).get("in_uptrend", False)),
            "qqq_v_eff": round(float(meta.get("qqq_meta", {}).get("v_q", 0.20)), 4),
            "qqq_ma_level": _safe_float(meta.get("qqq_meta", {}).get("ma150"), 2),
            "ndx_close": _safe_float(meta.get("qqq_meta", {}).get("ndx_close"), 2),
            "n_scored_tech": int(len(sig_df)) if sig_df is not None else 0,
            "n_selected": int(len(w_map)),
            "added_live_days": added_days,
            "signal_date": dt.strftime("%Y-%m-%d"),
            "de_veto_count": int(sig_df["de_veto"].sum()) if (sig_df is not None and not sig_df.empty) else 0,
        }

        dur = round(time.time() - t0, 2)
        log(
            f"計算完成！總目標毛敞口 {run_meta['total_gross']*100:.1f}% "
            f"(科技 {run_meta['tech_gross']*100:.1f}% / QQQ {run_meta['qqq_gross']*100:.1f}% / 避險 {run_meta['safe_gross']*100:.1f}%)，"
            f"入選 {run_meta['n_selected']} 隻，全池評分 {run_meta['n_scored_tech']} 隻，耗時 {dur}s。"
        )
        log(f"結果已寫入 SQLite 歷史存檔 (run_id={run_id})。")

        executemany(
            """
            INSERT INTO quant_picks (
                run_id, signal_date, ticker, sleeve, theme, selected, de_veto, above_sma200,
                target_weight, price, score, m12_1, m6, m3, vol_60d, fip, near_hi,
                sortino_252d, z_de, de_gate, pit_rev_yoy, pit_gm, pit_roic
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            pick_rows,
        )
        logs_text = "\n".join(logs)
        execute(
            """
            UPDATE quant_runs
            SET signal_date = ?, status = 'completed', duration_sec = ?, meta_json = ?, logs_text = ?, error_text = ''
            WHERE run_id = ?
            """,
            (dt.strftime("%Y-%m-%d"), dur, json.dumps(run_meta, ensure_ascii=False), logs_text, run_id),
        )
        # 寫入日誌檔
        log_file = LOGS_DIR / f"leo2_{run_id}.log"
        log_file.write_text(logs_text, encoding="utf-8")

        # 自動同步調倉 HK$15,000 實時策略錢包（不影響核心策略輸出）
        try:
            from backend.wallet_service import rebalance_wallet

            rebalance_wallet(force=True)
            log("[Wallet] 已按最新 LeoQuant 2 信號自動實時調倉 HK$15,000 策略倉！")
            logs_text = "\n".join(logs)
            execute("UPDATE quant_runs SET logs_text = ? WHERE run_id = ?", (logs_text, run_id))
            log_file.write_text(logs_text, encoding="utf-8")
        except Exception as w_exc:
            log(f"[Wallet] 錢包自動調倉略過：{str(w_exc)[:120]}")

        result = {"run_id": run_id, "status": "completed", "signal_date": dt.strftime("%Y-%m-%d"), "meta": run_meta, "duration_sec": dur}
        if run_id in _ACTIVE_RUNS:
            _ACTIVE_RUNS[run_id].update({"status": "completed", "meta": run_meta, "duration_sec": dur, "signal_date": dt.strftime("%Y-%m-%d")})
        return result
    except Exception as exc:
        dur = round(time.time() - t0, 2)
        err_text = f"{exc}\n{traceback.format_exc()}"
        log(f"錯誤：運行失敗 — {exc}")
        logs_text = "\n".join(logs)
        execute(
            """
            UPDATE quant_runs
            SET status = 'failed', duration_sec = ?, logs_text = ?, error_text = ?
            WHERE run_id = ?
            """,
            (dur, logs_text, err_text, run_id),
        )
        if run_id in _ACTIVE_RUNS:
            _ACTIVE_RUNS[run_id].update({"status": "failed", "error": str(exc), "duration_sec": dur})
        return {"run_id": run_id, "status": "failed", "error": str(exc), "duration_sec": dur}


def trigger_run_async(mode: str = "live_incremental", raw_params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    run_id = datetime.now().strftime("%Y%m%d_%H%M%S_") + uuid.uuid4().hex[:6]
    params = _sanitize_params(raw_params)
    mode_clean = "cache_only" if mode == "cache_only" else "live_incremental"
    execute(
        """
        INSERT INTO quant_runs (run_id, created_at, signal_date, mode, status, duration_sec, params_json, meta_json, logs_text, error_text)
        VALUES (?, ?, '', ?, 'running', 0, ?, '{}', ?, '')
        """,
        (run_id, now_iso(), mode_clean, json.dumps(params, ensure_ascii=False), f"[{datetime.now().strftime('%H:%M:%S')}] 已排隊，準備啟動 LeoQuant 2..."),
    )
    _ACTIVE_RUNS[run_id] = {
        "run_id": run_id,
        "status": "running",
        "mode": mode_clean,
        "params": params,
        "logs": [f"[{datetime.now().strftime('%H:%M:%S')}] 已排隊，準備啟動 LeoQuant 2..."],
        "progress_msg": "正在啟動引擎...",
    }

    t = threading.Thread(
        target=execute_quant_run,
        args=(run_id, mode_clean, params),
        daemon=True,
        name=f"leo2-run-{run_id}",
    )
    t.start()
    return {"run_id": run_id, "status": "running", "mode": mode_clean, "params": params}


def get_run_status(run_id: str) -> Optional[Dict[str, Any]]:
    row = query_one("SELECT * FROM quant_runs WHERE run_id = ?", (run_id,))
    if not row:
        return None
    mem = _ACTIVE_RUNS.get(run_id)
    logs_list = mem["logs"] if (mem and row["status"] == "running") else [x for x in (row["logs_text"] or "").splitlines() if x]
    return {
        "run_id": row["run_id"],
        "created_at": row["created_at"],
        "signal_date": row["signal_date"],
        "mode": row["mode"],
        "status": row["status"],
        "duration_sec": row["duration_sec"],
        "params": json.loads(row["params_json"] or "{}"),
        "meta": json.loads(row["meta_json"] or "{}"),
        "logs": logs_list,
        "error": row["error_text"] or "",
    }


def list_runs(limit: int = 30) -> List[Dict[str, Any]]:
    rows = query_all(
        "SELECT run_id, created_at, signal_date, mode, status, duration_sec, params_json, meta_json FROM quant_runs ORDER BY created_at DESC LIMIT ?",
        (limit,),
    )
    out = []
    for r in rows:
        meta = json.loads(r["meta_json"] or "{}")
        out.append(
            {
                "run_id": r["run_id"],
                "created_at": r["created_at"],
                "signal_date": r["signal_date"],
                "mode": r["mode"],
                "status": r["status"],
                "duration_sec": r["duration_sec"],
                "params": json.loads(r["params_json"] or "{}"),
                "meta": meta,
            }
        )
    return out


def get_run_detail(run_id: str, live_price_map: Optional[Dict[str, float]] = None) -> Optional[Dict[str, Any]]:
    row = query_one("SELECT * FROM quant_runs WHERE run_id = ?", (run_id,))
    if not row:
        return None
    picks = query_all(
        """
        SELECT * FROM quant_picks WHERE run_id = ?
        ORDER BY selected DESC, target_weight DESC, COALESCE(score, -999) DESC
        """,
        (run_id,),
    )
    positions = []
    universe = []
    for p in picks:
        item = dict(p)
        item["theme_label"] = TECH_THEME_LABELS.get(item.get("theme") or "tech", item.get("theme") or "")
        item["selected"] = bool(item.get("selected"))
        item["de_veto"] = bool(item.get("de_veto"))
        item["above_sma200"] = bool(item.get("above_sma200"))
        # 計算選入價至今漲跌幅（用於歷史回溯）
        if live_price_map and item["ticker"] in live_price_map and item.get("price"):
            cur_px = live_price_map[item["ticker"]]
            if cur_px and item["price"] > 0:
                item["current_price"] = round(float(cur_px), 2)
                item["since_pick_ret"] = round((float(cur_px) / float(item["price"])) - 1.0, 4)
        universe.append(item)
        if item["selected"]:
            positions.append(item)

    return {
        "run_id": row["run_id"],
        "created_at": row["created_at"],
        "signal_date": row["signal_date"],
        "mode": row["mode"],
        "status": row["status"],
        "duration_sec": row["duration_sec"],
        "params": json.loads(row["params_json"] or "{}"),
        "meta": json.loads(row["meta_json"] or "{}"),
        "logs": [x for x in (row["logs_text"] or "").splitlines() if x],
        "error": row["error_text"] or "",
        "positions": positions,
        "universe": universe,
    }


def get_latest_completed_run(live_price_map: Optional[Dict[str, float]] = None) -> Optional[Dict[str, Any]]:
    row = query_one(
        "SELECT run_id FROM quant_runs WHERE status = 'completed' ORDER BY created_at DESC LIMIT 1"
    )
    if not row:
        return None
    return get_run_detail(row["run_id"], live_price_map=live_price_map)


def get_backtest_summary() -> Dict[str, Any]:
    """只讀讀取原版 30 年權威回測結果 JSON（雲端自動回退脫敏快照）。"""
    p = LEOQUANT_DIR / "output_leo_quant_2" / "leo_quant_2_results.json"
    if not p.exists():
        snap = load_cloud_snapshot()
        bt = (snap or {}).get("backtest_summary")
        if bt:
            return {**bt, "source_mode": "cloud_snapshot"}
        return {"available": False, "message": "未找到原版回測報告檔案"}
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        return {
            "available": True,
            "period": raw.get("period"),
            "trading_days": raw.get("trading_days"),
            "leak_checks": raw.get("leak_checks", []),
            "horizons": raw.get("horizons", {}),
            "stress_results": raw.get("stress_results", {}),
            "annual_returns": raw.get("annual_returns", [])[-10:],
            "config": raw.get("config", {}),
            "source_file": str(p),
        }
    except Exception as exc:
        return {"available": False, "message": str(exc)}
