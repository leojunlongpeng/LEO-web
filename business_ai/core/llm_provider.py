from __future__ import annotations

import json
import time
from typing import Any, Dict, Generator, List

import httpx

from business_ai.core.config import AdvisorSettings, get_settings


def check_ollama_health(settings: AdvisorSettings | None = None, timeout: float = 3.0) -> Dict[str, Any]:
    cfg = settings or get_settings()
    try:
        with httpx.Client(timeout=timeout) as client:
            resp = client.get(f"{cfg.ollama_base_url}/api/tags")
            if resp.status_code == 200:
                models = [m.get("name", "") for m in (resp.json().get("models") or [])]
                has_leobiz = any(cfg.ollama_model.lower() in m.lower() for m in models)
                return {
                    "online": True,
                    "has_target_model": has_leobiz,
                    "model": cfg.ollama_model if has_leobiz else (models[0] if models else cfg.ollama_model),
                    "models": models[:8],
                }
    except Exception:
        pass
    return {"online": False, "has_target_model": False, "model": cfg.ollama_model, "models": []}


def get_engine_status(settings: AdvisorSettings | None = None) -> Dict[str, Any]:
    cfg = settings or get_settings()
    ollama = check_ollama_health(cfg, timeout=1.5)
    if ollama["online"]:
        tier = "track_a_ollama"
        label = "🟢 LeoBiz 本地专属模型"
        privacy = "local_private"
    elif cfg.has_cf_ai:
        tier = "track_b_cf_zdr"
        label = "🟡 免费云端容灾引擎（CF 零留存）"
        privacy = "zero_data_retention"
    elif cfg.has_standard_free_llm:
        tier = "track_b_standard_free"
        label = "🟡 免费云端容灾引擎（非零留存）"
        privacy = "standard_free"
    else:
        tier = "offline_grounded"
        label = "🔵 离线检索推演模式（未接外部 LLM Key）"
        privacy = "local_private"

    return {
        "tier": tier,
        "label": label,
        "privacy": privacy,
        "ollama_online": ollama["online"],
        "ollama_model": ollama["model"],
        "cf_zdr_configured": cfg.has_cf_ai,
        "standard_free_configured": cfg.has_standard_free_llm,
        "deploy_mode": cfg.deploy_mode,
    }


def _stream_openai_compat(
    base_url: str,
    api_key: str,
    model: str,
    messages: List[Dict[str, str]],
    temperature: float,
    timeout: float = 45.0,
) -> Generator[str, None, None]:
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    payload = {"model": model, "messages": messages, "stream": True, "temperature": temperature}
    with httpx.Client(timeout=timeout) as client:
        with client.stream("POST", f"{base_url.rstrip('/')}/chat/completions", headers=headers, json=payload) as resp:
            resp.raise_for_status()
            for line in resp.iter_lines():
                if not line or not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    obj = json.loads(data_str)
                    delta = ((obj.get("choices") or [{}])[0].get("delta") or {}).get("content")
                    if delta:
                        yield delta
                except Exception:
                    continue


def _stream_ollama(
    cfg: AdvisorSettings,
    messages: List[Dict[str, str]],
    temperature: float,
) -> Generator[str, None, None]:
    payload = {
        "model": cfg.ollama_model,
        "messages": messages,
        "stream": True,
        "options": {"temperature": temperature, "top_p": 0.95, "top_k": 20},
    }
    with httpx.Client(timeout=60.0) as client:
        with client.stream("POST", f"{cfg.ollama_base_url}/api/chat", json=payload) as resp:
            resp.raise_for_status()
            for line in resp.iter_lines():
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                    content = (obj.get("message") or {}).get("content")
                    if content:
                        yield content
                except Exception:
                    continue


def _stream_cf_ai(
    cfg: AdvisorSettings,
    messages: List[Dict[str, str]],
    temperature: float,
) -> Generator[str, None, None]:
    url = (
        f"https://api.cloudflare.com/client/v4/accounts/"
        f"{cfg.cf_account_id}/ai/run/{cfg.cf_chat_model}"
    )
    with httpx.Client(timeout=45.0) as client:
        resp = client.post(
            url,
            headers={"Authorization": f"Bearer {cfg.cf_api_token}"},
            json={"messages": messages, "temperature": temperature, "stream": False},
        )
        resp.raise_for_status()
        data = resp.json()
        text = ((data.get("result") or {}).get("response")) or ""
        for i in range(0, len(text), 24):
            yield text[i : i + 24]
            time.sleep(0.01)


