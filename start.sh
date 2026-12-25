#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

PYTHON_BIN="/usr/bin/python3"
if ! "$PYTHON_BIN" -c "import flask, pandas, numpy, yfinance" >/dev/null 2>&1; then
  PYTHON_BIN="$(command -v python3)"
fi

HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8880}"

echo "============================================================"
echo "  🚀 啟動 LEO PULSE · 每日財經量化工作台 (粵語版)"
echo "  🌐 專屬網址：http://${HOST}:${PORT}/leo"
echo "  ⏰ 每日自動跑批時間：08:00"
echo "  🔒 LeoQuant 2 原碼：嚴格唯讀保護"
echo "============================================================"

exec "$PYTHON_BIN" -m backend.app
