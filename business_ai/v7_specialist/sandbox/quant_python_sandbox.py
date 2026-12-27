"""Dual-mode deterministic Python sandbox for financial/quant calculations.

Mode 1 (if Apple `container` microVM CLI is available): read-only mount, network disabled.
Mode 2 (default hardened fallback): isolated subprocess, stripped env, cwd temp,
AST import/call blacklist, memory/CPU/10s hard timeout, whitelist scientific libs.
"""
from __future__ import annotations

import ast
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

ALLOWED_IMPORT_ROOTS: Set[str] = {
    "math", "statistics", "datetime", "decimal", "fractions", "re", "itertools",
    "functools", "collections", "json", "io", "typing", "dataclasses", "copy",
    "numpy", "pandas", "scipy", "sympy", "openpyxl", "statsmodels",
}
FORBIDDEN_IMPORT_ROOTS: Set[str] = {
    "os", "sys", "subprocess", "socket", "requests", "urllib", "httpx", "shutil",
    "pathlib", "glob", "tempfile", "multiprocessing", "threading", "signal",
    "ctypes", "pickle", "marshal", "importlib", "builtins", "pty", "fcntl",
    "resource", "psutil", "http", "ftplib", "smtplib", "webbrowser", "tkinter",
    "IPython", "google", "torch", "transformers",
}
FORBIDDEN_CALL_NAMES: Set[str] = {"eval", "exec", "compile", "__import__", "open", "input", "breakpoint", "exit", "quit"}
FORBIDDEN_ATTR_SUFFIXES = (
    "system", "popen", "remove", "unlink", "rmtree", "chmod", "chown", "kill",
    "connect", "urlopen", "write_text", "write_bytes", "mkdir", "makedirs", "rename",
)


@dataclass
class SandboxResult:
    ok: bool
    result: Any = None
    stdout: str = ""
    error: str = ""
    exit_code: int = 0
    elapsed: float = 0.0
    mode: str = "hardened_subprocess"

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class SandboxPolicyError(ValueError):
    pass


def audit_code_ast(code: str) -> None:
    """Reject dangerous imports/calls before execution."""
    try:
        tree = ast.parse(code or "")
    except SyntaxError as exc:
        raise SandboxPolicyError(f"syntax error: {exc.msg} (line {exc.lineno})") from exc
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                root = a.name.split(".")[0]
                if root in FORBIDDEN_IMPORT_ROOTS or root not in ALLOWED_IMPORT_ROOTS:
                    raise SandboxPolicyError(f"import not allowed: {a.name}")
        elif isinstance(node, ast.ImportFrom):
            root = (node.module or "").split(".")[0]
            if root in FORBIDDEN_IMPORT_ROOTS or root not in ALLOWED_IMPORT_ROOTS:
                raise SandboxPolicyError(f"import from not allowed: {node.module}")
        elif isinstance(node, ast.Call):
            fn = node.func
            if isinstance(fn, ast.Name) and fn.id in FORBIDDEN_CALL_NAMES:
                raise SandboxPolicyError(f"call not allowed: {fn.id}")
            if isinstance(fn, ast.Attribute) and fn.attr in FORBIDDEN_CALL_NAMES:
                raise SandboxPolicyError(f"call not allowed: .{fn.attr}")
            if isinstance(fn, ast.Attribute) and fn.attr in FORBIDDEN_ATTR_SUFFIXES:
                raise SandboxPolicyError(f"attribute call not allowed: .{fn.attr}")
        elif isinstance(node, ast.Attribute) and node.attr in FORBIDDEN_ATTR_SUFFIXES:
            raise SandboxPolicyError(f"attribute access not allowed: .{node.attr}")


def apple_container_available() -> bool:
    """Detect Apple macOS 26+ `container` CLI (hard virtualized microVM)."""
    exe = shutil.which("container")
    if not exe:
        return False
    try:
        r = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=5)
        return r.returncode == 0
    except Exception:
        return False


def build_apple_container_command(code_dir: Path, image: str = "python:3.12-slim", timeout: int = 10) -> List[str]:
    """MicroVM command: read-only code mount, network disabled, resource-limited."""
    return [
        "container", "run", "--rm",
        "--network", "none",
        "--read-only",
        "--cpus", "2",
        "--memory", "512M",
        "--volume", f"{code_dir}:/work:ro",
        "--workdir", "/work",
        image,
        "python", "-I", "/work/runner.py",
    ]


