#!/usr/bin/env python3
"""Backfill structured metadata headers into existing Baidu-group book chunks."""
from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path
from typing import Any, Dict

from business_ai.ingestion.book_quality_grader import grade_book


def backfill(path: Path) -> Dict[str, Any]:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tier_counts: Counter[str] = Counter()
    rows = 0
    with path.open("r", encoding="utf-8") as fin, tmp.open("w", encoding="utf-8") as fout:
        for line in fin:
            if not line.strip():
                continue
            row = json.loads(line)
            title = str(row.get("book_title") or row.get("source_filename") or "未知书名")
            quality = grade_book(title, str(row.get("path") or ""))
            chapter = str(row.get("chapter") or "").strip() or "正文"
            header = f"【{title} | {quality.author_or_category} | {chapter}】"
            body = str(row.get("text") or "").strip()
            # Idempotent: do not double-prefix if a header is already present.
            if not body.startswith(f"【{title} |"):
                body = f"{header}\n{body}"
            row["quality_tier"] = quality.tier
            row["quality_category"] = quality.category
            row["author_or_category"] = quality.author_or_category
            row["chapter"] = chapter
            row["metadata_header"] = header
            row["context_header"] = header
            row["text"] = body
            tier_counts[quality.tier] += 1
            rows += 1
            fout.write(json.dumps(row, ensure_ascii=False) + "\n")
    tmp.replace(path)
    return {"rows": rows, "tier_counts": dict(tier_counts), "path": str(path)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--path",
        type=Path,
        default=Path("business_ai/data/harvested/baidu_group_chunks.jsonl"),
    )
    args = ap.parse_args()
    print(json.dumps(backfill(args.path), ensure_ascii=False))


if __name__ == "__main__":
    main()
