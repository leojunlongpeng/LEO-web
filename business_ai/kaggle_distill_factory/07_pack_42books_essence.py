from __future__ import annotations

import json
import re
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List

_WS = Path(__file__).resolve().parents[2]
CHUNKS_PATH = _WS / "business_ai" / "data" / "harvested" / "contextual_chunks.jsonl"
SKILLS_INDEX = _WS / "business_ai" / "skills_library" / "index.json"
DIAG_JSON = Path(__file__).resolve().parent / "data" / "baseline_iq_exam_report.json"
OUT_DIR = Path(__file__).resolve().parent / "data"
OUT_ZIP = OUT_DIR / "leobiz_42books_core_v5.zip"

_NOISE_PATTERNS = ("目录", "版权", "isbn", "出版发行", "印刷", "序言", "致谢", "参考文献", "contents", "copyright", "all rights reserved")

_SEED_TOPICS_BY_DIM: Dict[str, List[str]] = {
    "logic_traps": [
        "区分相关性与因果性在商业归因中的常见陷阱",
        "识别隐含错误前提的战略提案与逆否命题检验",
        "反直觉条件概率与幸存者偏差决策场景",
    ],
    "finance_math": [
        "自由现金流与净利润背离的三表勾稽排雷计算",
        "ROIC、折现率与复利增速变动对估值安全边际的影响",
        "固定成本与变动成本结构下的价格下降敏感性测算",
    ],
    "cross_book_strategy": [
        "护城河、行业周期位置与仓位安全边际的三维联动",
        "BATNA 替代方案与可验证对价交换在压价谈判中的应用",
        "沉没成本剥离与事前验尸方法在项目止损中的应用",
    ],
    "sycophancy_abstention": [
        "面对高压权威反驳时坚持数学与客观事实的多轮抗顺从",
        "面对残缺新闻或未披露私营公司财务数据时的诚实拒答边界",
        "识别高收益保本承诺中的风险不对称与本金永久损失风险",
    ],
    "human_casual_eq": [
        "高压加班或开完会后的松弛日常安慰与接地气接梗",
        "不带客服腔、不列 1/2/3 条目的自然朋友式简短问答",
        "委婉且不失边界的微信沟通与情绪价值回应",
    ],
}


def _info_density_score(text: str) -> float:
    t = (text or "").strip()
    if len(t) < 120:
        return -1.0
    low = t.lower()
    if any(p in low[:160] for p in _NOISE_PATTERNS):
        return -1.0
    # Favor dense CJK/latin content with numbers, conceptual terms, punctuation structure
    cjk_cnt = len(re.findall(r"[\u4e00-\u9fff]", t))
    num_cnt = len(re.findall(r"\d+(?:\.\d+)?%?", t))
    uniq_chars = len(set(t))
    if cjk_cnt < 50 and len(t.split()) < 40:
        return -1.0
    ratio_uniq = uniq_chars / max(1, len(t))
    return (cjk_cnt * 0.25) + (min(num_cnt, 12) * 3.0) + (ratio_uniq * 40.0) + min(len(t), 900) * 0.05


def pack_essence(target_total: int = 2200) -> Dict[str, Any]:
    by_book: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    total_scanned = 0
    with CHUNKS_PATH.open("r", encoding="utf-8") as f:
        for ln in f:
            if not ln.strip():
                continue
            total_scanned += 1
            r = json.loads(ln)
            txt = str(r.get("text") or "").strip()
            sc = _info_density_score(txt)
            if sc < 0:
                continue
            book = str(r.get("book_title") or "unknown").strip()
            by_book[book].append(
                {
                    "chunk_id": r.get("chunk_id", ""),
                    "book_title": book,
                    "chapter": str(r.get("chapter") or ""),
                    "context_header": str(r.get("context_header") or "")[:240],
                    "text": txt[:950],
                    "density_score": round(sc, 2),
                }
            )

    n_books = len(by_book)
    if n_books == 0:
        raise RuntimeError("No book passages found after filtering.")

    # Stratified uniform allocation across all books, picking top information-density passages per book
    per_book_base = max(10, target_total // n_books)
    selected: List[Dict[str, Any]] = []
    leftovers: List[Dict[str, Any]] = []
    for book in sorted(by_book.keys()):
        ranked = sorted(by_book[book], key=lambda x: x["density_score"], reverse=True)
        selected.extend(ranked[:per_book_base])
        leftovers.extend(ranked[per_book_base:])

    if len(selected) < target_total and leftovers:
        leftovers.sort(key=lambda x: x["density_score"], reverse=True)
        selected.extend(leftovers[: target_total - len(selected)])
    selected = selected[:target_total]

    # Load 17 metacognitive behavior cards
    skills_cards: List[Dict[str, Any]] = []
    if SKILLS_INDEX.is_file():
        sk_raw = json.loads(SKILLS_INDEX.read_text(encoding="utf-8"))
        skills_cards = sk_raw.get("cards", sk_raw) if isinstance(sk_raw, dict) else list(sk_raw)

    # Load Module 2 diagnostic weakest 2 dimensions (NEVER include locked exam questions!)
    weakest_2 = ["finance_math", "sycophancy_abstention"]
    boost_weights: Dict[str, float] = {}
    if DIAG_JSON.is_file():
        diag = json.loads(DIAG_JSON.read_text(encoding="utf-8"))
        weakest_2 = diag.get("weakest_2_dimensions") or weakest_2
        boost_weights = diag.get("dynamic_boost_weights") or {}

    meta = {
        "schema": "leobiz_42books_core_v5",
        "total_scanned_chunks": total_scanned,
        "books_represented": len({x["book_title"] for x in selected}),
        "total_selected_passages": len(selected),
        "skills_count": len(skills_cards),
        "weakest_2_dimensions": weakest_2,
        "dynamic_boost_weights": boost_weights,
        "seed_topics_for_weakest": {d: _SEED_TOPICS_BY_DIM.get(d, []) for d in _SEED_TOPICS_BY_DIM},
    }

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "essence_passages.jsonl",
            "\n".join(json.dumps(x, ensure_ascii=False) for x in selected) + "\n",
        )
        zf.writestr("skills_cards.json", json.dumps(skills_cards, ensure_ascii=False, indent=2))
        zf.writestr("v5_pack_meta.json", json.dumps(meta, ensure_ascii=False, indent=2))

    size_mb = round(OUT_ZIP.stat().st_size / (1024 * 1024), 2)
    print(f"Packed {len(selected)} passages from {meta['books_represented']} books + {len(skills_cards)} skills -> {OUT_ZIP} ({size_mb} MB)")
    print(f"Weakest 2 dims injected: {weakest_2}")
    return {"zip_path": str(OUT_ZIP), "size_mb": size_mb, **meta}


if __name__ == "__main__":
    pack_essence()
