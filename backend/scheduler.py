from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta
from typing import Any, Dict

from backend.config import DAILY_RUN_TIME, ENABLE_SCHEDULER, NEWS_REFRESH_MINUTES
from backend.db import get_cache, query_one, set_cache
from backend.leoquant_adapter import trigger_run_async
from backend.news_service import refresh_news

_STARTED = False
_LOCK = threading.Lock()
_STATUS: Dict[str, Any] = {
    "enabled": ENABLE_SCHEDULER,
    "daily_run_time": DAILY_RUN_TIME,
    "news_interval_min": NEWS_REFRESH_MINUTES,
    "last_auto_quant_date": None,
    "last_auto_news_ts": None,
    "next_quant_run_at": None,
}


def _parse_hhmm(hhmm: str) -> tuple:
    try:
        parts = hhmm.strip().split(":")
        return max(0, min(23, int(parts[0]))), max(0, min(59, int(parts[1])))
    except Exception:
        return 8, 0


def _compute_next_run(hhmm: str) -> str:
    h, m = _parse_hhmm(hhmm)
    now = datetime.now()
    nxt = now.replace(hour=h, minute=m, second=0, microsecond=0)
    if nxt <= now:
        nxt = nxt + timedelta(days=1)
    return nxt.strftime("%Y-%m-%d %H:%M")


def _scheduler_loop() -> None:
    target_h, target_m = _parse_hhmm(DAILY_RUN_TIME)
    last_news_epoch = 0.0

    # 讀取過往自動跑批日期，避免重啟同日重複觸發
    saved = get_cache("scheduler_last_quant_date")
    last_quant_date = saved["data"] if saved else None
    _STATUS["last_auto_quant_date"] = last_quant_date

    # 啟動預熱：若本地完全冇新聞或完全冇 LeoQuant 2 跑批記錄，自動背景執行一次
    try:
        news_cnt = (query_one("SELECT COUNT(*) AS cnt FROM news_items") or {}).get("cnt", 0)
        if not news_cnt:
            refresh_news()
            last_news_epoch = time.time()
            _STATUS["last_auto_news_ts"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        pass

    try:
        run_cnt = (query_one("SELECT COUNT(*) AS cnt FROM quant_runs WHERE status='completed'") or {}).get("cnt", 0)
        if not run_cnt:
            trigger_run_async(mode="live_incremental")
    except Exception:
        pass

    while True:
        now = datetime.now()
        _STATUS["next_quant_run_at"] = _compute_next_run(DAILY_RUN_TIME)

        # 1) 每日定時 08:00 自動跑一次 LeoQuant 2 存檔
        today_str = now.strftime("%Y-%m-%d")
        if now.hour == target_h and now.minute >= target_m and last_quant_date != today_str:
            last_quant_date = today_str
            _STATUS["last_auto_quant_date"] = today_str
            set_cache("scheduler_last_quant_date", today_str)
            try:
                trigger_run_async(mode="live_incremental")
            except Exception:
                pass

        # 2) 每 N 分鐘自動增量刷新財經新聞
        if (time.time() - last_news_epoch) >= max(5, NEWS_REFRESH_MINUTES) * 60:
            last_news_epoch = time.time()
            try:
                refresh_news()
                _STATUS["last_auto_news_ts"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            except Exception:
                pass

        time.sleep(30)


def start_scheduler() -> None:
    global _STARTED
    if not ENABLE_SCHEDULER:
        return
    with _LOCK:
        if _STARTED:
            return
        _STARTED = True
        _STATUS["next_quant_run_at"] = _compute_next_run(DAILY_RUN_TIME)
        t = threading.Thread(target=_scheduler_loop, daemon=True, name="leo-scheduler")
        t.start()


def get_scheduler_status() -> Dict[str, Any]:
    _STATUS["next_quant_run_at"] = _compute_next_run(DAILY_RUN_TIME)
    return dict(_STATUS)
