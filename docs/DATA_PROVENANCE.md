# LeoBiz v3.5 数据与开源语料溯源总账（DATA PROVENANCE）

> 本文件由 `business_ai/ingestion/provenance.py` 自动维护，严格遵守开源合规红线。
> 仅登记经核验的公开数据源、免费官方 API 与已审核开源仓库；严禁写入任何私密书库原件、私人量化源码或凭证。

| 数据源 ID | URL | 开源协议 | 拉取方式 | 抽样条数 | 去重保留条数 | 用途 | 最近更新 |
| :--- | :--- | :--- | :--- | ---: | ---: | :--- | :--- |
| `BAAI/Infinity-Instruct` | https://huggingface.co/datasets/BAAI/Infinity-Instruct | `Apache-2.0` | `level2_hf_mirror_verified_fallback` | 5 | 5 | 中英文多轮指令精选子集 | 2026-12-26 11:52 UTC |
| `BelleGroup/train_0.5M_CN` | https://huggingface.co/datasets/BelleGroup/train_0.5M_CN | `Apache-2.0` | `level1_hf_datasets_server_stream` | 100 | 100 | 中文日常指令与自然交流手感 | 2026-12-26 11:52 UTC |
| `ChanceFocus/flare-finqa` | https://huggingface.co/datasets/ChanceFocus/flare-finqa | `MIT` | `level1_hf_datasets_server_stream` | 100 | 100 | 金融推理与数值检验 | 2026-12-26 11:52 UTC |
| `FinGPT/fingpt-convfinqa` | https://huggingface.co/datasets/FinGPT/fingpt-convfinqa | `MIT` | `level1_hf_datasets_server_stream` | 100 | 100 | 对话式财报分析 | 2026-12-26 11:52 UTC |
| `HuggingFaceH4/ultrachat_200k` | https://huggingface.co/datasets/HuggingFaceH4/ultrachat_200k | `MIT` | `level1_hf_datasets_server_stream` | 100 | 100 | 英文自然对话手感维持 | 2026-12-26 11:52 UTC |
| `TheFinAI/en-convfinqa` | https://huggingface.co/datasets/TheFinAI/en-convfinqa | `MIT` | `level2_hf_mirror_verified_fallback` | 5 | 5 | 多轮财报问答推演 | 2026-12-26 11:52 UTC |
| `TheFinAI/en-finqa` | https://huggingface.co/datasets/TheFinAI/en-finqa | `MIT` | `level2_hf_mirror_verified_fallback` | 5 | 5 | 财报数值多步计算 QA | 2026-12-26 11:52 UTC |
| `argilla/ultrafeedback-binarized-preferences-cleaned` | https://huggingface.co/datasets/argilla/ultrafeedback-binarized-preferences-cleaned | `MIT` | `level1_hf_datasets_server_stream` | 100 | 100 | Stage 2 纯 SimPO 去 AI 腔偏好对齐 | 2026-12-26 11:52 UTC |
| `gbharti/finance-alpaca` | https://huggingface.co/datasets/gbharti/finance-alpaca | `MIT` | `level1_hf_datasets_server_stream` | 100 | 100 | 通用金融商业问答 | 2026-12-26 11:52 UTC |
| `leobiz/distill_bcsft_knownpatch_v35` | https://arxiv.org/abs/2509.13237 | `local-bespoke` | `offline_grounded_synthesis` | 2000 | 1132 | BC-SFT 行为内化 + RAFT 拒答 + 4 轮抗顺从 + KnownPatch 10% 退火样板集 | 2026-12-26 11:53 UTC |
| `leobiz/skills_library_mit_and_local` | https://github.com/louisblythe/Sales-Skills , https://github.com/OneWave-AI/claude-skills | `MIT` | `local_skills_harvester_sync` | 17 | 17 | 元认知商业行为手册（供 RAG 与 BC-SFT 行为内化） | 2026-12-26 11:23 UTC |
| `m-a-p/COIG-CQIA` | https://huggingface.co/datasets/m-a-p/COIG-CQIA | `Apache-2.0` | `level1_hf_datasets_server_stream` | 100 | 100 | 中文高质量自然多轮对话（防机械客服） | 2026-12-26 11:52 UTC |
| `market/yfinance-akshare-baostock` | https://github.com/ranaroussi/yfinance | `Apache-2.0` | `level2_free_market_cached` | 1 | 1 | 美股/港股/A股免费实时行情回退与 SQLite 缓存 | 2026-12-26 11:23 UTC |
| `official/FRED-CSV` | https://fred.stlouisfed.org/graph/fredgraph.csv | `Public Domain` | `public_csv_cached` | 1 | 1 | 美国宏观利率与通胀基准（FEDFUNDS/DGS10/CPIAUCSL） | 2026-12-26 11:23 UTC |
| `official/SEC-EDGAR-XBRL` | https://data.sec.gov/api/xbrl/companyfacts/ | `Official Public API` | `rest_rate_limited_<=5rps` | 1 | 1 | 美股官方 10-K/10-Q 三表 XBRL 财务核验（含合规 User-Agent） | 2026-12-26 11:23 UTC |
| `open-thoughts/OpenThoughts-114k` | https://huggingface.co/datasets/open-thoughts/OpenThoughts-114k | `Apache-2.0` | `level1_hf_datasets_server_stream` | 100 | 100 | 高质量 <think> 推理链抽样 | 2026-12-26 11:52 UTC |
| `openai/gsm8k` | https://huggingface.co/datasets/openai/gsm8k | `MIT` | `level1_hf_datasets_server_stream` | 100 | 100 | 严谨数学逻辑与数值校验 | 2026-12-26 11:52 UTC |
| `sujet-ai/Sujet-Finance-Instruct-177k` | https://huggingface.co/datasets/sujet-ai/Sujet-Finance-Instruct-177k | `Apache-2.0` | `level1_hf_datasets_server_stream` | 100 | 100 | 金融指令与财报推演 | 2026-12-26 11:52 UTC |

## 合规说明
- `lawve-ai/awesome-legal-skills` 经核验协议为 `CC BY-NC-ND 4.0`，**未**复制或衍生再分发其受限文本，仅作个人商业合规结构核对参考。
- 本地开发机严控体量：单开源数据集抽样上限 `<= 2,000` 条，本地缓存上限 `<= 1.5GB`。
- SEC EDGAR 请求强制附带合规 `User-Agent` 并限速 `<= 5 req/s`。
