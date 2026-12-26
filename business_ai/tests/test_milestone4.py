from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from business_ai.backend.security import reset_rate_limits
from business_ai.scripts.privacy_audit import run_privacy_audit


def test_privacy_and_security_audit_passes():
    res = run_privacy_audit()
    assert res["total"] == 8
    assert res["ok"] is True, f"Audit failed: {json.dumps(res, ensure_ascii=False)}"
    assert res["passed"] == 8


def test_render_deployment_config_ready():
    ry = (ROOT / "render.yaml").read_text(encoding="utf-8")
    assert "DEPLOY_MODE" in ry
    assert "render_lite" in ry
    df = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "COPY business_ai ./business_ai" in df
    assert "COPY config/my_business_constraints.example.md" in df


def _parse_sse(raw: str):
    events = []
    for blk in raw.split("\n\n"):
        if not blk.strip():
            continue
        ev_name = "message"
        data_line = ""
        for ln in blk.splitlines():
            if ln.startswith("event:"):
                ev_name = ln[6:].strip()
            elif ln.startswith("data:"):
                data_line += ln[5:].strip()
        if data_line:
            events.append((ev_name, json.loads(data_line)))
    return events


def test_full_site_and_advisor_e2e_matrix(monkeypatch):
    reset_rate_limits()
    monkeypatch.setenv("DEPLOY_MODE", "render_lite")
    monkeypatch.setenv("ENABLE_SCHEDULER", "0")
    monkeypatch.setenv("OLLAMA_BASE_URL", "http://127.0.0.1:19999")
    monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "")
    monkeypatch.setenv("CLOUDFLARE_API_TOKEN", "")
    monkeypatch.setenv("GROQ_API_KEY", "")
    monkeypatch.setenv("MODELSCOPE_API_KEY", "")
    monkeypatch.setenv("SILICONFLOW_API_KEY", "")
    monkeypatch.setenv("ZHIPU_API_KEY", "")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "")
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("GOOGLE_API_KEY", "")
    monkeypatch.setenv("CEREBRAS_API_KEY", "")
    monkeypatch.setenv("OPENROUTER_API_KEY", "")

    def _fake_stream(**kwargs):
        yield {"type": "engine", "tier": "track_a_ollama", "label": "🟢 LeoBiz 本地专属模型", "privacy": "local_private"}
        sc = kwargs["scenario"]
        if sc == "quant_review":
            yield {"type": "chunk", "text": "基于 LeoQuant 2 只读快照，当前敞口与风控边界清晰。"}
        else:
            yield {"type": "chunk", "text": "收到，我来自然接话并给出明确思路。"}

    monkeypatch.setattr("business_ai.backend.service.stream_llm_response", _fake_stream)

    from backend.app import app as flask_app

    client = flask_app.test_client()

    existing_routes = [
        "/", "/leo", "/study", "/buffett", "/chart",
        "/hk-harbour", "/neon-bay", "/fart-raft", "/leo/portfolio",
        "/healthz", "/api/health",
    ]
    for route in existing_routes:
        r = client.get(route)
        assert r.status_code == 200, f"Existing route broken: {route} -> {r.status_code}"

    advisor_routes = [
        "/advisor", "/leo/advisor", "/advisor/advisor.css",
        "/advisor/advisor.js", "/api/advisor/health",
    ]
    for route in advisor_routes:
        r = client.get(route)
        assert r.status_code == 200, f"Advisor route broken: {route} -> {r.status_code}"

    auth = client.post("/api/advisor/auth", json={"passcode": "leobiz2026"})
    assert auth.status_code == 200
    tok = auth.get_json()["token"]
    headers = {"Authorization": f"Bearer {tok}"}

    st = client.get("/api/advisor/status", headers=headers).get_json()
    assert st["ok"] is True
    assert st["knowledge"]["books_count"] == 30
    assert st["knowledge"]["skills_count"] >= 17
    assert st["leoquant"]["readonly_verified"] is True
    assert st["eval_summary"]["status"] == "completed"

    created_sessions = []
    prompts = [
        ("casual", "周末放松聊两句吧"),
        ("negotiation", "甲方压价 30% 并要求免费加功能，你怎么看？"),
        ("high_eq", "客户尾款逾期 20 天，帮我写三档高情商回复"),
        ("quant_review", "复盘一下当前 LeoQuant 2 只读快照的仓位敞口"),
    ]
    for sc, msg in prompts:
        resp = client.post(
            "/api/advisor/chat/stream",
            headers=headers,
            json={"message": msg, "scenario": sc},
        )
        assert resp.status_code == 200
        evs = _parse_sse(resp.get_data(as_text=True))
        names = [e[0] for e in evs]
        assert "meta" in names and "content_delta" in names and "done" in names
        meta = next(d for n, d in evs if n == "meta")
        created_sessions.append(meta["session_id"])
        if sc == "quant_review":
            body = "".join(d.get("delta", "") for n, d in evs if n == "content_delta")
            assert "LeoQuant 2" in body
            cit = next(d for n, d in evs if n == "citations")
            assert cit["guard"]["status"] == "verified"

    for sid in created_sessions:
        client.delete(f"/api/advisor/sessions/{sid}", headers=headers)
    reset_rate_limits()
