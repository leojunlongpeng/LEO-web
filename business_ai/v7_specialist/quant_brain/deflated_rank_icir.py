"""Deflated-RankICIR multiple-testing correction + block bootstrap + economic gate helpers."""
from __future__ import annotations

import math
from statistics import NormalDist
from typing import Any, Dict, Optional, Sequence, Tuple

import numpy as np
import pandas as pd

EULER_GAMMA = 0.5772156649015329


def rank_ic_series(factor_df: pd.DataFrame, forward_returns_df: pd.DataFrame) -> pd.Series:
    """Cross-sectional Spearman RankIC per date (rows=dates, cols=assets)."""
    f, r = factor_df.align(forward_returns_df, join="inner", axis=None)
    vals: Dict[Any, float] = {}
    for dt in f.index:
        x = pd.Series(f.loc[dt]).rank()
        y = pd.Series(r.loc[dt]).rank()
        mask = x.notna() & y.notna()
        if mask.sum() < 3:
            continue
        xv, yv = x[mask].to_numpy(), y[mask].to_numpy()
        xv = xv - xv.mean()
        yv = yv - yv.mean()
        den = math.sqrt(float((xv * xv).sum() * (yv * yv).sum()))
        vals[dt] = float((xv * yv).sum() / den) if den > 1e-12 else 0.0
    return pd.Series(vals, dtype=float).sort_index()


def rank_icir(ic: pd.Series, periods_per_year: int = 252) -> float:
    s = pd.Series(ic, dtype=float).dropna()
    if len(s) < 3 or float(s.std(ddof=1)) < 1e-12:
        return 0.0
    return float(s.mean() / s.std(ddof=1) * math.sqrt(periods_per_year))


def effective_independent_trials(corr_matrix: pd.DataFrame) -> float:
    """N_eff from eigenvalue concentration: (sum lambda)^2 / sum(lambda^2)."""
    c = corr_matrix.copy().fillna(0.0).to_numpy(dtype=float)
    if c.size == 0:
        return 1.0
    c = (c + c.T) / 2.0
    np.fill_diagonal(c, 1.0)
    eig = np.clip(np.linalg.eigvalsh(c), 0.0, None)
    denom = float((eig ** 2).sum())
    if denom <= 1e-12:
        return 1.0
    return float(max(1.0, (float(eig.sum()) ** 2) / denom))


def block_bootstrap_se(ic: pd.Series, n_boot: int = 500, seed: int = 2026) -> float:
    s = pd.Series(ic, dtype=float).dropna().to_numpy()
    n = len(s)
    if n < 4:
        return 0.0
    rng = np.random.default_rng(seed)
    block = max(2, int(math.ceil(math.sqrt(n))))
    n_blocks = int(math.ceil(n / block))
    means = []
    for _ in range(int(n_boot)):
        idx = []
        for _ in range(n_blocks):
            start = int(rng.integers(0, max(1, n - block + 1)))
            idx.extend(range(start, min(n, start + block)))
        sample = s[np.asarray(idx[:n], dtype=int)]
        means.append(float(sample.mean()))
    return float(np.std(means, ddof=1))


def _expected_max_normal(n_trials: float) -> float:
    n = max(1.0, float(n_trials))
    nd = NormalDist()
    if n <= 1.0001:
        return 0.0
    return (1.0 - EULER_GAMMA) * nd.inv_cdf(1.0 - 1.0 / n) + EULER_GAMMA * nd.inv_cdf(1.0 - 1.0 / (n * math.e))


