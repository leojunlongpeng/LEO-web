---
trigger: always_on
---

# LeoBiz v3.5 绝对安全护栏与工程纪律

在任何阶段执行编码、数据拉取、模型训练、部署或测试时，必须无条件遵守以下 5 条红线：

## 1. 现有网站 100% 绝对保护铁律
- 严禁破坏、覆写、删除或污染现有主站页面与路由：`/leo`、`/`、`LeoQuant 2`（含 `legacy_quant/` 与本机策略源码）、书房 `/study`（含 Apple Books 双页阅读器）、巴菲特十卷本 `/buffett`、看图面板 `/chart`、放屁漂流 `/fart-raft`、3D 维港 `/hk-harbour` & `/neon-bay`（含 `games-src/neon-bay`）以及所有既有 `/api/*` 接口。
- 新增 `/advisor` 前端的全部 CSS 样式必须严格隔离在 `.advisor-page` 作用域内，严禁修改全局样式文件（`styles.css`、`tv-home.css`、`liquid-glass.css`、`study-room.css` 等）。
- 对 `backend/app.py`、`frontend/index.html`、`frontend/study/index.html` 的修改仅限最小化入口与 `try/except` 容错挂载。

## 2. 私人策略与隐私防外泄红线（CRITICAL SECURITY）
- 严禁通过 `gh` CLI、`git push` 或任何上传脚本，将私人量化策略源码（`LeoQuant 2` / `legacy_quant/`）、百度网盘私密电子书原文件、个人客观硬约束档案 `config/my_business_constraints.md` 或 `.env` 凭证推送到任何公开（Public）GitHub / Hugging Face / Kaggle 仓库。
- 所有私密资料、原始书籍、本地数据库、模型权重与凭证必须写入 `.gitignore` 与 `.dockerignore`。
- 若模型权重或数据集需要推送云端备份，代码层面必须强制设定 `private=True`。
- **云端 API 隐私分级红线**：凡开启「高敏私密锁（含合同细节/个人底牌/私人持仓）」的对话，只允许走本机 Ollama 或明确具备 Zero Data Retention（零数据留存、不用于训练）的端点（如 Cloudflare Workers AI）；若仅剩可能收集数据训练的免费端点可用，后端必须拒绝静默降级并由前端弹窗提示用户确认或脱敏后发送。

## 3. 三级数据获取容错与本地磁盘防爆机制
- 严格执行三级回退优先级：
  - **Level 1**：`gh` CLI / Hugging Face Hub（强制内置 `HF_ENDPOINT=https://hf-mirror.com` 自动镜像回退与 `streaming=True`）/ ModelScope 魔搭社区；
  - **Level 2**：免费行情与官方财报接口（`AkShare` / `Baostock` / `yfinance` / `FRED` / `SEC EDGAR`）；
  - **Level 3**：本地离线结构化合成兜底（确保网络波动时流水线永不死锁）。
- **本地 vs. 云端体量隔离**：本地开发机仅执行流式抽样轻量精选版（单开源数据集抽样上限 `<= 2,000` 条、本地数据缓存总磁盘占用 `<= 1.5GB`）；全量语料拉取、扫描 PDF OCR 与全量模型训练统一交由 Kaggle / Colab 免费 GPU 笔记本执行。

## 4. 开源合规与强制数据溯源
- 严禁编造不存在的数据集 ID 或虚假仓库路径；所有开源仓库与数据集拉取时必须动态探测真实目录并校验开源协议（MIT / Apache-2.0 / BSD / CC-BY / 学术开放协议）。
- 所有拉取的数据源必须自动登记并更新 `docs/DATA_PROVENANCE.md`（记录 ID、URL、协议、拉取方式、抽样条数、去重后保留条数与用途）。

## 5. 破除“个性化迎合悖论”红线（MIT 2026.02 + EMNLP 2025 SYCON-Bench）
- 严禁向 System Prompt 写入用户的个人主观偏好、观点倾向或夸赞性自我描述。
- 个人资料统一重构为 `config/my_business_constraints.md`，仅记录客观硬约束（行业事实、合作红线、BATNA 底牌参数、合规与沟通禁忌）。
- 在商业决策与博弈模式下，默认挂载「第三人称红队质疑权（Third-Person Red-Team Mandate）」：强制在 `<think>` 中先以第三人称客观视角（将“我的方案”转化为“该方案”）独立审计事实、财务数据与逻辑漏洞；与事实冲突时必须直接指出并给出反证，禁止无条件顺从。

## 6. 沟通风格硬规矩（禁止安抚废话）
- 严禁使用安抚性或情绪化套话（如“我完全理解您的愤怒”、“非常自责”、“请别灰心”、“绝不会让您失望”等）。
- 发现问题直接陈述三项：① 实锤原因、② 当前真实状态（未完成不得说已完成）、③ 下一步具体执行动作。
