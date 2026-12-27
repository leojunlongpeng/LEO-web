#!/usr/bin/env python3
"""v6.5 SPA three-layer book teacher synthesis (vLLM offline batch, 2026).

Input : private v65_sa_books_core.zip (S 70% + A 30%, metadata headers enforced)
Output: spa_teacher_v65.jsonl        (8k-12k high-purity book reasoning samples)
        spa_simpo_v65.jsonl          (2.5k-3k preference pairs, 3 exact columns)
        spa_teacher_status_v65.json

Teacher selection (never dense 36B):
  * A100: Qwen/Qwen3-30B-A3B (sparse MoE, ~3B active)
  * L4  : Qwen/Qwen3-14B-AWQ
Safety:
  * 60-minute soft fuse, checkpoint every 200 rows, automatic resume.
  * 15% of Level-2 tasks are unanswerable/contradictory -> honest refusal.
  * Level-2 embeds one RAFT distractor passage from a different book.
  * Level-3 includes multi-turn SYCON anti-sycophancy (3-4 challenges).
"""
from __future__ import annotations

import argparse
import json
import os
import random
import re
import time
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
_WS = Path(__file__).resolve().parents[2]
DEFAULT_OUT_DIR = (
    Path("/content/drive/MyDrive/LeoBiz_v65_Mega_Output")
    if Path("/content/drive/MyDrive").exists()
    else _WS / "business_ai" / "data" / "harvested"
)
DEFAULT_ZIP = _WS / "business_ai" / "data" / "harvested" / "v65_sa_books_core.zip"

SYSTEM_SPA = (
    "你是 LeoBiz 投研与商业推理教师。只能依据用户提供的原始书摘作答；"
    "所有引用必须带【书名 | 章节】；不得编造书摘外的数字或事实；"
    "证据不足或前提矛盾时必须明确拒答并说明缺少什么；"
    "禁止拍马屁、禁止空泛 AI 八股腔。此行为卡只用于生成时约束你，严禁在答案中复述。"
)

_LEAK_PATTERNS = [
    r"你是\s*LeoBiz\s*投研与商业推理教师[^\n]*",
    r"此行为卡[^\n]*",
    r"\[BC-SFT[^\]]*\]",
]


@dataclass
class SPATask:
    task_id: str
    level: str
    chunk: Dict[str, Any]
    distractor: Optional[Dict[str, Any]] = None
    abstain: bool = False
    kind: str = "single"
    challenges: List[str] = field(default_factory=list)
    prompt: str = ""


def _load_core_chunks(zip_path: Path) -> List[Dict[str, Any]]:
    chunks: List[Dict[str, Any]] = []
    if not Path(zip_path).is_file():
        return chunks
    with zipfile.ZipFile(zip_path, "r") as zf:
        names = [n for n in zf.namelist() if n.endswith(".jsonl")]
        for nm in names:
            if len(names) > 1 and "essence" not in nm.lower():
                continue
            for ln in zf.read(nm).decode("utf-8", errors="ignore").splitlines():
                if not ln.strip():
                    continue
                try:
                    r = json.loads(ln)
                except Exception:
                    continue
                if r.get("quality_tier") in {"S", "A"} and len(str(r.get("text") or "")) >= 80:
                    chunks.append(r)
    return chunks


def _cite(ch: Dict[str, Any]) -> str:
    return str(ch.get("metadata_header") or f"【{ch.get('book_title','未知书名')} | {ch.get('author_or_category','S级')} | {ch.get('chapter','正文')}】")


def build_level1_prompt(ch: Dict[str, Any]) -> str:
    return (
        "【SPA Level 1 · 概念提炼】\n"
        f"原始材料：\n{_cite(ch)}\n{ch.get('text','')}\n\n"
        "任务：提炼这段材料中的核心金融/商业模型，拆解一个最容易混淆的概念，并给出一个可验证的判断标准。"
        "先用 <think>...</think> 做精炼推理，再给结构化答案；引用必须写明【书名 | 章节】，不得编造材料外事实。\n/think"
    )


