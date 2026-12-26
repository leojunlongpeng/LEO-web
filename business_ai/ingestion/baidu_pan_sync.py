from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import random
import re
import shutil
import sqlite3
import subprocess
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import unquote

import httpx

from business_ai.core.config import get_settings

BOOK_EXTENSIONS = {".epub", ".pdf", ".docx", ".txt", ".md", ".mobi", ".azw3"}
P0_EXTENSIONS = {".epub", ".txt", ".md", ".docx"}
P1_EXTENSIONS = {".pdf"}

_LEADING_DIGITS_RE = re.compile(r"^\d{2,6}[\s_\-]*")
_BRACKET_TAG_RE = re.compile(r"[\[\(（【][^\]\)）】]{1,16}[\]\)）】]")
_EDITION_RE = re.compile(r"(第\d+版|修订版|珍藏版|精校版|完整版|高清版|扫描版|精品)")
_CLEAN_RE = re.compile(r"[\s《》〈〉·•:：,，.。!！?？\-—_]+")


def normalize_book_title(raw_name: str) -> str:
    """Normalize filenames and book titles for robust deduplication against Study Room."""
    stem = Path(raw_name).stem
    stem = _LEADING_DIGITS_RE.sub("", stem)
    stem = _BRACKET_TAG_RE.sub("", stem)
    # Strip trailing "_作者" suffix common in local book collections
    if "_" in stem:
        parts = stem.split("_")
        if len(parts[0]) >= 2:
            stem = parts[0]
    stem = _EDITION_RE.sub("", stem)
    return _CLEAN_RE.sub("", stem).lower()


def compute_file_md5(path: Path, chunk_size: int = 1024 * 1024) -> str:
    h = hashlib.md5()
    with path.open("rb") as f:
        while True:
            buf = f.read(chunk_size)
            if not buf:
                break
            h.update(buf)
    return h.hexdigest()


def load_study_room_dedup_index(catalog_path: Path | None = None) -> Tuple[set[str], set[str]]:
    """Read-only index of existing Study Room books (normalized titles + optional md5s)."""
    cp = catalog_path or get_settings().study_catalog_path
    norm_titles: set[str] = set()
    md5s: set[str] = set()
    if not cp.is_file():
        return norm_titles, md5s
    try:
        data = json.loads(cp.read_text(encoding="utf-8"))
        for b in data.get("books") or []:
            t = str(b.get("title") or "").strip()
            if t:
                nt = normalize_book_title(t)
                if nt:
                    norm_titles.add(nt)
            if b.get("md5"):
                md5s.add(str(b["md5"]).lower())
    except Exception:
        pass
    return norm_titles, md5s


def classify_priority(path_str: str, ext: str, size_bytes: int = 0) -> str:
    low_ext = ext.lower()
    low_name = path_str.lower()
    if low_ext in P0_EXTENSIONS:
        return "P0"
    if low_ext == ".pdf":
        # Heuristic in Stage 1 dry-run: explicitly tagged scans or unusually large PDFs start as P2
        if any(k in low_name for k in ("扫描", "scan", "ocr", "影印")) or size_bytes > 80 * 1024 * 1024:
            return "P2"
        return "P1"
    return "P2"


@dataclass
class RemoteBookEntry:
    remote_path: str
    filename: str
    ext: str
    size_bytes: int
    md5: str = ""
    adapter: str = "local_sync"


class LocalSyncAdapter:
    name = "local_sync"

    def __init__(self, root_dir: Path) -> None:
        self.root_dir = root_dir

    def list_books(self) -> List[RemoteBookEntry]:
        if not self.root_dir.exists():
            return []
        entries: List[RemoteBookEntry] = []
        for p in sorted(self.root_dir.rglob("*")):
            if not p.is_file():
                continue
            ext = p.suffix.lower()
            if ext not in BOOK_EXTENSIONS:
                continue
            try:
                sz = p.stat().st_size
                md5 = compute_file_md5(p) if sz <= 200 * 1024 * 1024 else ""
            except Exception:
                sz, md5 = 0, ""
            entries.append(
                RemoteBookEntry(
                    remote_path=str(p),
                    filename=p.name,
                    ext=ext,
                    size_bytes=sz,
                    md5=md5,
                    adapter=self.name,
                )
            )
        return entries

    def fetch_to(self, entry: RemoteBookEntry, dest_dir: Path) -> Path:
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest = dest_dir / entry.filename
        shutil.copy2(entry.remote_path, dest)
        return dest