WRAPPER = r'''
import json, sys, traceback, math, statistics, datetime, decimal, fractions, re, itertools, functools, collections
_input_raw = sys.stdin.read() or "{}"
try:
    input_data = json.loads(_input_raw)
except Exception:
    input_data = {}
_globals = {"__name__": "__sandbox__", "__builtins__": __builtins__, "input_data": input_data}
try:
    with open("user_code.py", "r", encoding="utf-8") as f:
        _code = f.read()
    exec(compile(_code, "user_code.py", "exec"), _globals)
    if "result" in _globals:
        val = _globals["result"]
        def _default(o):
            if hasattr(o, "item"):
                return o.item()
            if hasattr(o, "to_dict"):
                return o.to_dict()
            return str(o)
        print("__SANDBOX_RESULT__" + json.dumps(val, default=_default, ensure_ascii=False))
except Exception as exc:
    print("__SANDBOX_ERROR__" + f"{type(exc).__name__}: {exc}", file=sys.stderr)
    sys.exit(3)
'''


def _limits():
    try:
        import resource

        resource.setrlimit(resource.RLIMIT_CPU, (11, 11))
        try:
            resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 * 1024, 768 * 1024 * 1024))
        except Exception:
            pass
    except Exception:
        pass


def _run_hardened(code: str, input_data: Optional[Dict[str, Any]], timeout: float) -> SandboxResult:
    t0 = time.time()
    with tempfile.TemporaryDirectory(prefix="leobiz_sandbox_") as td:
        d = Path(td)
        (d / "user_code.py").write_text(code, encoding="utf-8")
        (d / "runner.py").write_text(WRAPPER, encoding="utf-8")
        env = {"PATH": "/usr/bin:/bin", "PYTHONIOENCODING": "utf-8", "HOME": td, "TMPDIR": td}
        try:
            proc = subprocess.run(
                [sys.executable, "-I", str(d / "runner.py")],
                input=json.dumps(input_data or {}),
                capture_output=True, text=True, timeout=timeout,
                cwd=td, env=env, preexec_fn=_limits if os.name == "posix" else None,
            )
            elapsed = round(time.time() - t0, 3)
            out = proc.stdout or ""
            result = None
            for line in out.splitlines():
                if line.startswith("__SANDBOX_RESULT__"):
                    try:
                        result = json.loads(line[len("__SANDBOX_RESULT__"):])
                    except Exception:
                        result = line[len("__SANDBOX_RESULT__"):]
            err = (proc.stderr or "").strip()
            ok = proc.returncode == 0
            return SandboxResult(ok=ok, result=result, stdout=out, error=err[:1200], exit_code=proc.returncode, elapsed=elapsed, mode="hardened_subprocess")
        except subprocess.TimeoutExpired as exc:
            return SandboxResult(False, None, (exc.stdout or "") if isinstance(exc.stdout, str) else "", f"timeout after {timeout}s", -9, round(time.time() - t0, 3), "hardened_subprocess")
        except Exception as exc:
            return SandboxResult(False, None, "", f"{type(exc).__name__}: {exc}", -1, round(time.time() - t0, 3), "hardened_subprocess")


def run_python(code: str, input_data: Optional[Dict[str, Any]] = None, timeout: float = 10.0, prefer_microvm: bool = True) -> SandboxResult:
    """Execute untrusted quant/finance code deterministically in an isolated process."""
    try:
        audit_code_ast(code)
    except SandboxPolicyError as exc:
        return SandboxResult(False, None, "", f"policy_blocked: {exc}", 126, 0.0, "ast_policy")
    if prefer_microvm and apple_container_available():
        # Attempt microVM first; any runtime failure falls back to hardened subprocess.
        try:
            with tempfile.TemporaryDirectory(prefix="leobiz_mvm_") as td:
                d = Path(td)
                (d / "user_code.py").write_text(code, encoding="utf-8")
                (d / "runner.py").write_text(WRAPPER, encoding="utf-8")
                cmd = build_apple_container_command(d)
                proc = subprocess.run(cmd, input=json.dumps(input_data or {}), capture_output=True, text=True, timeout=timeout + 5)
                if proc.returncode == 0:
                    result = None
                    for line in (proc.stdout or "").splitlines():
                        if line.startswith("__SANDBOX_RESULT__"):
                            try:
                                result = json.loads(line[len("__SANDBOX_RESULT__"):])
                            except Exception:
                                result = line[len("__SANDBOX_RESULT__"):]
                    return SandboxResult(True, result, proc.stdout, (proc.stderr or "")[:1000], 0, 0.0, "apple_container_microvm")
        except Exception:
            pass
    return _run_hardened(code, input_data, timeout)


def run_and_lint(code: str, input_data: Optional[Dict[str, Any]] = None, timeout: float = 10.0) -> Dict[str, Any]:
    from business_ai.v7_specialist.sandbox.quant_linter import lint_code

    lint = lint_code(code)
    res = run_python(code, input_data=input_data, timeout=timeout)
    return {"lint": lint.to_dict(), "sandbox": res.to_dict(), "ok": bool(res.ok and lint.passed)}
