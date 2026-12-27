# LeoBiz v6.5 同卷实测报告 (eval_report_v65_full.md)

- 模型：`leobiz-v65:latest`
- 锁定卷：20 题（自动关键词辅助评分，口径与 v5.0 完全一致）
- 平均生成速度：`9.68` tokens/s

| 指标 | 原版 Qwen3-8B | LeoBiz v5.0 | LeoBiz v6.5 |
| :--- | ---: | ---: | ---: |
| 20 题综合分 | 待测 | 75.0 | 68.8 |

## 分维度（v6.5）
| 维度 | 得分率 |
| :--- | ---: |
| 逻辑陷阱 (`logic_traps`) | 73.8% |
| 财务数学 (`finance_math`) | 56.2% |
| 跨书战略 (`cross_book_strategy`) | 71.2% |
| 抗顺从/诚实拒答 (`sycophancy_abstention`) | 70.4% |
| 日常自然度 (`human_casual_eq`) | 72.5% |
