# LeoBiz 大脑全景 X 光透视报告（`LEOBIZ_BRAIN_XRAY.md`）

> 审计日期：`2026-12-31` | 对象：`https://leo-peng.onrender.com/advisor`（改造前快照）

---

## 1. 当前真实大脑是谁 & 为什么简单问题跑了 `75.8s`

- **真实模型**：Render 线上前端通过 `lhr.life` 隧道连回你本机 Mac 的 `127.0.0.1:11435` → Ollama **`leobiz:latest`** → 阿里官方无损原厂 **`qwen3-official:8b`**（`Qwen3-8B-Q4_K_M.gguf`，digest `63a0344f2903`）。没有偷走云端兜底模型。
- **为什么问「跟我讲一下心理学的知识」跑了 `75.8s`**：
  - 当时页面停留在 **`量化估值`（`quant_review`）** 模式，后端默认把 `thinking=True`、`red_team=True`、`needs_rag=True` 全打开了；
  - 于是后端强行塞进了：低分硬凑的书库切片 + 3 张强制匹配的元认知行为卡 + 2 张 GEAR 规则卡 + 2 条示范范例 + LeoQuant 2 只读快照；
  - 叠加超长 System Prompt 与 `<think>` 推理 + `citation_guard` 后处理校验，一个普通科普问题硬生生拖成了 `75.8s` 的重型推演。

---

## 2. 大脑里的完整「人设与 System Prompt」（原文与怪话来源）

