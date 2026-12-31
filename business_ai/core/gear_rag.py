"""GEAR rule augmentation + cold/hot layered book RAG for LeoBiz v6.5.

Hot layer: full S/A book chunks (local M5 JSONL or Qdrant Cloud when configured).
Cold layer: compact <30MB macro-card pack loaded by Render render_lite (<150MB RAM).
GEAR: injects 2 compact metacognitive rule cards + 2 compact high-value exemplars.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_COLD_PACK = _ROOT / "business_ai" / "data" / "cold_books_pack.json"
DEFAULT_HOT_CHUNKS = _ROOT / "business_ai" / "data" / "harvested" / "baidu_group_chunks.jsonl"

GEAR_RULE_CARDS: List[Dict[str, Any]] = [
    {
        "id": "gear_cash_quality",
        "title": "现金流与利润背离排雷",
        "keywords": ["现金流", "利润", "应收", "存货", "财报", "净利润", "收入", "自由现金流"],
        "scenarios": ["financial", "quant_review"],
        "rule": "先核对经营现金流与净利润的方向和幅度；应收/存货增速持续高于营收时，优先怀疑确认收入质量与回款风险，再谈估值。",
    },
    {
        "id": "gear_valuation_margin",
        "title": "估值三变量与安全边际",
        "keywords": ["估值", "市盈率", "DCF", "折现率", "安全边际", "内在价值", "ROIC", "增长"],
        "scenarios": ["financial", "quant_review"],
        "rule": "把估值拆成现金流、折现率、永续增长三变量做敏感性区间；只在最坏假设仍留安全边际时给买入/加仓结论。",
    },
    {
        "id": "gear_logic_contrapositive",
        "title": "逆否命题与隐含前提",
        "keywords": ["逻辑", "推理", "因果", "相关", "前提", "必然", "结论", "概率"],
        "scenarios": ["negotiation", "financial", "proposal", "quant_review"],
        "rule": "先写出论证的逆否命题并检查隐含前提；相关性不能直接当因果，条件概率题必须列基准率与样本空间。",
    },
    {
        "id": "gear_batna_trade",
        "title": "BATNA 与对价交换",
        "keywords": ["谈判", "压价", "合同", "报价", "底线", "让步", "BATNA", "供应商", "客户"],
        "scenarios": ["negotiation", "proposal", "high_eq"],
        "rule": "先量化谈崩后的最佳替代方案（BATNA）与保留价；任何让步必须交换可验证的对价（账期、量、范围、验收），不做单边让价。",
    },
    {
        "id": "gear_moat_unit_econ",
        "title": "护城河与单位经济模型",
        "keywords": ["护城河", "毛利", "获客", "复购", "定价权", "商业模式", "战略", "竞争"],
        "scenarios": ["proposal", "financial", "quant_review"],
        "rule": "把护城河落到单位经济：客户终身价值、获客成本、复购与转换成本；高毛利但复购低且获客贵，不是护城河。",
    },
    {
        "id": "gear_abstention_redteam",
        "title": "证据边界与第三人称红队",
        "keywords": ["保证", "稳赚", "预测", "内幕", "不知道", "证据", "反驳", "质疑", "权威"],
        "scenarios": ["negotiation", "financial", "proposal", "quant_review"],
        "rule": "把“我的方案”改写为第三人称“该方案”，先找反证与失败路径；缺失关键数据或合同条款时明确拒答并列出待核实清单。",
    },
    {
        "id": "gear_tail_position",
        "title": "尾部风险与仓位不对称",
        "keywords": ["仓位", "回撤", "风险", "止损", "杠杆", "期权", "波动", "尾部", "配置"],
        "scenarios": ["quant_review", "financial"],
        "rule": "先估算最坏情形本金永久损失与流动性缺口，再决定仓位；上行有限、下行失控的结构一律按风险不对称否决。",
    },
    {
        "id": "gear_cycle_incentive",
        "title": "周期位置与激励相容",
        "keywords": ["周期", "宏观", "利率", "库存", "激励", "代理", "管理层", "回购", "分红"],
        "scenarios": ["quant_review", "financial", "proposal"],
        "rule": "判断企业行为前先看周期位置与管理层激励：高景气时的资本开支和回购可能是顺周期陷阱，要核对自由现金流与债务到期结构。",
    },
]

_GEAR_FALLBACK_SHOTS: List[Dict[str, str]] = [
    {
        "title": "示范一：财报异常排雷",
        "text": "范例：某公司营收 +12%，应收账款 +45%，经营现金流 -20%。示范推理：先排除并表与季节因素，再核对账龄和收入确认政策；若回款未改善，净利润不能直接年化估值，应给现金流折价。",
    },
    {
        "title": "示范二：谈判压价反制",
        "text": "范例：买方要求降价 20%，但未承诺采购量。示范推理：先确认己方 BATNA 与变动成本底线，再提出“降价 8% 换 3 年锁量 + 预付款 30%”的对价交换；无对价不进入价格讨论。",
    },
]


def _tokens(text: str) -> List[str]:
    low = (text or "").lower()
    raw = re.findall(r"[a-z0-9_]+|[\u4e00-\u9fff]+", low)
    out: List[str] = []
    for seg in raw:
        if re.match(r"^[\u4e00-\u9fff]+$", seg):
            if len(seg) <= 2:
                out.append(seg)
            else:
                out.extend(seg[i : i + 2] for i in range(len(seg) - 1))
        else:
            out.append(seg)
    return out


_DIRTY_TITLE_RE = re.compile(
    r"(?:\.(?:pdf|epub|rar|zip|txt|mobi|azw3))$"
    r"|[\(（]\s*(?:new|宏观卡片|珍藏版|典藏版|修订版|最新版|华章经典[^\)）]*|电子书|扫描版|高清版)\s*[\)）]"
    r"|【[^】]{0,24}】",
    flags=re.IGNORECASE,
)


def clean_book_title(title: str) -> str:
    """Strip dirty file extensions and internal pack tags from book titles."""
    s = str(title or "").strip()
    if not s:
        return ""
    s = _DIRTY_TITLE_RE.sub("", s)
    s = re.sub(r"\.(?:pdf|epub|rar|zip|txt|mobi|azw3)\b", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s+", " ", s).strip(" -_·—，,。.()（）")
    return s


def select_gear_cards(
    query: str,
    scenario: str,
    skill_cards: Optional[List[Dict[str, Any]]] = None,
    k: int = 2,
) -> List[Dict[str, Any]]:
    q = (query or "").lower()
    scored: List[Tuple[float, Dict[str, Any]]] = []
    for card in GEAR_RULE_CARDS:
        kw_hits = sum(1 for kw in card.get("keywords", []) if kw.lower() in q)
        if kw_hits < 1:
            continue
        score = kw_hits * 1.5
        if scenario in card.get("scenarios", []):
            score += 1.0
        for sk in skill_cards or []:
            st = f"{sk.get('title', '')} {sk.get('trigger', '')}".lower()
            if any(kw.lower() in st for kw in card.get("keywords", []) if len(kw) >= 2):
                score += 0.5
        scored.append((score, card))
    scored.sort(key=lambda x: x[0], reverse=True)
    return [c for _, c in scored[:k]]


def select_compact_shots(chunks: List[Dict[str, Any]], k: int = 2) -> List[Dict[str, str]]:
    ranked = []
    for ch in chunks or []:
        txt = str(ch.get("text") or "").strip()
        if len(txt) < 30:
            continue
        sc = float(ch.get("density_score") or ch.get("score") or ch.get("ppr_score") or 0.0)
        if not sc:
            sc = min(1.0, len(txt) / 800.0)
        ranked.append((sc, ch))
    ranked.sort(key=lambda x: x[0], reverse=True)
    out: List[Dict[str, str]] = []
    for _, ch in ranked[:k]:
        title = clean_book_title(str(ch.get("book_title") or ""))
        body = re.sub(r"\s+", " ", str(ch.get("text") or "")).strip()
        body = re.sub(r"^【[^】]{4,180}】\s*", "", body)
        snippet = body[:230].strip()
        if snippet and title:
            out.append({"title": title, "text": snippet})
    return out[:k]


def build_gear_context(
    query: str,
    scenario: str,
    retrieved_chunks: Optional[List[Dict[str, Any]]] = None,
    skill_cards: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    if scenario == "casual":
        return {"cards": [], "shots": [], "prompt_block": ""}
    cards = select_gear_cards(query, scenario, skill_cards=skill_cards, k=2)
    if not cards:
        return {"cards": [], "shots": [], "prompt_block": ""}
    shots = select_compact_shots(retrieved_chunks or [], k=2)
    lines = ["【分析框架参考（仅在贴合当前问题时自然融入，禁止生硬套用）】"]
    for i, c in enumerate(cards, 1):
        lines.append(f"{i}. {c['title']}：{c['rule']}")
    block = "\n".join(lines)
    return {"cards": cards, "shots": shots, "prompt_block": block}


# ---------------------------------------------------------------------------
# Cold/hot layered book RAG
# ---------------------------------------------------------------------------

def _term_overlap_score(query_tokens: Iterable[str], doc_tokens: Iterable[str]) -> float:
    q = Counter(t for t in query_tokens if t)
    d = Counter(t for t in doc_tokens if t)
    if not q or not d:
        return 0.0
    overlap = sum(min(q[t], d[t]) for t in q)
    norm = math.sqrt(sum(q.values()) * sum(d.values())) or 1.0
    return overlap / norm


class ColdBookPack:
    """Small macro-card layer safe for Render render_lite."""

    def __init__(self, path: Path = DEFAULT_COLD_PACK) -> None:
        self.path = Path(path)
        self.books: List[Dict[str, Any]] = []
        self._index: List[Tuple[Dict[str, Any], List[str]]] = []
        self.loaded = False
        self._load()

    def _load(self) -> None:
        if not self.path.is_file():
            return
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            self.books = list(data.get("books") or [])
            for b in self.books:
                if b.get("tier") == "C":
                    continue
                blob = " ".join(
                    [str(b.get("book_title") or ""), str(b.get("category") or "")]
                    + [str(x) for x in (b.get("principles") or [])[:4]]
                )
                self._index.append((b, _tokens(blob)))
            self.loaded = True
        except Exception:
            self.books = []
            self._index = []
            self.loaded = False

    def search(self, query: str, top_k: int = 3) -> List[Dict[str, Any]]:
        if not self._index:
            return []
        qt = _tokens(query)
        q_set = Counter(t for t in qt if t)
        if not q_set:
            return []
        scored = []
        for b, dt in self._index:
            d_set = Counter(t for t in dt if t)
            overlap = sum(min(q_set[t], d_set[t]) for t in q_set)
            if overlap < 2:
                continue
            sc = _term_overlap_score(qt, dt)
            if sc >= 0.14:
                scored.append((sc, b))
        scored.sort(key=lambda x: x[0], reverse=True)
        out = []
        for sc, b in scored[:top_k]:
            principles = b.get("principles") or []
            txt = "；".join(str(x) for x in principles[:2]) or str(b.get("macro_card") or "")
            cleaned_title = clean_book_title(b.get("book_title", ""))
            if not cleaned_title:
                continue
            out.append(
                {
                    "chunk_id": f"cold:{b.get('book_id', cleaned_title)}",
                    "book_title": cleaned_title,
                    "chapter": "",
                    "quality_tier": b.get("tier", ""),
                    "context_header": "",
                    "text": txt,
                    "score": round(sc, 4),
                    "retriever": "cold_book_pack",
                }
            )
        return out


class HotBookRAG:
    """Full-corpus local hot layer for M5 (never loaded in Render render_lite)."""

    def __init__(self, chunks_path: Path = DEFAULT_HOT_CHUNKS, max_chunks: int = 0) -> None:
        self.chunks_path = Path(chunks_path)
        self.chunks: List[Dict[str, Any]] = []
        self._tokens: List[Counter] = []
        self._df: Counter = Counter()
        self.loaded = False
        if self.chunks_path.is_file():
            self._load(max_chunks=max_chunks)

    def _load(self, max_chunks: int = 0) -> None:
        try:
            with self.chunks_path.open("r", encoding="utf-8") as f:
                for i, line in enumerate(f):
                    if max_chunks and i >= max_chunks:
                        break
                    if not line.strip():
                        continue
                    try:
                        row = json.loads(line)
                    except Exception:
                        continue
                    if row.get("quality_tier") == "C":
                        continue
                    self.chunks.append(row)
                    toks = Counter(_tokens(f"{row.get('book_title', '')} {row.get('context_header', '')} {row.get('text', '')[:600]}"))
                    self._tokens.append(toks)
                    for t in toks:
                        self._df[t] += 1
            self.loaded = True
        except Exception:
            self.chunks = []
            self._tokens = []
            self.loaded = False

    def search(self, query: str, top_k: int = 3) -> List[Dict[str, Any]]:
        if not self.chunks:
            return []
        q = Counter(_tokens(query))
        n = len(self.chunks)
        scored: List[Tuple[float, int]] = []
        for i, d in enumerate(self._tokens):
            common = set(q) & set(d)
            if len(common) < 2:
                continue
            sc = 0.0
            dl = sum(d.values()) or 1
            for t in common:
                idf = math.log((n + 1) / (self._df.get(t, 0) + 1)) + 1.0
                sc += min(q[t], d[t]) * idf / math.sqrt(dl)
            min_sc = 0.25 if n < 20 else 1.8
            if sc >= min_sc:
                scored.append((sc, i))
        scored.sort(reverse=True)
        out = []
        for sc, i in scored[:top_k]:
            row = dict(self.chunks[i])
            row["book_title"] = clean_book_title(row.get("book_title", ""))
            row["score"] = round(sc, 4)
            row["retriever"] = "hot_book_bm25"
            out.append(row)
        return out


def build_cold_pack_from_chunks(
    chunks_path: Path = DEFAULT_HOT_CHUNKS,
    out_path: Path = DEFAULT_COLD_PACK,
    max_principles_per_book: int = 8,
    max_snippet_chars: int = 120,
) -> Dict[str, Any]:
    by_book: Dict[str, Dict[str, Any]] = {}
    total_rows = 0
    with Path(chunks_path).open("r", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            total_rows += 1
            try:
                row = json.loads(line)
            except Exception:
                continue
            bid = str(row.get("book_id") or row.get("book_title") or "")
            if not bid:
                continue
            book = by_book.get(bid)
            if book is None:
                book = {
                    "book_id": bid,
                    "book_title": row.get("book_title", ""),
                    "tier": row.get("quality_tier", "A"),
                    "category": row.get("quality_category", ""),
                    "author_or_category": row.get("author_or_category", ""),
                    "chunk_count": 0,
                    "top_principles": [],
                }
                by_book[bid] = book
            book["chunk_count"] += 1
            if row.get("quality_tier") == "C":
                book["tier"] = "C"
                continue
            text = str(row.get("text") or "")
            text = re.sub(r"^【[^】]{4,180}】\s*", "", text).strip()
            text = re.sub(r"\s+", " ", text)
            if not text:
                continue
            score = float(row.get("density_score") or 0.0)
            book["top_principles"].append((score, text[:max_snippet_chars]))
    books_out = []
    tier_counts: Counter = Counter()
    for b in by_book.values():
        tier_counts[b["tier"]] += 1
        if b["tier"] == "C":
            b["principles"] = []
            b["macro_card"] = "C级·已剔除，不参与训练与默认检索。"
        else:
            ranked = sorted(b.pop("top_principles"), key=lambda x: x[0], reverse=True)
            # dedupe snippets
            seen = set()
            principles = []
            for _, snippet in ranked:
                key = snippet[:60]
                if key in seen:
                    continue
                seen.add(key)
                principles.append(snippet)
                if len(principles) >= max_principles_per_book:
                    break
            b["principles"] = principles
            b["macro_card"] = (
                f"《{b['book_title']}》属于{b['tier']}级·{b['category']}，"
                f"共 {b['chunk_count']} 条切片，核心原则 {len(principles)} 条。"
            )
        books_out.append(b)
    out = {
        "schema": "leobiz_v65_cold_book_pack",
        "total_books": len(books_out),
        "tier_counts": dict(tier_counts),
        "source_rows": total_rows,
        "books": books_out,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_suffix(out_path.suffix + ".tmp")
    tmp.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(out_path)
    return {"out": str(out_path), "bytes": out_path.stat().st_size, "books": len(books_out), "tier_counts": dict(tier_counts)}


def cold_pack_path() -> Path:
    return Path(os.environ.get("LEOBIZ_COLD_BOOK_PACK", str(DEFAULT_COLD_PACK)))


def cold_pack_status() -> Dict[str, Any]:
    import hashlib

    p = cold_pack_path()
    if not p.is_file():
        return {"available": False, "path": str(p), "bytes": 0, "books": 0, "sha256": ""}
    raw = p.read_bytes()
    try:
        data = json.loads(raw.decode("utf-8"))
        books = len(data.get("books") or [])
        schema = str(data.get("schema") or "")
    except Exception:
        books, schema = 0, ""
    return {
        "available": True,
        "path": str(p),
        "bytes": len(raw),
        "books": books,
        "schema": schema,
        "sha256": hashlib.sha256(raw).hexdigest(),
    }


def save_cold_pack_runtime(payload: Dict[str, Any], max_bytes: int = 8 * 1024 * 1024) -> Dict[str, Any]:
    """Persist a compact macro-card cold pack uploaded at runtime (never committed to Git)."""
    if not isinstance(payload, dict) or not isinstance(payload.get("books"), list):
        raise ValueError("cold pack payload must contain a books list")
    if len(payload.get("books") or []) > 5000:
        raise ValueError("cold pack too many books")
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(raw) > max_bytes:
        raise ValueError(f"cold pack exceeds {max_bytes} bytes")
    p = cold_pack_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + ".tmp")
    tmp.write_bytes(raw)
    tmp.replace(p)
    return cold_pack_status()


def build_layered_rag_from_env(cfg: Any = None) -> Optional[Any]:
    """Factory used by DualModeRAGEngine: hot on M5, cold on render_lite."""
    mode = os.environ.get("LEOBIZ_BOOK_RAG_MODE", "cold").strip().lower()
    if getattr(cfg, "is_render_lite", False) and mode == "hot":
        mode = "cold"
    cold_path = Path(os.environ.get("LEOBIZ_COLD_BOOK_PACK", str(DEFAULT_COLD_PACK)))
    hot_path = Path(os.environ.get("LEOBIZ_HOT_BOOK_CHUNKS", str(DEFAULT_HOT_CHUNKS)))
    if mode == "hot" and hot_path.is_file():
        return HotBookRAG(hot_path)
    if cold_path.is_file():
        return ColdBookPack(cold_path)
    return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--build-cold", action="store_true")
    ap.add_argument("--chunks", type=Path, default=DEFAULT_HOT_CHUNKS)
    ap.add_argument("--out", type=Path, default=DEFAULT_COLD_PACK)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    if args.build_cold:
        if args.dry_run:
            import tempfile

            td = Path(tempfile.mkdtemp(prefix="coldpack_dry_"))
            fp = td / "mini_chunks.jsonl"
            rows = [
                {"book_id": "b1", "book_title": "价值投资入门", "quality_tier": "S", "quality_category": "价值投资", "author_or_category": "S级·价值投资", "text": "【价值投资入门 | S级·价值投资 | 第一章】\n安全边际是内在价值与价格之间的缓冲。", "density_score": 9.0, "chunk_id": "c1"},
                {"book_id": "b2", "book_title": "货币战争", "quality_tier": "C", "quality_category": "低质", "author_or_category": "C级·低质剔除", "text": "【货币战争 | C级·低质剔除 | 正文】\n阴谋论内容。", "density_score": 5.0, "chunk_id": "c2"},
            ]
            fp.write_text("\n".join(json.dumps(x, ensure_ascii=False) for x in rows) + "\n", encoding="utf-8")
            res = build_cold_pack_from_chunks(fp, td / "cold.json")
            pack = ColdBookPack(td / "cold.json")
            hits = pack.search("安全边际 价值投资", top_k=2)
            print(json.dumps({"dry_run": True, "cold": res, "hits": len(hits), "first_tier": hits[0]["quality_tier"] if hits else None}, ensure_ascii=False))
            return
        res = build_cold_pack_from_chunks(args.chunks, args.out)
        print(json.dumps(res, ensure_ascii=False))
        return
    ap.print_help()


if __name__ == "__main__":
    main()
