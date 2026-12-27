# LeoBiz v3.5 Kaggle 蒸馏工厂数据溯源表（KAGGLE_DATA_PROVENANCE）

> 本文件由 `business_ai/kaggle_distill_factory/provenance.py` 自动维护。
> 严禁记录任何私密书库正文、`.env` 凭证或私人量化源码；所有开源数据均经协议校验。
> 当前训练/RAG池合计保留条数：**18841** 条（含 SimPO 与隔离评测集总计 **19741** 条）。

| 数据集 ID | License | 拉取渠道 | 分区 | 抽样条数 | 去重过滤后保留条数 | 占比 | 用途 | 最近更新 |
| :--- | :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |
| `BAAI/Infinity-Instruct` | `Apache-2.0` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 中英文自然多轮对话子集（/no_think） | 2026-12-26 15:09 UTC |
| `BelleGroup/train_0.5M_CN` | `Apache-2.0` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 中文日常指令与自然交流手感（/no_think） | 2026-12-26 15:09 UTC |
| `ByteDance-Seed/Seed-OSS-36B-Instruct (multi_teacher_distill)` | `Apache-2.0` | `offline-grounded-template` | `teacher_distill` | 300 | 200 | 1.1% | 豆包开源系多教师 BC-SFT + RAFT + 自然中文语感蒸馏（不含书库原文外泄） | 2026-12-26 15:12 UTC |
| `ChanceFocus/flare-finqa` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 金融推理与数值校验 | 2026-12-26 15:09 UTC |
| `Congliu/Chinese-DeepSeek-R1-Distill-data-110k` | `Apache-2.0` | `hf-datasets-server (default/train)` | `train` | 2400 | 800 | 4.2% | 满血 DeepSeek-R1-671B 中文 CoT（强制过滤 score>=8） | 2026-12-26 15:09 UTC |
| `FinGPT/fingpt-convfinqa` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 对话式财报分析 | 2026-12-26 15:09 UTC |
| `HuggingFaceFW/fineweb-edu` | `ODC-By 1.0` | `hf-datasets-server (sample-10BT/train)` | `web_rag` | 3 | 3 | 0.0% | 高质量预清洗网页知识库（零爬虫风险） | 2026-12-26 12:19 UTC |
| `HuggingFaceH4/ultrachat_200k` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 英文自然对话手感（/no_think） | 2026-12-26 15:09 UTC |
| `Jackrong/Chinese-Qwen3-235B-Thinking-2507-Distill-100k` | `Apache-2.0` | `hf-datasets-server (default/train)` | `train` | 300 | 224 | 1.2% | Qwen3-235B-Thinking 中文蒸馏（过滤截断与死循环绕圈） | 2026-12-26 15:09 UTC |
| `SUFE-AIFLM-Lab/FinEval` | `Apache-2.0` | `hf-mirror-reachable (https://hf-mirror.com)` | `eval_isolated` | 0 | 0 | 隔离评测 | 公开评测隔离集（FinEval 金融防污染） | 2026-12-26 15:09 UTC |
| `TheFinAI/en-convfinqa` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 多轮财报问答推演 | 2026-12-26 15:09 UTC |
| `TheFinAI/en-finqa` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 财报数值多步计算 QA | 2026-12-26 15:09 UTC |
| `aliyun/cflue` | `Apache-2.0` | `fallback-unreachable (aliyun/cflue)` | `eval_isolated` | 0 | 0 | 隔离评测 | 公开评测隔离集（CFLUE 中文金融防污染） | 2026-12-26 15:09 UTC |
| `argilla/ultrafeedback-binarized-preferences-cleaned` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `simpo` | 0 | 0 | 偏好对 | Stage 2 纯 SimPO 去 AI 腔偏好基座 | 2026-12-26 15:09 UTC |
| `arxiv_api` | `Official Public API` | `arxiv-atom-api` | `web_rag` | 3 | 3 | 0.0% | AI/金融/经济前沿论文摘要（合规公开 API） | 2026-12-26 12:19 UTC |
| `ceval/ceval-exam` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `eval_isolated` | 0 | 0 | 隔离评测 | 公开评测隔离集（C-Eval 防污染与防遗忘） | 2026-12-26 15:09 UTC |
| `gbharti/finance-alpaca` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 通用金融商业问答 | 2026-12-26 15:09 UTC |
| `haonan-li/cmmlu` | `Apache-2.0` | `hf-mirror-reachable (https://hf-mirror.com)` | `eval_isolated` | 0 | 0 | 隔离评测 | 公开评测隔离集（CMMLU 防污染与防遗忘） | 2026-12-26 15:09 UTC |
| `iamtarun/python_code_instructions_18k_alpaca` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | Python 数据分析与量化逻辑辅助 | 2026-12-26 15:09 UTC |
| `knownpatch_anchors_acl2026` | `local-bespoke` | `acl2026-stage1b-anchors` | `train` | 20 | 20 | 0.1% | ACL 2026 KnownPatch 尾段退火稳定锚点（独立输出 train_knownpatch.jsonl） | 2026-12-26 15:12 UTC |
| `local_private_treasury_readonly_hook` | `private-local` | `local-readonly-metadata-only` | `private_rag` | 17580 | 17580 | 93.3% | 本地 42 本书库切片与元认知行为卡只读挂载计数（原文不外泄） | 2026-12-26 15:09 UTC |
| `m-a-p/COIG-CQIA` | `Apache-2.0` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 中文自然多轮对话（/no_think 防机械客服） | 2026-12-26 15:09 UTC |
| `opcd_on_policy_correction_pairs` | `Apache-2.0` | `offline-opcd-template` | `simpo` | 100 | 100 | 偏好对 | OPCD 在线策略纠错偏好对（供 Stage 2 纯 SimPO） | 2026-12-26 15:12 UTC |
| `open-thoughts/OpenThoughts-114k` | `Apache-2.0` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 高质量强逻辑推理链 | 2026-12-26 15:09 UTC |
| `open_web_channel_b_jina_trafilatura` | `Open Web (Jina/Trafilatura)` | `none_available+jina_reader` | `web_rag` | 1 | 8 | 0.0% | 商业/投研主题公开网页净化 Markdown（RAFT 语料，限速 <=1 req/s） | 2026-12-26 12:19 UTC |
| `openai/gsm8k` | `MIT` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 严谨数学逻辑与数值校验（仅 train） | 2026-12-26 15:09 UTC |
| `openai/gsm8k::test` | `MIT` | `hf-datasets-server (main/test)` | `eval_isolated` | 800 | 800 | 隔离评测 | 公开评测隔离集（GSM8K test 防污染） | 2026-12-26 15:09 UTC |
| `sujet-ai/Sujet-Finance-Instruct-177k` | `Apache-2.0` | `hf-mirror-reachable (https://hf-mirror.com)` | `train` | 0 | 0 | 0.0% | 金融指令与财报推演 | 2026-12-26 15:09 UTC |
| `wikimedia/wikipedia` | `CC-BY-SA-4.0` | `hf-datasets-server (20231101.zh/train)` | `web_rag` | 3 | 3 | 0.0% | 中英文百科通用概念与商业/金融词条 | 2026-12-26 12:19 UTC |

