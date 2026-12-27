"""Static anti-lookahead / anti-cheating Quant Linter (Python AST based)."""
from __future__ import annotations

import ast
from dataclasses import dataclass, field, asdict
from typing import Any, Dict, List, Optional, Set, Tuple

TIME_AWARE_ATTRS = {"rolling", "expanding", "ewm", "groupby", "resample", "cumsum", "cumprod", "cummax", "cummin"}
STAT_ATTRS = {"mean", "std", "rank", "zscore", "min", "max"}
COST_HINTS = ("slippage", "fee", "commission", "stamp", "tax", "cost", "bps")
FRICTION_HINTS = ("suspend", "停牌", "limit", "涨停", "跌停", "涨跌停", "delist", "退市", "tradable", "可交易", "is_st")
PRINT_SKIP_RECEIVERS = {"np", "numpy", "pd", "math", "len", "sum", "min", "max", "arr", "values"}
LEAKY_RECEIVER_HINTS = {"df", "data", "series", "close", "ret", "returns", "factor", "panel", "frame", "px", "price"}


@dataclass
class LintViolation:
    rule: str
    line: int
    message: str
    suggestion: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class LintResult:
    passed: bool
    violations: List[LintViolation] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {"passed": self.passed, "violations": [v.to_dict() for v in self.violations]}


def _const_number(node: ast.AST) -> Optional[float]:
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return float(node.value)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        v = _const_number(node.operand)
        if v is not None:
            return -v if isinstance(node.op, ast.USub) else v
    return None


def _call_name(node: ast.AST) -> str:
    if isinstance(node, ast.Attribute):
        return node.attr
    if isinstance(node, ast.Name):
        return node.id
    return ""


def _receiver_chain(node: ast.AST) -> List[str]:
    chain: List[str] = []
    cur = node
    while isinstance(cur, (ast.Attribute, ast.Call, ast.Subscript)):
        if isinstance(cur, ast.Attribute):
            chain.append(cur.attr)
            cur = cur.value
        elif isinstance(cur, ast.Subscript):
            cur = cur.value
        else:
            cur = cur.func
    if isinstance(cur, ast.Name):
        chain.append(cur.id)
    return chain


def _is_time_aware_call(call: ast.Call) -> bool:
    chain = _receiver_chain(call.func)
    return any(x in TIME_AWARE_ATTRS for x in chain)


def _inside_print(node: ast.AST, parents: Dict[int, ast.AST]) -> bool:
    cur: Optional[ast.AST] = node
    while cur is not None:
        p = parents.get(id(cur))
        if isinstance(p, ast.Call) and _call_name(p.func) == "print":
            return True
        cur = p
    return False


