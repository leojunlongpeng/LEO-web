from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

WORKSPACE_DIR = Path(__file__).resolve().parent.parent.parent
BUSINESS_AI_DIR = WORKSPACE_DIR / "business_ai"
DATA_DIR = BUSINESS_AI_DIR / "data"
SKILLS_DIR = BUSINESS_AI_DIR / "skills_library"
CONFIG_DIR = WORKSPACE_DIR / "config"
FRONTEND_DIR = WORKSPACE_DIR / "frontend"
BACKEND_DIR = WORKSPACE_DIR / "backend"


def _load_dotenv_if_present() -> None:
    env_file = WORKSPACE_DIR / ".env"
    if not env_file.exists():
        return
    try:
        for raw in env_file.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    except Exception:
        pass


_load_dotenv_if_present()


def _safe_writable_data_dir() -> Path:
    env_dir = os.environ.get("ADVISOR_DATA_DIR", "").strip()
    cand = Path(env_dir).expanduser() if env_dir else DATA_DIR
    try:
        cand.mkdir(parents=True, exist_ok=True)
        probe = cand / ".write_probe"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return cand
    except Exception:
        fallback = Path("/tmp/leobiz_data")
        fallback.mkdir(parents=True, exist_ok=True)
        return fallback


@dataclass
class AdvisorSettings:
    deploy_mode: str = field(
        default_factory=lambda: os.environ.get("DEPLOY_MODE", "local").strip().lower() or "local"
    )
    require_auth: bool = field(
        default_factory=lambda: os.environ.get("ADVISOR_REQUIRE_AUTH", "0").strip().lower()
        in {"1", "true", "yes", "on"}
    )
    passcode: str = field(
        default_factory=lambda: os.environ.get("ADVISOR_PASSCODE", "leobiz2026").strip() or "leobiz2026"
    )
    token_secret: str = field(
        default_factory=lambda: os.environ.get("ADVISOR_TOKEN_SECRET", "").strip()
        or "leobiz-v35-local-hmac-secret-change-in-prod"
    )
    tunnel_register_secret: str = field(
        default_factory=lambda: os.environ.get("ADVISOR_TUNNEL_SECRET", "").strip()
        or os.environ.get("ADVISOR_TOKEN_SECRET", "").strip()
        or "leobiz-v35-local-hmac-secret-change-in-prod"
    )
    rate_limit_rpm: int = field(
        default_factory=lambda: max(5, int(os.environ.get("ADVISOR_RATE_LIMIT_RPM", "30") or "30"))
    )

    # Track A: Local Ollama (or remote Cloudflare tunnel URL pointing to local Ollama)
    ollama_base_url: str = field(
        default_factory=lambda: os.environ.get("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
    )
    ollama_model: str = field(
        default_factory=lambda: os.environ.get("OLLAMA_MODEL", "leobiz").strip() or "leobiz"
    )

    # Track B1: Cloudflare Workers AI (Zero Data Retention)
    cf_account_id: str = field(default_factory=lambda: os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip())
    cf_api_token: str = field(default_factory=lambda: os.environ.get("CLOUDFLARE_API_TOKEN", "").strip())
    cf_embedding_model: str = field(
        default_factory=lambda: os.environ.get("CF_EMBEDDING_MODEL", "@cf/qwen/qwen3-embedding-0.6b").strip()
    )
    cf_chat_model: str = field(
        default_factory=lambda: os.environ.get("CF_CHAT_MODEL", "@cf/qwen/qwen2.5-72b-instruct").strip()
    )

    # Vector DB (Render 512MB -> Qdrant Cloud Free 1GB)
    qdrant_url: str = field(default_factory=lambda: os.environ.get("QDRANT_URL", "").strip().rstrip("/"))
    qdrant_api_key: str = field(default_factory=lambda: os.environ.get("QDRANT_API_KEY", "").strip())
    qdrant_collection: str = field(
        default_factory=lambda: os.environ.get("QDRANT_COLLECTION", "leobiz_chunks").strip()
    )

    # Track B2: Multi-provider free / standard OpenAI-compatible cloud LLMs
    jina_api_key: str = field(default_factory=lambda: os.environ.get("JINA_API_KEY", "").strip())
    modelscope_api_key: str = field(default_factory=lambda: os.environ.get("MODELSCOPE_API_KEY", "").strip())
    modelscope_chat_model: str = field(
        default_factory=lambda: os.environ.get("MODELSCOPE_CHAT_MODEL", "Qwen/Qwen2.5-72B-Instruct").strip()
    )
    siliconflow_api_key: str = field(default_factory=lambda: os.environ.get("SILICONFLOW_API_KEY", "").strip())
    siliconflow_chat_model: str = field(
        default_factory=lambda: os.environ.get("SILICONFLOW_CHAT_MODEL", "Qwen/Qwen2.5-7B-Instruct").strip()
    )
    zhipu_api_key: str = field(default_factory=lambda: os.environ.get("ZHIPU_API_KEY", "").strip())
    zhipu_chat_model: str = field(
        default_factory=lambda: os.environ.get("ZHIPU_CHAT_MODEL", "glm-4-flash").strip()
    )
    groq_api_key: str = field(default_factory=lambda: os.environ.get("GROQ_API_KEY", "").strip())
    groq_chat_model: str = field(
        default_factory=lambda: os.environ.get("GROQ_CHAT_MODEL", "qwen/qwen3-32b").strip()
    )
    cerebras_api_key: str = field(default_factory=lambda: os.environ.get("CEREBRAS_API_KEY", "").strip())
    cerebras_chat_model: str = field(
        default_factory=lambda: os.environ.get("CEREBRAS_CHAT_MODEL", "qwen-3-32b").strip()
    )
    openrouter_api_key: str = field(default_factory=lambda: os.environ.get("OPENROUTER_API_KEY", "").strip())
    openrouter_chat_model: str = field(
        default_factory=lambda: os.environ.get("OPENROUTER_CHAT_MODEL", "qwen/qwen3-32b:free").strip()
    )
    deepseek_api_key: str = field(default_factory=lambda: os.environ.get("DEEPSEEK_API_KEY", "").strip())
    deepseek_chat_model: str = field(
        default_factory=lambda: os.environ.get("DEEPSEEK_CHAT_MODEL", "deepseek-chat").strip()
    )
    gemini_api_key: str = field(
        default_factory=lambda: (
            os.environ.get("GEMINI_API_KEY", "").strip()
            or os.environ.get("GOOGLE_API_KEY", "").strip()
        )
    )
    gemini_chat_model: str = field(
        default_factory=lambda: os.environ.get("GEMINI_CHAT_MODEL", "gemini-2.5-flash").strip()
    )

    # Paths (all read-only except advisor_data_dir and skills_dir distillation)
    data_dir: Path = field(default_factory=_safe_writable_data_dir)
    skills_dir: Path = SKILLS_DIR
    constraints_path: Path = CONFIG_DIR / "my_business_constraints.md"
    constraints_example_path: Path = CONFIG_DIR / "my_business_constraints.example.md"
    study_catalog_path: Path = FRONTEND_DIR / "data" / "study" / "catalog.json"
    cloud_snapshot_path: Path = BACKEND_DIR / "cloud_snapshot.json"
    opend_snapshot_path: Path = BACKEND_DIR / "opend_snapshot.json"
    local_leoquant_signal_path: Path = Path(
        os.environ.get(
            "LEOQUANT_LIVE_SIGNAL_PATH",
            "/Users/leo/Downloads/闲杂/goog 金融/output_leo_quant_2/leo_quant_2_live_signal.json",
        )
    )
    advisor_frontend_dir: Path = FRONTEND_DIR / "advisor"

    @property
    def is_render_lite(self) -> bool:
        return self.deploy_mode in {"render_lite", "render", "cloud_lite"}

    @property
    def has_cf_ai(self) -> bool:
        return bool(self.cf_account_id and self.cf_api_token)

    @property
    def has_standard_free_llm(self) -> bool:
        return bool(
            self.modelscope_api_key
            or self.siliconflow_api_key
            or self.zhipu_api_key
            or self.groq_api_key
            or self.cerebras_api_key
            or self.openrouter_api_key
            or self.deepseek_api_key
            or self.gemini_api_key
        )


def get_settings() -> AdvisorSettings:
    """Return fresh settings reflecting current environment variables."""
    return AdvisorSettings()