## 合规与安全说明
- 严格遵守开源协议：蒸馏教师限定为 Apache-2.0 / MIT 开源模型（`ByteDance-Seed/Seed-OSS-36B-Instruct`、`DeepSeek-R1`、`Qwen3-235B-A22B-Thinking` / `Qwen3-30B-A3B`）。
- 公开网页提取严禁暴力爬取 Google HTML 或绕过验证码；通道 B 走合规搜索 API（`ddgs` / Tavily / Google CSE）+ 限速版 Jina Reader（`<= 1 req/s`），遇 429/超时自动切换本地 `trafilatura` / BS4 解析。
- 评测基准（`ceval` / `cmmlu` / `FinEval` / `cflue` / `gsm8k test`）严格隔离于 `data/eval_isolated/`，绝不混入训练集。
- 私密书库、个人约束档案与 `LeoQuant 2` 代码全部写入 `.gitignore` / `.dockerignore`，Kaggle 数据集强制 `Private`，HF 导出强制 `private=True`。

---

## LeoBiz v6.5 数据源追加（2026 年底 SOTA 方案，待云端实跑后回填实际保留计数）

> 以下为 `09_v65_megadata_builder.py` / `09b_v65_spa_teacher_synthesis.py` 的已核验数据源与强制约束；实际采样/保留计数将在 Colab Pro v6.5 跑完后写入 Google Drive `SMART_DATA_PROVENANCE_V65.md` 并回填本表。