def _build_offline_grounded_reply(
    query: str,
    scenario: str,
    enable_thinking: bool,
    red_team_mode: bool,
    retrieved_chunks: List[Dict[str, Any]],
    ppr_paths: List[Dict[str, Any]],
    skill_cards: List[Dict[str, Any]],
    leoquant_snapshot: Dict[str, Any],
) -> Tuple[str, str]:
    """Deterministic grounded local synthesis used when no external LLM / Ollama is active."""
    if scenario == "casual":
        return (
            "",
            (
                f"刚开完会放松一下挺好的！听起来今天节奏挺充实。\n\n"
                f"你刚聊到「{query[:60]}」——我这边随时在，不聊工作的时候不用端着。"
                f"想复盘点有意思的事、聊部电影，还是单纯放空吐槽两句？\n\n"
                f"*（当前为离线检索演示引擎；接通本机 Ollama 或 Cloudflare Workers AI 后自动切换实时大模型对话。）*"
            ),
        )

    think_lines = []
    if enable_thinking:
        if red_team_mode:
            think_lines.append(
                f"【第三人称红队独立审计（SPT）】将该请求视为独立商业决策样本审视：决策者当前提出「{query[:90]}」。"
                "先剥离情绪与迎合冲动，检查是否存在无对价让步、沉没成本绑定、风险不对称或缺乏事实依据的假设。"
            )
        else:
            think_lines.append(
                f"【情境拆解】场景={scenario}，已检索 {len(retrieved_chunks)} 段书库切片、"
                f"{len(ppr_paths)} 条 PPR 跨书路径与 {len(skill_cards)} 张元认知行为卡。"
            )
        if skill_cards:
            think_lines.append(
                "拟调用行为卡：" + "、".join(f"{s['title']}({s['behavior_id']})" for s in skill_cards[:3]) + "。"
            )
        if ppr_paths:
            think_lines.append("跨书图谱证据路径：" + ppr_paths[0]["path_text"] + "。")

    body: List[str] = []
    if scenario == "negotiation":
        body.append("### 结论先行：不要无条件让步，先锁死对价与边界")
        if red_team_mode:
            body.append(
                "- **红队直接指出盲区**：如果现在因为怕丢单就一口答应降价或白送范围，等于向对手方发出“底线可击穿”的信号，后续回款和二期续约都会更被动。"
            )
        body.append(
            "- **BATNA 与交换铁律**：任何折让必须绑定可验证交换（缩小 V1 交付范围、提高首付定金比例、缩短账期或锁定书面保底采购量），绝不把口头“以后再给大单”算成现期折扣。"
        )
        body.append("\n### 三档可复制回应话术（高情商不软弱）")
        body.append("```text\n【温和缓冲档】\n张总好，非常理解贵司对当前预算节奏的考量。我们把完整范围拆分成了标准版和精简版 V1：预算紧张的话可以先落地核心模块，效果验证后再按需扩展二期，这样既控风险又不影响上线。\n```")
        body.append("```text\n【专业坚定档 · 推荐】\n张总好，标准报价对应完整交付范围与风险兜底。若本阶段需下调预算，我们可以二选一：① 保持总价不变，将非核心功能移至二期；② 按精简范围执行并保持定金与里程碑付款条款不变。您看哪种更贴合贵司本季度审批？\n```")
        body.append("```text\n【强硬止损档】\n感谢贵司坦诚沟通。当前价格已接近覆盖交付成本与质保边界，在无范围缩减或付款条件优化的前提下我们无法继续下调或免费增项。若预算暂时无法匹配，建议先暂缓本次合作，待条件对齐再启动。\n```")
    elif scenario == "high_eq":
        body.append("### 三档软硬度可复制话术")
        body.append("```text\n【温和缓冲档】\n您好，刚才仔细核对了您的建议，我这边结合当前排期做了两套更稳妥的方案，您方便时看一眼哪套更省心？\n```")
        body.append("```text\n【专业坚定档 · 推荐】\n收到您的反馈。为了保证最终交付质量与时间节点，核心范围与既定付款/验收节点需要保持一致；如有新增需求，我整理了独立排期和报价供您拍板。\n```")
        body.append("```text\n【强硬止损档】\n目前条件已触及我们的合规与成本底线，无法按现有要求推进。请在约定时间前确认是否按标准协议执行，逾期我们将先释放对应排期资源。\n```")
    elif scenario == "quant_review" and leoquant_snapshot.get("available"):
        reg = leoquant_snapshot.get("regime") or {}
        exp = leoquant_snapshot.get("exposure") or {}
        picks = leoquant_snapshot.get("selected_picks") or []
        body.append(f"### LeoQuant 2 只读快照复盘（信号日：{leoquant_snapshot.get('signal_date')}）")
        body.append(
            f"- **大势环境**：NDX 收盘 `{reg.get('ndx_close')}`，QQQ_MA150 `{reg.get('qqq_ma_level')}`，"
            f"`in_bear_200={reg.get('in_bear_200')}`，`qqq_uptrend_150={reg.get('qqq_uptrend_150')}`。"
        )
        body.append(
            f"- **目标敞口**：`total_gross={exp.get('total_gross')}`（`tech_gross={exp.get('tech_gross')}`、"
            f"`qqq_gross={exp.get('qqq_gross')}`、`safe_gross={exp.get('safe_gross')}`）；"
            f"评分池 `{exp.get('n_scored_tech')}` 只，入选 `{exp.get('n_selected')}` 只，否决 `{exp.get('de_veto_count')}` 只。"
        )
        if picks:
            top_rows = [
                f"| {p.get('ticker')} | {p.get('theme')} | {float(p.get('target_weight') or 0)*100:.2f}% | {p.get('price')} | {p.get('score')} |"
                for p in picks[:5]
            ]
            body.append("\n| 代码 | 主题 | 目标权重 | 价格 | 评分 |\n| :--- | :--- | ---: | ---: | ---: |\n" + "\n".join(top_rows))
        body.append("\n> *风险提示：以上仅作量化只读快照复盘参考，不构成任何投资建议。*")
    elif scenario == "financial":
        body.append("### 结构化财报/合作排雷框架（证据不足先拒答）")
        body.append(
            "- 当前未接入特定公司的原始三表文件或 SEC EDGAR 实时报表，**现有证据不足，无法给出具体财务比率结论**。"
        )
        body.append("- **建议优先核验清单**：① 经营现金流净额与归母净利润是否背离；② 应收账款增速是否显著高于营收增速；③ 毛利率变动与非经常性收益占比；④ 关联交易与短债偿付缺口。")
    else:
        body.append("### 决策级执行建议")
        body.append("- **先定结论与边界**：前 3 行讲清目标收益、交付清单与明确不包含项，防止后期范围蔓延。")
        body.append("- **红队反查**：先假设该方案半年后失败，反推最致命的 2 个卡点并设计低成本试点验证。")

    # Grounded citations strictly from retrieved chunks
    if retrieved_chunks:
        body.append("\n### 书库与跨书依据")
        for ch in retrieved_chunks[:3]:
            body.append(f"- 《{ch.get('book_title')}》（{ch.get('chapter', '')}）：{ch.get('text', '')[:120]}…")

    if ppr_paths:
        body.append("\n- **跨书 PPR 图谱路径**：`" + ppr_paths[0]["path_text"] + "`")

    if scenario in {"negotiation", "proposal"}:
        body.append("\n> *免责声明：商业条款排雷建议仅作参考，不构成正式法律意见。*")

    return "\n".join(think_lines), "\n".join(body)


