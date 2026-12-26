#!/usr/bin/env python3
"""Universal read-only ebook parser for 【书房】 (/study).
Supports .epub (stdlib zipfile + xml + BeautifulSoup), .pdf (PyMuPDF fitz),
and .txt (auto UTF-8 / GB18030 detection). Never deletes original files.
"""
from __future__ import annotations

import io
import json
import os
import posixpath
import re
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from xml.etree import ElementTree as ET

import fitz  # PyMuPDF
from bs4 import BeautifulSoup
from PIL import Image

IMPORT_DIR = Path("/Users/leo/.gemini/antigravity/scratch/leoquant-daily-hub/tmp_books_import")
OUT_DIR = Path("/Users/leo/.gemini/antigravity/scratch/leoquant-daily-hub/frontend/data/study")
BOOKS_DIR = OUT_DIR / "books"
COVERS_DIR = OUT_DIR / "covers"

# Curated shelf metadata keyed by book_id
BOOK_SPECS: Dict[str, Dict[str, Any]] = {
    "buffett-letters": {
        "title": "巴菲特致股东的信",
        "subtitle": "投资者和公司高管教程（原书第4版）",
        "author": "沃伦·巴菲特 / 劳伦斯·坎宁安 编",
        "category": "value_core",
        "category_label": "价值投资核心",
        "featured": True,
        "rank": 1,
        "cover_bg": "#181B22",
        "cover_accent": "#CFA15E",
        "tagline": "公司治理、资本配置、并购估值与护城河法则的世纪经典。",
        "match": ["巴菲特致股东的信"],
    },
    "intelligent-investor": {
        "title": "聪明的投资者",
        "subtitle": "价值投资开山圣经 · 市场先生与安全边际",
        "author": "本杰明·格雷厄姆",
        "category": "value_core",
        "category_label": "价值投资核心",
        "featured": True,
        "rank": 2,
        "cover_bg": "#14263D",
        "cover_accent": "#D8B476",
        "tagline": "巴菲特称为「有史以来最好的投资著作」，奠定防御型与进取型框架。",
        "match": ["聪明的投资者"],
    },
    "most-important-thing": {
        "title": "投资最重要的事",
        "subtitle": "顶尖价值投资者的忠告 · 第二层次思维",
        "author": "霍华德·马克斯",
        "category": "cycle_risk",
        "category_label": "周期与风险",
        "featured": True,
        "rank": 3,
        "cover_bg": "#3E1820",
        "cover_accent": "#E0B980",
        "tagline": "橡树资本备忘录精华：钟摆效应、风险控制与逆向投资纪律。",
        "match": ["投资最重要的事", "投资，最重要的事"],
    },
    "civilization-modernization": {
        "title": "文明、现代化、价值投资与中国",
        "subtitle": "喜马拉雅资本创始人思想文集",
        "author": "李录",
        "category": "china_modern",
        "category_label": "中国与现代化",
        "featured": True,
        "rank": 4,
        "cover_bg": "#12322A",
        "cover_accent": "#D5B172",
        "tagline": "从文明 3.0 视角审视现代科技、复利规律与中国长期机会。",
        "match": ["文明、现代化", "李录"],
    },
    "rose-of-time": {
        "title": "时间的玫瑰",
        "subtitle": "但斌投资札记 · 与伟大企业共同成长",
        "author": "但斌",
        "category": "china_modern",
        "category_label": "中国与现代化",
        "featured": True,
        "rank": 5,
        "cover_bg": "#3E2418",
        "cover_accent": "#E1B87E",
        "tagline": "穿越牛熊周期的中国本土价值投资实践与长期主义思考。",
        "match": ["时间的玫瑰", "但斌"],
    },
    "security-analysis": {
        "title": "证券分析",
        "subtitle": "华尔街价值分析奠基巨著",
        "author": "本杰明·格雷厄姆 / 戴维·多德",
        "category": "value_core",
        "category_label": "价值投资核心",
        "featured": False,
        "rank": 10,
        "cover_bg": "#1B2432",
        "cover_accent": "#C9A36B",
        "tagline": "穿透资产负债表、债券安全与股票内在价值的硬核典籍。",
        "match": ["证券分析"],
    },
    "mastering-market-cycle": {
        "title": "周期",
        "subtitle": "识别市场摆动与逆向胜率",
        "author": "霍华德·马克斯",
        "category": "cycle_risk",
        "category_label": "周期与风险",
        "featured": False,
        "rank": 11,
        "cover_bg": "#2E2034",
        "cover_accent": "#D2AE7C",
        "tagline": "读懂经济、信贷、盈利与情绪周期，提升胜率赔率。",
        "match": ["周期"],
    },
    "poor-charlies-almanack": {
        "title": "穷查理宝典",
        "subtitle": "查理·芒格智慧箴言录",
        "author": "查理·芒格",
        "category": "buffett_munger",
        "category_label": "巴菲特与芒格",
        "featured": False,
        "rank": 12,
        "cover_bg": "#23262E",
        "cover_accent": "#D4AF6A",
        "tagline": "多元思维模型格栅、逆向思考与 25 种人类误判心理学。",
        "match": ["穷查理宝典", "芒格"],
    },
    "one-up-on-wall-street": {
        "title": "彼得·林奇的成功投资",
        "subtitle": "从日常生活发现十倍股",
        "author": "彼得·林奇",
        "category": "value_core",
        "category_label": "价值投资核心",
        "featured": False,
        "rank": 13,
        "cover_bg": "#18332E",
        "cover_accent": "#CCAA72",
        "tagline": "六类公司分类法与业余投资者战胜机构的草根方法。",
        "match": ["彼得·林奇", "彼得林奇", "成功投资"],
    },
    "common-stocks": {
        "title": "怎样选择成长股",
        "subtitle": "股市投资致富之道（闲聊调研法）",
        "author": "菲利普·A·费雪",
        "category": "value_core",
        "category_label": "价值投资核心",
        "featured": False,
        "rank": 14,
        "cover_bg": "#222E24",
        "cover_accent": "#D3B279",
        "tagline": "巴菲特称自己「15% 源自费雪」，成长价值结合必读。",
        "match": ["怎样选择成长股", "股市投资致富之道", "费雪"],
    },
    "antifragile": {
        "title": "反脆弱",
        "subtitle": "从不确定性中获益",
        "author": "纳西姆·尼古拉斯·塔勒布",
        "category": "cycle_risk",
        "category_label": "周期与风险",
        "featured": False,
        "rank": 15,
        "cover_bg": "#2B221A",
        "cover_accent": "#D6A969",
        "tagline": "杠铃策略、尾部风险防护与极端冲击下的生存哲学。",
        "match": ["反脆弱", "塔勒布"],
    },
    "black-swan": {
        "title": "黑天鹅",
        "subtitle": "如何应对不可预知的未来（升级版）",
        "author": "纳西姆·尼古拉斯·塔勒布",
        "category": "cycle_risk",
        "category_label": "周期与风险",
        "featured": False,
        "rank": 16,
        "cover_bg": "#15171C",
        "cover_accent": "#E0B980",
        "tagline": "揭示罕见极端事件如何主宰金融市场与人类历史。",
        "match": ["黑天鹅"],
    },
    "fooled-by-randomness": {
        "title": "随机漫步的傻瓜",
        "subtitle": "发现市场和人生中的隐藏机遇",
        "author": "纳西姆·尼古拉斯·塔勒布",
        "category": "cycle_risk",
        "category_label": "周期与风险",
        "featured": False,
        "rank": 17,
        "cover_bg": "#24222A",
        "cover_accent": "#D4B07A",
        "tagline": "剥离运气与实力的幻象，警惕幸存者偏差。",
        "match": ["随机漫步的傻瓜"],
    },
    "skin-in-the-game": {
        "title": "非对称风险",
        "subtitle": "风险共担，应对现实世界中的不确定性",
        "author": "纳西姆·尼古拉斯·塔勒布",
        "category": "cycle_risk",
        "category_label": "周期与风险",
        "featured": False,
        "rank": 18,
        "cover_bg": "#3A1F1D",
        "cover_accent": "#E3BA82",
        "tagline": "真正可靠的决策者，必须亲自承担下行风险。",
        "match": ["非对称风险"],
    },
    "principles": {
        "title": "原则",
        "subtitle": "桥水创始人瑞·达利欧生活与工作法则",
        "author": "瑞·达利欧",
        "category": "cycle_risk",
        "category_label": "周期与风险",
        "featured": False,
        "rank": 19,
        "cover_bg": "#192230",
        "cover_accent": "#D6B06F",
        "tagline": "将极度求真、极度透明与机器化决策写入人生与投资系统。",
        "match": ["原则"],
    },
    "simplest-thing": {
        "title": "投资中最简单的事",
        "subtitle": "高瓴张磊与丘国鹭本土价值实战",
        "author": "邱国鹭",
        "category": "china_modern",
        "category_label": "中国与现代化",
        "featured": False,
        "rank": 20,
        "cover_bg": "#1A2E2A",
        "cover_accent": "#D8B476",
        "tagline": "便宜、好公司、好时机——A/H股穿越牛熊的朴素真理。",
        "match": ["投资中最简单的事"],
    },
    "beating-the-street": {
        "title": "战胜华尔街",
        "subtitle": "彼得·林奇选股典藏版",
        "author": "彼得·林奇",
        "category": "value_core",
        "category_label": "价值投资核心",
        "featured": False,
        "rank": 21,
        "cover_bg": "#153038",
        "cover_accent": "#D7B478",
        "tagline": "麦哲伦基金掌门人亲授实地调研与多行业实战案例。",
        "match": ["战胜华尔街"],
    },
    "bogle-50-years": {
        "title": "约翰·博格的投资50年",
        "subtitle": "指数基金之父的长赢智慧",
        "author": "约翰·C·博格",
        "category": "value_core",
        "category_label": "价值投资核心",
        "featured": False,
        "rank": 22,
        "cover_bg": "#1D283A",
        "cover_accent": "#D2AE72",
        "tagline": "低成本、广泛分散与长期持有战胜绝大多数主动基金。",
        "match": ["约翰博格的投资50年", "约翰·博格"],
    },
    "random-walk-wall-street": {
        "title": "漫步华尔街",
        "subtitle": "经典投资指南与资产配置圣经",
        "author": "伯顿·G·马尔基尔",
        "category": "value_core",
        "category_label": "价值投资核心",
        "featured": False,
        "rank": 23,
        "cover_bg": "#212B36",
        "cover_accent": "#CBA66E",
        "tagline": "跨越半个世纪的泡沫史、有效市场与理性投资框架。",
        "match": ["漫步华尔街"],
    },
    "reminiscences-stock-operator": {
        "title": "股票作手回忆录",
        "subtitle": "利弗莫尔传奇交易生涯",
        "author": "埃德温·勒菲弗",
        "category": "trading_macro",
        "category_label": "交易与宏观",
        "featured": False,
        "rank": 24,
        "cover_bg": "#2F1B1E",
        "cover_accent": "#E0BA7E",
        "tagline": "百年不衰的市场人性教科书，每个交易员必读经典。",
        "match": ["股票作手回忆录"],
    },
    "how-to-trade-stocks": {
        "title": "股票大作手操盘术",
        "subtitle": "关键点位、趋势与资金管理法则",
        "author": "杰西·利弗莫尔",
        "category": "trading_macro",
        "category_label": "交易与宏观",
        "featured": False,
        "rank": 25,
        "cover_bg": "#31201C",
        "cover_accent": "#DCA96A",
        "tagline": "利弗莫尔亲笔记录的顺势加仓、止损与耐心等待纪律。",
        "match": ["股票大作手操盘术"],
    },
    "trading-for-a-living": {
        "title": "以交易为生",
        "subtitle": "心理、战术与三重滤网系统（珍藏版）",
        "author": "亚历山大·埃尔德",
        "category": "trading_macro",
        "category_label": "交易与宏观",
        "featured": False,
        "rank": 26,
        "cover_bg": "#1B2A33",
        "cover_accent": "#D4B179",
        "tagline": "交易心理、技术指标与2%/6%资金管理铁律的完整手册。",
        "match": ["以交易为生"],
    },
    "art-of-speculation": {
        "title": "大投机家",
        "subtitle": "科斯托拉尼证券心理学与金钱哲学",
        "author": "安德烈·科斯托拉尼",
        "category": "trading_macro",
        "category_label": "交易与宏观",
        "featured": False,
        "rank": 27,
        "cover_bg": "#2C231D",
        "cover_accent": "#DFBA82",
        "tagline": "「主人与狗」理论揭示基本面与股价波动的幽默真相。",
        "match": ["大投机家"],
    },
    "thinking-fast-and-slow": {
        "title": "思考，快与慢",
        "subtitle": "诺奖得主揭示人类决策与认知偏差",
        "author": "丹尼尔·卡尼曼",
        "category": "mind_philosophy",
        "category_label": "思维与人文",
        "featured": False,
        "rank": 28,
        "cover_bg": "#1C2434",
        "cover_accent": "#E0B97C",
        "tagline": "理解系统 1 直觉与系统 2 理性，避开投资中的心理陷阱。",
        "match": ["思考快与慢", "思考，快与慢"],
    },
    "sapiens": {
        "title": "人类简史",
        "subtitle": "从动物到上帝（图文精编版）",
        "author": "尤瓦尔·赫拉利",
        "category": "mind_philosophy",
        "category_label": "思维与人文",
        "featured": False,
        "rank": 29,
        "cover_bg": "#2D211B",
        "cover_accent": "#E3BA7D",
        "tagline": "认知革命、农业革命与金融信用的宏大文明演进图景。",
        "match": ["人类简史"],
    },
    "poor-economics": {
        "title": "贫穷的本质",
        "subtitle": "我们为什么摆脱不了贫穷（修订版）",
        "author": "阿比吉特·班纳吉 / 埃斯特·迪弗洛",
        "category": "mind_philosophy",
        "category_label": "思维与人文",
        "featured": False,
        "rank": 30,
        "cover_bg": "#1F2E28",
        "cover_accent": "#D4B276",
        "tagline": "诺奖得主以田野实验拆解激励机制、储蓄与决策陷阱。",
        "match": ["贫穷的本质"],
    },
    "power-of-now": {
        "title": "当下的力量",
        "subtitle": "在波动与焦虑中保持清醒定力",
        "author": "埃克哈特·托利",
        "category": "mind_philosophy",
        "category_label": "思维与人文",
        "featured": False,
        "rank": 31,
        "cover_bg": "#232934",
        "cover_accent": "#CFAF78",
        "tagline": "穿越情绪杂音，回归觉察当下的内心平静指南。",
        "match": ["当下的力量"],
    },
    "alchemist": {
        "title": "牧羊少年奇幻之旅",
        "subtitle": "追寻天命与内心宝藏的寓言",
        "author": "保罗·柯艾略",
        "category": "mind_philosophy",
        "category_label": "思维与人文",
        "featured": False,
        "rank": 32,
        "cover_bg": "#3A2818",
        "cover_accent": "#E7C182",
        "tagline": "「当你真心渴望某样东西时，整个宇宙都会联合起来帮助你。」",
        "match": ["牧羊少年奇幻之旅"],
    },
    "atlas-shrugged": {
        "title": "阿特拉斯耸耸肩",
        "subtitle": "创造者、自由市场与理性哲学巨著",
        "author": "安·兰德",
        "category": "mind_philosophy",
        "category_label": "思维与人文",
        "featured": False,
        "rank": 33,
        "cover_bg": "#231E22",
        "cover_accent": "#D9AE71",
        "tagline": "探讨企业家精神、产权与个体价值的经典长篇。",
        "match": ["阿特拉斯耸耸肩"],
    },
}