### 1. 极纯高智商开源大集（目标 55k–65k 主集，流式 Python/HF 镜像回退）
| 数据集 ID | License | 分区 | 目标 | 用途与强约束 |
| :--- | :--- | :--- | ---: | :--- |
| `a-m-team/AM-DeepSeek-R1-0528-Distilled` | Apache-2.0 | Deep CoT | ~3,600 | ShareGPT 解析；强制 `info.verify_score >= 0.9` |
| `Congliu/Chinese-DeepSeek-R1-Distill-data-110k` | Apache-2.0 | Deep CoT | ~3,400 | 强制 `score >= 8` |
| `Jackrong/Chinese-Qwen3-235B-Thinking-2507-Distill-100k` | Apache-2.0 | Deep CoT | ~2,800 | 同系满血思考链 |
| `open-thoughts/OpenThoughts3-1.2M` | Apache-2.0 | Deep CoT | ~2,200 | 高难推理子集 |
| `nvidia/Llama-Nemotron-Post-Training-Dataset`（math/science/instruction_following/chat） | CC-BY-4.0 | Deep CoT / Chat | ~2,800 | 强制剥离 system 中 `detailed thinking on/off`，重映射 Qwen3 `/think` 与 `/no_think` |
| `GAIR/LIMO` | Apache-2.0 | Deep CoT | ~500 | R1 黄金高密种子 |
| `simplescaling/s1K-1.1` | MIT | Deep CoT | ~500 | 高密推理种子 |
| `OpenDataArena/ODA-Fin-SFT-318k` | Apache-2.0 | Finance | ~6,500 | 2026.03 金融王牌聚合集，替代噪点原集 `Josephgflowers/Finance-Instruct-500k` |
| `whoisjiji/fin-cfa-graphgen` | Apache-2.0 | Finance | ~4,000 | `arXiv:2609.10113` CFA 知识图谱组合推理 |
| `nvidia/Nemotron-SpecializedDomains-Finance-v1` | CC-BY-4.0 | Finance | ~3,000 | 真实 SEC 10-K/10-Q + GenSelect 思维链 |
| `DianJin/DianJin-R1-Data` | Apache-2.0 | Finance | ~900 | 中文金融深度推理补充 |
| `nvidia/Nemotron-SFT-Instruction-Following-Chat-v4` | CC-BY-4.0 | Natural Chat | ~3,000 | 遵守 `metadata.train_turns_mask`，剥离 reasoning → `/no_think` |
| `m-a-p/COIG-CQIA` | Apache-2.0 | Natural Chat | ~2,500 | 自然中文多轮 |
| `BAAI/Infinity-Instruct` | Apache-2.0 | Natural Chat | ~2,000 | 自然多轮 |
| `BelleGroup/train_0.5M_CN` | Apache-2.0 | Natural Chat | ~1,500 | 中文自然手感 |
| `HuggingFaceH4/ultrachat_200k` | MIT | Natural Chat | ~1,500 | 英文自然对话 |
| `allenai/tulu-3-sft-mixture` | ODC-By 1.0 | Natural Chat | ~1,500 | 通用自然对话 |
| `nvidia/HelpSteer3`（preference） | CC-BY-4.0 | SimPO | 3,000–4,000 对 | `overall_preference ∈ [-3,+3]`，仅留 `|score|>=2`；`<0` → response1 为 chosen，`>0` → response2 为 chosen（pytest 锁定） |
| `argilla/ultrafeedback-binarized-preferences-cleaned` | MIT | SimPO | 辅助 | 高分差偏好对 |
| `OpenDataArena/ODA-Fin-RL-12k` | Apache-2.0 | RL Pool | ~700 | Stage 3 Distilled GSPO/LUSPO 可验证推理池 |
| `nvidia/Nemotron-RL-QA-Abstention-v1` | CC-BY-4.0 | RL Pool | ~700 | 无证据诚实拒答奖励池 |
| `knownpatch_v65`（本地确定性锚点生成器） | local-bespoke | KnownPatch | 4,800 | `/no_think` 稳定锚点退火集，独立输出 `train_knownpatch_v65.jsonl` |

### 2. 私密 864 本书 SPA / SDFT 池（不外泄、不提交）
- 书品分级：S / A / C；C 级（阴谋论、玄学看盘、成功学营销鸡汤）不下载、不进训练、不进默认检索。
- 仅从 S（70%）+ A（30%）精选 10,000–12,000 条高密度切片打包为 `v65_sa_books_core.zip`，每条强制 `【书名 | 作者/分类 | 章节】` 元数据头。
- `09b_v65_spa_teacher_synthesis.py`：A100 用 `Qwen/Qwen3-30B-A3B`（稀疏 MoE），L4 用 `Qwen/Qwen3-14B-AWQ`；60 分钟软熔断、每 200 条落盘断点续跑；SPA 三层（概念提炼 / RAFT 批判推理 + 15% 诚实拒答 / 迁移辩论 + SYCON 3–4 轮抗顺从）；同步生成 2,500–3,000 对 SimPO 错题本。
- `sdft_privileged_v65.jsonl`：3,000–3,500 条 `prompt + privileged_context` 特权上下文样本，供 Stage 1B MIT SDFT EMA 自教师在线蒸馏，并混入 15% MOPD 通用聊天回放。

### 3. 质量门控与去污染（全部写入代码与 pytest）
- 三元显式门控：领域相关性 / 上下文自包含 / 可验证性（RL 路由）。
- 双模协议 100% 校验：`/think` 非空闭合思考链；`/no_think` 配空 `<think>\n\n</think>`。
- 真实 Qwen3-8B tokenizer 精确测长：`>4096` 直接丢弃，绝不中间截断。
- SHA-256 exact + MinHash LSH（16 perms / 4 bands / Jaccard 0.85）双层去重。
- 评测防污染：锁定 20 题 + C-Eval / CMMLU / FinEval / GSM8K 隔离集 MinHash LSH 剔除。
- AI 八股腔正则清洗；HelpSteer3 正负号单测；Llama-Nemotron system 清洗单测。
