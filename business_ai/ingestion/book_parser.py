from __future__ import annotations

import argparse
import hashlib
import json
import re
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from bs4 import BeautifulSoup

from business_ai.core.config import get_settings

BUSINESS_ENTITIES = [
    "护城河", "定价权", "安全边际", "下行保护", "逆向思维", "激励机制", "BATNA",
    "杠铃策略", "非对称回报", "风险共担", "预付款", "确认偏误", "沉没成本", "事前验尸",
    "极度求真", "周期位置", "尾部风险", "压价谈判", "现金流验证", "复利", "资产负债表",
    "自由现金流", "毛利率", "应收账款", "市场先生", "能力圈", "止损", "对价交换",
]

_SAFE_SLUG_RE = re.compile(r"[^a-z0-9\u4e00-\u9fff\-]+")
_MD_HEADING_RE = re.compile(r"^(#{1,3}|第[一二三四五六七八九十百千0-9]+[章节回篇部分]|Chapter\s+\d+)\s*(.*)$", re.MULTILINE)


def _slugify(name: str) -> str:
    stem = _SAFE_SLUG_RE.sub("-", Path(name).stem.lower()).strip("-")
    if not stem:
        return "book-" + hashlib.sha1(name.encode("utf-8")).hexdigest()[:8]
    return stem[:48]


