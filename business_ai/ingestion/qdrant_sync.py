from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

from business_ai.core.config import get_settings


def _cf_embed_batch(texts: List[str], account_id: str, api_token: str, model: str) -> List[List[float]]:
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{model}"
    with httpx.Client(timeout=30.0) as client:
        resp = client.post(
            url,
            headers={"Authorization": f"Bearer {api_token}"},
            json={"text": texts},
        )
        resp.raise_for_status()
        vecs = ((resp.json().get("result") or {}).get("data")) or []
        return vecs


def _stable_point_id(chunk_id: str) -> int:
    return int(hashlib.sha1(chunk_id.encode("utf-8")).hexdigest()[:15], 16)


def sync_chunks_to_qdrant(
    chunks_jsonl: Optional[Path] = None,
    batch_size: int = 24,
    limit: Optional[int] = None,
    check_only: bool = False,
) -> Dict[str, Any]:
    cfg = get_settings()
    src = chunks_jsonl or (cfg.data_dir / "harvested" / "contextual_chunks.jsonl")
    if not src.is_file():
        return {"ok": False, "error": f"Chunks JSONL not found: {src}"}

    lines = [ln for ln in src.read_text(encoding="utf-8").splitlines() if ln.strip()]
    total_available = len(lines)
    configured = bool(cfg.has_cf_ai and cfg.qdrant_url and cfg.qdrant_api_key)

    if check_only or not configured:
        return {
            "ok": configured,
            "mode": "check_only" if check_only else "skipped_missing_env",
            "total_chunks_ready": total_available,
            "cf_ai_configured": cfg.has_cf_ai,
            "qdrant_configured": bool(cfg.qdrant_url and cfg.qdrant_api_key),
            "embedding_model": cfg.cf_embedding_model,
            "collection": cfg.qdrant_collection,
            "next_command": ".venv/bin/python -m business_ai.ingestion.qdrant_sync" if not configured else "ready",
        }

    records = [json.loads(ln) for ln in (lines[:limit] if limit else lines)]
    headers = {"api-key": cfg.qdrant_api_key, "Content-Type": "application/json"}
    upserted = 0
    collection_ready = False

    with httpx.Client(timeout=30.0) as client:
        for i in range(0, len(records), batch_size):
            batch = records[i : i + batch_size]
            texts = [f"{r.get('context_header', '')}\n{r.get('text', '')}" for r in batch]
            vecs = _cf_embed_batch(texts, cfg.cf_account_id, cfg.cf_api_token, cfg.cf_embedding_model)
            if not vecs or len(vecs) != len(batch):
                continue
            if not collection_ready:
                dim = len(vecs[0])
                col_url = f"{cfg.qdrant_url}/collections/{cfg.qdrant_collection}"
                chk = client.get(col_url, headers=headers)
                if chk.status_code == 404:
                    client.put(col_url, headers=headers, json={"vectors": {"size": dim, "distance": "Cosine"}}).raise_for_status()
                collection_ready = True
            points = [
                {
                    "id": _stable_point_id(str(r.get("chunk_id"))),
                    "vector": v,
                    "payload": {
                        "chunk_id": r.get("chunk_id"),
                        "book_title": r.get("book_title"),
                        "chapter": r.get("chapter"),
                        "context_header": r.get("context_header"),
                        "text": r.get("text"),
                        "entities": r.get("entities", []),
                    },
                }
                for r, v in zip(batch, vecs)
            ]
            client.put(f"{cfg.qdrant_url}/collections/{cfg.qdrant_collection}/points", headers=headers, json={"points": points}).raise_for_status()
            upserted += len(points)

    return {"ok": True, "mode": "synced", "upserted": upserted, "collection": cfg.qdrant_collection}


def main(argv: Optional[List[str]] = None) -> None:
    parser = argparse.ArgumentParser(description="LeoBiz v3.5 Qdrant Cloud + CF Qwen3-Embedding Syncer")
    parser.add_argument("--check", action="store_true", help="Check readiness without uploading")
    parser.add_argument("--batch-size", type=int, default=24)
    parser.add_argument("--limit", type=int, default=None)
    args = parser.parse_args(argv)
    print(json.dumps(sync_chunks_to_qdrant(batch_size=args.batch_size, limit=args.limit, check_only=args.check), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
