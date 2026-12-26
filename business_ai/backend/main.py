from __future__ import annotations

import hmac

from fastapi import Depends, FastAPI, HTTPException, Request

from business_ai.core.llm_provider import check_ollama_health, set_runtime_ollama_url
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from business_ai.backend.schemas import AuthRequest, ChatRequest, DistillSkillRequest
from business_ai.backend.security import (
    check_rate_limit,
    extract_bearer_token,
    issue_token,
    verify_passcode,
    verify_token,
)
from business_ai.backend.service import (
    create_distilled_skill,
    delete_session,
    get_dashboard_status,
    get_session_messages,
    list_sessions,
    list_skills_summary,
    stream_chat_sse,
)
from business_ai.core.config import get_settings

app = FastAPI(title="LeoBiz v3.5 Commercial & Investment Advisor API", version="3.5.0")


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _require_auth(request: Request) -> None:
    cfg = get_settings()
    allowed, _ = check_rate_limit(_client_ip(request), settings=cfg)
    if not allowed:
        raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试。")
    if not cfg.require_auth:
        return
    tok = extract_bearer_token(
        request.headers.get("authorization"),
        request.query_params.get("token"),
    )
    if not verify_token(tok, settings=cfg):
        raise HTTPException(status_code=401, detail="请先输入访问口令解锁 LeoBiz 商业参谋。")


@app.get("/api/advisor/health")
def advisor_health():
    cfg = get_settings()
    return {
        "ok": True,
        "version": "5.0.0",
        "deploy_mode": cfg.deploy_mode,
        "auth_required": cfg.require_auth,
    }


@app.post("/api/advisor/register-tunnel")
def advisor_register_tunnel(request: Request, body: dict):
    cfg = get_settings()
    provided = (
        request.headers.get("x-tunnel-secret", "").strip()
        or extract_bearer_token(request.headers.get("authorization"), None)
    )
    if not provided or not hmac.compare_digest(provided, cfg.tunnel_register_secret):
        raise HTTPException(status_code=401, detail="Invalid tunnel secret.")
    new_url = str((body or {}).get("ollama_base_url") or (body or {}).get("url") or "").strip()
    try:
        saved = set_runtime_ollama_url(new_url, settings=cfg)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    probe = check_ollama_health(cfg, timeout=8.0, force_refresh=True)
    return {"ok": True, "ollama_base_url": saved, "probe": probe}


@app.post("/api/advisor/auth")
def advisor_auth(body: AuthRequest, request: Request):
    cfg = get_settings()
    allowed, _ = check_rate_limit(_client_ip(request), settings=cfg)
    if not allowed:
        raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试。")
    if cfg.require_auth and not verify_passcode(body.passcode, settings=cfg):
        raise HTTPException(status_code=401, detail="访问口令错误，请重试。")
    return {"ok": True, "token": issue_token(settings=cfg), "auth_required": cfg.require_auth}


@app.get("/api/advisor/status")
def advisor_status(_: None = Depends(_require_auth)):
    return get_dashboard_status()


@app.get("/api/advisor/sessions")
def advisor_sessions(_: None = Depends(_require_auth)):
    return {"ok": True, "sessions": list_sessions()}


@app.get("/api/advisor/sessions/{session_id}")
def advisor_session_detail(session_id: str, _: None = Depends(_require_auth)):
    return {"ok": True, "session_id": session_id, "messages": get_session_messages(session_id)}


@app.delete("/api/advisor/sessions/{session_id}")
def advisor_session_delete(session_id: str, _: None = Depends(_require_auth)):
    return {"ok": True, "deleted": delete_session(session_id)}


@app.get("/api/advisor/skills")
def advisor_skills(_: None = Depends(_require_auth)):
    return list_skills_summary()


@app.post("/api/advisor/skills/distill")
def advisor_skills_distill(body: DistillSkillRequest, _: None = Depends(_require_auth)):
    return create_distilled_skill(body.model_dump())


@app.post("/api/advisor/chat/stream")
def advisor_chat_stream(body: ChatRequest, _: None = Depends(_require_auth)):
    gen = stream_chat_sse(body.model_dump())
    return StreamingResponse(
        gen,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/advisor")
@app.get("/leo/advisor")
def advisor_page():
    index_file = get_settings().advisor_frontend_dir / "index.html"
    if not index_file.is_file():
        return JSONResponse({"ok": False, "error": "frontend/advisor/index.html missing"}, status_code=404)
    return FileResponse(str(index_file))


@app.get("/advisor/{filename:path}")
def advisor_static(filename: str):
    base = get_settings().advisor_frontend_dir.resolve()
    target = (base / filename).resolve()
    if str(target).startswith(str(base)) and target.is_file():
        return FileResponse(str(target))
    return FileResponse(str(base / "index.html"))
