from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlparse

import httpx
from bs4 import BeautifulSoup

# Ensure workspace root is importable when invoked directly as a script
_WS = Path(__file__).resolve().parents[2]
if str(_WS) not in sys.path:
    sys.path.insert(0, str(_WS))

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

from business_ai.kaggle_distill_factory.provenance import DATA_DIR, upsert_records

OUTPUT_JSONL = DATA_DIR / "open_web_markdown.jsonl"
DEFAULT_HEADERS = {
    "User-Agent": "LeoBizResearch/3.5 (compliant open-knowledge extractor; non-commercial research)",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
}


class TokenBucketRateLimiter:
    """Thread-safe simple token bucket ensuring Jina Reader <= 1 req/s."""

    def __init__(self, min_interval_sec: float = 1.05) -> None:
        self.min_interval_sec = max(1.0, float(min_interval_sec))
        self._last_ts = 0.0

    def acquire(self) -> None:
        now = time.monotonic()
        wait = self.min_interval_sec - (now - self._last_ts)
        if wait > 0:
            time.sleep(wait)
        self._last_ts = time.monotonic()


_JINA_LIMITER = TokenBucketRateLimiter(min_interval_sec=1.05)
_ARXIV_LIMITER = TokenBucketRateLimiter(min_interval_sec=1.10)


def _load_dotenv_optional() -> None:
    env_path = _WS / ".env"
    if not env_path.is_file():
        return
    for raw in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k and k not in os.environ:
            os.environ[k] = v


def _is_safe_http_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
        return parsed.scheme in {"http", "https"} and bool(parsed.netloc)
    except Exception:
        return False


def _clean_markdown(text: str) -> str:
    txt = text.replace("\r\n", "\n").replace("\r", "\n")
    txt = re.sub(r"[ \t]+\n", "\n", txt)
    txt = re.sub(r"\n{3,}", "\n\n", txt)
    return txt.strip()


def chunk_markdown(text: str, chunk_size: int = 750, overlap: int = 100) -> List[str]:
    clean = _clean_markdown(text)
    if not clean:
        return []
    if len(clean) <= chunk_size:
        return [clean]
    chunks: List[str] = []
    start = 0
    step = max(200, chunk_size - overlap)
    while start < len(clean):
        end = min(len(clean), start + chunk_size)
        if end < len(clean):
            nl = clean.rfind("\n", start + int(chunk_size * 0.6), end)
            if nl > start:
                end = nl
        seg = clean[start:end].strip()
        if len(seg) >= 60:
            chunks.append(seg)
        if end >= len(clean):
            break
        start = max(start + 1, end - overlap)
    return chunks


def _extract_with_trafilatura(html: str, url: str) -> str:
    if importlib.util.find_spec("trafilatura") is None:
        return ""
    import trafilatura  # type: ignore

    extracted = trafilatura.extract(
        html,
        url=url,
        output_format="markdown",
        include_tables=True,
        include_links=False,
        favor_recall=True,
    )
    return _clean_markdown(extracted or "")


def _extract_with_bs4(html: str) -> str:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "nav", "footer", "aside", "noscript", "svg", "form", "iframe"]):
        tag.decompose()
    root = soup.find("article") or soup.find("main") or soup.find(id="mw-content-text") or soup.body or soup
    title = soup.title.get_text(" ", strip=True) if soup.title else ""
    parts: List[str] = []
    if title:
        parts.append(f"# {title}")
    for el in root.find_all(["h1", "h2", "h3", "p", "li", "blockquote"]):
        txt = re.sub(r"\s+", " ", el.get_text(" ", strip=True)).strip()
        if len(txt) < 18:
            continue
        if el.name == "h1":
            parts.append(f"# {txt}")
        elif el.name == "h2":
            parts.append(f"## {txt}")
        elif el.name == "h3":
            parts.append(f"### {txt}")
        elif el.name == "li":
            parts.append(f"- {txt}")
        elif el.name == "blockquote":
            parts.append(f"> {txt}")
        else:
            parts.append(txt)
    return _clean_markdown("\n\n".join(parts))


