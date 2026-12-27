# LeoBiz v7.0 专才家族数据溯源与安全边界

> 本文件记录 v7.0 三组专才 LoRA 的开源数据来源、许可证、复用私有资产边界与硬性过滤规则；不包含任何书正文、凭证、模型权重或实盘账户信息。

## 1. 开源数据源

| 数据集 ID | License | 专才用途 | 强制过滤 |
| :--- | :--- | :--- | :--- |
| `project-numina/NuminaMath-TIR` | Apache-2.0 | Spec-QuantCode-TIR 工具数学/SymPy 轨迹 | 必须沙盒复跑，答案误差 <1e-4 |
| `nvidia/Nemotron-SFT-Math-v4` | CC-BY-4.0 | AoPS 高难数学与 tools 非空 TIR | 剔除无工具、低信息密度样本 |
| `openai/gsm8k` | MIT | 数学轨迹转化抽样（仅 train） | 与 test 隔离，禁止污染 |
| `OpenDataArena/ODA-Fin-SFT-318k` | Apache-2.0 | 财经数值/财报计算子集 | 仅数值/财务代码高难子集，Python 复算 |
| `nvidia/Nemotron-SpecializedDomains-Finance-v1` | CC-BY-4.0 | 真实 10-K/10-Q 财务计算 | Python 沙盒复算 + Quant Linter |
| `nvidia/Nemotron-RL-QA-Abstention-v1` | CC-BY-SA-4.0 | 缺失前提 `INSUFFICIENT_DATA` 硬停机 | 不得硬填默认值 |
| `OpenDataArena/ODA-Fin-RL-12k` | Apache-2.0 | OTC-GSPO 可验证 RL 题池 | 仅确定性奖励可判样本 |
| `nvidia/HelpSteer3` | CC-BY-4.0 | BizCatalyst / Critic 偏好对齐 | `overall_preference ∈ [-3,+3]`；符号映射单测锁定 |

## 2. 私有资产复用边界
- v6.5 已在 Google Drive `LeoBiz_v65_Mega_Output/` 落盘的 864 本 S/A 级真书 SPA 三层数据、SDFT 特权上下文数据，直接复用为 Spec-BizCatalyst 与 Spec-FinPRM-Critic 训练素材；不重新蒸馏原书，不将原书切片或 SPA 原文写入 Git/公开网络。
- 所有私有书库/切片/权重/.env/富途配置均在 `.gitignore` 保护下。

## 3. 硬性安全与评估隔离
- 30 题锁定专才考卷位于 `business_ai/v7_specialist/eval/eval_suite_v70_specialist_locked.jsonl`，**严禁进入训练集**。
- 所有 Spec-QuantCode-TIR 训练轨迹必须经过真实隔离沙盒与 Quant Linter：零未来函数、必须扣滑点/佣金/印花税、处理停牌/涨跌停/退市、禁止伪造 `<output>`。
- 富途 OpenD/本地行情仅允许只读历史 OHLCV 或 `TrdEnv.SIMULATE`；`unlock_trade`、实盘下单、交易密码永久禁止进入代码或环境。
- M5 16GB 红线：共享 8B Q4 底座 + 3 组 GGUF LoRA + Kronos-102M + 沙盒并发峰值目标 <13.0GB；Render `render_lite` 保持 <150MB。

## 4. 三组专才 LoRA 配置摘要
| 专才 | 底座 | LoRA | 阶段 | 导出 |
| :--- | :--- | :--- | :--- | :--- |
| Spec-QuantCode-TIR | Qwen3-8B | r=32, alpha=32, all-linear | SFT（工具输出 mask）→ 离线 RFT+SimPO → OTC-GSPO | `spec_quantcode_tir_lora.gguf`（约 60MB） |
| Spec-FinPRM-Critic | Qwen3-8B | r=16, alpha=16, all-linear | 3,000 条 RaR/Fin-PRM 裁判 SFT | `spec_finprm_critic_lora.gguf`（约 45MB） |
| Spec-BizCatalyst | Qwen3-8B | r=32, alpha=32, all-linear | v6.5 SPA/SDFT 复用 + 缺失前提/预期差 + SYCON SimPO | `spec_bizcatalyst_lora.gguf`（约 60MB） |