class WebDAVAdapter:
    """AList / OpenList WebDAV adapter (read-only PROPFIND + streaming GET)."""

    name = "webdav"

    def __init__(self, base_url: str, username: str = "", password: str = "") -> None:
        self.base_url = base_url.rstrip("/")
        self.auth = (username, password) if username else None

    def list_books(self) -> List[RemoteBookEntry]:
        if not self.base_url:
            return []
        entries: List[RemoteBookEntry] = []
        with httpx.Client(timeout=20.0, auth=self.auth) as client:
            resp = client.request("PROPFIND", self.base_url + "/", headers={"Depth": "infinity"})
            resp.raise_for_status()
            root = ET.fromstring(resp.text)
            ns = {"d": "DAV:"}
            for response in root.findall("d:response", ns):
                href_el = response.find("d:href", ns)
                if href_el is None or not href_el.text:
                    continue
                href = unquote(href_el.text)
                if href.endswith("/"):
                    continue
                ext = Path(href).suffix.lower()
                if ext not in BOOK_EXTENSIONS:
                    continue
                len_el = response.find(".//d:getcontentlength", ns)
                sz = int(len_el.text) if (len_el is not None and len_el.text and len_el.text.isdigit()) else 0
                entries.append(
                    RemoteBookEntry(
                        remote_path=href,
                        filename=Path(href).name,
                        ext=ext,
                        size_bytes=sz,
                        adapter=self.name,
                    )
                )
        return entries

    def fetch_to(self, entry: RemoteBookEntry, dest_dir: Path) -> Path:
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest = dest_dir / entry.filename
        url = entry.remote_path if entry.remote_path.startswith("http") else (self.base_url + "/" + entry.remote_path.lstrip("/"))
        with httpx.Client(timeout=60.0, auth=self.auth) as client:
            with client.stream("GET", url) as resp:
                resp.raise_for_status()
                with dest.open("wb") as f:
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        f.write(chunk)
        return dest


class BaiduPCSAdapter:
    """BaiduPCS-Go CLI wrapper adapter."""

    name = "baidupcs"

    def __init__(self, binary: str = "BaiduPCS-Go", remote_dir: str = "/") -> None:
        self.binary = binary
        self.remote_dir = remote_dir

    def list_books(self) -> List[RemoteBookEntry]:
        if not shutil.which(self.binary):
            return []
        proc = subprocess.run(
            [self.binary, "ls", self.remote_dir],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        entries: List[RemoteBookEntry] = []
        for line in proc.stdout.splitlines():
            m = re.search(r"(\S+\.(?:epub|pdf|docx|txt|md|mobi|azw3))\s*$", line, flags=re.IGNORECASE)
            if m:
                fname = m.group(1)
                entries.append(
                    RemoteBookEntry(
                        remote_path=f"{self.remote_dir.rstrip('/')}/{fname}",
                        filename=fname,
                        ext=Path(fname).suffix.lower(),
                        size_bytes=0,
                        adapter=self.name,
                    )
                )
        return entries

    def fetch_to(self, entry: RemoteBookEntry, dest_dir: Path) -> Path:
        dest_dir.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [self.binary, "d", entry.remote_path, "--saveto", str(dest_dir)],
            check=True,
            timeout=180,
        )
        return dest_dir / entry.filename


class BaiduOAuth2Adapter:
    """Reserved official Baidu Netdisk Open API OAuth2 adapter interface."""

    name = "oauth2"

    def __init__(self, access_token: str = "", remote_dir: str = "/") -> None:
        self.access_token = access_token
        self.remote_dir = remote_dir

    def list_books(self) -> List[RemoteBookEntry]:
        if not self.access_token:
            return []
        url = "https://pan.baidu.com/rest/2.0/xpan/multimedia"
        with httpx.Client(timeout=20.0) as client:
            resp = client.get(
                url,
                params={
                    "method": "listall",
                    "access_token": self.access_token,
                    "path": self.remote_dir,
                    "recursion": 1,
                },
            )
            resp.raise_for_status()
            data = resp.json()
        entries: List[RemoteBookEntry] = []
        for item in data.get("list") or []:
            if item.get("isdir") == 1:
                continue
            rpath = str(item.get("path") or "")
            ext = Path(rpath).suffix.lower()
            if ext not in BOOK_EXTENSIONS:
                continue
            entries.append(
                RemoteBookEntry(
                    remote_path=rpath,
                    filename=Path(rpath).name,
                    ext=ext,
                    size_bytes=int(item.get("size") or 0),
                    md5=str(item.get("md5") or "").lower(),
                    adapter=self.name,
                )
            )
        return entries

    def fetch_to(self, entry: RemoteBookEntry, dest_dir: Path) -> Path:
        raise NotImplementedError("Official OAuth2 dlink download requires verified app quota & dlink resolution.")


