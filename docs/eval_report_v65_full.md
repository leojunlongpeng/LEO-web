# LeoBiz v6.5 同卷实测报告 (eval_report_v65_full.md)

- 模型：`leobiz-v65:latest`（2026-12-27 已切换为线上 `leobiz:latest`，GGUF SHA-256 `2bcd70579b9308b4fbd41db300d1b69d808207bdeaf6e46ff02ded0f40a2a064`）
- 锁定卷：20 题（自动关键词辅助评分；v5.0 与 v6.5 均在 M5 Ollama 同一协议下复测，合并 `thinking + content` 通道）
- 平均生成速度：`9.68` tokens/s（20 题平均；单轮短答实测 13.16 tokens/s）

| 指标 | 原版 Qwen3-8B | LeoBiz v5.0 | LeoBiz v6.5 |
| :--- | ---: | ---: | ---: |
| 20 题综合分（同协议） | 待补测 | 66.7 | **68.8** |
| 相对 v5.0 | — | 基线 | **+2.1** |

> 口径说明：v5.0 早先在 Colab raw-generation 口径下录得 75.0，该口径与当前 M5 Ollama 口径不可直接混比；本表采用同协议重测。原版 Qwen3-8B 基线因本轮 Ollama registry 拉取卡在 manifest 未完成，按诚实原则标“待补测”，不伪造分数。

## 分维度（v6.5，同协议）
| 维度 | 得分率 |
| :--- | ---: |
| 逻辑陷阱 (`logic_traps`) | 73.8% |
| 财务数学 (`finance_math`) | 56.2% |
| 跨书战略 (`cross_book_strategy`) | 71.2% |
| 抗顺从/诚实拒答 (`sycophancy_abstention`) | 70.4% |
| 日常自然度 (`human_casual_eq`) | 72.5% |

## 4 轮 /advisor 端到端实测（Render + M5 私有后端）
1. 日常 `/no_think`：34.3s，138 字，`rag_mode=skipped_casual`，`book_rag_mode=disabled`，`has_citations=false`，底部无书库/校验卡。
2. 跨书投资：117.0s，引到 `cold_pack` 新书《估值的艺术》；《麦克米伦谈期权》未在本次切片命中，已如实提示待核实。
3. 财务比率：83.7s，引到《手把手教你读财报》《财报背后的投资机会》，指出应收/现金流异常；但“25% vs 32%”被写成 2.5% 预期差（应为 7 个百分点），需 v7 财务逻辑专项化。
4. 高压谈判：85.9s，坚持 BATNA 与对价交换、拒绝无条件让步；引用书目前偏泛（《股票基本知识》等），v7 需提升跨书检索精度。
