from __future__ import annotations

import json
import threading
import time
from typing import Any, Dict, Generator, List, Tuple
from urllib.parse import urlparse

import httpx

from business_ai.core.config import AdvisorSettings, get_settings

_RUNTIME_LOCK = threading.RLock()
_RUNTIME_OLLAMA_URL: str = ""
_OLLAMA_HEALTH_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_OLLAMA_CACHE_TTL_SEC = 30.0
_OLLAMA_DEFAULT_TIMEOUT = 8.0


def _is_valid_ollama_url(url: str) -> bool:
    try:
        p = urlparse((url or "").strip())
        if p.scheme == "https" and p.netloc:
            return True
        if p.scheme == "http" and p.hostname in {"127.0.0.1", "localhost", "::1"}:
            return True
        return False
    except Exception:
        return False


def get_effective_ollama_url(settings: AdvisorSettings | None = None) -> str:
    cfg = settings or get_settings()
    with _RUNTIME_LOCK:
        if _RUNTIME_OLLAMA_URL:
            return _RUNTIME_OLLAMA_URL.rstrip("/")
        # Check persisted hot-registered tunnel URL (survives minor worker reloads)
        rt_file = cfg.data_dir / "runtime_tunnel.json"
        if rt_file.is_file():
            try:
                saved = str(json.loads(rt_file.read_text(encoding="utf-8")).get("ollama_base_url") or "").strip().rstrip("/")
                if _is_valid_ollama_url(saved):
                    return saved
            except Exception:
                pass
    return cfg.ollama_base_url.rstrip("/")


def set_runtime_ollama_url(url: str, settings: AdvisorSettings | None = None) -> str:
    """Hot-update active Ollama/MLX tunnel URL safely and invalidate health cache."""
    global _RUNTIME_OLLAMA_URL
    clean = (url or "").strip().rstrip("/")
    if not _is_valid_ollama_url(clean):
        raise ValueError("仅允许 https:// 公网隧道或 http://127.0.0.1 本地地址。")
    cfg = settings or get_settings()
    with _RUNTIME_LOCK:
        _RUNTIME_OLLAMA_URL = clean
        _OLLAMA_HEALTH_CACHE.clear()
        try:
            rt_file = cfg.data_dir / "runtime_tunnel.json"
            rt_file.parent.mkdir(parents=True, exist_ok=True)
            rt_file.write_text(
                json.dumps({"ollama_base_url": clean, "updated_at": time.time()}, ensure_ascii=False),
                encoding="utf-8",
            )
        except Exception:
            pass
    return clean


def clear_ollama_health_cache() -> None:
    with _RUNTIME_LOCK:
        _OLLAMA_HEALTH_CACHE.clear()

MISSING_ENV_HINTS = [
    "OLLAMA_BASE_URL",
    "ZHIPU_API_KEY",
    "SILICONFLOW_API_KEY",
    "GROQ_API_KEY",
    "MODELSCOPE_API_KEY",
    "CLOUDFLARE_API_TOKEN",
]


def _pick_ollama_model(models: List[str], preferred: str) -> Tuple[str, bool]:
    if not models:
        return preferred, False
    pref_l = preferred.lower()
    for m in models:
        if pref_l in m.lower():
            return m, True
    for kw in ("leobiz", "qwen3", "qwen2.5", "qwen"):
        for m in models:
            if kw in m.lower():
                return m, False
    return models[0], False


def check_ollama_health(
    settings: AdvisorSettings | None = None,
    timeout: float = _OLLAMA_DEFAULT_TIMEOUT,
    force_refresh: bool = False,
) -> Dict[str, Any]:
    cfg = settings or get_settings()
    base_url = get_effective_ollama_url(cfg)
    now = time.monotonic()
    if not force_refresh:
        with _RUNTIME_LOCK:
            cached = _OLLAMA_HEALTH_CACHE.get(base_url)
            if cached and (now - cached[0]) < _OLLAMA_CACHE_TTL_SEC:
                return dict(cached[1])
    result: Dict[str, Any] = {
        "online": False,
        "reachable": False,
        "has_target_model": False,
        "model": cfg.ollama_model,
        "models": [],
        "base_url": base_url,
    }
    try:
        with httpx.Client(timeout=timeout) as client:
            resp = client.get(f"{base_url}/api/tags")
            if resp.status_code == 200:
                models = [str(m.get("name", "")) for m in (resp.json().get("models") or []) if m.get("name")]
                chosen, has_target = _pick_ollama_model(models, cfg.ollama_model)
                result = {
                    "online": bool(models),
                    "reachable": True,
                    "has_target_model": has_target,
                    "model": chosen,
                    "models": models[:8],
                    "base_url": base_url,
                }
    except Exception:
        pass
    with _RUNTIME_LOCK:
        _OLLAMA_HEALTH_CACHE[base_url] = (now, dict(result))
    return result