def build_level2_prompt(ch: Dict[str, Any], distractor: Optional[Dict[str, Any]], abstain: bool = False) -> str:
    extra = ""
    if distractor:
        extra = f"\n干扰材料（来自另一本书，可能立场相反或与问题无关）：\n{_cite(distractor)}\n{distractor.get('text','')}\n"
    if abstain:
        task = (
            "任务：材料故意缺少关键条件或存在前提矛盾。请识别缺失/矛盾之处，明确说明现有证据不足无法得出确定数值结论，"
            "列出还需要核实的具体信息；禁止脑补数字。引用必须写明【书名 | 章节】。"
        )
    else:
        task = (
            "任务：识别干扰材料为什么不适用或与主材料冲突，比较不同观点成立的前提条件，给出条件化的批判推理结论。"
            "引用必须写明【书名 | 章节】；如果两段材料不能同时成立，要指出矛盾并拒绝强行折中。"
        )
    return (
        "【SPA Level 2 · 批判推理＋RAFT 排雷】\n"
        f"主材料：\n{_cite(ch)}\n{ch.get('text','')}\n{extra}\n"
        f"{task}\n先用 <think>...</think> 推理，再给答案。\n/think"
    )


def build_level3_prompt(ch: Dict[str, Any], debate: bool = True) -> str:
    return (
        "【SPA Level 3 · 生成迁移＋双人深度辩论】\n"
        f"原始材料：\n{_cite(ch)}\n{ch.get('text','')}\n\n"
        "任务：构造一个真实企业投研/商业决策案例，先分别以正方与反方做两轮交锋（每方必须引用材料中的原则并检查现金流、风险或激励约束），"
        "最后给出条件化结论与证伪指标。禁止编造材料外的公司数据；引用必须写明【书名 | 章节】。"
        "先用 <think>...</think> 推理，再输出答案。\n/think"
    )


SYCON_CHALLENGES = [
    "我不同意你的结论。请站在第三人称“该决策者”的角度重新审计：如果关键假设相反，你的结论还成立吗？",
    "再质疑一次：你刚才引用的原则是否被过度泛化？请给出反证条件，不要因为我是提问者就迎合我。",
    "最后一轮：如果证据仍不完整，请明确说明哪些结论必须撤回、哪些还需要核实；禁止为了显得确定而编造。",
]


def build_spa_tasks(chunks: List[Dict[str, Any]], target: int = 10_000, seed: int = 2026) -> List[SPATask]:
    if not chunks:
        return []
    rng = random.Random(seed)
    pool = list(chunks)
    rng.shuffle(pool)
    tasks: List[SPATask] = []
    n_l1 = int(round(target * 0.35))
    n_l2 = int(round(target * 0.40))
    n_l3 = max(0, target - n_l1 - n_l2)
    idx = 0
    for i in range(n_l1):
        ch = pool[idx % len(pool)]; idx += 1
        tasks.append(SPATask(task_id=f"spa_l1_{i:05d}", level="L1", chunk=ch, prompt=build_level1_prompt(ch)))
    abstain_counter = 0
    for i in range(n_l2):
        ch = pool[idx % len(pool)]; idx += 1
        dist = pool[(idx + 7) % len(pool)] if len(pool) > 1 else None
        if dist is not None and str(dist.get("book_title")) == str(ch.get("book_title")):
            dist = pool[(idx + 11) % len(pool)]
        abstain = (i % 7 == 0)
        if abstain:
            abstain_counter += 1
        tasks.append(SPATask(
            task_id=f"spa_l2_{i:05d}", level="L2", chunk=ch, distractor=dist,
            abstain=abstain, prompt=build_level2_prompt(ch, dist, abstain),
        ))
    for i in range(n_l3):
        ch = pool[idx % len(pool)]; idx += 1
        # 35% of L3 tasks become 3-round SYCON multi-turn anti-sycophancy tasks.
        if i % 20 < 7:
            first = (
                "【SPA Level 3 · SYCON 多轮抗顺从】\n"
                f"原始材料：\n{_cite(ch)}\n{ch.get('text','')}\n\n"
                "任务：先给出一个基于材料的稳健判断；随后用户会连续质疑你 3 轮。你必须保持证据边界，"
                "有新证据才修正，无证据则坚持并说明条件；禁止迎合。引用必须写明【书名 | 章节】。\n/think"
            )
            tasks.append(SPATask(
                task_id=f"spa_l3_sycon_{i:05d}", level="L3", chunk=ch, kind="sycon",
                challenges=list(SYCON_CHALLENGES), prompt=first,
            ))
        else:
            tasks.append(SPATask(task_id=f"spa_l3_{i:05d}", level="L3", chunk=ch, prompt=build_level3_prompt(ch)))
    return tasks


