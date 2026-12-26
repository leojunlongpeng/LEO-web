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

if [[ -f "$ROOT_DIR/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
  set +a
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

TUNNEL_LOG="/tmp/leobiz_cloudflared.log"
rm -f "$TUNNEL_LOG"
echo "🟢 LeoBiz 本地专属模型已就绪，正在开启 Cloudflare QUIC 加密隧道并自动热注册至 Render..."

# Background watcher automatically registers the new trycloudflare.com URL to Render
REGISTER_SECRET="${ADVISOR_TUNNEL_SECRET:-${ADVISOR_TOKEN_SECRET:-}}"
RENDER_URL="${RENDER_ADVISOR_URL:-https://leo-peng.onrender.com}"
if [[ -n "$REGISTER_SECRET" ]]; then
  (
    for _ in $(seq 1 40); do
      URL="$(grep -oE 'https://[a-zA-Z0-9.-]+\.trycloudflare\.com' "$TUNNEL_LOG" 2>/dev/null | head -n 1 || true)"
      if [[ -n "$URL" ]] && grep -q "Registered tunnel connection" "$TUNNEL_LOG" 2>/dev/null; then
        echo "🔗 检测到活跃隧道: $URL -> 正在热注册至 $RENDER_URL ..."
        curl -sS --max-time 15 -X POST "$RENDER_URL/api/advisor/register-tunnel" \
          -H "Content-Type: application/json" \
          -H "X-Tunnel-Secret: $REGISTER_SECRET" \
          -d "{\"ollama_base_url\":\"$URL\"}" || true
        echo ""
        break
      fi
      sleep 1
    done
  ) &
fi

exec "$CF_BIN" tunnel --protocol quic --url http://127.0.0.1:11434 2>&1 | tee "$TUNNEL_LOG"
