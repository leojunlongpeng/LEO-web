#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
export PATH="$HOME/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
OLLAMA_RUNTIME_DIR="$ROOT_DIR/business_ai/runtime/ollama"
export OLLAMA_MODELS="${OLLAMA_MODELS:-$OLLAMA_RUNTIME_DIR/models}"
export OLLAMA_HOME_DIR="${OLLAMA_HOME_DIR:-$OLLAMA_RUNTIME_DIR/home}"
export OLLAMA_FLASH_ATTENTION=1
export OLLAMA_KV_CACHE_TYPE=q8_0
mkdir -p "$OLLAMA_MODELS" "$OLLAMA_HOME_DIR"

CF_BIN="${CLOUDFLARED_BIN:-$(command -v cloudflared || echo "$HOME/bin/cloudflared")}"
if [[ -z "${OLLAMA_BIN:-}" ]]; then
  for cand in \
    "$ROOT_DIR/business_ai/runtime/ollama/bin/ollama" \
    "$(command -v ollama 2>/dev/null || true)" \
    "$HOME/bin/ollama" \
    "/opt/homebrew/bin/ollama" \
    "/usr/local/bin/ollama" \
    "$HOME/Applications/Ollama.app/Contents/Resources/ollama"; do
    if [[ -n "$cand" && -x "$cand" ]]; then OLLAMA_BIN="$cand"; break; fi
  done
fi
OLLAMA_BIN="${OLLAMA_BIN:-$HOME/bin/ollama}"
if [[ ! -x "$CF_BIN" ]]; then
  echo "❌ 未找到 cloudflared，请先安装 cloudflared。"
  exit 1
fi

if [[ -f "$ROOT_DIR/.env" ]]; then
  # .env may contain non-shell values; read only the tunnel-related keys safely.
  for key in ADVISOR_TUNNEL_SECRET ADVISOR_TOKEN_SECRET RENDER_ADVISOR_URL; do
    if [[ -z "${!key:-}" ]]; then
      val="$(grep -E "^${key}=" "$ROOT_DIR/.env" | head -n 1 | cut -d= -f2- | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//' || true)"
      if [[ -n "$val" ]]; then
        export "${key}=${val}"
      fi
    fi
  done
fi

if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  if [[ -x "$OLLAMA_BIN" ]] || command -v ollama >/dev/null 2>&1; then
    echo "🚀 正在启动本机 Ollama 服务（flash attention + q8_0 KV cache）..."
    nohup env HOME="$OLLAMA_HOME_DIR" OLLAMA_HOST=127.0.0.1:11434 OLLAMA_MODELS="$OLLAMA_MODELS" \
      OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0 \
      "${OLLAMA_BIN:-ollama}" serve >/tmp/ollama_leobiz.log 2>&1 &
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

# Background watcher automatically registers the new trycloudflare.com URL to Render.
# Render may use ADVISOR_TUNNEL_SECRET, ADVISOR_TOKEN_SECRET, or its code default.
RENDER_URL="${RENDER_ADVISOR_URL:-https://leo-peng.onrender.com}"
(
  for _ in $(seq 1 60); do
    URL="$(grep -oE 'https://[a-zA-Z0-9.-]+\.trycloudflare\.com' "$TUNNEL_LOG" 2>/dev/null | head -n 1 || true)"
    if [[ -n "$URL" ]] && grep -q "Registered tunnel connection" "$TUNNEL_LOG" 2>/dev/null; then
      echo "🔗 检测到活跃隧道: $URL -> 正在热注册至 $RENDER_URL ..."
      for SECRET in "${ADVISOR_TUNNEL_SECRET:-}" "${ADVISOR_TOKEN_SECRET:-}" "leobiz-v35-local-hmac-secret-change-in-prod"; do
        [[ -z "$SECRET" ]] && continue
        RESP="$(curl -sS --max-time 20 -X POST "$RENDER_URL/api/advisor/register-tunnel" \
          -H "Content-Type: application/json" \
          -H "X-Tunnel-Secret: $SECRET" \
          -d "{\"ollama_base_url\":\"$URL\"}" 2>/dev/null || true)"
        if printf '%s' "$RESP" | grep -q '"ok":true'; then
          echo "✅ 隧道已成功注册至 Render"
          break
        fi
      done
      break
    fi
    sleep 1
  done
) &

exec "$CF_BIN" tunnel --protocol quic --url http://127.0.0.1:11434 --http-host-header localhost:11434 2>&1 | tee "$TUNNEL_LOG"
