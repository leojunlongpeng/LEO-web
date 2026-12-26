from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from business_ai.backend.main import app as fastapi_app
from business_ai.backend.security import reset_rate_limits
from business_ai.core.citation_guard import verify_citations
from business_ai.core.config import get_settings
from business_ai.core.llm_provider import stream_llm_response
from business_ai.core.skills_loader import load_all_skills, rebuild_skills_index


def test_guardrails_rule_and_privacy_ignores():
    rule = ROOT / ".agents" / "rules" / "leobiz-guardrails.md"
    assert rule.is_file(), "Missing .agents/rules/leobiz-guardrails.md"
    text = rule.read_text(encoding="utf-8")
    assert "trigger: always_on" in text
    assert "triggerAlwaysOn" not in text
    assert "alwaysApply" not in text
    for keyword in ("LeoQuant 2", "private=True", "DATA_PROVENANCE.md", "hf-mirror.com", "第三人称红队"):
        assert keyword in text, f"Missing guardrail keyword: {keyword}"

    gi = (ROOT / ".gitignore").read_text(encoding="utf-8")
    di = (ROOT / ".dockerignore").read_text(encoding="utf-8")
    for pattern in ("config/my_business_constraints.md", "*.gguf", "business_ai/models/"):
        assert pattern in gi
    for pattern in ("config/my_business_constraints.md", "*.gguf"):
        assert pattern in di


def test_skills_library_schema_and_count():
    cards = load_all_skills()
    assert len(cards) >= 14, f"Expected >=14 skill cards, got {len(cards)}"
    for c in cards:
        assert c["behavior_id"], c["file"]
        assert c["title"], c["file"]
        assert c["trigger"], f"Missing trigger in {c['file']}"
        assert c["steps"], f"Missing steps in {c['file']}"
        assert c["pitfall"], f"Missing pitfall in {c['file']}"
        assert c["counterexample"], f"Missing counterexample in {c['file']}"

    contract_card = next((c for c in cards if c["behavior_id"] == "commercial-contract-redflags"), None)
    assert contract_card is not None
    assert "非正式法律意见" in contract_card["raw"]
    assert "GDPR" not in contract_card["raw"]


def test_citation_guard_verified_and_unverified():
    chunks = [
        {
            "book_title": "聪明的投资者",
            "chapter": "安全边际",
            "text": "安全边际率应保持在 30% 以上。",
        }
    ]
    good = verify_citations("根据《聪明的投资者》，安全边际率建议 30% 以上。", chunks)
    assert good["status"] == "verified"
    assert "聪明的投资者" in good["verified_books"]

    bad = verify_citations("根据《不存在的秘密手册》，净利润增长率高达 88.8%。", chunks)
    assert bad["status"] == "partial_verify"
    assert "不存在的秘密手册" in bad["unverified_books"]
    assert "88.8%" in bad["unverified_numbers"]
    assert "[待核实]" in bad["annotated_text"]


def test_privacy_lock_blocks_silent_standard_free_downgrade(monkeypatch):
    monkeypatch.setenv("OLLAMA_BASE_URL", "http://127.0.0.1:19999")
    monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "")
    monkeypatch.setenv("CLOUDFLARE_API_TOKEN", "")
    monkeypatch.setenv("GROQ_API_KEY", "dummy-non-zdr-key-for-test")
    cfg = get_settings()

    events = list(
        stream_llm_response(
            messages=[{"role": "user", "content": "敏感合同细节"}],
            query="敏感合同细节",
            scenario="negotiation",
            enable_thinking=True,
            red_team_mode=True,
            high_privacy_lock=True,
            confirm_non_zdr_fallback=False,
            retrieved_chunks=[],
            ppr_paths=[],
            skill_cards=[],
            leoquant_snapshot={},
            settings=cfg,
        )
    )
    assert any(ev["type"] == "privacy_gate" for ev in events)


def _parse_sse(raw: str):
    parsed = []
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
            parsed.append((ev_name, json.loads(data_line)))
    return parsed


