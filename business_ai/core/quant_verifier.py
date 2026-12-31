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


def _normalize_sympy_expr(raw: str) -> str:
    s = str(raw or "").strip()
    s = s.replace("−", "-").replace("–", "-").replace("×", "*").replace("·", "*")
    s = s.replace("^", "**").replace("e**x", "exp(x)").replace("e^x", "exp(x)")
    s = re.sub(r"\be\*\*\(([^)]+)\)", r"exp(\1)", s)
    s = re.sub(r"\be\*\*([A-Za-z0-9_]+)", r"exp(\1)", s)
    # Implicit multiplication: 3x -> 3*x, 9x -> 9*x, x exp -> x*exp, )( -> )*(
    s = re.sub(r"(\d)\s*([A-Za-z(])", r"\1*\2", s)
    s = re.sub(r"([xX])\s*(exp|sin|cos|tan|log|ln|sqrt)\(", r"\1*\2(", s)
    s = re.sub(r"([xX])\s*\(", r"\1*(", s)
    s = re.sub(r"\)\s*\(", r")*(", s)
    return s.strip()


def solve_deterministic_math(query: str) -> Dict[str, Any] | None:
    """Deterministically solve recognized math problems: linear congruences, closed-interval extrema, definite integrals."""
    import math
    q = str(query or "")

    # 1. Linear congruence: ax ≡ b (mod n)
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
                "expected_tokens": [str(x0)],
                "detail": f"gcd({a},{n})={g}, φ({n})={phi}, 最小正整数解 x={x0} (验证: {a}×{x0}={a*x0}≡{(a*x0)%n} mod {n})",
            }

    # 2. Closed-interval extrema: f(x) = <expr> on [a, b]
    mf = re.search(
        r"f\s*\(\s*x\s*\)\s*=\s*([^\n，,。;；]+?)\s*(?:在|on)(?:闭?区间)?\s*\[\s*(-?\d+(?:\.\d+)?)\s*[,，]\s*(-?\d+(?:\.\d+)?)\s*\]",
        q,
        flags=re.IGNORECASE,
    )
    if mf:
        try:
            import sympy as sp
            x = sp.Symbol("x", real=True)
            expr_str = _normalize_sympy_expr(mf.group(1))
            a_val = sp.nsimplify(mf.group(2))
            b_val = sp.nsimplify(mf.group(3))
            if float(a_val) < float(b_val):
                f = sp.sympify(expr_str, locals={"x": x, "exp": sp.exp, "sin": sp.sin, "cos": sp.cos, "tan": sp.tan, "log": sp.log, "ln": sp.log, "sqrt": sp.sqrt, "e": sp.E, "pi": sp.pi})
                fp = sp.diff(f, x)
                crits = [sp.simplify(p) for p in sp.solve(sp.Eq(fp, 0), x) if p.is_real]
                pts = [a_val, b_val] + [p for p in crits if float(a_val) <= float(p) <= float(b_val)]
                # deduplicate by numeric value
                uniq_pts = []
                for p in pts:
                    if not any(abs(float(p) - float(u)) < 1e-12 for u in uniq_pts):
                        uniq_pts.append(p)
                vals = [(p, sp.simplify(f.subs(x, p))) for p in uniq_pts]
                max_pt, max_v = max(vals, key=lambda kv: float(kv[1]))
                min_pt, min_v = min(vals, key=lambda kv: float(kv[1]))
                max_s = str(max_v)
                min_s = str(min_v)
                return {
                    "kind": "func_extrema",
                    "solvable": True,
                    "answer": f"max={max_s}, min={min_s}",
                    "expected_tokens": [max_s, min_s],
                    "detail": f"f'(x)={fp}; 最大值 f({max_pt})={max_s}, 最小值 f({min_pt})={min_s}",
                }
        except Exception:
            pass

    # 3. Definite integral: ∫_a^b <expr> dx or \int_a^b <expr> dx
    mi = re.search(
        r"(?:∫|\\int)\s*_\{?\s*(-?\d+(?:\.\d+)?)\s*\}?\s*\^\{?\s*(-?\d+(?:\.\d+)?)\s*\}?\s*(.+?)\s*(?:d\s*x|\\,?\s*dx)",
        q,
        flags=re.IGNORECASE,
    )
    if mi:
        try:
            import sympy as sp
            x = sp.Symbol("x", real=True)
            a_val = sp.nsimplify(mi.group(1))
            b_val = sp.nsimplify(mi.group(2))
            body_raw = mi.group(3).strip().replace("eˣ", "exp(x)").replace("x^", "x**")
            body = _normalize_sympy_expr(body_raw)
            f = sp.sympify(body, locals={"x": x, "exp": sp.exp, "sin": sp.sin, "cos": sp.cos, "tan": sp.tan, "log": sp.log, "ln": sp.log, "sqrt": sp.sqrt, "e": sp.E, "pi": sp.pi})
            res = sp.simplify(sp.integrate(f, (x, a_val, b_val)))
            res_s = str(res)
            res_f = f"{float(res.evalf()):.6g}"
            return {
                "kind": "definite_integral",
                "solvable": True,
                "answer": res_s,
                "expected_tokens": [res_s],
                "detail": f"∫_{a_val}^{b_val} ({f}) dx = {res_s} (≈ {res_f})",
            }
        except Exception:
            pass

    return None