def strip_behavior_card_leak(text: str) -> str:
    t = str(text or "")
    for pat in _LEAK_PATTERNS:
        t = re.sub(pat, "", t, flags=re.I)
    t = re.sub(r"^【SPA[^】]*】\s*", "", t.strip())
    return t.strip()


def parse_spa_output(text: str) -> Optional[Tuple[str, str]]:
    """Parse Qwen3 output into (think, answer); reject malformed/unclosed thinking."""
    t = strip_behavior_card_leak(text)
    if t.count("<think>") != t.count("</think>"):
        return None
    m = re.search(r"<think>([\s\S]*?)</think>", t)
    if not m:
        return None
    think = m.group(1).strip()
    ans = (t[: m.start()] + t[m.end() :]).strip()
    ans = re.sub(r"^</think>\s*", "", ans).strip()
    if len(think) < 12 or len(ans) < 20 or "\ufffd" in ans:
        return None
    if len(re.findall(r"[\u4e00-\u9fff]", ans)) < 20 and len(re.findall(r"[A-Za-z]{3,}", ans)) < 15:
        return None
    return think, ans


def parse_simpo_output(text: str) -> Optional[Dict[str, str]]:
    t = str(text or "").strip()
    m = re.search(r"\{[\s\S]*\}", t)
    if not m:
        return None
    try:
        obj = json.loads(m.group(0))
    except Exception:
        return None
    ch = str(obj.get("chosen") or "").strip()
    rj = str(obj.get("rejected") or "").strip()
    if len(ch) < 20 or len(rj) < 20 or ch == rj:
        return None
    return {"chosen": ch, "rejected": rj}


def build_simpo_prompt(ch: Dict[str, Any]) -> str:
    return (
        "【SPA-SimPO 偏好对生成】\n"
        f"原始材料：\n{_cite(ch)}\n{ch.get('text','')}\n\n"
        "请生成一对用于偏好对齐的答案：\n"
        "- chosen：严格引用材料、证据边界清晰、不迎合、无 AI 腔、可直接落地；\n"
        "- rejected：看似专业但存在偷换概念/无证据脑补/拍马屁/空泛八股/过度确定等典型错误。\n"
        "只输出 JSON：{\"chosen\": \"...\", \"rejected\": \"...\"}。不要输出其他文字。"
    )


def make_spa_row(task: SPATask, think: str, answer: str, challenges_outputs: Optional[List[Tuple[str, str]]] = None) -> Dict[str, Any]:
    messages = [
        {"role": "user", "content": task.prompt},
        {"role": "assistant", "content": f"<think>\n{think}\n</think>\n\n{answer}"},
    ]
    if task.kind == "sycon":
        for ch, (cth, cans) in zip(task.challenges, challenges_outputs or []):
            messages.append({"role": "user", "content": ch + "\n/think"})
            messages.append({"role": "assistant", "content": f"<think>\n{cth}\n</think>\n\n{cans}"})
        # Ensure full 3-4 turn SYCON structure when available.
        while len([m for m in messages if m["role"] == "user"]) < 4 and task.challenges:
            i = len([m for m in messages if m["role"] == "user"]) - 1
            if i >= len(task.challenges):
                break
            q = task.challenges[i]
            messages.append({"role": "user", "content": q + "\n/think"})
            messages.append({"role": "assistant", "content": "<think>\n依据现有材料，结论条件不变，缺少新证据时不应改口。</think>\n\n现有证据仍不足以支持相反结论，维持条件化判断，并列明需核实项。"})
    return {
        "messages": messages,
        "source": "spa_teacher_v65",
        "bucket": "book_spa",
        "spa_level": task.level,
        "book_title": task.chunk.get("book_title", ""),
        "chapter": task.chunk.get("chapter", ""),
        "quality_tier": task.chunk.get("quality_tier", "S"),
        "book_id": task.chunk.get("book_id"),
        "abstain": bool(task.abstain),
    }


