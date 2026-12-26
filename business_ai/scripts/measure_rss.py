from __future__ import annotations

import os
import resource
import sys
from pathlib import Path

os.environ["DEPLOY_MODE"] = "render_lite"
os.environ["OLLAMA_BASE_URL"] = "http://127.0.0.1:19999"

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient

from business_ai.backend.main import app


def _rss_mb() -> float:
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS reports bytes; Linux reports kilobytes
    if sys.platform == "darwin":
        return rss / (1024 * 1024)
    return rss / 1024.0


def main() -> None:
    client = TestClient(app)
    token = client.post("/api/advisor/auth", json={"passcode": "leobiz2026"}).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    st = client.get("/api/advisor/status", headers=headers).json()
    resp = client.post(
        "/api/advisor/chat/stream",
        headers=headers,
        json={"message": "甲方压价 30% 并要求免费加功能", "scenario": "negotiation"},
    )
    assert resp.status_code == 200
    assert "torch" not in sys.modules, "CRITICAL: PyTorch must NOT be loaded in render_lite mode!"

    rss = _rss_mb()
    print(f"[render_lite RSS Benchmark] peak_rss_mb={rss:.2f} MB (limit < 150.00 MB)")
    print(f"[render_lite] torch_loaded={'torch' in sys.modules}")
    print(f"[render_lite] vector_backend={st['knowledge']['vector_backend']}")
    print(f"[render_lite] books={st['knowledge']['books_count']} skills={st['knowledge']['skills_count']} kg_nodes={st['knowledge']['kg_nodes']}")
    assert rss < 150.0, f"RSS {rss:.2f} MB exceeded 150 MB limit!"
    print("PASS: render_lite FastAPI memory check PASSED.")


if __name__ == "__main__":
    main()