def _extract_numeric_tokens(s: str) -> List[float]:
    nums: List[float] = []
    for m in re.findall(r"(?<![A-Za-z0-9_])(-?\d+(?:\.\d+)?)(?![A-Za-z0-9_])", str(s or "")):
        try:
            nums.append(float(m))
        except Exception:
            pass
    return nums


def verify_quant_response(query: str, content: str) -> Dict[str, Any]:
    """Run axiom violation checks, deterministic SymPy math oracle, and isolated sandbox execution."""
    text = str(content or "")
    violations: List[str] = []
    checked_claims = 0
    oracle_detail = ""

    # 0. Deterministic SymPy math oracle (linear congruence / closed-interval extrema / definite integral)
    prose_without_code = re.sub(r"```(?:python|py)\s*\n[\s\S]*?```", " ", text, flags=re.IGNORECASE)
    oracle = solve_deterministic_math(query)
    if oracle and oracle.get("solvable"):
        checked_claims += 1
        oracle_detail = f"{oracle.get('answer')}（{oracle.get('detail')}）"
        exp_tokens = oracle.get("expected_tokens") or [str(oracle["answer"])]
        missing = [t for t in exp_tokens if not re.search(rf"(?<![0-9A-Za-z]){re.escape(str(t))}(?![0-9A-Za-z])", prose_without_code)]
        if missing:
            violations.append(
                f"math_oracle_mismatch: SymPy 确定性实算结果为 {oracle['answer']}（{oracle['detail']}），但回答中缺少正确值 {missing}"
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

    # 4. Hardened isolated sandbox execution for fenced Python/SymPy blocks + stdout consistency check
    sandbox_runs: List[Dict[str, Any]] = []
    prose_nums = _extract_numeric_tokens(prose_without_code)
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
        elif out:
            checked_claims += 1
            out_nums = _extract_numeric_tokens(out)
            if out_nums and prose_nums:
                missing_out = [v for v in out_nums[:4] if not any(abs(v - p) <= max(1e-4, 1e-3 * abs(v)) for p in prose_nums)]
                if missing_out:
                    violations.append(
                        f"sandbox_stdout_mismatch: 代码块 #{idx+1} 沙盒实算 stdout=`{out}`，但正文未出现或与之矛盾（缺失值: {missing_out}）"
                    )

    return {
        "ok": len(violations) == 0,
        "checked_claims": checked_claims,
        "violations": violations,
        "sandbox_runs": sandbox_runs,
        "oracle_detail": oracle_detail,
    }


def format_verification_footer(v: Dict[str, Any]) -> str:
    """Format a compact Markdown verification block for /advisor#quant-lab (zero fake green checks)."""
    lines = ["\n\n---\n**【Quant-Lab 沙箱与公理自检】**"]
    checked = int(v.get("checked_claims", 0))
    runs = v.get("sandbox_runs", [])
    oracle_detail = str(v.get("oracle_detail") or "").strip()
    if oracle_detail:
        lines.append(f"- ✓ SymPy 实算核验：`{oracle_detail}`")
    if not v.get("ok"):
        for msg in v.get("violations", [])[:5]:
            lines.append(f"- ⚠️ {msg}")
    elif checked == 0 and len(runs) == 0:
        lines.append("- ⚠️ 本次未检测到可验证结论或代码，未经验算")
    else:
        lines.append(f"- 公理检查：✅ 已核验 {checked} 项数值/符号断言，未发现负方差、越界概率或伪造输出。")
    for run in runs:
        if run["returncode"] == 0:
            lines.append(f"- ✓ SymPy 实算核验（沙箱代码块 #{run['idx']}）：✅ 通过 (`stdout`: `{run['stdout'] or '无输出'}`)")
        elif run.get("blocked"):
            lines.append(f"- 隔离沙箱代码块 #{run['idx']}：🛑 安全拦截 (`{run['stderr'][:120]}`)")
        else:
            lines.append(f"- 隔离沙箱代码块 #{run['idx']}：❌ 失败 (`{run['stderr'][:120]}`)")
    return "\n".join(lines)
