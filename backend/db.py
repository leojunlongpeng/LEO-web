from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime
from typing import Any, Dict, List, Optional

from backend.config import CLOUD_SNAPSHOT_PATH, DB_PATH

_lock = threading.RLock()
_conn: Optional[sqlite3.Connection] = None
_snapshot_cache: Optional[Dict[str, Any]] = None


def load_cloud_snapshot() -> Optional[Dict[str, Any]]:
    global _snapshot_cache
    if _snapshot_cache is not None:
        return _snapshot_cache
    if not CLOUD_SNAPSHOT_PATH.exists():
        return None
    try:
        _snapshot_cache = json.loads(CLOUD_SNAPSHOT_PATH.read_text(encoding="utf-8"))
        return _snapshot_cache
    except Exception:
        return None


def now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def get_conn() -> sqlite3.Connection:
    global _conn
    with _lock:
        if _conn is None:
            DB_PATH.parent.mkdir(parents=True, exist_ok=True)
            _conn = sqlite3.connect(str(DB_PATH), check_same_thread=False, timeout=30.0)
            _conn.row_factory = sqlite3.Row
            _conn.execute("PRAGMA journal_mode=WAL;")
            _conn.execute("PRAGMA synchronous=NORMAL;")
            _conn.execute("PRAGMA foreign_keys=ON;")
        return _conn