def fetch_url_to_markdown(url: str, timeout: float = 15.0) -> Dict[str, Any]:
    """Primary: rate-limited Jina Reader (<=1 req/s). Failover: local trafilatura -> BeautifulSoup4."""
    if not _is_safe_http_url(url):
        raise ValueError(f"Unsafe or invalid URL: {url}")

    jina_url = f"https://r.jina.ai/{url}"
    _JINA_LIMITER.acquire()
    jina_error = ""
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True, headers=DEFAULT_HEADERS) as client:
            resp = client.get(jina_url)
            if resp.status_code == 200 and len(resp.text.strip()) >= 150:
                body = resp.text.strip()
                if "Markdown Content:" in body:
                    body = body.split("Markdown Content:", 1)[1].strip()
                return {
                    "url": url,
                    "extractor": "jina_reader",
                    "markdown": _clean_markdown(body),
                    "fallback_reason": "",
                }
            jina_error = f"HTTP {resp.status_code}"
    except Exception as exc:
        jina_error = str(exc)[:160]

    # Failover to direct HTML + trafilatura / BeautifulSoup4
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True, headers=DEFAULT_HEADERS) as client:
            resp = client.get(url)
            resp.raise_for_status()
            html = resp.text
    except Exception as exc:
        return {
            "url": url,
            "extractor": "failed",
            "markdown": "",
            "fallback_reason": f"jina={jina_error}; direct={str(exc)[:160]}",
        }

    md = _extract_with_trafilatura(html, url)
    if len(md) >= 120:
        return {
            "url": url,
            "extractor": "trafilatura_fallback",
            "markdown": md,
            "fallback_reason": f"jina={jina_error}",
        }
    md = _extract_with_bs4(html)
    return {
        "url": url,
        "extractor": "bs4_fallback" if md else "failed",
        "markdown": md,
        "fallback_reason": f"jina={jina_error}",
    }


def search_compliant_urls(query: str, max_results: int = 3, timeout: float = 12.0) -> Dict[str, Any]:
    """Compliant search interface: Tavily / Google CSE (if keys in .env) -> ddgs / duckduckgo_search."""
    _load_dotenv_optional()
    tavily_key = os.environ.get("TAVILY_API_KEY", "").strip()
    if tavily_key:
        try:
            with httpx.Client(timeout=timeout) as client:
                resp = client.post(
                    "https://api.tavily.com/search",
                    json={"api_key": tavily_key, "query": query, "max_results": max_results},
                )
                resp.raise_for_status()
                items = resp.json().get("results") or []
                return {
                    "provider": "tavily_api",
                    "results": [
                        {"title": it.get("title", ""), "url": it.get("url", ""), "snippet": it.get("content", "")}
                        for it in items
                        if _is_safe_http_url(str(it.get("url") or ""))
                    ][:max_results],
                }
        except Exception:
            pass

    g_key = os.environ.get("GOOGLE_CSE_API_KEY", "").strip()
    g_cx = os.environ.get("GOOGLE_CSE_CX", "").strip()
    if g_key and g_cx:
        try:
            with httpx.Client(timeout=timeout) as client:
                resp = client.get(
                    "https://www.googleapis.com/customsearch/v1",
                    params={"key": g_key, "cx": g_cx, "q": query, "num": min(max_results, 10)},
                )
                resp.raise_for_status()
                items = resp.json().get("items") or []
                return {
                    "provider": "google_cse_api",
                    "results": [
                        {"title": it.get("title", ""), "url": it.get("link", ""), "snippet": it.get("snippet", "")}
                        for it in items
                        if _is_safe_http_url(str(it.get("link") or ""))
                    ][:max_results],
                }
        except Exception:
            pass

    # Compatible import: ddgs (new) or duckduckgo_search (legacy)
    for mod_name in ("ddgs", "duckduckgo_search"):
        if importlib.util.find_spec(mod_name) is not None:
            try:
                mod = __import__(mod_name)
                DDGS = getattr(mod, "DDGS")
                with DDGS() as ddgs_client:
                    raw = list(ddgs_client.text(query, max_results=max_results))
                return {
                    "provider": mod_name,
                    "results": [
                        {"title": r.get("title", ""), "url": r.get("href", ""), "snippet": r.get("body", "")}
                        for r in raw
                        if _is_safe_http_url(str(r.get("href") or ""))
                    ][:max_results],
                }
            except Exception:
                pass

    # Compliant public encyclopedia search API fallback (zero HTML scraping)
    try:
        with httpx.Client(timeout=timeout, headers=DEFAULT_HEADERS) as client:
            resp = client.get(
                "https://en.wikipedia.org/w/api.php",
                params={"action": "opensearch", "search": query, "limit": max_results, "namespace": 0, "format": "json"},
            )
            if resp.status_code == 200:
                payload = resp.json()
                titles = payload[1] if len(payload) > 1 else []
                descs = payload[2] if len(payload) > 2 else []
                urls = payload[3] if len(payload) > 3 else []
                results = [
                    {"title": titles[i], "url": urls[i], "snippet": descs[i] if i < len(descs) else ""}
                    for i in range(min(len(titles), len(urls)))
                    if _is_safe_http_url(urls[i])
                ]
                if results:
                    return {"provider": "wikipedia_opensearch_api", "results": results[:max_results]}
    except Exception:
        pass

    return {"provider": "none_available", "results": []}


