(() => {
  const TOKEN_KEY = "leobiz_advisor_token";
  let token = sessionStorage.getItem(TOKEN_KEY) || "";
  let currentSessionId = null;
  let currentScenario = "casual";
  let currentEngineMeta = null;
  let isStreaming = false;
  let pendingRetryPayload = null;

  const $ = (id) => document.getElementById(id);
  const gate = $("advGate");
  const authForm = $("advAuthForm");
  const authInput = $("advPasscodeInput");
  const authError = $("advAuthError");
  const shell = $("advShell");
  const msgList = $("advMessages");
  const welcome = $("advWelcome");
  const chatForm = $("advChatForm");
  const input = $("advInput");
  const sendBtn = $("advSendBtn");
  const toastEl = $("advToast");

  function toast(text) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => { toastEl.hidden = true; }, 2200);
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderInline(text) {
    let h = escapeHtml(text);
    h = h.replace(/`([^`]+)`/g, "<code>$1</code>");
    h = h.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    h = h.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return h;
  }

  function renderMarkdown(md) {
    const src = String(md || "");
    const parts = src.split(/```(?:[a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g);
    let html = "";
    for (let i = 0; i < parts.length; i++) {
      if (i % 2 === 1) {
        const code = parts[i].trim();
        html += `<div class="adv-code-block"><button type="button" class="adv-copy-btn" data-copy-text="${escapeHtml(code)}">一键复制话术</button><pre>${escapeHtml(code)}</pre></div>`;
        continue;
      }
      const lines = parts[i].split("\n");
      let inList = false;
      let inTable = false;
      for (let j = 0; j < lines.length; j++) {
        const raw = lines[j];
        const line = raw.trim();
        if (!line) {
          if (inList) { html += "</ul>"; inList = false; }
          if (inTable) { html += "</tbody></table>"; inTable = false; }
          continue;
        }
        if (line.startsWith("|") && line.endsWith("|")) {
          if (inList) { html += "</ul>"; inList = false; }
          if (/^\|[\s:|\-]+\|$/.test(line)) continue;
          const cells = line.slice(1, -1).split("|").map((c) => renderInline(c.trim()));
          if (!inTable) {
            html += "<table><thead><tr>" + cells.map((c) => `<th>${c}</th>`).join("") + "</tr></thead><tbody>";
            inTable = true;
          } else {
            html += "<tr>" + cells.map((c) => `<td>${c}</td>`).join("") + "</tr>";
          }
          continue;
        }
        if (inTable) { html += "</tbody></table>"; inTable = false; }
        if (line.startsWith("### ")) {
          if (inList) { html += "</ul>"; inList = false; }
          html += `<h3>${renderInline(line.slice(4))}</h3>`;
        } else if (line.startsWith("## ")) {
          if (inList) { html += "</ul>"; inList = false; }
          html += `<h3>${renderInline(line.slice(3))}</h3>`;
        } else if (line.startsWith("> ")) {
          if (inList) { html += "</ul>"; inList = false; }
          html += `<blockquote>${renderInline(line.slice(2))}</blockquote>`;
        } else if (line.startsWith("- ")) {
          if (!inList) { html += "<ul>"; inList = true; }
          html += `<li>${renderInline(line.slice(2))}</li>`;
        } else {
          if (inList) { html += "</ul>"; inList = false; }
          html += `<p>${renderInline(line)}</p>`;
        }
      }
      if (inList) html += "</ul>";
      if (inTable) html += "</tbody></table>";
    }
    return html;
  }

  async function apiFetch(url, opts = {}) {
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(url, Object.assign({}, opts, { headers }));
    if (res.status === 401) {
      token = "";
      sessionStorage.removeItem(TOKEN_KEY);
      gate.hidden = false;
      const lockBtn = $("advLockBtn");
      if (lockBtn) lockBtn.hidden = false;
      throw new Error("unauthorized");
    }
    return res;
  }

  async function loadStatus() {
    const res = await apiFetch("/api/advisor/status");
    const data = await res.json();
    if (!data.ok) return;
    currentEngineMeta = data.engine || null;
    $("advEngineStatus").textContent = data.engine.label;
    $("kpiBooks").textContent = (data.knowledge.book_rag_books || data.knowledge.books_count);
    $("kpiSkills").textContent = data.knowledge.skills_count;
    $("kpiKgNodes").textContent = data.knowledge.kg_nodes;
    $("kpiKgEdges").textContent = data.knowledge.kg_edges;
    $("kpiEvalLabel").textContent = data.eval_summary.status === "pending_milestone3" ? "待 M3" : data.eval_summary.public_bench;
  }

  async function loadSessions() {
    const res = await apiFetch("/api/advisor/sessions");
    const data = await res.json();
    const wrap = $("advSessionsList");
    if (!data.sessions || !data.sessions.length) {
      wrap.innerHTML = `<div class="adv-muted">暂无历史会话</div>`;
      return;
    }
    wrap.innerHTML = data.sessions.map((s) => `
      <div class="adv-session-item ${s.session_id === currentSessionId ? "is-active" : ""}" data-sid="${escapeHtml(s.session_id)}">
        <span class="adv-session-title">${escapeHtml(s.title)}</span>
      </div>
    `).join("");
    wrap.querySelectorAll(".adv-session-item").forEach((el) => {
      el.addEventListener("click", () => openSession(el.dataset.sid));
    });
  }

  async function openSession(sid) {
    currentSessionId = sid;
    const res = await apiFetch(`/api/advisor/sessions/${encodeURIComponent(sid)}`);
    const data = await res.json();
    msgList.innerHTML = "";
    if (!data.messages || !data.messages.length) {
      msgList.appendChild(welcome);
      welcome.hidden = false;
      return;
    }
    for (const m of data.messages) {
      if (m.role === "user") {
        appendUserMessage(m.content);
      } else {
        const ui = createAssistantMessageEl((m.meta && m.meta.engine && m.meta.engine.label) || "LeoBiz");
        if (m.thinking) {
          ui.thinkWrap.hidden = false;
          ui.thinkBody.textContent = m.thinking;
        }
        ui.mdEl.innerHTML = renderMarkdown(m.content);
        ui.rawContent = m.content;
        if (m.meta && m.meta.citations) {
          renderSourcesCard(ui, m.meta.citations);
        }
        bindMessageActions(ui);
      }
    }
    loadSessions();
    scrollBottom();
  }

  function scrollBottom() {
    msgList.scrollTop = msgList.scrollHeight;
  }

  function appendUserMessage(text) {
    if (welcome) welcome.hidden = true;
    const el = document.createElement("div");
    el.className = "adv-msg adv-msg-user";
    el.innerHTML = `<div class="adv-bubble">${escapeHtml(text).replace(/\n/g, "<br>")}</div>`;
    msgList.appendChild(el);
    scrollBottom();
  }

  function createAssistantMessageEl(labelText) {
    if (welcome) welcome.hidden = true;
    const el = document.createElement("div");
    el.className = "adv-msg adv-msg-ai";
    el.innerHTML = `
      <div class="adv-msg-head"><span class="adv-engine-tag">${escapeHtml(labelText || "LeoBiz v6.5")}</span></div>
      <details class="adv-think" hidden>
        <summary>深度思考与第三人称红队审计（&lt;think&gt;）</summary>
        <div class="adv-think-body"></div>
      </details>
      <div class="adv-bubble adv-md"></div>
      <div class="adv-msg-actions">
        <button type="button" class="adv-action-btn adv-copy-full">📋 复制全文</button>
        <button type="button" class="adv-action-btn adv-distill-btn" hidden>✨ 提炼为元认知技能卡</button>
      </div>
      <details class="adv-sources" hidden></details>
    `;
    msgList.appendChild(el);
    scrollBottom();
    return {
      el,
      engineTag: el.querySelector(".adv-engine-tag"),
      thinkWrap: el.querySelector(".adv-think"),
      thinkBody: el.querySelector(".adv-think-body"),
      mdEl: el.querySelector(".adv-md"),
      actionsEl: el.querySelector(".adv-msg-actions"),
      distillBtn: el.querySelector(".adv-distill-btn"),
      sourcesEl: el.querySelector(".adv-sources"),
      rawContent: "",
    };
  }

  function renderSourcesCard(ui, citations) {
    if (!ui || !citations) return;
    const container = ui.sourcesEl;
    const guard = citations.guard || {};
    const ok = guard.status === "verified";
    const books = citations.books || [];
    const paths = citations.ppr_paths || [];
    const skills = citations.skills || [];
    const lq = citations.leoquant_source;
    const hasCitations = Boolean(
      citations.has_citations !== undefined
        ? citations.has_citations
        : (books.length || paths.length || skills.length || (lq && lq.available))
    );
    if (!hasCitations) {
      container.hidden = true;
      if (ui.distillBtn) ui.distillBtn.hidden = true;
      return;
    }
    if (ui.distillBtn) ui.distillBtn.hidden = false;
    let bodyHtml = "";
    if (books.length) {
      bodyHtml += `<div><strong>参考书库切片：</strong>${books.map((b) => `《${escapeHtml(b.book_title)}》（${escapeHtml(b.chapter || "")} · ${escapeHtml(b.retriever)}）`).join("、")}</div>`;
    }
    if (paths.length) {
      bodyHtml += `<div><strong>跨书 PPR 图谱路径：</strong>${paths.map((p) => `<code>${escapeHtml(p.path_text)}</code>`).join(" ")}</div>`;
    }
    if (skills.length) {
      bodyHtml += `<div><strong>元认知行为卡：</strong>${skills.map((s) => `<code>${escapeHtml(s.behavior_id)}</code> ${escapeHtml(s.title)}`).join("；")}</div>`;
    }
    if (lq && lq.available) {
      bodyHtml += `<div><strong>LeoQuant 2 只读快照：</strong>信号日 <code>${escapeHtml(lq.signal_date)}</code>（${escapeHtml(lq.source_mode)}）</div>`;
    }
    container.innerHTML = `
      <summary>
        <span>参考书库 · PPR 图谱 · 技能卡出处</span>
        <span class="${ok ? "adv-guard-ok" : "adv-guard-warn"}">${escapeHtml(guard.badge_label || "✅ 校验通过")}</span>
      </summary>
      <div class="adv-sources-body">${bodyHtml}</div>
    `;
    container.hidden = false;
  }

  function bindCopyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast("已复制话术到剪贴板")).catch(() => toast("请手动复制"));
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      toast("已复制话术到剪贴板");
    }
  }

  function bindMessageActions(ui) {
    ui.el.querySelectorAll(".adv-copy-btn").forEach((btn) => {
      if (btn._bound) return;
      btn._bound = true;
      btn.addEventListener("click", () => bindCopyText(btn.dataset.copyText || ""));
    });
    const fullBtn = ui.el.querySelector(".adv-copy-full");
    if (fullBtn && !fullBtn._bound) {
      fullBtn._bound = true;
      fullBtn.addEventListener("click", () => bindCopyText(ui.rawContent || ui.mdEl.innerText));
    }
    const distillBtn = ui.el.querySelector(".adv-distill-btn");
    if (distillBtn && !distillBtn._bound) {
      distillBtn._bound = true;
      distillBtn.addEventListener("click", () => {
        $("advSkillTitle").value = "";
        $("advSkillTrigger").value = "";
        $("advSkillSteps").value = "1. 先剥离情绪核验事实与底线\n2. 列出可验证交换筹码\n3. 输出边界清晰的执行选项";
        $("advSkillPitfall").value = "未核算底线即无条件让步";
        $("advSkillCounter").value = "反例：直接答应降价；正例：用范围与付款节点做对价交换";
        $("advDistillModal").hidden = false;
      });
    }
  }

  async function sendMessage(text, opts = {}) {
    const query = (text || "").trim();
    if (!query || isStreaming) return;
    isStreaming = true;
    sendBtn.disabled = true;

    const payload = {
      message: query,
      session_id: currentSessionId,
      scenario: currentScenario,
      enable_thinking: $("advThinkingToggle").checked,
      red_team_mode: $("advRedTeamToggle").checked,
      high_privacy_lock: $("advPrivacyLock").checked,
      confirm_non_zdr_fallback: Boolean(opts.confirm_non_zdr_fallback),
    };

    if (!opts.isRetry) {
      appendUserMessage(query);
      input.value = "";
    }
    const ui = createAssistantMessageEl("LeoBiz 正在连接引擎…");
    let rawThink = "";
    let rawBody = "";

    try {
      const res = await apiFetch("/api/advisor/chat/stream", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!res.ok || !res.body) {
        ui.mdEl.textContent = "请求失败，请稍后重试。";
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() || "";
        for (const blk of chunks) {
          let evName = "message";
          let dataLine = "";
          for (const ln of blk.split("\n")) {
            if (ln.startsWith("event:")) evName = ln.slice(6).trim();
            if (ln.startsWith("data:")) dataLine += ln.slice(5).trim();
          }
          if (!dataLine) continue;
          let obj = {};
          try { obj = JSON.parse(dataLine); } catch { continue; }
          if (evName === "meta") {
            currentSessionId = obj.session_id || currentSessionId;
          } else if (evName === "engine") {
            currentEngineMeta = obj;
            ui.engineTag.textContent = obj.label || "LeoBiz";
            $("advEngineStatus").textContent = obj.label || $("advEngineStatus").textContent;
          } else if (evName === "privacy_gate") {
            ui.el.remove();
            pendingRetryPayload = query;
            $("advPrivacyMsg").textContent = obj.message || "当前仅剩非零留存端点，请确认是否继续。";
            $("advPrivacyModal").hidden = false;
            return;
          } else if (evName === "thinking_delta") {
            rawThink += obj.delta || "";
            ui.thinkWrap.hidden = false;
            ui.thinkBody.textContent = rawThink;
          } else if (evName === "content_delta") {
            rawBody += obj.delta || "";
            ui.rawContent = rawBody;
            ui.mdEl.innerHTML = renderMarkdown(rawBody);
            bindMessageActions(ui);
            scrollBottom();
          } else if (evName === "citations") {
            renderSourcesCard(ui, obj);
          } else if (evName === "error") {
            ui.engineTag.textContent = "🔴 未连接模型引擎";
            ui.mdEl.innerHTML = `<div class="adv-error">${escapeHtml(obj.error || "发生错误")}</div>`;
            if (ui.actionsEl) ui.actionsEl.hidden = true;
            if (ui.sourcesEl) ui.sourcesEl.hidden = true;
          }
        }
      }
      bindMessageActions(ui);
      loadSessions();
    } catch (e) {
      if (e.message !== "unauthorized") {
        ui.mdEl.textContent = "流式连接中断，请检查网络后重试。";
      }
    } finally {
      isStreaming = false;
      sendBtn.disabled = false;
      scrollBottom();
    }
  }

  function setScenario(sc) {
    currentScenario = sc;
    document.querySelectorAll(".adv-pill").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.scenario === sc);
    });
    if (sc === "casual") {
      $("advThinkingToggle").checked = false;
      $("advRedTeamToggle").checked = false;
    } else if (sc === "high_eq") {
      $("advThinkingToggle").checked = true;
      $("advRedTeamToggle").checked = false;
    } else {
      $("advThinkingToggle").checked = true;
      $("advRedTeamToggle").checked = true;
    }
  }

  // Event wiring
  document.querySelectorAll(".adv-pill").forEach((b) => {
    b.addEventListener("click", () => setScenario(b.dataset.scenario));
  });

  document.querySelectorAll(".adv-quick-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      setScenario(btn.dataset.sc);
      sendMessage(btn.dataset.q);
    });
  });

  $("advPrivacyLock").addEventListener("change", (e) => {
    if (e.target.checked) {
      const tier = currentEngineMeta && currentEngineMeta.tier;
      if (tier !== "track_a_ollama" && tier !== "track_b_cf_zdr") {
        toast("提示：开启高敏私密锁需启动本机 Ollama 隧道或配置 CF 零留存端点");
      }
    }
  });

  $("advSidebarToggle").addEventListener("click", () => shell.classList.toggle("is-collapsed"));
  $("advMobileOpenBtn").addEventListener("click", () => shell.classList.toggle("is-collapsed"));

  $("advNewChatBtn").addEventListener("click", () => {
    currentSessionId = null;
    msgList.innerHTML = "";
    msgList.appendChild(welcome);
    welcome.hidden = false;
    loadSessions();
  });

  $("advLockBtn").addEventListener("click", () => {
    token = "";
    sessionStorage.removeItem(TOKEN_KEY);
    gate.hidden = false;
  });

  authForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    authError.hidden = true;
    try {
      const res = await fetch("/api/advisor/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode: authInput.value }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        authError.textContent = data.error || data.detail || "口令错误";
        authError.hidden = false;
        return;
      }
      token = data.token;
      sessionStorage.setItem(TOKEN_KEY, token);
      gate.hidden = true;
      authInput.value = "";
      await Promise.all([loadStatus(), loadSessions()]);
    } catch {
      authError.textContent = "无法连接后端服务";
      authError.hidden = false;
    }
  });

  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    sendMessage(input.value);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input.value);
    }
  });

  $("advPrivacyCancel").addEventListener("click", () => {
    pendingRetryPayload = null;
    $("advPrivacyModal").hidden = true;
  });

  $("advPrivacyConfirm").addEventListener("click", () => {
    $("advPrivacyModal").hidden = true;
    const q = pendingRetryPayload;
    pendingRetryPayload = null;
    if (q) sendMessage(q, { confirm_non_zdr_fallback: true, isRetry: true });
  });

  $("advDistillCancel").addEventListener("click", () => { $("advDistillModal").hidden = true; });
  $("advDistillForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const steps = $("advSkillSteps").value.split("\n").map((s) => s.trim()).filter(Boolean);
    const res = await apiFetch("/api/advisor/skills/distill", {
      method: "POST",
      body: JSON.stringify({
        title: $("advSkillTitle").value,
        trigger: $("advSkillTrigger").value,
        steps,
        pitfall: $("advSkillPitfall").value,
        counterexample: $("advSkillCounter").value,
        scenario: currentScenario === "casual" ? "negotiation" : currentScenario,
      }),
    });
    const data = await res.json();
    if (data.ok) {
      $("advDistillModal").hidden = true;
      toast(`已提炼并入库，共 ${data.total_cards} 张元认知卡`);
      loadStatus();
    } else {
      toast(data.error || "保存失败");
    }
  });

  // Boot: direct entry by default; only show passcode gate when backend returns 401
  (async () => {
    try {
      await Promise.all([loadStatus(), loadSessions()]);
      gate.hidden = true;
    } catch (e) {
      if (e && e.message === "unauthorized") {
        gate.hidden = false;
        const lockBtn = $("advLockBtn");
        if (lockBtn) lockBtn.hidden = false;
      }
    }
  })();
})();
