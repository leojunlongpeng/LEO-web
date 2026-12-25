#!/usr/bin/env /usr/bin/python3
# -*- coding: utf-8 -*-
"""
一鍵將本機 Futu OpenD 實盤即時盈虧（嚴格脫敏，僅單位淨值與百分比）推送到雲端網站。
用法：
  /usr/bin/python3 scripts/sync_opend_to_cloud.py --once
  /usr/bin/python3 scripts/sync_opend_to_cloud.py --daemon --interval 60
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
import time
import urllib.request
from datetime import datetime
from pathlib import Path

BRIDGE_PATH = Path("/Users/leo/Downloads/闲杂goog/quant-portfolio/futu_bridge/futu_sync.py")
DEFAULT_CLOUD_URL = os.environ.get("LEO_CLOUD_URL", "https://leo-peng.onrender.com")


def load_bridge():
    if not BRIDGE_PATH.exists():
        raise FileNotFoundError(f"找不到本機橋接檔：{BRIDGE_PATH}")
    spec = importlib.util.spec_from_file_location("leo_futu_bridge", str(BRIDGE_PATH))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def push(url: str, payload: dict, token: str = "") -> str:
    endpoint = url.rstrip("/") + "/api/opend/sync"
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {"Content-Type": "application/json", "User-Agent": "LeoOpenDSync/1.0"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(endpoint, data=body, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read().decode("utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Push sanitized live Futu OpenD PnL to LEO web")
    parser.add_argument("--url", default=DEFAULT_CLOUD_URL, help="Target website base URL")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=11111)
    parser.add_argument("--once", action="store_true", help="Push once and exit")
    parser.add_argument("--daemon", action="store_true", help="Keep pushing periodically")
    parser.add_argument("--interval", type=int, default=60, help="Seconds between syncs")
    args = parser.parse_args()

    token = os.environ.get("OPEND_SYNC_TOKEN", "").strip()
    mod = load_bridge()

    def run_one():
        snap = mod.collect_snapshot(host=args.host, port=args.port)
        mod.assert_no_forbidden_keys(snap)
        resp = push(args.url, snap, token=token)
        s = snap["snapshot"]
        print(f"[{datetime.now().strftime('%H:%M:%S')}] synced -> {args.url} | NAV={s['unit_nav']} today={s['today_return_pct']:+.2f}% holdings={s['holdings_count']} | {resp}")

    if args.daemon and not args.once:
        print(f"🚀 啟動 OpenD 雲端實時同步守護進程 -> {args.url} (每 {args.interval}s)")
        while True:
            try:
                run_one()
            except Exception as exc:
                print(f"[{datetime.now().strftime('%H:%M:%S')}] sync error: {exc}", file=sys.stderr)
            time.sleep(max(15, args.interval))
    else:
        run_one()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
