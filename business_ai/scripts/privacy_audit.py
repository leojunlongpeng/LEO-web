from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List

ROOT = Path(__file__).resolve().parent.parent.parent

REQUIRED_IGNORE_PATTERNS = [
    ".env",
    "config/my_business_constraints.md",
    "business_ai/data/raw_books",
    "business_ai/data/private",
    "business_ai/data/distill_out",
    "business_ai/models",
    "*.gguf",
    "business_ai/data/*.db",
    "business_ai/data/*.sqlite*",
]

FORBIDDEN_RENDER_DEPS = [
    "torch",
    "transformers",
    "unsloth",
    "bitsandbytes",
    "sentence-transformers",
    "pymupdf",
    "akshare",
    "baostock",
]

SECRET_PATTERNS = [
    ("openai_like_key", re.compile(r"\bsk-[A-Za-z0-9]{20,}\b")),
    ("hf_token", re.compile(r"\bhf_[A-Za-z0-9]{20,}\b")),
    ("gh_pat", re.compile(r"\bghp_[A-Za-z0-9]{20,}\b")),
    ("groq_key", re.compile(r"\bgsk_[A-Za-z0-9]{20,}\b")),
    ("google_key", re.compile(r"\bAIza[0-9A-Za-z\-_]{25,}\b")),
]


def _check_guardrails() -> Dict[str, Any]:
    rule = ROOT / ".agents" / "rules" / "leobiz-guardrails.md"
    if not rule.is_file():
        return {"name": "guardrails_rule", "passed": False, "detail": "missing file"}
    txt = rule.read_text(encoding="utf-8")
    ok = (
        "trigger: always_on" in txt
        and "triggerAlwaysOn" not in txt
        and "alwaysApply" not in txt
    )
    return {"name": "guardrails_rule", "passed": ok, "detail": "trigger: always_on verified" if ok else "invalid frontmatter"}


def _check_ignores() -> Dict[str, Any]:
    gi = (ROOT / ".gitignore").read_text(encoding="utf-8") if (ROOT / ".gitignore").is_file() else ""
    di = (ROOT / ".dockerignore").read_text(encoding="utf-8") if (ROOT / ".dockerignore").is_file() else ""
    missing = []
    for pat in REQUIRED_IGNORE_PATTERNS:
        if pat not in gi:
            missing.append(f".gitignore:{pat}")
        if pat not in di:
            missing.append(f".dockerignore:{pat}")
    return {"name": "gitignore_and_dockerignore", "passed": not missing, "detail": "all protected" if not missing else f"missing={missing}"}


def _check_dockerfile_exclusions() -> Dict[str, Any]:
    df = (ROOT / "Dockerfile").read_text(encoding="utf-8") if (ROOT / "Dockerfile").is_file() else ""
    copy_lines = [ln.strip() for ln in df.splitlines() if ln.strip().upper().startswith("COPY ")]
    forbidden = [".env", "config/my_business_constraints.md", "tmp_books_import", "leo_quant_2.py"]
    bad = [ln for ln in copy_lines if any(f in ln for f in forbidden)]
    has_bai = any("business_ai" in ln for ln in copy_lines)
    ok = (not bad) and has_bai
    return {"name": "dockerfile_exclusions", "passed": ok, "detail": "clean COPY directives" if ok else f"bad={bad}, has_bai={has_bai}"}


def _check_render_requirements_zero_torch() -> Dict[str, Any]:
    req_path = ROOT / "requirements.txt"
    txt = req_path.read_text(encoding="utf-8").lower() if req_path.is_file() else ""
    pkg_names = [
        re.split(r"[=<>!~\s\[]", ln.strip())[0]
        for ln in txt.splitlines()
        if ln.strip() and not ln.strip().startswith("#")
    ]
    found = [d for d in FORBIDDEN_RENDER_DEPS if d in pkg_names]
    return {"name": "render_requirements_zero_torch", "passed": not found, "detail": "lean & zero-PyTorch" if not found else f"forbidden={found}"}


def _check_private_push_enforcement() -> Dict[str, Any]:
    violations: List[str] = []
    calls = 0
    for p in (ROOT / "business_ai").rglob("*"):
        if not p.is_file() or p.suffix not in {".py", ".ipynb"}:
            continue
        if "tests" in p.parts or p.name == "privacy_audit.py":
            continue
        txt = p.read_text(encoding="utf-8", errors="ignore")
        for m in re.finditer(r"push_to_hub\(([^)]*)\)", txt):
            calls += 1
            args = m.group(1)
            if "private=False" in args or "private=True" not in args:
                violations.append(f"{p.relative_to(ROOT)}: push_to_hub({args})")
    return {
        "name": "private_model_push_enforced",
        "passed": not violations,
        "detail": f"{calls} push_to_hub calls verified private=True" if not violations else f"violations={violations}",
    }


