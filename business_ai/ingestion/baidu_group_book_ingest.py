#!/usr/bin/env python3
"""Download finance/investment e-books from Baidu Netdisk group library and extract chunks.

The script is intentionally resumable and bounded:
  * reads a local manifest (metadata only, never committed),
  * uses a private local session snapshot (cookies kept outside Git),
  * downloads one book at a time, extracts chunks, then deletes the raw file,
  * appends dense text chunks to an ignored JSONL corpus.

Only run this for content you are authorised to access and process.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import time
import zipfile
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import unquote

import requests
from bs4 import BeautifulSoup

try:
    import xml.etree.ElementTree as ET
except Exception:  # pragma: no cover
    ET = None  # type: ignore

_WS = Path(__file__).resolve().parents[2]
DEFAULT_OUT = _WS / "business_ai" / "data" / "harvested" / "baidu_group_chunks.jsonl"
DEFAULT_STATE = _WS / "business_ai" / "data" / "harvested" / "baidu_group_ingest_state.json"
DEFAULT_SESSION = Path("/tmp/leobiz_baidu_ingest/session.json")
DEFAULT_MANIFEST = Path("/tmp/leobiz_group_text_manifest.json")
DEFAULT_DOWNLOAD_DIR = Path("/tmp/leobiz_books_dl")

_ALLOWED_EXT = {".epub", ".mobi", ".azw3", ".azw", ".txt", ".pdf"}
_PROMO_PATTERNS = (
    "关注更新微信",
    "知享书会",
    "更多顶级价值资料",
    "罗老板投资笔记",
    "01资源网",
    "01zykk",
    "01zyku",
)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _clean_title(filename: str) -> str:
    s = filename
    s = re.sub(r"_?关注更新微信.*$", "", s)
    s = re.sub(r"-+更多.*$", "", s)
    s = re.sub(r"[-_ ]?2019更新$", "", s)
    s = re.sub(r"\.(pdf|epub|mobi|azw3|azw|txt)$", "", s, flags=re.I)
    s = re.sub(r"【[^】]*】", "", s)
    s = re.sub(r"[（(]\d+[）)]$", "", s)
    s = re.sub(r"^\d{4,9}[_.\s-]+", "", s)
    s = re.sub(r"^\d{2,5}[.、\s]+", "", s)
    s = re.sub(r"[_ ]\d{6,9}$", "", s)
    s = s.strip(" ._-")
    return s[:180] or filename


def _decode_bytes(raw: bytes) -> str:
    for enc in ("utf-8", "utf-8-sig", "gb18030", "big5", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="ignore")


def _html_to_text(raw: bytes) -> str:
    soup = BeautifulSoup(raw, "html.parser")
    for tag in soup(["script", "style", "nav", "noscript"]):
        tag.decompose()
    return soup.get_text("\n", strip=True)


def _extract_epub(path: Path) -> str:
    with zipfile.ZipFile(path, "r") as zf:
        names = set(zf.namelist())
        ordered: List[str] = []
        if ET is not None and "META-INF/container.xml" in names:
            try:
                root = ET.fromstring(zf.read("META-INF/container.xml"))
                opf_path = None
                for el in root.iter():
                    if el.tag.endswith("rootfile") and el.attrib.get("full-path"):
                        opf_path = el.attrib["full-path"]
                        break
                if opf_path and opf_path in names:
                    opf_raw = zf.read(opf_path)
                    opf = ET.fromstring(opf_raw)
                    base = opf_path.rsplit("/", 1)[0]
                    id_href: Dict[str, str] = {}
                    for el in opf.iter():
                        if el.tag.endswith("item") and el.attrib.get("id") and el.attrib.get("href"):
                            id_href[el.attrib["id"]] = el.attrib["href"]
                    for el in opf.iter():
                        if el.tag.endswith("itemref") and el.attrib.get("idref"):
                            href = id_href.get(el.attrib["idref"], "")
                            if href:
                                full = f"{base}/{href}" if base else href
                                full = full.replace("//", "/")
                                if full in names:
                                    ordered.append(full)
            except Exception:
                ordered = []
        if not ordered:
            ordered = sorted(
                n for n in names if n.lower().endswith((".xhtml", ".html", ".htm"))
            )
        parts: List[str] = []
        for nm in ordered:
            try:
                txt = _html_to_text(zf.read(nm))
            except Exception:
                continue
            if len(txt) >= 20:
                parts.append(txt)
        return "\n\n".join(parts)


def _extract_with_mobi(path: Path) -> str:
    try:
        import mobi  # type: ignore
    except Exception as exc:
        raise RuntimeError(f"mobi parser unavailable: {exc}") from exc
    tmpdir, extracted = mobi.extract(str(path))
    try:
        p = Path(extracted)
        if p.suffix.lower() == ".epub":
            return _extract_epub(p)
        if p.suffix.lower() in {".html", ".htm", ".xhtml"}:
            return _html_to_text(p.read_bytes())
        if p.suffix.lower() == ".pdf":
            return _extract_pdf(p)
        return _decode_bytes(p.read_bytes())
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def _extract_pdf(path: Path) -> str:
    try:
        from pypdf import PdfReader  # type: ignore

        reader = PdfReader(str(path))
        parts = [(page.extract_text() or "") for page in reader.pages]
        return "\n\n".join(parts)
    except Exception:
        return ""


def extract_text(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in {".txt", ".md"}:
        return _decode_bytes(path.read_bytes())
    if ext == ".epub":
        return _extract_epub(path)
    if ext in {".mobi", ".azw3", ".azw"}:
        return _extract_with_mobi(path)
    if ext == ".pdf":
        return _extract_pdf(path)
    raise ValueError(f"unsupported extension: {ext}")


def _clean_text(text: str) -> str:
    t = text.replace("\r\n", "\n").replace("\r", "\n")
    t = t.replace("\u00a0", " ").replace("\u3000", " ")
    # Strip common promotional boilerplate lines.
    lines: List[str] = []
    for ln in t.split("\n"):
        s = ln.strip()
        if not s:
            lines.append("")
            continue
        if any(p in s for p in _PROMO_PATTERNS) and len(s) < 180:
            continue
        if re.fullmatch(r"[\d\s\-–—.·]+", s) and len(s) <= 8:
            continue
        lines.append(re.sub(r"[ \t]{2,}", " ", s))
    t = "\n".join(lines)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()


def _density(chunk: str) -> float:
    t = chunk.strip()
    if len(t) < 180:
        return -1.0
    cjk = len(re.findall(r"[\u4e00-\u9fff]", t))
    latin = len(re.findall(r"[A-Za-z]{2,}", t))
    nums = len(re.findall(r"\d+(?:\.\d+)?%?", t))
    if cjk < 80 and latin < 60:
        return -1.0
    uniq = len(set(t)) / max(1, len(t))
    return cjk * 0.15 + latin * 0.05 + min(nums, 12) * 2.5 + uniq * 30.0 + min(len(t), 900) * 0.02


def chunk_book(title: str, text: str, max_chunks: int = 120, chunk_chars: int = 800, overlap: int = 120) -> List[Dict[str, Any]]:
    clean = _clean_text(text)
    if len(clean) < 600:
        return []
    step = max(120, chunk_chars - overlap)
    rows: List[Dict[str, Any]] = []
    for pos in range(0, len(clean), step):
        seg = clean[pos : pos + chunk_chars].strip()
        if len(seg) < 80:
            continue
        sc = _density(seg)
        if sc < 0:
            continue
        rows.append({"text": seg, "density_score": round(sc, 2)})
        if len(rows) >= max_chunks * 2:
            break
    if len(rows) <= max_chunks:
        chosen = rows
    else:
        # Stratified even sampling preserves whole-book coverage.
        chosen = [rows[int(i * (len(rows) - 1) / (max_chunks - 1))] for i in range(max_chunks)]
    out = []
    for i, row in enumerate(chosen, 1):
        out.append(
            {
                "chunk_id": hashlib.sha1(f"{title}:{i}:{row['text'][:80]}".encode("utf-8")).hexdigest()[:16],
                "book_title": title,
                "chapter": "",
                "context_header": f"摘自《{title}》",
                "text": row["text"],
                "density_score": row["density_score"],
            }
        )
    return out


def _load_session(path: Path) -> Tuple[requests.Session, Dict[str, Any]]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    s = requests.Session()
    s.headers.update(
        {
            "User-Agent": raw["user_agent"],
            "Referer": "https://pan.baidu.com/",
            "Origin": "https://pan.baidu.com",
            "Accept": "application/json, text/plain, */*",
        }
    )
    for ck in raw.get("cookies", []):
        s.cookies.set(
            ck["name"],
            ck["value"],
            domain=ck.get("domain", ""),
            path=ck.get("path", "/"),
        )
    return s, raw


def _get_dlinks(
    session: requests.Session,
    session_meta: Dict[str, Any],
    msg_id: str,
    fsids: List[str],
    retries: int = 3,
) -> Dict[str, str]:
    gid = str(session_meta["gid"])
    uk = str(session_meta["uk"])
    qs = (
        "channel=chunlei&clienttype=0&app_id=250528&web=1"
        + ("&bdstoken=" + str(session_meta.get("bdstoken", "")) if session_meta.get("bdstoken") else "")
        + "&sign=&timestamp="
    )
    data = {
        "uk": uk,
        "product": "mbox",
        "encrypt": "0",
        "timestamp": "",
        "sign": "",
        "primaryid": str(msg_id),
        "fid_list": json.dumps([str(x) for x in fsids]),
        "extra": json.dumps({"type": "group", "gid": gid}, separators=(",", ":")),
    }
    url = "https://pan.baidu.com/api/sharedownload?" + qs
    last_err: Any = None
    for attempt in range(1, retries + 1):
        try:
            r = session.post(url, data=data, timeout=40)
            if r.status_code != 200:
                raise RuntimeError(f"HTTP {r.status_code}")
            j = r.json()
            if j.get("errno") == 0 and isinstance(j.get("list"), list):
                return {str(x.get("fs_id")): str(x.get("dlink", "")) for x in j["list"] if x.get("dlink")}
            last_err = f"errno={j.get('errno')} msg={j.get('show_msg')}"
        except Exception as exc:
            last_err = str(exc)
        time.sleep(min(8.0, 1.5 * attempt))
    raise RuntimeError(f"sharedownload failed for msg_id={msg_id}: {last_err}")


def _download_file(session: requests.Session, dlink: str, dest: Path, retries: int = 3) -> int:
    last_err: Any = None
    for attempt in range(1, retries + 1):
        try:
            with session.get(dlink, stream=True, timeout=90) as r:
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
            return n
        except Exception as exc:
            last_err = str(exc)
            dest.unlink(missing_ok=True)
            time.sleep(min(8.0, 1.5 * attempt))
    raise RuntimeError(f"download failed: {last_err}")


def _load_state(path: Path) -> Dict[str, Any]:
    if path.is_file():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"books": {}, "updated_at": _now()}


def _save_state(path: Path, state: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    state["updated_at"] = _now()
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def ingest(
    manifest_path: Path,
    session_path: Path,
    out_path: Path,
    state_path: Path,
    download_dir: Path,
    min_size: int = 50_000,
    max_size: int = 10_000_000,
    limit: int = 0,
    sleep_s: float = 0.8,
    max_chunks: int = 120,
    keep_raw: bool = False,
    dlinks_file: Optional[Path] = None,
) -> Dict[str, Any]:
    items = json.loads(manifest_path.read_text(encoding="utf-8"))
    selected = [
        x
        for x in items
        if not str(x.get("server_filename", "")).startswith("._")
        and min_size <= int(x.get("size") or 0) <= max_size
        and Path(str(x.get("server_filename", ""))).suffix.lower() in _ALLOWED_EXT
    ]
    selected.sort(key=lambda x: int(x.get("size") or 0))
    state = _load_state(state_path)
    done = state.setdefault("books", {})
    session, session_meta = _load_session(session_path)
    prefetched: Dict[str, str] = {}
    if dlinks_file and dlinks_file.is_file():
        raw_links = json.loads(dlinks_file.read_text(encoding="utf-8"))
        prefetched = {str(k): str(v) for k, v in raw_links.items() if v}
    out_path.parent.mkdir(parents=True, exist_ok=True)
    download_dir.mkdir(parents=True, exist_ok=True)
    if limit > 0:
        selected = selected[:limit]
    pending = [x for x in selected if str(x.get("fsid")) not in done]
    print(f"[Ingest] manifest={len(items)} selected={len(selected)} pending={len(pending)} max_size={max_size}", flush=True)

    # Group API calls by msg_id while preserving size-sorted processing order.
    groups: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for x in pending:
        groups[str(x.get("msg_id"))].append(x)

    processed = 0
    failed = 0
    for msg_id, group in groups.items():
        fsids = [str(x["fsid"]) for x in group]
        if prefetched:
            links = {fsid: prefetched[fsid] for fsid in fsids if fsid in prefetched}
        else:
            try:
                links = _get_dlinks(session, session_meta, msg_id, fsids)
            except Exception as exc:
                print(f"[Ingest][WARN] dlink batch failed msg_id={msg_id}: {exc}", flush=True)
                links = {}
            if not links:
                # Fallback: one request per file (helps when one file poisons a batch).
                for x in group:
                    try:
                        links.update(_get_dlinks(session, session_meta, msg_id, [str(x["fsid"])]))
                    except Exception as exc:
                        done[str(x["fsid"])] = {"status": "link_failed", "error": str(exc)[:300], "ts": _now()}
                        failed += 1
                        _save_state(state_path, state)
                    time.sleep(sleep_s)
        for x in group:
            fsid = str(x["fsid"])
            fn = str(x.get("server_filename", ""))
            title = _clean_title(fn)
            ext = Path(fn).suffix.lower()
            dlink = links.get(fsid, "")
            if not dlink:
                if prefetched:
                    # Dlinks are still being fetched by the background watcher; do not
                    # mark this book permanently failed so a later run can pick it up.
                    print(f"[Ingest][SKIP] dlink not ready yet: {fsid} {title[:60]}", flush=True)
                elif fsid not in done:
                    done[fsid] = {"status": "no_dlink", "title": title, "ts": _now()}
                    failed += 1
                _save_state(state_path, state)
                continue
            dest = download_dir / f"{fsid}{ext}"
            try:
                nbytes = _download_file(session, dlink, dest)
                expected = int(x.get("size") or 0)
                if expected and abs(nbytes - expected) > max(4096, int(expected * 0.01)):
                    raise RuntimeError(f"size mismatch got={nbytes} expected={expected}")
                raw_text = extract_text(dest)
                chunks = chunk_book(title, raw_text, max_chunks=max_chunks)
                if not chunks:
                    raise RuntimeError(f"no readable text extracted (raw_chars={len(raw_text)})")
                with out_path.open("a", encoding="utf-8") as f:
                    for ch in chunks:
                        ch["book_id"] = fsid
                        ch["source"] = "baidu_group_book"
                        ch["source_filename"] = fn
                        ch["path"] = unquote(str(x.get("path") or ""))
                        f.write(json.dumps(ch, ensure_ascii=False) + "\n")
                done[fsid] = {
                    "status": "ok",
                    "title": title,
                    "bytes": nbytes,
                    "raw_chars": len(raw_text),
                    "chunks": len(chunks),
                    "ts": _now(),
                }
                processed += 1
                print(f"[Ingest][OK] {processed}/{len(pending)} {fsid} {nbytes/1e6:.2f}MB chunks={len(chunks)} | {title[:70]}", flush=True)
            except Exception as exc:
                done[fsid] = {"status": "error", "title": title, "error": str(exc)[:300], "ts": _now()}
                failed += 1
                print(f"[Ingest][ERR] {fsid} {title[:70]} -> {exc}", flush=True)
            finally:
                if not keep_raw:
                    dest.unlink(missing_ok=True)
                _save_state(state_path, state)
            time.sleep(sleep_s)
        time.sleep(sleep_s)
    summary = {"selected": len(selected), "processed": processed, "failed": failed, "state_books": len(done), "out": str(out_path)}
    print("[Ingest] COMPLETE", json.dumps(summary, ensure_ascii=False), flush=True)
    return summary


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    ap.add_argument("--session", type=Path, default=DEFAULT_SESSION)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--state", type=Path, default=DEFAULT_STATE)
    ap.add_argument("--download-dir", type=Path, default=DEFAULT_DOWNLOAD_DIR)
    ap.add_argument("--min-size", type=int, default=50_000)
    ap.add_argument("--max-size", type=int, default=10_000_000)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--sleep", type=float, default=0.8)
    ap.add_argument("--max-chunks", type=int, default=120)
    ap.add_argument("--keep-raw", action="store_true")
    ap.add_argument("--dlinks-file", type=Path, default=None, help="Optional pre-fetched {fsid: dlink} JSON (skips sharedownload API).")
    args = ap.parse_args()
    # Optional isolated parser libs installed outside the project venv.
    extra = Path("/tmp/leobiz_ebook_libs")
    if extra.is_dir() and str(extra) not in sys.path:
        sys.path.insert(0, str(extra))
    ingest(
        manifest_path=args.manifest,
        session_path=args.session,
        out_path=args.out,
        state_path=args.state,
        download_dir=args.download_dir,
        min_size=args.min_size,
        max_size=args.max_size,
        limit=args.limit,
        sleep_s=args.sleep,
        max_chunks=args.max_chunks,
        keep_raw=args.keep_raw,
        dlinks_file=args.dlinks_file,
    )


if __name__ == "__main__":
    main()
