#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
MODELS_DIR="$ROOT_DIR/business_ai/models"
MLX_VENV="$HOME/.leobiz_mlx_venv"
export PATH="$HOME/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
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
OLLAMA_HOST="${OLLAMA_HOST:-127.0.0.1:11434}"
OLLAMA_RUNTIME_DIR="$ROOT_DIR/business_ai/runtime/ollama"
OLLAMA_MODELS="${OLLAMA_MODELS:-$OLLAMA_RUNTIME_DIR/models}"
OLLAMA_HOME_DIR="${OLLAMA_HOME_DIR:-$OLLAMA_RUNTIME_DIR/home}"
mkdir -p "$OLLAMA_MODELS" "$OLLAMA_HOME_DIR"
export OLLAMA_HOST OLLAMA_MODELS
export OLLAMA_FLASH_ATTENTION=1
export OLLAMA_KV_CACHE_TYPE=q8_0

mkdir -p "$MODELS_DIR"

RAM_GB="$(sysctl -n hw.memsize | awk '{printf "%.1f", $1/1024/1024/1024}')"
echo "🧠 本机内存: ${RAM_GB} GB（8B 4-bit + q8_0 KV @16k 目标稳压 < 8.5GB，适合 16GB Apple M5）"

INPUT_PATH="${1:-}"
if [[ -z "$INPUT_PATH" ]]; then
  for dir in "$HOME/Downloads" "$HOME/Desktop/LeoBiz_Colab_Kaggle_Pack" "$MODELS_DIR"; do
    [[ -d "$dir" ]] || continue
    cand=$(find "$dir" -maxdepth 2 \( -name "LeoBiz-8B*.gguf" -o -name "leobiz-8b-mlx*" -o -name "leobiz-8b-hf*" \) 2>/dev/null | head -n 1 || true)
    if [[ -n "$cand" ]]; then
      INPUT_PATH="$cand"
      break
    fi
  done
fi

if [[ -z "$INPUT_PATH" || ! -e "$INPUT_PATH" ]]; then
  echo "❌ 未找到 8B 模型产物。请把从 Google Drive 下载的 LeoBiz-8B*.gguf 或 MLX/HF 8B 文件夹作为参数传入："
  echo "   bash business_ai/scripts/upgrade_to_8b_brain.sh ~/Downloads/LeoBiz-8B-v65-Mega-UD-Q4_K_XL.gguf"
  exit 1
fi

echo "📦 检测到待接入 8B 产物: $INPUT_PATH"

restart_flask() {
  pkill -f "python -m backend.app" >/dev/null 2>&1 || true
  pkill -f "Python -m backend.app" >/dev/null 2>&1 || true
  if command -v lsof >/dev/null 2>&1; then
    for pid in $(lsof -ti tcp:8880 2>/dev/null || true); do
      kill "$pid" >/dev/null 2>&1 || true
    done
  fi
  sleep 2
  cd "$ROOT_DIR"
  # Local M5 backend uses the full hot book layer; Render render_lite uses the compact cold pack.
  local hot_mode="${LEOBIZ_LOCAL_BOOK_RAG_MODE:-hot}"
  local deploy_mode="${LEOBIZ_LOCAL_DEPLOY_MODE:-local}"
  DEPLOY_MODE="$deploy_mode" HOST=127.0.0.1 PORT=8880 ENABLE_SCHEDULER=0 \
    LEOBIZ_BOOK_RAG_MODE="$hot_mode" \
    LEOBIZ_HOT_BOOK_CHUNKS="$ROOT_DIR/business_ai/data/harvested/baidu_group_chunks.jsonl" \
    LEOBIZ_COLD_BOOK_PACK="$ROOT_DIR/business_ai/data/cold_books_pack.json" \
    nohup "$ROOT_DIR/.venv/bin/python" -m backend.app >/tmp/leobiz_flask.log 2>&1 &
  for _ in $(seq 1 20); do
    curl -sf http://127.0.0.1:8880/api/advisor/health >/dev/null 2>&1 && break
    sleep 1
  done
}

ensure_ollama_running() {
  local bin="$1"
  if [[ ! -x "$bin" && ! -x "$(command -v "$bin" 2>/dev/null || true)" ]]; then
    echo "❌ 未找到官方 Ollama 可执行文件: $bin"
    echo "   请先安装官方 macOS arm64 版 Ollama，并确保 ollama 位于 ~/bin、/opt/homebrew/bin 或 /usr/local/bin。"
    return 1
  fi
  # Gracefully stop old local MLX server that occupies 11434.
  if pgrep -f "leobiz_local_mlx_server.py" >/dev/null 2>&1; then
    pkill -f "leobiz_local_mlx_server.py" >/dev/null 2>&1 || true
    sleep 2
  fi
  if curl -sf "http://${OLLAMA_HOST}/api/tags" >/dev/null 2>&1; then
    # If an existing non-optimized Ollama daemon is running, restart with required env.
    if pgrep -x ollama >/dev/null 2>&1; then
      pkill -x ollama >/dev/null 2>&1 || true
      sleep 2
    fi
  fi
  if ! curl -sf "http://${OLLAMA_HOST}/api/tags" >/dev/null 2>&1; then
    echo "🚀 启动官方 Ollama（OLLAMA_FLASH_ATTENTION=1, OLLAMA_KV_CACHE_TYPE=q8_0, 16GB 内存优化）..."
    nohup env HOME="$OLLAMA_HOME_DIR" OLLAMA_HOST="$OLLAMA_HOST" OLLAMA_MODELS="$OLLAMA_MODELS" \
      OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0 \
      "$bin" serve >/tmp/ollama_leobiz.log 2>&1 &
    for _ in $(seq 1 40); do
      curl -sf "http://${OLLAMA_HOST}/api/tags" >/dev/null 2>&1 && break
      sleep 1
    done
  fi
  curl -sf "http://${OLLAMA_HOST}/api/tags" >/dev/null 2>&1
}

