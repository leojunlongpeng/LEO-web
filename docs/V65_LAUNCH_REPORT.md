# LeoBiz v6.5 上线报告（2026-12-27）

## 数据与训练
- 百度群书最终入库：667 本；原始切片 76,593；M5 hot RAG 载入 630 本有效书 / 72,889 chunks（质量 C 过滤后）；Render cold pack 667 本 / 1,995,701 bytes。
- v6.5 数据池：36,869 行（训练 36,255 + 验证 614）：
  - train_main_v65 19,855；val_v65 614；knownpatch 4,800；simpo_pairs 7,000；sdft_privileged 3,500；rl_pool 1,100。
- 本轮 L4 预算内续训（v5 LoRA warm-start r=16；max_seq=2048；ga=8）：
  - Stage1A 80 步 loss 1.1094；Stage1B SDFT 20 步 loss 0.0509；Stage1C 20 步；Stage2 SimPO 120 步 loss 0.9020。
  - Stage3 RL 因 Unsloth `unsloth_distillation_coef` 与 top_k 采样 logprobs 不兼容，被训练器自动跳过（未伪造完成）。
  - 实际 optimizer 消费样本：8×(80+20+20+120)=1,920（Stage3 为 0）。
- Stage4 Model Soup：soup_scores {0.6:52.5, 0.8:50.1, 1.0:53.0}，选择 alpha=1.0；q4_k_m GGUF 5,027,791,776 bytes；Modelfile num_ctx=16384。

## 同卷 PK
| 指标 | 原版 Qwen3-8B | LeoBiz v5.0 | LeoBiz v6.5 |
| --- | ---: | ---: | ---: |
| 20 题综合分（同协议） | 待补测 | 66.7 | 68.8 |

## 线上状态
- M5 Ollama：`OLLAMA_FLASH_ATTENTION=1`、`OLLAMA_KV_CACHE_TYPE=q8_0`、`num_ctx=16384`；`leobiz:latest` 已切 v6.5。
- 本地 `/advisor`：200；`book_rag_mode=hot_full`，72,889 chunks。
- Render `/advisor`：200；`ollama_online=true`，`book_rag_mode=cold_pack`，667 books。
- M5 内存：`llama-server` RSS 5.57–5.98 GB；Ollama serve 0.01–0.02 GB；proxy/watchdog/ssh 合计约 0.02 GB；总 AI RSS 约 6.0 GB（<13 GB 红线）。
- tokens/s：20 题平均 9.68；短答实测 13.16 tok/s @16k context。
- 测试：`pytest` 61 passed；`privacy_audit.py` 8/8。
- Colab：训练完成后运行时已断开，未再连接；v7.0 训练未提交，等待用户“测完了，开炼 v7.0”。
