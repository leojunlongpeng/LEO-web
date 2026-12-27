"""NeoQuasar/Kronos-base (102M) OHLCV probabilistic feature engine.

Kronos is used strictly as a read-only feature extractor (P10/P50/P90 forward
return quantiles, conditional volatility, upside/downside asymmetry), never as
an execution oracle. MPS/CPU auto-selected; injectable predictor for tests.
"""
from __future__ import annotations

import os
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence

import numpy as np
import pandas as pd

REQUIRED_OHLCV = ("open", "high", "low", "close", "volume")


@dataclass
class KronosConfig:
    tokenizer_name: str = "NeoQuasar/Kronos-Tokenizer-base"
    model_name: str = "NeoQuasar/Kronos-base"
    max_context: int = 512
    horizons: tuple = (1, 5, 20)
    device: str = "auto"
    prefer_hf_mirror: bool = True


class KronosUnavailable(RuntimeError):
    pass


def detect_torch_device(preferred: str = "auto") -> str:
    if preferred and preferred != "auto":
        return preferred
    try:
        import torch  # type: ignore

        if torch.backends.mps.is_available():
            return "mps"
        if torch.cuda.is_available():
            return "cuda"
        return "cpu"
    except Exception:
        return "cpu"


class KronosFeatureEngine:
    def __init__(self, config: Optional[KronosConfig] = None, predictor: Optional[Callable[[pd.DataFrame, int], Any]] = None):
        self.cfg = config or KronosConfig()
        self.predictor = predictor
        self.device = detect_torch_device(self.cfg.device)
        self._model = None
        self._tokenizer = None

    def _load_real_model(self) -> None:
        if self.predictor is not None:
            return
        if self.cfg.prefer_hf_mirror:
            os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
        try:
            import torch  # type: ignore
            from transformers import AutoModel, AutoTokenizer  # type: ignore

            self._tokenizer = AutoTokenizer.from_pretrained(self.cfg.tokenizer_name, trust_remote_code=True)
            self._model = AutoModel.from_pretrained(self.cfg.model_name, trust_remote_code=True)
            self._model.to(self.device)
            self._model.eval()
            self._torch = torch
        except Exception as exc:
            raise KronosUnavailable(
                f"Kronos model unavailable (offline, missing transformers/torch, or download restricted): {exc}. "
                "Install torch/transformers or inject a predictor for offline use."
            ) from exc

    def _predict_samples(self, df: pd.DataFrame, horizon: int) -> np.ndarray:
        if self.predictor is not None:
            out = self.predictor(df, horizon)
            arr = np.asarray(out, dtype=float)
            if arr.ndim == 1:
                arr = arr.reshape(1, -1)
            return arr
        if self._model is None:
            self._load_real_model()
        if isinstance(self._model, dict) and "predict_fn" in self._model:
            return np.asarray(self._model["predict_fn"](df, horizon), dtype=float)
        for attr in ("predict", "forecast", "generate_samples"):
            fn = getattr(self._model, attr, None)
            if callable(fn):
                out = fn(df, horizon)
                if hasattr(out, "detach"):
                    out = out.detach().cpu().numpy()
                return np.asarray(out, dtype=float)
        raise KronosUnavailable("Kronos model loaded but exposes none of predict/forecast/generate_samples")

    @staticmethod
    def validate_ohlcv(df: pd.DataFrame) -> pd.DataFrame:
        if not isinstance(df, pd.DataFrame):
            raise TypeError("OHLCV input must be a pandas DataFrame")
        low = {c.lower(): c for c in df.columns}
        missing = [c for c in REQUIRED_OHLCV if c not in low]
        if missing:
            raise ValueError(f"missing OHLCV columns: {missing}")
        out = df.rename(columns={low[c]: c for c in REQUIRED_OHLCV}).copy()
        for c in REQUIRED_OHLCV:
            out[c] = pd.to_numeric(out[c], errors="coerce")
        out = out.dropna(subset=["close"]).reset_index(drop=True)
        if len(out) < 20:
            raise ValueError("at least 20 OHLCV bars required")
        return out

    def predict_features(self, ohlcv: pd.DataFrame, horizons: Optional[Sequence[int]] = None) -> Dict[str, Any]:
        df = self.validate_ohlcv(ohlcv).tail(self.cfg.max_context)
        hs = tuple(horizons or self.cfg.horizons)
        features: Dict[str, Any] = {
            "model": self.cfg.model_name,
            "device": self.device,
            "bars_used": int(len(df)),
            "last_close": float(df["close"].iloc[-1]),
            "horizons": {},
        }
        for h in hs:
            samples = self._predict_samples(df, int(h))
            # Treat last column as cumulative horizon return if multi-step model output.
            rets = samples[:, -1] if samples.ndim > 1 else samples
            rets = np.asarray(rets, dtype=float)
            p10, p50, p90 = np.percentile(rets, [10, 50, 90])
            vol = float(np.std(rets, ddof=1)) if len(rets) > 1 else 0.0
            downside = max(1e-9, float(p50 - p10))
            asymmetry = float((p90 - p50) / downside)
            features["horizons"][int(h)] = {
                "p10": round(float(p10), 8),
                "p50": round(float(p50), 8),
                "p90": round(float(p90), 8),
                "expected_return": round(float(p50), 8),
                "expected_vol": round(vol, 8),
                "up_down_asymmetry": round(asymmetry, 6),
            }
        return features

    def feature_table(self, features: Dict[str, Any]) -> pd.DataFrame:
        rows = []
        for h, d in (features.get("horizons") or {}).items():
            rows.append({
                "horizon": int(h),
                "kronos_ret_p10": d["p10"],
                "kronos_ret_p50": d["p50"],
                "kronos_ret_p90": d["p90"],
                "kronos_expected_return": d["expected_return"],
                "kronos_expected_vol": d["expected_vol"],
                "kronos_up_down_asymmetry": d["up_down_asymmetry"],
            })
        return pd.DataFrame(rows).sort_values("horizon").reset_index(drop=True)


def load_ohlcv_sqlite(db_path: Path, symbol: Optional[str] = None, limit: int = 512, table: str = "ohlcv") -> pd.DataFrame:
    """Strictly read-only OHLCV reader for local market SQLite."""
    p = Path(db_path)
    if not p.is_file():
        raise FileNotFoundError(str(p))
    uri = f"file:{p.resolve().as_posix()}?mode=ro"
    con = sqlite3.connect(uri, uri=True)
    try:
        cur = con.execute(f"PRAGMA table_info({table})")
        cols = [r[1] for r in cur.fetchall()]
        if not cols:
            raise ValueError(f"table {table} not found")
        order_col = "date" if "date" in cols else ("datetime" if "datetime" in cols else cols[0])
        if symbol is not None and "symbol" in cols:
            q = f"SELECT * FROM {table} WHERE symbol=? ORDER BY {order_col} DESC LIMIT ?"
            df = pd.read_sql_query(q, con, params=(symbol, int(limit)))
        else:
            q = f"SELECT * FROM {table} ORDER BY {order_col} DESC LIMIT ?"
            df = pd.read_sql_query(q, con, params=(int(limit),))
        return df.iloc[::-1].reset_index(drop=True)
    finally:
        con.close()


def forbid_trade_actions(code: str) -> None:
    """Hard safety gate: AI may never unlock or place live trades."""
    low = (code or "").lower()
    forbidden = ("unlock_trade", "place_order", "trdenv.real", "trd_env_real", "submit_order", "cancel_order")
    for token in forbidden:
        if token in low:
            raise PermissionError(f"live-trading API is permanently forbidden in LeoBiz code: {token}")