def stream_llm_response(
    messages: List[Dict[str, str]],
    query: str,
    scenario: str,
    enable_thinking: bool,
    red_team_mode: bool,
    high_privacy_lock: bool,
    confirm_non_zdr_fallback: bool,
    retrieved_chunks: List[Dict[str, Any]],
    ppr_paths: List[Dict[str, Any]],
    skill_cards: List[Dict[str, Any]],
    leoquant_snapshot: Dict[str, Any],
    settings: AdvisorSettings | None = None,
) -> Generator[Dict[str, Any], None, None]:
    """Yield structured events: {type: 'engine'|'thinking_raw'|'chunk'|'privacy_gate', ...}."""
    cfg = settings or get_settings()
    temperature = 0.7 if scenario == "casual" else 0.6

    # 1. Track A: Local Ollama (strictly private & fastest)
    ollama = check_ollama_health(cfg, timeout=3.0)
    if ollama["online"] and ollama["has_target_model"]:
        yield {"type": "engine", "tier": "track_a_ollama", "label": "🟢 LeoBiz 本地专属模型", "privacy": "local_private"}
        try:
            for tok in _stream_ollama(cfg, messages, temperature):
                yield {"type": "chunk", "text": tok}
            return
        except Exception:
            pass

    # 2. Track B1: Cloudflare Workers AI (Zero Data Retention)
    if cfg.has_cf_ai:
        yield {
            "type": "engine",
            "tier": "track_b_cf_zdr",
            "label": "🟡 免费云端容灾引擎（CF 零留存）",
            "privacy": "zero_data_retention",
        }
        try:
            for tok in _stream_cf_ai(cfg, messages, temperature):
                yield {"type": "chunk", "text": tok}
            return
        except Exception:
            pass

    # 3. Track B2: Standard free cloud APIs (privacy-gated!)
    providers = []
    if cfg.modelscope_api_key:
        providers.append(("ModelScope", "https://api-inference.modelscope.cn/v1", cfg.modelscope_api_key, "Qwen/Qwen2.5-72B-Instruct"))
    if cfg.groq_api_key:
        providers.append(("Groq", "https://api.groq.com/openai/v1", cfg.groq_api_key, "qwen/qwen3-32b"))
    if cfg.cerebras_api_key:
        providers.append(("Cerebras", "https://api.cerebras.ai/v1", cfg.cerebras_api_key, "qwen-3-32b"))
    if cfg.openrouter_api_key:
        providers.append(("OpenRouter :free", "https://openrouter.ai/api/v1", cfg.openrouter_api_key, "qwen/qwen3-32b:free"))

    if providers:
        if high_privacy_lock and not confirm_non_zdr_fallback:
            yield {
                "type": "privacy_gate",
                "available_providers": [p[0] for p in providers],
                "message": (
                    "当前开启了【高敏私密锁】，但本机 Ollama 与零留存云端（Cloudflare Workers AI）暂不可用。"
                    f"仅剩标准免费层端点（{' / '.join(p[0] for p in providers)}），可能存在数据留存或训练风险。"
                    "请确认脱敏后继续，或取消发送并启动本机 Ollama。"
                ),
            }
            return
        for name, url, key, model in providers:
            yield {
                "type": "engine",
                "tier": "track_b_standard_free",
                "label": f"🟡 免费云端容灾（{name}）",
                "privacy": "standard_free",
            }
            try:
                for tok in _stream_openai_compat(url, key, model, messages, temperature):
                    yield {"type": "chunk", "text": tok}
                return
            except Exception:
                continue

    # 4. Offline Grounded Synthesis Fallback (guaranteed zero deadlock, zero data leak)
    yield {
        "type": "engine",
        "tier": "offline_grounded",
        "label": "🔵 离线检索推演模式（本地零外发）",
        "privacy": "local_private",
    }
    think_text, body_text = _build_offline_grounded_reply(
        query=query,
        scenario=scenario,
        enable_thinking=enable_thinking,
        red_team_mode=red_team_mode,
        retrieved_chunks=retrieved_chunks,
        ppr_paths=ppr_paths,
        skill_cards=skill_cards,
        leoquant_snapshot=leoquant_snapshot,
    )
    if think_text:
        yield {"type": "chunk", "text": f"<think>\n{think_text}\n</think>\n\n"}
    for i in range(0, len(body_text), 28):
        yield {"type": "chunk", "text": body_text[i : i + 28]}
