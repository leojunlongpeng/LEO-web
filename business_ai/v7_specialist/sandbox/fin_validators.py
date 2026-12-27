"""Deterministic investment-banking / three-statement validators (BlueFin 5 traps)."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Iterable, List, Optional, Sequence, Tuple

import math


def _as_date(x) -> date:
    if isinstance(x, datetime):
        return x.date()
    if isinstance(x, date):
        return x
    return datetime.strptime(str(x)[:10], "%Y-%m-%d").date()


def assert_balance_sheet(assets: float, liabilities: float, equity: float, tol: float = 1e-4) -> bool:
    diff = abs(float(assets) - (float(liabilities) + float(equity)))
    if diff > tol:
        raise AssertionError(f"Balance sheet does not tie: assets={assets}, L+E={liabilities+equity}, diff={diff}")
    return True


def assert_three_statement_tie(
    cash_begin: float,
    net_income: float,
    depreciation: float,
    working_capital_change: float,
    capex: float,
    financing_cf: float,
    cash_end: float,
    tol: float = 1e-4,
) -> bool:
    """Cash-flow roll-forward tie-out used for daily/monthly three-statement models."""
    expected = cash_begin + net_income + depreciation - working_capital_change - capex + financing_cf
    diff = abs(expected - cash_end)
    if diff > tol:
        raise AssertionError(f"Cash flow does not tie: expected={expected}, cash_end={cash_end}, diff={diff}")
    return True


def business_day_count(start, end, holidays: Optional[Iterable] = None) -> int:
    """Count Mon-Fri business days in [start, end) under the 7/5 calendar convention."""
    d0, d1 = _as_date(start), _as_date(end)
    if d1 < d0:
        raise ValueError("end must be >= start")
    hol = {_as_date(h) for h in (holidays or [])}
    n = 0
    cur = d0
    while cur < d1:
        if cur.weekday() < 5 and cur not in hol:
            n += 1
        cur += timedelta(days=1)
    return n


def validate_7_5_convention(start, end, reported_days: int, holidays: Optional[Iterable] = None, tol: int = 0) -> bool:
    expected = business_day_count(start, end, holidays)
    if abs(int(reported_days) - expected) > tol:
        raise AssertionError(f"7/5 business-day mismatch: reported={reported_days}, expected={expected}")
    return True


def xnpv(rate: float, cashflows: Sequence[Tuple[date, float]], valuation_date=None) -> float:
    """Exact-date XNPV using ACT/365 day-count: sum CF_i / (1+r)^(days_i/365)."""
    if not cashflows:
        return 0.0
    cf = [(_as_date(d), float(a)) for d, a in cashflows]
    vd = _as_date(valuation_date) if valuation_date is not None else min(d for d, _ in cf)
    if rate <= -1.0:
        raise ValueError("rate must be > -1")
    return sum(a / ((1.0 + rate) ** ((d - vd).days / 365.0)) for d, a in cf)


def xirr(cashflows: Sequence[Tuple[date, float]], tol: float = 1e-9, max_iter: int = 300) -> float:
    """Deterministic bisection XIRR over [-0.9999, 100.0]."""
    cf = [(_as_date(d), float(a)) for d, a in cashflows]
    if not cf or not any(a < 0 for _, a in cf) or not any(a > 0 for _, a in cf):
        raise ValueError("xirr requires both negative and positive cash flows")
    lo, hi = -0.9999, 100.0
    f = lambda r: xnpv(r, cf)
    flo, fhi = f(lo), f(hi)
    if flo * fhi > 0:
        raise ValueError("xirr bracket failed")
    for _ in range(max_iter):
        mid = (lo + hi) / 2.0
        fm = f(mid)
        if abs(fm) < tol or (hi - lo) < tol:
            return mid
        if flo * fm <= 0:
            hi, fhi = mid, fm
        else:
            lo, flo = mid, fm
    return (lo + hi) / 2.0


@dataclass
class WACCCircularResult:
    firm_value: float
    equity_value: float
    wacc: float
    iterations: int
    converged: bool
    delta_v: float


def solve_wacc_equity_circular(
    fcff: Sequence[float],
    debt: float,
    cash: float,
    tax_rate: float,
    rf: float,
    erp: float,
    beta: float,
    kd: float,
    terminal_growth: float,
    iterations: int = 100,
    tol: float = 1e-6,
) -> WACCCircularResult:
    """Iterate WACC <-> equity value circularity until |Delta V| < tol."""
    fcf = [float(x) for x in fcff]
    if not fcf:
        raise ValueError("fcff cannot be empty")
    ke = float(rf) + float(beta) * float(erp)

    def value_at(wacc: float) -> float:
        if wacc <= terminal_growth:
            wacc = terminal_growth + 1e-4
        pv = sum(cf / ((1.0 + wacc) ** t) for t, cf in enumerate(fcf, start=1))
        tv = fcf[-1] * (1.0 + terminal_growth) / max(1e-9, wacc - terminal_growth)
        pv_tv = tv / ((1.0 + wacc) ** len(fcf))
        return pv + pv_tv

    wacc = max(0.03, 0.6 * ke + 0.4 * kd * (1.0 - tax_rate))
    prev_v = value_at(wacc)
    converged = False
    delta = float("inf")
    it = 0
    for it in range(1, iterations + 1):
        ev = value_at(wacc)
        equity = max(1e-9, ev - debt + cash)
        v = equity + debt
        we = equity / v if v > 0 else 0.0
        wd = 1.0 - we
        new_wacc = we * ke + wd * kd * (1.0 - tax_rate)
        delta = abs(ev - prev_v)
        wacc, prev_v = new_wacc, ev
        if delta < tol:
            converged = True
            break
    ev = value_at(wacc)
    equity = ev - debt + cash
    return WACCCircularResult(ev, equity, wacc, it, converged, delta)


def xnpv_equiv_npv(rate: float, cashflows: Sequence[Tuple[date, float]]) -> float:
    """Convenience wrapper with valuation date = first cashflow date."""
    cf = sorted(((_as_date(d), float(a)) for d, a in cashflows), key=lambda x: x[0])
    return xnpv(rate, cf, valuation_date=cf[0][0])
