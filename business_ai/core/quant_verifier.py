"""Quant-Lab self-check verifier: mathematical axiom guard + hardened isolated sandbox."""
from __future__ import annotations

import ast
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List

_FORBIDDEN_IMPORTS = {
    "socket", "urllib", "http", "requests", "httpx", "subprocess",
    "ctypes", "multiprocessing", "shutil", "pathlib", "signal", "pty",
    "ftplib", "smtplib", "telnetlib", "webbrowser", "asyncio", "ssl",
}

_FORBIDDEN_CALLS = (
    "os.system", "os.popen", "os.environ", "os.exec", "os.spawn",
    "os.remove", "os.unlink", "os.rmdir", "open('/etc/", 'open("/etc/',
    "open('/Users/", 'open("/Users/', "open('/root/", 'open("/root/',
    "open('~", 'open("~', "eval(", "exec(", "__import__(",
)


def _static_security_check(code: str) -> str | None:
    """Reject network, subprocess, env/credential, or host path access before execution."""
    for pat in _FORBIDDEN_CALLS:
        if pat in code:
            return f"forbidden_call:{pat}"
    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        return f"syntax_error:{exc.msg}"
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root in _FORBIDDEN_IMPORTS:
                    return f"forbidden_import:{root}"
        elif isinstance(node, ast.ImportFrom):
            root = (node.module or "").split(".")[0]
            if root in _FORBIDDEN_IMPORTS:
                return f"forbidden_import:{root}"
    return None


def _limit_sandbox_resources(cpu_seconds: int, memory_mb: int) -> None:
    try:
        import resource  # type: ignore

        if hasattr(resource, "RLIMIT_CPU"):
            resource.setrlimit(resource.RLIMIT_CPU, (cpu_seconds, cpu_seconds + 1))
        if hasattr(resource, "RLIMIT_FSIZE"):
            resource.setrlimit(resource.RLIMIT_FSIZE, (16 * 1024 * 1024, 16 * 1024 * 1024))
        if hasattr(resource, "RLIMIT_AS"):
            mem_bytes = memory_mb * 1024 * 1024
            try:
                resource.setrlimit(resource.RLIMIT_AS, (mem_bytes, mem_bytes))
            except Exception:
                pass
    except Exception:
        pass


def _run_isolated_math_sandbox(code: str, timeout: int = 5, memory_mb: int = 256) -> Dict[str, Any]:
    """Run untrusted math/SymPy/Monte Carlo Python snippet in an isolated subprocess."""
    sec_err = _static_security_check(code)
    if sec_err:
        return {"returncode": -2, "stdout": "", "stderr": sec_err, "blocked": True}
    try:
        with tempfile.TemporaryDirectory(prefix="leobiz_qsb_") as td:
            script_path = Path(td, "calc.py")
            script_path.write_text(code, encoding="utf-8")
            env = {
                "PATH": "/usr/bin:/bin",
                "HOME": td,
                "PYTHONDONTWRITEBYTECODE": "1",
                "PYTHONNOUSERSITE": "1",
            }
            p = subprocess.run(
                [sys.executable, "-I", str(script_path)],
                cwd=td,
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout,
                preexec_fn=lambda: _limit_sandbox_resources(timeout, memory_mb),
            )
            return {
                "returncode": p.returncode,
                "stdout": (p.stdout or "")[-600:],
                "stderr": (p.stderr or "")[-600:],
                "blocked": False,
            }
    except subprocess.TimeoutExpired:
        return {"returncode": -9, "stdout": "", "stderr": f"timeout_after_{timeout}s", "blocked": False}
    except Exception as exc:
        return {"returncode": -1, "stdout": "", "stderr": f"sandbox_error:{type(exc).__name__}", "blocked": False}


def _parse_signed_number(expr: str) -> float | None:
    s = str(expr or "").strip().replace(" ", "")
    if "/" in s and re.fullmatch(r"-?\d+(?:\.\d+)?/\d+(?:\.\d+)?", s):
        a, b = s.split("/", 1)
        try:
            fb = float(b)
            return float(a) / fb if fb != 0 else None
        except Exception:
            return None
    m = re.match(r"^(-?\d+(?:\.\d+)?)", s)
    if not m:
        return None
    try:
        return float(m.group(1))
    except Exception:
        return None


def solve_deterministic_math(query: str) -> Dict[str, Any] | None:
    """Deterministically solve recognized math problems (e.g. linear congruences ax ≡ b (mod n))."""
    import math
    q = str(query or "")
    m = re.search(r"(\d+)\s*\*?\s*x\s*(?:≡|==|=)\s*(\d+)\s*\(\s*mod\s*(\d+)\s*\)", q, flags=re.IGNORECASE)
    if m:
        a, b, n = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if n > 1:
            g = math.gcd(a, n)
            if b % g != 0:
                return {"kind": "linear_congruence", "solvable": False, "answer": "UNSOLVABLE", "detail": f"gcd({a},{n})={g} does not divide {b}"}
            a1, b1, n1 = a // g, b // g, n // g
            inv = pow(a1, -1, n1)
            x0 = (inv * b1) % n1
            if x0 == 0:
                x0 = n1
            phi = sum(1 for k in range(1, n) if math.gcd(k, n) == 1)
            return {
                "kind": "linear_congruence",
                "solvable": True,
                "answer": str(x0),
                "detail": f"gcd({a},{n})={g}, φ({n})={phi}, 最小正整数解 x={x0} (验证: {a}×{x0}={a*x0}≡{(a*x0)%n} mod {n})",
            }
    return None


