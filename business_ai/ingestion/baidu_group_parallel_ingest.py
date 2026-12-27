#!/usr/bin/env python3
"""Priority + adaptive-concurrency ingestion for the Baidu group '书' finance library.

Features
  * S/A/C pre-grading: C-tier books are never downloaded.
  * Five-level priority queue (S small -> S 10-50MB -> A small -> A 10-50MB -> huge).
  * 3-4 concurrent downloads while parsing/appending is strictly single-threaded.
  * Adaptive backoff on HTTP 403/429/timeouts (effective concurrency drops 3 -> 2 -> 1).
  * Raw books are deleted immediately after parsing; temp dir is bounded (<300MB).
  * Every chunk carries the mandatory metadata header: 【书名 | 作者/分类 | 章节】.
  * State/output are resumable and idempotent.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import re
import shutil
import sys
import tempfile
import time
import zipfile
from collections import defaultdict, deque
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import unquote

import requests
from bs4 import BeautifulSoup
from charset_normalizer import from_bytes

_ROOT = Path(__file__).resolve().parents[2]
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))
_EXTRA_LIBS = Path("/tmp/leobiz_ebook_libs")
if _EXTRA_LIBS.is_dir() and str(_EXTRA_LIBS) not in sys.path:
    sys.path.insert(0, str(_EXTRA_LIBS))

from business_ai.ingestion.book_quality_grader import grade_book  # noqa: E402

DEFAULT_MANIFEST = Path("/tmp/leobiz_group_text_manifest.json")
DEFAULT_DLINKS = Path("/tmp/leobiz_baidu_ingest/dlinks_all.json")
DEFAULT_SESSION = Path("/tmp/leobiz_baidu_ingest/session.json")
DEFAULT_OUT = _ROOT / "business_ai" / "data" / "harvested" / "baidu_group_chunks.jsonl"
DEFAULT_STATE = _ROOT / "business_ai" / "data" / "harvested" / "baidu_group_ingest_state.json"
DEFAULT_TMP = Path("/tmp/leobiz_books_dl")
SMALL_CAP = 10_000_000
MID_CAP = 50_000_000
ALLOWED_EXT = {".epub", ".mobi", ".azw3", ".azw", ".txt"}

_PROMO = (
    "关注更新微信",
    "知享书会",
    "更多顶级价值资料",
    "罗老板投资笔记",
    "01资源网",
    "01zykk",
    "01zyku",
)
_HEADING_RE = re.compile(
    r"^(?:#{1,3}\s+.+|第[一二三四五六七八九十百千万零〇0-9]+[章节回篇部].{0,50}|Chapter\s+\d+.{0,60}|Part\s+\d+.{0,60})$",
    re.MULTILINE,
)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def log(msg: str) -> None:
    print(time.strftime("%H:%M:%S"), msg, flush=True)


# ---------------------------------------------------------------------------
# Text decoding / extraction
# ---------------------------------------------------------------------------

def _score_text(text: str) -> float:
    if not text:
        return -1e9
    cjk = len(re.findall(r"[\u4e00-\u9fff]", text))
    latin = len(re.findall(r"[A-Za-z]{2,}", text))
    repl = text.count("\ufffd")
    return cjk * 2.0 + latin * 0.3 - repl * 20.0


def decode_bytes_best(raw: bytes) -> str:
    if isinstance(raw, str):
        return raw
    candidates: List[str] = []
    for enc in ("utf-8-sig", "utf-8", "gb18030", "big5", "utf-16", "cp1252", "latin-1"):
        try:
            candidates.append(raw.decode(enc))
        except Exception:
            continue
    try:
        best = from_bytes(raw).best()
        if best is not None:
            candidates.append(str(best))
    except Exception:
        pass
    if not candidates:
        return raw.decode("utf-8", errors="ignore")
    return max(candidates, key=_score_text)


def html_bytes_to_text(raw: bytes | str) -> str:
    if isinstance(raw, bytes):
        raw = decode_bytes_best(raw)
    soup = BeautifulSoup(raw, "html.parser")
    for tag in soup(["script", "style", "nav", "noscript"]):
        tag.decompose()
    return soup.get_text("\n", strip=True)


def extract_epub(path: Path) -> str:
    import xml.etree.ElementTree as ET

    with zipfile.ZipFile(path, "r") as zf:
        names = set(zf.namelist())
        if "META-INF/zhangyue-expansion.xml" in names:
            raise RuntimeError("DRM-protected ZhangYue EPUB; no plaintext content available")
        ordered: List[str] = []
        if "META-INF/container.xml" in names:
            try:
                root = ET.fromstring(zf.read("META-INF/container.xml"))
                opf_path = None
                for el in root.iter():
                    if el.tag.endswith("rootfile") and el.attrib.get("full-path"):
                        opf_path = el.attrib["full-path"]
                        break
                if opf_path and opf_path in names:
                    opf = ET.fromstring(zf.read(opf_path))
                    base = opf_path.rsplit("/", 1)[0]
                    id_href: Dict[str, str] = {}
                    for el in opf.iter():
                        if el.tag.endswith("item") and el.attrib.get("id") and el.attrib.get("href"):
                            id_href[el.attrib["id"]] = el.attrib["href"]
                    for el in opf.iter():
                        if el.tag.endswith("itemref") and el.attrib.get("idref"):
                            href = id_href.get(el.attrib["idref"], "")
                            if href:
                                full = (f"{base}/{href}" if base else href).replace("//", "/")
                                if full in names:
                                    ordered.append(full)
            except Exception:
                ordered = []
        if not ordered:
            ordered = sorted(n for n in names if n.lower().endswith((".xhtml", ".html", ".htm")))
        parts = []
        for nm in ordered:
            try:
                txt = html_bytes_to_text(zf.read(nm))
            except Exception:
                continue
            if len(txt) >= 20:
                parts.append(txt)
        return "\n\n".join(parts)


def extract_pdf(path: Path) -> str:
    try:
        from pypdf import PdfReader  # type: ignore

        reader = PdfReader(str(path))
        return "\n\n".join((page.extract_text() or "") for page in reader.pages)
    except Exception:
        return ""


def extract_text_robust(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in {".txt", ".md"}:
        return decode_bytes_best(path.read_bytes())
    if ext == ".epub":
        return extract_epub(path)
    if ext in {".mobi", ".azw3", ".azw"}:
        import mobi  # type: ignore

        tmpdir, extracted = mobi.extract(str(path))
        try:
            p = Path(extracted)
            if p.suffix.lower() == ".epub":
                return extract_epub(p)
            if p.suffix.lower() in {".html", ".htm", ".xhtml"}:
                return html_bytes_to_text(p.read_bytes())
            if p.suffix.lower() == ".pdf":
                return extract_pdf(p)
            return decode_bytes_best(p.read_bytes())
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)
    if ext == ".pdf":
        return extract_pdf(path)
    raise ValueError(f"unsupported format: {ext}")


def clean_text(text: str) -> str:
    t = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    t = t.replace("\u00a0", " ").replace("\u3000", " ")
    t = t.replace("\ufffd\ufffd", "").replace("\ufffd", "")
    lines: List[str] = []
    for ln in t.split("\n"):
        s = ln.strip()
        if not s:
            if lines and lines[-1] != "":
                lines.append("")
            continue
        if any(p in s for p in _PROMO) and len(s) < 180:
            continue
        if re.fullmatch(r"[\d\s\-–—.·]+", s) and len(s) <= 8:
            continue
        lines.append(re.sub(r"[ \t]{2,}", " ", s))
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def split_chapters(text: str) -> List[Tuple[str, str]]:
    matches = list(_HEADING_RE.finditer(text))
    if not matches:
        return [("正文", text)]
    chapters: List[Tuple[str, str]] = []
    if matches[0].start() > 120:
        pre = text[: matches[0].start()].strip()
        if pre:
            chapters.append(("导言", pre))
    for i, m in enumerate(matches):
        title = m.group(0).strip().lstrip("#").strip()[:80] or "正文"
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        body = text[start:end].strip()
        if len(body) >= 80:
            chapters.append((title, body))
    return chapters or [("正文", text)]


def density_score(chunk: str) -> float:
    t = chunk.strip()
    if len(t) < 160:
        return -1.0
    if t.count("\ufffd") > max(2, len(t) * 0.01):
        return -1.0
    cjk = len(re.findall(r"[\u4e00-\u9fff]", t))
    latin = len(re.findall(r"[A-Za-z]{2,}", t))
    nums = len(re.findall(r"\d+(?:\.\d+)?%?", t))
    if cjk < 60 and latin < 50:
        return -1.0
    uniq = len(set(t)) / max(1, len(t))
    return cjk * 0.15 + latin * 0.05 + min(nums, 12) * 2.5 + uniq * 30.0 + min(len(t), 900) * 0.02


def is_readable_text(text: str) -> bool:
    """Reject DRM/binary garbage before chunking."""
    t = str(text or "").strip()
    if len(t) < 600:
        return False
    printable = sum(1 for c in t if c in "\n\r\t" or c.isprintable())
    if printable / max(1, len(t)) < 0.90:
        return False
    cjk = len(re.findall(r"[\u4e00-\u9fff]", t))
    latin_words = len(re.findall(r"[A-Za-z]{2,}", t))
    if cjk < 80 and latin_words < 80:
        return False
    good = len(
        re.findall(
            r"[\u4e00-\u9fffA-Za-z0-9\s.,;:!?，。；：！？、（）()《》“”‘’\"'%$€¥\-—…]",
            t,
        )
    )
    if good / max(1, len(t)) < 0.78:
        return False
    if cjk < 80:
        low = t.lower()
        stops = sum(low.count(w) for w in (" the ", " and ", " of ", " to ", " in ", " is ", " that "))
        if stops < 5:
            return False
    return True


def build_chunks(
    title: str,
    raw_text: str,
    quality_tier: str,
    category: str,
    author_or_category: str,
    max_chunks: int = 120,
    chunk_chars: int = 800,
    overlap: int = 120,
) -> List[Dict[str, Any]]:
    clean = clean_text(raw_text)
    if len(clean) < 600 or not is_readable_text(clean):
        return []
    chapters = split_chapters(clean)
    step = max(120, chunk_chars - overlap)
    per_chapter: List[Dict[str, Any]] = []
    for ci, (ch_title, ch_text) in enumerate(chapters):
        segs: List[Dict[str, Any]] = []
        for pos in range(0, len(ch_text), step):
            seg = ch_text[pos : pos + chunk_chars].strip()
            if len(seg) < 80:
                continue
            sc = density_score(seg)
            if sc < 0:
                continue
            segs.append({"text": seg, "density_score": round(sc, 2), "order": len(segs)})
            if len(segs) >= max_chunks * 3:
                break
        if segs:
            per_chapter.append({"chapter": ch_title, "idx": ci, "segs": segs})
    if not per_chapter:
        return []
    total_candidates = sum(len(c["segs"]) for c in per_chapter)
    quotas = {i: 0 for i in range(len(per_chapter))}
    if total_candidates <= max_chunks:
        for i, c in enumerate(per_chapter):
            quotas[i] = len(c["segs"])
    else:
        for i in range(len(per_chapter)):
            quotas[i] = 1
        remaining = max_chunks - len(per_chapter)
        while remaining > 0:
            progressed = False
            for i, c in enumerate(per_chapter):
                if remaining <= 0:
                    break
                if quotas[i] < len(c["segs"]):
                    quotas[i] += 1
                    remaining -= 1
                    progressed = True
            if not progressed:
                break
    selected: List[Dict[str, Any]] = []
    for i, c in enumerate(per_chapter):
        ranked = sorted(c["segs"], key=lambda x: x["density_score"], reverse=True)[: quotas[i]]
        ranked.sort(key=lambda x: x["order"])
        for seg in ranked:
            chapter = c["chapter"] or "正文"
            header = f"【{title} | {author_or_category} | {chapter}】"
            selected.append(
                {
                    "chunk_id": hashlib.sha1(f"{title}:{chapter}:{seg['order']}:{seg['text'][:80]}".encode("utf-8")).hexdigest()[:16],
                    "book_title": title,
                    "chapter": chapter,
                    "quality_tier": quality_tier,
                    "quality_category": category,
                    "author_or_category": author_or_category,
                    "metadata_header": header,
                    "context_header": header,
                    "text": f"{header}\n{seg['text']}",
                    "density_score": seg["density_score"],
                }
            )
    return selected


# ---------------------------------------------------------------------------
# Download + adaptive scheduling
# ---------------------------------------------------------------------------

class RateLimitError(RuntimeError):
    pass


@dataclass
class Job:
    fsid: str
    msg_id: str
    server_filename: str
    size: int
    dlink: str
    tier: str
    category: str
    author_or_category: str
    level: int
    max_chunks: int
    attempts: int = 0


def build_session(session_meta: Dict[str, Any]) -> requests.Session:
    s = requests.Session()
    s.headers.update(
        {
            "User-Agent": session_meta["user_agent"],
            "Referer": "https://pan.baidu.com/",
            "Origin": "https://pan.baidu.com",
            "Accept": "*/*",
        }
    )
    for ck in session_meta.get("cookies", []):
        s.cookies.set(ck["name"], ck["value"], domain=ck.get("domain", ""), path=ck.get("path", "/"))
    return s


def download_to_temp(session_meta: Dict[str, Any], job: Job, temp_dir: Path) -> Tuple[Path, int]:
    ext = Path(job.server_filename).suffix.lower() or ".bin"
    dest = temp_dir / f"{job.fsid}_{os.getpid()}_{int(time.time()*1000)}{ext}"
    s = build_session(session_meta)
    last_err: Optional[Exception] = None
    for attempt in range(1, 4):
        try:
            with s.get(job.dlink, stream=True, timeout=90) as r:
                if r.status_code in (403, 429):
                    raise RateLimitError(f"HTTP {r.status_code}")
                if r.status_code != 200:
                    raise RuntimeError(f"HTTP {r.status_code}")
                n = 0
                with dest.open("wb") as f:
                    for chunk in r.iter_content(1024 * 256):
                        if chunk:
                            f.write(chunk)
                            n += len(chunk)
            if n <= 0:
                raise RuntimeError("empty download")
            if job.size and abs(n - job.size) > max(4096, int(job.size * 0.01)):
                raise RuntimeError(f"size mismatch got={n} expected={job.size}")
            return dest, n
        except RateLimitError:
            dest.unlink(missing_ok=True)
            raise
        except Exception as exc:
            last_err = exc
            dest.unlink(missing_ok=True)
            time.sleep(1.5 * attempt)
    raise RuntimeError(f"download failed: {last_err}")


def load_json(path: Path, default: Any) -> Any:
    if path.is_file():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return default


def save_json_atomic(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def plan_jobs(
    manifest_path: Path,
    dlinks_path: Path,
    state: Dict[str, Any],
) -> Tuple[List[Job], Dict[str, Any]]:
    manifest = load_json(manifest_path, [])
    dlinks = load_json(dlinks_path, {})
    books_state = state.setdefault("books", {})
    jobs: List[Job] = []
    summary = {"manifest": len(manifest), "tiers_all": defaultdict(int), "skipped_c": 0, "no_dlink": 0, "already_ok": 0, "queued_by_level": defaultdict(int), "queued_bytes_by_level": defaultdict(int)}
    for item in manifest:
        fn = str(item.get("server_filename") or "")
        size = int(item.get("size") or 0)
        if fn.startswith("._") or size < 50_000 or Path(fn).suffix.lower() not in ALLOWED_EXT:
            continue
        grade = grade_book(fn, unquote(str(item.get("path") or "")))
        summary["tiers_all"][grade.tier] += 1
        fsid = str(item.get("fsid"))
        st = books_state.get(fsid, {})
        if st.get("status") == "ok":
            summary["already_ok"] += 1
            continue
        if st.get("status") == "error_final" or int(st.get("attempts", 0)) >= 2:
            continue
        if grade.tier == "C":
            summary["skipped_c"] += 1
            continue
        if fsid not in dlinks or not dlinks.get(fsid):
            summary["no_dlink"] += 1
            continue
        if grade.tier == "S" and size <= SMALL_CAP:
            level = 1
        elif grade.tier == "S" and size <= MID_CAP:
            level = 2
        elif grade.tier == "A" and size <= SMALL_CAP:
            level = 3
        elif grade.tier == "A" and size <= MID_CAP:
            level = 4
        else:
            level = 5
        prior_attempts = int(st.get("attempts", 0))
        if prior_attempts == 0 and st.get("status") in {"error", "error_final"}:
            prior_attempts = 1  # one improved-parser retry, then finalize
        job = Job(
            fsid=fsid,
            msg_id=str(item.get("msg_id") or ""),
            server_filename=fn,
            size=size,
            dlink=str(dlinks[fsid]),
            tier=grade.tier,
            category=grade.category,
            author_or_category=grade.author_or_category,
            level=level,
            max_chunks=200 if size > SMALL_CAP else 120,
            attempts=prior_attempts,
        )
        jobs.append(job)
        summary["queued_by_level"][level] += 1
        summary["queued_bytes_by_level"][level] += size
    summary["tiers_all"] = dict(summary["tiers_all"])
    summary["queued_by_level"] = dict(summary["queued_by_level"])
    summary["queued_bytes_by_level"] = dict(summary["queued_bytes_by_level"])
    jobs.sort(key=lambda j: (j.level, j.size, j.fsid))
    return jobs, summary


def run_level(
    level: int,
    jobs: List[Job],
    session_meta: Dict[str, Any],
    out_path: Path,
    state: Dict[str, Any],
    state_path: Path,
    temp_dir: Path,
    initial_workers: int,
    sleep_s: float = 0.35,
) -> Dict[str, int]:
    if not jobs:
        return {"ok": 0, "error": 0, "rate_limited": 0}
    log(f"LEVEL {level} START jobs={len(jobs)} initial_workers={initial_workers} bytes={sum(j.size for j in jobs)/1e6:.1f}MB")
    pending: deque[Job] = deque(jobs)
    inflight: Dict[Future, Job] = {}
    current_limit = initial_workers
    rate_hits = 0
    stats = {"ok": 0, "error": 0, "rate_limited": 0}
    books_state = state.setdefault("books", {})
    out_path.parent.mkdir(parents=True, exist_ok=True)
    temp_dir.mkdir(parents=True, exist_ok=True)

    with ThreadPoolExecutor(max_workers=initial_workers) as pool:
        while pending or inflight:
            while pending and len(inflight) < current_limit:
                job = pending.popleft()
                fut = pool.submit(download_to_temp, session_meta, job, temp_dir)
                inflight[fut] = job
            if not inflight:
                break
            done, _ = wait(list(inflight.keys()), return_when=FIRST_COMPLETED, timeout=1.0)
            if not done:
                continue
            for fut in done:
                job = inflight.pop(fut)
                try:
                    tmp_path, nbytes = fut.result()
                    rate_hits = 0
                except RateLimitError as exc:
                    stats["rate_limited"] += 1
                    rate_hits += 1
                    job.attempts += 1
                    if rate_hits >= 2:
                        current_limit = max(1, current_limit - 1)
                    backoff = min(60.0, 6.0 * rate_hits) + random.uniform(0.5, 4.0)
                    log(f"[RateLimit] {job.fsid} {exc}; concurrency->{current_limit}, sleep {backoff:.1f}s")
                    if job.attempts < 4:
                        pending.appendleft(job)
                    else:
                        books_state[job.fsid] = {
                            "status": "error_final",
                            "title": job.server_filename,
                            "attempts": job.attempts,
                            "error": str(exc)[:200],
                            "ts": now_iso(),
                        }
                        save_json_atomic(state_path, state)
                    time.sleep(backoff)
                    continue
                except Exception as exc:
                    stats["error"] += 1
                    job.attempts += 1
                    books_state[job.fsid] = {
                        "status": "error_final" if job.attempts >= 3 else "error",
                        "title": job.server_filename,
                        "attempts": job.attempts,
                        "error": str(exc)[:260],
                        "tier": job.tier,
                        "ts": now_iso(),
                    }
                    save_json_atomic(state_path, state)
                    log(f"[FastIngest][DL-ERR] L{level} {job.fsid} attempts={job.attempts} {job.server_filename[:58]} -> {exc}")
                    continue

                # Strictly single-threaded parsing & append
                try:
                    raw_text = extract_text_robust(tmp_path)
                    chunks = build_chunks(
                        job.server_filename,
                        raw_text,
                        job.tier,
                        job.category,
                        job.author_or_category,
                        max_chunks=job.max_chunks,
                    )
                    if not chunks:
                        # Handles near-empty/garbled content cleanly.
                        raise RuntimeError(f"no readable chunks after metadata filter (raw_chars={len(raw_text)})")
                    with out_path.open("a", encoding="utf-8") as f:
                        for ch in chunks:
                            ch["book_id"] = job.fsid
                            ch["source"] = "baidu_group_book"
                            ch["source_filename"] = job.server_filename
                            f.write(json.dumps(ch, ensure_ascii=False) + "\n")
                    books_state[job.fsid] = {
                        "status": "ok",
                        "title": job.server_filename,
                        "bytes": nbytes,
                        "raw_chars": len(raw_text),
                        "chunks": len(chunks),
                        "tier": job.tier,
                        "category": job.category,
                        "attempts": job.attempts + 1,
                        "ts": now_iso(),
                    }
                    stats["ok"] += 1
                    log(
                        f"[FastIngest][OK] L{level} {stats['ok']}/{len(jobs)} {job.fsid} "
                        f"{nbytes/1e6:.2f}MB chunks={len(chunks)} | {job.tier}|{job.category} | {job.server_filename[:58]}"
                    )
                    rate_hits = 0
                except Exception as exc:
                    stats["error"] += 1
                    job.attempts += 1
                    final = bool(job.attempts >= 2)
                    books_state[job.fsid] = {
                        "status": "error_final" if final else "error",
                        "title": job.server_filename,
                        "attempts": job.attempts,
                        "error": str(exc)[:300],
                        "tier": job.tier,
                        "ts": now_iso(),
                    }
                    log(f"[FastIngest][PARSE-ERR] L{level} {job.fsid} attempts={job.attempts} {job.server_filename[:58]} -> {exc}")
                finally:
                    tmp_path.unlink(missing_ok=True)
                    save_json_atomic(state_path, state)
                time.sleep(sleep_s)
    log(f"LEVEL {level} DONE {stats}")
    return stats


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    ap.add_argument("--dlinks", type=Path, default=DEFAULT_DLINKS)
    ap.add_argument("--session", type=Path, default=DEFAULT_SESSION)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--state", type=Path, default=DEFAULT_STATE)
    ap.add_argument("--temp-dir", type=Path, default=DEFAULT_TMP)
    ap.add_argument("--levels", type=str, default="1,2,3,4,5")
    ap.add_argument("--workers-small", type=int, default=3)
    ap.add_argument("--workers-mid", type=int, default=2)
    ap.add_argument("--workers-huge", type=int, default=1)
    ap.add_argument("--sleep", type=float, default=0.35)
    args = ap.parse_args()

    session_meta = load_json(args.session, {})
    if not session_meta:
        raise SystemExit("missing session snapshot; cannot download private dlinks")
    state = load_json(args.state, {"books": {}, "updated_at": now_iso()})
    jobs, summary = plan_jobs(args.manifest, args.dlinks, state)
    plan_path = Path("/tmp/leobiz_baidu_ingest/priority_plan_summary.json")
    save_json_atomic(plan_path, summary)
    log("PLAN " + json.dumps(summary, ensure_ascii=False))
    wanted = {int(x) for x in args.levels.split(",") if x.strip()}
    by_level: Dict[int, List[Job]] = defaultdict(list)
    for job in jobs:
        by_level[job.level].append(job)
    worker_map = {
        1: args.workers_small,
        2: args.workers_mid,
        3: args.workers_small,
        4: args.workers_mid,
        5: args.workers_huge,
    }
    total = {"ok": 0, "error": 0, "rate_limited": 0}
    for level in sorted(by_level):
        if level not in wanted:
            continue
        stats = run_level(
            level=level,
            jobs=by_level[level],
            session_meta=session_meta,
            out_path=args.out,
            state=state,
            state_path=args.state,
            temp_dir=args.temp_dir,
            initial_workers=max(1, int(worker_map.get(level, 1))),
            sleep_s=args.sleep,
        )
        for k in total:
            total[k] += stats.get(k, 0)
    log("FAST_INGEST_COMPLETE " + json.dumps(total, ensure_ascii=False))
    save_json_atomic(Path("/tmp/leobiz_baidu_ingest/last_fast_ingest_result.json"), {"ts": now_iso(), **total, "plan": summary})


if __name__ == "__main__":
    main()
