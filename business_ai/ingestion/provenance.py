from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List

from business_ai.core.config import WORKSPACE_DIR

PROVENANCE_MD_PATH = WORKSPACE_DIR / "docs" / "DATA_PROVENANCE.md"
PROVENANCE_STATE_PATH = WORKSPACE_DIR / "business_ai" / "data" / "provenance_records.json"

ALLOWED_LICENSES = {
    "mit",
    "apache-2.0",
    "bsd",
    "bsd-2-clause",
    "bsd-3-clause",
    "cc-by",
    "cc-by-4.0",
    "cc-by-sa-4.0",
    "public domain",
    "cc0",
    "academic open",
    "official public api",
    "local-bespoke",
}

_LOCK = threading.RLock()


def is_license_allowed(license_name: str) -> bool:
    norm = (license_name or "").strip().lower()
    if not norm:
        return False
    return any(norm == ok or norm.startswith(ok) for ok in ALLOWED_LICENSES)


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


def load_provenance_records(state_path: Path | None = None) -> Dict[str, Dict[str, Any]]:
    sp = state_path or PROVENANCE_STATE_PATH
    if not sp.is_file():
        return {}
    try:
        data = json.loads(sp.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def upsert_provenance_records(
    entries: Iterable[Dict[str, Any]],
    state_path: Path | None = None,
    md_path: Path | None = None,
) -> Path:
    """Persist structured provenance entries and re-render docs/DATA_PROVENANCE.md."""
    sp = state_path or PROVENANCE_STATE_PATH
    mp = md_path or PROVENANCE_MD_PATH
    with _LOCK:
        records = load_provenance_records(sp)
        now = _now_iso()
        for e in entries:
            sid = str(e.get("source_id") or "").strip()
            if not sid:
                continue
            lic = str(e.get("license") or "").strip()
            if not is_license_allowed(lic):
                raise ValueError(f"License '{lic}' for source '{sid}' is not in ALLOWED_LICENSES.")
            records[sid] = {
                "source_id": sid,
                "url": str(e.get("url") or "").strip(),
                "license": lic,
                "fetch_method": str(e.get("fetch_method") or "").strip(),
                "sampled_count": int(e.get("sampled_count") or 0),
                "deduped_count": int(e.get("deduped_count") or 0),
                "purpose": str(e.get("purpose") or "").strip(),
                "updated_at": now,
            }
        sp.parent.mkdir(parents=True, exist_ok=True)
        sp.write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
        render_provenance_markdown(records, mp)
        return mp


def render_provenance_markdown(records: Dict[str, Dict[str, Any]], md_path: Path | None = None) -> Path:
    mp = md_path or PROVENANCE_MD_PATH
    mp.parent.mkdir(parents=True, exist_ok=True)
    lines: List[str] = [
        "# LeoBiz v3.5 数据与开源语料溯源总账（DATA PROVENANCE）",
        "",
        "> 本文件由 `business_ai/ingestion/provenance.py` 自动维护，严格遵守开源合规红线。",
        "> 仅登记经核验的公开数据源、免费官方 API 与已审核开源仓库；严禁写入任何私密书库原件、私人量化源码或凭证。",
        "",
        "| 数据源 ID | URL | 开源协议 | 拉取方式 | 抽样条数 | 去重保留条数 | 用途 | 最近更新 |",
        "| :--- | :--- | :--- | :--- | ---: | ---: | :--- | :--- |",
    ]
    for sid in sorted(records.keys()):
        r = records[sid]
        url_cell = r["url"] if r["url"] else "--"
        lines.append(
            f"| `{r['source_id']}` | {url_cell} | `{r['license']}` | `{r['fetch_method']}` | "
            f"{r['sampled_count']} | {r['deduped_count']} | {r['purpose']} | {r['updated_at']} |"
        )
    lines.extend(
        [
            "",
            "## 合规说明",
            "- `lawve-ai/awesome-legal-skills` 经核验协议为 `CC BY-NC-ND 4.0`，**未**复制或衍生再分发其受限文本，仅作个人商业合规结构核对参考。",
            "- 本地开发机严控体量：单开源数据集抽样上限 `<= 2,000` 条，本地缓存上限 `<= 1.5GB`。",
            "- SEC EDGAR 请求强制附带合规 `User-Agent` 并限速 `<= 5 req/s`。",
            "",
        ]
    )
    mp.write_text("\n".join(lines), encoding="utf-8")
    return mp
