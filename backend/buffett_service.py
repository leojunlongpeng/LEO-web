from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.config import FRONTEND_DIR

DATA_DIR = FRONTEND_DIR / "data" / "buffett"
MANIFEST_PATH = DATA_DIR / "manifest.json"
CHAPTERS_DIR = DATA_DIR / "chapters"

_CH_ID_RE = re.compile(r"^v\d{2}-c\d{3}$")

# Traditional Chinese (HK/TW) -> Simplified Chinese normalization map
# Ensures seamless cross-book full-text search whether typing 護城河 or 护城河, 波克夏 or 伯克希尔!
_PHRASE_MAP = (
    ("波克夏", "伯克希尔"),
    ("巴菲特合夥", "巴菲特合伙"),
    ("通膨", "通胀"),
    ("通貨膨脹", "通货膨胀"),
    ("聯準會", "美联储"),
    ("華爾街", "华尔街"),
    ("亞馬遜", "亚马逊"),
    ("波音", "波音"),
    ("蓋可", "盖可"),
    ("喜詩糖果", "喜诗糖果"),
    ("可口可樂", "可口可乐"),
    ("高盛", "高盛"),
    ("美國運通", "美国运通"),
    ("比亞迪", "比亚迪"),
    ("微軟", "微软"),
    ("網飛", "网飞"),
    ("奈飛", "奈飞"),
)

# Explicit safe Traditional -> Simplified character dict for HK/TW financial reading
_EXTRA_TRAD_TO_SIMP = {
    "護": "护", "購": "购", "股": "股", "東": "东", "複": "复", "現": "现",
    "產": "产", "價": "价", "質": "质", "賬": "账", "書": "书", "關": "关",
    "閱": "阅", "歷": "历", "讀": "读", "寫": "写", "說": "说", "論": "论",
    "問": "问", "時": "时", "點": "点", "開": "开", "動": "动", "漲": "涨",
    "轉": "转", "長": "长", "這": "这", "與": "与", "從": "从", "實": "实",
    "對": "对", "無": "无", "會": "会", "計": "计", "業": "业", "險": "险",
    "槓": "杠", "桿": "杆", "併": "并", "專": "专", "機": "机", "經": "经",
    "費": "费", "總": "总", "額": "额", "虧": "亏", "證": "证", "幣": "币",
    "銀": "银", "資": "资", "債": "债", "權": "权", "稅": "税", "負": "负",
    "營": "营", "報": "报", "條": "条", "規": "规", "標": "标", "準": "准",
    "確": "确", "勝": "胜", "敗": "败", "錯": "错", "認": "认", "識": "识",
    "記": "记", "億": "亿", "萬": "万", "線": "线", "區": "区", "網": "网",
    "絡": "络", "連": "连", "續": "续", "節": "节", "譯": "译", "錄": "录",
    "廣": "广", "導": "导", "語": "语", "選": "选", "冊": "册", "頁": "页",
    "碼": "码", "籤": "签", "藏": "藏", "檢": "检", "類": "类", "體": "体",
    "號": "号", "間": "间", "紙": "纸", "蘋": "苹", "鐵": "铁", "鋼": "钢",
    "廠": "厂", "車": "车", "礦": "矿", "電": "电", "藥": "药", "醫": "医",
    "療": "疗", "創": "创", "軟": "软", "設": "设", "備": "备", "儲": "储",
    "雲": "云", "數": "数", "風": "风", "穩": "稳", "進": "进", "禦": "御",
    "離": "离", "買": "买", "賣": "卖", "贏": "赢", "輸": "输", "賺": "赚",
    "賠": "赔", "籌": "筹", "邊": "边", "際": "际", "斷": "断", "競": "竞",
    "優": "优", "勢": "势", "變": "变", "擴": "扩", "淨": "净", "潤": "润",
    "貼": "贴", "擔": "担", "憂": "忧", "恐": "恐", "懼": "惧", "貪": "贪",
    "樂": "乐", "觀": "观", "熱": "热", "靜": "静", "誠": "诚", "詐": "诈",
    "騙": "骗", "覺": "觉", "復": "复", "興": "兴", "傳": "传", "謝": "谢",
    "念": "念", "發": "发", "該": "该", "讓": "让", "誰": "谁", "麼": "么",
    "裡": "里", "講": "讲", "話": "话", "聲": "声", "響": "响", "應": "应",
    "夠": "够", "須": "须", "將": "将", "決": "决", "團": "团", "組": "组",
    "織": "织", "領": "领", "執": "执", "監": "监", "審": "审", "評": "评",
    "較": "较", "遠": "远", "來": "来", "內": "内", "後": "后", "終": "终",
    "暫": "暂", "製": "制", "銷": "销", "顧": "顾", "週": "周", "趨": "趋",
    "迴": "回", "歸": "归", "勞": "劳", "個": "个", "為": "为", "膨": "膨",
    "脹": "胀", "通貨": "通货", "壟": "垄", "夥": "伙", "華": "华", "爾": "尔",
    "聯": "联", "儲": "储", "亞": "亚", "馬": "马", "遜": "逊", "蓋": "盖",
    "詩": "诗", "糖": "糖", "國": "国", "運": "运", "比": "比", "迪": "迪",
    "微": "微", "奈": "奈", "飛": "飞", "城": "城", "河": "河", "額": "额",
}