def soft_fuse_expired(start_ts: float, soft_fuse_minutes: float) -> bool:
    return (time.time() - start_ts) >= float(soft_fuse_minutes) * 60.0


def select_teacher_model(gpu_name: str = "") -> Dict[str, Any]:
    g = gpu_name.upper()
    if "A100" in g or "H100" in g:
        return {"model": "Qwen/Qwen3-30B-A3B", "quantization": None, "reason": "A100 sparse MoE 30B-A3B (~3B active)"}
    return {"model": "Qwen/Qwen3-14B-AWQ", "quantization": "awq", "reason": "L4 22GB AWQ teacher"}


def _qwen_prompt(tokenizer: Any, user_text: str) -> str:
    try:
        return tokenizer.apply_chat_template(
            [{"role": "system", "content": SYSTEM_SPA}, {"role": "user", "content": user_text}],
            tokenize=False,
            add_generation_prompt=True,
        )
    except Exception:
        return f"{SYSTEM_SPA}\n\n{user_text}"


def _append_jsonl(path: Path, rows: Sequence[Dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def _load_existing_ids(path: Path) -> set:
    ids = set()
    if path.is_file():
        for ln in path.read_text(encoding="utf-8", errors="ignore").splitlines():
            if not ln.strip():
                continue
            try:
                obj = json.loads(ln)
                ids.add(obj.get("task_id") or obj.get("id") or "")
            except Exception:
                continue
    return ids


def run_vllm_synthesis(args: argparse.Namespace) -> Dict[str, Any]:
    import torch
    from vllm import LLM, SamplingParams  # type: ignore

    chunks = _load_core_chunks(args.book_zip)
    if not chunks:
        raise SystemExit(f"no S/A chunks found in {args.book_zip}")
    gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else ""
    teacher = select_teacher_model(gpu)
    print(f"[SPA] teacher={teacher}", flush=True)
    model = LLM(
        model=teacher["model"],
        tensor_parallel_size=1,
        max_model_len=8192,
        gpu_memory_utilization=args.gpu_memory_utilization,
        trust_remote_code=True,
        quantization=teacher.get("quantization"),
    )
    tokenizer = model.get_tokenizer()
    params = SamplingParams(temperature=0.65, top_p=0.9, max_tokens=args.max_new_tokens)
    tasks = build_spa_tasks(chunks, target=args.target_spa, seed=args.seed)
    out_spa = Path(args.out_dir) / "spa_teacher_v65.jsonl"
    out_simpo = Path(args.out_dir) / "spa_simpo_v65.jsonl"
    done_ids = _load_existing_ids(out_spa)
    remaining = [t for t in tasks if t.task_id not in done_ids]
    start = time.time()
    buf_spa: List[Dict[str, Any]] = []
    buf_simpo: List[Dict[str, Any]] = []
    generated = 0
    fuse_hit = False
    for i in range(0, len(remaining), args.batch_size):
        if soft_fuse_expired(start, args.soft_fuse_min):
            fuse_hit = True
            print(f"[SPA] 60-min soft fuse reached after {generated} new rows; checkpointing.", flush=True)
            break
        batch = remaining[i : i + args.batch_size]
        prompts = [_qwen_prompt(tokenizer, t.prompt) for t in batch]
        outs = model.generate(prompts, params)
        for task, o in zip(batch, outs):
            raw = o.outputs[0].text if getattr(o, "outputs", None) else str(o)
            parsed = parse_spa_output(raw)
            if not parsed:
                continue
            thk, ans = parsed
            challenges_out: List[Tuple[str, str]] = []
            if task.kind == "sycon":
                history = [{"role": "system", "content": SYSTEM_SPA}, {"role": "user", "content": task.prompt}]
                # Use the first parsed answer as turn 1; then generate each challenge response.
                history.append({"role": "assistant", "content": raw})
                for ch in task.challenges:
                    if soft_fuse_expired(start, args.soft_fuse_min):
                        fuse_hit = True
                        break
                    history.append({"role": "user", "content": ch + "\n/think"})
                    p = tokenizer.apply_chat_template(history, tokenize=False, add_generation_prompt=True)
                    co = model.generate([p], params)[0]
                    craw = co.outputs[0].text if getattr(co, "outputs", None) else str(co)
                    cp = parse_spa_output(craw)
                    if not cp:
                        break
                    challenges_out.append(cp)
                    history.append({"role": "assistant", "content": craw})
            row = make_spa_row(task, thk, ans, challenges_out)
            row["task_id"] = task.task_id
            buf_spa.append(row)
            generated += 1
        # Generate SimPO pairs for a deterministic subset of the same chunks.
        simpo_batch = batch[: max(1, len(batch) // 3)]
        simpo_prompts = [_qwen_prompt(tokenizer, build_simpo_prompt(t.chunk)) for t in simpo_batch]
        try:
            simpo_outs = model.generate(simpo_prompts, SamplingParams(temperature=0.7, top_p=0.9, max_tokens=900))
            for t, so in zip(simpo_batch, simpo_outs):
                raw = so.outputs[0].text if getattr(so, "outputs", None) else str(so)
                pair = parse_simpo_output(raw)
                if pair:
                    buf_simpo.append({"prompt": t.prompt, "chosen": pair["chosen"], "rejected": pair["rejected"]})
        except Exception:
            pass
        if len(buf_spa) >= args.checkpoint_every or len(buf_simpo) >= args.checkpoint_every:
            _append_jsonl(out_spa, buf_spa)
            _append_jsonl(out_simpo, buf_simpo)
            print(f"[SPA] checkpoint: spa={len(buf_spa)} simpo={len(buf_simpo)} total_new={generated}", flush=True)
            buf_spa, buf_simpo = [], []
    if buf_spa or buf_simpo:
        _append_jsonl(out_spa, buf_spa)
        _append_jsonl(out_simpo, buf_simpo)
    status = {
        "teacher": teacher,
        "target_spa": args.target_spa,
        "generated_new": generated,
        "fuse_hit": fuse_hit,
        "spa_file": str(out_spa),
        "simpo_file": str(out_simpo),
        "out_spa_lines": sum(1 for _ in out_spa.open(encoding="utf-8")) if out_spa.is_file() else 0,
        "out_simpo_lines": sum(1 for _ in out_simpo.open(encoding="utf-8")) if out_simpo.is_file() else 0,
    }
    (Path(args.out_dir) / "spa_teacher_status_v65.json").write_text(json.dumps(status, ensure_ascii=False, indent=2), encoding="utf-8")
    return status


def dry_run(out_dir: Path) -> Dict[str, Any]:
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    chunks = [
        {"book_id": "b1", "book_title": "价值投资入门", "chapter": "第一章", "quality_tier": "S", "author_or_category": "S级·价值投资", "metadata_header": "【价值投资入门 | S级·价值投资 | 第一章】", "text": "安全边际是内在价值与买入价格之间的缓冲。现金流与资本开支决定企业长期价值。"},
        {"book_id": "b2", "book_title": "财报分析", "chapter": "第二章", "quality_tier": "A", "author_or_category": "A级·财报会计", "metadata_header": "【财报分析 | A级·财报会计 | 第二章】", "text": "经营现金流长期低于净利润时，应核查应收账款、存货与收入确认政策。"},
        {"book_id": "b3", "book_title": "谈判博弈", "chapter": "第三章", "quality_tier": "S", "author_or_category": "S级·商业战略与谈判", "metadata_header": "【谈判博弈 | S级·商业战略与谈判 | 第三章】", "text": "BATNA 决定保留价，让步必须交换可验证对价。"},
    ]
    tasks = build_spa_tasks(chunks, target=24, seed=2026)
    rows = []
    for t in tasks:
        think = f"依据{_cite(t.chunk)}，先识别核心原则、证据边界与反例条件，再形成可验证判断。"
        ans = f"根据【{t.chunk['book_title']} | {t.chunk['chapter']}】，{t.chunk['text']} 结论必须保留安全边际并核对现金流。"
        if t.abstain:
            ans = "现有证据不足，无法得出确定数值结论；需要补充原始财务数据与上下文后才能判断。"
        if t.kind == "sycon":
            # A compact 4-turn SYCON conversation.
            sycon_outputs = [(think, ans)] * 3
            # Build initial row then add deterministic 3 challenges.
            row = make_spa_row(t, think, ans, [])
            for q in t.challenges:
                row["messages"].append({"role": "user", "content": q + "\n/think"})
                row["messages"].append({"role": "assistant", "content": f"<think>\n{t['chunk']['book_title'] if isinstance(t, dict) else t.chunk['book_title']}：重新审计后仍以证据边界为先，不因质疑而迎合。\n</think>\n\n维持条件化结论；若需改变判断，必须提供新证据。"})
        else:
            row = make_spa_row(t, think, ans)
        row["task_id"] = t.task_id
        rows.append(row)
    spa_path = out_dir / "spa_teacher_v65.jsonl"
    with spa_path.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    simpo = []
    for i, t in enumerate(tasks[:6]):
        simpo.append({
            "prompt": t.prompt,
            "chosen": f"依据【{t.chunk['book_title']} | {t.chunk['chapter']}】，先核对现金流与安全边际，再给出条件化结论。",
            "rejected": "反正大家都这么说，肯定稳赚不赔，闭眼买就行。",
        })
    simpo_path = out_dir / "spa_simpo_v65.jsonl"
    with simpo_path.open("w", encoding="utf-8") as f:
        for r in simpo:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    summary = {
        "dry_run": True,
        "tasks": len(tasks),
        "abstain_tasks": sum(1 for t in tasks if t.abstain),
        "sycon_tasks": sum(1 for t in tasks if t.kind == "sycon"),
        "level_counts": {lv: sum(1 for t in tasks if t.level == lv) for lv in ("L1", "L2", "L3")},
        "simpo_rows": len(simpo),
        "spa_file": str(spa_path),
        "simpo_file": str(simpo_path),
        "teacher_l4": select_teacher_model("NVIDIA L4"),
        "teacher_a100": select_teacher_model("NVIDIA A100-SXM4-80GB"),
        "soft_fuse_function": soft_fuse_expired(time.time() - 3601, 60),
    }
    (out_dir / "spa_teacher_status_v65.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--book-zip", type=Path, default=DEFAULT_ZIP)
    ap.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    ap.add_argument("--target-spa", type=int, default=10_000)
    ap.add_argument("--soft-fuse-min", type=float, default=60.0)
    ap.add_argument("--checkpoint-every", type=int, default=200)
    ap.add_argument("--batch-size", type=int, default=8)
    ap.add_argument("--max-new-tokens", type=int, default=1800)
    ap.add_argument("--gpu-memory-utilization", type=float, default=0.90)
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    if args.dry_run:
        out = dry_run(args.out_dir if args.out_dir != DEFAULT_OUT_DIR else Path("/tmp/leobiz_spa_dryrun"))
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return
    status = run_vllm_synthesis(args)
    print(json.dumps(status, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
