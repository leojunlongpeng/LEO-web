from __future__ import annotations

import json
import math
import re
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Tuple

import httpx

from business_ai.core.config import AdvisorSettings, get_settings
from business_ai.core.gear_rag import build_layered_rag_from_env

try:
    from rank_bm25 import BM25Okapi  # type: ignore
except Exception:  # pragma: no cover
    BM25Okapi = None

# Lightweight query alias -> knowledge graph entity seed mapping
_ENTITY_SYNONYMS: Dict[str, List[str]] = {
    "压价": ["压价谈判", "定价权", "BATNA"],
    "降价": ["压价谈判", "定价权", "BATNA"],
    "砍价": ["压价谈判", "定价权", "预付款"],
    "谈判": ["压价谈判", "BATNA", "风险共担"],
    "合同": ["风险共担", "预付款", "激励机制"],
    "定金": ["预付款", "风险共担"],
    "预付": ["预付款", "风险共担"],
    "账期": ["现金流验证", "预付款", "风险共担"],
    "加功能": ["压价谈判", "风险共担", "BATNA"],
    "财报": ["现金流验证", "安全边际", "护城河"],
    "现金流": ["现金流验证", "安全边际"],
    "护城河": ["护城河", "定价权"],
    "仓位": ["杠铃策略", "周期位置", "尾部风险"],
    "量化": ["周期位置", "尾部风险", "安全边际"],
    "回撤": ["尾部风险", "杠铃策略", "下行保护"],
    "止损": ["沉没成本", "逆向思维", "安全边际"],
    "红队": ["第三人称审计", "事前验尸", "极度求真"],
    "复盘": ["极度求真", "事前验尸", "周期位置"],
    "巴菲特": ["护城河", "定价权", "复利", "能力圈", "安全边际"],
    "黑石": ["私募", "非对称回报", "周期位置", "杠铃策略"],
    "复利": ["复利", "护城河", "安全边际"],
    "能力圈": ["能力圈", "安全边际", "护城河"],
    "市场先生": ["市场先生", "周期位置", "安全边际"],
    "存储": ["周期位置", "毛利率", "护城河"],
    "半导体": ["周期位置", "毛利率", "定价权"],
}


def _tokenize_light(text: str) -> List[str]:
    """Zero-PyTorch, low-RAM tokenizer for Render 512MB (CJK bigrams + latin words)."""
    low = (text or "").lower()
    raw = re.findall(r"[a-z0-9_]+|[\u4e00-\u9fff]+", low)
    tokens: List[str] = []
    for seg in raw:
        if re.match(r"^[\u4e00-\u9fff]+$", seg):
            if len(seg) <= 2:
                tokens.append(seg)
            else:
                tokens.extend(seg[i : i + 2] for i in range(len(seg) - 1))
        else:
            tokens.append(seg)
    return tokens


