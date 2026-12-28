(() => {
  "use strict";
  const TOKEN_KEY = "leobiz_advisor_token";
  const WINDOW_KEY = "leobiz_agent_window_mode";
  const WIDTH_KEY = "leobiz_agent_width";
  const $ = (id) => document.getElementById(id);
  const shell = $("agentShell");
  if (!shell) return;

  let token = sessionStorage.getItem(TOKEN_KEY) || "";
  let authRequired = false;
  let booted = false;
  let currentSessionId = null;
  let isStreaming = false;
  let abortController = null;
  let currentModel = "pro";
  let privacyLockEnabled = false;
  let pendingPrivacyRetry = null;
  let turns = [];
  let turnSeq = 0;
  let sessionsCache = [];
  let activeArtifactTurn = null;
  let historyOpen = false;
  let windowMode = localStorage.getItem(WINDOW_KEY) || "drawer";
  let savedWidth = Number(localStorage.getItem(WIDTH_KEY) || 540);
  let scrubRaf = 0;
  let previewHideTimer = null;

  const MODELS = {
    pro: { label: "LeoBiz Pro · 深度推演", scenario: "auto", thinking: true, redTeam: null },
    fast: { label: "LeoBiz Fast · 极速响应", scenario: "casual", thinking: false, redTeam: false },
    negotiation: { label: "商战谈判 · 博弈策略", scenario: "negotiation", thinking: true, redTeam: true },
    quant: { label: "量化估值 · 数理验算", scenario: "quant_review", thinking: true, redTeam: true },
  };

  /* ------------------------------ helpers ------------------------------ */
  const escapeHtml = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function toast(text) {
    const el = $("agentToast");
    if (!el) return;
    el.textContent = text; el.hidden = false;
    requestAnimationFrame(() => el.classList.add("show"));
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.classList.remove("show"); setTimeout(() => { el.hidden = true; }, 180); }, 2000);
  }
  function fmtBytes(n) {
    const v = Number(n || 0);
    if (v < 1024) return v + " B";
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + " KB";
    return (v / 1024 / 1024).toFixed(1) + " MB";
  }
  function timeLabel(iso) {
    try {
      const d = iso ? new Date(iso) : new Date();
      return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
    } catch (e) { return ""; }
  }
  function safeUrl(url) {
    const u = String(url || "").trim();
    return /^https?:\/\//i.test(u) ? u : "";
  }

  /* --------------------------- markdown renderer ------------------------ */
  function renderInline(raw) {
    let s = escapeHtml(raw);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, label, url) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    return s;
  }
  function renderMarkdown(md) {
    const src = String(md || "").replace(/\r\n/g, "\n");
    const codeBlocks = [];
    let text = src.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (m, lang, code) => {
      codeBlocks.push(code.trim());
      return `\u0000CODEBLOCK${codeBlocks.length - 1}\u0000`;
    });
    const lines = text.split("\n");
    let html = "";
    let inUl = false, inOl = false, inTable = false, tableRows = [];
    function closeLists() {
      if (inUl) { html += "</ul>"; inUl = false; }
      if (inOl) { html += "</ol>"; inOl = false; }
    }
    function flushTable() {
      if (!inTable) return;
      let t = '<div class="agent-table-wrap"><table>';
      tableRows.forEach((cells, idx) => {
        if (idx === 0) t += "<thead><tr>" + cells.map((c) => `<th>${renderInline(c)}</th>`).join("") + "</tr></thead><tbody>";
        else t += "<tr>" + cells.map((c) => `<td>${renderInline(c)}</td>`).join("") + "</tr>";
      });
      t += "</tbody></table></div>";
      html += t; tableRows = []; inTable = false;
    }
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const line = rawLine.trim();
      if (!line) { closeLists(); flushTable(); continue; }
      const cbm = line.match(/^\u0000CODEBLOCK(\d+)\u0000$/);
      if (cbm) {
        closeLists(); flushTable();
        const idx = Number(cbm[1]);
        html += `<pre><code>${escapeHtml(codeBlocks[idx] || "")}</code></pre>`;
        continue;
      }
      if (line.startsWith("|") && line.endsWith("|")) {
        closeLists();
        const cells = line.slice(1, -1).split("|").map((c) => c.trim());
        if (/^\s*\|?[\s:|\-]+\|?\s*$/.test(line) && cells.every((c) => /^:?-{2,}:?$/.test(c))) {
          inTable = true; continue;
        }
        inTable = true; tableRows.push(cells); continue;
      }
      if (inTable) flushTable();
      if (/^#{1,4}\s+/.test(line)) {
        closeLists();
        const lvl = Math.min(4, line.match(/^#+/)[0].length);
        html += `<h${lvl}>${renderInline(line.replace(/^#+\s+/, ""))}</h${lvl}>`;
      } else if (/^>\s?/.test(line)) {
        closeLists();
        html += `<blockquote>${renderInline(line.replace(/^>\s?/, ""))}</blockquote>`;
      } else if (/^[-*+]\s+/.test(line)) {
        if (inOl) { html += "</ol>"; inOl = false; }
        if (!inUl) { html += "<ul>"; inUl = true; }
        html += `<li>${renderInline(line.replace(/^[-*+]\s+/, ""))}</li>`;
      } else if (/^\d+[.)]\s+/.test(line)) {
        if (inUl) { html += "</ul>"; inUl = false; }
        if (!inOl) { html += "<ol>"; inOl = true; }
        html += `<li>${renderInline(line.replace(/^\d+[.)]\s+/, ""))}</li>`;
      } else if (/^---+$/.test(line)) {
        closeLists(); html += "<hr>";
      } else {
        closeLists();
        html += `<p>${renderInline(line)}</p>`;
      }
    }
    closeLists(); flushTable();
    return html;
  }
  function extractCodeBlocks(md) {
    const out = []; const re = /```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g; let m;
    while ((m = re.exec(String(md || "")))) out.push(m[1].trim());
    return out;
  }
  function firstHeading(md) {
    const m = String(md || "").match(/^#{1,3}\s+(.+)$/m);
    return m ? m[1].trim().slice(0, 60) : "深度研究方案";
  }

  /* ------------------------------- API/auth ----------------------------- */
  async function apiFetch(url, opts = {}) {
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    if (token) headers.Authorization = "Bearer " + token;
    const res = await fetch(url, Object.assign({}, opts, { headers }));
    if (res.status === 401) {
      token = ""; sessionStorage.removeItem(TOKEN_KEY);
      showGate("登录已失效，请重新输入访问口令");
      throw new Error("unauthorized");
    }
    return res;
  }
  function showGate(message) {
    const gate = $("orbitalAuthGate");
    if (!gate) return;
    gate.hidden = false;
    const err = $("orbitalAuthError");
    if (err) { err.hidden = !message; err.textContent = message || ""; }
    setTimeout(() => { const inp = $("orbitalPasscodeInput"); if (inp) inp.focus(); }, 60);
  }
  function hideGate() {
    const gate = $("orbitalAuthGate");
    if (gate) gate.hidden = true;
  }
  async function loadStatus() {
    try {
      const res = await apiFetch("/api/advisor/status");
      if (!res.ok) throw new Error("status " + res.status);
      const data = await res.json();
      const e = data.engine || {};
      const meta = $("agentEngineMeta");
      if (meta) {
        const label = e.label || (e.ollama_online ? "本地模型在线" : e.tier || "引擎待连接");
        meta.textContent = `当前引擎：${label}${e.ollama_model ? " · " + e.ollama_model : ""}`;
      }
      return data;
    } catch (e) {
      const meta = $("agentEngineMeta");
      if (meta) meta.textContent = "引擎状态不可用，请检查后端连接";
      return null;
    }
  }
  async function bootAuthAndData() {
    if (booted) return;
    try {
      const h = await fetch("/api/advisor/health").then((r) => r.json()).catch(() => ({}));
      authRequired = Boolean(h.auth_required);
    } catch (e) { authRequired = false; }
    if (authRequired && !token) { showGate(""); return; }
    const status = await loadStatus();
    if (!status && authRequired) return;
    hideGate();
    booted = true;
    await loadSessions();
  }
  async function submitGate(ev) {
    ev.preventDefault();
    const input = $("orbitalPasscodeInput");
    const err = $("orbitalAuthError");
    const passcode = input ? input.value : "";
    try {
      const r = await fetch("/api/advisor/auth", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      if (!r.ok) throw new Error("口令错误");
      const d = await r.json();
      token = d.token || "";
      sessionStorage.setItem(TOKEN_KEY, token);
      if (input) input.value = "";
      if (err) err.hidden = true;
      hideGate();
      booted = false;
      await bootAuthAndData();
      toast("已解锁 LeoBiz 私密终端");
    } catch (e) {
      if (err) { err.hidden = false; err.textContent = "口令无效，请重试"; }
    }
  }

  /* ------------------------------ window/shell -------------------------- */
  function setWindowMode(mode) {
    if (!["drawer", "center", "fullscreen"].includes(mode)) mode = "drawer";
    windowMode = mode;
    localStorage.setItem(WINDOW_KEY, mode);
    shell.classList.remove("mode-drawer", "mode-center", "mode-fullscreen");
    shell.classList.add("mode-" + mode);
    document.querySelectorAll(".agent-window-modes button").forEach((b) => b.classList.toggle("active", b.dataset.window === mode));
    if (mode === "fullscreen") { $("agentBackdrop").hidden = true; }
    else if (isOpen()) { $("agentBackdrop").hidden = false; requestAnimationFrame(() => $("agentBackdrop").classList.add("is-open")); }
  }
  function isOpen() { return shell.classList.contains("open"); }
  function openAgent(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    shell.classList.remove("mode-drawer", "mode-center", "mode-fullscreen");
    shell.classList.add("mode-" + windowMode);
    const backdrop = $("agentBackdrop");
    if (windowMode !== "fullscreen") {
      backdrop.hidden = false;
      requestAnimationFrame(() => backdrop.classList.add("is-open"));
    }
    shell.classList.add("open");
    document.body.classList.add("agent-open");
    shell.setAttribute("aria-hidden", "false");
    setHistoryOpen(false);
    closeModelMenu();
    scheduleScrubber();
    setTimeout(() => { const inp = $("agentInput"); if (inp && !isStreaming) inp.focus(); }, 120);
  }
  function closeAgent() {
    shell.classList.remove("open");
    document.body.classList.remove("agent-open");
    shell.setAttribute("aria-hidden", "true");
    closeModelMenu();
    setHistoryOpen(false);
    const backdrop = $("agentBackdrop");
    backdrop.classList.remove("is-open");
    setTimeout(() => { if (!isOpen()) backdrop.hidden = true; }, 300);
  }
  function setHistoryOpen(open) {
    historyOpen = open;
    const drawer = $("agentHistoryDrawer");
    if (drawer) drawer.classList.toggle("is-collapsed", !open);
  }

  /* ------------------------------- sessions ----------------------------- */
  async function loadSessions() {
    try {
      const res = await apiFetch("/api/advisor/sessions");
      if (!res.ok) return;
      const d = await res.json();
      sessionsCache = d.sessions || [];
      renderHistory();
    } catch (e) { /* auth gate handles 401 */ }
  }
  function renderHistory() {
    const list = $("agentHistoryList");
    if (!list) return;
    if (!sessionsCache.length) {
      list.innerHTML = `<div style="padding:10px;color:rgba(148,163,184,.7);font-size:11px;">暂无历史会话</div>`;
      return;
    }
    list.innerHTML = sessionsCache.map((s) => {
      const title = escapeHtml(s.title || "未命名对话");
      const active = s.session_id === currentSessionId ? " active" : "";
      return `<button type="button" class="agent-history-item${active}" data-sid="${escapeHtml(s.session_id)}">
        <span class="hi-title">${title}</span>
        <span class="hi-meta">${escapeHtml(s.scenario || "")} · ${escapeHtml(timeLabel(s.updated_at || s.created_at))}</span>
      </button>`;
    }).join("");
    list.querySelectorAll(".agent-history-item").forEach((b) => b.addEventListener("click", () => openSession(b.dataset.sid)));
  }
  async function openSession(sid) {
    if (isStreaming) { toast("请先停止当前生成"); return; }
    try {
      const res = await apiFetch(`/api/advisor/sessions/${encodeURIComponent(sid)}`);
      if (!res.ok) return;
      const d = await res.json();
      currentSessionId = sid;
      renderHistory();
      resetConversationDOM();
      const msgs = d.messages || [];
      let currentTurn = null;
      for (const m of msgs) {
        if (m.role === "user") {
          currentTurn = appendUserTurn(m.content || "", m.created_at || null);
          turns.push(currentTurn);
        } else if (m.role === "assistant" && currentTurn) {
          currentTurn.assistantEl = createAssistantEl(currentTurn, { loading: false });
          currentTurn.content = m.content || "";
          currentTurn.thinking = m.thinking || "";
          currentTurn.citations = (m.meta && m.meta.citations) || null;
          currentTurn.pending = {
            payload: { message: currentTurn.question, scenario: m.scenario || "auto", enable_thinking: true },
            displayText: currentTurn.question,
          };
          hydrateAssistantTurn(currentTurn, m.content || "", m.thinking || "", currentTurn.citations);
        }
      }
      if (!turns.length) showWelcome(true);
      else showWelcome(false);
      setHistoryOpen(false);
      scheduleScrubber();
      scrollToBottom(false);
    } catch (e) { if (String(e.message) !== "unauthorized") toast("无法加载会话"); }
  }
  async function clearHistory() {
    if (isStreaming) { toast("请先停止当前生成"); return; }
    if (!sessionsCache.length) { toast("暂无历史会话"); return; }
    if (!window.confirm("确认清空全部历史会话？该操作不可恢复。")) return;
    for (const s of sessionsCache) {
      try { await apiFetch(`/api/advisor/sessions/${encodeURIComponent(s.session_id)}`, { method: "DELETE" }); } catch (e) {}
    }
    sessionsCache = [];
    currentSessionId = null;
    renderHistory();
    resetConversationDOM();
    showWelcome(true);
    setHistoryOpen(false);
    toast("历史会话已清空");
  }

  /* ---------------------------- conversation DOM ------------------------ */
  function resetConversationDOM() {
    const messages = $("agentMessages");
    if (messages) messages.innerHTML = "";
    turns = []; turnSeq = 0;
    const w = $("agentWelcome"); if (w) w.classList.remove("is-hidden");
    hideScrubber();
    updateSendButton();
  }
  function showWelcome(show) {
    const w = $("agentWelcome");
    if (!w) return;
    w.classList.toggle("is-hidden", !show);
  }
  function scrollToBottom(smooth = true) {
    const el = $("agentScroll"); if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }
  function nearBottom() {
    const el = $("agentScroll"); if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 160;
  }
  function appendUserTurn(text, tsIso, attachments) {
    const messages = $("agentMessages");
    const turn = {
      id: ++turnSeq, question: String(text || "").trim(), ts: tsIso || new Date().toISOString(),
      userEl: null, userTextEl: null, assistantEl: null, assistantUi: null,
      content: "", thinking: "", citations: null, startTime: 0, elapsed: 0,
      pending: null, artifacts: [], stopped: false, attachments: attachments || [],
    };
    const row = document.createElement("div");
    row.className = "agent-turn";
    row.dataset.turnId = String(turn.id);
    const userRow = document.createElement("div");
    userRow.className = "agent-user-row";
    const bubble = document.createElement("div");
    bubble.className = "agent-user-msg";
    const textNode = document.createElement("div");
    textNode.textContent = turn.question;
    bubble.appendChild(textNode);
    if (turn.attachments && turn.attachments.length) {
      const chips = document.createElement("div");
      chips.className = "agent-attachment-chip";
      chips.style.marginTop = "6px";
      chips.textContent = turn.attachments.map((a) => "📎 " + a.name).join(" · ");
      bubble.appendChild(chips);
    }
    userRow.appendChild(bubble);
    row.appendChild(userRow);
    messages.appendChild(row);
    turn.userEl = bubble; turn.userTextEl = textNode; turn.rowEl = row;
    return turn;
  }
  function createAssistantEl(turn, opts = {}) {
    const container = document.createElement("div");
    container.className = "agent-assistant";
    const head = document.createElement("div");
    head.className = "agent-assistant-head";
    head.innerHTML = `<span class="brand-dot"></span><span>LEOBIZ ORBITAL · 智能推演</span>`;
    const thinkPill = document.createElement("button");
    thinkPill.type = "button";
    thinkPill.className = "agent-thinking-pill";
    thinkPill.hidden = true;
    thinkPill.innerHTML = `<span class="spinner"></span><span class="think-label">正在检索书库与推演… 0.0s</span>`;
    const thinkBody = document.createElement("div");
    thinkBody.className = "agent-thinking-body";
    const md = document.createElement("div");
    md.className = "agent-md";
    const actions = document.createElement("div");
    actions.className = "agent-actions";
    actions.hidden = true;
    const sources = document.createElement("details");
    sources.className = "agent-sources";
    sources.hidden = true;
    container.appendChild(head); container.appendChild(thinkPill); container.appendChild(thinkBody);
    container.appendChild(md); container.appendChild(actions); container.appendChild(sources);
    turn.rowEl.appendChild(container);
    turn.assistantEl = container;
    turn.assistantUi = { head, thinkPill, thinkBody, md, actions, sources, thinkLabel: thinkPill.querySelector(".think-label"), spin: thinkPill.querySelector(".spinner") };
    return container;
  }
  function startThinkingTimer(turn) {
    const ui = turn.assistantUi; if (!ui) return;
    turn.startTime = performance.now();
    ui.thinkPill.hidden = false;
    ui.thinkPill.classList.remove("done");
    ui.thinkPill.disabled = true;
    ui.thinkPill.innerHTML = `<span class="spinner"></span><span class="think-label">正在检索书库与推演… 0.0s</span>`;
    ui.thinkLabel = ui.thinkPill.querySelector(".think-label");
    clearInterval(turn._timer);
    turn._timer = setInterval(() => {
      if (!turn.assistantUi || !turn.assistantUi.thinkLabel) return;
      const sec = (performance.now() - turn.startTime) / 1000;
      turn.assistantUi.thinkLabel.textContent = `正在检索书库与推演… ${sec.toFixed(1)}s`;
    }, 100);
  }
  function finishThinkingTimer(turn, hasCitations) {
    clearInterval(turn._timer);
    const ui = turn.assistantUi; if (!ui) return;
    const sec = Math.max(0, (performance.now() - (turn.startTime || performance.now())) / 1000);
    turn.elapsed = sec;
    const cites = countCitations(turn.citations);
    ui.thinkPill.hidden = false;
    ui.thinkPill.disabled = false;
    ui.thinkPill.classList.add("done");
    if (turn.thinking) {
      ui.thinkPill.innerHTML = `<span>已思考 ${sec.toFixed(1)}s · 引用 ${cites} 处来源 ⌄</span>`;
      ui.thinkPill.onclick = () => ui.thinkBody.classList.toggle("open");
    } else {
      ui.thinkPill.hidden = true;
    }
  }
  function countCitations(cit) {
    if (!cit) return 0;
    return (cit.books || []).length + (cit.skills || []).length + (cit.ppr_paths || []).length + (cit.leoquant_source && cit.leoquant_source.available ? 1 : 0);
  }
  function hydrateAssistantTurn(turn, content, thinking, citations) {
    const ui = turn.assistantUi; if (!ui) return;
    if (thinking) {
      ui.thinkBody.textContent = thinking;
      ui.thinkPill.hidden = false;
      ui.thinkPill.classList.add("done");
      ui.thinkPill.innerHTML = `<span>已思考 · 引用 ${countCitations(citations)} 处来源 ⌄</span>`;
      ui.thinkPill.onclick = () => ui.thinkBody.classList.toggle("open");
    }
    ui.md.innerHTML = renderMarkdown(content);
    turn.content = content || "";
    turn.thinking = thinking || "";
    turn.citations = citations || null;
    renderSources(turn);
    renderActions(turn);
    maybeArtifact(turn);
    scheduleScrubber();
  }
  function renderSources(turn) {
    const ui = turn.assistantUi; const cit = turn.citations;
    if (!ui || !cit) return;
    const has = cit.has_citations !== undefined ? cit.has_citations : (countCitations(cit) > 0);
    if (!has) { ui.sources.hidden = true; return; }
    ui.sources.hidden = false;
    const books = cit.books || [], skills = cit.skills || [], paths = cit.ppr_paths || [];
    let body = "";
    if (books.length) body += `<div><strong>参考来源：</strong>${books.map((b) => `《${escapeHtml(b.book_title || "")}》${b.chapter ? "（" + escapeHtml(b.chapter) + "）" : ""}`).join("、")}</div>`;
    if (skills.length) body += `<div><strong>行为卡：</strong>${skills.map((s) => `<code>${escapeHtml(s.title || s.behavior_id || "")}</code>`).join("；")}</div>`;
    if (paths.length) body += `<div><strong>跨书路径：</strong>${paths.map((p) => `<code>${escapeHtml(p.path_text || "")}</code>`).join(" ")}</div>`;
    const guard = cit.guard || {};
    if (guard.badge_label) body += `<div style="margin-top:4px;">${escapeHtml(guard.badge_label)}</div>`;
    ui.sources.innerHTML = `<summary>参考来源（书库 / Skills）· ${countCitations(cit)} 处</summary><div class="agent-sources-body">${body || "无具体来源条目"}</div>`;
  }
  function renderActions(turn) {
    const ui = turn.assistantUi; if (!ui) return;
    const actions = ui.actions;
    actions.hidden = false;
    actions.innerHTML = "";
    const add = (label, fn) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "agent-action-btn"; b.textContent = label; b.addEventListener("click", fn);
      actions.appendChild(b);
    };
    add("复制全文", async () => {
      try { await navigator.clipboard.writeText(turn.content || ""); toast("已复制全文"); }
      catch (e) { toast("复制失败，请手动选择"); }
    });
    const blocks = extractCodeBlocks(turn.content || "");
    if (blocks.length) add("一键复制话术", async () => {
      try { await navigator.clipboard.writeText(blocks.join("\n\n")); toast("已复制话术块"); }
      catch (e) { toast("复制失败"); }
    });
    if (!isStreaming) add("重新生成", () => regenerateTurn(turn));
    if (turn.pending && turn.pending.payload) {
      // kept for potential resend
    }
  }
  function maybeArtifact(turn) {
    const c = turn.content || "";
    if (c.length < 1100 || !/(^|\n)#{1,3}\s+/.test(c)) return;
    if (turn.artifactEl) return;
    const ui = turn.assistantUi; if (!ui) return;
    const card = document.createElement("div");
    card.className = "agent-artifact-card";
    card.innerHTML = `<div><b>${escapeHtml(firstHeading(c))}</b><span>已生成完整方案 · 可展开沉浸阅读或导出 Markdown</span></div><button type="button" class="agent-artifact-open">查看 / 审查 →</button>`;
    card.querySelector("button").addEventListener("click", () => openArtifact(turn));
    ui.md.after(card);
    turn.artifactEl = card;
  }
  function openArtifact(turn) {
    activeArtifactTurn = turn;
    $("artifactTitle").textContent = firstHeading(turn.content || "");
    $("artifactBody").innerHTML = renderMarkdown(turn.content || "");
    const m = $("artifactModal");
    m.hidden = false;
    requestAnimationFrame(() => { const b = $("artifactBody"); if (b) b.scrollTop = 0; });
  }
  function closeArtifact() {
    const m = $("artifactModal"); if (m) m.hidden = true;
    activeArtifactTurn = null;
  }

  /* ----------------------------- send/stream ---------------------------- */
  function getSelectedScenario(explicit) {
    if (explicit) return explicit;
    return (MODELS[currentModel] || MODELS.pro).scenario;
  }
  function buildPayload(outgoingText, scenario) {
    const cfg = MODELS[currentModel] || MODELS.pro;
    const deep = $("pillDeepThink") && $("pillDeepThink").classList.contains("active");
    const lib = $("pillLibrary") && $("pillLibrary").classList.contains("active");
    const payload = {
      message: outgoingText,
      scenario: scenario || cfg.scenario,
      enable_thinking: currentModel === "fast" ? false : Boolean(deep),
      high_privacy_lock: Boolean(privacyLockEnabled),
      confirm_non_zdr_fallback: false,
    };
    if (cfg.redTeam !== null && cfg.redTeam !== undefined) payload.red_team_mode = Boolean(cfg.redTeam);
    if (!lib) {
      payload.message = "[本轮不启用书库检索，请仅基于通用分析框架作答]\n" + payload.message;
    }
    if (currentSessionId) payload.session_id = currentSessionId;
    return payload;
  }
  function composerTextWithAttachments(text, atts) {
    let msg = String(text || "").trim();
    if (!msg && atts && atts.length) msg = "请分析以下附件内容。";
    if (atts && atts.length) {
      const parts = [];
      for (const a of atts) {
        if (a.text) parts.push(`[附件: ${a.name}]\n${a.text.slice(0, 5000)}`);
        else parts.push(`[附件: ${a.name} | ${a.type || "file"} | ${fmtBytes(a.size)}]`);
      }
      msg += "\n\n" + parts.join("\n\n");
    }
    return msg;
  }
  async function submitMessage(ev) {
    if (ev) ev.preventDefault();
    if (isStreaming) { stopStreaming(); return; }
    const input = $("agentInput");
    const raw = input ? input.value.trim() : "";
    if (!raw && !pendingAttachments.length) return;
    const atts = pendingAttachments.slice();
    const displayText = raw || "请分析以下附件内容。";
    const outgoing = composerTextWithAttachments(raw, atts);
    clearAttachments();
    if (input) { input.value = ""; autoResizeInput(); }
    showWelcome(false);
    const turn = appendUserTurn(displayText, new Date().toISOString(), atts);
    turns.push(turn);
    const payload = buildPayload(outgoing, null);
    turn.pending = { payload, displayText };
    await runTurnStream(turn, payload, true);
  }
  async function runTurnStream(turn, payload, createAssistant = true) {
    if (isStreaming) return;
    isStreaming = true;
    updateSendButton();
    if (createAssistant || !turn.assistantUi) createAssistantEl(turn, { loading: true });
    startThinkingTimer(turn);
    turn.content = ""; turn.thinking = ""; turn.citations = null; turn.stopped = false; turn.artifactEl = null;
    const ui = turn.assistantUi;
    ui.md.innerHTML = "";
    ui.actions.hidden = true; ui.actions.innerHTML = "";
    ui.sources.hidden = true; ui.sources.innerHTML = "";
    if (ui.thinkBody) { ui.thinkBody.textContent = ""; ui.thinkBody.classList.remove("open"); }
    abortController = new AbortController();
    let sawDone = false;
    let thinkingBuf = "", contentBuf = "";
    let renderPending = false;
    let privacyRetryPayload = null;
    const renderContent = () => {
      if (renderPending) return;
      renderPending = true;
      requestAnimationFrame(() => {
        renderPending = false;
        if (turn.assistantUi) turn.assistantUi.md.innerHTML = renderMarkdown(contentBuf);
        scheduleScrubber();
        if (nearBottom()) scrollToBottom(false);
      });
    };
    try {
      const res = await apiFetch("/api/advisor/chat/stream", {
        method: "POST", signal: abortController.signal,
        body: JSON.stringify(payload),
      });
      if (!res.ok || !res.body) throw new Error("stream http " + res.status);
      const reader = res.body.getReader();
      const dec = new TextDecoder("utf-8");
      let buffer = "";
      streamLoop: while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += dec.decode(value, { stream: true });
        let sep;
        while ((sep = buffer.search(/\r?\n\r?\n/)) >= 0) {
          const block = buffer.slice(0, sep);
          buffer = buffer.slice(sep + (buffer[sep] === "\r" ? 4 : 2));
          const lines = block.split(/\r?\n/);
          let event = "message"; let dataLines = [];
          for (const ln of lines) {
            if (ln.startsWith("event:")) event = ln.slice(6).trim();
            else if (ln.startsWith("data:")) dataLines.push(ln.slice(5).trim());
          }
          if (!dataLines.length) continue;
          let data = {};
          try { data = JSON.parse(dataLines.join("\n")); } catch (e) { data = { raw: dataLines.join("\n") }; }
          if (event === "meta") {
            if (data.session_id) currentSessionId = data.session_id;
          } else if (event === "engine") {
            const meta = $("agentEngineMeta");
            if (meta && data.label) meta.textContent = `当前引擎：${data.label}${data.tier ? " · " + data.tier : ""}`;
          } else if (event === "thinking_delta") {
            thinkingBuf += String(data.delta || "");
            turn.thinking = thinkingBuf;
            if (ui.thinkBody) {
              ui.thinkBody.textContent = thinkingBuf;
              if (ui.thinkBody.classList.contains("open")) ui.thinkBody.scrollTop = ui.thinkBody.scrollHeight;
            }
          } else if (event === "content_delta") {
            contentBuf += String(data.delta || "");
            turn.content = contentBuf;
            renderContent();
          } else if (event === "citations") {
            turn.citations = data;
            renderSources(turn);
          } else if (event === "privacy_gate") {
            const allow = await askPrivacyGate(data.message || "当前仅剩非零留存端点，是否确认继续？");
            if (allow) {
              privacyRetryPayload = Object.assign({}, payload, { confirm_non_zdr_fallback: true });
            } else {
              turn.stopped = true;
              contentBuf = "> 已取消非零留存回退。";
              turn.content = contentBuf;
              turn.assistantUi.md.innerHTML = renderMarkdown(contentBuf);
            }
            sawDone = true;
            break streamLoop;
          } else if (event === "error") {
            const msg = data.error || "模型引擎暂不可用";
            contentBuf += `\n\n> ⚠️ ${msg}`;
            turn.content = contentBuf;
            if (ui.md) ui.md.innerHTML = renderMarkdown(contentBuf);
            toast(msg.slice(0, 60));
          } else if (event === "done") {
            sawDone = true;
            if (data.session_id) currentSessionId = data.session_id;
          }
        }
      }
      if (privacyRetryPayload) {
        turn._privacyRetry = privacyRetryPayload;
      }
    } catch (e) {
      if (e.name === "AbortError") {
        turn.stopped = true;
        contentBuf = (contentBuf ? contentBuf + "\n\n" : "") + "> 已停止生成。";
        turn.content = contentBuf;
        if (ui.md) ui.md.innerHTML = renderMarkdown(turn.content);
      } else if (String(e.message) !== "unauthorized") {
        const msg = `连接真实模型流失败：${e.message || "网络异常"}`;
        if (!contentBuf) {
          turn.content = `> ⚠️ ${msg}`;
          if (ui.md) ui.md.innerHTML = renderMarkdown(turn.content);
        }
        toast("模型流连接失败，请稍后重试");
      }
    } finally {
      clearInterval(turn._timer);
      isStreaming = false; abortController = null;
      updateSendButton();
      if (ui && ui.thinkPill) {
        if (turn.thinking) finishThinkingTimer(turn, countCitations(turn.citations));
        else { ui.thinkPill.hidden = true; ui.thinkPill.innerHTML = ""; }
      }
      turn.content = contentBuf || turn.content || "";
      if (ui && ui.md) ui.md.innerHTML = renderMarkdown(turn.content);
      if (turn.citations) renderSources(turn);
      renderActions(turn);
      maybeArtifact(turn);
      scheduleScrubber();
      if (nearBottom()) scrollToBottom(false);
      loadSessions();
      if (turn._privacyRetry) {
        const rp = turn._privacyRetry; turn._privacyRetry = null;
        setTimeout(() => runTurnStream(turn, rp, false), 40);
      }
    }
  }
  function stopStreaming() {
    if (!isStreaming) return;
    if (abortController) { try { abortController.abort(); } catch (e) {} }
    toast("已停止生成");
  }
  async function regenerateTurn(turn) {
    if (isStreaming || !turn.pending || !turn.pending.payload) return;
    if (turn.assistantEl) {
      turn.assistantEl.remove();
      turn.assistantEl = null; turn.assistantUi = null;
      if (turn.artifactEl) { turn.artifactEl.remove(); turn.artifactEl = null; }
    }
    showWelcome(false);
    await runTurnStream(turn, turn.pending.payload, true);
  }
  async function openAndSend(prompt, scenario) {
    openAgent();
    if (!booted && authRequired) { showGate(""); return; }
    if (!booted) await bootAuthAndData();
    if (scenario === "quant_review") setModel("quant", true);
    else if (scenario === "negotiation") setModel("negotiation", true);
    else if (scenario === "financial" && currentModel === "pro") { /* keep Pro auto-pivot */ }
    await new Promise((r) => setTimeout(r, 180));
    const text = String(prompt || "").trim();
    if (!text) return;
    showWelcome(false);
    const turn = appendUserTurn(text, new Date().toISOString());
    const payload = buildPayload(text, scenario || null);
    turn.pending = { payload, displayText: text };
    turns.push(turn);
    await runTurnStream(turn, payload, true);
  }

  /* ----------------------------- composer ------------------------------- */
  let pendingAttachments = [];
  function autoResizeInput() {
    const ta = $("agentInput"); if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.min(132, Math.max(24, ta.scrollHeight)) + "px";
  }
  function updateSendButton() {
    const btn = $("agentSendBtn"), input = $("agentInput");
    if (!btn) return;
    if (isStreaming) {
      btn.disabled = false; btn.classList.remove("ready"); btn.classList.add("streaming");
      btn.setAttribute("aria-label", "停止生成");
      return;
    }
    btn.classList.remove("streaming");
    const hasContent = (input && input.value.trim().length > 0) || pendingAttachments.length > 0;
    btn.disabled = !hasContent;
    btn.classList.toggle("ready", hasContent);
    btn.setAttribute("aria-label", "发送");
  }
  function renderAttachments() {
    const wrap = $("agentAttachments"); if (!wrap) return;
    wrap.hidden = pendingAttachments.length === 0;
    wrap.innerHTML = pendingAttachments.map((a, i) => {
      const thumb = a.previewUrl ? `<img src="${a.previewUrl}" alt="" style="width:16px;height:16px;border-radius:4px;object-fit:cover;">` : "";
      return `<span class="agent-attachment-chip">${thumb}<span>${escapeHtml(a.name)} · ${fmtBytes(a.size)}</span><button type="button" data-ai="${i}" aria-label="remove attachment">×</button></span>`;
    }).join("");
    wrap.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => removeAttachment(Number(b.dataset.ai))));
  }
  function removeAttachment(idx) {
    const a = pendingAttachments[idx];
    if (a && a.previewUrl) { try { URL.revokeObjectURL(a.previewUrl); } catch (e) {} }
    pendingAttachments.splice(idx, 1);
    renderAttachments(); updateSendButton();
  }
  function clearAttachments() {
    pendingAttachments.forEach((a) => { if (a.previewUrl) try { URL.revokeObjectURL(a.previewUrl); } catch (e) {} });
    pendingAttachments = [];
    renderAttachments(); updateSendButton();
  }
  async function handleFiles(fileList) {
    const files = Array.from(fileList || []).slice(0, 8);
    for (const f of files) {
      if (pendingAttachments.length >= 8) break;
      const item = { name: f.name, size: f.size, type: f.type || "", text: "", previewUrl: "" };
      if (f.type.startsWith("image/")) item.previewUrl = URL.createObjectURL(f);
      if (/text|json|csv|markdown/.test(f.type) || /\.(txt|md|csv|json|log)$/i.test(f.name)) {
        try { item.text = (await f.text()).slice(0, 6000); } catch (e) {}
      }
      pendingAttachments.push(item);
    }
    renderAttachments(); updateSendButton();
    const inp = $("agentFileInput"); if (inp) inp.value = "";
  }

  /* ------------------------------ scrubber ------------------------------ */
  const scrubber = $("turnScrubber");
  const scrubPreview = $("turnScrubberPreview");
  const scrubNodes = $("turnScrubberNodes");
  const scrubThumb = $("turnScrubberThumb");
  let scrubDragging = false;
  function hideScrubber() {
    if (scrubber) { scrubber.classList.remove("is-visible"); scrubber.hidden = true; }
    if (scrubNodes) scrubNodes.innerHTML = "";
  }
  function scheduleScrubber() {
    if (scrubRaf) return;
    scrubRaf = requestAnimationFrame(() => { scrubRaf = 0; updateScrubber(); });
  }
  function updateScrubber() {
    if (!scrubber) return;
    const count = turns.length;
    if (count < 2) { hideScrubber(); return; }
    const scrollEl = $("agentScroll");
    const nodesWrap = scrubNodes;
    const trackH = Math.max(20, scrubber.clientHeight - 16);
    const scrollRect = scrollEl.getBoundingClientRect();
    const scrollH = Math.max(1, scrollEl.scrollHeight);
    // exact content positions of each user question
    const raw = turns.map((t) => {
      if (!t.userEl) return 0;
      const r = t.userEl.getBoundingClientRect();
      return r.top - scrollRect.top + scrollEl.scrollTop;
    });
    // distribute by real position, enforcing a 9px minimum visual gap
    let ys = raw.map((v) => 8 + clamp(v / scrollH, 0, 1) * trackH);
    for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + 9);
    if (ys[ys.length - 1] > 8 + trackH) {
      const overflow = ys[ys.length - 1] - (8 + trackH);
      for (let i = ys.length - 1; i >= 0; i--) ys[i] -= overflow * (i / Math.max(1, ys.length - 1));
    }
    // rebuild nodes if count changed
    if (nodesWrap.children.length !== count) {
      nodesWrap.innerHTML = "";
      turns.forEach((t, i) => {
        const n = document.createElement("span");
        n.className = "turn-scrubber-node";
        n.dataset.index = String(i);
        nodesWrap.appendChild(n);
      });
    }
    // active viewport thumb
    const viewTop = scrollEl.scrollTop;
    const viewBottom = viewTop + scrollEl.clientHeight;
    let firstVisible = -1, lastVisible = -1, nearestIdx = 0, nearestDist = Infinity;
    raw.forEach((contentY, i) => {
      if (contentY >= viewTop - 24 && contentY <= viewBottom + 24) {
        if (firstVisible < 0) firstVisible = i;
        lastVisible = i;
      }
      const d = Math.abs(contentY - (viewTop + scrollEl.clientHeight * 0.42));
      if (d < nearestDist) { nearestDist = d; nearestIdx = i; }
    });
    if (firstVisible < 0) { firstVisible = nearestIdx; lastVisible = nearestIdx; }
    // map thumb via actual positions
    const thumbTop = ys[firstVisible] - 8;
    const thumbBottom = ys[lastVisible] + 8;
    const thumbH = clamp(thumbBottom - thumbTop, 20, trackH);
    if (scrubThumb) {
      scrubThumb.style.top = (8 + clamp(thumbTop, 0, trackH - thumbH)) + "px";
      scrubThumb.style.height = thumbH + "px";
      scrubThumb.classList.toggle("gold", lastVisible === count - 1);
    }
    Array.from(nodesWrap.children).forEach((n, i) => {
      n.style.top = (ys[i] - 8) + "px";
      n.style.left = "50%";
      n.style.transform = "translate(-50%, -50%)";
      n.classList.toggle("active", i === nearestIdx);
    });
    turns.forEach((t, i) => { t._scrubY = 8 + ys[i] - 8; });
    scrubber.hidden = false;
    scrubber.classList.add("is-visible");
  }
  function scrubIndexFromEvent(ev) {
    const rect = scrubber.getBoundingClientRect();
    const y = clamp(ev.clientY - rect.top, 8, rect.height - 8);
    if (!turns.length) return 0;
    let best = 0, bestDist = Infinity;
    turns.forEach((t, i) => {
      const ty = t._scrubY != null ? t._scrubY : 8 + i / Math.max(1, turns.length - 1) * (rect.height - 16);
      const d = Math.abs(y - ty);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    return best;
  }
  function showScrubPreview(idx) {
    if (!scrubPreview || !turns[idx]) return;
    const t = turns[idx];
    const summary = t.question.length > 24 ? t.question.slice(0, 24) + "…" : t.question;
    const rect = scrubber.getBoundingClientRect();
    scrubPreview.innerHTML = `#${idx + 1} · ${escapeHtml(summary)}<span class="ts-meta">${escapeHtml(timeLabel(t.ts))}</span>`;
    scrubPreview.style.top = clamp((t._scrubY || 8) - 4, 0, rect.height - 40) + "px";
    scrubPreview.hidden = false;
    clearTimeout(previewHideTimer);
    requestAnimationFrame(() => scrubPreview.classList.add("show"));
  }
  function hideScrubPreview(delay = 300) {
    clearTimeout(previewHideTimer);
    previewHideTimer = setTimeout(() => {
      if (scrubPreview) { scrubPreview.classList.remove("show"); setTimeout(() => { scrubPreview.hidden = true; }, 170); }
    }, delay);
  }
  function jumpToTurn(idx, smooth = true) {
    const t = turns[idx]; if (!t || !t.userEl) return;
    const scrollEl = $("agentScroll");
    const target = Math.max(0, t.userEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop - 18);
    scrollEl.scrollTo({ top: target, behavior: smooth ? "smooth" : "auto" });
    if (smooth) {
      t.userEl.classList.add("turn-flash");
      setTimeout(() => { if (t.userEl) t.userEl.classList.remove("turn-flash"); }, 800);
    }
  }
  function bindScrubber() {
    if (!scrubber) return;
    scrubber.addEventListener("pointerdown", (ev) => {
      if (!scrubber.classList.contains("is-visible")) return;
      scrubbing = true; scrubDragging = true;
      try { scrubber.setPointerCapture(ev.pointerId); } catch (e) {}
      const idx = scrubIndexFromEvent(ev);
      showScrubPreview(idx);
      jumpToTurn(idx, true);
      ev.preventDefault();
    });
    scrubber.addEventListener("pointermove", (ev) => {
      if (!scrubber.classList.contains("is-visible")) return;
      if (!scrubbing) {
        const idx = scrubIndexFromEvent(ev);
        showScrubPreview(idx);
        return;
      }
      const idx = scrubIndexFromEvent(ev);
      showScrubPreview(idx);
      jumpToTurn(idx, false);
      ev.preventDefault();
    });
    const release = (ev) => {
      if (!scrubbing) return;
      scrubbing = false; scrubDragging = false;
      try { if (ev && ev.pointerId != null) scrubber.releasePointerCapture(ev.pointerId); } catch (e) {}
      hideScrubPreview(300);
    };
    scrubber.addEventListener("pointerup", release);
    scrubber.addEventListener("pointercancel", release);
    scrubber.addEventListener("pointerleave", () => { if (!scrubbing) hideScrubPreview(200); });
    document.addEventListener("pointerdown", (ev) => {
      if (scrubber.classList.contains("is-visible") && !scrubber.contains(ev.target)) hideScrubPreview(100);
    });
  }
  let scrubbing = false;
  function bindScrollScrubber() {
    const scrollEl = $("agentScroll");
    if (!scrollEl) return;
    let ticking = false;
    scrollEl.addEventListener("scroll", () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => { ticking = false; updateScrubber(); });
    }, { passive: true });
    window.addEventListener("resize", scheduleScrubber);
    const mo = new MutationObserver(scheduleScrubber);
    const msg = $("agentMessages"); if (msg) mo.observe(msg, { childList: true, subtree: true, characterData: true });
  }

  /* ------------------------------ model/menu ---------------------------- */
  function setModel(key, silent = false) {
    if (!MODELS[key]) return;
    currentModel = key;
    const cfg = MODELS[key];
    $("agentModelLabel").textContent = cfg.label;
    document.querySelectorAll(".agent-model-option").forEach((b) => b.classList.toggle("active", b.dataset.model === key));
    if (key === "fast") {
      $("pillDeepThink").classList.remove("active"); $("pillDeepThink").setAttribute("aria-pressed", "false");
    } else if (cfg.thinking) {
      $("pillDeepThink").classList.add("active"); $("pillDeepThink").setAttribute("aria-pressed", "true");
    }
    if (!silent) { closeModelMenu(); }
  }
  function openModelMenu() {
    const m = $("agentModelMenu");
    if (!m) return;
    const open = m.hidden;
    m.hidden = !open;
    $("agentModelPill").setAttribute("aria-expanded", String(open));
  }
  function closeModelMenu() {
    const m = $("agentModelMenu"); if (m) m.hidden = true;
    const p = $("agentModelPill"); if (p) p.setAttribute("aria-expanded", "false");
  }
  function askPrivacyGate(message) {
    return new Promise((resolve) => {
      const modal = $("agentPrivacyModal");
      if (!modal) return resolve(false);
      $("agentPrivacyMsg").textContent = message || "当前仅剩非零留存端点，是否确认继续？";
      modal.hidden = false;
      const cleanup = () => {
        $("agentPrivacyAllow").removeEventListener("click", allow);
        $("agentPrivacyCancel").removeEventListener("click", cancel);
        modal.hidden = true;
      };
      const allow = () => { cleanup(); resolve(true); };
      const cancel = () => { cleanup(); resolve(false); };
      $("agentPrivacyAllow").addEventListener("click", allow);
      $("agentPrivacyCancel").addEventListener("click", cancel);
    });
  }

  /* ------------------------------- events ------------------------------- */
  function bindEvents() {
    $("open-ai-drawer-nav")?.addEventListener("click", openAgent);
    $("open-ai-drawer-hero")?.addEventListener("click", openAgent);
    $("agentCloseBtn")?.addEventListener("click", closeAgent);
    $("agentBackdrop")?.addEventListener("click", closeAgent);
    $("agentNewBtn")?.addEventListener("click", () => {
      if (isStreaming) { toast("请先停止当前生成"); return; }
      currentSessionId = null;
      resetConversationDOM();
      showWelcome(true);
      setHistoryOpen(false);
      renderHistory();
      const inp = $("agentInput"); if (inp) inp.focus();
    });
    $("agentHistoryBtn")?.addEventListener("click", () => setHistoryOpen(!historyOpen));
    $("agentClearHistoryBtn")?.addEventListener("click", clearHistory);
    $("agentModelPill")?.addEventListener("click", (ev) => { ev.stopPropagation(); openModelMenu(); });
    document.querySelectorAll(".agent-model-option").forEach((b) => b.addEventListener("click", () => setModel(b.dataset.model)));
    document.querySelectorAll(".agent-window-modes button").forEach((b) => b.addEventListener("click", () => { setWindowMode(b.dataset.window); closeModelMenu(); }));
    $("agentPrivacyLock")?.addEventListener("change", (e) => { privacyLockEnabled = Boolean(e.target.checked); });
    document.addEventListener("pointerdown", (ev) => {
      const menu = $("agentModelMenu");
      if (menu && !menu.hidden && !menu.contains(ev.target) && !$("agentModelPill").contains(ev.target)) closeModelMenu();
    });
    $("orbitalAuthForm")?.addEventListener("submit", submitGate);
    $("agentComposer")?.addEventListener("submit", submitMessage);
    const input = $("agentInput");
    input?.addEventListener("input", () => { autoResizeInput(); updateSendButton(); });
    input?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); if (!isStreaming) submitMessage(ev); }
    });
    $("agentAttachBtn")?.addEventListener("click", () => $("agentFileInput")?.click());
    $("agentFileInput")?.addEventListener("change", (ev) => handleFiles(ev.target.files));
    $("pillDeepThink")?.addEventListener("click", () => {
      if (currentModel === "fast") { toast("Fast 模式固定关闭深度思考"); return; }
      const b = $("pillDeepThink"); const on = b.classList.toggle("active");
      b.setAttribute("aria-pressed", String(on));
    });
    $("pillLibrary")?.addEventListener("click", () => {
      const b = $("pillLibrary"); const on = b.classList.toggle("active");
      b.setAttribute("aria-pressed", String(on));
    });
    document.querySelectorAll(".agent-quick-card").forEach((b) => b.addEventListener("click", () => {
      const prompt = b.dataset.prompt || b.textContent.trim();
      const sc = b.dataset.scenario || null;
      openAndSend(prompt, sc);
    }));
    $("artifactCloseBtn")?.addEventListener("click", closeArtifact);
    $("artifactModal")?.addEventListener("click", (ev) => { if (ev.target === $("artifactModal")) closeArtifact(); });
    $("artifactCopyBtn")?.addEventListener("click", async () => {
      if (!activeArtifactTurn) return;
      try { await navigator.clipboard.writeText(activeArtifactTurn.content || ""); toast("已复制全文"); } catch (e) { toast("复制失败"); }
    });
    $("artifactDownloadBtn")?.addEventListener("click", () => {
      if (!activeArtifactTurn) return;
      const content = activeArtifactTurn.content || "";
      const name = (firstHeading(content).replace(/[^\w\u4e00-\u9fff.-]+/g, "_").slice(0, 40) || "leobiz_artifact") + ".md";
      const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    });
    document.addEventListener("keydown", (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") { ev.preventDefault(); if (isOpen()) closeAgent(); else openAgent(); }
      if (ev.key === "Escape") {
        if (!$("artifactModal").hidden) { closeArtifact(); return; }
        if (!$("agentPrivacyModal").hidden) { $("agentPrivacyCancel").click(); return; }
        if (isOpen()) { closeModelMenu(); setHistoryOpen(false); closeAgent(); }
      }
    });

    // Left-edge resize for drawer mode
    const handle = $("agentResizeHandle");
    let resizing = false, startX = 0, startW = 540;
    handle?.addEventListener("pointerdown", (ev) => {
      if (windowMode !== "drawer") return;
      resizing = true; startX = ev.clientX; startW = shell.getBoundingClientRect().width;
      shell.classList.add("is-resizing");
      try { handle.setPointerCapture(ev.pointerId); } catch (e) {}
      ev.preventDefault();
    });
    handle?.addEventListener("pointermove", (ev) => {
      if (!resizing) return;
      const w = clamp(startW + (startX - ev.clientX), 400, Math.min(920, window.innerWidth - 80));
      shell.style.setProperty("--agent-width", w + "px");
    });
    const endResize = (ev) => {
      if (!resizing) return;
      resizing = false; shell.classList.remove("is-resizing");
      const w = shell.getBoundingClientRect().width;
      savedWidth = w; localStorage.setItem(WIDTH_KEY, String(Math.round(w)));
      try { if (ev && ev.pointerId != null) handle.releasePointerCapture(ev.pointerId); } catch (e) {}
    };
    handle?.addEventListener("pointerup", endResize);
    handle?.addEventListener("pointercancel", endResize);
  }

  function init() {
    setWindowMode(windowMode);
    shell.style.setProperty("--agent-width", clamp(savedWidth, 400, 920) + "px");
    setHistoryOpen(false);
    setModel(currentModel, true);
    bindEvents();
    bindScrubber();
    bindScrollScrubber();
    updateSendButton();
    bootAuthAndData();
  }
  window.LeoBizAgent = { open: openAgent, close: closeAgent, openAndSend };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
