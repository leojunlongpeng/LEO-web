from __future__ import annotations

import csv
import json
import os
import sys
import time
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from business_ai.core.config import get_settings
from business_ai.core.rag_engine import DualModeRAGEngine
from business_ai.ingestion.baidu_pan_sync import (
    LocalSyncAdapter,
    normalize_book_title,
    run_stage1_dry_run,
    run_stage2_batched_sync,
)
from business_ai.ingestion.book_parser import parse_book_file
from business_ai.ingestion.market_filing_connector import (
    _sec_rate_limit_wait,
    get_sec_user_agent,
    parse_sec_companyfacts,
)
from business_ai.ingestion.open_data_harvester import (
    MAX_SAMPLES_PER_DATASET,
    harvest_open_datasets,
)
from business_ai.ingestion.provenance import is_license_allowed
from business_ai.ingestion.skills_harvester import harvest_skills_corpus


def _make_fake_epub(path: Path, title: str, body: str) -> None:
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr(
            "OEBPS/ch1.xhtml",
            f"<html><head><title>{title}</title></head><body><h1>{title}</h1><p>{body}</p></body></html>",
        )


def _make_fake_docx(path: Path, text: str) -> None:
    xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>"
    )
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("word/document.xml", xml)


def test_baidu_pan_two_stage_dedup_and_resume(tmp_path: Path):
    src = tmp_path / "pan_src"
    src.mkdir()
    # Duplicates of Study Room books (巴菲特致股东的信, 反脆弱)
    (src / "巴菲特致股东的信_第4版.epub").write_bytes(b"buf-content-1")
    (src / "2696《反脆弱》[精品].epub").write_bytes(b"anti-content-2")
    # Unique P0 books
    (src / "商业谈判实战笔记.md").write_text("# 第一章\n压价谈判核心在于 BATNA 与预付款。", encoding="utf-8")
    (src / "供应链现金流.txt").write_text("自由现金流与安全边际决定了抗风险能力。", encoding="utf-8")
    # P1/P2 PDF
    (src / "行业深度报告_扫描版.pdf").write_bytes(b"%PDF-1.4\n\x00\x01binary")

    assert normalize_book_title("巴菲特致股东的信_第4版.epub") == normalize_book_title("巴菲特致股东的信")
    assert normalize_book_title("2696《反脆弱》[精品].epub") == normalize_book_title("反脆弱")

    adapter = LocalSyncAdapter(src)
    cat_csv = tmp_path / "books_catalog.csv"
    s1 = run_stage1_dry_run(adapter, catalog_csv=cat_csv)
    assert s1["ok"] is True
    assert s1["total_found"] == 5
    assert s1["duplicate_count"] >= 2
    assert s1["priority_counts"]["P0"] == 4
    assert s1["priority_counts"]["P2"] == 1

    with cat_csv.open("r", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    by_name = {r["filename"]: r for r in rows}
    assert by_name["巴菲特致股东的信_第4版.epub"]["duplicate_in_study"] == "true"
    assert by_name["2696《反脆弱》[精品].epub"]["duplicate_in_study"] == "true"
    assert by_name["商业谈判实战笔记.md"]["duplicate_in_study"] == "false"

    # Stage 2 batched sync with limit=1 then resume
    dest = tmp_path / "raw_books"
    state_db = tmp_path / "sync_state.db"
    r1 = run_stage2_batched_sync(adapter, catalog_csv=cat_csv, dest_dir=dest, state_db=state_db, priority="P0", limit=1)
    assert r1["synced"] == 1
    assert r1["skipped_duplicates"] >= 1

    r2 = run_stage2_batched_sync(adapter, catalog_csv=cat_csv, dest_dir=dest, state_db=state_db, priority="P0", limit=5)
    assert r2["skipped_already_done"] == 1
    assert r2["synced"] == 1


def test_book_parser_four_layers_and_ppr_multihop(tmp_path: Path):
    out_dir = tmp_path / "parsed_out"
    md_book = tmp_path / "谈判与定价实战.md"
    md_book.write_text(
        "# 第一章 护城河与定价权\n"
        + ("在压价谈判中，护城河和定价权决定了你是否拥有真正的 BATNA。如果对方要求先做完再付款，必须要求预付款与风险共担。" * 14)
        + "\n\n# 第二章 现金流与安全边际\n"
        + ("所有商业合同都必须经过现金流验证，安全边际与杠铃策略能防止尾部风险与沉没成本击穿底线。" * 14),
        encoding="utf-8",
    )
    res_md = parse_book_file(md_book, output_dir=out_dir, merge_kg=True)
    assert res_md["ok"] is True
    assert res_md["chunks"] >= 2
    assert res_md["behaviors"] >= 1
    assert Path(res_md["summary_card"]).is_file()

    # EPUB (stdlib fallback) & DOCX (stdlib fallback)
    epub_p = tmp_path / "测试电子书.epub"
    _make_fake_epub(epub_p, "第1章 定价权", "护城河与定价权是长期复利的基石，安全边际保护下行风险。" * 6)
    res_ep = parse_book_file(epub_p, output_dir=out_dir, merge_kg=True)
    assert res_ep["ok"] is True

    docx_p = tmp_path / "测试文档.docx"
    _make_fake_docx(docx_p, "第1章 激励机制\n逆向思维与激励机制能帮助识别合作中的风险共担漏洞与事前验尸盲区。" * 6)
    res_dx = parse_book_file(docx_p, output_dir=out_dir, merge_kg=True)
    assert res_dx["ok"] is True

    # Scanned PDF stub -> NEEDS_OCR (never blocks!)
    scan_pdf = tmp_path / "scanned.pdf"
    scan_pdf.write_bytes(b"%PDF-1.4\n1 0 obj<<>>endobj\n" + b"\x00\xff" * 200)
    res_pdf = parse_book_file(scan_pdf, output_dir=out_dir, merge_kg=True)
    assert res_pdf["ok"] is False
    assert res_pdf["status"] == "NEEDS_OCR"

    # Verify JSONL files exist & contain contextual headers
    chunks_lines = (out_dir / "contextual_chunks.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(chunks_lines) >= 4
    first_chunk = json.loads(chunks_lines[0])
    assert "摘自《" in first_chunk["context_header"]

    # Verify 2-3 hop PPR cross-book retrieval on the newly merged graph!
    cfg = get_settings()
    cfg.data_dir = out_dir
    rag = DualModeRAGEngine(cfg)
    ppr_chunks, ppr_paths = rag.run_ppr("甲方压价谈判要求无定金，怎么守住安全边际？", max_hops=3, top_passages=3)
    assert len(ppr_paths) >= 1
    assert any(p["hops"] >= 1 for p in ppr_paths)


def test_colab_mineru_ocr_notebook_valid():
    nb_path = ROOT / "business_ai" / "distillation" / "00_colab_mineru_ocr.ipynb"
    assert nb_path.is_file()
    nb = json.loads(nb_path.read_text(encoding="utf-8"))
    assert nb["nbformat"] == 4
    full_src = "\n".join("".join(c.get("source") or []) for c in nb["cells"])
    assert "nvidia-smi" in full_src
    assert "drive.mount" in full_src
    assert "NEEDS_OCR" in full_src
    assert "mineru" in full_src


def test_open_data_harvester_guards_and_fallback(tmp_path: Path):
    assert os.environ.get("HF_ENDPOINT") == "https://hf-mirror.com"
    assert is_license_allowed("MIT")
    assert is_license_allowed("Apache-2.0")
    assert not is_license_allowed("Proprietary-Closed")

    # Reject disallowed license
    with pytest.raises(ValueError):
        harvest_open_datasets(
            limit=5,
            dry_run=True,
            cache_dir=tmp_path / "cache_bad",
            update_provenance=False,
            allow_network=False,
            datasets_override=[
                {
                    "source_id": "fake/closed",
                    "url": "https://example.com",
                    "license": "Proprietary-Closed",
                    "category": "zh_natural_chat",
                    "split": "train",
                    "purpose": "should fail",
                }
            ],
        )

    # Hard sample cap & Level 3 offline fallback & provenance output
    prov_md = tmp_path / "DATA_PROVENANCE.md"
    prov_json = tmp_path / "prov.json"
    summary = harvest_open_datasets(
        limit=9999,  # Must clamp to MAX_SAMPLES_PER_DATASET (2000)
        dry_run=True,
        selected_ids=["openai/gsm8k", "m-a-p/COIG-CQIA"],
        cache_dir=tmp_path / "cache_ok",
        update_provenance=True,
        provenance_md_path=prov_md,
        provenance_state_path=prov_json,
        allow_network=False,
    )
    assert summary["limit_applied"] == MAX_SAMPLES_PER_DATASET
    assert summary["datasets_processed"] == 2
    assert all(r["fetch_method"] == "level3_offline_fallback" for r in summary["results"])
    md_text = prov_md.read_text(encoding="utf-8")
    assert "openai/gsm8k" in md_text
    assert "m-a-p/COIG-CQIA" in md_text

    # Disk quota circuit breaker
    halted = harvest_open_datasets(
        limit=5,
        dry_run=False,
        selected_ids=["openai/gsm8k"],
        cache_dir=tmp_path / "cache_tiny",
        max_cache_bytes=0,  # Trigger immediate quota halt
        update_provenance=False,
        allow_network=False,
    )
    assert halted["halted_by_quota"] is True


def test_sec_edgar_parser_and_rate_limiter():
    ua = get_sec_user_agent()
    assert "LeoBizResearch" in ua

    t0 = time.monotonic()
    _sec_rate_limit_wait(0.05)
    _sec_rate_limit_wait(0.05)
    assert (time.monotonic() - t0) >= 0.045

    mock_facts = {
        "entityName": "Apple Inc.",
        "facts": {
            "us-gaap": {
                "RevenueFromContractWithCustomerExcludingAssessedTax": {
                    "units": {"USD": [{"val": 400000000000, "end": "2025-09-27", "filed": "2025-11-01", "form": "10-K", "fp": "FY"}]}
                },
                "NetIncomeLoss": {
                    "units": {"USD": [{"val": 100000000000, "end": "2025-09-27", "filed": "2025-11-01", "form": "10-K", "fp": "FY"}]}
                },
                "NetCashProvidedByUsedInOperatingActivities": {
                    "units": {"USD": [{"val": 115000000000, "end": "2025-09-27", "filed": "2025-11-01", "form": "10-K", "fp": "FY"}]}
                },
                "Assets": {
                    "units": {"USD": [{"val": 360000000000, "end": "2025-09-27", "filed": "2025-11-01", "form": "10-K", "fp": "FY"}]}
                },
                "Liabilities": {
                    "units": {"USD": [{"val": 280000000000, "end": "2025-09-27", "filed": "2025-11-01", "form": "10-K", "fp": "FY"}]}
                },
            }
        },
    }
    parsed = parse_sec_companyfacts(mock_facts, "AAPL", "0000320193")
    assert parsed["ok"] is True
    assert parsed["revenue_usd"] == 400000000000.0
    assert parsed["net_margin_pct"] == 25.0
    assert parsed["ocf_to_net_income"] == 1.15


def test_skills_harvester_exports_clean_jsonl(tmp_path: Path):
    out_file = tmp_path / "skills_corpus.jsonl"
    res = harvest_skills_corpus(output_path=out_file, update_provenance=False)
    assert res["ok"] is True
    assert res["deduped_count"] >= 17
    lines = out_file.read_text(encoding="utf-8").splitlines()
    assert len(lines) == res["deduped_count"]
