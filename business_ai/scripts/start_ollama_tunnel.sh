#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
OLLAMA_BIN="${OLLAMA_BIN:-$(command -v ollama || echo "$HOME/Applications/Ollama.app/Contents/Resources/ollama")}"
CF_BIN="${CLOUDFLARED_BIN:-$(command -v cloudflared || echo "$HOME/bin/cloudflared")}"

if [[ ! -x "$OLLAMA_BIN" ]]; then
  echo "❌ 未找到 ollama，请先安装 Ollama。"
  exit 1
fi
if [[ ! -x "$CF_BIN" ]]; then
  echo "❌ 未找到 cloudflared，请先安装 cloudflared。"
  exit 1
fi

if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  echo "🚀 正在启动本机 Ollama 服务..."
  nohup "$OLLAMA_BIN" serve >/tmp/ollama_leobiz.log 2>&1 &
  for _ in $(seq 1 20); do
    if curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

echo "🟢 本机 Ollama 已就绪，正在开启 Cloudflare 加密隧道..."
echo "提示：把下方输出的 https://xxxx.trycloudflare.com 填入 Render 环境变量 OLLAMA_BASE_URL 即可远程直连！"
exec "$CF_BIN" tunnel --url http://127.0.0.1:11434
