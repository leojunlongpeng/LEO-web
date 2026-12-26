from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, Dict, List

from business_ai.core.config import get_settings
from business_ai.core.skills_loader import load_all_skills
from business_ai.ingestion.provenance import upsert_provenance_records


def harvest_skills_corpus(
    output_path: Path | None = None,
    update_provenance: bool = True,
) -> Dict[str, Any]:
    """Export all metacognitive behavior cards into standardized deduplicated JSONL corpus."""
    cfg = get_settings()
    cards = load_all_skills(cfg)
    out_file = output_path or (cfg.data_dir / "harvested" / "skills_corpus.jsonl")
    out_file.parent.mkdir(parents=True, exist_ok=True)

    seen: set[str] = set()
    kept: List[Dict[str, Any]] = []
    for c in cards:
        sig = hashlib.sha256(f"{c['behavior_id']}|{c['raw']}".encode("utf-8")).hexdigest()
        if sig in seen:
            continue
        seen.add(sig)
        kept.append(
            {
                "behavior_id": c["behavior_id"],
                "name": c["title"],
                "source": c["source"],
                "scenarios": c["scenarios"],
                "trigger": c["trigger"],
                "steps": c["steps"],
                "pitfall": c["pitfall"],
                "counterexample": c["counterexample"],
                "file": c["file"],
            }
        )

    with out_file.open("w", encoding="utf-8") as f:
        for row in kept:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")

    if update_provenance:
        upsert_provenance_records(
            [
                {
                    "source_id": "leobiz/skills_library_mit_and_local",
                    "url": "https://github.com/louisblythe/Sales-Skills , https://github.com/OneWave-AI/claude-skills",
                    "license": "MIT",
                    "fetch_method": "local_skills_harvester_sync",
                    "sampled_count": len(cards),
                    "deduped_count": len(kept),
                    "purpose": "元认知商业行为手册（供 RAG 与 BC-SFT 行为内化）",
                }
            ]
        )

    return {
        "ok": True,
        "output_path": str(out_file),
        "sampled_count": len(cards),
        "deduped_count": len(kept),
    }


def main() -> None:
    print(json.dumps(harvest_skills_corpus(), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