TXT_HEADING_RE = re.compile(
    r"^(?:"
    r"第[一二三四五六七八九十百零\d]+[章节回篇部卷][^\n]{0,40}|"
    r"(?:序言|前言|自序|导言|引子|后记|跋|附录[一二三四五\d]*|结语)(?:[\s：:·—][^\n]{0,30})?|"
    r"[一二三四五六七八九十]{1,3}、[^\n]{1,36}"
    r")$"
)
PAGE_NUM_RE = re.compile(r"^[\-\s—·]*\d{1,4}[\-\s—·]*$")


def is_cjk(ch: str) -> bool:
    code = ord(ch)
    return 0x4E00 <= code <= 0x9FFF or 0x3400 <= code <= 0x4DBF or 0x3000 <= code <= 0x303F or 0xFF00 <= code <= 0xFFEF


def join_lines(a: str, b: str) -> str:
    if not a:
        return b
    if not b:
        return a
    if is_cjk(a[-1]) or is_cjk(b[0]):
        return a + b
    if a.endswith("-") and b[0].isascii() and b[0].isalpha():
        return a[:-1] + b
    return a + " " + b


def _local_tag(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def parse_epub(path: Path) -> List[Dict[str, Any]]:
    chapters: List[Dict[str, Any]] = []
    with zipfile.ZipFile(str(path), "r") as zf:
        names = set(zf.namelist())
        container_xml = zf.read("META-INF/container.xml")
        c_root = ET.fromstring(container_xml)
        opf_path = ""
        for elem in c_root.iter():
            if _local_tag(elem.tag) == "rootfile":
                opf_path = elem.attrib.get("full-path", "")
                break
        if not opf_path or opf_path not in names:
            raise ValueError("Invalid EPUB: missing OPF rootfile")

        opf_dir = posixpath.dirname(opf_path)
        opf_root = ET.fromstring(zf.read(opf_path))

        manifest: Dict[str, Tuple[str, str]] = {}
        spine_ids: List[str] = []
        ncx_href = ""
        nav_href = ""

        for elem in opf_root.iter():
            lt = _local_tag(elem.tag)
            if lt == "item":
                iid = elem.attrib.get("id", "")
                href = elem.attrib.get("href", "")
                mtype = elem.attrib.get("media-type", "")
                props = elem.attrib.get("properties", "")
                full = posixpath.normpath(posixpath.join(opf_dir, href)) if opf_dir else href
                manifest[iid] = (full, mtype)
                if mtype == "application/x-dtbncx+xml":
                    ncx_href = full
                if "nav" in props.split():
                    nav_href = full
            elif lt == "itemref":
                idref = elem.attrib.get("idref", "")
                if idref:
                    spine_ids.append(idref)

        # Build href -> toc title map from NCX or NAV
        toc_titles: Dict[str, str] = {}
        if ncx_href and ncx_href in names:
            try:
                ncx_root = ET.fromstring(zf.read(ncx_href))
                ncx_dir = posixpath.dirname(ncx_href)
                for np in ncx_root.iter():
                    if _local_tag(np.tag) != "navPoint":
                        continue
                    label_txt = ""
                    src = ""
                    for ch in np.iter():
                        clt = _local_tag(ch.tag)
                        if clt == "text" and not label_txt and (ch.text or "").strip():
                            label_txt = ch.text.strip()
                        elif clt == "content" and not src:
                            src = ch.attrib.get("src", "").split("#", 1)[0]
                    if label_txt and src:
                        norm = posixpath.normpath(posixpath.join(ncx_dir, src)) if ncx_dir else src
                        toc_titles.setdefault(norm, label_txt)
            except Exception:
                pass
        if not toc_titles and nav_href and nav_href in names:
            try:
                soup_nav = BeautifulSoup(zf.read(nav_href), "html.parser")
                nav_dir = posixpath.dirname(nav_href)
                for a in soup_nav.find_all("a", href=True):
                    src = a["href"].split("#", 1)[0]
                    lbl = a.get_text(" ", strip=True)
                    if src and lbl:
                        norm = posixpath.normpath(posixpath.join(nav_dir, src)) if nav_dir else src
                        toc_titles.setdefault(norm, lbl)
            except Exception:
                pass

        for sid in spine_ids:
            if sid not in manifest:
                continue
            fpath, mtype = manifest[sid]
            if fpath not in names:
                continue
            if "html" not in mtype and not fpath.lower().endswith((".xhtml", ".html", ".htm")):
                continue
            raw_html = zf.read(fpath)
            try:
                soup = BeautifulSoup(raw_html.decode("utf-8", errors="ignore"), "html.parser")
            except Exception:
                soup = BeautifulSoup(raw_html, "html.parser")
            for bad in soup.find_all(["script", "style", "svg", "nav"]):
                bad.decompose()
            body = soup.body or soup
            blocks: List[Dict[str, Any]] = []
            first_heading = ""
            for el in body.find_all(["h1", "h2", "h3", "h4", "p", "blockquote", "li"]):
                if el.find_parent(["blockquote", "li"]) and el.name == "p":
                    continue
                txt = re.sub(r"\s+", " ", el.get_text(" ", strip=True)).strip()
                if not txt:
                    continue
                if el.name in ("h1", "h2"):
                    if not first_heading:
                        first_heading = txt
                    blocks.append({"type": "h2", "text": txt})
                elif el.name in ("h3", "h4"):
                    if not first_heading:
                        first_heading = txt
                    blocks.append({"type": "h3", "text": txt})
                elif el.name == "blockquote":
                    blocks.append({"type": "quote", "text": txt})
                else:
                    blocks.append({"type": "p", "text": txt})

            # Fallback if document used <div>/text without <p> tags
            if not blocks:
                plain = body.get_text("\n", strip=True)
                for line in plain.splitlines():
                    t = line.strip()
                    if len(t) >= 2:
                        blocks.append({"type": "p", "text": t})

            char_count = sum(len(b["text"]) for b in blocks)
            if char_count < 30:
                continue
            title = toc_titles.get(fpath) or first_heading or f"第 {len(chapters) + 1} 节"
            # Strip duplicate first h2 matching title
            if blocks and blocks[0]["type"] == "h2" and blocks[0]["text"].strip() == title.strip():
                blocks = blocks[1:]
            char_count = sum(len(b["text"]) for b in blocks)
            if char_count < 25:
                continue
            chapters.append({"title": title[:80], "blocks": blocks, "char_count": char_count})

    return chapters


def parse_pdf(path: Path) -> Tuple[List[Dict[str, Any]], float]:
    doc = fitz.open(str(path))
    n_pages = len(doc)
    raw_chars = sum(len(doc[p].get_text("text").strip()) for p in range(n_pages))
    if n_pages > 0 and raw_chars / n_pages < 40:
        doc.close()
        return [], 0.0  # Likely scanned image PDF

    toc = doc.get_toc()
    # Collect sample font size
    sizes: List[float] = []
    for i in range(0, n_pages, max(1, n_pages // 15)):
        for blk in doc[i].get_text("dict").get("blocks", []):
            if blk.get("type") != 0:
                continue
            for ln in blk.get("lines", []):
                for sp in ln.get("spans", []):
                    if len(sp.get("text", "").strip()) >= 8:
                        sizes.append(round(sp.get("size", 10.0), 1))
    sizes.sort()
    body_sz = sizes[len(sizes) // 2] if sizes else 10.5

    entries: List[Tuple[str, int]] = []
    if toc:
        for lvl, t, p in toc:
            tt = t.strip()
            if not tt or tt in ("封面", "目录", "版权页", "版权信息"):
                continue
            if lvl <= 2:
                entries.append((tt, max(1, min(n_pages, int(p)))))
    if not entries:
        # Chunk every 18 pages cleanly if no TOC bookmarks exist
        chunk = 18
        for start_p in range(1, n_pages + 1, chunk):
            end_p = min(n_pages, start_p + chunk - 1)
            entries.append((f"第 {len(entries) + 1} 部分（p.{start_p}–{end_p}）", start_p))

    dedup: List[Tuple[str, int]] = []
    for t, p in entries:
        if dedup and dedup[-1][1] == p:
            continue
        dedup.append((t, p))

    chapters: List[Dict[str, Any]] = []
    for i, (ch_title, start_p) in enumerate(dedup):
        end_p = max(start_p, dedup[i + 1][1] - 1) if i + 1 < len(dedup) else n_pages
        blocks: List[Dict[str, Any]] = []
        cur = ""
        for pno in range(start_p, end_p + 1):
            pg = doc[pno - 1]
            h = pg.rect.height
            for blk in pg.get_text("dict").get("blocks", []):
                if blk.get("type") != 0:
                    continue
                for ln in blk.get("lines", []):
                    y0, y1 = ln.get("bbox", [0, 0, 0, 0])[1], ln.get("bbox", [0, 0, 0, 0])[3]
                    spans = ln.get("spans", [])
                    txt = "".join(sp.get("text", "") for sp in spans).strip()
                    if not txt:
                        continue
                    if (y0 > h - 55 or y1 < 46) and PAGE_NUM_RE.match(txt):
                        continue
                    max_sz = max((sp.get("size", 10.0) for sp in spans), default=10.0)
                    if max_sz >= body_sz + 1.6 and len(txt) <= 48:
                        if cur:
                            blocks.append({"type": "p", "text": cur})
                            cur = ""
                        blocks.append({"type": "h2", "text": txt})
                        continue
                    if not cur:
                        cur = txt
                    elif cur[-1] in "。！？；：”’」』" and len(txt) > 0 and (len(cur) > 85 or ln.get("bbox", [0])[0] > 76):
                        blocks.append({"type": "p", "text": cur})
                        cur = txt
                    else:
                        cur = join_lines(cur, txt)
        if cur:
            blocks.append({"type": "p", "text": cur})
        ch_chars = sum(len(b["text"]) for b in blocks)
        if ch_chars >= 40:
            chapters.append({"title": ch_title[:80], "blocks": blocks, "char_count": ch_chars})

    doc.close()
    total_out = sum(c["char_count"] for c in chapters)
    return chapters, (total_out / max(1, raw_chars))


def parse_txt(path: Path) -> List[Dict[str, Any]]:
    raw_bytes = path.read_bytes()
    text = ""
    for enc in ("utf-8-sig", "utf-8", "gb18030", "big5"):
        try:
            text = raw_bytes.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if not text:
        text = raw_bytes.decode("utf-8", errors="ignore")

    lines = text.splitlines()
    chapters: List[Dict[str, Any]] = []
    cur_title = "正文"
    cur_blocks: List[Dict[str, Any]] = []

    def flush_ch() -> None:
        nonlocal cur_blocks
        ch_chars = sum(len(b["text"]) for b in cur_blocks)
        if ch_chars >= 40:
            chapters.append({"title": cur_title[:80], "blocks": cur_blocks, "char_count": ch_chars})
        cur_blocks = []

    for raw_ln in lines:
        s = raw_ln.strip()
        if not s:
            continue
        if len(s) <= 44 and TXT_HEADING_RE.match(s):
            flush_ch()
            cur_title = s
        else:
            cur_blocks.append({"type": "p", "text": s})
    flush_ch()

    # Fallback chunking if TXT had no headings
    if len(chapters) <= 1 and chapters and chapters[0]["char_count"] > 18000:
        big = chapters[0]["blocks"]
        chapters = []
        chunk: List[Dict[str, Any]] = []
        cc = 0
        for b in big:
            chunk.append(b)
            cc += len(b["text"])
            if cc >= 12000:
                chapters.append({"title": f"第 {len(chapters) + 1} 部分", "blocks": chunk, "char_count": cc})
                chunk = []
                cc = 0
        if chunk:
            chapters.append({"title": f"第 {len(chapters) + 1} 部分", "blocks": chunk, "char_count": cc})
    return chapters


def split_oversized_chapters(chapters: List[Dict[str, Any]], max_chars: int = 120000) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for ch in chapters:
        if ch["char_count"] <= max_chars:
            out.append(ch)
            continue
        part = 1
        buf: List[Dict[str, Any]] = []
        cc = 0
        for b in ch["blocks"]:
            buf.append(b)
            cc += len(b["text"])
            if cc >= max_chars * 0.7:
                out.append({"title": f"{ch['title']}（{part}）", "blocks": buf, "char_count": cc})
                part += 1
                buf = []
                cc = 0
        if buf:
            out.append({"title": f"{ch['title']}（{part}）", "blocks": buf, "char_count": cc})
    return out


def match_spec(fname: str) -> Optional[str]:
    low = fname.lower()
    # Check longer match keywords first so e.g. 战胜华尔街_彼得林奇 matches beating-the-street before one-up-on-wall-street
    candidates: List[Tuple[int, str]] = []
    for bid, spec in BOOK_SPECS.items():
        for k in spec["match"]:
            if k.lower() in low:
                candidates.append((len(k), bid))
    if not candidates:
        return None
    candidates.sort(key=lambda x: -x[0])
    # Prefer exact non-author title keyword if beating-the-street etc.
    for bid in ("beating-the-street", "black-swan", "fooled-by-randomness", "skin-in-the-game", "antifragile"):
        if any(k.lower() in low for k in BOOK_SPECS[bid]["match"][:1]):
            return bid
    return candidates[0][1]


def extract_hd_cover(fpath: Path, bid: str) -> Optional[str]:
    """Extract & quality-gate embedded HD cover (width>=350, height>=450, portrait 0.55<=w/h<=0.85)."""
    COVERS_DIR.mkdir(parents=True, exist_ok=True)
    ext = fpath.suffix.lower()
    img: Optional[Image.Image] = None
    try:
        if ext == ".epub":
            with zipfile.ZipFile(str(fpath), "r") as zf:
                names = set(zf.namelist())
                opf_path = next((n for n in names if n.endswith(".opf")), None)
                cpath = None
                if opf_path:
                    raw_opf = zf.read(opf_path).decode("utf-8-sig", errors="ignore").lstrip("\ufeff \t\r\n")
                    root = ET.fromstring(raw_opf)
                    opf_dir = posixpath.dirname(opf_path)
                    cover_id = None
                    items: Dict[str, Tuple[str, str, str]] = {}
                    for el in root.iter():
                        lt = _local_tag(el.tag)
                        if lt == "meta" and el.attrib.get("name") == "cover":
                            cover_id = el.attrib.get("content")
                        elif lt == "item":
                            iid = el.attrib.get("id", "")
                            href = el.attrib.get("href", "")
                            mt = el.attrib.get("media-type", "")
                            pr = el.attrib.get("properties", "")
                            full = posixpath.normpath(posixpath.join(opf_dir, href)) if opf_dir else href
                            items[iid] = (full, mt, pr)
                            if "cover-image" in pr.split():
                                cover_id = iid
                    if cover_id and cover_id in items:
                        cpath = items[cover_id][0]
                    else:
                        for iid, (fp, mt, _) in items.items():
                            if mt.startswith("image/") and ("cover" in iid.lower() or "cover" in fp.lower()):
                                cpath = fp
                                break
                if not cpath or cpath not in names:
                    cands = [n for n in names if n.lower().endswith((".jpg", ".jpeg", ".png", ".webp")) and "cover" in n.lower()]
                    if cands:
                        cpath = sorted(cands)[0]
                if cpath and cpath in names:
                    img = Image.open(io.BytesIO(zf.read(cpath)))
        elif ext == ".pdf":
            doc = fitz.open(str(fpath))
            if len(doc) > 0:
                pix = doc[0].get_pixmap(dpi=150)
                img = Image.open(io.BytesIO(pix.tobytes("png")))
            doc.close()
    except Exception:
        return None

    if img is None:
        return None
    w, h = img.size
    ratio = w / max(1, h)
    if w < 350 or h < 450 or not (0.55 <= ratio <= 0.85):
        print(f"  [COVER REJECTED] {bid}: {w}x{h} (ratio={ratio:.2f}) -> minimal hardcover fallback")
        return None
    img = img.convert("RGB")
    if w > 480:
        nh = int(round(h * (480 / w)))
        img = img.resize((480, nh), Image.Resampling.LANCZOS)
    out_p = COVERS_DIR / f"{bid}.jpg"
    img.save(str(out_p), format="JPEG", quality=84, optimize=True, progressive=True)
    return f"/data/study/covers/{bid}.jpg"


def main() -> None:
    if not IMPORT_DIR.exists():
        raise SystemExit(f"Missing import dir: {IMPORT_DIR}")

    BOOKS_DIR.mkdir(parents=True, exist_ok=True)
    # Collect best file per book_id (prefer epub > txt > pdf)
    prio = {".epub": 1, ".txt": 2, ".pdf": 3}
    chosen: Dict[str, Path] = {}
    for f in sorted(IMPORT_DIR.iterdir()):
        if not f.is_file() or f.suffix.lower() not in prio:
            continue
        bid = match_spec(f.name)
        if not bid:
            print(f"[SKIP UNMATCHED] {f.name}")
            continue
        if bid not in chosen or prio[f.suffix.lower()] < prio[chosen[bid].suffix.lower()]:
            chosen[bid] = f

    catalog_books: List[Dict[str, Any]] = []
    total_chars = 0
    total_chapters = 0
    max_file_bytes = 0

    for bid, spec in sorted(BOOK_SPECS.items(), key=lambda kv: kv[1]["rank"]):
        if bid not in chosen:
            print(f"[MISSING] {bid} ({spec['title']})")
            continue
        fpath = chosen[bid]
        ext = fpath.suffix.lower()
        if ext == ".epub":
            chapters = parse_epub(fpath)
        elif ext == ".txt":
            chapters = parse_txt(fpath)
        elif ext == ".pdf":
            chapters, ret = parse_pdf(fpath)
            if not chapters:
                print(f"[SCANNED PDF — NEEDS TEXT ALT] {bid}: {fpath.name}")
                continue
            print(f"  PDF retention for {bid}: {ret * 100:.1f}%")
        else:
            continue

        chapters = split_oversized_chapters(chapters)
        if not chapters:
            print(f"[EMPTY PARSE] {bid}: {fpath.name}")
            continue

        book_dir = BOOKS_DIR / bid
        ch_dir = book_dir / "chapters"
        ch_dir.mkdir(parents=True, exist_ok=True)
        for old in ch_dir.glob("*.json"):
            old.unlink()

        toc_entries: List[Dict[str, Any]] = []
        book_chars = 0
        for idx, ch in enumerate(chapters, start=1):
            cid = f"ch-{idx:03d}"
            prev_id = f"ch-{idx - 1:03d}" if idx > 1 else None
            next_id = f"ch-{idx + 1:03d}" if idx < len(chapters) else None
            payload = {
                "book_id": bid,
                "book_title": spec["title"],
                "author": spec["author"],
                "id": cid,
                "num": idx,
                "title": ch["title"],
                "char_count": ch["char_count"],
                "read_min": max(1, round(ch["char_count"] / 480)),
                "prev_id": prev_id,
                "next_id": next_id,
                "blocks": ch["blocks"],
            }
            out_p = ch_dir / f"{cid}.json"
            raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
            out_p.write_text(raw, encoding="utf-8")
            max_file_bytes = max(max_file_bytes, out_p.stat().st_size)

            book_chars += ch["char_count"]
            toc_entries.append({
                "id": cid,
                "num": idx,
                "title": ch["title"],
                "char_count": ch["char_count"],
                "read_min": payload["read_min"],
            })

        (book_dir / "toc.json").write_text(
            json.dumps({"book_id": bid, "title": spec["title"], "chapters": toc_entries}, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        cover_url = extract_hd_cover(fpath, bid)
        total_chars += book_chars
        total_chapters += len(chapters)
        catalog_books.append({
            "id": bid,
            "title": spec["title"],
            "subtitle": spec["subtitle"],
            "author": spec["author"],
            "category": spec["category"],
            "category_label": spec["category_label"],
            "featured": spec["featured"],
            "rank": spec["rank"],
            "cover_bg": spec["cover_bg"],
            "cover_accent": spec["cover_accent"],
            "cover_url": cover_url,
            "tagline": spec["tagline"],
            "source_format": ext.lstrip(".").upper(),
            "chapter_count": len(chapters),
            "char_count": book_chars,
            "external_route": None,
        })
        print(f"[OK] {bid} 《{spec['title']}》 ({ext}): {len(chapters)} ch, {book_chars:,} chars, cover={'HD' if cover_url else 'fallback'}")

    # Add linked entry for existing unabridged 10-volume 《巴菲特全集》
    buffett_manifest_p = OUT_DIR.parent / "buffett" / "manifest.json"
    if buffett_manifest_p.exists():
        bm = json.loads(buffett_manifest_p.read_text(encoding="utf-8"))
        catalog_books.append({
            "id": "buffett-complete-10v",
            "title": "巴菲特全集·十卷本",
            "subtitle": "1951–2023 合夥信、股東信、股東大會全錄",
            "author": "沃伦·巴菲特 / 查理·芒格",
            "category": "buffett_munger",
            "category_label": "巴菲特与芒格",
            "featured": False,
            "rank": 6,
            "cover_bg": "#15171C",
            "cover_accent": "#C7A072",
            "tagline": "独立十卷精装书房：4,498 页原书全文直连阅读。",
            "source_format": "10 VOLS",
            "chapter_count": bm.get("total_chapters", 180),
            "char_count": bm.get("total_chars", 4765551),
            "external_route": "/buffett",
        })
        total_chapters += bm.get("total_chapters", 180)
        total_chars += bm.get("total_chars", 4765551)

    catalog = {
        "title": "书房",
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "total_books": len(catalog_books),
        "total_chapters": total_chapters,
        "total_chars": total_chars,
        "categories": [
            {"id": "all", "label": "全部"},
            {"id": "value_core", "label": "价值投资核心"},
            {"id": "buffett_munger", "label": "巴菲特与芒格"},
            {"id": "china_modern", "label": "中国与现代化"},
            {"id": "cycle_risk", "label": "周期与风险"},
            {"id": "trading_macro", "label": "交易与宏观"},
            {"id": "mind_philosophy", "label": "思维与人文"},
        ],
        "books": catalog_books,
    }
    (OUT_DIR / "catalog.json").write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    total_bytes = sum(p.stat().st_size for p in OUT_DIR.rglob("*.json"))
    print("\n=== STUDY LIBRARY BUILD COMPLETE ===")
    print(f"Books:          {len(catalog_books)}")
    print(f"Total chapters: {total_chapters}")
    print(f"Total chars:    {total_chars:,}")
    print(f"Study JSON size:{total_bytes / 1024 / 1024:.2f} MB")
    print(f"Max single file:{max_file_bytes / 1024:.1f} KB")


if __name__ == "__main__":
    main()