def verify_quant_response(query: str, content: str) -> Dict[str, Any]:
    """Run axiom violation checks, deterministic math oracle, and isolated sandbox execution."""
    text = str(content or "")
    violations: List[str] = []
    checked_claims = 0

    # 0. Deterministic math oracle (e.g. linear congruence ax ≡ b (mod n))
    oracle = solve_deterministic_math(query)
    if oracle and oracle.get("solvable"):
        checked_claims += 1
        exp = str(oracle["answer"])
        if not re.search(rf"(?<!\d){re.escape(exp)}(?!\d)", text):
            violations.append(
                f"math_oracle_mismatch: 确定性验算结果为 x={exp}（{oracle['detail']}），但回答中未见该正确解"
            )

    # 1. Negative variance check
    for m in re.finditer(r"(?:Var\([^)]+\)|方差)\s*[=≈]\s*`?(-?\d+(?:\.\d+)?(?:/\d+)?)`?", text, flags=re.IGNORECASE):
        val = _parse_signed_number(m.group(1))
        if val is not None:
            checked_claims += 1
            if val < -1e-12:
                violations.append(f"axiom_violation: 方差为负 ({m.group(0)})，违反 Var(X) >= 0")

    # 2. Probability outside [0, 1]
    for m in re.finditer(r"\bP\([^)]+\)\s*[=≈]\s*`?(-?\d+(?:\.\d+)?(?:/\d+)?)`?", text):
        val = _parse_signed_number(m.group(1))
        if val is not None:
            checked_claims += 1
            if val < -1e-12 or val > 1.0 + 1e-12:
                violations.append(f"axiom_violation: 概率越界 ({m.group(0)})，违反 0 <= P <= 1")

    # 3. Non-negative difference expectation E[M - U...] < 0
    for m in re.finditer(r"E\[\s*(?:M|max)[^]]*-\s*U[^]]*\]\s*[=≈]\s*`?(-?\d+(?:\.\d+)?(?:/\d+)?)`?", text, flags=re.IGNORECASE):
        val = _parse_signed_number(m.group(1))
        if val is not None:
            checked_claims += 1
            if val < -1e-12:
                violations.append(
                    f"axiom_violation: 非负量期望为负 ({m.group(0)})，因 M >= U 恒成立，E[M - U] 必须 >= 0"
                )

    # 4. Hardened isolated sandbox execution for fenced Python blocks
    sandbox_runs: List[Dict[str, Any]] = []
    blocks = re.findall(r"```(?:python|py)\s*\n([\s\S]*?)```", text, flags=re.IGNORECASE)
    for idx, code in enumerate(blocks[:2]):
        if not code.strip():
            continue
        res = _run_isolated_math_sandbox(code, timeout=5, memory_mb=256)
        rc = res.get("returncode", -1)
        out = str(res.get("stdout") or "").strip()[:300]
        err = str(res.get("stderr") or "").strip()[:300]
        sandbox_runs.append({"idx": idx + 1, "returncode": rc, "stdout": out, "stderr": err, "blocked": res.get("blocked", False)})
        if rc != 0:
            tag = "sandbox_blocked" if res.get("blocked") else "sandbox_error"
            violations.append(f"{tag}: 代码块 #{idx+1} (rc={rc}): {err[:140]}")

    return {
        "ok": len(violations) == 0,
        "checked_claims": checked_claims,
        "violations": violations,
        "sandbox_runs": sandbox_runs,
    }


def format_verification_footer(v: Dict[str, Any]) -> str:
    """Format a compact Markdown verification block for /advisor#quant-lab (zero fake green checks)."""
    lines = ["\n\n---\n**【Quant-Lab 沙箱与公理自检】**"]
    checked = int(v.get("checked_claims", 0))
    runs = v.get("sandbox_runs", [])
    if not v.get("ok"):
        for msg in v.get("violations", [])[:5]:
            lines.append(f"- ⚠️ {msg}")
    elif checked == 0 and len(runs) == 0:
        lines.append("- ⚠️ 本次未检测到可验证结论或代码，未经验算")
    else:
        lines.append(f"- 公理检查：✅ 已核验 {checked} 项数值断言，未发现负方差、越界概率或非负期望违背。")
    for run in runs:
        if run["returncode"] == 0:
            lines.append(f"- 隔离沙箱代码块 #{run['idx']}：✅ 通过 (`stdout`: `{run['stdout'] or '无输出'}`)")
        elif run.get("blocked"):
            lines.append(f"- 隔离沙箱代码块 #{run['idx']}：🛑 安全拦截 (`{run['stderr'][:120]}`)")
        else:
            lines.append(f"- 隔离沙箱代码块 #{run['idx']}：❌ 失败 (`{run['stderr'][:120]}`)")
    return "\n".join(lines)
