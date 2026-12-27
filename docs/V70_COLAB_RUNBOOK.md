# LeoBiz v7.0 专才家族 Colab 运行手册（待 v6.5 完工后执行）

## 0. 前置闸门（必须全部满足才占用 GPU）
1. v6.5 已产出 `eval_report_v65.md` + `LeoBiz-8B-v65*` GGUF，并完成 M5 换脑/验收；v6.5 Colab 训练进程已退出。
2. 百度 P2 大部头 16:08 自动收口完成，本地 864 本 S/A 资产已安全归档，临时文件/Token 已清理。
3. `privacy_audit.py` 8/8 PASS；`/advisor`、`/leo`、`/study`、`/buffett`、`/chart`、`/hk-harbour`、`/fart-raft` 均绿灯。

## 1. 云端目录
- 输出根：`/content/drive/MyDrive/LeoBiz_v70_Specialist_Output/`
- 适配器：`adapters/{spec_quantcode_tir,spec_finprm_critic,spec_bizcatalyst}/`
- 数据：`datasets/`（streaming 拉取，不落 M5 磁盘）
- 日志：`v70_<specialist>.log`

## 2. 训练顺序（严格）
1. **Spec-QuantCode-TIR**（r=32, all-linear）：SFT（屏蔽 user 与 `<output>`）→ 离线 RFT + SimPO（cpo_alpha=0, beta=2.0）→ OTC-GSPO（sequence/dr_grpo, 150-250 步, r=8）。
2. **Spec-FinPRM-Critic**（r=16, all-linear）：3,000 条 Fin-PRM/RaR 裁判 SFT，约 45MB GGUF。
3. **Spec-BizCatalyst**（r=32, all-linear）：直接复用 v6.5 SPA/SDFT + 2,000 缺失前提 + 2,000 预期差 + SYCON 红队 SimPO。

命令入口（云端）：
```bash
python3 /content/v70/colab_v70_specialist_trainer.py --specialist spec_quantcode_tir
python3 /content/v70/colab_v70_specialist_trainer.py --specialist spec_finprm_critic
python3 /content/v70/colab_v70_specialist_trainer.py --specialist spec_bizcatalyst
```

## 3. 双形态导出
- 保留 PEFT 适配器目录（`peft_final/`）。
- 转 GGUF LoRA：
```bash
python3 convert_lora_to_gguf.py \
  --base /content/v70/base/leobiz-qwen3-8b-q4_k_m.gguf \
  --lora /content/drive/MyDrive/LeoBiz_v70_Specialist_Output/adapters/spec_quantcode_tir/stage1_sft/peft_final \
  --outfile /content/drive/MyDrive/LeoBiz_v70_Specialist_Output/adapters/spec_quantcode_tir_lora.gguf \
  --outtype f16
```
- 另留一份独立合并 Q4_K_M 备选；3 个 GGUF LoRA 合计约 165MB。

## 4. M5 回传与验收
1. 通过一次性随机 Token 临时通道拉回 M5（传完即焚），SHA-256 校验，放入 `business_ai/v7_specialist/adapters/`（gitignored）。
2. 运行 `python3 -m business_ai.v7_specialist.eval.run_v70_specialist_eval --responses ...` 生成三代同卷 PK 报告。
3. 启动 `start_multilora_server.sh` + Kronos-102M + 沙盒，压测 4 项验收：RSS < 13.0GB、零重度 Swap、tokens/s、30 题指标。
4. 确认全部通过后再 Commit & Push；严禁提交私有书库、权重、凭证与富途实盘配置。