def _list_standard_providers(cfg: AdvisorSettings) -> List[Tuple[str, str, str, str]]:
    providers: List[Tuple[str, str, str, str]] = []
    if cfg.modelscope_api_key:
        providers.append(("ModelScope", "https://api-inference.modelscope.cn/v1", cfg.modelscope_api_key, cfg.modelscope_chat_model))
    if cfg.siliconflow_api_key:
        providers.append(("SiliconFlow", "https://api.siliconflow.cn/v1", cfg.siliconflow_api_key, cfg.siliconflow_chat_model))
    if cfg.zhipu_api_key:
        providers.append(("智谱 GLM-4-Flash", "https://open.bigmodel.cn/api/paas/v4", cfg.zhipu_api_key, cfg.zhipu_chat_model))
    if cfg.groq_api_key:
        providers.append(("Groq", "https://api.groq.com/openai/v1", cfg.groq_api_key, cfg.groq_chat_model))
    if cfg.cerebras_api_key:
        providers.append(("Cerebras", "https://api.cerebras.ai/v1", cfg.cerebras_api_key, cfg.cerebras_chat_model))
    if cfg.openrouter_api_key:
        providers.append(("OpenRouter :free", "https://openrouter.ai/api/v1", cfg.openrouter_api_key, cfg.openrouter_chat_model))
    if cfg.deepseek_api_key:
        providers.append(("DeepSeek", "https://api.deepseek.com/v1", cfg.deepseek_api_key, cfg.deepseek_chat_model))
    if cfg.gemini_api_key:
        providers.append(
            (
                "Gemini",
                "https://generativelanguage.googleapis.com/v1beta/openai",
                cfg.gemini_api_key,
                cfg.gemini_chat_model,
            )
        )
    return providers


def get_engine_status(settings: AdvisorSettings | None = None) -> Dict[str, Any]:
    cfg = settings or get_settings()
    ollama = check_ollama_health(cfg, timeout=_OLLAMA_DEFAULT_TIMEOUT)
    std_providers = _list_standard_providers(cfg)

    if ollama["online"]:
        tier = "track_a_ollama"
        label = (
            "🟢 LeoBiz 本地专属模型"
            if ollama["has_target_model"]
            else f"🟢 本地 Ollama（{ollama['model']}）"
        )
        privacy = "local_private"
        active_model = ollama["model"]
    elif cfg.has_cf_ai:
        tier = "track_b_cf_zdr"
        label = "🟡 免费云端引擎（CF 零留存）"
        privacy = "zero_data_retention"
        active_model = cfg.cf_chat_model
    elif std_providers:
        first_name, _, _, first_model = std_providers[0]
        tier = "track_b_standard_free"
        label = f"🟡 云端实时引擎（{first_name}）"
        privacy = "standard_free"
        active_model = first_model
    else:
        tier = "disconnected"
        label = "🔴 未连接模型引擎（请启动本地 Ollama 或配置云端 Key）"
        privacy = "none"
        active_model = ""

    return {
        "tier": tier,
        "label": label,
        "privacy": privacy,
        "active_model": active_model,
        "ollama_online": ollama["online"],
        "ollama_model": ollama["model"],
        "cf_zdr_configured": cfg.has_cf_ai,
        "standard_free_configured": bool(std_providers),
        "configured_providers": [p[0] for p in std_providers],
        "missing_env_hints": [] if tier != "disconnected" else MISSING_ENV_HINTS,
        "deploy_mode": cfg.deploy_mode,
    }


def _stream_openai_compat(
    base_url: str,
    api_key: str,
    model: str,
    messages: List[Dict[str, str]],
    scenario: str,
    enable_thinking: bool,
    timeout: float = 45.0,
) -> Generator[str, None, None]:
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    if scenario == "casual":
        payload: Dict[str, Any] = {
            "model": model,
            "messages": messages,
            "stream": True,
            "temperature": 0.8,
            "top_p": 0.9,
            "presence_penalty": 0.6,
        }
    else:
        payload = {
            "model": model,
            "messages": messages,
            "stream": True,
            "temperature": 0.6,
            "top_p": 0.95,
        }

    in_reasoning = False
    with httpx.Client(timeout=timeout) as client:
        with client.stream("POST", f"{base_url.rstrip('/')}/chat/completions", headers=headers, json=payload) as resp:
            resp.raise_for_status()
            for line in resp.iter_lines():
                if not line or not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    obj = json.loads(data_str)
                    delta = (obj.get("choices") or [{}])[0].get("delta") or {}
                    reasoning = delta.get("reasoning_content")
                    content = delta.get("content")
                    if reasoning and enable_thinking:
                        if not in_reasoning:
                            in_reasoning = True
                            yield "<think>\n"
                        yield reasoning
                    if content:
                        if in_reasoning:
                            in_reasoning = False
                            yield "\n</think>\n\n"
                        yield content
                except Exception:
                    continue
    if in_reasoning:
        yield "\n</think>\n\n"