def _read_text_auto(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8", "utf-8-sig", "gb18030", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="ignore")


def _split_chapters(text: str, default_title: str = "正文") -> List[Tuple[str, str]]:
    matches = list(_MD_HEADING_RE.finditer(text))
    if not matches:
        return [(default_title, text.strip())]
    chapters: List[Tuple[str, str]] = []
    if matches[0].start() > 80:
        preamble = text[: matches[0].start()].strip()
        if preamble:
            chapters.append(("导言", preamble))
    for i, m in enumerate(matches):
        title = m.group(0).lstrip("#").strip() or default_title
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        body = text[start:end].strip()
        if body:
            chapters.append((title[:80], body))
    return chapters or [(default_title, text.strip())]


def extract_book_chapters(path: Path) -> Tuple[str, List[Tuple[str, str]]]:
    """Lossless chapter extraction. Returns (status, [(chapter_title, text), ...])."""
    ext = path.suffix.lower()

    if ext in {".txt", ".md"}:
        return "OK", _split_chapters(_read_text_auto(path), path.stem)

    if ext == ".epub":
        # Prefer ebooklib if installed; fallback cleanly to stdlib zipfile + BeautifulSoup
        try:
            import ebooklib  # type: ignore
            from ebooklib import epub  # type: ignore

            book = epub.read_epub(str(path))
            chs: List[Tuple[str, str]] = []
            for item in book.get_items_of_type(ebooklib.ITEM_DOCUMENT):
                soup = BeautifulSoup(item.get_content(), "html.parser")
                txt = soup.get_text("\n", strip=True)
                if len(txt) < 20:
                    continue
                h = soup.find(["h1", "h2", "title"])
                chs.append((h.get_text(strip=True)[:80] if h else item.get_name(), txt))
            return ("OK", chs) if chs else ("EMPTY", [])
        except ImportError:
            pass
        with zipfile.ZipFile(path, "r") as zf:
            html_names = sorted(
                n for n in zf.namelist() if n.lower().endswith((".xhtml", ".html", ".htm"))
            )
            chs = []
            for nm in html_names:
                soup = BeautifulSoup(zf.read(nm), "html.parser")
                txt = soup.get_text("\n", strip=True)
                if len(txt) < 20:
                    continue
                h = soup.find(["h1", "h2", "title"])
                chs.append((h.get_text(strip=True)[:80] if h else Path(nm).stem, txt))
            return ("OK", chs) if chs else ("EMPTY", [])

    if ext == ".docx":
        try:
            import docx  # type: ignore

            d = docx.Document(str(path))
            full_text = "\n".join(p.text for p in d.paragraphs if p.text.strip())
            return "OK", _split_chapters(full_text, path.stem)
        except ImportError:
            pass
        with zipfile.ZipFile(path, "r") as zf:
            xml_bytes = zf.read("word/document.xml")
            root = ET.fromstring(xml_bytes)
            ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
            paras = []
            for p in root.findall(".//w:p", ns):
                texts = [t.text for t in p.findall(".//w:t", ns) if t.text]
                if texts:
                    paras.append("".join(texts))
            full_text = "\n".join(paras)
            return "OK", _split_chapters(full_text, path.stem)

    if ext == ".pdf":
        try:
            import fitz  # type: ignore

            doc = fitz.open(str(path))
            n_pages = max(1, len(doc))
            page_texts = [page.get_text("text") for page in doc]
            doc.close()
            total_chars = sum(len(t.strip()) for t in page_texts)
            if total_chars / n_pages < 40:
                return "NEEDS_OCR", []
            return "OK", _split_chapters("\n".join(page_texts), path.stem)
        except ImportError:
            # Lightweight fallback: check readable text density without blocking
            raw = path.read_bytes()
            ascii_words = re.findall(rb"[A-Za-z]{4,}", raw)
            if len(ascii_words) < 35:
                return "NEEDS_OCR", []
            # If readable text streams exist, extract conservatively; otherwise defer to Colab MinerU OCR
            utf_match = re.findall(r"[\u4e00-\u9fff]{6,}", raw.decode("utf-8", errors="ignore"))
            if len(utf_match) < 5:
                return "NEEDS_OCR", []
            return "OK", [(path.stem, "\n".join(utf_match))]

    return "UNSUPPORTED", []


def detect_entities(text: str) -> List[str]:
    found = [e for e in BUSINESS_ENTITIES if e in text]
    return found[:8]


def chunk_with_context(
    book_title: str,
    chapters: List[Tuple[str, str]],
    target_chars: int = 800,
    overlap_chars: int = 120,
) -> List[Dict[str, Any]]:
    """Layer 1: Anthropic Contextual Retrieval chunks (700-900 chars, 120 overlap)."""
    slug = _slugify(book_title)
    chunks: List[Dict[str, Any]] = []
    idx = 0
    step = max(150, target_chars - overlap_chars)

    for ch_title, ch_text in chapters:
        clean = re.sub(r"\n{3,}", "\n\n", ch_text.strip())
        if not clean:
            continue
        pos = 0
        while pos < len(clean):
            seg = clean[pos : pos + target_chars].strip()
            if len(seg) < 40 and pos > 0:
                break
            ents = detect_entities(seg)
            ent_hint = f"涉及核心概念：{'、'.join(ents[:4])}。" if ents else "属于商业与决策方法论语境。"
            header = f"摘自《{book_title}》「{ch_title}」：{ent_hint}"
            idx += 1
            chunks.append(
                {
                    "chunk_id": f"chk_{slug}_{idx:04d}",
                    "book_title": book_title,
                    "chapter": ch_title,
                    "context_header": header,
                    "text": seg,
                    "entities": ents,
                }
            )
            if pos + target_chars >= len(clean):
                break
            pos += step
    return chunks


def build_summary_card(book_title: str, chapters: List[Tuple[str, str]], chunks: List[Dict[str, Any]]) -> str:
    """Layer 2: Macro book summary card."""
    all_ents: Dict[str, int] = {}
    for ch in chunks:
        for e in ch.get("entities") or []:
            all_ents[e] = all_ents.get(e, 0) + 1
    top_ents = sorted(all_ents.items(), key=lambda x: x[1], reverse=True)[:8]
    ent_line = "、".join(f"{k}({v})" for k, v in top_ents) if top_ents else "待进一步标注"
    ch_list = "\n".join(f"- {ct}" for ct, _ in chapters[:15])
    return (
        f"# 宏观全书卡片：《{book_title}》\n\n"
        f"- **章节数**：{len(chapters)}\n"
        f"- **Contextual 切片数**：{len(chunks)}\n"
        f"- **高频核心概念**：{ent_line}\n"
        f"- **适用商业场景**：商务谈判 / 投研基本面分析 / 风险控制与复盘\n\n"
        f"## 主要章节索引\n{ch_list}\n"
    )


def extract_metacognitive_behaviors(
    book_title: str, chunks: List[Dict[str, Any]]
) -> List[Dict[str, Any]]:
    """Layer 3: Atomic metacognitive behavior cards for BC-SFT."""
    behaviors: List[Dict[str, Any]] = []
    slug = _slugify(book_title)
    seen_ch: set[str] = set()
    for ch in chunks:
        ents = ch.get("entities") or []
        if not ents or ch["chapter"] in seen_ch:
            continue
        seen_ch.add(ch["chapter"])
        key_ent = ents[0]
        behaviors.append(
            {
                "behavior_id": f"book-{slug}-{len(behaviors) + 1:02d}",
                "name": f"应用「{key_ent}」（源自《{book_title}》）",
                "trigger": f"当商业决策或投研分析触及「{'/'.join(ents[:3])}」相关权衡时",
                "steps": [
                    f"先核对《{book_title}》「{ch['chapter']}」中的核心边界约束",
                    f"识别当前方案在「{key_ent}」维度的最坏下行情形",
                    "依据可验证证据调整条款或仓位安全边际",
                ],
                "pitfall": f"仅引用书名口号而忽略「{key_ent}」的适用前提与反例",
                "counterexample": f"缺乏现金流或底牌验证却强行推进高风险方案（对比：先留缓冲再分步验证）",
                "source_book": book_title,
                "chapter": ch["chapter"],
            }
        )
        if len(behaviors) >= 6:
            break
    return behaviors


def merge_into_knowledge_graph(
    kg_path: Path,
    chunks: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Layer 4: Merge dual entity-passage nodes into HippoRAG 2 / CatRAG knowledge graph."""
    if kg_path.is_file():
        kg = json.loads(kg_path.read_text(encoding="utf-8"))
    else:
        kg = {
            "schema_version": "leobiz-hipporag2-catrag-v1",
            "description": "轻量双节点跨书知识图谱（支持 CatRAG 度惩罚 PPR 2-3 跳）",
            "nodes": [],
            "edges": [],
        }

    node_ids = {n["id"] for n in kg.get("nodes") or []}
    edge_keys = {(e["src"], e["dst"], e.get("rel", "")) for e in kg.get("edges") or []}

    added_nodes = 0
    added_edges = 0
    for ch in chunks:
        ents = ch.get("entities") or []
        if not ents:
            continue
        pid = f"psg:{ch['chunk_id']}"
        if pid not in node_ids:
            kg["nodes"].append(
                {
                    "id": pid,
                    "type": "passage",
                    "label": f"{ch['book_title']} · {ch['chapter']}",
                    "book_title": ch["book_title"],
                    "chunk_id": ch["chunk_id"],
                }
            )
            node_ids.add(pid)
            added_nodes += 1
        for ent in ents:
            eid = f"ent:{ent}"
            if eid not in node_ids:
                kg["nodes"].append({"id": eid, "type": "entity", "label": ent})
                node_ids.add(eid)
                added_nodes += 1
            ek = (eid, pid, "出自")
            if ek not in edge_keys:
                kg["edges"].append({"src": eid, "dst": pid, "rel": "出自", "weight": 1.0})
                edge_keys.add(ek)
                added_edges += 1
        # Co-occurrence cross-entity edges enable 2-3 hop cross-book PPR walks
        for i in range(len(ents)):
            for j in range(i + 1, min(len(ents), i + 4)):
                s_id, d_id = f"ent:{ents[i]}", f"ent:{ents[j]}"
                ek = (s_id, d_id, "同现关联")
                if ek not in edge_keys:
                    kg["edges"].append({"src": s_id, "dst": d_id, "rel": "同现关联", "weight": 0.7})
                    edge_keys.add(ek)
                    added_edges += 1

    kg_path.parent.mkdir(parents=True, exist_ok=True)
    kg_path.write_text(json.dumps(kg, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"added_nodes": added_nodes, "added_edges": added_edges, "total_nodes": len(kg["nodes"]), "total_edges": len(kg["edges"])}


def parse_book_file(
    book_path: Path,
    output_dir: Path | None = None,
    merge_kg: bool = True,
) -> Dict[str, Any]:
    cfg = get_settings()
    out_dir = output_dir or cfg.data_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    status, chapters = extract_book_chapters(book_path)
    if status != "OK":
        return {"ok": False, "status": status, "file": str(book_path), "chunks": 0}

    book_title = re.sub(r"^\d{2,6}[\s_\-]*", "", book_path.stem)
    book_title = book_title.split("_")[0].strip("《》 ") or book_path.stem
    chunks = chunk_with_context(book_title, chapters)
    summary_md = build_summary_card(book_title, chapters, chunks)
    behaviors = extract_metacognitive_behaviors(book_title, chunks)

    # Layer 1: append contextual_chunks.jsonl
    chunks_jsonl = out_dir / "contextual_chunks.jsonl"
    with chunks_jsonl.open("a", encoding="utf-8") as f:
        for ch in chunks:
            f.write(json.dumps(ch, ensure_ascii=False) + "\n")

    # Layer 2: write summary card
    cards_dir = out_dir / "book_cards"
    cards_dir.mkdir(parents=True, exist_ok=True)
    card_path = cards_dir / f"{_slugify(book_title)}_summary_card.md"
    card_path.write_text(summary_md, encoding="utf-8")

    # Layer 3: append metacognitive_behaviors.jsonl
    beh_jsonl = out_dir / "metacognitive_behaviors.jsonl"
    with beh_jsonl.open("a", encoding="utf-8") as f:
        for b in behaviors:
            f.write(json.dumps(b, ensure_ascii=False) + "\n")

    # Layer 4: merge knowledge_graph.json
    kg_stats = {}
    if merge_kg:
        kg_stats = merge_into_knowledge_graph(out_dir / "knowledge_graph.json", chunks)

    return {
        "ok": True,
        "status": "OK",
        "book_title": book_title,
        "chapters": len(chapters),
        "chunks": len(chunks),
        "behaviors": len(behaviors),
        "summary_card": str(card_path),
        "kg_stats": kg_stats,
    }


def main(argv: Optional[List[str]] = None) -> None:
    parser = argparse.ArgumentParser(description="LeoBiz v3.5 Four-Layer Book Parser")
    parser.add_argument("--input", required=True, help="Book file or directory")
    parser.add_argument("--output-dir", default=None)
    parser.add_argument("--no-merge-kg", action="store_true")
    args = parser.parse_args(argv)

    inp = Path(args.input)
    out_dir = Path(args.output_dir) if args.output_dir else None
    targets = [inp] if inp.is_file() else sorted(p for p in inp.rglob("*") if p.is_file())
    results = [parse_book_file(p, output_dir=out_dir, merge_kg=not args.no_merge_kg) for p in targets]
    print(json.dumps({"processed": len(results), "results": results}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