def build_adapter(mode: str | None = None, local_dir: Path | None = None):
    m = (mode or os.environ.get("BAIDU_PAN_MODE", "local_sync")).strip().lower()
    if m == "webdav":
        return WebDAVAdapter(
            base_url=os.environ.get("WEBDAV_URL", ""),
            username=os.environ.get("WEBDAV_USERNAME", ""),
            password=os.environ.get("WEBDAV_PASSWORD", ""),
        )
    if m == "baidupcs":
        return BaiduPCSAdapter(
            binary=os.environ.get("BAIDUPCS_BIN", "BaiduPCS-Go"),
            remote_dir=os.environ.get("BAIDU_PAN_REMOTE_DIR", "/"),
        )
    if m == "oauth2":
        return BaiduOAuth2Adapter(
            access_token=os.environ.get("BAIDU_OAUTH_TOKEN", ""),
            remote_dir=os.environ.get("BAIDU_PAN_REMOTE_DIR", "/"),
        )
    root = local_dir or Path(os.environ.get("BAIDU_PAN_LOCAL_DIR", "") or (get_settings().data_dir / "raw_books"))
    return LocalSyncAdapter(root)


def run_stage1_dry_run(
    adapter,
    catalog_csv: Path | None = None,
    study_catalog_path: Path | None = None,
) -> Dict[str, object]:
    """Stage 1: Metadata-only dry-run cataloging with Study Room MD5 + title dedup."""
    cfg = get_settings()
    out_csv = catalog_csv or (cfg.data_dir / "books_catalog.csv")
    out_csv.parent.mkdir(parents=True, exist_ok=True)
    study_titles, study_md5s = load_study_room_dedup_index(study_catalog_path)

    entries = adapter.list_books()
    seen_md5: set[str] = set()
    rows: List[Dict[str, object]] = []
    dup_count = 0
    priority_counts = {"P0": 0, "P1": 0, "P2": 0}

    for e in entries:
        norm_t = normalize_book_title(e.filename)
        dup_study = (e.md5 and e.md5.lower() in study_md5s) or (
            bool(norm_t) and any(norm_t == st or (len(norm_t) >= 3 and (norm_t in st or st in norm_t)) for st in study_titles)
        )
        dup_internal = bool(e.md5 and e.md5.lower() in seen_md5)
        if e.md5:
            seen_md5.add(e.md5.lower())
        prio = classify_priority(e.remote_path, e.ext, e.size_bytes)
        priority_counts[prio] += 1
        if dup_study or dup_internal:
            dup_count += 1
        rows.append(
            {
                "remote_path": e.remote_path,
                "filename": e.filename,
                "normalized_title": norm_t,
                "format": e.ext.lstrip("."),
                "size_bytes": e.size_bytes,
                "md5": e.md5,
                "duplicate_in_study": "true" if dup_study else "false",
                "duplicate_internal": "true" if dup_internal else "false",
                "priority": prio,
                "adapter": e.adapter,
            }
        )

    fieldnames = [
        "remote_path",
        "filename",
        "normalized_title",
        "format",
        "size_bytes",
        "md5",
        "duplicate_in_study",
        "duplicate_internal",
        "priority",
        "adapter",
    ]
    with out_csv.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    return {
        "ok": True,
        "catalog_csv": str(out_csv),
        "total_found": len(rows),
        "duplicate_count": dup_count,
        "priority_counts": priority_counts,
        "study_books_checked": len(study_titles),
    }


