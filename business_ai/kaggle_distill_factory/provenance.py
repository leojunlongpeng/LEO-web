from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List

WORKSPACE_DIR = Path(__file__).resolve().parents[2]
FACTORY_DIR = Path(__file__).resolve().parent
DATA_DIR = FACTORY_DIR / "data"
PROVENANCE_STATE_PATH = DATA_DIR / "kaggle_provenance_state.json"
PROVENANCE_MD_PATH = WORKSPACE_DIR / "docs" / "KAGGLE_DATA_PROVENANCE.md"

ALLOWED_LICENSES = {
    "mit",
    "apache-2.0",
    "bsd",
    "bsd-2-clause",
    "bsd-3-clause",
    "cc-by",
    "cc-by-4.0",
    "cc-by-sa",
    "cc-by-sa-4.0",
    "cc-by-sa-3.0",
    "odc-by",
    "odc-by 1.0",
    "cc0",
    "public domain",
    "academic open",
    "official public api",
    "open web (jina/trafilatura)",
    "local-bespoke",
    "private-local",
}

_LOCK = threading.RLock()


def is_license_allowed(license_name: str) -> bool:
    norm = (license_name or "").strip().lower()
    if not norm:
        return False
    return any(norm == ok or norm.startswith(ok) for ok in ALLOWED_LICENSES)


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


def _safe_cell(val: Any) -> str:
    return str(val or "").replace("|", "/").replace("\n", " ").strip()


def load_records(state_path: Path | None = None) -> Dict[str, Dict[str, Any]]:
    sp = state_path or PROVENANCE_STATE_PATH
    if not sp.is_file():
        return {}
    try:
        data = json.loads(sp.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def upsert_records(
    entries: Iterable[Dict[str, Any]],
    state_path: Path | None = None,
    md_path: Path | None = None,
) -> Path:
    """Persist structured provenance entries and re-render docs/KAGGLE_DATA_PROVENANCE.md."""
    sp = state_path or PROVENANCE_STATE_PATH
    mp = md_path or PROVENANCE_MD_PATH
    with _LOCK:
        records = load_records(sp)
        now = _now_iso()
        for e in entries:
            sid = _safe_cell(e.get("source_id"))
            if not sid:
                continue
            lic = _safe_cell(e.get("license"))
            if not is_license_allowed(lic):
                raise ValueError(f"License '{lic}' for source '{sid}' is not in ALLOWED_LICENSES.")
            records[sid] = {
                "source_id": sid,
                "url": _safe_cell(e.get("url")),
                "license": lic,
                "channel": _safe_cell(e.get("channel") or e.get("fetch_method")),
                "bucket": _safe_cell(e.get("bucket") or "train"),
                "sampled_count": int(e.get("sampled_count") or 0),
                "kept_count": int(e.get("kept_count") or 0),
                "purpose": _safe_cell(e.get("purpose")),
                "updated_at": now,
            }
        sp.parent.mkdir(parents=True, exist_ok=True)
        sp.write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
        return render_markdown(records, mp)


def render_markdown(records: Dict[str, Dict[str, Any]], md_path: Path | None = None) -> Path:
    mp = md_path or PROVENANCE_MD_PATH
    mp.parent.mkdir(parents=True, exist_ok=True)

    train_total = sum(
        int(r.get("kept_count") or 0)
        for r in records.values()
        if r.get("bucket") in {"train", "web_rag", "private_rag", "teacher_distill"}
    )
    all_kept = sum(int(r.get("kept_count") or 0) for r in records.values())

    lines: List[str] = [
        "# LeoBiz v3.5 Kaggle 蒸馏工厂数据溯源表（KAGGLE_DATA_PROVENANCE）",
        "",
        "> 本文件由 `business_ai/kaggle_distill_factory/provenance.py` 自动维护。",
        "> 严禁记录任何私密书库正文、`.env` 凭证或私人量化源码；所有开源数据均经协议校验。",
        f"> 当前训练/RAG池合计保留条数：**{train_total}** 条（含 SimPO 与隔离评测集总计 **{all_kept}** 条）。",
        "",
        "| 数据集 ID | License | 拉取渠道 | 分区 | 抽样条数 | 去重过滤后保留条数 | 占比 | 用途 | 最近更新 |",
        "| :--- | :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |",
    ]
    for sid in sorted(records.keys()):
        r = records[sid]
        kept = int(r.get("kept_count") or 0)
        if r.get("bucket") in {"train", "web_rag", "private_rag", "teacher_distill"} and train_total > 0:
            ratio_str = f"{kept / train_total * 100:.1f}%"
        elif r.get("bucket") == "eval_isolated":
            ratio_str = "隔离评测"
        elif r.get("bucket") == "simpo":
            ratio_str = "偏好对"
        else:
            ratio_str = "0.0%"
        lines.append(
            f"| `{r['source_id']}` | `{r['license']}` | `{r['channel']}` | `{r.get('bucket', 'train')}` | "
            f"{int(r.get('sampled_count') or 0)} | {kept} | {ratio_str} | {r['purpose']} | {r['updated_at']} |"
        )

    lines.extend(
        [
            "",
            "## 合规与安全说明",
            "- 严格遵守开源协议：蒸馏教师限定为 Apache-2.0 / MIT 开源模型（`ByteDance-Seed/Seed-OSS-36B-Instruct`、`DeepSeek-R1`、`Qwen3-235B-A22B-Thinking` / `Qwen3-30B-A3B`）。",
            "- 公开网页提取严禁暴力爬取 Google HTML 或绕过验证码；通道 B 走合规搜索 API（`ddgs` / Tavily / Google CSE）+ 限速版 Jina Reader（`<= 1 req/s`），遇 429/超时自动切换本地 `trafilatura` / BS4 解析。",
            "- 评测基准（`ceval` / `cmmlu` / `FinEval` / `cflue` / `gsm8k test`）严格隔离于 `data/eval_isolated/`，绝不混入训练集。",
            "- 私密书库、个人约束档案与 `LeoQuant 2` 代码全部写入 `.gitignore` / `.dockerignore`，Kaggle 数据集强制 `Private`，HF 导出强制 `private=True`。",
            "",
        ]
    )
    mp.write_text("\n".join(lines), encoding="utf-8")
    return mp
