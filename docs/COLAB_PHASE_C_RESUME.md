# LeoBiz v5.0 · Colab Phase C 断点续跑

> 适用：Phase A（999 synth + 334 SimPO）与 Phase B（6180/191/20/2834）已落盘，
> 只需要修复 TRL 1.20 参数并续跑 Phase C 的情况。

## 已修复的兼容问题

`business_ai/kaggle_distill_factory/08_colab_v50_cloud_pipeline.py` 现在兼容 TRL 1.20：

1. `SFTConfig(max_seq_length=...)` → 自动探测并使用 `max_length=...`（旧版仍回退 `max_seq_length`）。
2. `SFTTrainer(tokenizer=...)` → 自动映射为 `processing_class=...`（TRL 1.20 已移除 `tokenizer` 参数）。
3. `CPOConfig(max_prompt_length=...)` → 移除（TRL 1.20 的 `CPOConfig` 只使用 `max_length`）。
4. transformers 5.x 的 `apply_chat_template(tokenize=True)` 返回 `BatchEncoding`，评测段已显式取 `input_ids` / `attention_mask`。
5. `SFTConfig` 的 `eval_steps=100` 与 `save_steps=200` 已对齐，避免 `load_best_model_at_end=True` 触发 transformers 的整除校验错误。
6. Stage 1A / 1B / 2 自动探测 `checkpoint-*` 并用 `resume_from_checkpoint` 续跑，Colab 中断后可少跑很多。
7. 新增 `--phase {all,a,b,c}` 与 `--skip-install`：

```bash
# 只续跑 Phase C，不重跑 45 分钟 Phase A / Phase B
python /content/v50/08_colab_v50_cloud_pipeline.py --phase c
```

## 方法 A：上传修复后的脚本（推荐）

把本机 `/Users/leo/Downloads/网站 AI/business_ai/kaggle_distill_factory/08_colab_v50_cloud_pipeline.py`
上传覆盖到 Colab 的 `/content/v50/08_colab_v50_cloud_pipeline.py`，然后在 Colab 执行：

```bash
!python /content/v50/08_colab_v50_cloud_pipeline.py --phase c
```

脚本会校验四个 Phase C 输入：

- `/content/drive/MyDrive/LeoBiz_v50_Full_Output/datasets/train_main.jsonl`
- `/content/drive/MyDrive/LeoBiz_v50_Full_Output/datasets/val.jsonl`
- `/content/drive/MyDrive/LeoBiz_v50_Full_Output/datasets/train_knownpatch.jsonl`
- `/content/drive/MyDrive/LeoBiz_v50_Full_Output/datasets/simpo_pairs.jsonl`

## 方法 B：不上传文件，直接给现有 Colab 脚本打兼容补丁

在 Colab 新单元执行（不会重跑 Phase A/B，直接加载现有脚本并调用 Phase C）：

```python
import importlib.util, sys

# 1) TRL 1.20 兼容层（只影响当前 Python 进程）
import trl
from trl import SFTConfig as _OrigSFTConfig, SFTTrainer as _OrigSFTTrainer

class SFTConfig(_OrigSFTConfig):
    def __init__(self, *args, **kwargs):
        if "max_seq_length" in kwargs and "max_length" not in kwargs:
            kwargs["max_length"] = kwargs.pop("max_seq_length")
        super().__init__(*args, **kwargs)

class SFTTrainer(_OrigSFTTrainer):
    def __init__(self, *args, **kwargs):
        if "tokenizer" in kwargs and "processing_class" not in kwargs:
            kwargs["processing_class"] = kwargs.pop("tokenizer")
        super().__init__(*args, **kwargs)

trl.SFTConfig = SFTConfig
trl.SFTTrainer = SFTTrainer

try:
    import trl.experimental.cpo as cpo_mod
    from trl.experimental.cpo import CPOConfig as _OrigCPOConfig

    class CPOConfig(_OrigCPOConfig):
        def __init__(self, *args, **kwargs):
            kwargs.pop("max_prompt_length", None)
            super().__init__(*args, **kwargs)

    cpo_mod.CPOConfig = CPOConfig
    if hasattr(trl, "CPOConfig"):
        trl.CPOConfig = CPOConfig
except Exception as exc:
    print("CPO compat shim skipped:", exc)

# 2) 加载现有脚本但跳过 main()（因此不会重跑 Phase A/B）
script = "/content/v50/08_colab_v50_cloud_pipeline.py"
spec = importlib.util.spec_from_file_location("leobiz_v50_pipeline", script)
mod = importlib.util.module_from_spec(spec)
sys.modules["leobiz_v50_pipeline"] = mod
spec.loader.exec_module(mod)

mod._require_phase_c_inputs()
cfg = mod.detect_gpu_profile()
mod.phase_c_smoke_and_train(cfg)
```

> 注意：方法 B 依赖当前 Colab 运行时里已装好 unsloth / trl / datasets。
> 如果运行时曾重启，请先执行：
> `!pip install -q --no-cache-dir unsloth unsloth-zoo "datasets>=3.4.1,<5.0.0" "trl>=0.15.0" peft bitsandbytes accelerate`
