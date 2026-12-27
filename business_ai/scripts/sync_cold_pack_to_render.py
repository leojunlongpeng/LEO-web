#!/usr/bin/env python3
"""Push the compact private cold-book macro pack to Render render_lite via HTTPS.

The pack is never committed to Git. Render stores it only in its runtime data dir
and reloads the RAG singleton. Use --loop to re-sync after Render free-tier sleeps.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import time
from pathlib import Path
from typing import Any, Dict, Optional

import requests

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_PACK = ROOT / "business_ai" / "data" / "cold_books_pack.json"
DEFAULT_RENDER = "https://leo-peng.onrender.com"


def load_passcode() -> str:
    val = os.environ.get("ADVISOR_PASSCODE", "").strip()
    if val:
        return val
    envp = ROOT / ".env"
    if envp.is_file():
        for line in envp.read_text(encoding="utf-8", errors="ignore").splitlines():
            s = line.strip()
            if s.startswith("ADVISOR_PASSCODE="):
                return s.split("=", 1)[1].strip().strip('"').strip("'")
    return ""


def local_pack_info(pack_path: Path) -> Dict[str, Any]:
    raw = Path(pack_path).read_bytes()
    data = json.loads(raw.decode("utf-8"))
    return {
        "bytes": len(raw),
        "books": len(data.get("books") or []),
        "sha256": hashlib.sha256(raw).hexdigest(),
    }


def _request_with_retry(session: requests.Session, method: str, url: str, retries: int = 10, **kwargs):
    last = None
    for i in range(retries):
        try:
            r = session.request(method, url, timeout=kwargs.pop("timeout", 45), **kwargs)
            if r.status_code in (502, 503, 504):
                time.sleep(6)
                continue
            return r
        except Exception as exc:
            last = exc
            time.sleep(6)
    if last:
        raise last
    raise RuntimeError("render wake failed")


def authenticate(session: requests.Session, base: str, passcode: str) -> str:
    r = _request_with_retry(session, "POST", base.rstrip("/") + "/api/advisor/auth", json={"passcode": passcode})
    if r.status_code != 200:
        raise RuntimeError(f"auth failed: HTTP {r.status_code}")
    tok = str(r.json().get("token") or "")
    if not tok:
        raise RuntimeError("auth returned empty token")
    return tok


def sync_once(base: str, pack_path: Path, session: Optional[requests.Session] = None) -> Dict[str, Any]:
    s = session or requests.Session()
    s.trust_env = False
    local = local_pack_info(pack_path)
    tok = authenticate(s, base, load_passcode())
    hdr = {"Authorization": "Bearer " + tok}
    r = _request_with_retry(s, "GET", base.rstrip("/") + "/api/advisor/cold-pack/status", headers=hdr)
    if r.status_code != 200:
        raise RuntimeError(f"status failed: HTTP {r.status_code}")
    remote = r.json()
    if remote.get("sha256") == local["sha256"] and int(remote.get("books") or 0) == local["books"]:
        return {"ok": True, "action": "in_sync", **local}
    payload = json.loads(Path(pack_path).read_text(encoding="utf-8"))
    ru = _request_with_retry(s, "POST", base.rstrip("/") + "/api/advisor/cold-pack/upload", headers=hdr, json=payload, timeout=90)
    if ru.status_code != 200 or not ru.json().get("ok"):
        raise RuntimeError(f"upload failed: HTTP {ru.status_code} {ru.text[:180]}")
    up = ru.json()
    return {"ok": True, "action": "uploaded", "bytes": up.get("bytes"), "books": up.get("books"), "sha256": up.get("sha256"), "rag_reloaded": up.get("rag_reloaded")}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--render-url", default=os.environ.get("LEOBIZ_RENDER_URL", DEFAULT_RENDER))
    ap.add_argument("--pack", type=Path, default=DEFAULT_PACK)
    ap.add_argument("--loop", type=int, default=0, help="seconds between checks; 0 = one-shot")
    args = ap.parse_args()
    if not args.pack.is_file():
        raise SystemExit(f"cold pack missing: {args.pack}")
    while True:
        try:
            res = sync_once(args.render_url, args.pack)
            print(json.dumps(res, ensure_ascii=False), flush=True)
        except Exception as exc:
            print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False), flush=True)
            if args.loop <= 0:
                raise SystemExit(1)
        if args.loop <= 0:
            return
        time.sleep(max(30, int(args.loop)))


if __name__ == "__main__":
    main()