def deflated_rank_icir(
    ic_series: pd.Series,
    trial_factor_returns: Optional[pd.DataFrame] = None,
    n_trials: Optional[int] = None,
    n_boot: int = 500,
    seed: int = 2026,
    pass_prob: float = 0.95,
) -> Dict[str, Any]:
    """Evaluate a candidate factor's RankICIR after multiple-testing deflation."""
    s = pd.Series(ic_series, dtype=float).dropna()
    mean_ic = float(s.mean()) if len(s) else 0.0
    std_ic = float(s.std(ddof=1)) if len(s) > 1 else 0.0
    icir_raw = mean_ic / std_ic if std_ic > 1e-12 else 0.0
    se = block_bootstrap_se(s, n_boot=n_boot, seed=seed)
    se = max(se, 1e-12)
    if trial_factor_returns is not None and trial_factor_returns.shape[1] > 0:
        corr = trial_factor_returns.corr().fillna(0.0)
        n_eff = effective_independent_trials(corr)
        trials_total = int(max(n_trials or 0, trial_factor_returns.shape[1]))
    else:
        n_eff = float(max(1, n_trials or 1))
        trials_total = int(max(1, n_trials or 1))
    t_stat = mean_ic / se
    expected_max = _expected_max_normal(n_eff)
    # One-sided probability that a true zero-skill strategy exceeds observed t-stat after N_eff trials.
    deflated_prob = float(1.0 - NormalDist().cdf(expected_max - t_stat)) if t_stat > -10 else 0.0
    return {
        "n_obs": int(len(s)),
        "mean_ic": round(mean_ic, 6),
        "std_ic": round(std_ic, 6),
        "rank_icir_raw": round(float(icir_raw), 6),
        "rank_icir_annualized": round(rank_icir(s), 6),
        "se_block_bootstrap": round(se, 6),
        "t_stat": round(float(t_stat), 4),
        "trials_total": int(trials_total),
        "n_eff": round(float(n_eff), 4),
        "expected_max_under_null": round(float(expected_max), 4),
        "deflated_prob": round(deflated_prob, 6),
        "passed": bool(deflated_prob >= pass_prob and mean_ic > 0),
        "threshold": pass_prob,
    }


def next_open_backtest(
    factor_df: pd.DataFrame,
    open_df: pd.DataFrame,
    close_df: pd.DataFrame,
    slippage_bps: float = 5.0,
    commission_rate: float = 0.0003,
    stamp_tax_rate: float = 0.0005,
    suspend_df: Optional[pd.DataFrame] = None,
    limit_up_df: Optional[pd.DataFrame] = None,
    limit_down_df: Optional[pd.DataFrame] = None,
    delisted_mask: Optional[pd.DataFrame] = None,
) -> Dict[str, Any]:
    """Strict T+1 next-open backtest with costs and tradability placeholders."""
    fwd_ret = open_df.shift(-1) / open_df - 1.0
    position = factor_df.shift(1).rank(axis=1, pct=True)
    position = (position > 0.7).astype(float) / max(1.0, (position > 0.7).sum(axis=1).mean())
    if suspend_df is not None:
        position = position.where(~suspend_df.fillna(False).astype(bool), 0.0)
    if limit_up_df is not None:
        position = position.where(~limit_up_df.fillna(False).astype(bool), 0.0)
    if limit_down_df is not None:
        position = position.where(~limit_down_df.fillna(False).astype(bool), 0.0)
    if delisted_mask is not None:
        position = position.where(~delisted_mask.fillna(False).astype(bool), 0.0)
    gross = (position * fwd_ret.fillna(0.0)).sum(axis=1)
    turnover = position.diff().abs().sum(axis=1).fillna(0.0)
    cost = turnover * (slippage_bps / 10000.0 + commission_rate + stamp_tax_rate)
    net = gross - cost
    equity = (1.0 + net.fillna(0.0)).cumprod()
    peak = equity.cummax()
    dd = equity / peak - 1.0
    ann = 252
    vol = float(net.std(ddof=1) * math.sqrt(ann)) if len(net) > 2 else 0.0
    sharpe = float(net.mean() / net.std(ddof=1) * math.sqrt(ann)) if len(net) > 2 and net.std(ddof=1) > 1e-12 else 0.0
    mdd = float(dd.min()) if len(dd) else 0.0
    calmar = float((equity.iloc[-1] ** (ann / max(1, len(equity))) - 1.0) / abs(mdd)) if mdd < -1e-12 else 0.0
    return {
        "returns": net,
        "equity": equity,
        "sharpe": round(sharpe, 4),
        "max_drawdown": round(mdd, 6),
        "calmar": round(calmar, 4),
        "annual_vol": round(vol, 6),
        "mean_turnover": round(float(turnover.mean()), 4),
        "slippage_bps": slippage_bps,
        "commission_rate": commission_rate,
        "stamp_tax_rate": stamp_tax_rate,
    }
