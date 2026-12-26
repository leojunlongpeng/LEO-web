# LeoBiz v3.5 极简中文实战部署手册（¥0 免费全链路）

本手册帮助你零暗坑完成 **本地扫书 -> Colab OCR -> Kaggle 30h 炼丹 -> 本机 Ollama 直连 -> Render 512MB 线上 `/advisor` 部署**，全流程严守隐私安全红线。

---

## 1. 本地 `.env` 初始化（绝不提交 Git）

```bash
cp .env.example .env
```

按需填入以下环境变量（不填也可直接用离线检索演示模式跑通全部页面）：
- `ADVISOR_PASSCODE`：务必改成你自己的强口令（替换默认 `leobiz2026`）
- `ADVISOR_TOKEN_SECRET`：随机长字符串（`python3 -c "import secrets; print(secrets.token_hex(32))"`）
- `SEC_EDGAR_USER_AGENT`：填你自己的联系邮箱，如 `LeoBizResearch/3.5 (you@example.com)`
- `HF_ENDPOINT=https://hf-mirror.com`（已内置自动镜像回退）

---

## 2. Cloudflare Workers AI（永久免费零留存 Embedding + 对话）

1. 登录 Cloudflare Dashboard -> **Workers & Pages / AI** -> 获取 `CLOUDFLARE_ACCOUNT_ID`。
2. 创建一个带 `Workers AI: Read/Write` 权限的 API Token 填入 `CLOUDFLARE_API_TOKEN`。
3. 向量同源铁律：本地建库与 Render 云端统一使用 **`@cf/qwen/qwen3-embedding-0.6b`**，零留存、不用于训练，高敏私密锁下允许直连！

---

## 3. Qdrant Cloud（永久免费 1GB 集群）

1. 前往 Qdrant Cloud 注册 Free 1GB 集群。
2. 将集群地址填入 `QDRANT_URL`，API Key 填入 `QDRANT_API_KEY`。
3. `render_lite` 模式下绝不加载 PyTorch 或依赖容器本地落盘，常驻内存实测仅 **~72 MB**（Render 512MB 绰绰有余）。

---

## 4. 百度网盘两阶段安全扫书 & Colab 免费 MinerU OCR

```bash
# 阶段一：仅建档去重（自动跳过书房已有的 30 本经典），不暴力下载
.venv/bin/python -m business_ai.ingestion.baidu_pan_sync --mode local_sync --source-dir "/你的网盘同步目录" --dry-run

# 阶段二：小批量 P0 优先限速同步（SQLite 断点续传）
.venv/bin/python -m business_ai.ingestion.baidu_pan_sync --mode local_sync --source-dir "/你的网盘同步目录" --sync --priority P0 --limit 20

# 四层结构化解析（Contextual 切片 + 全书卡 + 元认知行为卡 + PPR 双节点图谱）
.venv/bin/python -m business_ai.ingestion.book_parser --input business_ai/data/raw_books
```

- 扫描版 PDF（`NEEDS_OCR` / `P2`）：将 `books_catalog.csv` 与对应 PDF 上传至你私密 Google Drive，打开 [00_colab_mineru_ocr.ipynb](business_ai/distillation/00_colab_mineru_ocr.ipynb) 免费 T4 批量转 Markdown，再拉回本地运行 `book_parser.py`。

---

## 5. 蒸馏数据构建 & Kaggle 30h/周单 T4 后台免费炼丹

```bash
# 1. 本地生成黄金配比样板集（BC-SFT 剥离 + RAFT 拒答 + 4 轮抗顺从 + KnownPatch 10% + SimPO 对）
.venv/bin/python business_ai/distillation/01_build_distill_dataset.py --total 120 --offline

# 2. 三轨学术评测流水线自检
.venv/bin/python business_ai/distillation/03_eval_benchmark.py --offline-demo
```

3. 打开 Kaggle（每周 30h 免费 GPU，支持 12h 后台不掉线），上传 [02_free_gpu_train_leobiz.ipynb](business_ai/distillation/02_free_gpu_train_leobiz.ipynb) 与 `distill_out/`（设为 **Private Dataset**）：
   - 笔记本自动锁定 `CUDA_VISIBLE_DEVICES=0` 单张 16GB T4；
   - 默认底座 `unsloth/Qwen3-8B-unsloth-bnb-4bit`（~8.4GB VRAM）；
   - Stage 1 全线性层 LoRA (`lr=2e-4, batch_size=8`) + KnownPatch 尾段 10% 退火；
   - Stage 2 纯 SimPO（`loss_type="simpo", cpo_alpha=0.0`）；
   - Stage 3 可选 `Dr. GRPO / DAPO`（`ENABLE_STAGE3_RL=True`）；
   - 导出 `LeoBiz-UD-Q4_K_XL.gguf` + `Modelfile`（严禁 Greedy Decoding）；若需备份 HF，代码已硬锁 `private=True`。

---

## 6. 本机 Ollama 直连 + Cloudflare Tunnel 零配置加密隧道

```bash
# 导入训练导出的 GGUF 与 Modelfile
ollama create leobiz -f ./Modelfile
ollama run leobiz

# 可选：免费加密隧道暴露给 Render（或纯本地访问 http://127.0.0.1:8880/advisor）
cloudflared tunnel --url http://127.0.0.1:11434
```
将生成的 HTTPS 隧道地址填入 Render Environment 的 `OLLAMA_BASE_URL` 即可实现「本机在线直连专属模型，关机 3s 自动切免费云端零留存」。

---

## 7. 一键部署到现有 Render 512MB 网站（`leo-peng.onrender.com/advisor`）

本仓库已为你改好 `backend/app.py`（尾部 `try/except` 无损挂载）、`Dockerfile`、`render.yaml`（`DEPLOY_MODE=render_lite`）与 `requirements.txt`（零 PyTorch）。

上线步骤：
1. 在推代码前务必运行隐私自检（见第 8 节），确保 `.env`、`config/my_business_constraints.md`、`*.gguf`、`distill_out/`、`raw_books/`、`harvested/` **绝不在** Git 暂存区。
2. 推送至你的 `LEO-web` 仓库后，Render 自动构建部署。
3. 在 Render Dashboard -> **Environment** 配置：`DEPLOY_MODE=render_lite`、`ADVISOR_PASSCODE`、`ADVISOR_TOKEN_SECRET`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`、`QDRANT_URL`、`QDRANT_API_KEY`。

---

## 8. 推送前隐私安全自检清单

- [ ] `config/my_business_constraints.md` 已被 `.gitignore` 与 `.dockerignore` 忽略
- [ ] `.env`、所有 `*.gguf`、`business_ai/models/`、`business_ai/data/raw_books/`、`business_ai/data/distill_out/` 未被追踪
- [ ] `LeoQuant 2` / `legacy_quant/` 原码 100% 未修改、未上传
- [ ] 模型云端备份均已显式设定 `private=True`
- [ ] 高敏私密锁在 `/advisor` 左侧栏默认开启
