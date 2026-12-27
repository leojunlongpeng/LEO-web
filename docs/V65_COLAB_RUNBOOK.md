# LeoBiz v6.5 Colab Pro 一键开炼 Runbook

> 本 runbook 不包含任何私密书正文或凭证；`v65_sa_books_core.zip`、`spa_teacher_v65.jsonl`、`sdft_privileged_v65.jsonl` 必须通过单次随机 Token 临时通道传到 Colab，传入后立即删除 token/manifest。

## 0. 本地准备（M5）
1. 确认 864 本书抢收已落盘 `business_ai/data/harvested/baidu_group_chunks.jsonl`（S/A/C 分级 + `【书名 | 作者/分类 | 章节】` 元数据头）。
2. 生成 S 70% + A 30% 私密核心包（10k–12k 切片，C 级永不入库）：
   ```bash
   .venv/bin/python business_ai/ingestion/build_v65_books_core.py \
     --chunks business_ai/data/harvested/baidu_group_chunks.jsonl \
     --out business_ai/data/harvested/v65_sa_books_core.zip \
     --target 11000
   ```
3. 本地 dry-run 全绿：
   ```bash
   .venv/bin/python -m pytest -q
   .venv/bin/python business_ai/scripts/privacy_audit.py
   .venv/bin/python business_ai/kaggle_distill_factory/09_v65_megadata_builder.py --dry-run --out-dir /tmp/v65_09_dry
   .venv/bin/python business_ai/kaggle_distill_factory/09b_v65_spa_teacher_synthesis.py --dry-run --out-dir /tmp/v65_09b_dry
   .venv/bin/python business_ai/kaggle_distill_factory/10_colab_v65_super_trainer.py --dry-run --out-dir /tmp/v65_10_dry
   ```

## 1. 私密文件临时上云（单次随机 Token，传完即焚）
- 启动本机临时文件通道（只服务 `v65_sa_books_core.zip` 与 `09/09b/10` 三个脚本；随机 token ≤ 48h）。
- Colab cell 拉取后立刻 `rm -f` token 文件与 manifest；不要写入 Git/Drive 公共目录。
- `v65_sa_books_core.zip` 只放 `/content/v65/private/`，完成后同步一份到 Google Drive `LeoBiz_v65_Mega_Output/`（私有）。

## 2. Colab Pro 云端执行顺序
环境：优先 A100 40/80GB；无则自动适配 L4 22GB + 永续 checkpoint。

```bash
# 2.1 安装并确认 vLLM / TRL 1.20 / Unsloth 2026.12
# 2.2 SPA 三层教师合成（60 分钟软熔断，每 200 条落盘 Drive，可断点续跑）
python3 -u 09b_v65_spa_teacher_synthesis.py \
  --book-zip /content/v65/private/v65_sa_books_core.zip \
  --out-dir /content/drive/MyDrive/LeoBiz_v65_Mega_Output \
  --target-spa 10000 --soft-fuse-min 60 --checkpoint-every 200

# 2.3 55k-65k 极纯大集构建 + 7 道门控 + 去重/防污染
python3 -u 09_v65_megadata_builder.py \
  --out-dir /content/drive/MyDrive/LeoBiz_v65_Mega_Output/datasets \
  --book-zip /content/v65/private/v65_sa_books_core.zip \
  --spa-file /content/drive/MyDrive/LeoBiz_v65_Mega_Output/spa_teacher_v65.jsonl \
  --simpo-teacher-file /content/drive/MyDrive/LeoBiz_v65_Mega_Output/spa_simpo_v65.jsonl

# 2.4 六阶段炼丹：1A -> 1B SDFT+MOPD -> 1C KnownPatch -> 2 SimPO -> 3 Distilled GSPO -> 4 Soup + UD-Q4_K_XL
python3 -u 10_colab_v65_super_trainer.py
```

## 3. 验收与二次换脑
- 导出 `LeoBiz-8B-v65-Mega-UD-Q4_K_XL.gguf`（异常回退 `q4_k_m`）+ `Modelfile_v65`（`num_ctx 16384`，非 Greedy 采样）。
- 三轨同卷 PK：原版 Qwen3-8B vs LeoBiz v5.0 vs LeoBiz v6.5，输出 `eval_report_v65.md`。
- 仅当 v6.5 综合胜出且通用基准无退步，才拉回 M5 执行：
  ```bash
  bash business_ai/scripts/upgrade_to_8b_brain.sh ~/Downloads/LeoBiz-8B-v65-Mega-UD-Q4_K_XL.gguf
  ```
  脚本强制 `OLLAMA_FLASH_ATTENTION=1`、`OLLAMA_KV_CACHE_TYPE=q8_0`、`num_ctx 16384`，并优雅停止旧 MLX 服务后由官方 Ollama 接管 `127.0.0.1:11434`。