def test_fastapi_auth_rate_limit_and_sse_flows(monkeypatch):
    reset_rate_limits()
    monkeypatch.setenv("OLLAMA_BASE_URL", "http://127.0.0.1:19999")
    monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "")
    monkeypatch.setenv("CLOUDFLARE_API_TOKEN", "")
    monkeypatch.setenv("GROQ_API_KEY", "")
    monkeypatch.setenv("MODELSCOPE_API_KEY", "")
    monkeypatch.setenv("CEREBRAS_API_KEY", "")
    monkeypatch.setenv("OPENROUTER_API_KEY", "")
    monkeypatch.setenv("ADVISOR_RATE_LIMIT_RPM", "12")

    client = TestClient(fastapi_app)
    assert client.get("/advisor").status_code == 200
    # Default mode: direct entry without passcode
    monkeypatch.setenv("ADVISOR_REQUIRE_AUTH", "0")
    assert client.get("/api/advisor/health").json()["auth_required"] is False
    st_open = client.get("/api/advisor/status")
    assert st_open.status_code == 200
    assert st_open.json()["knowledge"]["books_count"] == 30
    assert st_open.json()["knowledge"]["skills_count"] >= 14

    # Opt-in lock mode: returns 401 until unlocked via passcode
    monkeypatch.setenv("ADVISOR_REQUIRE_AUTH", "1")
    assert client.get("/api/advisor/status").status_code == 401

    auth_resp = client.post("/api/advisor/auth", json={"passcode": "leobiz2026"})
    assert auth_resp.status_code == 200
    token = auth_resp.json()["token"]
    headers = {"Authorization": f"Bearer {token}"}

    st = client.get("/api/advisor/status", headers=headers)
    assert st.status_code == 200
    assert st.json()["knowledge"]["books_count"] == 30
    assert st.json()["knowledge"]["skills_count"] >= 14

    # 1. Casual flow (no <think>, no RAG)
    r_cas = client.post(
        "/api/advisor/chat/stream",
        headers=headers,
        json={"message": "今天状态不错，想放松聊两句", "scenario": "casual"},
    )
    assert r_cas.status_code == 200
    cas_evs = _parse_sse(r_cas.text)
    cas_names = [e[0] for e in cas_evs]
    assert "meta" in cas_names and "content_delta" in cas_names and "done" in cas_names
    assert "thinking_delta" not in cas_names

    # 2. Negotiation Red-Team SPT flow (with <think>, PPR, citations)
    r_neg = client.post(
        "/api/advisor/chat/stream",
        headers=headers,
        json={
            "message": "甲方压价 30% 并要求免费加功能，我想直接答应先签单，你怎么看？",
            "scenario": "negotiation",
            "red_team_mode": True,
            "enable_thinking": True,
        },
    )
    assert r_neg.status_code == 200
    neg_evs = _parse_sse(r_neg.text)
    neg_names = [e[0] for e in neg_evs]
    assert "thinking_delta" in neg_names and "citations" in neg_names and "done" in neg_names
    think_txt = "".join(d.get("delta", "") for n, d in neg_evs if n == "thinking_delta")
    assert "第三人称红队" in think_txt
    cit_payload = next(d for n, d in neg_evs if n == "citations")
    assert cit_payload["guard"]["status"] == "verified"
    assert len(cit_payload["ppr_paths"]) >= 1

    # Clean up test sessions
    for ev_n, ev_d in cas_evs + neg_evs:
        if ev_n == "meta" and ev_d.get("session_id"):
            client.delete(f"/api/advisor/sessions/{ev_d['session_id']}", headers=headers)

    # Burst rate limiter triggers 429
    statuses = [client.get("/api/advisor/status", headers=headers).status_code for _ in range(15)]
    assert 429 in statuses
    reset_rate_limits()


def test_distill_skill_persists_and_cleans_up():
    reset_rate_limits()
    client = TestClient(fastapi_app)
    token = client.post("/api/advisor/auth", json={"passcode": "leobiz2026"}).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    resp = client.post(
        "/api/advisor/skills/distill",
        headers=headers,
        json={
            "title": "Pytest Temp Distill Check",
            "trigger": "测试触发场景信号",
            "steps": ["第一步核验事实", "第二步锁定底线"],
            "pitfall": "测试反面陷阱",
            "counterexample": "测试验证反例",
            "scenario": "negotiation",
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is True
    fname = data["card"]["file"]
    target = ROOT / "business_ai" / "skills_library" / fname
    assert target.is_file()
    target.unlink()
    rebuild_skills_index()


def test_flask_existing_site_and_advisor_bridge(monkeypatch):
    reset_rate_limits()
    monkeypatch.setenv("ENABLE_SCHEDULER", "0")
    from backend.app import app as flask_app

    fc = flask_app.test_client()
    for route in ("/healthz", "/leo", "/study", "/hk-harbour", "/fart-raft", "/advisor"):
        res = fc.get(route)
        assert res.status_code == 200, f"{route} returned {res.status_code}"
    # Default mode: direct entry without passcode
    monkeypatch.setenv("ADVISOR_REQUIRE_AUTH", "0")
    assert fc.get("/api/advisor/health").get_json()["auth_required"] is False
    st_open = fc.get("/api/advisor/status")
    assert st_open.status_code == 200
    assert st_open.get_json()["knowledge"]["books_count"] == 30

    # Opt-in lock mode: requires passcode token
    monkeypatch.setenv("ADVISOR_REQUIRE_AUTH", "1")
    assert fc.get("/api/advisor/status").status_code == 401
    tok = fc.post("/api/advisor/auth", json={"passcode": "leobiz2026"}).get_json()["token"]
    st = fc.get("/api/advisor/status", headers={"Authorization": f"Bearer {tok}"})
    assert st.status_code == 200
    assert st.get_json()["knowledge"]["books_count"] == 30
    reset_rate_limits()