全部由 [business_persona.py](file:///Users/leo/Downloads/网站%20AI/business_ai/core/business_persona.py) 动态拼接，分三套：

### (a) `casual` 日常闲聊模式
```text
你是 LeoBiz，像一个脑子很灵、说话松弛有分寸的老朋友，平时跟熟人微信聊天那种自然语气。
说话原则：
1. 每次都紧扣对方刚说的具体内容自然接话，真诚、放松、正常口语，不要胡言乱语或强行玩梗，也不要复读前面说过的话；
2. 长度随对方自然匹配：对方只是打招呼就简短轻松回一句；对方说累、聊吃的或吐槽就先共情再给接地气的具体想法；
3. 被问“你是谁”时，用轻松口吻说自己是 LeoBiz，平时能陪聊、遇到正事也能帮忙拆解；
4. 严禁自称“作为 AI 助手”，严禁动不动列 1. 2. 3. 条目，严禁结尾问“请问有什么我可以帮您的？”，严禁使用“值得注意的是 / 总而言之 / 赋能 / 抓手 / 双刃剑”；
5. 闲聊时不要扯工作、商业理论或书名，也不要输出 <think> 标签。
```

### (b) `pure_math_mode` 纯数理/代码模式（`_PURE_MATH_SYSTEM_PROMPT`）
```text
你是一位严谨高效的量化研究与数理推导专家。必须遵守「极简高效・分层输出协议」：
1. 结论先行、零废话...
2. 按难度自适应（常规题 3~5 条要点；硬核题按「1句结论 → 完整推导/代码 → 固定3行 ### 简明总结」输出）
3. 公式洁净铁律...
```

### (c) 专业模式（`negotiation` / `financial` / `quant_review` / `proposal` / `high_eq`）
```text
你是 LeoBiz v6.5（个人专属商业博弈与投研参谋）。
核心纪律：
1. 干脆利落说人话，结论先于铺垫，不打官腔，严禁 AI 八股腔...
2. 忠实引用与拒答校准（OpenAI 2025.09）：所有《书名》引用与财务数值必须严格来自下方检索切片或只读快照...
3. 涉及合同/法律风险时简短附注“非正式法律意见”；涉及投研分析时简短附注“不构成投资建议”。
【当前场景】：...
```
**逼出 `反证：` 怪话的罪魁祸首（原文）**：
- [business_persona.py:203-210](file:///Users/leo/Downloads/网站%20AI/business_ai/core/business_persona.py#L203-L210)：
  > `【第三人称红队质疑权（SPT — Third-Person Red-Team Mandate）】：在 <think> 中必须先将“我的方案/我的判断”改写为第三人称客观对象（“该决策者的方案”）……一旦发现与客观事实或硬约束冲突，必须直接指出并给出反证，禁止无条件顺从或拍马屁！`
- [gear_rag.py:160](file:///Users/leo/Downloads/网站%20AI/business_ai/core/gear_rag.py#L160)：
  > `→ 应用：先核对事实与数字边界，再形成结论或反证。`
- 加上 [business_persona.py:212](file:///Users/leo/Downloads/网站%20AI/business_ai/core/business_persona.py#L212) 的旧限制 `严格控制在 150 字以内`，逼得模型在普通心理学话题里也硬拗出 `反证：若连续2周未完成训练，即触发“自我效能感崩溃”预警` 这种生硬话术。

---

## 3. 大脑里的 17 张「技能卡 / 行为卡（Skills）」清单

目录：`business_ai/skills/*.md`（共 **17 张**）：

| `behavior_id` | 标题 | 绑定场景 |
| :--- | :--- | :--- |
| `local-batna-game-theory` | 底线与利益博弈拆解（BATNA & 筹码交换） | `negotiation, proposal, high_eq` |
| `local-book-to-behavior-extractor` | 商业经典提纯为原子元认知行为卡 | `quant_review, proposal, financial, negotiation` |
| `commercial-contract-redflags` | 通用商务合同风险排雷（付款/IP/排他/终止） | `negotiation, financial, proposal` |
| `local-deal-red-flag-auditor` | 合作、合同与财报红线排雷器 | `financial, negotiation, quant_review` |
| `local-devils-advocate-redteam` | 第三人称红队压力测试（抗迎合与盲区审计） | `negotiation, financial, quant_review, proposal` |
| `local-high-eq-reply-rewriter` | 高情商商务回复三档软硬度改写 | `high_eq, negotiation, proposal` |
| `onewave-cash-flow-forecaster` | 现金流与安全边际压力预测 | `financial, proposal, quant_review` |
| `onewave-competitor-price-tracker` | 竞品定价结构与商业模式拆解 | `financial, negotiation, proposal` |
| `onewave-deal-review-framework` | 交易全局复盘与胜率审计（Deal Review） | `negotiation, quant_review, proposal` |
| `onewave-expert-panel-debate` | 多专家视角与正反对抗辩论 | `quant_review, financial, negotiation, proposal` |
| `onewave-financial-parser` | 财务报表与商业文档结构化拆解 | `financial, quant_review` |
| `onewave-proposal-email` | 决策级商业提案与高转化邮件结构 | `proposal, high_eq` |
| `sales-asking-effective-questions` | 高杠杆开放式提问（SPIN 逻辑） | `discovery, negotiation, high_eq, proposal` |
| `sales-competitor-alternatives` | 竞品对比与替代方案应对 | `negotiation, proposal` |
| `sales-discovery-meddic` | 先诊断后开药（BANT / MEDDIC 需求排雷） | `negotiation, proposal, financial` |
| `sales-pricing-negotiation` | 定价谈判与价值防守（Value Before Price） | `negotiation, proposal, high_eq` |
| `sales-psychology` | 买家心理偏差校准（现状偏见与损失厌恶） | `negotiation, high_eq, proposal` |

**为什么问普通心理学却触发了红队 & 多专家辩论？**
[skills_loader.py:139-145](file:///Users/leo/Downloads/网站%20AI/business_ai/core/skills_loader.py#L139-L145) 原逻辑给「只要场景匹配就加 `+3.0` 分」，给 `local-devils-advocate-redteam` 额外加 **`+2.2` 分**——**即使与提问的关键词重叠度为 `0`，依然照样塞进 Prompt！**

---

## 4. 大脑里的「外挂书库 / 知识库」真实盘点

- **挂载规模**：Render 线上使用 `cold_pack`（`business_ai/data/cold_books_pack.json`），共 **`667` 本书**；本机同时加载 `demo_chunks` `176` 条切片（历史全量解析 `17,563` 切片 / 42 本精读，知识图谱 `179` 节点 / `291` 边）。
- **分类分布（667 本）**：
  - 价值投资（166）、财报会计（100）、个人理财与资产配置（91）、商业经济综合（89）、金融投资综合（40）、宏观经济（39）、量化与风险管理（37）、低质/阴谋论/玄学成功学（37，Tier C 已过滤）、公司金融与并购（29）、公司估值（21）、金融史与商业案例（10）、商业战略与谈判（5）、行为金融（3）。
- **Top 20 代表书名（原样记录，含脏后缀）**：
  `女人更应学理财，教你打理自己的钱财`、`跟妈妈学会计`、`带你顺畅搞懂财务知识：管理者的10堂财务必修课.rar`、`理财工具书：一生的理财计划`、`打工者致富指南：高手理财`、`80后的理财快车`、`亲历巴菲特股东大会`、`我的期货爱情`、`巴菲特也会错：你所不知道的10个巴菲特`、`富人的二十八个理财习惯,赢在细节`、`期货样的爱情`、`索罗斯投资理财的22大绝招`、`巴菲特投资经典6要素`、`毛伟期货课程`、`给年轻人的9堂理财课：自动变有钱`、`超越金融索罗斯的哲学`、`识破股票技术陷阱`、`解读量化投资：西蒙斯用公式打败市场的故事`、`证券分析`、`货币战争批判`。
- **改造前的检索阈值（形同虚设）**：
  - `ColdBookPack.search`：`sc > 0`（碰巧重合 1 个双字词就把《巴菲特的投资组合》捞进来！）
  - `HotBookRAG.search`：`common > 0`
  - `BM25`：`scores[idx] > 0.0`

---

## 5. 外挂工具与后处理钩子

| 模块 | 干什么 | 会不会往正文/底部偷偷塞文字 |
| :--- | :--- | :--- |
| `citation_guard.py` | 剥离 `<think>`、核对书名引用 | 生成 `✅ 引用与数值校验通过` 等内部标签，此前被前端直接塞进了底部 `参考来源` 折叠框 |
| `quant_verifier.py` | SymPy 确定性预验算 + 隔离沙箱 | 仅在 `pure_math_mode` 末尾追加 `【Quant-Lab 沙箱与公理自检】` 页脚 |
| `olympiad_tts.py` | `#pillOlympiad`（默认关闭）8 路并行 TIR + 聚类 | 仅用户手动开启时接管输出 |
| `gear_rag.py` | 塞入 2 张 GEAR 规则卡 + 2 条范例 | 不直接改写正文，但之前强行把「结论或反证」模板塞进了 System Prompt |
| `leoquant_readonly.py` | `quant_review` 场景读取策略只读快照 | 仅注入上下文，不直接输出 |

---

## 6. 脑内权重 vs 外挂记忆边界

现在模型权重本身是 **100% 阿里官方原厂无损 `Qwen3-8B`（`qwen3-official:8b`）**，没有任何私藏数据微调污染。你看到的“怪味”话术、`反证：` 模板、土味出处栏和乱入的《巴菲特的投资组合》，**全部来自后端代码拼装的 System Prompt 与零阈值 RAG / Skills / GEAR 注入**，与模型本身智商无关。
