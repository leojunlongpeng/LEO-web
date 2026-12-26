# LeoBiz v3.5 · Kaggle 2026 免费 T4 x2 保姆级 5 步挂机炼丹手册

> 全程 ¥0、零爆盘、零模板错配，专为 Kaggle 每周 30 小时免费 `GPU T4 x2`（单次最长后台运行 12 小时，`/kaggle/working/` 硬上限 20GB）设计。

---

## 第 1 步：准备并上传 Kaggle Private Dataset（强制私有！）

1. 本地试跑或云端全量生成训练包：
   ```bash
   # 1) 全网 8 大数据源拉取（可调高 --limit）
   python business_ai/kaggle_distill_factory/01_all_web_data_harvester.py --mode kaggle_full --limit 2000

   # 2) 开源多教师蒸馏（在 .env 填入免费 MODELSCOPE_API_KEY / SILICONFLOW_API_KEY / GROQ_API_KEY 之一即可走豆包开源系 Seed-OSS-36B）
   python business_ai/kaggle_distill_factory/04_multi_teacher_distiller.py --modes cot_raft,opcd,natural_zh --limit 2000

   # 3) 6 关清洗去重 + Qwen3 双模对齐 + 黄金配比 + 一键打私密压缩包
   python business_ai/kaggle_distill_factory/03_clean_dedup_mixer.py --mode kaggle_full --target-total 20000 --package-kaggle
   ```
2. 找到产物压缩包：`business_ai/kaggle_distill_factory/data/mixed_out/leobiz_kaggle_factory_dataset.zip`（包含 `train_main.jsonl`、`train_knownpatch.jsonl`、`val.jsonl`、`test_locked.jsonl`、`simpo_pairs.jsonl`、`dataset-metadata.json`）。
3. 打开 Kaggle -> **Datasets** -> **New Dataset** -> 上传该 zip（**务必确认 Visibility = `Private`！** 严禁设为 Public）。

---

## 第 2 步：导入炼丹总控笔记本并勾选设置

1. 打开 `https://www.kaggle.com/code?import=true`，上传：
   `business_ai/kaggle_distill_factory/05_kaggle_t4_master_trainer.ipynb`
2. 确认右上角 **Share** -> 可见性为 **`Private`**。
3. 右侧 **Input -> Add Input** -> 挂载你刚建好的 Private 数据集。
4. 右侧 **Session options**：
   - **Accelerator**：选 **`GPU T4 x2`**（笔记本内部自动锁 `CUDA_VISIBLE_DEVICES=0` 单卡跑 Unsloth，避开双卡 PCIe 通信降速，速度反而更快）。
   - **Internet**：勾选 **`On`**（用于拉取开源学生基座 `unsloth/Qwen3-8B-unsloth-bnb-4bit` 与依赖）。
5. 无需改代码即可直接跑；若想开启可选阶段 3 `Dr. GRPO` 或备份到私人 Hugging Face 仓库，只需修改 Cell 1 顶部的开关（`RUN_STAGE_3_DR_GRPO = True`、`PUSH_TO_HF_PRIVATE = True`，代码已强制锁死 `private=True`）。

---

## 第 3 步：一键 `Save & Run All (Commit)` 睡觉挂机

1. 点击右上角 **Save Version** -> 选择 **`Save & Run All (Commit)`** -> 点击 **Save**（如遇人机验证手动完成一次）。
2. 提交后就可以直接关浏览器睡觉！Notebook 内置三大防爆机制：
   - **防爆 20GB 硬盘**：`HF_HOME`、`TORCH_HOME`、`UNSLOTH_COMPILE_CACHE` 及 GGUF 合并全在 `/tmp` 完成；
   - **防爆 Checkpoint**：强制 `save_total_limit=2`，仅保留最新 2 个轻量 LoRA 适配器；
   - **防 12h 强杀**：`TimeLimitCallback` 在 `11` 小时优雅保存并退出。

---

## 第 4 步：超过 12 小时如何无缝续训

1. 如果上一轮在 11 小时优雅停机，前往该 Notebook 的 **Output** 页点击 **New Dataset**（同样设为 **`Private`**），保存上一轮产生的 Checkpoint。
2. 新开一轮 Commit，把刚保存的 Private Output Dataset 也挂载到 **Input**。
3. Cell 1 会自动扫描 `/kaggle/input/` 下最新的 `checkpoint-*`，并将路径传给 `resume_from_checkpoint`，自动无缝接续剩余训练步数。

---

## 第 5 步：拉回成品 GGUF，本机 Ollama 一键上线 & 接入 `/advisor`

1. 训练完成后，在 Notebook **Output -> `exports/`** 下载以下 3 个文件到本机同一目录：
   - `LeoBiz-UD-Q4_K_XL.gguf`（若内存自动回退则为 `LeoBiz-Q4_K_M.gguf`）
   - `Modelfile`（已严格固化 Qwen3 ChatML 模板、`Stop/EOS` 与非 Greedy 采样参数 `T=0.6, top_p=0.95, top_k=20`）
   - `eval_report.md`（确认 `/think` 与 `/no_think` 自检全部通过）
2. 在该目录打开终端，执行两行命令验货：
   ```bash
   ollama create leobiz -f Modelfile
   ollama run leobiz
   ```
3. 日常使用：保持本机 Ollama 运行，`/advisor` 页面会自动优先直连 **`🟢 LeoBiz 本地专属模型`**（零数据外发、¥0 成本）；关机外出时自动切换免费云端容灾引擎。

---

### 隐私与合规提醒
- `business_ai/kaggle_distill_factory/data/`、`*.gguf`、`.env` 与 `config/my_business_constraints.md` 已全部加入 `.gitignore` 与 `.dockerignore`。
- 如需查看所有公开数据源授权清单，请见 `docs/KAGGLE_DATA_PROVENANCE.md`。