if [[ -f "$INPUT_PATH" && "$INPUT_PATH" == *.gguf ]]; then
  INPUT_ABS="$(cd "$(dirname "$INPUT_PATH")" && pwd)/$(basename "$INPUT_PATH")"
  DST_GGUF="$MODELS_DIR/$(basename "$INPUT_PATH")"
  DST_ABS="$(cd "$MODELS_DIR" && pwd)/$(basename "$DST_GGUF")"
  if [[ "$INPUT_ABS" != "$DST_ABS" ]]; then
    cp -f "$INPUT_ABS" "$DST_GGUF"
  fi
  SRC_DIR="$(dirname "$INPUT_PATH")"
  MODEFILE_OUT="$MODELS_DIR/Modelfile.8b"
  if [[ -f "$SRC_DIR/Modelfile_v65" ]]; then
    cp -f "$SRC_DIR/Modelfile_v65" "$MODEFILE_OUT"
  elif [[ -f "$SRC_DIR/Modelfile" ]]; then
    cp -f "$SRC_DIR/Modelfile" "$MODEFILE_OUT"
  fi
  # Always enforce local GGUF path + 16k context + non-greedy sampling.
  if [[ -f "$MODEFILE_OUT" ]]; then
    sed -i '' "s|^FROM .*|FROM $DST_GGUF|" "$MODEFILE_OUT"
  else
    cat > "$MODEFILE_OUT" <<EOF
FROM $DST_GGUF
PARAMETER temperature 0.6
PARAMETER top_p 0.95
PARAMETER top_k 20
PARAMETER repeat_penalty 1.05
PARAMETER stop "<|im_end|>"
PARAMETER stop "<|endoftext|>"
EOF
  fi
  if ! grep -q '^PARAMETER num_ctx ' "$MODEFILE_OUT"; then
    printf '\nPARAMETER num_ctx 16384\n' >> "$MODEFILE_OUT"
  else
    sed -i '' 's|^PARAMETER num_ctx .*|PARAMETER num_ctx 16384|' "$MODEFILE_OUT"
  fi

  if ensure_ollama_running "$OLLAMA_BIN"; then
    echo "🚀 官方 Ollama 注册 leobiz:latest（num_ctx=16384, q8_0 KV cache）..."
    "$OLLAMA_BIN" create leobiz -f "$MODEFILE_OUT"
    restart_flask
  else
    echo "⚠️ 已将 8B GGUF 与 Modelfile.8b 就绪于 $MODELS_DIR，但 Ollama 尚未运行。"
    echo "   请安装官方 Ollama macOS arm64 包（约 242MB），确保 ~/bin/ollama 或 /opt/homebrew/bin/ollama 可用后重跑本脚本。"
    exit 0
  fi
elif [[ -d "$INPUT_PATH" ]]; then
  TARGET_MLX="$MODELS_DIR/leobiz-mlx-4bit"
  BACKUP_MLX="$MODELS_DIR/leobiz-mlx-4bit.bak-4b"
  [[ -d "$TARGET_MLX" && ! -d "$BACKUP_MLX" ]] && mv "$TARGET_MLX" "$BACKUP_MLX"

  if grep -q '"quantization"' "$INPUT_PATH/config.json" 2>/dev/null; then
    echo "⚡ 检测到已量化 MLX 8B 文件夹，直接热替换..."
    rm -rf "$TARGET_MLX"
    cp -R "$INPUT_PATH" "$TARGET_MLX"
  else
    echo "⚡ 检测到合并后 HF 16-bit 8B 文件夹，正在 Apple M5 上量化为 MLX 4-bit..."
    rm -rf "$TARGET_MLX"
    "$MLX_VENV/bin/mlx_lm.convert" --hf-path "$INPUT_PATH" --mlx-path "$TARGET_MLX" -q --q-bits 4
  fi

  pkill -f "leobiz_local_mlx_server.py" >/dev/null 2>&1 || true
  sleep 1
  nohup "$MLX_VENV/bin/python" "$ROOT_DIR/business_ai/scripts/leobiz_local_mlx_server.py" >/tmp/leobiz_mlx_server.log 2>&1 &
  for _ in $(seq 1 30); do
    curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1 && break
    sleep 1
  done
  restart_flask
else
  echo "❌ 不支持的模型路径类型: $INPUT_PATH"
  exit 1
fi

echo "=== 验货状态 ==="
curl -sS "http://${OLLAMA_HOST}/api/tags" && echo ""
curl -sS http://127.0.0.1:8880/api/advisor/status | "$ROOT_DIR/.venv/bin/python" -c "import json,sys; print(json.load(sys.stdin)['engine'])"
echo "✅ 已平滑升级完成！打开 http://127.0.0.1:8880/advisor 即可体验满血 LeoBiz 8B。"