def normalize_query(q: str) -> str:
    s = str(q or "").strip()
    for trad, simp in _PHRASE_MAP:
        s = s.replace(trad, simp)
    s = "".join(_EXTRA_TRAD_TO_SIMP.get(ch, ch) for ch in s)
    return s.lower()


_LOCK = threading.RLock()
_INDEX: Optional[Dict[str, Any]] = None
_MANIFEST_CACHE: Optional[Dict[str, Any]] = None


def get_manifest() -> Dict[str, Any]:
    global _MANIFEST_CACHE
    with _LOCK:
        if _MANIFEST_CACHE is None:
            if not MANIFEST_PATH.exists():
                return {"ok": False, "error": "書庫尚未建置"}
            _MANIFEST_CACHE = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        return _MANIFEST_CACHE


def get_chapter(ch_id: str) -> Optional[Dict[str, Any]]:
    cid = str(ch_id or "").strip()
    if not _CH_ID_RE.match(cid):
        return None
    p = CHAPTERS_DIR / f"{cid}.json"
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


def _ensure_index() -> Dict[str, Any]:
    global _INDEX
    with _LOCK:
        if _INDEX is not None:
            return _INDEX
        manifest = get_manifest()
        docs: List[Dict[str, Any]] = []
        t0 = time.perf_counter()
        for vol in manifest.get("volumes", []):
            for ch_meta in vol.get("chapters", []):
                ch = get_chapter(ch_meta["id"])
                if not ch:
                    continue
                blocks_lower: List[str] = []
                blocks_raw: List[str] = []
                for b in ch.get("blocks", []):
                    txt = (f"{b['speaker']}：{b['text']}" if b.get("type") == "qa" else b.get("text", ""))
                    blocks_raw.append(txt)
                    blocks_lower.append(txt.lower())
                docs.append({
                    "id": ch["id"],
                    "vol_id": ch["vol_id"],
                    "vol_num": ch["vol_num"],
                    "vol_title": ch["vol_title"],
                    "title": ch["title"],
                    "year": ch.get("year", ""),
                    "blocks_raw": blocks_raw,
                    "blocks_lower": blocks_lower,
                })
        _INDEX = {"docs": docs, "build_ms": round((time.perf_counter() - t0) * 1000, 1)}
        return _INDEX


def search_library(query: str, vol_id: str = "", limit: int = 60) -> Dict[str, Any]:
    raw_q = str(query or "").strip()
    if not raw_q:
        return {"ok": True, "query": "", "normalized_query": "", "total_matches": 0, "total_chapters_hit": 0, "results": []}

    t0 = time.perf_counter()
    norm_q = normalize_query(raw_q)
    terms = [t for t in norm_q.split() if t]
    if not terms:
        return {"ok": True, "query": raw_q, "normalized_query": "", "total_matches": 0, "total_chapters_hit": 0, "results": []}

    idx = _ensure_index()
    clean_vol = str(vol_id or "").strip().lower()
    cap = max(1, min(150, int(limit or 60)))

    total_matches = 0
    chapters_hit = 0
    results: List[Dict[str, Any]] = []

    for doc in idx["docs"]:
        if clean_vol and doc["vol_id"] != clean_vol:
            continue
        ch_hits = 0
        best_snippet: Optional[Dict[str, Any]] = None
        secondary_hits: List[Dict[str, Any]] = []

        for bidx, bl in enumerate(doc["blocks_lower"]):
            if all(term in bl for term in terms):
                primary = terms[0]
                pos = bl.find(primary)
                if pos < 0:
                    continue
                cnt = bl.count(primary)
                ch_hits += cnt
                raw_text = doc["blocks_raw"][bidx]
                s_start = max(0, pos - 38)
                s_end = min(len(raw_text), pos + len(primary) + 64)
                item = {
                    "ch_id": doc["id"],
                    "vol_id": doc["vol_id"],
                    "vol_num": doc["vol_num"],
                    "vol_title": doc["vol_title"],
                    "title": doc["title"],
                    "year": doc["year"],
                    "block_idx": bidx,
                    "snippet_before": ("…" if s_start > 0 else "") + raw_text[s_start:pos],
                    "snippet_match": raw_text[pos:pos + len(primary)],
                    "snippet_after": raw_text[pos + len(primary):s_end] + ("…" if s_end < len(raw_text) else ""),
                }
                if best_snippet is None:
                    best_snippet = item
                elif len(secondary_hits) < 1:
                    secondary_hits.append(item)

        if ch_hits > 0 and best_snippet is not None:
            chapters_hit += 1
            total_matches += ch_hits
            best_snippet["match_count_in_ch"] = ch_hits
            if len(results) < cap:
                results.append(best_snippet)

    # Sort most-relevant chapters first (higher match count in chapter)
    results.sort(key=lambda r: (-r["match_count_in_ch"], r["vol_num"], r["ch_id"]))
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)

    return {
        "ok": True,
        "query": raw_q,
        "normalized_query": norm_q,
        "elapsed_ms": elapsed_ms,
        "total_matches": total_matches,
        "total_chapters_hit": chapters_hit,
        "results": results[:cap],
    }
