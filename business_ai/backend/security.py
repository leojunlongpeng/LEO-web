from __future__ import annotations

import base64
import hashlib
import hmac
import json
import threading
import time
from collections import defaultdict, deque
from typing import Deque, Dict, Tuple

from business_ai.core.config import AdvisorSettings, get_settings

_RATE_LOCK = threading.Lock()
_REQUEST_LOG: Dict[str, Deque[float]] = defaultdict(deque)


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _unb64url(txt: str) -> bytes:
    pad = "=" * (-len(txt) % 4)
    return base64.urlsafe_b64decode(txt + pad)


def issue_token(settings: AdvisorSettings | None = None, ttl_sec: int = 86400 * 7) -> str:
    cfg = settings or get_settings()
    payload = {"iat": int(time.time()), "exp": int(time.time()) + ttl_sec, "scope": "leobiz"}
    body = _b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(cfg.token_secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest()
    return f"{body}.{_b64url(sig)}"


def verify_passcode(passcode: str, settings: AdvisorSettings | None = None) -> bool:
    cfg = settings or get_settings()
    return hmac.compare_digest((passcode or "").strip(), cfg.passcode)


def verify_token(token: str, settings: AdvisorSettings | None = None) -> bool:
    cfg = settings or get_settings()
    if not token or "." not in token:
        return False
    parts = token.strip().split(".", 1)
    if len(parts) != 2:
        return False
    body, sig_b64 = parts
    expected = hmac.new(cfg.token_secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest()
    if not hmac.compare_digest(_b64url(expected), sig_b64):
        return False
    try:
        payload = json.loads(_unb64url(body).decode("utf-8"))
        return int(payload.get("exp", 0)) > int(time.time()) and payload.get("scope") == "leobiz"
    except Exception:
        return False


def extract_bearer_token(auth_header: str | None, fallback_token: str | None = None) -> str:
    if auth_header:
        h = auth_header.strip()
        if h.lower().startswith("bearer "):
            return h[7:].strip()
        return h
    return (fallback_token or "").strip()


def check_rate_limit(
    client_ip: str,
    max_requests: int | None = None,
    window_sec: int = 60,
    settings: AdvisorSettings | None = None,
) -> Tuple[bool, int]:
    """Thread-safe per-IP sliding window rate limiter. Returns (allowed, remaining)."""
    cfg = settings or get_settings()
    limit = max_requests if max_requests is not None else cfg.rate_limit_rpm
    key = client_ip or "unknown"
    now = time.monotonic()
    cutoff = now - window_sec
    with _RATE_LOCK:
        q = _REQUEST_LOG[key]
        while q and q[0] < cutoff:
            q.popleft()
        if len(q) >= limit:
            return False, 0
        q.append(now)
        return True, max(0, limit - len(q))


def reset_rate_limits() -> None:
    """Test helper to clear in-memory rate limit buckets."""
    with _RATE_LOCK:
        _REQUEST_LOG.clear()
