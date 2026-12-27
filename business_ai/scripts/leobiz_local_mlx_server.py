#!/usr/bin/env python3
"""Lightweight local Ollama-compatible HTTP server powered by Apple Silicon MLX (mlx-lm).

Serves:
  - GET  /api/tags   -> {"models": [{"name": "leobiz:latest", "model": "leobiz:latest"}]}
  - POST /api/chat   -> Ollama NDJSON streaming with native <think> / content separation

Runs inside ~/.leobiz_mlx_venv so the Render 512MB container & workspace .venv stay zero-PyTorch/zero-MLX.
"""
from __future__ import annotations

import hmac
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List

EPHEMERAL_MANIFEST = Path("/tmp/leobiz_v50_manifest.json")
EPHEMERAL_LOG = Path("/tmp/leobiz_v50_drop_hits.log")

ROOT = Path(__file__).resolve().parents[2]
FUSED_DIR = ROOT / "business_ai" / "models" / "leobiz-mlx-4bit"
BASE_DIR = ROOT / "business_ai" / "models" / "qwen3-4b-mlx-4bit"
ADAPTER_DIR = ROOT / "business_ai" / "models" / "leobiz_mlx_adapter"

MODEL_NAME = os.environ.get("LEOBIZ_MLX_MODEL_NAME", "leobiz:latest")
HOST = os.environ.get("LEOBIZ_MLX_HOST", "127.0.0.1")
PORT = int(os.environ.get("LEOBIZ_MLX_PORT", "11434"))

_GEN_LOCK = threading.Lock()
_MODEL: Any = None
_TOKENIZER: Any = None
_LOADED_FROM = ""


def _load_model() -> None:
    global _MODEL, _TOKENIZER, _LOADED_FROM
    from mlx_lm import load

    explicit = os.environ.get("LEOBIZ_MLX_MODEL_PATH", "").strip()
    if explicit and Path(explicit).is_dir():
        _MODEL, _TOKENIZER = load(explicit)
        _LOADED_FROM = explicit
    elif FUSED_DIR.is_dir() and any(FUSED_DIR.glob("*.safetensors")):
        _MODEL, _TOKENIZER = load(str(FUSED_DIR))
        _LOADED_FROM = str(FUSED_DIR)
    elif BASE_DIR.is_dir() and ADAPTER_DIR.is_dir() and (ADAPTER_DIR / "adapters.safetensors").is_file():
        _MODEL, _TOKENIZER = load(str(BASE_DIR), adapter_path=str(ADAPTER_DIR))
        _LOADED_FROM = f"{BASE_DIR} + {ADAPTER_DIR}"
    elif BASE_DIR.is_dir():
        _MODEL, _TOKENIZER = load(str(BASE_DIR))
        _LOADED_FROM = str(BASE_DIR)
    else:
        raise FileNotFoundError(f"No MLX model weights found in {FUSED_DIR} or {BASE_DIR}")
    print(f"[LeoBiz-MLX] Loaded model from: {_LOADED_FROM}", flush=True)


def _build_prompt(messages: List[Dict[str, str]], enable_thinking: bool) -> str:
    # Prefer Qwen3 native enable_thinking switch when supported by the tokenizer template
    try:
        return _TOKENIZER.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
            enable_thinking=enable_thinking,
        )
    except TypeError:
        return _TOKENIZER.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
        )


def _make_sampler(options: Dict[str, Any]):
    from mlx_lm.sample_utils import make_sampler

    temp = float(options.get("temperature", 0.7))
    top_p = float(options.get("top_p", 0.9))
    top_k = int(options.get("top_k", 20))
    try:
        return make_sampler(temp=temp, top_p=top_p, top_k=top_k)
    except TypeError:
        return make_sampler(temp=temp, top_p=top_p)


def _make_logits_processors(options: Dict[str, Any]):
    from mlx_lm.sample_utils import make_logits_processors

    rp = float(options.get("repeat_penalty", 1.05))
    try:
        return make_logits_processors(repetition_penalty=rp)
    except Exception:
        return None


class OllamaCompatHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:
        sys.stderr.write(f"[LeoBiz-MLX] {fmt % args}\n")

    def _send_json(self, code: int, obj: Dict[str, Any]) -> None:
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _resolve_ephemeral(self):
        if not self.path.startswith("/_ephemeral/") or not EPHEMERAL_MANIFEST.is_file():
            return None, None
        parts = [p for p in self.path.split("?", 1)[0].split("/") if p]
        if len(parts) != 3 or parts[0] != "_ephemeral":
            return None, None
        tok, fname = parts[1], parts[2]
        try:
            mf = json.loads(EPHEMERAL_MANIFEST.read_text(encoding="utf-8"))
            if time.time() > float(mf.get("expires_at") or 0):
                return None, None
            expected = str(mf.get("token") or "")
            if not expected or not hmac.compare_digest(tok, expected):
                return None, None
            fp_str = (mf.get("files") or {}).get(fname)
            if not fp_str:
                return None, None
            fp = Path(fp_str)
            if not fp.is_file():
                return None, None
            return fname, fp
        except Exception:
            return None, None

    def do_HEAD(self) -> None:
        fname, fp = self._resolve_ephemeral()
        if not fp:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Length", str(fp.stat().st_size))
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def do_GET(self) -> None:
        if self.path.startswith("/_ephemeral/"):
            fname, fp = self._resolve_ephemeral()
            if not fp:
                self._send_json(404, {"error": "not found"})
                return
            data = fp.read_bytes()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            try:
                with EPHEMERAL_LOG.open("a", encoding="utf-8") as f:
                    f.write(f"{time.strftime('%H:%M:%S')} DOWNLOADED {fname} ({len(data)} bytes)\n")
            except Exception:
                pass
            return
        if self.path.startswith("/api/tags"):
            self._send_json(
                200,
                {
                    "models": [
                        {
                            "name": MODEL_NAME,
                            "model": MODEL_NAME,
                            "details": {"family": "qwen3-mlx", "loaded_from": _LOADED_FROM},
                        }
                    ]
                },
            )
            return
        if self.path.startswith("/health") or self.path == "/":
            self._send_json(200, {"ok": True, "model": MODEL_NAME, "loaded_from": _LOADED_FROM})
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self) -> None:
        if not self.path.startswith("/api/chat"):
            self._send_json(404, {"error": "not found"})
            return

        length = int(self.headers.get("Content-Length") or "0")
        body_raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(body_raw.decode("utf-8"))
        except Exception:
            self._send_json(400, {"error": "invalid json"})
            return

        messages = body.get("messages") or []
        enable_thinking = bool(body.get("think", False))
        options = body.get("options") or {}
        max_tokens = int(options.get("num_predict") or (1600 if enable_thinking else 320))
        prompt = _build_prompt(messages, enable_thinking=enable_thinking)
        sampler = _make_sampler(options)
        logits_processors = _make_logits_processors(options)

        from mlx_lm import stream_generate

        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()

        def _emit(msg: Dict[str, str], done: bool = False) -> None:
            line = json.dumps({"model": MODEL_NAME, "message": msg, "done": done}, ensure_ascii=False) + "\n"
            self.wfile.write(line.encode("utf-8"))
            self.wfile.flush()

        raw_buf = ""
        sent_think = 0
        sent_content = 0
        in_think_tag = False
        think_closed = False

        with _GEN_LOCK:
            kwargs: Dict[str, Any] = {
                "prompt": prompt,
                "max_tokens": max_tokens,
                "sampler": sampler,
            }
            if logits_processors:
                kwargs["logits_processors"] = logits_processors

            for resp in stream_generate(_MODEL, _TOKENIZER, **kwargs):
                tok = getattr(resp, "text", "") or ""
                if not tok:
                    continue
                if "<|im_end|>" in tok or "<|endoftext|>" in tok:
                    break
                raw_buf += tok

                if not think_closed and "<think>" in raw_buf:
                    in_think_tag = True
                    if "</think>" in raw_buf:
                        _, after = raw_buf.split("<think>", 1)
                        t_full, c_rest = after.split("</think>", 1)
                        if enable_thinking and len(t_full) > sent_think:
                            _emit({"role": "assistant", "thinking": t_full[sent_think:]})
                            sent_think = len(t_full)
                        in_think_tag = False
                        think_closed = True
                        c_clean = c_rest.lstrip("\n")
                        if len(c_clean) > sent_content:
                            _emit({"role": "assistant", "content": c_clean[sent_content:]})
                            sent_content = len(c_clean)
                    elif enable_thinking:
                        _, after = raw_buf.split("<think>", 1)
                        # Hold back trailing partial </think> prefix safely
                        safe_len = max(0, len(after) - 8)
                        if safe_len > sent_think:
                            _emit({"role": "assistant", "thinking": after[sent_think:safe_len]})
                            sent_think = safe_len
                elif in_think_tag:
                    continue
                else:
                    # Wait briefly at very beginning in case <think> is split across tokens
                    if not think_closed and len(raw_buf) < 8 and raw_buf.lstrip().startswith("<"):
                        continue
                    c_out = raw_buf[sent_content:] if not think_closed else tok
                    if c_out:
                        _emit({"role": "assistant", "content": c_out})
                        sent_content += len(c_out)

        # Flush any buffered tail safely (and close unclosed <think> cleanly instead of silent empty content)
        if in_think_tag and enable_thinking and "<think>" in raw_buf:
            _, after = raw_buf.split("<think>", 1)
            if len(after) > sent_think:
                _emit({"role": "assistant", "thinking": after[sent_think:]})
            _emit({"role": "assistant", "content": "\n（思考达到当前字数上限，请让我直接精简回答结论。）"})
        elif not think_closed and sent_content < len(raw_buf) and "<think>" not in raw_buf:
            _emit({"role": "assistant", "content": raw_buf[sent_content:]})
        _emit({"role": "assistant", "content": ""}, done=True)


def main() -> None:
    _load_model()
    srv = ThreadingHTTPServer((HOST, PORT), OllamaCompatHandler)
    print(f"[LeoBiz-MLX] Listening on http://{HOST}:{PORT} as '{MODEL_NAME}'", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
