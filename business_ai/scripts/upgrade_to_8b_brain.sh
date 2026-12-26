#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
MODELS_DIR="$ROOT_DIR/business_ai/models"
MLX_VENV="$HOME/.leobiz_mlx_venv"

mkdir -p "$MODELS_DIR"

RAM_GB="$(sysctl -n hw.memsize | awk '{printf "%.1f", $1/1024/1024/1024}')"
echo "🧠 本机内存: ${RAM_GB} GB（8B 4-bit 运行约占 5.2~5.8 GB，适合 16GB Apple M5）"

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
  echo "❌ 未找到 8B 模型产物。请把从 Google Drive 下载的 LeoBiz-8B-UD-Q4_K_XL.gguf 或 MLX/HF 8B 文件夹作为参数传入："
  echo "   bash business_ai/scripts/upgrade_to_8b_brain.sh ~/Downloads/LeoBiz-8B-UD-Q4_K_XL.gguf"
  exit 1
fi

echo "📦 检测到待接入 8B 产物: $INPUT_PATH"

restart_flask() {
  pkill -f "python -m backend.app" >/dev/null 2>&1 || true
  sleep 1
  cd "$ROOT_DIR"
  DEPLOY_MODE=render_lite HOST=127.0.0.1 PORT=8880 ENABLE_SCHEDULER=0 \
    nohup "$ROOT_DIR/.venv/bin/python" -m backend.app >/tmp/leobiz_flask.log 2>&1 &
  sleep 2
}

if [[ -f "$INPUT_PATH" && "$INPUT_PATH" == *.gguf ]]; then
  DST_GGUF="$MODELS_DIR/$(basename "$INPUT_PATH")"
  [[ "$INPUT_PATH" != "$DST_GGUF" ]] && cp -f "$INPUT_PATH" "$DST_GGUF"
  SRC_DIR="$(dirname "$INPUT_PATH")"
  if [[ -f "$SRC_DIR/Modelfile" ]]; then
    cp -f "$SRC_DIR/Modelfile" "$MODELS_DIR/Modelfile.8b"
    sed -i '' "s|^FROM .*|FROM $DST_GGUF|" "$MODELS_DIR/Modelfile.8b"
  else
    cat > "$MODELS_DIR/Modelfile.8b" <<EOF
FROM $DST_GGUF
PARAMETER temperature 0.6
PARAMETER top_p 0.95
PARAMETER top_k 20
PARAMETER stop "<|im_end|>"
PARAMETER stop "<|endoftext|>"
EOF
  fi
  if command -v ollama >/dev/null 2>&1; then
    echo "🚀 使用 Ollama 注册满血 8B 模型 leobiz ..."
    pkill -f "leobiz_local_mlx_server.py" >/dev/null 2>&1 || true
    ollama create leobiz -f "$MODELS_DIR/Modelfile.8b"
    restart_flask
  else
    echo "⚠️ 已将 8B GGUF 与 Modelfile.8b 就绪于 $MODELS_DIR，但本机尚未安装 ollama。"
    echo "   若想直接用 Apple Silicon MLX 极速切换，请从 Colab 勾选 EXPORT_HF_FOR_MLX=True 导出 leobiz-8b-hf-for-mlx 文件夹后再次运行本脚本！"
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
curl -sS http://127.0.0.1:11434/api/tags && echo ""
curl -sS http://127.0.0.1:8880/api/advisor/status | "$ROOT_DIR/.venv/bin/python" -c "import json,sys; print(json.load(sys.stdin)['engine'])"
echo "✅ 已平滑升级完成！打开 http://127.0.0.1:8880/advisor 即可体验满血 LeoBiz 8B。"