def init_db() -> None:
    conn = get_conn()
    with _lock:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS news_items (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                summary TEXT,
                url TEXT,
                source TEXT,
                language TEXT,
                theme TEXT,
                importance INTEGER DEFAULT 1,
                tickers_json TEXT DEFAULT '[]',
                published_at TEXT,
                fetched_at TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_news_pub ON news_items(published_at DESC);
            CREATE INDEX IF NOT EXISTS idx_news_theme ON news_items(theme);

            CREATE TABLE IF NOT EXISTS quant_runs (
                run_id TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                signal_date TEXT,
                mode TEXT,
                status TEXT NOT NULL,
                duration_sec REAL DEFAULT 0,
                params_json TEXT DEFAULT '{}',
                meta_json TEXT DEFAULT '{}',
                logs_text TEXT DEFAULT '',
                error_text TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_quant_runs_created ON quant_runs(created_at DESC);

            CREATE TABLE IF NOT EXISTS quant_picks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                run_id TEXT NOT NULL,
                signal_date TEXT,
                ticker TEXT NOT NULL,
                sleeve TEXT,
                theme TEXT,
                selected INTEGER DEFAULT 0,
                de_veto INTEGER DEFAULT 0,
                above_sma200 INTEGER DEFAULT 0,
                target_weight REAL DEFAULT 0,
                price REAL,
                score REAL,
                m12_1 REAL,
                m6 REAL,
                m3 REAL,
                vol_60d REAL,
                fip REAL,
                near_hi REAL,
                sortino_252d REAL,
                z_de REAL,
                de_gate REAL,
                pit_rev_yoy REAL,
                pit_gm REAL,
                pit_roic REAL,
                FOREIGN KEY (run_id) REFERENCES quant_runs(run_id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_picks_run ON quant_picks(run_id);
            CREATE INDEX IF NOT EXISTS idx_picks_ticker ON quant_picks(ticker);

            CREATE TABLE IF NOT EXISTS watchlist (
                ticker TEXT PRIMARY KEY,
                name TEXT,
                theme TEXT,
                added_at TEXT NOT NULL,
                added_price REAL,
                note TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS screener_presets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT UNIQUE NOT NULL,
                filters_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS kv_cache (
                key TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS wallet_state (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                initial_capital_hkd REAL NOT NULL DEFAULT 50000.0,
                strategy_alloc_hkd REAL NOT NULL DEFAULT 15000.0,
                cash_reserve_hkd REAL NOT NULL DEFAULT 35000.0,
                spent_wardrobe_hkd REAL NOT NULL DEFAULT 0.0,
                realized_pnl_hkd REAL NOT NULL DEFAULT 0.0,
                fx_usd_hkd REAL NOT NULL DEFAULT 7.78,
                last_run_id TEXT DEFAULT '',
                last_rebalance_at TEXT,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS wallet_positions (
                ticker TEXT PRIMARY KEY,
                sleeve TEXT,
                theme TEXT,
                target_weight REAL DEFAULT 0,
                shares REAL DEFAULT 0,
                entry_price_usd REAL DEFAULT 0,
                entry_fx REAL DEFAULT 7.78,
                entry_cost_hkd REAL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS wardrobe_orders (
                order_id TEXT PRIMARY KEY,
                item_id TEXT NOT NULL,
                item_name TEXT NOT NULL,
                size TEXT NOT NULL DEFAULT 'M',
                swatch_name TEXT DEFAULT '',
                price_hkd REAL NOT NULL,
                card_img TEXT DEFAULT '',
                status TEXT NOT NULL DEFAULT 'completed',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_wardrobe_orders_created ON wardrobe_orders(created_at DESC);

            CREATE TABLE IF NOT EXISTS bookings (
                booking_id TEXT PRIMARY KEY,
                event_title TEXT NOT NULL,
                session_label TEXT NOT NULL,
                session_date TEXT NOT NULL,
                tier_id TEXT NOT NULL,
                tier_name TEXT NOT NULL,
                seat_zone TEXT NOT NULL,
                seat_codes_json TEXT NOT NULL DEFAULT '[]',
                quantity INTEGER NOT NULL DEFAULT 1,
                unit_price_hkd REAL NOT NULL,
                promo_code TEXT DEFAULT '',
                discount_hkd REAL NOT NULL DEFAULT 0,
                total_hkd REAL NOT NULL,
                guest_name TEXT NOT NULL,
                guest_email TEXT NOT NULL,
                guest_phone TEXT NOT NULL,
                company TEXT DEFAULT '',
                dietary_note TEXT DEFAULT '',
                status TEXT NOT NULL DEFAULT 'confirmed',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_bookings_created ON bookings(created_at DESC);

            CREATE TABLE IF NOT EXISTS concierge_inquiries (
                inquiry_id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL,
                topic TEXT NOT NULL,
                message TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS backtest_history (
                bt_id TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                start_date TEXT NOT NULL,
                end_date TEXT NOT NULL,
                benchmark TEXT NOT NULL,
                params_json TEXT NOT NULL,
                kpis_json TEXT NOT NULL,
                curve_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_bt_hist_created ON backtest_history(created_at DESC);

            CREATE TABLE IF NOT EXISTS kline_cache (
                cache_key TEXT PRIMARY KEY,
                ticker TEXT NOT NULL,
                timeframe TEXT NOT NULL,
                adjust TEXT NOT NULL,
                source TEXT NOT NULL,
                bars_json TEXT NOT NULL,
                meta_json TEXT DEFAULT '{}',
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_kline_ticker ON kline_cache(ticker);

            CREATE TABLE IF NOT EXISTS chart_drawings (
                id TEXT PRIMARY KEY,
                ticker TEXT NOT NULL,
                timeframe TEXT NOT NULL DEFAULT 'ALL',
                tool_type TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_drawings_ticker ON chart_drawings(ticker);
            """
        )

        # 安全遷移 news_items.market / image_url / full_content 欄位（不影響舊數據）
        for col_sql in (
            "ALTER TABLE news_items ADD COLUMN market TEXT DEFAULT 'us_semi'",
            "ALTER TABLE news_items ADD COLUMN image_url TEXT DEFAULT ''",
            "ALTER TABLE news_items ADD COLUMN full_content TEXT DEFAULT ''",
        ):
            try:
                conn.execute(col_sql)
            except sqlite3.OperationalError:
                pass
        conn.execute("CREATE INDEX IF NOT EXISTS idx_news_market ON news_items(market);")

        # 初始化 HK$50,000 / HK$15,000 模擬錢包帳戶
        conn.execute(
            """
            INSERT OR IGNORE INTO wallet_state (
                id, initial_capital_hkd, strategy_alloc_hkd, cash_reserve_hkd,
                spent_wardrobe_hkd, realized_pnl_hkd, fx_usd_hkd,
                last_run_id, last_rebalance_at, updated_at
            ) VALUES (1, 50000.0, 15000.0, 35000.0, 0.0, 0.0, 7.78, '', NULL, ?)
            """,
            (now_iso(),),
        )

        # 預設 3 個粵語篩選方案
        default_presets = [
            (
                "LEO2 官方精選組合",
                {"selectedOnly": True, "excludeVeto": False, "aboveSma200": False},
            ),
            (
                "高動量穩健科技龍頭",
                {
                    "minScore": 70,
                    "maxVol60": 0.45,
                    "minDeGate": 0.75,
                    "aboveSma200": True,
                    "excludeVeto": True,
                },
            ),
            (
                "AI 算力及高增長軟件",
                {
                    "themes": ["ai_compute_gpu", "ai_software_saas", "ai_cloud_platform"],
                    "minRevYoy": 0.15,
                    "excludeVeto": True,
                },
            ),
        ]
        for pname, pfilters in default_presets:
            conn.execute(
                """
                INSERT OR IGNORE INTO screener_presets (name, filters_json, created_at)
                VALUES (?, ?, ?)
                """,
                (pname, json.dumps(pfilters, ensure_ascii=False), now_iso()),
            )

        # 雲端首次啟動自動由脫敏快照導入最新選股結果（零白屏、零 500）
        done_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM quant_runs WHERE status='completed'").fetchone()["cnt"]
        if not done_cnt:
            snap = load_cloud_snapshot()
            lr = (snap or {}).get("latest_run")
            if lr and lr.get("run_id"):
                conn.execute(
                    """
                    INSERT OR IGNORE INTO quant_runs (
                        run_id, created_at, signal_date, mode, status, duration_sec,
                        params_json, meta_json, logs_text, error_text
                    ) VALUES (?, ?, ?, ?, 'completed', ?, ?, ?, ?, '')
                    """,
                    (
                        lr["run_id"],
                        lr.get("created_at") or now_iso(),
                        lr.get("signal_date") or "",
                        "cloud_snapshot",
                        float(lr.get("duration_sec") or 0.5),
                        json.dumps(lr.get("params") or {}, ensure_ascii=False),
                        json.dumps(lr.get("meta") or {}, ensure_ascii=False),
                        "\n".join(lr.get("logs") or []),
                    ),
                )
                pick_cols = (
                    "run_id", "signal_date", "ticker", "sleeve", "theme", "selected",
                    "de_veto", "above_sma200", "target_weight", "price", "score",
                    "m12_1", "m6", "m3", "vol_60d", "fip", "near_hi", "sortino_252d",
                    "z_de", "de_gate", "pit_rev_yoy", "pit_gm", "pit_roic",
                )
                seq = []
                for p in (lr.get("picks") or []):
                    seq.append((lr["run_id"], *[p.get(c) for c in pick_cols[1:]]))
                if seq:
                    conn.executemany(
                        f"INSERT INTO quant_picks ({','.join(pick_cols)}) VALUES ({','.join(['?']*len(pick_cols))})",
                        seq,
                    )
        conn.commit()


def set_cache(key: str, payload: Any) -> None:
    conn = get_conn()
    with _lock:
        conn.execute(
            """
            INSERT INTO kv_cache (key, payload_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET payload_json=excluded.payload_json, updated_at=excluded.updated_at
            """,
            (key, json.dumps(payload, ensure_ascii=False), now_iso()),
        )
        conn.commit()


def get_cache(key: str) -> Optional[Dict[str, Any]]:
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT payload_json, updated_at FROM kv_cache WHERE key = ?", (key,)
        ).fetchone()
    if not row:
        return None
    try:
        return {"data": json.loads(row["payload_json"]), "updated_at": row["updated_at"]}
    except Exception:
        return None


def row_to_dict(row: sqlite3.Row) -> Dict[str, Any]:
    return {k: row[k] for k in row.keys()}


def query_all(sql: str, params: tuple = ()) -> List[Dict[str, Any]]:
    conn = get_conn()
    with _lock:
        rows = conn.execute(sql, params).fetchall()
    return [row_to_dict(r) for r in rows]


def query_one(sql: str, params: tuple = ()) -> Optional[Dict[str, Any]]:
    conn = get_conn()
    with _lock:
        row = conn.execute(sql, params).fetchone()
    return row_to_dict(row) if row else None


def execute(sql: str, params: tuple = ()) -> int:
    conn = get_conn()
    with _lock:
        cur = conn.execute(sql, params)
        conn.commit()
        return int(cur.lastrowid or 0)


def executemany(sql: str, seq: List[tuple]) -> None:
    if not seq:
        return
    conn = get_conn()
    with _lock:
        conn.executemany(sql, seq)
        conn.commit()
