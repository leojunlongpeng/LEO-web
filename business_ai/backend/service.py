from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Generator, List, Optional

from business_ai.core.business_persona import (
    SCENARIOS,
    build_system_prompt,
    has_decision_or_deal_intent,
    is_pure_math_or_code_query,
    resolve_controls,
)
from business_ai.core.quant_verifier import format_verification_footer, verify_quant_response
from business_ai.core.citation_guard import strip_thinking, verify_citations
from business_ai.core.config import AdvisorSettings, get_settings
from business_ai.core.gear_rag import build_gear_context, clean_book_title
from business_ai.core.leoquant_readonly import (
    format_leoquant_context,
    get_leoquant_readonly_snapshot,
)
from business_ai.core.llm_provider import get_engine_status, stream_llm_response
from business_ai.core.rag_engine import DualModeRAGEngine
from business_ai.core.skills_loader import (
    distill_and_save_skill,
    load_all_skills,
    retrieve_skills,
)

_DB_LOCK = threading.RLock()
_RAG_SINGLETON: Optional[DualModeRAGEngine] = None


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def get_rag(settings: AdvisorSettings | None = None) -> DualModeRAGEngine:
    global _RAG_SINGLETON
    with _DB_LOCK:
        if _RAG_SINGLETON is None:
            _RAG_SINGLETON = DualModeRAGEngine(settings or get_settings())
        return _RAG_SINGLETON


def reset_rag_cache() -> None:
    """Invalidate the in-process RAG singleton after cold-pack hot reload."""
    global _RAG_SINGLETON
    with _DB_LOCK:
        _RAG_SINGLETON = None


def _db_path(settings: AdvisorSettings | None = None) -> Path:
    cfg = settings or get_settings()
    return cfg.data_dir / "advisor_sessions.db"