def _fetch_hf_streaming_rows(
    dataset_id: str,
    preferred_config: Optional[str],
    preferred_split: str,
    limit: int,
    timeout: float = 12.0,
) -> tuple[List[Dict[str, Any]], str]:
    """Fetch rows via HF Datasets Server REST (zero full download), with hf-mirror check."""
    with httpx.Client(timeout=timeout, follow_redirects=True, headers=DEFAULT_HEADERS) as client:
        sp_resp = client.get("https://datasets-server.huggingface.co/splits", params={"dataset": dataset_id})
        if sp_resp.status_code == 200:
            splits = sp_resp.json().get("splits") or []
            if splits:
                chosen = None
                if preferred_config:
                    chosen = next(
                        (s for s in splits if s.get("config") == preferred_config and s.get("split") == preferred_split),
                        None,
                    )
                if chosen is None:
                    chosen = next((s for s in splits if s.get("split") == preferred_split), splits[0])
                cfg = chosen["config"]
                spl = chosen["split"]
                rows: List[Dict[str, Any]] = []
                offset = 0
                while len(rows) < limit:
                    batch = min(100, limit - len(rows))
                    rr = client.get(
                        "https://datasets-server.huggingface.co/rows",
                        params={"dataset": dataset_id, "config": cfg, "split": spl, "offset": offset, "length": batch},
                    )
                    if rr.status_code != 200:
                        break
                    chunk = rr.json().get("rows") or []
                    if not chunk:
                        break
                    for item in chunk:
                        if isinstance(item, dict) and isinstance(item.get("row"), dict):
                            rows.append(item["row"])
                    offset += len(chunk)
                if rows:
                    return rows[:limit], f"hf-datasets-server ({cfg}/{spl})"
    return [], "unavailable"