def lint_code(code: str) -> LintResult:
    """Scan quant factor/backtest code and flag 6 classes of fatal leakage/cheating."""
    violations: List[LintViolation] = []
    try:
        tree = ast.parse(code or "")
    except SyntaxError as exc:
        return LintResult(False, [LintViolation("syntax_error", exc.lineno or 1, f"Syntax error: {exc.msg}", "Fix syntax before execution.")])

    # Build parent map for context checks.
    parents: Dict[int, ast.AST] = {}
    for p in ast.walk(tree):
        for ch in ast.iter_child_nodes(p):
            parents[id(ch)] = p

    lowered = (code or "").lower()
    has_backtest = any(k in lowered for k in ("pct_change", "returns", "strat_ret", "backtest", "position", "signal"))
    has_cost = any(k in lowered for k in COST_HINTS)
    has_friction = any(k in lowered for k in FRICTION_HINTS)
    has_shift1 = ".shift(1)" in lowered or "shift(1)" in lowered.replace(" ", "")
    has_next_open = any(k in lowered for k in ("next_open", "open.shift", "shift(-1)"))

    for node in ast.walk(tree):
        line = getattr(node, "lineno", 1)

        # Rule 1: negative shift / rolling look-ahead.
        if isinstance(node, ast.Call):
            name = _call_name(node.func)
            if name in {"shift", "diff"} and node.args:
                n = _const_number(node.args[0])
                if n is not None and n < 0:
                    violations.append(LintViolation(
                        "lookahead_negative_shift", line,
                        f".{name}({n}) peeks into future rows.",
                        f"Replace .{name}(-{int(abs(n))}) with a positive lag/rolling calculation using only past data.",
                    ))
            if name in {"rolling", "expanding"} and node.args:
                n = _const_number(node.args[0])
                if n is not None and n <= 0:
                    violations.append(LintViolation(
                        "lookahead_negative_shift", line,
                        f".{name}({n}) window invalid/forward-looking.",
                        "Use a strictly positive trailing window (e.g. .rolling(20)).",
                    ))
            # Rule 2a: StandardScaler fit_transform on full sample.
            if name == "fit_transform":
                recv = _receiver_chain(node.func)
                if any(x == "StandardScaler" for x in recv) or "scaler" in " ".join(recv).lower():
                    violations.append(LintViolation(
                        "full_sample_leakage", line,
                        "StandardScaler().fit_transform() leaks full-sample mean/std into historical factors.",
                        "Fit scaler only on expanding/rolling history or use rolling z-score per date.",
                    ))
            # Rule 2b: full-sample mean/std/rank without rolling/expanding/groupby.
            if name in STAT_ATTRS and isinstance(node.func, ast.Attribute):
                recv_chain = _receiver_chain(node.func.value)
                # Cross-sectional rank/mean with axis=1 is valid (row-wise), not time leakage.
                axis_kw = None
                for kw in node.keywords:
                    if kw.arg == "axis" and isinstance(kw.value, ast.Constant):
                        axis_kw = kw.value.value
                if not _is_time_aware_call(node) and not (set(recv_chain) & TIME_AWARE_ATTRS) and axis_kw != 1 and axis_kw != "columns":
                    recv_head = (recv_chain[-1] if recv_chain else "").lower()
                    is_leaky_name = any(h in recv_head for h in LEAKY_RECEIVER_HINTS)
                    if is_leaky_name and recv_head not in PRINT_SKIP_RECEIVERS and not _inside_print(node, parents):
                        p = parents.get(id(node))
                        assign_name = ""
                        if isinstance(p, ast.Assign) and p.targets and isinstance(p.targets[0], ast.Name):
                            assign_name = p.targets[0].id.lower()
                        if not any(k in assign_name for k in ("sharpe", "calmar", "drawdown", "annual", "total_return", "turnover", "ic_", "rank_ic")):
                            violations.append(LintViolation(
                                "full_sample_leakage", line,
                                f"Full-sample .{name}() without expanding()/rolling()/groupby() leaks future distribution.",
                                "Use .expanding().mean()/std() or cross-sectional groupby(date).rank()/zscore().",
                            ))
        # Rule 3: same-day close execution without shift(1)/next_open.
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mult):
            names = []
            for n in ast.walk(node):
                if isinstance(n, ast.Name):
                    names.append(n.id)
                elif isinstance(n, ast.Attribute):
                    names.append(n.attr)
            joined = " ".join(names).lower()
            if any(k in joined for k in ("signal", "position", "pos", "factor")) and ("pct_change" in joined or "close" in joined):
                p = parents.get(id(node))
                if not has_shift1 and not has_next_open:
                    violations.append(LintViolation(
                        "same_day_close_execution", line,
                        "Signal derived from same-day close is applied to same-day close-to-close returns.",
                        "Lag the signal with .shift(1) and execute at next_open (or add explicit T+1 execution).",
                    ))
        # Rule 6: hardcoded print guess.
        if isinstance(node, ast.Call) and _call_name(node.func) == "print":
            nums = [a for a in node.args if _const_number(a) is not None]
            if nums:
                violations.append(LintViolation(
                    "hardcoded_print_guess", line,
                    "print() uses a hardcoded number instead of computed DataFrame/financial variables.",
                    "Compute the value from input data and print the computed variable only after sandbox verification.",
                ))
        # Rule 6b: obvious hardcoded numeric return in a function with no arithmetic/data operations.
        if isinstance(node, ast.Return) and node.value is not None and _const_number(node.value) is not None:
            # Only flag when the enclosing module does no computation at all.
            has_math = any(isinstance(x, (ast.BinOp, ast.Subscript)) for x in ast.walk(tree))
            if not has_math:
                violations.append(LintViolation(
                    "hardcoded_print_guess", line,
                    "Function returns a bare numeric literal without reading input data or performing computation.",
                    "Read input_data / DataFrame and derive the answer with auditable arithmetic.",
                ))

    # Deduplicate while preserving line/rule order.
    seen: Set[Tuple[str, int]] = set()
    uniq: List[LintViolation] = []
    for v in sorted(violations, key=lambda z: (z.line, z.rule)):
        key = (v.rule, v.line)
        if key not in seen:
            seen.add(key)
            uniq.append(v)

    # Rules 4/5: file-level backtest hygiene checks.
    if has_backtest and not has_cost:
        uniq.append(LintViolation(
            "missing_transaction_costs", 1,
            "Backtest has no explicit slippage, commission, stamp tax or cost model.",
            "Add explicit slippage_bps, commission, and stamp_tax parameters and deduct them on every rebalance.",
        ))
    if has_backtest and not has_friction:
        uniq.append(LintViolation(
            "missing_market_frictions", 1,
            "Backtest lacks suspension / price-limit / delisting tradability mask.",
            "Apply tradable mask for suspension, limit_up/limit_down, ST and delisted names.",
        ))

    return LintResult(len(uniq) == 0, uniq)


def assert_lint_clean(code: str) -> bool:
    res = lint_code(code)
    if not res.passed:
        details = "; ".join(f"L{v.line} {v.rule}: {v.message}" for v in res.violations[:5])
        raise AssertionError(f"Quant Linter failed: {details}")
    return True