def _check_secret_leak_scan() -> Dict[str, Any]:
    targets = [
        ROOT / "business_ai",
        ROOT / "backend",
        ROOT / "frontend" / "advisor",
        ROOT / "docs",
        ROOT / "BUSINESS_AI_SETUP.md",
        ROOT / ".env.example",
    ]
    text_exts = {".py", ".js", ".css", ".html", ".md", ".json", ".jsonl", ".ipynb", ".yaml", ".yml", ".txt", ".example"}
    hits: List[str] = []
    for t in targets:
        if not t.exists():
            continue
        files = [t] if t.is_file() else [p for p in t.rglob("*") if p.is_file()]
        for fp in files:
            if any(part in {".venv", "__pycache__", ".pytest_cache"} for part in fp.parts):
                continue
            if fp.suffix.lower() not in text_exts and fp.name != ".env.example":
                continue
            if fp.stat().st_size > 2 * 1024 * 1024:
                continue
            txt = fp.read_text(encoding="utf-8", errors="ignore")
            for pname, pat in SECRET_PATTERNS:
                if pat.search(txt):
                    hits.append(f"{fp.relative_to(ROOT)}:{pname}")
    return {"name": "secret_leak_scan", "passed": not hits, "detail": "0 leaked tokens found" if not hits else f"hits={hits}"}


def _check_css_scope_isolation() -> Dict[str, Any]:
    adv_css = ROOT / "frontend" / "advisor" / "advisor.css"
    if not adv_css.is_file():
        return {"name": "css_scope_isolation", "passed": False, "detail": "advisor.css missing"}

    raw = re.sub(r"/\*[\s\S]*?\*/", "", adv_css.read_text(encoding="utf-8"))
    unscoped: List[str] = []

    # Simple brace-depth parser verifying every non-@-rule selector includes .advisor-page
    buf = ""
    depth = 0
    in_at_rule_block = False
    at_depth = -1
    for ch in raw:
        if ch == "{":
            sel = buf.strip()
            buf = ""
            if sel.startswith("@"):
                in_at_rule_block = True
                at_depth = depth
            else:
                if depth == 0 or (in_at_rule_block and depth == at_depth + 1):
                    for part in sel.split(","):
                        p = part.strip()
                        if p and ".advisor-page" not in p:
                            unscoped.append(p[:60])
            depth += 1
        elif ch == "}":
            depth = max(0, depth - 1)
            buf = ""
            if in_at_rule_block and depth <= at_depth:
                in_at_rule_block = False
                at_depth = -1
        elif ch == ";":
            if depth == 0:
                buf = ""
            else:
                buf = ""
        else:
            buf += ch

    global_leaks: List[str] = []
    for gf in ("frontend/styles.css", "frontend/tv-home.css", "frontend/liquid-glass.css", "frontend/study/study-room.css"):
        gp = ROOT / gf
        if gp.is_file() and ".advisor-page" in gp.read_text(encoding="utf-8", errors="ignore"):
            global_leaks.append(gf)

    ok = (not unscoped) and (not global_leaks)
    return {
        "name": "css_scope_isolation",
        "passed": ok,
        "detail": "100% scoped to .advisor-page" if ok else f"unscoped={unscoped}, global_leaks={global_leaks}",
    }


def _check_leoquant_readonly() -> Dict[str, Any]:
    ro_file = ROOT / "business_ai" / "core" / "leoquant_readonly.py"
    ro_ok = ro_file.is_file() and '"readonly_verified": True' in ro_file.read_text(encoding="utf-8")
    violations: List[str] = []
    write_pat = re.compile(r"(leo_quant_2\.py|legacy_quant).{0,40}open\([^)]*['\"][wa]", re.DOTALL)
    for p in (ROOT / "business_ai").rglob("*.py"):
        if "tests" in p.parts or p.name == "privacy_audit.py":
            continue
        txt = p.read_text(encoding="utf-8", errors="ignore")
        if write_pat.search(txt):
            violations.append(str(p.relative_to(ROOT)))
    ok = ro_ok and (not violations)
    return {
        "name": "leoquant_readonly_protection",
        "passed": ok,
        "detail": "strictly read-only verified" if ok else f"ro_ok={ro_ok}, violations={violations}",
    }


def run_privacy_audit() -> Dict[str, Any]:
    checks = [
        _check_guardrails(),
        _check_ignores(),
        _check_dockerfile_exclusions(),
        _check_render_requirements_zero_torch(),
        _check_private_push_enforcement(),
        _check_secret_leak_scan(),
        _check_css_scope_isolation(),
        _check_leoquant_readonly(),
    ]
    passed_count = sum(1 for c in checks if c["passed"])
    return {
        "ok": passed_count == len(checks),
        "passed": passed_count,
        "total": len(checks),
        "checks": checks,
    }


def main() -> None:
    report = run_privacy_audit()
    print(json.dumps(report, ensure_ascii=False, indent=2))
    sys.exit(0 if report["ok"] else 1)


if __name__ == "__main__":
    main()