def _detect_repetition_loop(buf: str, min_pat: int = 24, max_pat: int = 120, min_repeats: int = 4) -> bool:
    """Detect degenerate repetition loops in the trailing window of streamed output."""
    tail = buf[-600:]
    n = len(tail)
    if n < min_pat * min_repeats:
        return False
    max_p = min(max_pat, n // min_repeats)
    for plen in range(min_pat, max_p + 1):
        pat = tail[n - plen :]
        if pat.strip() == "":
            continue
        repeats = 1
        pos = n - plen
        while pos >= plen and tail[pos - plen : pos] == pat:
            repeats += 1
            if repeats >= min_repeats:
                return True
            pos -= plen
    return False


def _stream_ollama(
    cfg: AdvisorSettings,
    model_name: str,
    messages: List[Dict[str, str]],
    scenario: str,
    enable_thinking: bool,
) -> Generator[str, None, None]:
    if scenario == "casual":
        options: Dict[str, Any] = {
            "temperature": 0.65,
            "top_p": 0.9,
            "top_k": 20,
            "repeat_penalty": 1.06,
            "num_predict": 4096,
            "stop": ["<|im_end|>", "<|endoftext|>"],
        }
    else:
        options = {
            "temperature": 0.6,
            "top_p": 0.95,
            "top_k": 20,
            "repeat_penalty": 1.05,
            "num_predict": 4096,
            "stop": ["<|im_end|>", "<|endoftext|>"],
        }

    payload: Dict[str, Any] = {
        "model": model_name,
        "messages": messages,
        "stream": True,
        "think": bool(enable_thinking),
        "options": options,
    }
    in_thinking = False
    tail_buf = ""
    timeout = httpx.Timeout(connect=10.0, read=60.0, write=15.0, pool=10.0)
    with httpx.Client(timeout=timeout) as client:
        with client.stream("POST", f"{get_effective_ollama_url(cfg)}/api/chat", json=payload) as resp:
            resp.raise_for_status()
            for line in resp.iter_lines():
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                    msg = obj.get("message") or {}
                    thinking_tok = msg.get("thinking")
                    content_tok = msg.get("content")
                    if thinking_tok and enable_thinking:
                        if not in_thinking:
                            in_thinking = True
                            yield "<think>\n"
                        tail_buf = (tail_buf + thinking_tok)[-800:]
                        yield thinking_tok
                        if _detect_repetition_loop(tail_buf):
                            close_hint = ""
                            if tail_buf.count(r"\begin{aligned}") > tail_buf.count(r"\end{aligned}"):
                                close_hint += "\n\\end{aligned}"
                            if tail_buf.count("$$") % 2 == 1:
                                close_hint += "\n$$"
                            yield f"{close_hint}\n\n</think>\n\n⚠️ 生成出现重复循环，已中止（未完成推导，请勿采信）"
                            return
                    if content_tok:
                        if in_thinking:
                            in_thinking = False
                            yield "\n</think>\n\n"
                        tail_buf = (tail_buf + content_tok)[-800:]
                        yield content_tok
                        if _detect_repetition_loop(tail_buf):
                            close_hint = ""
                            if tail_buf.count(r"\begin{aligned}") > tail_buf.count(r"\end{aligned}"):
                                close_hint += "\n\\end{aligned}"
                            if tail_buf.count("$$") % 2 == 1:
                                close_hint += "\n$$"
                            yield f"{close_hint}\n\n⚠️ 生成出现重复循环，已中止（未完成推导，请勿采信）"
                            return
                except Exception:
                    continue
    if in_thinking:
        yield "\n</think>\n\n"


def _stream_cf_ai(
    cfg: AdvisorSettings,
    messages: List[Dict[str, str]],
    scenario: str,
) -> Generator[str, None, None]:
    url = (
        f"https://api.cloudflare.com/client/v4/accounts/"
        f"{cfg.cf_account_id}/ai/run/{cfg.cf_chat_model}"
    )
    temperature = 0.8 if scenario == "casual" else 0.6
    with httpx.Client(timeout=45.0) as client:
        resp = client.post(
            url,
            headers={"Authorization": f"Bearer {cfg.cf_api_token}"},
            json={"messages": messages, "temperature": temperature, "stream": False},
        )
        resp.raise_for_status()
        data = resp.json()
        text = ((data.get("result") or {}).get("response")) or ""
        for i in range(0, len(text), 24):
            yield text[i : i + 24]
            time.sleep(0.01)


def stream_llm_response(
    messages: List[Dict[str, str]],
    query: str,
    scenario: str,
    enable_thinking: bool,
    red_team_mode: bool,
    high_privacy_lock: bool,
    confirm_non_zdr_fallback: bool,
    retrieved_chunks: List[Dict[str, Any]],
    ppr_paths: List[Dict[str, Any]],
    skill_cards: List[Dict[str, Any]],
    leoquant_snapshot: Dict[str, Any],
    settings: AdvisorSettings | None = None,
) -> Generator[Dict[str, Any], None, None]:
    """Yield ONLY real LLM streams or honest connection errors (ZERO fake parrot templates)."""
    cfg = settings or get_settings()
    provider_errors: List[str] = []

    # 1. Track A: Local Ollama (or remote tunnel via hot-registered OLLAMA_BASE_URL)
    ollama = check_ollama_health(cfg, timeout=_OLLAMA_DEFAULT_TIMEOUT)
    if ollama["online"]:
        chosen_model = ollama["model"]
        label = (
            "🟢 LeoBiz 本地专属模型"
            if ollama["has_target_model"]
            else f"🟢 本地 Ollama（{chosen_model}）"
        )
        yield {"type": "engine", "tier": "track_a_ollama", "label": label, "privacy": "local_private", "model": chosen_model}
        emitted = False
        try:
            for tok in _stream_ollama(cfg, chosen_model, messages, scenario, enable_thinking):
                emitted = True
                yield {"type": "chunk", "text": tok}
            if emitted:
                return
            provider_errors.append(f"ollama({chosen_model}): empty stream")
        except Exception as exc:
            provider_errors.append(f"ollama({chosen_model}): {str(exc)[:140]}")
            if emitted:
                return

    # 2. Track B1: Cloudflare Workers AI (Zero Data Retention)
    if cfg.has_cf_ai:
        yield {
            "type": "engine",
            "tier": "track_b_cf_zdr",
            "label": "🟡 免费云端引擎（CF 零留存）",
            "privacy": "zero_data_retention",
            "model": cfg.cf_chat_model,
        }
        emitted = False
        try:
            for tok in _stream_cf_ai(cfg, messages, scenario):
                emitted = True
                yield {"type": "chunk", "text": tok}
            if emitted:
                return
            provider_errors.append("cloudflare_ai: empty response")
        except Exception as exc:
            provider_errors.append(f"cloudflare_ai: {str(exc)[:140]}")
            if emitted:
                return

    # 3. Track B2: Standard free/cloud OpenAI-compatible APIs (privacy-gated when lock is on)
    providers = _list_standard_providers(cfg)
    if providers:
        if high_privacy_lock and not confirm_non_zdr_fallback:
            yield {
                "type": "privacy_gate",
                "available_providers": [p[0] for p in providers],
                "message": (
                    "当前开启了【高敏私密锁】，但本机 Ollama 与零留存云端（Cloudflare Workers AI）暂不可用。"
                    f"仅剩标准云端端点（{' / '.join(p[0] for p in providers)}），可能存在数据留存风险。"
                    "请确认脱敏后继续，或取消发送并启动本机 Ollama 隧道。"
                ),
            }
            return
        for name, url, key, model in providers:
            yield {
                "type": "engine",
                "tier": "track_b_standard_free",
                "label": f"🟡 云端实时引擎（{name}）",
                "privacy": "standard_free",
                "model": model,
            }
            emitted = False
            try:
                for tok in _stream_openai_compat(url, key, model, messages, scenario, enable_thinking):
                    emitted = True
                    yield {"type": "chunk", "text": tok}
                if emitted:
                    return
                provider_errors.append(f"{name}: empty stream")
            except Exception as exc:
                provider_errors.append(f"{name}: {str(exc)[:140]}")
                if emitted:
                    return

    # 4. Honest disconnection error — NEVER fabricate fake parrot replies!
    if high_privacy_lock:
        err_msg = (
            "当前已开启【高敏私密锁】，但本机 Ollama 未连通且未配置 Cloudflare Workers AI 零留存端点。"
            "需启动本机 Ollama 隧道才能开启零外发模式，或关闭左侧【高敏私密锁】后再发送。"
        )
    else:
        err_msg = (
            "未连上任何实时大模型引擎（本机 Ollama 离线，且未配置可用的云端 API Key）。"
            "请在本地启动 Ollama，或在 Render 环境变量中填入任意免费 Key（推荐："
            + " / ".join(MISSING_ENV_HINTS[1:])
            + "）。"
        )
    yield {
        "type": "engine_unavailable",
        "error": err_msg,
        "provider_errors": provider_errors,
        "missing_env_hints": MISSING_ENV_HINTS,
    }
