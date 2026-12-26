# LeoBiz v3.5 Kaggle 蒸馏工厂数据溯源表（KAGGLE_DATA_PROVENANCE）

> 本文件由 `business_ai/kaggle_distill_factory/provenance.py` 自动维护。
> 严禁记录任何私密书库正文、`.env` 凭证或私人量化源码；所有开源数据均经协议校验。
> 当前训练/RAG池合计保留条数：**17753** 条（含 SimPO 与隔离评测集总计 **17791** 条）。

| 数据集 ID | License | 拉取渠道 | 分区 | 抽样条数 | 去重过滤后保留条数 | 占比 | 用途 | 最近更新 |
| :--- | :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |
| `BAAI/Infinity-Instruct` | `Apache-2.0` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 中英文自然多轮对话子集（/no_think） | 2026-12-26 12:18 UTC |
| `BelleGroup/train_0.5M_CN` | `Apache-2.0` | `hf-datasets-server (default/train)` | `train` | 10 | 10 | 0.1% | 中文日常指令与自然交流手感（/no_think） | 2026-12-26 12:18 UTC |
| `ByteDance-Seed/Seed-OSS-36B-Instruct (multi_teacher_distill)` | `Apache-2.0` | `offline-grounded-template` | `teacher_distill` | 24 | 16 | 0.1% | 豆包开源系多教师 BC-SFT + RAFT + 自然中文语感蒸馏（不含书库原文外泄） | 2026-12-26 12:23 UTC |
| `ChanceFocus/flare-finqa` | `MIT` | `hf-datasets-server (default/train)` | `train` | 10 | 10 | 0.1% | 金融推理与数值校验 | 2026-12-26 12:18 UTC |
| `Congliu/Chinese-DeepSeek-R1-Distill-data-110k` | `Apache-2.0` | `hf-datasets-server (default/train)` | `train` | 40 | 10 | 0.1% | 满血 DeepSeek-R1-671B 中文 CoT（强制过滤 score>=8） | 2026-12-26 12:18 UTC |
| `FinGPT/fingpt-convfinqa` | `MIT` | `hf-datasets-server (default/train)` | `train` | 10 | 10 | 0.1% | 对话式财报分析 | 2026-12-26 12:18 UTC |
| `HuggingFaceFW/fineweb-edu` | `ODC-By 1.0` | `hf-datasets-server (sample-10BT/train)` | `web_rag` | 3 | 3 | 0.0% | 高质量预清洗网页知识库（零爬虫风险） | 2026-12-26 12:19 UTC |
| `HuggingFaceH4/ultrachat_200k` | `MIT` | `hf-datasets-server (default/train_sft)` | `train` | 10 | 10 | 0.1% | 英文自然对话手感（/no_think） | 2026-12-26 12:18 UTC |
| `Jackrong/Chinese-Qwen3-235B-Thinking-2507-Distill-100k` | `Apache-2.0` | `hf-datasets-server (default/train)` | `train` | 40 | 10 | 0.1% | Qwen3-235B-Thinking 中文蒸馏（过滤截断与死循环绕圈） | 2026-12-26 12:18 UTC |
| `SUFE-AIFLM-Lab/FinEval` | `Apache-2.0` | `hf-mirror-reachable (https://hf-mirror.com)` | `eval_isolated` | 0 | 0 | 隔离评测 | 公开评测隔离集（FinEval 金融防污染） | 2026-12-26 12:18 UTC |
| `TheFinAI/en-convfinqa` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 多轮财报问答推演 | 2026-12-26 12:18 UTC |
| `TheFinAI/en-finqa` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 财报数值多步计算 QA | 2026-12-26 12:18 UTC |
| `aliyun/cflue` | `Apache-2.0` | `fallback-unreachable (aliyun/cflue)` | `eval_isolated` | 0 | 0 | 隔离评测 | 公开评测隔离集（CFLUE 中文金融防污染） | 2026-12-26 12:18 UTC |
| `argilla/ultrafeedback-binarized-preferences-cleaned` | `MIT` | `hf-datasets-server (default/train)` | `simpo` | 10 | 10 | 偏好对 | Stage 2 纯 SimPO 去 AI 腔偏好基座 | 2026-12-26 12:18 UTC |
| `arxiv_api` | `Official Public API` | `arxiv-atom-api` | `web_rag` | 3 | 3 | 0.0% | AI/金融/经济前沿论文摘要（合规公开 API） | 2026-12-26 12:19 UTC |
| `ceval/ceval-exam` | `MIT` | `hf-datasets-server (accountant/val)` | `eval_isolated` | 10 | 10 | 隔离评测 | 公开评测隔离集（C-Eval 防污染与防遗忘） | 2026-12-26 12:18 UTC |
| `gbharti/finance-alpaca` | `MIT` | `hf-datasets-server (default/train)` | `train` | 10 | 10 | 0.1% | 通用金融商业问答 | 2026-12-26 12:18 UTC |
| `haonan-li/cmmlu` | `Apache-2.0` | `hf-mirror-reachable (https://hf-mirror.com)` | `eval_isolated` | 0 | 0 | 隔离评测 | 公开评测隔离集（CMMLU 防污染与防遗忘） | 2026-12-26 12:18 UTC |
| `iamtarun/python_code_instructions_18k_alpaca` | `MIT` | `hf-datasets-server (default/train)` | `train` | 10 | 10 | 0.1% | Python 数据分析与量化逻辑辅助 | 2026-12-26 12:18 UTC |
| `knownpatch_anchors_acl2026` | `local-bespoke` | `acl2026-stage1b-anchors` | `train` | 20 | 20 | 0.1% | ACL 2026 KnownPatch 尾段退火稳定锚点（独立输出 train_knownpatch.jsonl） | 2026-12-26 12:23 UTC |
| `local_private_treasury_readonly_hook` | `private-local` | `local-readonly-metadata-only` | `private_rag` | 17580 | 17580 | 99.0% | 本地 42 本书库切片与元认知行为卡只读挂载计数（原文不外泄） | 2026-12-26 12:18 UTC |
| `m-a-p/COIG-CQIA` | `Apache-2.0` | `hf-datasets-server (chinese_traditional/train)` | `train` | 10 | 10 | 0.1% | 中文自然多轮对话（/no_think 防机械客服） | 2026-12-26 12:18 UTC |
| `opcd_on_policy_correction_pairs` | `Apache-2.0` | `offline-opcd-template` | `simpo` | 8 | 8 | 偏好对 | OPCD 在线策略纠错偏好对（供 Stage 2 纯 SimPO） | 2026-12-26 12:23 UTC |
| `open-thoughts/OpenThoughts-114k` | `Apache-2.0` | `hf-datasets-server (default/train)` | `train` | 10 | 10 | 0.1% | 高质量强逻辑推理链 | 2026-12-26 12:18 UTC |
| `open_web_channel_b_jina_trafilatura` | `Open Web (Jina/Trafilatura)` | `none_available+jina_reader` | `web_rag` | 1 | 8 | 0.0% | 商业/投研主题公开网页净化 Markdown（RAFT 语料，限速 <=1 req/s） | 2026-12-26 12:19 UTC |
| `openai/gsm8k` | `MIT` | `hf-datasets-server (main/train)` | `train` | 10 | 10 | 0.1% | 严谨数学逻辑与数值校验（仅 train） | 2026-12-26 12:18 UTC |
| `openai/gsm8k::test` | `MIT` | `hf-datasets-server (main/test)` | `eval_isolated` | 10 | 10 | 隔离评测 | 公开评测隔离集（GSM8K test 防污染） | 2026-12-26 12:18 UTC |
| `sujet-ai/Sujet-Finance-Instruct-177k` | `Apache-2.0` | `hf-datasets-server (default/train)` | `train` | 10 | 10 | 0.1% | 金融指令与财报推演 | 2026-12-26 12:18 UTC |
| `wikimedia/wikipedia` | `CC-BY-SA-4.0` | `hf-datasets-server (20231101.zh/train)` | `web_rag` | 3 | 3 | 0.0% | 中英文百科通用概念与商业/金融词条 | 2026-12-26 12:19 UTC |

## 合规与安全说明
- 严格遵守开源协议：蒸馏教师限定为 Apache-2.0 / MIT 开源模型（`ByteDance-Seed/Seed-OSS-36B-Instruct`、`DeepSeek-R1`、`Qwen3-235B-A22B-Thinking` / `Qwen3-30B-A3B`）。
- 公开网页提取严禁暴力爬取 Google HTML 或绕过验证码；通道 B 走合规搜索 API（`ddgs` / Tavily / Google CSE）+ 限速版 Jina Reader（`<= 1 req/s`），遇 429/超时自动切换本地 `trafilatura` / BS4 解析。
- 评测基准（`ceval` / `cmmlu` / `FinEval` / `cflue` / `gsm8k test`）严格隔离于 `data/eval_isolated/`，绝不混入训练集。
- 私密书库、个人约束档案与 `LeoQuant 2` 代码全部写入 `.gitignore` / `.dockerignore`，Kaggle 数据集强制 `Private`，HF 导出强制 `private=True`。