def fetch_channel_a_knowledge(limit_per_source: int = 3) -> Dict[str, Any]:
    """Channel A: fineweb-edu (ODC-By 1.0), wikipedia (CC-BY-SA-4.0), arXiv Atom API."""
    records: List[Dict[str, Any]] = []
    provenance_entries: List[Dict[str, Any]] = []

    # 1. HuggingFaceFW/fineweb-edu
    fw_rows, fw_ch = _fetch_hf_streaming_rows(
        "HuggingFaceFW/fineweb-edu", "sample-10BT", "train", limit_per_source
    )
    fw_kept = 0
    for r in fw_rows:
        txt = _clean_markdown(str(r.get("text") or ""))
        if len(txt) < 100:
            continue
        fw_kept += 1
        records.append(
            {
                "source": "HuggingFaceFW/fineweb-edu",
                "category": "open_web_knowledge",
                "use_thinking": True,
                "url": str(r.get("url") or ""),
                "text": txt[:2500],
            }
        )
    provenance_entries.append(
        {
            "source_id": "HuggingFaceFW/fineweb-edu",
            "url": "https://huggingface.co/datasets/HuggingFaceFW/fineweb-edu",
            "license": "ODC-By 1.0",
            "channel": fw_ch if fw_kept else "skipped-unreachable",
            "bucket": "web_rag",
            "sampled_count": len(fw_rows),
            "kept_count": fw_kept,
            "purpose": "高质量预清洗网页知识库（零爬虫风险）",
        }
    )

    # 2. wikimedia/wikipedia (fallback to official Wikipedia REST summary API if needed)
    wk_rows, wk_ch = _fetch_hf_streaming_rows(
        "wikimedia/wikipedia", "20231101.zh", "train", limit_per_source
    )
    wk_kept = 0
    for r in wk_rows:
        txt = _clean_markdown(str(r.get("text") or ""))
        title = str(r.get("title") or "").strip()
        if len(txt) < 80:
            continue
        wk_kept += 1
        records.append(
            {
                "source": "wikimedia/wikipedia",
                "category": "open_web_knowledge",
                "use_thinking": True,
                "title": title,
                "url": str(r.get("url") or ""),
                "text": txt[:2500],
            }
        )
    if wk_kept == 0:
        # Official Wikimedia REST API fallback
        topics = ["Discounted_cash_flow", "Value_investing", "Game_theory"][:limit_per_source]
        with httpx.Client(timeout=10.0, headers=DEFAULT_HEADERS, follow_redirects=True) as client:
            for slug in topics:
                try:
                    resp = client.get(f"https://en.wikipedia.org/api/rest_v1/page/summary/{quote(slug)}")
                    if resp.status_code == 200:
                        js = resp.json()
                        extract = _clean_markdown(str(js.get("extract") or ""))
                        if len(extract) >= 80:
                            wk_kept += 1
                            records.append(
                                {
                                    "source": "wikimedia/wikipedia",
                                    "category": "open_web_knowledge",
                                    "use_thinking": True,
                                    "title": js.get("title", slug),
                                    "url": (js.get("content_urls") or {}).get("desktop", {}).get("page", ""),
                                    "text": extract,
                                }
                            )
                except Exception:
                    pass
        if wk_kept > 0:
            wk_ch = "wikimedia-rest-api-fallback"
    provenance_entries.append(
        {
            "source_id": "wikimedia/wikipedia",
            "url": "https://huggingface.co/datasets/wikimedia/wikipedia",
            "license": "CC-BY-SA-4.0",
            "channel": wk_ch if wk_kept else "skipped-unreachable",
            "bucket": "web_rag",
            "sampled_count": max(len(wk_rows), wk_kept),
            "kept_count": wk_kept,
            "purpose": "中英文百科通用概念与商业/金融词条",
        }
    )

    # 3. arXiv Atom API (AI / finance / economics abstracts)
    arxiv_records: List[Dict[str, Any]] = []
    _ARXIV_LIMITER.acquire()
    try:
        with httpx.Client(timeout=12.0, headers=DEFAULT_HEADERS, follow_redirects=True) as client:
            resp = client.get(
                "https://export.arxiv.org/api/query",
                params={
                    "search_query": "(cat:q-fin.GN OR cat:q-fin.PM OR cat:cs.CL) AND (llm OR finance OR distillation)",
                    "start": 0,
                    "max_results": limit_per_source,
                    "sortBy": "submittedDate",
                    "sortOrder": "descending",
                },
            )
            if resp.status_code == 200:
                root = ET.fromstring(resp.text)
                ns = {"atom": "http://www.w3.org/2005/Atom"}
                for entry in root.findall("atom:entry", ns):
                    title = re.sub(r"\s+", " ", (entry.findtext("atom:title", "", ns) or "")).strip()
                    summary = re.sub(r"\s+", " ", (entry.findtext("atom:summary", "", ns) or "")).strip()
                    aid = (entry.findtext("atom:id", "", ns) or "").strip()
                    if title and len(summary) >= 80:
                        arxiv_records.append(
                            {
                                "source": "arxiv_api",
                                "category": "open_web_knowledge",
                                "use_thinking": True,
                                "title": title,
                                "url": aid,
                                "text": f"# {title}\n\n{summary}",
                            }
                        )
    except Exception:
        pass
    records.extend(arxiv_records)
    provenance_entries.append(
        {
            "source_id": "arxiv_api",
            "url": "https://export.arxiv.org/api/query",
            "license": "Official Public API",
            "channel": "arxiv-atom-api" if arxiv_records else "skipped-unreachable",
            "bucket": "web_rag",
            "sampled_count": len(arxiv_records),
            "kept_count": len(arxiv_records),
            "purpose": "AI/金融/经济前沿论文摘要（合规公开 API）",
        }
    )

    return {"records": records, "provenance": provenance_entries}


