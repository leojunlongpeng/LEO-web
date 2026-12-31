(() => {
  "use strict";
  const TOKEN_KEY = "leobiz_advisor_token";
  const LS_KEY = "leobiz_advisor_workbench_v1";
  const $ = (id) => document.getElementById(id);
  const shell = $("agentShell");
  if (!shell) return;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const isMobile = () => window.innerWidth <= 720;
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const fmtBytes = (n) => {
    const v = Number(n || 0);
    if (v < 1024) return v + " B";
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + " KB";
    return (v / 1024 / 1024).toFixed(1) + " MB";
  };
  const timeLabel = (iso) => {
    try { return new Date(iso || Date.now()).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }); }
    catch (e) { return ""; }
  };
  const dateTimeLabel = (iso) => {
    try { return new Date(iso || Date.now()).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }); }
    catch (e) { return ""; }
  };

  /* ------------------------------- icons -------------------------------- */
  const ICON = {
    pin: '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M9 4h6l-1 6 3.5 3v1.5h-11V13L10 10 9 4Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M12 14.5V21" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    rename: '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M13.5 6.5l4 4" stroke="currentColor" stroke-width="1.5"/></svg>',
    download: '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M12 3.5v11M7.8 10.5L12 14.7l4.2-4.2M4.5 19.5h15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M5 7h14M9 7V4.8h6V7M7.2 7l.8 12h8l.8-12M10 10.5v5M14 10.5v5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  /* ------------------------------- state -------------------------------- */
  let token = sessionStorage.getItem(TOKEN_KEY) || "";
  let authRequired = false;
  let booted = false;
  let currentSessionId = null;
  let turns = [];
  let turnSeq = 0;
  let isStreaming = false;
  let abortController = null;
  let activeStreamTurn = null;
  let currentModel = "pro";
  let privacyLockEnabled = false;
  let pendingAttachments = [];
  let sessionsCache = [];
  let sessionContentCache = {};
  let activeArtifactTurn = null;
  let artifactPaneOpen = false;
  let historyOpen = false;
  let historyPinned = false;
  let searchQuery = "";
  let windowMode = "modal"; // modal | split | fullscreen
  let splitPct = 46;
  let ideHistoryW = 250;
  let ideArtifactW = 42;
  let ideArtifactUnit = "%";
  let previewHideTimer = null;
  let scrubRaf = 0;
  let scrubbing = false;
  let exportMenuOpen = false;
  let prefetchingSearch = false;
  let privacyPending = null;

  /* --------------------------- local persistence ------------------------ */
  function defaultStore() {
    return {
      version: 1,
      sessions: {},
      order: [],
      prefs: {
        model: "pro", windowMode: "modal", splitPct: 46,
        ideHistoryW: 250, ideArtifactW: 42, ideArtifactUnit: "%",
        historyPinned: false, deepThink: true, library: true,
        privacyLock: false, lastSessionId: null,
      },
    };
  }
  function loadStore() {
    const d = defaultStore();
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return d;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return d;
      return {
        version: 1,
        sessions: parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
        order: Array.isArray(parsed.order) ? parsed.order : [],
        prefs: Object.assign(d.prefs, parsed.prefs || {}),
      };
    } catch (e) { return d; }
  }
  let store = loadStore();
  function persistStore() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(store)); } catch (e) { /* quota / private mode */ }
  }
  function isArtifactContent(text) {
    const c = String(text || "");
    if (c.length < 500) return false;
    const structured = /(^|\n)#{1,3}\s/.test(c) || /\|.+\|/.test(c) || /```/.test(c) || /(方案|报告|清单|话术|敏感性|框架|策略|尽调|合同)/.test(c);
    return structured || c.length >= 1300;
  }
  function firstHeading(md) {
    const m = String(md || "").match(/^#{1,3}\s+(.+)$/m);
    if (m) return m[1].trim().slice(0, 60);
    const first = String(md || "").split("\n").find((l) => l.trim().length > 4);
    return (first || "深度研究方案").replace(/[#*`]/g, "").trim().slice(0, 60) || "深度研究方案";
  }
  function serializeTurn(turn) {
    const user = { role: "user", content: turn.question || "", created_at: turn.ts || new Date().toISOString() };
    if (turn.attachments && turn.attachments.length) {
      user.attachments = turn.attachments.map((a) => ({ name: a.name, type: a.type, size: a.size }));
    }
    const assistant = {
      role: "assistant",
      content: turn.content || turn.rawContent || "",
      thinking: turn.thinking || "",
      created_at: turn.ts || new Date().toISOString(),
      favorite: Boolean(turn.favorite),
      meta: {
        citations: turn.citations || null,
        favorite: Boolean(turn.favorite),
        countdown: turn.cd ? { estimate: Number(turn.cd.estimate || 0), actual: Number(turn.cd.actual || 0) } : null,
        artifact: isArtifactContent(turn.content || turn.rawContent || "") ? firstHeading(turn.content || turn.rawContent) : null,
      },
    };
    return [user, assistant];
  }
  function collectCurrentRecord() {
    if (!turns.length) return null;
    const existing = currentSessionId ? store.sessions[currentSessionId] : null;
    const messages = [];
    for (const t of turns) {
      const pair = serializeTurn(t);
      messages.push(pair[0]);
      if (t.content || t.thinking || t.rawContent) messages.push(pair[1]);
    }
    const firstQ = turns[0] && turns[0].question ? turns[0].question : "新对话";
    const generatedTitle = firstQ.replace(/\s+/g, " ").trim().slice(0, 48) || "新对话";
    const title = existing && existing.customTitle && existing.title ? existing.title : (existing && existing.title && existing.title !== "新对话" && !existing.customTitle ? existing.title : generatedTitle);
    return {
      session_id: currentSessionId || existing?.session_id || null,
      title,
      customTitle: Boolean(existing && existing.customTitle),
      scenario: (turns[0] && turns[0].pending && turns[0].pending.payload && turns[0].pending.payload.scenario) || existing?.scenario || "auto",
      created_at: existing?.created_at || (turns[0] && turns[0].ts) || new Date().toISOString(),
      updated_at: new Date().toISOString(),
      pinned: Boolean(existing?.pinned),
      messages,
      artifacts: turns.filter((t) => isArtifactContent(t.content || t.rawContent || "")).map((t, i) => ({
        id: "art-" + i, title: firstHeading(t.content || t.rawContent), content: t.content || t.rawContent || "",
        created_at: t.ts || new Date().toISOString(),
      })),
    };
  }
  function ensureLocalSession() {
    if (!turns.length) return null;
    if (!currentSessionId) {
      const localId = "local-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
      adoptSessionId(localId);
    }
    const rec = collectCurrentRecord();
    if (!rec) return null;
    rec.session_id = currentSessionId;
    store.sessions[currentSessionId] = rec;
    if (!store.order.includes(currentSessionId)) store.order.unshift(currentSessionId);
    store.prefs.lastSessionId = currentSessionId;
    persistStore();
    return rec;
  }
  function adoptSessionId(newId) {
    if (!newId || newId === currentSessionId) { if (newId) currentSessionId = newId; return; }
    const old = currentSessionId;
    if (old && store.sessions[old]) {
      const oldRec = store.sessions[old];
      delete store.sessions[old];
      oldRec.session_id = newId;
      store.sessions[newId] = oldRec;
      store.order = store.order.map((x) => (x === old ? newId : x));
      if (store.prefs.lastSessionId === old) store.prefs.lastSessionId = newId;
      persistStore();
    }
    currentSessionId = newId;
  }
  function getLocalSession(sid) { return sid ? store.sessions[sid] || null : null; }
  let persistTimer = null;
  function schedulePersistCurrent() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => { ensureLocalSession(); }, 650);
  }
  function persistCurrent() { clearTimeout(persistTimer); return ensureLocalSession(); }

  /* --------------------------- markdown renderer ------------------------ */
  function renderMathExpr(expr, displayMode) {
    const clean = String(expr || "").trim();
    if (!clean) return "";
    if (window.katex && typeof window.katex.renderToString === "function") {
      try {
        return window.katex.renderToString(clean, {
          displayMode: !!displayMode,
          throwOnError: true,
          strict: "ignore",
        });
      } catch (_err) {
        return `<code class="agent-math-fallback">${escapeHtml(clean)}</code>`;
      }
    }
    return `<code class="agent-math-fallback">${escapeHtml(clean)}</code>`;
  }
  function renderInline(raw) {
    const tokens = [];
    const stash = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000INLTOK${idx}\u0000`;
    };
    let s = String(raw || "");
    // 1. Protect inline code first so $vars inside code are never parsed as math
    s = s.replace(/`([^`]+)`/g, (_m, code) => stash(`<code>${escapeHtml(code)}</code>`));
    // 2. Render \( ... \) inline math
    s = s.replace(/\\\(([\s\S]+?)\\\)/g, (_m, expr) => stash(renderMathExpr(expr, false)));
    // 3. Render safe $ ... $ inline math (skip pure currency like $300 or $1,234.56)
    s = s.replace(/\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g, (m, expr) => {
      if (/^\d+(?:[.,]\d+)?$/.test(expr.trim())) return m;
      return stash(renderMathExpr(expr, false));
    });
    s = escapeHtml(s);
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, label, url) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    s = s.replace(/\u0000INLTOK(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] || "");
    return s;
  }
  function renderMarkdown(md) {
    const src = String(md || "").replace(/\r\n/g, "\n");
    const codeBlocks = [];
    const mathBlocks = [];
    let text = src.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (m, lang, code) => {
      codeBlocks.push(code.trim()); return `\u0000CODEBLOCK${codeBlocks.length - 1}\u0000`;
    });
    // Protect against odd/unclosed $$ swallowing subsequent Chinese prose into a centered math block
    const ddCount = (text.match(/\$\$/g) || []).length;
    if (ddCount % 2 === 1) {
      const lastDd = text.lastIndexOf("$$");
      if (lastDd !== -1) text = text.slice(0, lastDd) + "&#36;&#36;" + text.slice(lastDd + 2);
    }
    text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr) => {
      if (expr.includes("\\begin{aligned}") && !expr.includes("\\end{aligned}")) {
        return `<code class="agent-math-fallback">${escapeHtml(expr.trim())}</code>`;
      }
      mathBlocks.push(renderMathExpr(expr, true));
      return `\n\u0000MATHBLOCK${mathBlocks.length - 1}\u0000\n`;
    });
    text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr) => {
      mathBlocks.push(renderMathExpr(expr, true));
      return `\n\u0000MATHBLOCK${mathBlocks.length - 1}\u0000\n`;
    });
    const lines = text.split("\n");
    let html = "", inUl = false, inOl = false, inTable = false, tableRows = [];
    const closeLists = () => { if (inUl) { html += "</ul>"; inUl = false; } if (inOl) { html += "</ol>"; inOl = false; } };
    const flushTable = () => {
      if (!inTable) return;
      let t = '<div class="agent-table-wrap"><table>';
      tableRows.forEach((cells, idx) => {
        if (idx === 0) t += "<thead><tr>" + cells.map((c) => `<th>${renderInline(c)}</th>`).join("") + "</tr></thead><tbody>";
        else t += "<tr>" + cells.map((c) => `<td>${renderInline(c)}</td>`).join("") + "</tr>";
      });
      t += "</tbody></table></div>";
      html += t; tableRows = []; inTable = false;
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) { closeLists(); flushTable(); continue; }
      const cbm = line.match(/^\u0000CODEBLOCK(\d+)\u0000$/);
      if (cbm) {
        closeLists(); flushTable();
        html += `<pre><code>${escapeHtml(codeBlocks[Number(cbm[1])] || "")}</code></pre>`;
        continue;
      }
      const mbm = line.match(/^\u0000MATHBLOCK(\d+)\u0000$/);
      if (mbm) {
        closeLists(); flushTable();
        html += `<div class="agent-math-block">${mathBlocks[Number(mbm[1])] || ""}</div>`;
        continue;
      }
      if (line.startsWith("|") && line.endsWith("|")) {
        closeLists();
        const cells = line.slice(1, -1).split("|").map((c) => c.trim());
        if (/^[\s:|\-]+$/.test(line) && cells.every((c) => /^:?-{2,}:?$/.test(c))) { inTable = true; continue; }
        inTable = true; tableRows.push(cells); continue;
      }
      if (inTable) flushTable();
      if (/^#{1,4}\s+/.test(line)) {
        closeLists(); const lvl = Math.min(4, line.match(/^#+/)[0].length);
        html += `<h${lvl}>${renderInline(line.replace(/^#+\s+/, ""))}</h${lvl}>`;
      } else if (/^>\s?/.test(line)) {
        closeLists(); html += `<blockquote>${renderInline(line.replace(/^>\s?/, ""))}</blockquote>`;
      } else if (/^[-*+]\s+/.test(line)) {
        if (inOl) { html += "</ol>"; inOl = false; }
        if (!inUl) { html += "<ul>"; inUl = true; }
        html += `<li>${renderInline(line.replace(/^[-*+]\s+/, ""))}</li>`;
      } else if (/^\d+[.)]\s+/.test(line)) {
        if (inUl) { html += "</ul>"; inUl = false; }
        const olMatch = line.match(/^(\d+)[.)]\s+/);
        const startNum = olMatch ? Number(olMatch[1]) : 1;
        if (!inOl) { html += startNum > 1 ? `<ol start="${startNum}">` : "<ol>"; inOl = true; }
        html += `<li>${renderInline(line.replace(/^\d+[.)]\s+/, ""))}</li>`;
      } else if (/^---+$/.test(line)) {
        closeLists(); html += "<hr>";
      } else {
        closeLists(); html += `<p>${renderInline(line)}</p>`;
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
  function countCitations(cit) {
    if (!cit) return 0;
    return (cit.books || []).length + (cit.skills || []).length + (cit.ppr_paths || []).length + (cit.leoquant_source && cit.leoquant_source.available ? 1 : 0);
  }

  /* -------------------------------- toast ------------------------------- */
  function toast(text) {
    const el = $("agentToast"); if (!el) return;
    el.textContent = text; el.hidden = false;
    requestAnimationFrame(() => el.classList.add("show"));
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.classList.remove("show"); setTimeout(() => { el.hidden = true; }, 180); }, 2000);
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
    const gate = $("orbitalAuthGate"); if (!gate) return;
    gate.hidden = false;
    const err = $("orbitalAuthError");
    if (err) { err.hidden = !message; err.textContent = message || ""; }
    setTimeout(() => { const inp = $("orbitalPasscodeInput"); if (inp) inp.focus(); }, 60);
  }
  function hideGate() { const gate = $("orbitalAuthGate"); if (gate) gate.hidden = true; }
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
    // Restore last active conversation from local persistence (and backend fallback).
    const lastId = store.prefs.lastSessionId;
    if (lastId && !turns.length) {
      const local = getLocalSession(lastId);
      if (local && local.messages && local.messages.length) {
        currentSessionId = lastId;
        renderSessionRecord(local);
      } else if (sessionsCache.some((s) => s.session_id === lastId)) {
        await openSession(lastId, true);
      }
    }
  }
  async function submitGate(ev) {
    ev.preventDefault();
    const input = $("orbitalPasscodeInput");
    const err = $("orbitalAuthError");
    try {
      const r = await fetch("/api/advisor/auth", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode: input ? input.value : "" }),
      });
      if (!r.ok) throw new Error("口令错误");
      const d = await r.json();
      token = d.token || ""; sessionStorage.setItem(TOKEN_KEY, token);
      if (input) input.value = "";
      if (err) err.hidden = true;
      hideGate(); booted = false;
      await bootAuthAndData();
      toast("已解锁 LeoBiz 私密终端");
    } catch (e) {
      if (err) { err.hidden = false; err.textContent = "口令无效，请重试"; }
    }
  }

  /* ---------------------------- window / layout ------------------------- */
  function isOpen() { return shell.classList.contains("open"); }
  function normalizedMode(mode) {
    if (mode === "center" || mode === "drawer") return "modal";
    if (!["modal", "split", "fullscreen"].includes(mode)) return "modal";
    return mode;
  }
  function applyShellMode() {
    const mode = normalizedMode(windowMode);
    windowMode = mode;
    shell.classList.remove("mode-modal", "mode-split", "mode-fullscreen", "mode-center", "mode-drawer");
    shell.classList.add("mode-" + mode);
    const open = isOpen();
    document.body.classList.toggle("agent-split", open && mode === "split");
    document.body.style.setProperty("--split-width", splitPct + "vw");
    shell.style.setProperty("--split-width", splitPct + "vw");
    shell.style.setProperty("--ide-history-w", ideHistoryW + "px");
    shell.style.setProperty("--ide-artifact-w", ideArtifactW + ideArtifactUnit);
    if (mode !== "fullscreen" && artifactPaneOpen) artifactPaneOpen = false;
    if (mode === "fullscreen" && open && !historyOpen && historyPinned) historyOpen = true;
    const backdrop = $("agentBackdrop");
    if (backdrop) {
      if (!open || mode !== "modal") {
        backdrop.classList.remove("is-open");
        backdrop.hidden = true;
      } else {
        backdrop.hidden = false;
        requestAnimationFrame(() => backdrop.classList.add("is-open"));
      }
    }
    document.querySelectorAll(".agent-window-modes button").forEach((b) => b.classList.toggle("active", b.dataset.window === mode));
    const splitBtn = $("agentSplitBtn"), fullBtn = $("agentFullscreenBtn");
    if (splitBtn) { splitBtn.classList.toggle("active", mode === "split"); splitBtn.setAttribute("aria-pressed", String(mode === "split")); }
    if (fullBtn) { fullBtn.classList.toggle("active", mode === "fullscreen"); fullBtn.setAttribute("aria-pressed", String(mode === "fullscreen")); }
    applyPaneLayout();
    scheduleScrubber();
  }
  function applyPaneLayout() {
    const mode = normalizedMode(windowMode);
    const open = isOpen();
    const showArtifactPane = open && mode === "fullscreen" && artifactPaneOpen && Boolean(activeArtifactTurn);
    const pane = $("artifactPane"), artHandle = $("artifactResizeHandle"), histHandle = $("historyResizeHandle");
    if (pane) pane.hidden = !showArtifactPane;
    if (artHandle) artHandle.hidden = !showArtifactPane;
    if (histHandle) histHandle.hidden = !(open && mode === "fullscreen" && historyOpen);
    const drawer = $("agentHistoryDrawer");
    if (drawer) drawer.classList.toggle("is-collapsed", !historyOpen);
    const pinBtn = $("agentPinHistoryBtn");
    if (pinBtn) pinBtn.setAttribute("aria-pressed", String(historyPinned));
    const backdrop = $("agentBackdrop");
    if (backdrop && open && mode === "modal") {
      backdrop.hidden = false;
      backdrop.classList.add("is-open");
    }
    if (mode !== "fullscreen" || !showArtifactPane) {
      // keep pane hidden in every non-IDE state
      if (pane) pane.hidden = true;
    }
    scheduleScrubber();
  }
  function setWindowMode(mode, opts = {}) {
    windowMode = normalizedMode(mode);
    if (isMobile() && windowMode === "split") windowMode = "modal";
    store.prefs.windowMode = windowMode; persistStore();
    if (windowMode === "fullscreen") {
      if (!historyPinned) historyOpen = true;
      historyOpen = true;
    }
    applyShellMode();
    if (windowMode === "fullscreen") {
      // default open history column for IDE mode
      historyOpen = true;
      applyPaneLayout();
    }
    window.dispatchEvent(new Event("resize"));
    setTimeout(() => { scheduleScrubber(); window.dispatchEvent(new Event("resize")); }, 320);
    if (!opts.silent) {
      if (windowMode === "split") toast("已进入主页分屏 · 左侧行情与实验室可继续操作");
      else if (windowMode === "fullscreen") toast("已进入全屏三栏旗舰工作台");
      else toast("已切换至居中悬浮窗");
    }
  }
  function setHistoryOpen(open) {
    historyOpen = Boolean(open);
    const drawer = $("agentHistoryDrawer");
    if (drawer) drawer.classList.toggle("is-collapsed", !historyOpen);
    applyPaneLayout();
    scheduleScrubber();
  }
  function openAgent(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    windowMode = normalizedMode(windowMode);
    if (isMobile() && windowMode === "split") windowMode = "modal";
    const backdrop = $("agentBackdrop");
    if (windowMode === "fullscreen") {
      historyOpen = true;
      artifactPaneOpen = artifactPaneOpen && Boolean(activeArtifactTurn);
    } else if (windowMode === "split") {
      historyOpen = false;
    }
    shell.classList.add("open");
    shell.setAttribute("aria-hidden", "false");
    document.body.classList.add("agent-open");
    applyShellMode();
    closeModelMenu();
    closeExportMenu();
    scheduleScrubber();
    setTimeout(() => { const inp = $("agentInput"); if (inp && !isStreaming) inp.focus(); }, 120);
  }
  function closeAgent() {
    shell.classList.remove("open");
    shell.setAttribute("aria-hidden", "true");
    document.body.classList.remove("agent-open", "agent-split");
    const backdrop = $("agentBackdrop");
    if (backdrop) { backdrop.classList.remove("is-open"); setTimeout(() => { if (!isOpen()) backdrop.hidden = true; }, 280); }
    closeModelMenu(); closeExportMenu();
    const pane = $("artifactPane"); if (pane) pane.hidden = true;
    const artHandle = $("artifactResizeHandle"); if (artHandle) artHandle.hidden = true;
    const histHandle = $("historyResizeHandle"); if (histHandle) histHandle.hidden = true;
    scheduleScrubber();
  }

  /* ------------------------------ sessions ------------------------------ */
  async function loadSessions() {
    let backend = [];
    try {
      const res = await apiFetch("/api/advisor/sessions");
      if (res.ok) { const d = await res.json(); backend = Array.isArray(d.sessions) ? d.sessions : []; }
    } catch (e) { /* keep local sessions */ }
    const localMap = store.sessions || {};
    const map = new Map();
    for (const s of backend) {
      const sid = s.session_id;
      const l = localMap[sid];
      map.set(sid, {
        session_id: sid,
        title: l && l.customTitle ? l.title : (l && l.title && l.messages && l.messages.length ? l.title : (s.title || (l && l.title) || "未命名对话")),
        scenario: s.scenario || l?.scenario || "auto",
        created_at: s.created_at || l?.created_at || new Date().toISOString(),
        updated_at: (l && l.updated_at && new Date(l.updated_at) > new Date(s.updated_at || 0)) ? l.updated_at : (s.updated_at || l?.updated_at),
        pinned: Boolean(l && l.pinned),
        hasLocal: Boolean(l && l.messages && l.messages.length),
        preview: l && l.messages ? ((l.messages.find((m) => m.role === "user") || {}).content || "") : "",
      });
    }
    for (const sid of Object.keys(localMap)) {
      if (map.has(sid)) continue;
      const l = localMap[sid];
      map.set(sid, {
        session_id: sid, title: l.title || "未命名对话", scenario: l.scenario || "auto",
        created_at: l.created_at, updated_at: l.updated_at, pinned: Boolean(l.pinned),
        hasLocal: Boolean(l.messages && l.messages.length),
        preview: l.messages ? ((l.messages.find((m) => m.role === "user") || {}).content || "") : "",
      });
    }
    sessionsCache = [...map.values()].sort((a, b) => new Date(b.updated_at || 0) - new Date(a.updated_at || 0));
    renderHistory();
  }
  function dateGroupKey(iso) {
    const d = new Date(iso || 0); const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (start === startToday) return "今天";
    if (start === startToday - 86400000) return "昨天";
    if (start >= startToday - 6 * 86400000) return "近 7 天";
    return "更早";
  }
  function sessionHaystack(s) {
    const local = store.sessions[s.session_id];
    const cached = sessionContentCache[s.session_id];
    const parts = [s.title || "", s.scenario || "", s.preview || ""];
    const pushMsgs = (msgs) => { if (Array.isArray(msgs)) msgs.forEach((m) => parts.push(m.content || "", m.thinking || "")); };
    if (local) { pushMsgs(local.messages); (local.artifacts || []).forEach((a) => parts.push(a.title || "", a.content || "")); }
    if (cached) pushMsgs(cached);
    return parts.join(" ").toLowerCase();
  }
  async function prefetchSearchContents() {
    if (prefetchingSearch || searchQuery.trim().length < 2) return;
    const pending = sessionsCache.filter((s) => !(store.sessions[s.session_id] && store.sessions[s.session_id].messages && store.sessions[s.session_id].messages.length) && !sessionContentCache[s.session_id]).slice(0, 16);
    if (!pending.length) return;
    prefetchingSearch = true;
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const s = pending[cursor++];
        try {
          const res = await apiFetch(`/api/advisor/sessions/${encodeURIComponent(s.session_id)}`);
          if (res.ok) { const d = await res.json(); sessionContentCache[s.session_id] = d.messages || []; }
        } catch (e) { /* ignore */ }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    prefetchingSearch = false;
    if (searchQuery.trim()) renderHistory();
  }
  function renderHistory() {
    const list = $("agentHistoryList"); if (!list) return;
    const q = searchQuery.trim().toLowerCase();
    let items = sessionsCache.slice();
    if (q) items = items.filter((s) => sessionHaystack(s).includes(q));
    const groups = [];
    if (q) {
      groups.push({ label: `搜索结果 · ${items.length}`, items });
    } else {
      const pinned = items.filter((s) => s.pinned);
      if (pinned.length) groups.push({ label: "置顶", items: pinned });
      const rest = items.filter((s) => !s.pinned);
      const buckets = new Map([["今天", []], ["昨天", []], ["近 7 天", []], ["更早", []]]);
      rest.forEach((s) => buckets.get(dateGroupKey(s.updated_at)).push(s));
      ["今天", "昨天", "近 7 天", "更早"].forEach((label) => { if (buckets.get(label).length) groups.push({ label, items: buckets.get(label) }); });
    }
    if (!groups.length) {
      list.innerHTML = `<div class="agent-history-empty">${q ? "没有匹配的会话" : "暂无历史会话"}</div>`;
      return;
    }
    const html = [];
    for (const g of groups) {
      html.push(`<div class="agent-history-group-label">${escapeHtml(g.label)}</div>`);
      for (const s of g.items) {
        const active = s.session_id === currentSessionId ? " active" : "";
        const pinClass = s.pinned ? " is-pinned" : "";
        const preview = s.preview ? ` · ${escapeHtml(String(s.preview).replace(/\s+/g, " ").slice(0, 30))}` : "";
        html.push(`<div class="agent-history-item${active}" data-sid="${escapeHtml(s.session_id)}">
          <button type="button" class="hi-main" data-open="1">
            <span class="hi-title">${escapeHtml(s.title || "未命名对话")}</span>
            <span class="hi-meta">${escapeHtml(s.scenario || "auto")} · ${escapeHtml(dateTimeLabel(s.updated_at))}${preview}</span>
          </button>
          <div class="hi-actions">
            <button type="button" data-act="pin" class="${pinClass}" title="${s.pinned ? "取消置顶" : "置顶会话"}" aria-label="置顶">${ICON.pin}</button>
            <button type="button" data-act="rename" title="重命名" aria-label="重命名">${ICON.rename}</button>
            <button type="button" data-act="export" title="导出为 .md" aria-label="导出">${ICON.download}</button>
            <button type="button" data-act="delete" class="danger" title="删除会话" aria-label="删除">${ICON.trash}</button>
          </div>
        </div>`);
      }
    }
    list.innerHTML = html.join("");
  }
  function findSessionMeta(sid) { return sessionsCache.find((s) => s.session_id === sid) || null; }
  function ensureStoreRecordForSid(sid) {
    if (!store.sessions[sid]) {
      const meta = findSessionMeta(sid) || { session_id: sid, title: "未命名对话", scenario: "auto", created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      store.sessions[sid] = {
        session_id: sid, title: meta.title || "未命名对话", customTitle: false,
        scenario: meta.scenario || "auto", created_at: meta.created_at || new Date().toISOString(),
        updated_at: meta.updated_at || new Date().toISOString(), pinned: Boolean(meta.pinned),
        messages: [], artifacts: [],
      };
      if (!store.order.includes(sid)) store.order.unshift(sid);
    }
    return store.sessions[sid];
  }
  async function getSessionContent(sid) {
    const local = getLocalSession(sid);
    if (local && local.messages && local.messages.length) return local;
    if (sessionContentCache[sid]) {
      const rec = ensureStoreRecordForSid(sid);
      rec.messages = sessionContentCache[sid];
      return rec;
    }
    try {
      const res = await apiFetch(`/api/advisor/sessions/${encodeURIComponent(sid)}`);
      if (res.ok) {
        const d = await res.json();
        const rec = ensureStoreRecordForSid(sid);
        rec.messages = d.messages || [];
        sessionContentCache[sid] = rec.messages;
        persistStore();
        return rec;
      }
    } catch (e) { /* ignore */ }
    return local || ensureStoreRecordForSid(sid);
  }
  async function openSession(sid, silent = false) {
    if (isStreaming) { toast("请先停止当前生成"); return; }
    currentSessionId = sid;
    store.prefs.lastSessionId = sid; persistStore();
    const rec = await getSessionContent(sid);
    if (rec && !rec.title && findSessionMeta(sid)) rec.title = findSessionMeta(sid).title;
    renderSessionRecord(rec);
    renderHistory();
    if (!silent) setHistoryOpen(windowMode === "fullscreen" ? true : false);
    closeArtifactPane();
  }
  function sessionToMarkdown(rec) {
    const title = rec.title || "LeoBiz 对话";
    const lines = [`# ${title}`, "", `> 导出时间：${new Date().toLocaleString("zh-CN")}`, ""];
    const msgs = rec.messages || [];
    msgs.forEach((m) => {
      if (m.role === "user") {
        lines.push("## 用户", "", m.content || "", "");
      } else if (m.role === "assistant") {
        lines.push("## LeoBiz", "", m.content || "", "");
        if (m.thinking) {
          lines.push("<details>", "<summary>思考过程</summary>", "", m.thinking, "", "</details>", "");
        }
        const cites = m.meta && m.meta.citations;
        if (cites && countCitations(cites)) {
          const books = (cites.books || []).map((b) => `《${b.book_title || ""}》${b.chapter ? "（" + b.chapter + "）" : ""}`).join("、");
          if (books) lines.push(`> 参考来源：${books}`, "");
        }
      }
    });
    if (rec.artifacts && rec.artifacts.length) {
      lines.push("---", "", "## Artifacts", "");
      rec.artifacts.forEach((a) => lines.push(`### ${a.title || "方案"}`, "", a.content || "", ""));
    }
    return lines.join("\n");
  }
  function downloadText(filename, text, mime = "text/plain;charset=utf-8") {
    const blob = new Blob([text], { type: mime });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }
  async function exportSession(sid, format) {
    const rec = await getSessionContent(sid);
    if (!rec || !(rec.messages || []).length) { toast("该会话暂无可导出内容"); return; }
    const safeName = (rec.title || "leobiz").replace(/[^\w\u4e00-\u9fff.-]+/g, "_").slice(0, 42) || "leobiz";
    if (format === "json") {
      downloadText(safeName + ".json", JSON.stringify({ exported_at: new Date().toISOString(), session_id: sid, title: rec.title, messages: rec.messages, artifacts: rec.artifacts || [] }, null, 2), "application/json;charset=utf-8");
    } else {
      downloadText(safeName + ".md", sessionToMarkdown(rec), "text/markdown;charset=utf-8");
    }
    toast(`已导出 ${format === "json" ? ".json" : ".md"} 备份`);
  }
  function exportCurrent(format) {
    if (!turns.length) { toast("当前没有可导出的对话"); return; }
    const rec = ensureLocalSession();
    if (!rec) return;
    const safeName = (rec.title || "leobiz").replace(/[^\w\u4e00-\u9fff.-]+/g, "_").slice(0, 42) || "leobiz";
    if (format === "md") downloadText(safeName + ".md", sessionToMarkdown(rec), "text/markdown;charset=utf-8");
    else if (format === "json") downloadText(safeName + ".json", JSON.stringify({ exported_at: new Date().toISOString(), ...rec }, null, 2), "application/json;charset=utf-8");
    else if (format === "copy") {
      const text = rec.messages.map((m) => `${m.role === "user" ? "用户" : "LeoBiz"}：\n${m.content || ""}`).join("\n\n");
      copyText(text, "已复制整段对话");
      return;
    }
    toast(`已导出 ${format === "json" ? ".json" : ".md"} 备份`);
  }
  async function copyText(text, okMsg) {
    try { await navigator.clipboard.writeText(text || ""); toast(okMsg || "已复制"); }
    catch (e) { toast("复制失败，请手动选择"); }
  }
  async function clearHistory() {
    if (isStreaming) { toast("请先停止当前生成"); return; }
    if (!sessionsCache.length && !Object.keys(store.sessions).length) { toast("暂无历史会话"); return; }
    if (!window.confirm("确认清空全部历史会话？该操作不可恢复。")) return;
    const backendIds = sessionsCache.filter((s) => !String(s.session_id).startsWith("local-")).map((s) => s.session_id);
    for (const sid of backendIds) {
      try { await apiFetch(`/api/advisor/sessions/${encodeURIComponent(sid)}`, { method: "DELETE" }); } catch (e) {}
    }
    store.sessions = {}; store.order = []; store.prefs.lastSessionId = null; persistStore();
    sessionsCache = []; sessionContentCache = {};
    currentSessionId = null;
    resetConversationDOM(); showWelcome(true); renderHistory(); closeArtifactPane();
    toast("历史会话已清空");
  }

  /* --------------------------- conversation DOM ------------------------- */
  function resetConversationDOM() {
    const messages = $("agentMessages"); if (messages) messages.innerHTML = "";
    turns = []; turnSeq = 0;
    const w = $("agentWelcome"); if (w) w.classList.remove("is-hidden");
    hideScrubber();
    updateSendButton();
  }
  function showWelcome(show) { const w = $("agentWelcome"); if (w) w.classList.toggle("is-hidden", !show); }
  function scrollToBottom(smooth = true) {
    const el = $("agentScroll"); if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }
  function nearBottom() {
    const el = $("agentScroll"); if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 180;
  }
  function addTurn(question, tsIso, attachments) {
    const messages = $("agentMessages"); if (!messages) return null;
    const turn = {
      id: ++turnSeq, question: String(question || "").trim(), ts: tsIso || new Date().toISOString(),
      attachments: attachments || [], userEl: null, rowEl: null, assistantEl: null, assistantUi: null,
      rawContent: "", revealed: 0, content: "", thinking: "", citations: null, favorite: false,
      pending: null, cd: null, artifactEl: null, stopped: false, _finished: false,
    };
    const row = document.createElement("div");
    row.className = "agent-turn"; row.dataset.turnId = String(turn.id);
    const userRow = document.createElement("div"); userRow.className = "agent-user-row";
    const bubble = document.createElement("div"); bubble.className = "agent-user-msg";
    const textNode = document.createElement("div"); textNode.textContent = turn.question;
    bubble.appendChild(textNode);
    if (attachments && attachments.length) {
      const chip = document.createElement("div");
      chip.className = "agent-attachment-chip";
      chip.style.marginTop = "6px";
      chip.textContent = attachments.map((a) => "📎 " + a.name).join(" · ");
      bubble.appendChild(chip);
    }
    userRow.appendChild(bubble); row.appendChild(userRow); messages.appendChild(row);
    turn.userEl = bubble; turn.rowEl = row;
    turns.push(turn);
    return turn;
  }
  function createAssistantEl(turn) {
    const container = document.createElement("div");
    container.className = "agent-assistant";
    const head = document.createElement("div");
    head.className = "agent-assistant-head";
    head.innerHTML = `<span class="brand-dot"></span><span>LEOBIZ ORBITAL · 智能推演</span>`;

    const countdown = document.createElement("div");
    countdown.className = "agent-countdown";
    countdown.hidden = true;
    countdown.innerHTML = `
      <div class="agent-countdown-main">
        <span class="cd-dot"></span>
        <span class="cd-stage">正在拆解问题与检索书库…</span>
        <span class="cd-time"><span class="cd-prefix">预计</span><span class="cd-num">0.0s</span></span>
        <span class="cd-done-label"><span>✓</span><span class="cd-done-text">推演完成</span><span class="cd-done-toggle">查看思考过程 ⌄</span></span>
        <button type="button" class="cd-expand" hidden>立即展开</button>
        <button type="button" class="cd-toggle" title="展开 / 收起思考过程">思考过程 ⌄</button>
      </div>
      <div class="agent-countdown-bar"><i></i></div>
      <div class="agent-countdown-think"></div>`;

    const md = document.createElement("div"); md.className = "agent-md";
    const actions = document.createElement("div"); actions.className = "agent-actions"; actions.hidden = true;
    const sources = document.createElement("details"); sources.className = "agent-sources"; sources.hidden = true;
    container.appendChild(head); container.appendChild(countdown);
    container.appendChild(md); container.appendChild(actions); container.appendChild(sources);
    turn.rowEl.appendChild(container);
    turn.assistantEl = container;
    turn.assistantUi = {
      head, countdown, md, actions, sources,
      cdStage: countdown.querySelector(".cd-stage"),
      cdPrefix: countdown.querySelector(".cd-prefix"),
      cdNum: countdown.querySelector(".cd-num"),
      cdTime: countdown.querySelector(".cd-time"),
      cdDoneLabel: countdown.querySelector(".cd-done-label"),
      cdDoneText: countdown.querySelector(".cd-done-text"),
      cdDoneToggle: countdown.querySelector(".cd-done-toggle"),
      cdExpand: countdown.querySelector(".cd-expand"),
      cdToggle: countdown.querySelector(".cd-toggle"),
      cdBar: countdown.querySelector(".agent-countdown-bar i"),
      cdThink: countdown.querySelector(".agent-countdown-think"),
    };
    const ui = turn.assistantUi;
    ui.cdToggle.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const open = countdown.classList.toggle("is-open");
      if (turn.cd) turn.cd.thinkUserCollapsed = !open;
      ui.cdToggle.textContent = open ? "思考过程 ⌃" : "思考过程 ⌄";
    });
    ui.cdExpand.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (turn.cd && turn.cd.phase !== "done") beginRelease(turn);
    });
    ui.cdDoneLabel.addEventListener("click", () => {
      const open = countdown.classList.toggle("is-open");
      ui.cdDoneToggle.textContent = open ? "收起思考过程 ⌃" : "查看思考过程 ⌄";
    });
    return container;
  }
  function setThinkingText(turn, text) {
    const ui = turn.assistantUi; if (!ui || !ui.cdThink) return;
    const rawBooks = (turn.citations && Array.isArray(turn.citations.books)) ? turn.citations.books : [];
    const seen = new Set();
    const titles = [];
    for (const b of rawBooks) {
      const t = String((b && b.book_title) || "").replace(/\.(?:pdf|epub|rar|zip|txt)$/i, "").replace(/[\(（](?:NEW|宏观卡片|珍藏版)[\)）]/gi, "").trim();
      if (t && !seen.has(t)) { seen.add(t); titles.push(t); }
      if (titles.length >= 3) break;
    }
    const cleanText = String(text || "");
    if (titles.length) {
      ui.cdThink.innerHTML = `<div class="agent-think-refs">已检索参考：${escapeHtml(titles.join(" · "))}</div>${cleanText ? `<div class="agent-think-body">${escapeHtml(cleanText)}</div>` : ""}`;
    } else {
      ui.cdThink.textContent = cleanText;
    }
  }
  function renderStreamingContent(turn) {
    const ui = turn.assistantUi; if (!ui || !ui.md) return;
    const now = performance.now();
    if (now - (turn._lastRender || 0) < 42 && turn.revealed < turn.rawContent.length) return;
    turn._lastRender = now;
    ui.md.innerHTML = renderMarkdown(turn.rawContent.slice(0, turn.revealed));
    scheduleScrubber();
    if (nearBottom()) scrollToBottom(false);
  }
  function hydrateAssistantTurn(turn, msg) {
    if (!turn.assistantEl) createAssistantEl(turn);
    const ui = turn.assistantUi;
    turn.content = msg.content || "";
    turn.rawContent = turn.content;
    turn.revealed = turn.content.length;
    turn.thinking = msg.thinking || "";
    turn.citations = (msg.meta && msg.meta.citations) || null;
    turn.favorite = Boolean(msg.favorite || (msg.meta && msg.meta.favorite));
    turn.pending = { payload: { message: turn.question, scenario: (msg.meta && msg.meta.scenario) || "auto", enable_thinking: true }, displayText: turn.question };
    const cdMeta = msg.meta && msg.meta.countdown;
    if (cdMeta || turn.thinking) {
      const est = Number((cdMeta && cdMeta.estimate) || 0);
      const act = Number((cdMeta && cdMeta.actual) || 0);
      turn.cd = { estimate: est || 0, actual: act || 0, phase: "done", done: true, remaining: 0 };
      showStaticDoneBar(turn, est, act, Boolean(turn.thinking));
    } else {
      ui.countdown.hidden = true;
    }
    setThinkingText(turn, turn.thinking);
    ui.md.innerHTML = renderMarkdown(turn.content);
    renderSources(turn);
    renderActions(turn);
    maybeArtifact(turn);
  }
  function showStaticDoneBar(turn, estimate, actual, hasThinking) {
    const ui = turn.assistantUi; if (!ui) return;
    const cd = ui.countdown;
    cd.hidden = false; cd.classList.remove("is-waiting", "is-open"); cd.classList.add("is-done");
    ui.cdStage.textContent = "";
    const actNum = Number(actual || 0);
    ui.cdDoneText.textContent = actNum > 0 ? `推演完成（${actNum.toFixed(1)}s）` : "推演完成";
    const hasRefs = Boolean(turn.citations && Array.isArray(turn.citations.books) && turn.citations.books.length);
    ui.cdDoneToggle.style.display = (hasThinking || hasRefs) ? "" : "none";
    ui.cdDoneToggle.textContent = "查看思考过程 ⌄";
  }
  function renderSources(turn) {
    const ui = turn.assistantUi; if (!ui) return;
    // Gemini minimalist UI: never show a bulky bottom sources/debug box; fold clean refs into thinking panel only.
    if (ui.sources) {
      ui.sources.hidden = true;
      ui.sources.innerHTML = "";
    }
    setThinkingText(turn, turn.thinking);
  }
  function renderActions(turn) {
    const ui = turn.assistantUi; if (!ui) return;
    const actions = ui.actions; actions.hidden = false; actions.innerHTML = "";
    const add = (label, fn, cls = "") => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "agent-action-btn" + (cls ? " " + cls : ""); b.textContent = label;
      b.addEventListener("click", fn); actions.appendChild(b);
    };
    add("复制全文", () => copyText(turn.content || turn.rawContent || "", "已复制全文"));
    const blocks = extractCodeBlocks(turn.content || "");
    if (blocks.length) add("一键复制话术", () => copyText(blocks.join("\n\n"), "已复制话术块"));
    if (!isStreaming && turn.pending && turn.pending.payload) add("重新生成", () => regenerateTurn(turn));
    add(turn.favorite ? "★ 已收藏" : "☆ 收藏此条", () => {
      turn.favorite = !turn.favorite;
      persistCurrent();
      renderActions(turn);
      toast(turn.favorite ? "已收藏此条回复" : "已取消收藏");
    }, turn.favorite ? "is-favorite" : "");
    if (isArtifactContent(turn.content || "")) {
      add("在右侧分屏打开", () => openArtifact(turn, true));
    }
  }
  function maybeArtifact(turn) {
    const c = turn.content || "";
    if (!isArtifactContent(c) || turn.artifactEl) return;
    const ui = turn.assistantUi; if (!ui) return;
    const card = document.createElement("div");
    card.className = "agent-artifact-card";
    card.innerHTML = `<div><b>${escapeHtml(firstHeading(c))}</b><span>已生成结构化产物 · 可展开阅读、复制或导出 Markdown</span></div><button type="button" class="agent-artifact-open">查看 / 审查 →</button>`;
    card.querySelector("button").addEventListener("click", () => openArtifact(turn, false));
    ui.md.after(card);
    turn.artifactEl = card;
  }

  /* --------------------------- artifact modal/pane ---------------------- */
  function openArtifact(turn, preferPane = false) {
    if (!turn) return;
    if (preferPane || (windowMode === "fullscreen" && !isMobile())) {
      openArtifactPane(turn);
      return;
    }
    activeArtifactTurn = turn;
    $("artifactTitle").textContent = firstHeading(turn.content || turn.rawContent || "");
    $("artifactBody").innerHTML = renderMarkdown(turn.content || turn.rawContent || "");
    const m = $("artifactModal"); m.hidden = false;
    requestAnimationFrame(() => { const b = $("artifactBody"); if (b) b.scrollTop = 0; });
  }
  function closeArtifact() { const m = $("artifactModal"); if (m) m.hidden = true; activeArtifactTurn = null; }
  function openArtifactPane(turn) {
    if (!turn) return;
    activeArtifactTurn = turn;
    artifactPaneOpen = true;
    if (!isOpen()) openAgent();
    if (windowMode !== "fullscreen") setWindowMode("fullscreen", { silent: true });
    const title = firstHeading(turn.content || turn.rawContent || "");
    $("artifactPaneTitle").textContent = title;
    $("artifactPaneBody").innerHTML = renderMarkdown(turn.content || turn.rawContent || "");
    $("artifactPaneBody").scrollTop = 0;
    applyPaneLayout();
    scheduleScrubber();
    setTimeout(() => { scheduleScrubber(); window.dispatchEvent(new Event("resize")); }, 280);
  }
  function closeArtifactPane() {
    artifactPaneOpen = false;
    const pane = $("artifactPane"); if (pane) pane.hidden = true;
    const handle = $("artifactResizeHandle"); if (handle) handle.hidden = true;
    applyPaneLayout(); scheduleScrubber();
  }

  /* -------------------------- countdown engine -------------------------- */
  function estimateDuration({ text, atts, scenario, deep, library }) {
    const s = String(text || "");
    const len = s.length;
    const nAtt = atts ? atts.length : 0;
    const complexKw = /(完整|长文|报告|方案|敏感性|表格|代码|尽调|推演|详细|多空|估值模型|风险清单|对比|框架|论文|合同|财报|全书|深度)/;
    const researchKw = /(估值|投研|财务|谈判|收入|现金流|毛利|风险|股票|公司|市场|策略|分析|定价|税|法务|商业|投资|量化|资产|负债|利润|NVDA|SPX|黄金)/i;
    const isSimple = nAtt === 0 && len < 90 && !researchKw.test(s) && !complexKw.test(s);
    if (isSimple && !deep) return clamp(3 + len / 140 + (library ? 0.35 : 0), 3, 5);
    if (nAtt > 0 || complexKw.test(s) || (deep && library && len > 120)) {
      return clamp(12 + Math.min(3, len / 280) + nAtt * 1.4 + (library ? 0.5 : 0), 12, 18);
    }
    if (deep || researchKw.test(s) || ["financial", "negotiation", "quant_review"].includes(scenario || "")) {
      return clamp(8 + (len > 110 ? 1.1 : 0) + (library ? 0.8 : 0), 8, 12);
    }
    return clamp(4 + len / 260, 3, 5);
  }
  function stageTextFor(turn) {
    const cd = turn.cd; if (!cd) return "";
    if (cd.phase === "finalizing") return "深度校验收尾中…";
    if (cd.phase === "releasing") return "推演完成 · 正在输出正文…";
    if (cd.contentReady) return "正文已就绪 · 正在完成最后校验…";
    const ratio = cd.remaining / Math.max(0.1, cd.estimate);
    if (ratio > 0.66) return "正在拆解问题与检索书库…";
    if (ratio > 0.33) return "正在建立逻辑框架与风控校核…";
    return "正在组织最终结论…";
  }
  function mountCountdown(turn, estimate) {
    if (!turn.assistantEl) createAssistantEl(turn);
    const ui = turn.assistantUi;
    const cd = turn.cd;
    ui.countdown.hidden = false;
    ui.countdown.classList.remove("is-done", "is-waiting", "is-open");
    ui.countdown.classList.toggle("is-open", false);
    ui.cdDoneToggle.style.display = "";
    ui.cdExpand.hidden = true;
    ui.cdPrefix.textContent = "预计";
    ui.cdNum.textContent = Number(estimate).toFixed(1) + "s";
    ui.cdStage.textContent = stageTextFor(turn);
    ui.cdBar.style.width = "100%";
    ui.cdExpand.textContent = "立即展开";
    setThinkingText(turn, turn.thinking || "正在等待模型返回真实思考过程…");
    // If real thinking arrives later we open the panel automatically.
  }
  function updateCountdownUI(turn) {
    const ui = turn.assistantUi, cd = turn.cd;
    if (!ui || !cd || cd.phase === "done") return;
    const countdown = ui.countdown;
    countdown.hidden = false;
    countdown.classList.remove("is-done");
    if (cd.phase === "finalizing") {
      countdown.classList.add("is-waiting");
      ui.cdPrefix.textContent = "校验";
      ui.cdNum.textContent = "0.5s";
      ui.cdStage.textContent = "深度校验收尾中…";
      ui.cdBar.style.width = "5%";
      ui.cdExpand.hidden = true;
    } else if (cd.phase === "releasing") {
      countdown.classList.remove("is-waiting");
      ui.cdPrefix.textContent = "完成";
      ui.cdNum.textContent = "0.0s";
      ui.cdStage.textContent = "推演完成 · 正在输出正文…";
      ui.cdBar.style.width = "0%";
      ui.cdExpand.hidden = true;
      ui.cdToggle.textContent = countdown.classList.contains("is-open") ? "思考过程 ⌃" : "思考过程 ⌄";
    } else {
      countdown.classList.remove("is-waiting");
      ui.cdPrefix.textContent = "预计";
      ui.cdNum.textContent = Math.max(0, cd.remaining).toFixed(1) + "s";
      ui.cdStage.textContent = stageTextFor(turn);
      const pct = clamp((cd.remaining / Math.max(0.1, cd.estimate)) * 100, 0, 100);
      ui.cdBar.style.width = pct.toFixed(1) + "%";
      ui.cdExpand.hidden = !(cd.contentReady && cd.remaining > 0.15);
      ui.cdToggle.textContent = countdown.classList.contains("is-open") ? "思考过程 ⌃" : "思考过程 ⌄";
    }
    if (turn.thinking) {
      setThinkingText(turn, turn.thinking);
      if (!cd.thinkUserCollapsed && !countdown.classList.contains("is-open")) {
        countdown.classList.add("is-open");
        ui.cdToggle.textContent = "思考过程 ⌃";
      }
    }
  }
  function startCountdown(turn, estimate) {
    const cd = {
      estimate: Number(estimate), remaining: Number(estimate), phase: "counting",
      startedAt: performance.now(), firstToken: false, contentReady: false, backendDone: false,
      thinkUserCollapsed: false, actual: 0, done: false, forceStop: false, lastTick: performance.now(),
    };
    turn.cd = cd;
    mountCountdown(turn, estimate);
    clearInterval(turn._cdTimer);
    turn._cdTimer = setInterval(() => {
      const c = turn.cd; if (!c || c.phase === "done" || c.phase === "releasing") return;
      const now = performance.now();
      const dt = Math.min(0.2, (now - c.lastTick) / 1000 || 0.05);
      c.lastTick = now;
      if (c.phase === "counting") {
        const speed = c.contentReady && c.remaining > 3 ? 1.35 : (c.contentReady ? 1.05 : 1);
        c.remaining = Math.max(0, c.remaining - dt * speed);
        if (c.remaining <= 0.5 && !c.firstToken) {
          // Slow model guard: hold at 0.5s pulsing; never go negative.
          c.phase = "finalizing";
          c.remaining = 0.5;
        } else if (c.remaining <= 0) {
          c.remaining = 0;
          beginRelease(turn);
          return;
        }
        updateCountdownUI(turn);
      } else if (c.phase === "finalizing") {
        c.remaining = 0.5; // strictly non-negative pulse hold
        updateCountdownUI(turn);
        if (c.firstToken || c.contentReady) {
          c.remaining = 0;
          beginRelease(turn);
        }
      }
    }, 50);
  }
  function beginRelease(turn) {
    const cd = turn.cd; if (!cd || cd.phase === "done" || cd.phase === "releasing") return;
    cd.phase = "releasing";
    cd.remaining = 0;
    updateCountdownUI(turn);
    ensureTypewriter(turn);
  }
  function ensureTypewriter(turn) {
    if (turn._typeRaf || turn._finished) return;
    if (!turn._lastType) turn._lastType = performance.now();
    const step = (now) => {
      turn._typeRaf = null;
      const cd = turn.cd;
      if (!cd || turn._finished) return;
      const target = turn.rawContent.length;
      const ts = typeof now === "number" ? now : performance.now();
      const dt = Math.min(0.3, Math.max(0.008, (ts - (turn._lastType || ts)) / 1000));
      turn._lastType = ts;
      if (turn.revealed < target) {
        const backlog = target - turn.revealed;
        let chunk = Math.max(1, Math.ceil(180 * dt));
        if (cd.forceStop) chunk = backlog;
        else if (backlog > 36) chunk = Math.max(chunk, Math.ceil(backlog * Math.min(0.34, dt * 2.1)));
        chunk = Math.min(chunk, backlog, 120);
        turn.revealed = Math.min(target, turn.revealed + chunk);
        renderStreamingContent(turn);
      }
      if (cd.backendDone && turn.revealed >= target) {
        finishTurn(turn);
        return;
      }
      turn._typeRaf = requestAnimationFrame(step);
    };
    turn._typeRaf = requestAnimationFrame(step);
  }
  function finishTurn(turn) {
    if (turn._finished) return;
    turn._finished = true;
    clearInterval(turn._cdTimer);
    if (turn._typeRaf) { cancelAnimationFrame(turn._typeRaf); turn._typeRaf = null; }
    const ui = turn.assistantUi, cd = turn.cd;
    turn.content = turn.rawContent || turn.content || "";
    turn.revealed = turn.content.length;
    const actual = cd ? Math.max(0.1, (performance.now() - cd.startedAt) / 1000) : 0;
    if (cd) {
      cd.actual = actual; cd.phase = "done"; cd.done = true; cd.remaining = 0;
    }
    if (ui) {
      ui.md.innerHTML = renderMarkdown(turn.content);
      if (cd) {
        const countdown = ui.countdown;
        countdown.hidden = false;
        countdown.classList.remove("is-waiting", "is-open");
        countdown.classList.add("is-done");
        ui.cdDoneText.textContent = `推演完成（预估 ${Number(cd.estimate) % 1 === 0 ? Math.round(cd.estimate) : Number(cd.estimate).toFixed(1)}s · 实际 ${actual.toFixed(1)}s）`;
        const hasThinking = Boolean(turn.thinking);
        ui.cdDoneToggle.style.display = hasThinking ? "" : "none";
        ui.cdDoneToggle.textContent = "查看思考过程 ⌄";
        setThinkingText(turn, hasThinking ? turn.thinking : "");
      }
    }
    isStreaming = false; abortController = null; activeStreamTurn = null;
    updateSendButton();
    renderSources(turn); renderActions(turn); maybeArtifact(turn);
    scheduleScrubber();
    if (nearBottom()) scrollToBottom(false);
    persistCurrent();
    loadSessions();
  }
  function stopCountdownCleanup(turn) {
    if (!turn) return;
    clearInterval(turn._cdTimer);
  }

  /* ----------------------------- send/stream ---------------------------- */
  const MODELS = {
    pro: { label: "LeoBiz Pro · 深度推演", scenario: "auto", thinking: true, redTeam: null },
    fast: { label: "LeoBiz Fast · 极速响应", scenario: "casual", thinking: false, redTeam: false },
    negotiation: { label: "商战谈判 · 博弈策略", scenario: "negotiation", thinking: true, redTeam: true },
    quant: { label: "量化估值 · 数理验算", scenario: "quant_review", thinking: true, redTeam: true },
  };
  function buildPayload(outgoingText, scenario) {
    const cfg = MODELS[currentModel] || MODELS.pro;
    const deep = $("pillDeepThink") && $("pillDeepThink").classList.contains("active");
    const lib = $("pillLibrary") && $("pillLibrary").classList.contains("active");
    const olympiad = $("pillOlympiad") && $("pillOlympiad").classList.contains("active");
    const payload = {
      message: outgoingText,
      scenario: scenario || cfg.scenario,
      enable_thinking: currentModel === "fast" ? false : Boolean(deep),
      olympiad_mode: Boolean(olympiad),
      high_privacy_lock: Boolean(privacyLockEnabled),
      confirm_non_zdr_fallback: false,
    };
    if (cfg.redTeam !== null && cfg.redTeam !== undefined) payload.red_team_mode = Boolean(cfg.redTeam);
    if (!lib) payload.message = "[本轮不启用书库检索，请仅基于通用分析框架作答]\n" + payload.message;
    if (currentSessionId && !String(currentSessionId).startsWith("local-")) payload.session_id = currentSessionId;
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
    const turn = addTurn(displayText, new Date().toISOString(), atts);
    const payload = buildPayload(outgoing, null);
    turn.pending = { payload, displayText };
    await startTurnStream(turn, payload, true);
  }
  function estimateForPayload(payload, turn) {
    const text = String(payload.message || "");
    const deep = payload.enable_thinking !== false;
    const library = !text.startsWith("[本轮不启用书库检索");
    return estimateDuration({ text, atts: turn.attachments || [], scenario: payload.scenario, deep, library });
  }
  async function startTurnStream(turn, payload, createAssistant = true) {
    if (isStreaming) return;
    isStreaming = true; activeStreamTurn = turn;
    updateSendButton();
    if (createAssistant || !turn.assistantUi) createAssistantEl(turn);
    const ui = turn.assistantUi;
    turn.rawContent = ""; turn.revealed = 0; turn.content = ""; turn.thinking = ""; turn.citations = null;
    turn._finished = false; turn.stopped = false; turn.artifactEl = null;
    turn._lastType = 0; turn._lastRender = 0;
    ui.md.innerHTML = ""; ui.actions.hidden = true; ui.actions.innerHTML = "";
    ui.sources.hidden = true; ui.sources.innerHTML = "";
    const est = estimateForPayload(payload, turn);
    startCountdown(turn, est);
    abortController = new AbortController();
    let privacyRetryPayload = null;
    let thinkingBuf = "";
    let firstDelta = true;
    try {
      const res = await apiFetch("/api/advisor/chat/stream", {
        method: "POST", signal: abortController.signal, body: JSON.stringify(payload),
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
          let event = "message", dataLines = [];
          for (const ln of lines) {
            if (ln.startsWith("event:")) event = ln.slice(6).trim();
            else if (ln.startsWith("data:")) dataLines.push(ln.slice(5).trim());
          }
          if (!dataLines.length) continue;
          let data = {};
          try { data = JSON.parse(dataLines.join("\n")); } catch (e) { data = { raw: dataLines.join("\n") }; }
          if (event === "meta") {
            if (data.session_id) adoptSessionId(data.session_id);
          } else if (event === "engine") {
            const meta = $("agentEngineMeta");
            if (meta && data.label) meta.textContent = `当前引擎：${data.label}${data.tier ? " · " + data.tier : ""}`;
          } else if (event === "thinking_delta") {
            thinkingBuf += String(data.delta || "");
            turn.thinking = thinkingBuf;
            if (ui.cdThink) {
              setThinkingText(turn, thinkingBuf);
              if (turn.cd && !turn.cd.thinkUserCollapsed && !ui.countdown.classList.contains("is-open")) {
                ui.countdown.classList.add("is-open");
                ui.cdToggle.textContent = "思考过程 ⌃";
              }
              if (ui.countdown.classList.contains("is-open")) ui.cdThink.scrollTop = ui.cdThink.scrollHeight;
            }
            schedulePersistCurrent();
          } else if (event === "content_delta") {
            const delta = String(data.delta || "");
            if (!delta) continue;
            turn.rawContent += delta;
            const cd = turn.cd;
            if (cd) {
              if (firstDelta) {
                firstDelta = false;
                cd.firstToken = true;
                if (cd.phase === "finalizing") {
                  cd.remaining = 0;
                  beginRelease(turn);
                } else if (cd.phase === "counting") {
                  cd.contentReady = true;
                  updateCountdownUI(turn);
                } else if (cd.phase === "releasing") {
                  ensureTypewriter(turn);
                }
              } else if (cd.phase === "counting") {
                cd.contentReady = true;
              } else if (cd.phase === "releasing") {
                ensureTypewriter(turn);
              }
            }
            if (turn.cd && turn.cd.phase === "releasing") ensureTypewriter(turn);
            schedulePersistCurrent();
          } else if (event === "citations") {
            turn.citations = data;
            renderSources(turn);
          } else if (event === "privacy_gate") {
            const allow = await askPrivacyGate(data.message || "当前仅剩非零留存端点，是否确认继续？");
            if (allow) {
              privacyRetryPayload = Object.assign({}, payload, { confirm_non_zdr_fallback: true });
            } else {
              turn.rawContent = (turn.rawContent ? turn.rawContent + "\n\n" : "") + "> 已取消非零留存回退。";
              if (turn.cd) { turn.cd.firstToken = true; turn.cd.contentReady = true; turn.cd.backendDone = true; turn.cd.remaining = 0; }
            }
            break streamLoop;
          } else if (event === "error") {
            const msg = data.error || "模型引擎暂不可用";
            turn.rawContent += (turn.rawContent ? "\n\n" : "") + `> ⚠️ ${msg}`;
            if (turn.cd) {
              turn.cd.firstToken = true; turn.cd.contentReady = true; turn.cd.backendDone = true;
              if (turn.cd.phase === "counting") turn.cd.remaining = Math.min(turn.cd.remaining, 0.8);
              else if (turn.cd.phase === "finalizing") beginRelease(turn);
            }
            toast(msg.slice(0, 60));
          } else if (event === "done") {
            if (data.session_id) adoptSessionId(data.session_id);
            if (turn.cd) {
              turn.cd.backendDone = true;
              if (!turn.rawContent) {
                turn.rawContent = "> 模型已完成推演，但未返回正文内容。";
                if (!turn.cd.firstToken) { turn.cd.firstToken = true; turn.cd.contentReady = true; }
                if (turn.cd.phase === "counting" && turn.cd.remaining > 0.8) turn.cd.remaining = 0.8;
              }
              if (turn.cd.phase === "finalizing") { turn.cd.remaining = 0; beginRelease(turn); }
              else if (turn.cd.phase === "releasing") ensureTypewriter(turn);
            }
          }
        }
      }
    } catch (e) {
      if (e.name === "AbortError") {
        turn.stopped = true;
        if (!/已停止生成。\s*$/.test(turn.rawContent)) {
          turn.rawContent = (turn.rawContent ? turn.rawContent + "\n\n" : "") + "> 已停止生成。";
        }
        if (turn.cd) {
          turn.cd.backendDone = true; turn.cd.firstToken = true; turn.cd.contentReady = true; turn.cd.remaining = 0;
          if (turn.cd.phase !== "done") { turn.cd.phase = "releasing"; updateCountdownUI(turn); ensureTypewriter(turn); }
        }
        toast("已停止生成");
      } else if (String(e.message) !== "unauthorized") {
        turn.rawContent += (turn.rawContent ? "\n\n" : "") + `> ⚠️ 连接真实模型流失败：${escapeHtml(e.message || "网络异常")}`;
        if (turn.cd) {
          turn.cd.backendDone = true; turn.cd.firstToken = true; turn.cd.contentReady = true;
          if (turn.cd.phase === "counting") turn.cd.remaining = Math.min(turn.cd.remaining, 0.8);
          if (turn.cd.phase === "finalizing") { turn.cd.remaining = 0; beginRelease(turn); }
        }
        toast("模型流连接失败，请稍后重试");
      }
    }
    if (privacyRetryPayload) {
      stopCountdownCleanup(turn);
      isStreaming = false; abortController = null; activeStreamTurn = null;
      await new Promise((r) => setTimeout(r, 60));
      await startTurnStream(turn, privacyRetryPayload, false);
      return;
    }
    if (turn.cd) {
      turn.cd.backendDone = true;
      if (!turn.rawContent && !turn.cd.firstToken) {
        turn.rawContent = "> ⚠️ 模型流已结束但未返回正文。";
        turn.cd.firstToken = true; turn.cd.contentReady = true;
        if (turn.cd.phase === "counting") turn.cd.remaining = Math.min(turn.cd.remaining, 0.8);
      }
      if (turn.cd.phase === "finalizing" && (turn.cd.firstToken || turn.cd.contentReady)) {
        turn.cd.remaining = 0; beginRelease(turn);
      } else if (turn.cd.phase === "releasing") {
        ensureTypewriter(turn);
      } else if (turn.cd.phase === "counting" && !turn.cd.firstToken) {
        turn.cd.firstToken = true; turn.cd.contentReady = true;
        turn.cd.remaining = Math.min(turn.cd.remaining, 0.8);
        updateCountdownUI(turn);
      }
    }
  }
  function stopStreaming() {
    if (!isStreaming) return;
    const turn = activeStreamTurn;
    if (abortController) { try { abortController.abort(); } catch (e) {} }
    if (turn && turn.cd) { turn.cd.forceStop = true; turn.cd.backendDone = true; }
    // If the stream already closed and we're only waiting on countdown/typewriter, release immediately.
    if (turn && turn.cd && (turn.cd.phase === "counting" || turn.cd.phase === "finalizing")) {
      if (!/已停止生成。\s*$/.test(turn.rawContent)) turn.rawContent = (turn.rawContent ? turn.rawContent + "\n\n" : "") + "> 已停止生成。";
      turn.cd.firstToken = true; turn.cd.contentReady = true; turn.cd.remaining = 0;
      beginRelease(turn);
    } else if (turn && turn.cd && turn.cd.phase === "releasing") {
      turn.cd.forceStop = true; turn.cd.backendDone = true;
      ensureTypewriter(turn);
    }
  }
  async function regenerateTurn(turn) {
    if (isStreaming || !turn.pending || !turn.pending.payload) return;
    if (turn.assistantEl) { turn.assistantEl.remove(); turn.assistantEl = null; turn.assistantUi = null; }
    if (turn.artifactEl) { turn.artifactEl.remove(); turn.artifactEl = null; }
    showWelcome(false);
    await startTurnStream(turn, turn.pending.payload, true);
  }
  async function openAndSend(prompt, scenario) {
    openAgent();
    if (!booted && authRequired) { showGate(""); return; }
    if (!booted) await bootAuthAndData();
    if (scenario === "quant_review") setModel("quant", true);
    else if (scenario === "negotiation") setModel("negotiation", true);
    await new Promise((r) => setTimeout(r, 160));
    const text = String(prompt || "").trim(); if (!text) return;
    showWelcome(false);
    const turn = addTurn(text, new Date().toISOString(), []);
    const payload = buildPayload(text, scenario || null);
    turn.pending = { payload, displayText: text };
    await startTurnStream(turn, payload, true);
  }

  /* ------------------------------- composer ----------------------------- */
  function autoResizeInput() {
    const ta = $("agentInput"); if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.min(132, Math.max(24, ta.scrollHeight)) + "px";
  }
  function updateSendButton() {
    const btn = $("agentSendBtn"), input = $("agentInput"); if (!btn) return;
    if (isStreaming) {
      btn.disabled = false; btn.classList.remove("ready"); btn.classList.add("streaming");
      btn.setAttribute("aria-label", "停止生成"); return;
    }
    btn.classList.remove("streaming");
    const has = (input && input.value.trim().length > 0) || pendingAttachments.length > 0;
    btn.disabled = !has; btn.classList.toggle("ready", has); btn.setAttribute("aria-label", "发送");
  }
  function renderAttachments() {
    const wrap = $("agentAttachments"); if (!wrap) return;
    wrap.hidden = pendingAttachments.length === 0;
    wrap.innerHTML = pendingAttachments.map((a, i) => {
      const thumb = a.previewUrl ? `<img src="${a.previewUrl}" alt="" style="width:16px;height:16px;border-radius:4px;object-fit:cover;">` : "";
      return `<span class="agent-attachment-chip">${thumb}<span>${escapeHtml(a.name)} · ${fmtBytes(a.size)}</span><button type="button" data-ai="${i}" aria-label="移除附件">×</button></span>`;
    }).join("");
    wrap.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => removeAttachment(Number(b.dataset.ai))));
  }
  function removeAttachment(idx) {
    const a = pendingAttachments[idx]; if (a && a.previewUrl) { try { URL.revokeObjectURL(a.previewUrl); } catch (e) {} }
    pendingAttachments.splice(idx, 1); renderAttachments(); updateSendButton();
  }
  function clearAttachments() {
    pendingAttachments.forEach((a) => { if (a.previewUrl) { try { URL.revokeObjectURL(a.previewUrl); } catch (e) {} } });
    pendingAttachments = []; renderAttachments(); updateSendButton();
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

  /* --------------------------- session rendering ------------------------ */
  function renderSessionRecord(rec) {
    if (!rec) return;
    resetConversationDOM();
    currentSessionId = rec.session_id || currentSessionId;
    const msgs = rec.messages || [];
    let currentTurn = null;
    for (const m of msgs) {
      if (m.role === "user") {
        currentTurn = addTurn(m.content || "", m.created_at || null, m.attachments || []);
        currentTurn.pending = {
          payload: { message: m.content || "", scenario: (m.meta && m.meta.scenario) || rec.scenario || "auto", enable_thinking: true },
          displayText: m.content || "",
        };
      } else if (m.role === "assistant" && currentTurn) {
        hydrateAssistantTurn(currentTurn, m);
      }
    }
    showWelcome(!turns.length);
    renderHistory();
    closeArtifactPane();
    scheduleScrubber();
    scrollToBottom(false);
  }
  /* ------------------------------ scrubber ------------------------------ */
  const scrubber = $("turnScrubber");
  const scrubPreview = $("turnScrubberPreview");
  const scrubNodes = $("turnScrubberNodes");
  const scrubThumb = $("turnScrubberThumb");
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
    const scrollEl = $("agentScroll"); if (!scrollEl) return;
    const trackH = Math.max(20, scrubber.clientHeight - 16);
    const scrollRect = scrollEl.getBoundingClientRect();
    const scrollH = Math.max(1, scrollEl.scrollHeight);
    const raw = turns.map((t) => {
      if (!t.userEl) return 0;
      const r = t.userEl.getBoundingClientRect();
      return r.top - scrollRect.top + scrollEl.scrollTop;
    });
    let ys = raw.map((v) => 8 + clamp(v / scrollH, 0, 1) * trackH);
    for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + 9);
    if (ys[ys.length - 1] > 8 + trackH) {
      const overflow = ys[ys.length - 1] - (8 + trackH);
      for (let i = ys.length - 1; i >= 0; i--) ys[i] -= overflow * (i / Math.max(1, ys.length - 1));
    }
    if (scrubNodes.children.length !== count) {
      scrubNodes.innerHTML = "";
      turns.forEach((t, i) => {
        const n = document.createElement("span"); n.className = "turn-scrubber-node"; n.dataset.index = String(i);
        scrubNodes.appendChild(n);
      });
    }
    const viewTop = scrollEl.scrollTop, viewBottom = viewTop + scrollEl.clientHeight;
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
    const thumbTop = ys[firstVisible] - 8;
    const thumbBottom = ys[lastVisible] + 8;
    const thumbH = clamp(thumbBottom - thumbTop, 20, trackH);
    if (scrubThumb) {
      scrubThumb.style.top = (8 + clamp(thumbTop, 0, trackH - thumbH)) + "px";
      scrubThumb.style.height = thumbH + "px";
      scrubThumb.classList.toggle("gold", lastVisible === count - 1);
    }
    Array.from(scrubNodes.children).forEach((n, i) => {
      n.style.top = (ys[i] - 8) + "px"; n.style.left = "50%"; n.style.transform = "translate(-50%, -50%)";
      n.classList.toggle("active", i === nearestIdx);
    });
    turns.forEach((t, i) => { t._scrubY = ys[i]; });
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
      scrubbing = true;
      try { scrubber.setPointerCapture(ev.pointerId); } catch (e) {}
      const idx = scrubIndexFromEvent(ev);
      showScrubPreview(idx); jumpToTurn(idx, true); ev.preventDefault();
    });
    scrubber.addEventListener("pointermove", (ev) => {
      if (!scrubber.classList.contains("is-visible")) return;
      if (!scrubbing) { showScrubPreview(scrubIndexFromEvent(ev)); return; }
      const idx = scrubIndexFromEvent(ev);
      showScrubPreview(idx); jumpToTurn(idx, false); ev.preventDefault();
    });
    const release = (ev) => {
      if (!scrubbing) return;
      scrubbing = false;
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
  function bindScrollScrubber() {
    const scrollEl = $("agentScroll"); if (!scrollEl) return;
    let ticking = false;
    scrollEl.addEventListener("scroll", () => {
      if (ticking) return; ticking = true;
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
    if (key === "fast") { $("pillDeepThink").classList.remove("active"); $("pillDeepThink").setAttribute("aria-pressed", "false"); }
    else if (cfg.thinking) { $("pillDeepThink").classList.add("active"); $("pillDeepThink").setAttribute("aria-pressed", "true"); }
    store.prefs.model = key; persistStore();
    if (!silent) { closeModelMenu(); }
  }
  function openModelMenu() { const m = $("agentModelMenu"); if (!m) return; const open = m.hidden; m.hidden = !open; $("agentModelPill").setAttribute("aria-expanded", String(open)); closeExportMenu(); }
  function closeModelMenu() { const m = $("agentModelMenu"); if (m) m.hidden = true; const p = $("agentModelPill"); if (p) p.setAttribute("aria-expanded", "false"); }
  function openExportMenu() { const m = $("agentExportMenu"); if (!m) return; exportMenuOpen = true; m.hidden = false; $("agentExportBtn").setAttribute("aria-expanded", "true"); closeModelMenu(); }
  function closeExportMenu() { const m = $("agentExportMenu"); if (m) m.hidden = true; exportMenuOpen = false; const b = $("agentExportBtn"); if (b) b.setAttribute("aria-expanded", "false"); }
  function askPrivacyGate(message) {
    return new Promise((resolve) => {
      const modal = $("agentPrivacyModal"); if (!modal) return resolve(false);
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

  /* ------------------------------ history ops --------------------------- */
  function startInlineRename(item, sid) {
    const titleEl = item.querySelector(".hi-title"); if (!titleEl) return;
    const meta = findSessionMeta(sid);
    const current = titleEl.textContent || "";
    const input = document.createElement("input");
    input.className = "hi-rename-input"; input.value = current; input.maxLength = 80;
    titleEl.replaceWith(input); input.focus(); input.select();
    let done = false;
    const finish = (commit) => {
      if (done) return; done = true;
      if (commit) {
        const val = input.value.trim();
        if (val) {
          const rec = ensureStoreRecordForSid(sid);
          rec.title = val; rec.customTitle = true; rec.updated_at = new Date().toISOString();
          const sm = findSessionMeta(sid); if (sm) { sm.title = val; sm.updated_at = rec.updated_at; }
          persistStore(); toast("会话已重命名");
        }
      }
      renderHistory();
    };
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); finish(true); }
      else if (ev.key === "Escape") { ev.preventDefault(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("click", (ev) => ev.stopPropagation());
  }
  async function deleteSession(sid) {
    if (isStreaming && currentSessionId === sid) { toast("请先停止当前生成"); return; }
    if (!window.confirm("确认删除该会话？该操作不可恢复。")) return;
    if (!String(sid).startsWith("local-")) {
      try { await apiFetch(`/api/advisor/sessions/${encodeURIComponent(sid)}`, { method: "DELETE" }); } catch (e) {}
    }
    delete store.sessions[sid]; delete sessionContentCache[sid];
    store.order = store.order.filter((x) => x !== sid);
    if (store.prefs.lastSessionId === sid) store.prefs.lastSessionId = null;
    persistStore();
    sessionsCache = sessionsCache.filter((s) => s.session_id !== sid);
    if (currentSessionId === sid) {
      currentSessionId = null; resetConversationDOM(); showWelcome(true); closeArtifactPane();
    }
    renderHistory(); toast("会话已删除");
  }
  function bindHistoryEvents() {
    const list = $("agentHistoryList"); if (!list) return;
    list.addEventListener("click", async (ev) => {
      const actionBtn = ev.target.closest("button[data-act]");
      const item = ev.target.closest(".agent-history-item");
      if (!item) return;
      const sid = item.dataset.sid;
      if (actionBtn) {
        ev.preventDefault(); ev.stopPropagation();
        const act = actionBtn.dataset.act;
        if (act === "pin") {
          const rec = ensureStoreRecordForSid(sid);
          rec.pinned = !rec.pinned; rec.updated_at = new Date().toISOString();
          const sm = findSessionMeta(sid); if (sm) sm.pinned = rec.pinned;
          persistStore(); renderHistory();
          toast(rec.pinned ? "已置顶会话" : "已取消置顶");
        } else if (act === "rename") {
          startInlineRename(item, sid);
        } else if (act === "export") {
          await exportSession(sid, "md");
        } else if (act === "delete") {
          await deleteSession(sid);
        }
        return;
      }
      if (ev.target.closest(".hi-rename-input")) return;
      if (ev.target.closest(".hi-main") || ev.target.closest(".agent-history-item")) {
        await openSession(sid);
      }
    });
    const search = $("agentHistorySearch");
    if (search) {
      let timer = null;
      search.addEventListener("input", () => {
        searchQuery = search.value || "";
        renderHistory();
        clearTimeout(timer);
        if (searchQuery.trim().length >= 2) timer = setTimeout(() => prefetchSearchContents(), 180);
      });
    }
  }
  function newChat() {
    if (isStreaming) { toast("请先停止当前生成"); return; }
    currentSessionId = null;
    store.prefs.lastSessionId = null; persistStore();
    resetConversationDOM(); showWelcome(true);
    closeArtifactPane();
    renderHistory();
    const inp = $("agentInput"); if (inp) inp.focus();
  }

  /* ------------------------------- events ------------------------------- */
  function bindEvents() {
    $("open-ai-drawer-nav")?.addEventListener("click", openAgent);
    $("open-ai-drawer-hero")?.addEventListener("click", openAgent);
    $("agentCloseBtn")?.addEventListener("click", closeAgent);
    $("agentBackdrop")?.addEventListener("click", closeAgent);
    $("agentNewBtn")?.addEventListener("click", newChat);
    $("agentHistoryBtn")?.addEventListener("click", () => setHistoryOpen(!historyOpen));
    $("agentSearchBtn")?.addEventListener("click", () => {
      setHistoryOpen(true);
      setTimeout(() => { const s = $("agentHistorySearch"); if (s) { s.focus(); s.select(); } }, 120);
    });
    $("agentPinHistoryBtn")?.addEventListener("click", () => {
      historyPinned = !historyPinned;
      store.prefs.historyPinned = historyPinned; persistStore();
      if (historyPinned && !historyOpen) setHistoryOpen(true);
      applyPaneLayout();
      toast(historyPinned ? "侧栏已钉选常驻" : "已取消侧栏钉选");
    });
    $("agentClearHistoryBtn")?.addEventListener("click", clearHistory);
    $("agentModelPill")?.addEventListener("click", (ev) => { ev.stopPropagation(); openModelMenu(); });
    document.querySelectorAll(".agent-model-option").forEach((b) => b.addEventListener("click", () => setModel(b.dataset.model)));
    document.querySelectorAll(".agent-window-modes button").forEach((b) => b.addEventListener("click", () => { setWindowMode(b.dataset.window); closeModelMenu(); }));
    $("agentSplitBtn")?.addEventListener("click", () => setWindowMode(windowMode === "split" ? "modal" : "split"));
    $("agentFullscreenBtn")?.addEventListener("click", () => setWindowMode(windowMode === "fullscreen" ? "modal" : "fullscreen"));
    $("agentExportBtn")?.addEventListener("click", (ev) => { ev.stopPropagation(); if (exportMenuOpen) closeExportMenu(); else openExportMenu(); });
    $("agentSnapshotBtn")?.addEventListener("click", () => {
      if (!turns.length) { toast("当前没有可保存的对话"); return; }
      const rec = persistCurrent(); closeExportMenu();
      toast(rec ? "快照已保存至本地会话记录" : "保存失败");
    });
    $("agentExportMdBtn")?.addEventListener("click", () => { closeExportMenu(); exportCurrent("md"); });
    $("agentExportJsonBtn")?.addEventListener("click", () => { closeExportMenu(); exportCurrent("json"); });
    $("agentCopyAllBtn")?.addEventListener("click", () => { closeExportMenu(); exportCurrent("copy"); });
    $("agentPrivacyLock")?.addEventListener("change", (e) => {
      privacyLockEnabled = Boolean(e.target.checked);
      store.prefs.privacyLock = privacyLockEnabled; persistStore();
    });
    document.addEventListener("pointerdown", (ev) => {
      const menu = $("agentModelMenu");
      if (menu && !menu.hidden && !menu.contains(ev.target) && !$("agentModelPill").contains(ev.target)) closeModelMenu();
      const exp = $("agentExportMenu");
      if (exp && !exp.hidden && !exp.contains(ev.target) && !$("agentExportBtn").contains(ev.target)) closeExportMenu();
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
      const b = $("pillDeepThink"); const on = b.classList.toggle("active"); b.setAttribute("aria-pressed", String(on));
      store.prefs.deepThink = on; persistStore();
    });
    $("pillLibrary")?.addEventListener("click", () => {
      const b = $("pillLibrary"); const on = b.classList.toggle("active"); b.setAttribute("aria-pressed", String(on));
      store.prefs.library = on; persistStore();
    });
    $("pillOlympiad")?.addEventListener("click", () => {
      const b = $("pillOlympiad"); const on = b.classList.toggle("active"); b.setAttribute("aria-pressed", String(on));
      store.prefs.olympiad = on; persistStore();
      toast(on ? "已开启奥数攻坚（K=8 并行 TIR + SymPy 聚类）" : "已关闭奥数攻坚");
    });
    document.querySelectorAll(".agent-quick-card").forEach((b) => b.addEventListener("click", () => {
      openAndSend(b.dataset.prompt || b.textContent.trim(), b.dataset.scenario || null);
    }));
    $("labSendAgent")?.addEventListener("click", () => { /* handled by orbital.js -> LeoBizAgent */ });

    // Artifact modal + pane
    $("artifactCloseBtn")?.addEventListener("click", closeArtifact);
    $("artifactModal")?.addEventListener("click", (ev) => { if (ev.target === $("artifactModal")) closeArtifact(); });
    $("artifactCopyBtn")?.addEventListener("click", () => { if (activeArtifactTurn) copyText(activeArtifactTurn.content || activeArtifactTurn.rawContent || "", "已复制全文"); });
    $("artifactDownloadBtn")?.addEventListener("click", () => {
      if (!activeArtifactTurn) return;
      const content = activeArtifactTurn.content || activeArtifactTurn.rawContent || "";
      const name = (firstHeading(content).replace(/[^\w\u4e00-\u9fff.-]+/g, "_").slice(0, 42) || "leobiz_artifact") + ".md";
      downloadText(name, content, "text/markdown;charset=utf-8");
    });
    $("artifactPaneCloseBtn")?.addEventListener("click", closeArtifactPane);
    $("artifactPaneCopyBtn")?.addEventListener("click", () => { if (activeArtifactTurn) copyText(activeArtifactTurn.content || activeArtifactTurn.rawContent || "", "已复制全文"); });
    $("artifactPaneDownloadBtn")?.addEventListener("click", () => {
      if (!activeArtifactTurn) return;
      const content = activeArtifactTurn.content || activeArtifactTurn.rawContent || "";
      const name = (firstHeading(content).replace(/[^\w\u4e00-\u9fff.-]+/g, "_").slice(0, 42) || "leobiz_artifact") + ".md";
      downloadText(name, content, "text/markdown;charset=utf-8");
    });

    // Global shortcuts
    document.addEventListener("keydown", (ev) => {
      const mod = ev.metaKey || ev.ctrlKey;
      if (mod && ev.key.toLowerCase() === "k") { ev.preventDefault(); if (isOpen()) closeAgent(); else openAgent(); return; }
      if (isOpen() && mod && ev.key === "\\") { ev.preventDefault(); setWindowMode(windowMode === "split" ? "modal" : "split"); return; }
      if (isOpen() && mod && ev.key.toLowerCase() === "b") { ev.preventDefault(); setHistoryOpen(!historyOpen); return; }
      if (isOpen() && mod && ev.key.toLowerCase() === "n") { ev.preventDefault(); newChat(); return; }
      if (ev.key === "Escape") {
        if (!$("artifactModal").hidden) { closeArtifact(); return; }
        if (!$("agentPrivacyModal").hidden) { $("agentPrivacyCancel").click(); return; }
        if (exportMenuOpen) { closeExportMenu(); return; }
        if (!$("agentModelMenu").hidden) { closeModelMenu(); return; }
        if (isOpen()) { closeModelMenu(); setHistoryOpen(false); closeAgent(); }
      }
    });

    // Split resizer (panel left edge)
    const handle = $("agentResizeHandle");
    let resizingSplit = false, startX = 0, startW = 0;
    handle?.addEventListener("pointerdown", (ev) => {
      if (windowMode !== "split") return;
      resizingSplit = true; startX = ev.clientX; startW = shell.getBoundingClientRect().width;
      shell.classList.add("is-resizing"); document.body.classList.add("is-resizing");
      try { handle.setPointerCapture(ev.pointerId); } catch (e) {}
      ev.preventDefault();
    });
    handle?.addEventListener("pointermove", (ev) => {
      if (!resizingSplit) return;
      const minW = 360, maxW = window.innerWidth * 0.65;
      const width = clamp(startW + (startX - ev.clientX), Math.min(minW, maxW), maxW);
      splitPct = clamp((width / window.innerWidth) * 100, (360 / window.innerWidth) * 100, 65);
      document.body.style.setProperty("--split-width", width + "px");
      shell.style.setProperty("--split-width", width + "px");
      scheduleScrubber();
    });
    const endSplit = (ev) => {
      if (!resizingSplit) return;
      resizingSplit = false; shell.classList.remove("is-resizing"); document.body.classList.remove("is-resizing");
      store.prefs.splitPct = splitPct; persistStore();
      document.body.style.setProperty("--split-width", splitPct + "vw");
      shell.style.setProperty("--split-width", splitPct + "vw");
      try { if (ev && ev.pointerId != null) handle.releasePointerCapture(ev.pointerId); } catch (e) {}
      scheduleScrubber(); window.dispatchEvent(new Event("resize"));
    };
    handle?.addEventListener("pointerup", endSplit);
    handle?.addEventListener("pointercancel", endSplit);

    // IDE history resizer
    const hResize = $("historyResizeHandle");
    let resizingHist = false, hStartX = 0, hStartW = 0;
    hResize?.addEventListener("pointerdown", (ev) => {
      if (windowMode !== "fullscreen" || !historyOpen) return;
      resizingHist = true; hStartX = ev.clientX; hStartW = $("agentHistoryDrawer").getBoundingClientRect().width;
      try { hResize.setPointerCapture(ev.pointerId); } catch (e) {}
      ev.preventDefault();
    });
    hResize?.addEventListener("pointermove", (ev) => {
      if (!resizingHist) return;
      ideHistoryW = clamp(hStartW + (ev.clientX - hStartX), 200, 360);
      shell.style.setProperty("--ide-history-w", ideHistoryW + "px");
      store.prefs.ideHistoryW = ideHistoryW; persistStore();
      scheduleScrubber();
    });
    const endHist = (ev) => {
      if (!resizingHist) return;
      resizingHist = false;
      try { if (ev && ev.pointerId != null) hResize.releasePointerCapture(ev.pointerId); } catch (e) {}
      scheduleScrubber(); window.dispatchEvent(new Event("resize"));
    };
    hResize?.addEventListener("pointerup", endHist);
    hResize?.addEventListener("pointercancel", endHist);

    // IDE artifact pane resizer
    const aResize = $("artifactResizeHandle");
    let resizingArt = false, aStartX = 0, aStartW = 0;
    aResize?.addEventListener("pointerdown", (ev) => {
      if (windowMode !== "fullscreen" || !artifactPaneOpen) return;
      resizingArt = true; aStartX = ev.clientX; aStartW = $("artifactPane").getBoundingClientRect().width;
      try { aResize.setPointerCapture(ev.pointerId); } catch (e) {}
      ev.preventDefault();
    });
    aResize?.addEventListener("pointermove", (ev) => {
      if (!resizingArt) return;
      const shellW = shell.getBoundingClientRect().width;
      const px = clamp(aStartW + (aStartX - ev.clientX), 300, shellW * 0.58);
      ideArtifactW = px; ideArtifactUnit = "px";
      shell.style.setProperty("--ide-artifact-w", px + "px");
      store.prefs.ideArtifactW = px; store.prefs.ideArtifactUnit = "px"; persistStore();
      scheduleScrubber();
    });
    const endArt = (ev) => {
      if (!resizingArt) return;
      resizingArt = false;
      try { if (ev && ev.pointerId != null) aResize.releasePointerCapture(ev.pointerId); } catch (e) {}
      scheduleScrubber(); window.dispatchEvent(new Event("resize"));
    };
    aResize?.addEventListener("pointerup", endArt);
    aResize?.addEventListener("pointercancel", endArt);

    window.addEventListener("resize", () => {
      if (isMobile() && windowMode === "split") { /* CSS keeps it full screen without split margin */ }
      applyPaneLayout();
      scheduleScrubber();
    });
    window.addEventListener("beforeunload", () => {
      if (turns.length && (currentSessionId || activeStreamTurn)) ensureLocalSession();
      persistStore();
    });
  }

  /* -------------------------------- init -------------------------------- */
  function init() {
    // Restore preferences
    currentModel = MODELS[store.prefs.model] ? store.prefs.model : "pro";
    windowMode = normalizedMode(store.prefs.windowMode || "modal");
    splitPct = clamp(Number(store.prefs.splitPct || 46), 25, 65);
    ideHistoryW = clamp(Number(store.prefs.ideHistoryW || 250), 200, 360);
    ideArtifactW = Number(store.prefs.ideArtifactW || 42);
    ideArtifactUnit = store.prefs.ideArtifactUnit === "px" ? "px" : "%";
    historyPinned = Boolean(store.prefs.historyPinned);
    privacyLockEnabled = Boolean(store.prefs.privacyLock);
    const privacyBox = $("agentPrivacyLock"); if (privacyBox) privacyBox.checked = privacyLockEnabled;
    if ($("pillDeepThink")) $("pillDeepThink").classList.toggle("active", store.prefs.deepThink !== false);
    if ($("pillLibrary")) $("pillLibrary").classList.toggle("active", store.prefs.library !== false);
    setModel(currentModel, true);
    if ($("agentHistorySearch")) $("agentHistorySearch").value = "";
    applyShellMode();
    bindEvents();
    bindScrubber();
    bindScrollScrubber();
    bindHistoryEvents();
    updateSendButton();
    bootAuthAndData();
  }
  window.LeoBizAgent = { open: openAgent, close: closeAgent, openAndSend };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