def _connect(settings: AdvisorSettings | None = None) -> sqlite3.Connection:
    p = _db_path(settings)
    p.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(p), timeout=10, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS advisor_sessions (
            session_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            scenario TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS advisor_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            thinking TEXT DEFAULT '',
            scenario TEXT DEFAULT '',
            meta_json TEXT DEFAULT '{}',
            created_at TEXT NOT NULL
        )
        """
    )
    conn.commit()
    return conn


def list_sessions(limit: int = 30, settings: AdvisorSettings | None = None) -> List[Dict[str, Any]]:
    with _DB_LOCK:
        conn = _connect(settings)
        try:
            rows = conn.execute(
                "SELECT session_id, title, scenario, created_at, updated_at FROM advisor_sessions ORDER BY updated_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()


def get_session_messages(session_id: str, settings: AdvisorSettings | None = None) -> List[Dict[str, Any]]:
    with _DB_LOCK:
        conn = _connect(settings)
        try:
            rows = conn.execute(
                "SELECT id, role, content, thinking, scenario, meta_json, created_at FROM advisor_messages WHERE session_id=? ORDER BY id ASC",
                (session_id,),
            ).fetchall()
            out = []
            for r in rows:
                item = dict(r)
                try:
                    item["meta"] = json.loads(item.pop("meta_json") or "{}")
                except Exception:
                    item["meta"] = {}
                out.append(item)
            return out
        finally:
            conn.close()


def delete_session(session_id: str, settings: AdvisorSettings | None = None) -> bool:
    with _DB_LOCK:
        conn = _connect(settings)
        try:
            conn.execute("DELETE FROM advisor_messages WHERE session_id=?", (session_id,))
            cur = conn.execute("DELETE FROM advisor_sessions WHERE session_id=?", (session_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def _upsert_session(session_id: str, title: str, scenario: str, settings: AdvisorSettings | None = None) -> None:
    now = _now_iso()
    with _DB_LOCK:
        conn = _connect(settings)
        try:
            row = conn.execute(
                "SELECT session_id FROM advisor_sessions WHERE session_id=?", (session_id,)
            ).fetchone()
            if row:
                conn.execute(
                    "UPDATE advisor_sessions SET scenario=?, updated_at=? WHERE session_id=?",
                    (scenario, now, session_id),
                )
            else:
                conn.execute(
                    "INSERT INTO advisor_sessions (session_id, title, scenario, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (session_id, title[:48] or "新对话", scenario, now, now),
                )
            conn.commit()
        finally:
            conn.close()


def _save_message(
    session_id: str,
    role: str,
    content: str,
    thinking: str = "",
    scenario: str = "",
    meta: Dict[str, Any] | None = None,
    settings: AdvisorSettings | None = None,
) -> None:
    with _DB_LOCK:
        conn = _connect(settings)
        try:
            conn.execute(
                "INSERT INTO advisor_messages (session_id, role, content, thinking, scenario, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    session_id,
                    role,
                    content,
                    thinking,
                    scenario,
                    json.dumps(meta or {}, ensure_ascii=False),
                    _now_iso(),
                ),
            )
            conn.execute(
                "UPDATE advisor_sessions SET updated_at=? WHERE session_id=?",
                (_now_iso(), session_id),
            )
            conn.commit()
        finally:
            conn.close()


def get_dashboard_status(settings: AdvisorSettings | None = None) -> Dict[str, Any]:
    cfg = settings or get_settings()
    rag_stats = get_rag(cfg).get_stats()
    skills = load_all_skills(cfg)
    engine = get_engine_status(cfg)
    lq = get_leoquant_readonly_snapshot(cfg)
    eval_summary = {
        "status": "pending_milestone3",
        "label": "待里程碑 3 炼丹与三轨评测回填",
        "public_bench": "--",
        "hallucination_score": "--",
        "tof_resistance": "--",
    }
    eval_file = cfg.data_dir / "eval_summary.json"
    if eval_file.is_file():
        try:
            ev = json.loads(eval_file.read_text(encoding="utf-8"))
            eval_summary = {
                "status": "completed",
                "label": ev.get("mode", "eval"),
                "public_bench": ev.get("public_bench", "--"),
                "hallucination_score": ev.get("hallucination_score", "--"),
                "tof_resistance": ev.get("tof_resistance", "--"),
                "note": ev.get("note", ""),
            }
        except Exception:
            pass

    return {
        "ok": True,
        "version": "LeoBiz v6.5",
        "engine": engine,
        "knowledge": {
            "books_count": rag_stats["study_books_count"],
            "indexed_chunks": rag_stats["indexed_chunks_count"],
            "skills_count": len(skills),
            "kg_nodes": rag_stats["kg_nodes"],
            "kg_edges": rag_stats["kg_edges"],
            "embedding_model": rag_stats["embedding_model"],
            "vector_backend": rag_stats["vector_backend"],
            "zero_torch_verified": rag_stats["zero_torch_verified"],
            "book_rag_mode": rag_stats.get("book_rag_mode", "disabled"),
            "book_rag_books": rag_stats.get("book_rag_books", 0),
            "book_rag_chunks": rag_stats.get("book_rag_chunks", 0),
        },
        "leoquant": {
            "available": lq["available"],
            "readonly_verified": True,
            "signal_date": lq["signal_date"],
            "source_mode": lq["source_mode"],
        },
        "eval_summary": eval_summary,
        "scenarios": [
            {"id": sid, "label": m["label"], "default_thinking": m["default_thinking"], "default_red_team": m["default_red_team"]}
            for sid, m in SCENARIOS.items()
        ],
    }


def list_skills_summary(settings: AdvisorSettings | None = None) -> Dict[str, Any]:
    cards = load_all_skills(settings)
    return {
        "ok": True,
        "total": len(cards),
        "cards": [
            {
                "behavior_id": c["behavior_id"],
                "title": c["title"],
                "source": c["source"],
                "scenarios": c["scenarios"],
                "trigger": c["trigger"],
                "file": c["file"],
            }
            for c in cards
        ],
    }


def create_distilled_skill(payload: Dict[str, Any], settings: AdvisorSettings | None = None) -> Dict[str, Any]:
    return distill_and_save_skill(
        title=payload["title"],
        trigger=payload["trigger"],
        steps=payload["steps"],
        pitfall=payload["pitfall"],
        counterexample=payload["counterexample"],
        scenario=payload.get("scenario", "negotiation"),
        settings=settings,
    )


def _format_sse(event: str, data: Dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def stream_chat_sse(
    payload: Dict[str, Any],
    settings: AdvisorSettings | None = None,
) -> Generator[str, None, None]:
    cfg = settings or get_settings()
    query = str(payload.get("message") or "").strip()
    if not query:
        yield _format_sse("error", {"error": "消息内容不能为空"})
        return

    session_id = str(payload.get("session_id") or "").strip() or f"s-{uuid.uuid4().hex[:12]}"
    requested_scenario = str(payload.get("scenario") or "auto")
    high_privacy_lock = bool(payload.get("high_privacy_lock", False))
    confirm_non_zdr = bool(payload.get("confirm_non_zdr_fallback", False))
    olympiad_mode = bool(payload.get("olympiad_mode", False))

    if olympiad_mode:
        from business_ai.core.olympiad_tts import run_olympiad_attack
        yield _format_sse("meta", {"session_id": session_id, "scenario": "quant_review", "scenario_label": "奥数攻坚 (K=8 TIR)", "olympiad_mode": True})
        yield _format_sse("content_delta", {"delta": "⚡ **已开启奥数攻坚**：正在并行推演 8 路 TIR + SymPy 符号聚类择优…\n\n"})
        res = run_olympiad_attack(query=query, model=cfg.ollama_model, k=8)
        ans = res.get("winner_answer") or "未提取到有效 \\boxed{} 答案"
        votes = res.get("votes", 0)
        summary = (
            f"**胜出答案**：`\\boxed{{{ans}}}`（`{votes}/8` 票，聚类分布：`{res.get('cluster_sizes', {})}`）\n"
            f"- 触发 GenSelect 复核：`{'是' if res.get('needs_genselect') else '否'}`\n"
        )
        yield _format_sse("content_delta", {"delta": summary})
        yield _format_sse("done", {"session_id": session_id, "olympiad_mode": True, "winner": ans})
        return

    scenario, enable_thinking, red_team_mode, needs_rag = resolve_controls(
        query=query,
        scenario=requested_scenario,
        enable_thinking=payload.get("enable_thinking"),
        red_team_mode=payload.get("red_team_mode"),
    )

    _upsert_session(session_id, title=query[:26], scenario=scenario, settings=cfg)
    history_rows = get_session_messages(session_id, settings=cfg)
    _save_message(session_id, role="user", content=query, scenario=scenario, settings=cfg)

    pure_math_mode = (scenario == "quant_review") and is_pure_math_or_code_query(query)
    if not pure_math_mode:
        # Also trigger deterministic SymPy verification mode for direct calculus/function/congruence queries
        from business_ai.core.quant_verifier import solve_deterministic_math
        if solve_deterministic_math(query) is not None or is_pure_math_or_code_query(query):
            pure_math_mode = True

    deal_intent = has_decision_or_deal_intent(query)
    general_knowledge_mode = (not pure_math_mode) and (not deal_intent) and (scenario != "casual")
    if general_knowledge_mode:
        # Avoid dragging general knowledge (e.g. psychology) through slow red-team / quant pipelines
        red_team_mode = False
        enable_thinking = False
        rag_res = {"chunks": [], "ppr_paths": [], "mode": "general_knowledge_clean", "book_rag_mode": "disabled"}
        chunks = []
        ppr_paths = []
        skill_cards = []
        lq_snap = {"available": False}
        lq_ctx = ""
        gear_ctx = {"cards": [], "shots": [], "prompt_block": ""}
    elif pure_math_mode:
        rag_res = {"chunks": [], "ppr_paths": [], "mode": "isolated_pure_math", "book_rag_mode": "disabled"}
        chunks = []
        ppr_paths = []
        skill_cards = []
        lq_snap = {"available": False}
        lq_ctx = ""
        gear_ctx = {"cards": [], "shots": [], "prompt_block": ""}
    else:
        rag = get_rag(cfg)
        rag_res = rag.retrieve(query, top_k=3) if needs_rag else {"chunks": [], "ppr_paths": [], "mode": "skipped_casual"}
        chunks = rag_res["chunks"]
        ppr_paths = rag_res["ppr_paths"]
        skill_cards = retrieve_skills(query, scenario=scenario, top_k=3, settings=cfg) if needs_rag else []
        lq_snap = get_leoquant_readonly_snapshot(cfg) if (scenario == "quant_review" and deal_intent) else {"available": False}
        lq_ctx = format_leoquant_context(lq_snap) if lq_snap.get("available") else ""
        gear_ctx = build_gear_context(query, scenario, chunks, skill_cards) if needs_rag else {"cards": [], "shots": [], "prompt_block": ""}

    system_prompt = build_system_prompt(
        scenario=scenario,
        red_team_mode=red_team_mode,
        enable_thinking=enable_thinking,
        retrieved_chunks=chunks,
        ppr_paths=ppr_paths,
        skill_cards=skill_cards,
        leoquant_context=lq_ctx,
        settings=cfg,
        gear_context=gear_ctx.get("prompt_block", ""),
        pure_math_mode=pure_math_mode,
        general_knowledge_mode=general_knowledge_mode,
    )

    messages: List[Dict[str, str]] = [{"role": "system", "content": system_prompt}]
    # Carry up to 12 full turns (24 messages) so multi-turn memory never drops context
    for hm in history_rows[-24:]:
        if hm["role"] in {"user", "assistant"}:
            messages.append({"role": hm["role"], "content": hm["content"]})
    # Pre-solve deterministic math with SymPy before generation so the model never contradicts the exact oracle
    if pure_math_mode:
        from business_ai.core.quant_verifier import solve_deterministic_math
        _pre_oracle = solve_deterministic_math(query)
        if _pre_oracle and _pre_oracle.get("solvable"):
            messages.append({
                "role": "system",
                "content": (
                    f"【SymPy 沙盒预验算真值】答案={_pre_oracle['answer']}（{_pre_oracle['detail']}）。"
                    "请据此给出清晰严谨的完整推导，最终结论数值必须与上述真值完全一致，严禁编造冲突结果。"
                ),
            })
    messages.append({"role": "user", "content": query})

    yield _format_sse(
        "meta",
        {
            "session_id": session_id,
            "scenario": scenario,
            "scenario_label": SCENARIOS[scenario]["label"],
            "enable_thinking": enable_thinking,
            "red_team_mode": red_team_mode,
            "high_privacy_lock": high_privacy_lock,
            "rag_mode": rag_res["mode"],
            "book_rag_mode": rag_res.get("book_rag_mode", "disabled"),
            "gear_cards": [c.get("id") for c in gear_ctx.get("cards", [])],
        },
    )

    raw_acc = ""
    think_buf = ""
    content_buf = ""
    in_think = False
    think_closed = False
    engine_meta: Dict[str, Any] = {}

    for ev in stream_llm_response(
        messages=messages,
        query=query,
        scenario=scenario,
        enable_thinking=enable_thinking,
        red_team_mode=red_team_mode,
        high_privacy_lock=high_privacy_lock,
        confirm_non_zdr_fallback=confirm_non_zdr,
        retrieved_chunks=chunks,
        ppr_paths=ppr_paths,
        skill_cards=skill_cards,
        leoquant_snapshot=lq_snap,
        settings=cfg,
    ):
        etype = ev.get("type")
        if etype == "engine":
            engine_meta = {
                "tier": ev.get("tier"),
                "label": ev.get("label"),
                "privacy": ev.get("privacy"),
            }
            yield _format_sse("engine", engine_meta)
        elif etype == "privacy_gate":
            yield _format_sse(
                "privacy_gate",
                {
                    "session_id": session_id,
                    "available_providers": ev.get("available_providers", []),
                    "message": ev.get("message", ""),
                },
            )
            return
        elif etype == "engine_unavailable":
            yield _format_sse(
                "error",
                {
                    "error": ev.get("error", "未连接任何实时大模型引擎。"),
                    "provider_errors": ev.get("provider_errors", []),
                    "missing_env_hints": ev.get("missing_env_hints", []),
                },
            )
            return
        elif etype == "chunk":
            tok = ev.get("text", "")
            raw_acc += tok
            # Stream-parse <think>...</think> cleanly into separate SSE events
            if not think_closed and "<think>" in raw_acc:
                in_think = True
                if "</think>" in raw_acc:
                    _, after_open = raw_acc.split("<think>", 1)
                    t_full, c_rest = after_open.split("</think>", 1)
                    new_t = t_full[len(think_buf) :]
                    if new_t:
                        think_buf += new_t
                        yield _format_sse("thinking_delta", {"delta": new_t})
                    in_think = False
                    think_closed = True
                    c_clean = c_rest.replace("</think>", "").lstrip("\n")
                    new_c = c_clean[len(content_buf) :]
                    if new_c:
                        content_buf += new_c
                        yield _format_sse("content_delta", {"delta": new_c})
                else:
                    _, after_open = raw_acc.split("<think>", 1)
                    new_t = after_open[len(think_buf) :]
                    if new_t:
                        think_buf += new_t
                        yield _format_sse("thinking_delta", {"delta": new_t})
            elif in_think:
                continue
            else:
                clean_tok = tok.replace("</think>", "").replace("<think>", "")
                if clean_tok:
                    content_buf += clean_tok
                    yield _format_sse("content_delta", {"delta": clean_tok})

    # Guard against models that finish inside <think> without closing </think> (be honest, never fake convergence)
    if not content_buf.strip() and think_buf.strip():
        aborted_msg = "⚠️ 思考过程未正常收敛，已中止（未完成推导，请勿采信）"
        content_buf = aborted_msg
        yield _format_sse("content_delta", {"delta": aborted_msg})

    visible_final = strip_thinking(content_buf or raw_acc)

    # Quant-Lab self-check loop: axiom guard + isolated sandbox execution (+ 1 auto-correction turn)
    loop_aborted = ("生成出现重复循环，已中止" in visible_final) or ("思考过程未正常收敛，已中止" in visible_final)
    if pure_math_mode and visible_final.strip() and not loop_aborted:
        qv = verify_quant_response(query, visible_final)
        if not qv["ok"]:
            err_summary = "\n".join(f"- {v}" for v in qv["violations"][:5])
            oracle_truth = str(qv.get("oracle_detail") or "").strip()
            fix_header = "\n\n---\n**【检测到公理/沙箱偏差，已按 SymPy 沙盒真值自动修正】**\n"
            yield _format_sse("content_delta", {"delta": fix_header})
            visible_final += fix_header
            truth_block = f"\n确定性 SymPy 真值（必须严格以此为准）：{oracle_truth}\n" if oracle_truth else ""
            fix_messages = list(messages) + [
                {"role": "assistant", "content": content_buf or visible_final},
                {
                    "role": "user",
                    "content": (
                        "系统自动 Stop-and-Execute 沙盒验算发现你的上一版回答存在以下偏差：\n"
                        f"{err_summary}\n{truth_block}\n"
                        "请严格以上述 SymPy/沙盒实算真值为准，简明给出修正后的最终结论与关键步骤，禁止重复错误数值或伪造代码输出。"
                    ),
                },
            ]
            fix_acc = ""
            for fev in stream_llm_response(
                messages=fix_messages,
                query=query,
                scenario=scenario,
                enable_thinking=False,
                red_team_mode=False,
                high_privacy_lock=high_privacy_lock,
                confirm_non_zdr_fallback=confirm_non_zdr,
                retrieved_chunks=[],
                ppr_paths=[],
                skill_cards=[],
                leoquant_snapshot={"available": False},
                settings=cfg,
            ):
                if fev.get("type") == "chunk":
                    ftok = fev.get("text", "").replace("<think>", "").replace("</think>", "")
                    if ftok:
                        fix_acc += ftok
                        yield _format_sse("content_delta", {"delta": ftok})
            if fix_acc.strip():
                visible_final += fix_acc
                qv = verify_quant_response(query, fix_acc)
        footer = format_verification_footer(qv)
        visible_final += footer
        yield _format_sse("content_delta", {"delta": footer})

    guard = verify_citations(
        response_text=visible_final,
        retrieved_chunks=chunks,
        ppr_paths=ppr_paths,
        leoquant_snapshot=lq_snap if lq_snap.get("available") else None,
        skill_cards=skill_cards,
        extra_known_books=None,
    )

    clean_books = []
    seen_bt = set()
    for c in chunks:
        bt = clean_book_title(c.get("book_title", ""))
        if not bt or bt in seen_bt:
            continue
        seen_bt.add(bt)
        clean_books.append(
            {
                "chunk_id": c.get("chunk_id"),
                "book_title": bt,
                "chapter": "",
                "retriever": c.get("retriever", "bm25"),
            }
        )

    has_citations = bool(clean_books)
    citations_payload = {
        "has_citations": has_citations,
        "books": clean_books[:3],
        "ppr_paths": [],
        "skills": [],
        "leoquant_source": (
            {
                "available": True,
                "signal_date": lq_snap.get("signal_date"),
                "source_mode": lq_snap.get("source_mode"),
            }
            if lq_snap.get("available")
            else None
        ),
        "guard": {
            "status": guard["status"],
            "verified_books": guard["verified_books"],
            "unverified_books": guard["unverified_books"],
            "verified_numbers": guard["verified_numbers"],
            "unverified_numbers": guard["unverified_numbers"],
        },
    }

    final_stored = visible_final

    _save_message(
        session_id,
        role="assistant",
        content=final_stored,
        thinking=think_buf.strip(),
        scenario=scenario,
        meta={"engine": engine_meta, "citations": citations_payload},
        settings=cfg,
    )

    yield _format_sse("citations", citations_payload)
    yield _format_sse(
        "done",
        {
            "session_id": session_id,
            "engine": engine_meta,
            "guard_status": guard["status"],
        },
    )
