"""Olympiad Attack Mode: Test-Time Scaling (K=8 parallel TIR + SymPy clustering vote + GenSelect)."""
from __future__ import annotations

import concurrent.futures
import json
import re
import urllib.request
from collections import defaultdict
from typing import Any, Callable, Dict, List, Optional

from business_ai.core.quant_verifier import solve_deterministic_math, verify_quant_response


def _extract_boxed(text: str) -> str:
    raw = str(text or "")
    raw = re.sub(r"<think>[\s\S]*?</think>", "", raw, flags=re.IGNORECASE).strip()
    m = re.findall(r"\\boxed\{([^{}]+)\}", raw)
    if m:
        return m[-1].strip()
    m2 = re.findall(r"(?:最终答案|答案|x\s*=)\s*[:：]?\s*\*?`?(-?\d+(?:/\d+|\.\d+)?)`?\*?", raw, flags=re.IGNORECASE)
    if m2:
        return m2[-1].strip()
    nums = re.findall(r"-?\d+(?:\.\d+)?", raw)
    return nums[-1] if nums else ""


def _symbolic_key(ans: str) -> str:
    s = str(ans or "").strip().replace(" ", "").replace(",", "").replace(r"\,", "")
    if not s:
        return ""
    try:
        import sympy as sp
        expr = sp.simplify(sp.sympify(s))
        return str(expr)
    except Exception:
        return s.lower()


def cluster_and_vote(candidates: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Cluster K candidate solutions by SymPy symbolic equivalence & score with verifier."""
    clusters: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for c in candidates:
        ans = _extract_boxed(c.get("content", ""))
        key = _symbolic_key(ans) or "__NO_BOXED__"
        c["extracted_answer"] = ans
        c["sympy_key"] = key
        clusters[key].append(c)

    ranked = sorted(
        [(k, v) for k, v in clusters.items() if k != "__NO_BOXED__"],
        key=lambda kv: (
            sum(1 for x in kv[1] if x.get("verifier_ok")),
            len(kv[1]),
        ),
        reverse=True,
    )
    if not ranked:
        return {"winner_answer": "", "votes": 0, "total_k": len(candidates), "needs_genselect": True, "clusters": {}}

    top_key, top_group = ranked[0]
    needs_genselect = len(ranked) > 1 and len(ranked[1][1]) >= len(top_group) - 1
    return {
        "winner_answer": top_group[0].get("extracted_answer", top_key),
        "winner_sympy_key": top_key,
        "votes": len(top_group),
        "total_k": len(candidates),
        "needs_genselect": needs_genselect,
        "best_candidate": top_group[0],
        "cluster_sizes": {k: len(v) for k, v in ranked[:5]},
    }


def _ollama_sample(model: str, prompt: str, temp: float = 0.7, ollama_url: str = "http://127.0.0.1:11434") -> str:
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": "你是奥数攻坚专家：先严谨推理，必要时附 ```python 验算代码块，最终唯一答案必须放在 \\boxed{} 中。"},
            {"role": "user", "content": prompt},
        ],
        "stream": False,
        "options": {"temperature": temp, "top_p": 0.95, "top_k": 20, "num_ctx": 16384, "num_predict": 1024},
    }
    req = urllib.request.Request(
        f"{ollama_url.rstrip('/')}/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return str((data.get("message") or {}).get("content") or "")


def run_olympiad_attack(
    query: str,
    model: str = "leobiz:latest",
    k: int = 8,
    sampler: Optional[Callable[[str, int], str]] = None,
) -> Dict[str, Any]:
    """Run K parallel TIR rollouts, verify each in sandbox, cluster via SymPy, and vote."""
    fn = sampler or (lambda q, idx: _ollama_sample(model, q, temp=0.6 + 0.05 * (idx % 4)))
    candidates: List[Dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(k, 4)) as ex:
        futs = {ex.submit(fn, query, i): i for i in range(k)}
        for fut in concurrent.futures.as_completed(futs):
            idx = futs[fut]
            try:
                content = fut.result()
                v = verify_quant_response(query, content)
                candidates.append({"idx": idx, "content": content, "verifier_ok": v["ok"], "violations": v["violations"]})
            except Exception as exc:
                candidates.append({"idx": idx, "content": "", "verifier_ok": False, "violations": [type(exc).__name__]})

    vote = cluster_and_vote(candidates)
    oracle = solve_deterministic_math(query)
    if oracle and oracle.get("solvable"):
        vote["winner_answer"] = str(oracle["answer"])
        vote["oracle_verified"] = oracle["detail"]
        vote["needs_genselect"] = False
    return {
        "mode": "olympiad_tts_genselect",
        "k": k,
        "winner_answer": vote["winner_answer"],
        "votes": vote["votes"],
        "oracle_verified": vote.get("oracle_verified", ""),
        "needs_genselect": vote["needs_genselect"],
        "cluster_sizes": vote.get("cluster_sizes", {}),
        "candidates": candidates,
    }