class DualModeRAGEngine:
    """Same-space hybrid RAG: BM25 + HippoRAG 2/CatRAG PPR graph + optional Qdrant Cloud & CF Qwen3-Embedding."""

    def __init__(self, settings: AdvisorSettings | None = None) -> None:
        self.cfg = settings or get_settings()
        self.chunks: List[Dict[str, Any]] = []
        self.chunks_by_id: Dict[str, Dict[str, Any]] = {}
        self.kg_nodes: Dict[str, Dict[str, Any]] = {}
        self.kg_adj: Dict[str, List[Tuple[str, str, float]]] = defaultdict(list)
        self.study_books_count = 0
        self.total_chunks_parsed = 0
        self.manifest_kg_nodes = 0
        self.manifest_kg_edges = 0
        self.study_book_titles: List[str] = []
        self._bm25 = None
        self.book_rag = None
        self._load_all()
        try:
            self.book_rag = build_layered_rag_from_env(self.cfg)
        except Exception:
            self.book_rag = None

    def _load_all(self) -> None:
        # 1. Read-only Study Room catalog metadata (30 classic books)
        if self.cfg.study_catalog_path.is_file():
            try:
                cat = json.loads(self.cfg.study_catalog_path.read_text(encoding="utf-8"))
                books = cat.get("books") or []
                self.study_books_count = len(books)
                self.study_book_titles = [str(b.get("title") or "") for b in books if b.get("title")]
            except Exception:
                pass

        # 2. Contextual chunks (public demo chunks + optional local private 42-book lite index)
        chunks_path = self.cfg.data_dir / "demo_chunks.json"
        if not chunks_path.is_file():
            chunks_path = Path(__file__).resolve().parent.parent / "data" / "demo_chunks.json"
        seen_cids = set()
        for cp in (chunks_path, self.cfg.data_dir / "lite_chunks.json"):
            if cp.is_file():
                try:
                    loaded = json.loads(cp.read_text(encoding="utf-8"))
                    if isinstance(loaded, list):
                        for ch in loaded:
                            cid = ch.get("chunk_id")
                            if cid and cid not in seen_cids:
                                seen_cids.add(cid)
                                self.chunks.append(ch)
                                self.chunks_by_id[cid] = ch
                except Exception:
                    pass

        # 3. Lightweight dual-node Knowledge Graph (prefer enriched local gitignored KG when present)
        kg_path = self.cfg.data_dir / "knowledge_graph_local.json"
        if not kg_path.is_file():
            kg_path = self.cfg.data_dir / "knowledge_graph.json"
        if not kg_path.is_file():
            kg_path = Path(__file__).resolve().parent.parent / "data" / "knowledge_graph.json"
        if kg_path.is_file():
            try:
                kg = json.loads(kg_path.read_text(encoding="utf-8"))
                for n in kg.get("nodes") or []:
                    self.kg_nodes[n["id"]] = n
                for e in kg.get("edges") or []:
                    src, dst = e.get("src"), e.get("dst")
                    rel = str(e.get("rel") or "关联")
                    wt = float(e.get("weight") or 1.0)
                    if src and dst:
                        self.kg_adj[src].append((dst, rel, wt))
                        self.kg_adj[dst].append((src, rel, wt))
            except Exception:
                pass

        # 4. Optional public-safe aggregate manifest (reflects full 42-book parsed treasury on Render)
        manifest_path = Path(__file__).resolve().parent.parent / "data" / "treasury_manifest.json"
        if manifest_path.is_file():
            try:
                mf = json.loads(manifest_path.read_text(encoding="utf-8"))
                self.study_books_count = max(self.study_books_count, int(mf.get("indexed_books_count") or 0))
                self.total_chunks_parsed = int(mf.get("total_chunks_parsed") or 0)
                self.manifest_kg_nodes = int(mf.get("kg_nodes") or 0)
                self.manifest_kg_edges = int(mf.get("kg_edges") or 0)
            except Exception:
                pass

        # 5. BM25 index (lightweight, zero PyTorch)
        if self.chunks and BM25Okapi is not None:
            corpus = [
                _tokenize_light(f"{c.get('context_header', '')} {c.get('text', '')} {' '.join(c.get('entities', []))}")
                for c in self.chunks
            ]
            self._bm25 = BM25Okapi(corpus)

    def get_stats(self) -> Dict[str, Any]:
        edge_count = sum(len(v) for v in self.kg_adj.values()) // 2
        return {
            "deploy_mode": self.cfg.deploy_mode,
            "study_books_count": self.study_books_count,
            "indexed_chunks_count": len(self.chunks),
            "total_chunks_parsed": max(len(self.chunks), self.total_chunks_parsed),
            "kg_nodes": max(len(self.kg_nodes), self.manifest_kg_nodes),
            "kg_edges": max(edge_count, self.manifest_kg_edges),
            "embedding_model": self.cfg.cf_embedding_model,
            "vector_backend": (
                "qdrant_cloud"
                if (self.cfg.qdrant_url and self.cfg.qdrant_api_key)
                else ("local_hybrid_bm25_ppr" if not self.cfg.is_render_lite else "render_lite_bm25_ppr")
            ),
            "zero_torch_verified": True,
            "book_rag_mode": (
                "hot_full"
                if self.book_rag is not None and hasattr(self.book_rag, "chunks")
                else ("cold_pack" if self.book_rag is not None else "disabled")
            ),
            "book_rag_books": (
                len(getattr(self.book_rag, "books", []) or [])
                if getattr(self.book_rag, "books", None)
                else len({c.get("book_title") for c in getattr(self.book_rag, "chunks", []) or [] if c.get("book_title")})
            ),
            "book_rag_chunks": len(getattr(self.book_rag, "chunks", []) or []),
        }

    def _remote_embed_query(self, query: str) -> List[float] | None:
        """Same-space remote embedding via Cloudflare Workers AI @cf/qwen/qwen3-embedding-0.6b (ZDR)."""
        if self.cfg.has_cf_ai:
            url = (
                f"https://api.cloudflare.com/client/v4/accounts/"
                f"{self.cfg.cf_account_id}/ai/run/{self.cfg.cf_embedding_model}"
            )
            try:
                with httpx.Client(timeout=8.0) as client:
                    resp = client.post(
                        url,
                        headers={"Authorization": f"Bearer {self.cfg.cf_api_token}"},
                        json={"text": [query]},
                    )
                    if resp.status_code == 200:
                        data = resp.json()
                        vecs = (data.get("result") or {}).get("data") or []
                        if vecs and isinstance(vecs[0], list):
                            return vecs[0]
            except Exception:
                return None
        return None

    def _query_qdrant_cloud(self, query: str, top_k: int = 3) -> List[Dict[str, Any]]:
        if not (self.cfg.qdrant_url and self.cfg.qdrant_api_key):
            return []
        vec = self._remote_embed_query(query)
        if not vec:
            return []
        try:
            with httpx.Client(timeout=8.0) as client:
                resp = client.post(
                    f"{self.cfg.qdrant_url}/collections/{self.cfg.qdrant_collection}/points/search",
                    headers={"api-key": self.cfg.qdrant_api_key},
                    json={"vector": vec, "limit": top_k, "with_payload": True},
                )
                if resp.status_code == 200:
                    hits = resp.json().get("result") or []
                    out = []
                    for h in hits:
                        pl = h.get("payload") or {}
                        out.append(
                            {
                                "chunk_id": str(h.get("id")),
                                "book_title": pl.get("book_title", ""),
                                "chapter": pl.get("chapter", ""),
                                "context_header": pl.get("context_header", ""),
                                "text": pl.get("text", ""),
                                "score": float(h.get("score") or 0.0),
                                "retriever": "qdrant_cloud_cf_qwen3",
                            }
                        )
                    return out
        except Exception:
            return []
        return []

    def run_ppr(
        self,
        query: str,
        max_hops: int = 3,
        alpha: float = 0.25,
        top_passages: int = 3,
    ) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        """Pure-Python CatRAG-penalized Personalized PageRank over dual entity-passage KG."""
        if not self.kg_nodes:
            return [], []

        seed_scores: Dict[str, float] = defaultdict(float)
        q_low = (query or "").lower()
        for kw, ents in _ENTITY_SYNONYMS.items():
            if kw in q_low:
                for ent in ents:
                    nid = f"ent:{ent}"
                    if nid in self.kg_nodes:
                        seed_scores[nid] += 1.0
        for nid, node in self.kg_nodes.items():
            if node.get("type") == "entity":
                lbl = str(node.get("label") or "").lower()
                if lbl and lbl in q_low:
                    seed_scores[nid] += 1.5

        if not seed_scores:
            return [], []

        total_seed = sum(seed_scores.values())
        personal = {k: v / total_seed for k, v in seed_scores.items()}
        ranks = dict(personal)
        parents: Dict[str, Tuple[str, str]] = {}

        # Iterative PPR with hub-degree penalty 1/sqrt(deg(u)) (CatRAG anti-hub-absorption)
        for _ in range(max_hops * 4):
            nxt: Dict[str, float] = defaultdict(float)
            for k, pv in personal.items():
                nxt[k] += alpha * pv
            for u, ru in ranks.items():
                neighbors = self.kg_adj.get(u) or []
                if not neighbors:
                    continue
                deg_penalty = 1.0 / math.sqrt(max(1, len(neighbors)))
                weighted_sum = sum(w for _, _, w in neighbors) or 1.0
                for v, rel, w in neighbors:
                    contrib = (1.0 - alpha) * ru * (w / weighted_sum) * (0.65 + 0.35 * deg_penalty)
                    nxt[v] += contrib
                    if v not in personal and v not in parents and u in ranks and ru > 0.01:
                        parents[v] = (u, rel)
            # Re-normalize
            norm = sum(nxt.values()) or 1.0
            ranks = {k: v / norm for k, v in nxt.items()}

        passage_ranks = [
            (score, nid)
            for nid, score in ranks.items()
            if (self.kg_nodes.get(nid) or {}).get("type") == "passage"
        ]
        passage_ranks.sort(reverse=True)

        ranked_chunks: List[Dict[str, Any]] = []
        ppr_paths: List[Dict[str, Any]] = []
        for score, pid in passage_ranks[:top_passages]:
            node = self.kg_nodes[pid]
            cid = node.get("chunk_id")
            if cid and cid in self.chunks_by_id:
                ch = dict(self.chunks_by_id[cid])
                ch["ppr_score"] = round(score, 4)
                ch["retriever"] = "ppr_kg"
                ranked_chunks.append(ch)
            # Trace 2-3 hop path back to nearest seed
            trail = [node.get("label", pid)]
            cur = pid
            steps = 0
            while cur in parents and steps < max_hops:
                prev_u, rel = parents[cur]
                prev_lbl = (self.kg_nodes.get(prev_u) or {}).get("label", prev_u)
                trail.append(f"-[{rel}]-> {prev_lbl}")
                cur = prev_u
                steps += 1
            trail.reverse()
            ppr_paths.append(
                {
                    "chunk_id": cid,
                    "book_title": node.get("book_title", ""),
                    "score": round(score, 4),
                    "hops": steps,
                    "path_text": " ".join(trail),
                }
            )
        return ranked_chunks, ppr_paths

    def retrieve(self, query: str, top_k: int = 3) -> Dict[str, Any]:
        """Hybrid retrieve returning contextual chunks + cross-book PPR paths."""
        qdrant_hits = self._query_qdrant_cloud(query, top_k=top_k)
        ppr_chunks, ppr_paths = self.run_ppr(query, top_passages=top_k)

        bm25_hits: List[Dict[str, Any]] = []
        if self.chunks and self._bm25 is not None:
            q_tok = _tokenize_light(query)
            if q_tok:
                scores = self._bm25.get_scores(q_tok)
                order = sorted(range(len(scores)), key=lambda i: float(scores[i]), reverse=True)
                for idx in order[:top_k]:
                    if float(scores[idx]) >= 1.5:
                        ch = dict(self.chunks[idx])
                        ch["bm25_score"] = round(float(scores[idx]), 4)
                        ch["retriever"] = "bm25"
                        bm25_hits.append(ch)

        # Optional layered 864-book corpus: hot full BM25 on M5 or cold compact cards on render_lite.
        book_hits: List[Dict[str, Any]] = []
        if self.book_rag is not None:
            try:
                book_hits = self.book_rag.search(query, top_k=top_k)
            except Exception:
                book_hits = []

        # Fuse deduplicated results preserving provenance
        fused: List[Dict[str, Any]] = []
        seen_ids = set()
        for source_list in (qdrant_hits, book_hits, ppr_chunks, bm25_hits):
            for ch in source_list:
                cid = ch.get("chunk_id")
                if cid and cid not in seen_ids:
                    seen_ids.add(cid)
                    fused.append(ch)

        # Guarantee clean fallback when query is too short/abstract in business modes
        return {
            "chunks": fused[:top_k],
            "ppr_paths": ppr_paths[:top_k],
            "mode": self.get_stats()["vector_backend"],
            "book_rag_mode": self.get_stats()["book_rag_mode"],
        }
