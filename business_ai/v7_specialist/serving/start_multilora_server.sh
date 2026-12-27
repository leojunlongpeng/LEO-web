#!/usr/bin/env bash
# Start single Qwen3-8B base + 3 hot-switchable GGUF LoRA adapters.
# Memory discipline: one base GGUF (Q4_K_M ~5.2GB) + 3 LoRA tensors (40-80MB each).
set -euo pipefail
BASE_GGUF="${LEOBIZ_V70_BASE_GGUF:-business_ai/models/qwen3-8b-gguf/leobiz-qwen3-8b-q4_k_m.gguf}"
ADAPTER_DIR="${LEOBIZ_V70_ADAPTER_DIR:-business_ai/v7_specialist/adapters}"
HOST="${LEOBIZ_LLAMA_HOST:-127.0.0.1}"
PORT="${LEOBIZ_LLAMA_PORT:-11435}"
CTX="${LEOBIZ_LLAMA_CTX:-16384}"
LLAMA_SERVER_BIN="${LLAMA_SERVER_BIN:-$(command -v llama-server || true)}"
if [[ -z "${LLAMA_SERVER_BIN}" ]]; then
  echo "llama-server not found; set LLAMA_SERVER_BIN" >&2; exit 1
fi
for f in spec_quantcode_tir_lora.gguf spec_bizcatalyst_lora.gguf spec_finprm_critic_lora.gguf; do
  if [[ ! -f "${ADAPTER_DIR}/${f}" ]]; then echo "missing adapter: ${ADAPTER_DIR}/${f}" >&2; exit 1; fi
done
if pgrep -f "llama-server.*${PORT}" >/dev/null 2>&1; then
  echo "llama-server already listening on ${HOST}:${PORT}" >&2; exit 1
fi
exec "${LLAMA_SERVER_BIN}" \
  -m "${BASE_GGUF}" \
  -fa on -ctk q8_0 -ctv q8_0 -c "${CTX}" \
  --host "${HOST}" --port "${PORT}" \
  --lora-scaled "${ADAPTER_DIR}/spec_quantcode_tir_lora.gguf" 0.0 \
  --lora-scaled "${ADAPTER_DIR}/spec_bizcatalyst_lora.gguf" 0.0 \
  --lora-scaled "${ADAPTER_DIR}/spec_finprm_critic_lora.gguf" 0.0 \
  --lora-init-without-apply