def _init_sync_db(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=10)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS sync_progress (
            remote_path TEXT PRIMARY KEY,
            filename TEXT,
            priority TEXT,
            md5 TEXT,
            local_path TEXT,
            status TEXT,
            error TEXT DEFAULT '',
            updated_at REAL
        )
        """
    )
    conn.commit()
    return conn


def run_stage2_batched_sync(
    adapter,
    catalog_csv: Path | None = None,
    dest_dir: Path | None = None,
    state_db: Path | None = None,
    priority: str = "P0",
    limit: int = 20,
    delay_min: float = 0.0,
    delay_max: float = 0.0,
    skip_duplicates: bool = True,
) -> Dict[str, object]:
    """Stage 2: Rate-limited batched download/copy with SQLite checkpoint resume."""
    cfg = get_settings()
    cat_path = catalog_csv or (cfg.data_dir / "books_catalog.csv")
    target_dir = dest_dir or (cfg.data_dir / "raw_books")
    db_path = state_db or (cfg.data_dir / "sync_state.db")

    if not cat_path.is_file():
        return {"ok": False, "error": f"Catalog CSV not found: {cat_path}"}

    conn = _init_sync_db(db_path)
    synced = 0
    skipped_done = 0
    skipped_dup = 0
    failed = 0

    try:
        done_rows = {
            r[0] for r in conn.execute("SELECT remote_path FROM sync_progress WHERE status='DONE'").fetchall()
        }
        with cat_path.open("r", encoding="utf-8", newline="") as f:
            reader = csv.DictReader(f)
            for row in reader:
                if synced >= limit:
                    break
                rpath = row["remote_path"]
                if row.get("priority") != priority:
                    continue
                if skip_duplicates and (
                    row.get("duplicate_in_study") == "true" or row.get("duplicate_internal") == "true"
                ):
                    skipped_dup += 1
                    continue
                if rpath in done_rows:
                    skipped_done += 1
                    continue
                entry = RemoteBookEntry(
                    remote_path=rpath,
                    filename=row["filename"],
                    ext="." + row["format"].lstrip("."),
                    size_bytes=int(row.get("size_bytes") or 0),
                    md5=row.get("md5") or "",
                    adapter=row.get("adapter") or adapter.name,
                )
                try:
                    local_path = adapter.fetch_to(entry, target_dir)
                    conn.execute(
                        "INSERT OR REPLACE INTO sync_progress VALUES (?, ?, ?, ?, ?, 'DONE', '', ?)",
                        (rpath, entry.filename, priority, entry.md5, str(local_path), time.time()),
                    )
                    conn.commit()
                    synced += 1
                    if delay_max > 0 and synced < limit:
                        time.sleep(random.uniform(max(0.0, delay_min), max(delay_min, delay_max)))
                except Exception as exc:
                    conn.execute(
                        "INSERT OR REPLACE INTO sync_progress VALUES (?, ?, ?, ?, '', 'FAILED', ?, ?)",
                        (rpath, entry.filename, priority, entry.md5, str(exc)[:300], time.time()),
                    )
                    conn.commit()
                    failed += 1
    finally:
        conn.close()

    return {
        "ok": True,
        "priority": priority,
        "limit": limit,
        "synced": synced,
        "skipped_already_done": skipped_done,
        "skipped_duplicates": skipped_dup,
        "failed": failed,
        "state_db": str(db_path),
    }


def main(argv: Optional[List[str]] = None) -> None:
    parser = argparse.ArgumentParser(description="LeoBiz v3.5 Two-Stage Baidu Pan Book Scanner")
    parser.add_argument("--mode", default=None, help="local_sync | webdav | baidupcs | oauth2")
    parser.add_argument("--source-dir", default=None, help="Local directory when mode=local_sync")
    parser.add_argument("--dry-run", action="store_true", help="Stage 1: metadata catalog only")
    parser.add_argument("--sync", action="store_true", help="Stage 2: rate-limited batched sync")
    parser.add_argument("--priority", default="P0", choices=["P0", "P1", "P2"])
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--delay-min", type=float, default=0.5)
    parser.add_argument("--delay-max", type=float, default=1.5)
    args = parser.parse_args(argv)

    adapter = build_adapter(args.mode, Path(args.source_dir) if args.source_dir else None)
    if args.sync:
        res = run_stage2_batched_sync(
            adapter,
            priority=args.priority,
            limit=args.limit,
            delay_min=args.delay_min,
            delay_max=args.delay_max,
        )
    else:
        res = run_stage1_dry_run(adapter)
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
