#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
export PATH="$HOME/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

CF_BIN="${CLOUDFLARED_BIN:-$(command -v cloudflared || echo "$HOME/bin/cloudflared")}"
if [[ ! -x "$CF_BIN" ]]; then
  echo "❌ 未找到 cloudflared，请先安装 cloudflared。"
  exit 1
fi

if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  if command -v ollama >/dev/null 2>&1; then
    echo "🚀 正在启动本机 Ollama 服务..."
    nohup ollama serve >/tmp/ollama_leobiz.log 2>&1 &
  elif [[ -x "$HOME/.leobiz_mlx_venv/bin/python" ]]; then
    echo "🚀 正在启动 Apple Silicon 原生 LeoBiz MLX 本地服务..."
    nohup "$HOME/.leobiz_mlx_venv/bin/python" "$ROOT_DIR/business_ai/scripts/leobiz_local_mlx_server.py" >/tmp/leobiz_mlx_server.log 2>&1 &
  else
    echo "❌ 未找到 ollama 或 ~/.leobiz_mlx_venv。"
    exit 1
  fi
  for _ in $(seq 1 30); do
    if curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

echo "🟢 LeoBiz 本地专属模型已就绪，正在开启 Cloudflare 加密隧道..."
echo "提示：把下方输出的 https://xxxx.trycloudflare.com 填入 Render 环境变量 OLLAMA_BASE_URL 即可远程直连！"
exec "$CF_BIN" tunnel --url http://127.0.0.1:11434