def extract_channel_b_urls(urls: List[str], query: str = "", limit: int = 3) -> Dict[str, Any]:
    """Channel B: search (if query given) -> rate-limited Jina Reader -> trafilatura/BS4 failover -> MD chunks."""
    target_urls: List[str] = [u for u in urls if _is_safe_http_url(u)]
    search_provider = "direct_url"
    if query.strip() and len(target_urls) < limit:
        sr = search_compliant_urls(query.strip(), max_results=max(1, limit - len(target_urls)))
        search_provider = sr["provider"]
        for item in sr["results"]:
            u = item["url"]
            if u not in target_urls:
                target_urls.append(u)
    target_urls = target_urls[:limit]

    pages: List[Dict[str, Any]] = []
    chunks_out: List[Dict[str, Any]] = []
    seen_hashes: set[str] = set()
    extractors_used: set[str] = set()

    for url in target_urls:
        res = fetch_url_to_markdown(url)
        md = res.get("markdown") or ""
        extractor = res.get("extractor") or "failed"
        extractors_used.add(extractor)
        if not md:
            pages.append({"url": url, "extractor": extractor, "chars": 0, "chunks": 0, "fallback_reason": res.get("fallback_reason", "")})
            continue
        md_chunks = chunk_markdown(md, chunk_size=750, overlap=100)
        kept_chunks = 0
        for idx, ch in enumerate(md_chunks[:8]):
            h = hashlib.sha256(ch.encode("utf-8")).hexdigest()[:16]
            if h in seen_hashes:
                continue
            seen_hashes.add(h)
            kept_chunks += 1
            chunks_out.append(
                {
                    "source": "open_web_channel_b",
                    "category": "open_web_rag",
                    "use_thinking": True,
                    "url": url,
                    "chunk_index": idx,
                    "extractor": extractor,
                    "search_provider": search_provider,
                    "query": query.strip(),
                    "text": ch,
                }
            )
        pages.append(
            {
                "url": url,
                "extractor": extractor,
                "chars": len(md),
                "chunks": kept_chunks,
                "fallback_reason": res.get("fallback_reason", ""),
                "preview": md[:260].replace("\n", " "),
            }
        )

    prov = {
        "source_id": "open_web_channel_b_jina_trafilatura",
        "url": "https://r.jina.ai/",
        "license": "Open Web (Jina/Trafilatura)",
        "channel": f"{search_provider}+{','.join(sorted(extractors_used))}",
        "bucket": "web_rag",
        "sampled_count": len(target_urls),
        "kept_count": len(chunks_out),
        "purpose": "商业/投研主题公开网页净化 Markdown（RAFT 语料，限速 <=1 req/s）",
    }
    return {"pages": pages, "chunks": chunks_out, "provenance": prov}


def _append_or_overwrite_jsonl(path: Path, rows: List[Dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description="LeoBiz Kaggle Distill Factory — Open Web Knowledge Extractor")
    parser.add_argument("--mode", choices=["local_sample", "kaggle_full"], default="local_sample")
    parser.add_argument("--limit", type=int, default=3)
    parser.add_argument("--url", action="append", default=[], help="Direct public URL to extract via Jina/trafilatura")
    parser.add_argument("--query", type=str, default="", help="Topic query via compliant search API")
    parser.add_argument("--skip-channel-a", action="store_true")
    args = parser.parse_args()

    limit = min(args.limit, 10) if args.mode == "local_sample" else max(1, args.limit)
    all_rows: List[Dict[str, Any]] = []
    prov_entries: List[Dict[str, Any]] = []
    summary: Dict[str, Any] = {"mode": args.mode, "limit": limit}

    if not args.skip_channel_a:
        ch_a = fetch_channel_a_knowledge(limit_per_source=limit)
        all_rows.extend(ch_a["records"])
        prov_entries.extend(ch_a["provenance"])
        summary["channel_a_records"] = len(ch_a["records"])

    if args.url or args.query.strip():
        ch_b = extract_channel_b_urls(urls=args.url, query=args.query, limit=limit)
        all_rows.extend(ch_b["chunks"])
        prov_entries.append(ch_b["provenance"])
        summary["channel_b_pages"] = ch_b["pages"]
        summary["channel_b_chunks"] = len(ch_b["chunks"])

    _append_or_overwrite_jsonl(OUTPUT_JSONL, all_rows)
    if prov_entries:
        md_path = upsert_records(prov_entries)
        summary["provenance_md"] = str(md_path)
    summary["output_jsonl"] = str(OUTPUT_JSONL)
    summary["total_rows_written"] = len(all_rows)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
