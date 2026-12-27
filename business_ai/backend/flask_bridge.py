from __future__ import annotations

import hmac

from flask import Blueprint, Response, jsonify, request, send_from_directory

from business_ai.core.llm_provider import check_ollama_health, set_runtime_ollama_url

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
    reset_rag_cache,
    stream_chat_sse,
)
from business_ai.core.config import get_settings
from business_ai.core.gear_rag import cold_pack_status, save_cold_pack_runtime

advisor_bp = Blueprint("advisor_bp", __name__)


def _client_ip() -> str:
    fwd = request.headers.get("X-Forwarded-For", "")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.remote_addr or "unknown"


def _auth_error():
    cfg = get_settings()
    allowed, _ = check_rate_limit(_client_ip(), settings=cfg)
    if not allowed:
        return jsonify({"ok": False, "error": "请求过于频繁，请稍后再试。"}), 429
    if not cfg.require_auth:
        return None
    tok = extract_bearer_token(request.headers.get("Authorization"), request.args.get("token"))
    if not verify_token(tok, settings=cfg):
        return jsonify({"ok": False, "error": "请先输入访问口令解锁 LeoBiz 商业参谋。"}), 401
    return None


@advisor_bp.route("/advisor")
@advisor_bp.route("/leo/advisor")
def advisor_page():
    return send_from_directory(str(get_settings().advisor_frontend_dir), "index.html")


@advisor_bp.route("/advisor/<path:filename>")
def advisor_static(filename: str):
    return send_from_directory(str(get_settings().advisor_frontend_dir), filename)


@advisor_bp.route("/api/advisor/health", methods=["GET"])
def api_advisor_health():
    cfg = get_settings()
    return jsonify(
        {
            "ok": True,
            "version": "5.0.0",
            "deploy_mode": cfg.deploy_mode,
            "auth_required": cfg.require_auth,
        }
    )


@advisor_bp.route("/api/advisor/cold-pack/status", methods=["GET"])
def api_advisor_cold_pack_status():
    err = _auth_error()
    if err:
        return err
    return jsonify({"ok": True, **cold_pack_status()})


@advisor_bp.route("/api/advisor/cold-pack/upload", methods=["POST"])
def api_advisor_cold_pack_upload():
    err = _auth_error()
    if err:
        return err
    payload = request.get_json(silent=True)
    try:
        saved = save_cold_pack_runtime(payload)
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    reset_rag_cache()
    return jsonify({"ok": True, **saved, "rag_reloaded": True})


@advisor_bp.route("/api/advisor/register-tunnel", methods=["POST"])
def api_advisor_register_tunnel():
    cfg = get_settings()
    provided = (
        request.headers.get("X-Tunnel-Secret", "").strip()
        or extract_bearer_token(request.headers.get("Authorization"), None)
    )
    if not provided or not hmac.compare_digest(provided, cfg.tunnel_register_secret):
        return jsonify({"ok": False, "error": "Invalid tunnel secret."}), 401
    body = request.get_json(silent=True) or {}
    new_url = str(body.get("ollama_base_url") or body.get("url") or "").strip()
    try:
        saved = set_runtime_ollama_url(new_url, settings=cfg)
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    probe = check_ollama_health(cfg, timeout=8.0, force_refresh=True)
    return jsonify({"ok": True, "ollama_base_url": saved, "probe": probe})


@advisor_bp.route("/api/advisor/auth", methods=["POST"])
def api_advisor_auth():
    cfg = get_settings()
    allowed, _ = check_rate_limit(_client_ip(), settings=cfg)
    if not allowed:
        return jsonify({"ok": False, "error": "请求过于频繁，请稍后再试。"}), 429
    body = request.get_json(silent=True) or {}
    if cfg.require_auth and not verify_passcode(str(body.get("passcode") or ""), settings=cfg):
        return jsonify({"ok": False, "error": "访问口令错误，请重试。"}), 401
    return jsonify({"ok": True, "token": issue_token(settings=cfg), "auth_required": cfg.require_auth})


@advisor_bp.route("/api/advisor/status", methods=["GET"])
def api_advisor_status():
    err = _auth_error()
    if err:
        return err
    return jsonify(get_dashboard_status())


@advisor_bp.route("/api/advisor/sessions", methods=["GET"])
def api_advisor_sessions():
    err = _auth_error()
    if err:
        return err
    return jsonify({"ok": True, "sessions": list_sessions()})


@advisor_bp.route("/api/advisor/sessions/<session_id>", methods=["GET"])
def api_advisor_session_detail(session_id: str):
    err = _auth_error()
    if err:
        return err
    return jsonify({"ok": True, "session_id": session_id, "messages": get_session_messages(session_id)})


@advisor_bp.route("/api/advisor/sessions/<session_id>", methods=["DELETE"])
def api_advisor_session_delete(session_id: str):
    err = _auth_error()
    if err:
        return err
    return jsonify({"ok": True, "deleted": delete_session(session_id)})


@advisor_bp.route("/api/advisor/skills", methods=["GET"])
def api_advisor_skills():
    err = _auth_error()
    if err:
        return err
    return jsonify(list_skills_summary())


@advisor_bp.route("/api/advisor/skills/distill", methods=["POST"])
def api_advisor_skills_distill():
    err = _auth_error()
    if err:
        return err
    body = request.get_json(silent=True) or {}
    for req_key in ("title", "trigger", "steps", "pitfall", "counterexample"):
        if not body.get(req_key):
            return jsonify({"ok": False, "error": f"缺少必填字段: {req_key}"}), 400
    return jsonify(create_distilled_skill(body))


@advisor_bp.route("/api/advisor/chat/stream", methods=["POST"])
def api_advisor_chat_stream():
    err = _auth_error()
    if err:
        return err
    body = request.get_json(silent=True) or {}
    return Response(
        stream_chat_sse(body),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
