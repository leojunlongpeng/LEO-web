/* ============================================================================
   【书房】 Apple Books Two-Page Spread Reader Controller
   Desktop (>=900px): Precision CSS multi-column 2-page spread, ZERO vertical scroll
   Mobile (<900px): Smooth single-column vertical flow
   ============================================================================ */
'use strict';

(() => {
  const LS_PREFS = 'sr_prefs_v1';
  const LS_PROGRESS = 'sr_progress_v1';
  const LS_READ = 'sr_read_v1';
  const LS_BOOKMARKS = 'sr_bookmarks_v1';
  const LS_QUOTES = 'sr_quotes_v1';

  const SPREAD_GAP = 72;
  const WHEEL_COOLDOWN_MS = 350;

  const body = document.body;
  const $ = (id) => document.getElementById(id);

  let catalog = null;
  let bookMap = new Map();
  let tocCache = new Map();
  let chCache = new Map();
  let curBook = null;
  let curToc = null;
  let curChapter = null;
  let activeCat = 'all';
  let shelfViewMode = 'grid';
  let activeNotesTab = 'quotes';
  let searchTimer = null;

  // Desktop spread state
  let pageIndex = 0;
  let totalSpreads = 1;
  let spreadStride = 1000;
  let pendingBlockIdx = null;
  let pendingStartAt = null; // 'first' | 'last'
  let pendingPageIndex = null;
  let pendingTargetRatio = null;
  let lastWheelAt = 0;
  let resizeObserver = null;
  let isScrubbing = false;
  let bookLayout = { totalChars: 1, totalPages: 1, chapters: [] };
  const CHARS_PER_BOOK_PAGE = 700;

  function buildBookLayout(toc) {
    const chapters = (toc && toc.chapters) || [];
    let acc = 0;
    const mapped = chapters.map((c) => {
      const cc = Math.max(100, Number(c.char_count || 100));
      const item = { id: c.id, num: c.num, title: c.title, char_count: cc, startChar: acc, endChar: acc + cc };
      acc += cc;
      return item;
    });
    const totalChars = Math.max(1, acc);
    const totalPages = Math.max(mapped.length || 1, Math.round(totalChars / CHARS_PER_BOOK_PAGE));
    bookLayout = { totalChars, totalPages, chapters: mapped };
    renderScrubTicks();
  }

  function renderScrubTicks() {
    const host = $('abScrubTicks');
    if (!host) return;
    const chs = bookLayout.chapters;
    if (!chs.length || chs.length <= 1) { host.innerHTML = ''; return; }
    // Keep track clean if book has > 45 chapters by sampling evenly
    const step = chs.length > 45 ? Math.ceil(chs.length / 40) : 1;
    const html = [];
    for (let i = step; i < chs.length; i += step) {
      const pct = (chs[i].startChar / bookLayout.totalChars) * 100;
      html.push(`<i class="ab-scrub-tick" style="left:${pct.toFixed(2)}%"></i>`);
    }
    host.innerHTML = html.join('');
  }

  function resolveWholeBookTarget(ratio) {
    const r = clamp(ratio, 0, 1);
    const targetChar = r * bookLayout.totalChars;
    const chs = bookLayout.chapters;
    if (!chs.length) return { ch: null, inChRatio: 0, page: 1, pct: 0 };
    let hit = chs[chs.length - 1];
    for (let i = 0; i < chs.length; i += 1) {
      if (targetChar <= chs[i].endChar) { hit = chs[i]; break; }
    }
    const inChRatio = clamp((targetChar - hit.startChar) / Math.max(1, hit.char_count), 0, 1);
    const page = clamp(Math.round(r * (bookLayout.totalPages - 1)) + 1, 1, bookLayout.totalPages);
    return { ch: hit, inChRatio, page, pct: Math.round(r * 100) };
  }

  function currentWholeBookRatio() {
    if (!curChapter || !bookLayout.chapters.length) return 0;
    const meta = bookLayout.chapters.find((c) => c.id === curChapter.id);
    if (!meta) return 0;
    const inCh = isDesktopSpreadMode()
      ? (totalSpreads > 1 ? pageIndex / (totalSpreads - 1) : 1)
      : (() => {
          const maxS = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
          return clamp(window.scrollY / maxS, 0, 1);
        })();
    return clamp((meta.startChar + inCh * meta.char_count) / bookLayout.totalChars, 0, 1);
  }

  function toggleFullscreenReading() {
    const entering = !body.classList.contains('is-fullscreen-reading');
    if (entering) {
      body.classList.add('is-fullscreen-reading');
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    } else {
      body.classList.remove('is-fullscreen-reading');
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    }
    const lbl = $('btnFullscreenLabel');
    if (lbl) lbl.textContent = entering ? '退出全屏' : '全屏';
    $('btnFullscreen')?.classList.toggle('active', entering);
    setTimeout(() => recalcSpreads(true), 120);
  }

  function loadJson(k, fb) {
    try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch { return fb; }
  }
  function saveJson(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch {}
  }

  const rawPrefs = loadJson(LS_PREFS, {});
  // Map legacy sepia preference cleanly to warm
  if (rawPrefs.paper === 'sepia') rawPrefs.paper = 'warm';
  const prefs = Object.assign({ paper: 'ivory', font: 'serif', size: 'md', leading: 'normal' }, rawPrefs);
  let progState = loadJson(LS_PROGRESS, { last: null, books: {} });
  let readState = loadJson(LS_READ, {});
  let bookmarks = loadJson(LS_BOOKMARKS, []);
  let quotes = loadJson(LS_QUOTES, []);

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function isDesktopSpreadMode() {
    return window.innerWidth >= 900 && !$('readerView').hidden;
  }
  function isOverlayOpen() {
    return (
      $('readerView').classList.contains('toc-open') ||
      !$('searchModal').hidden ||
      $('notesDrawer').classList.contains('open') ||
      !$('typePopover').hidden
    );
  }

  function toast(msg, ms = 2000) {
    const el = $('srToast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), ms);
  }

  function syncDesktopBodyClass() {
    body.classList.toggle('is-desktop-reading', isDesktopSpreadMode());
  }

  function applyPrefs(recalc = true) {
    body.dataset.paper = prefs.paper;
    body.dataset.font = prefs.font;
    body.dataset.size = prefs.size;
    body.dataset.leading = prefs.leading;
    document.querySelectorAll('[data-set-paper]').forEach((b) => b.classList.toggle('active', b.dataset.setPaper === prefs.paper));
    document.querySelectorAll('[data-set-font]').forEach((b) => b.classList.toggle('active', b.dataset.setFont === prefs.font));
    document.querySelectorAll('[data-set-size]').forEach((b) => b.classList.toggle('active', b.dataset.setSize === prefs.size));
    document.querySelectorAll('[data-set-leading]').forEach((b) => b.classList.toggle('active', b.dataset.setLeading === prefs.leading));
    saveJson(LS_PREFS, prefs);
    if (recalc && curChapter) {
      requestAnimationFrame(() => recalcSpreads(true));
    }
  }

  function updateNotesPill() {
    $('notesCountPill').textContent = String(bookmarks.length + quotes.length);
  }

  function getBookReadCount(bid) {
    return (readState[bid] || []).length;
  }

  function markChapterRead(bid, cid, toggle = false) {
    const list = new Set(readState[bid] || []);
    if (toggle && list.has(cid)) list.delete(cid);
    else list.add(cid);
    readState[bid] = Array.from(list);
    saveJson(LS_READ, readState);
    return list.has(cid);
  }

  function saveExactProgress() {
    if (!curBook || !curChapter || !curToc) return;
    const chIdx = Math.max(0, curChapter.num - 1);
    const chCount = Math.max(1, curToc.chapters.length);
    const inChRatio = isDesktopSpreadMode()
      ? (totalSpreads > 1 ? pageIndex / (totalSpreads - 1) : 1)
      : (() => {
          const maxS = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
          return clamp(window.scrollY / maxS, 0, 1);
        })();
    const bookRatio = clamp((chIdx + inChRatio) / chCount, 0, 1);

    const entry = {
      book_id: curBook.id,
      ch_id: curChapter.id,
      ch_num: curChapter.num,
      ch_title: curChapter.title,
      page_index: pageIndex,
      total_spreads: totalSpreads,
      ratio: inChRatio,
      book_ratio: bookRatio,
      ts: Date.now(),
    };
    progState.last = entry;
    progState.books = progState.books || {};
    progState.books[curBook.id] = entry;
    saveJson(LS_PROGRESS, progState);
    return bookRatio;
  }

  function updateSpreadChrome() {
    if (!curBook || !curChapter || !curToc) return;
    saveExactProgress();
    const bookRatio = currentWholeBookRatio();
    const pct = Math.round(bookRatio * 100);
    const curBookPage = clamp(Math.round(bookRatio * (bookLayout.totalPages - 1)) + 1, 1, bookLayout.totalPages);

    $('abHeadBook').textContent = `《${curBook.title}》`;
    $('abHeadChapter').textContent = curChapter.title;
    $('abPageLabel').textContent = `第 ${curBookPage} / ${bookLayout.totalPages} 页`;
    $('abBookPct').textContent = `全书 ${pct}%`;
    $('readProgressBar').style.width = `${pct}%`;

    $('abScrubFill').style.width = `${(bookRatio * 100).toFixed(2)}%`;
    $('abScrubThumb').style.left = `${(bookRatio * 100).toFixed(2)}%`;
    const sc = $('abScrubber');
    sc.setAttribute('aria-valuemax', String(bookLayout.totalPages));
    sc.setAttribute('aria-valuenow', String(curBookPage));

    const atBookStart = pageIndex === 0 && !curChapter.prev_id;
    const atBookEnd = pageIndex >= totalSpreads - 1 && !curChapter.next_id;
    $('abPrevZone').disabled = atBookStart;
    $('abNextZone').disabled = atBookEnd;

    const done = (readState[curBook.id] || []).includes(curChapter.id);
    const fm = $('abFootMarkRead');
    fm.textContent = done ? '已读完 ✓' : '标记已读';
    fm.classList.toggle('active', done);
  }

  function applySpreadTransform(animate = true) {
    const content = $('spreadContent');
    if (!isDesktopSpreadMode()) {
      content.style.transform = '';
      return;
    }
    if (!animate) {
      content.classList.add('no-anim');
    } else {
      content.classList.remove('no-anim');
    }
    content.style.transform = `translate3d(-${pageIndex * spreadStride}px, 0, 0)`;
    if (!animate) {
      void content.offsetWidth; // flush layout
      content.classList.remove('no-anim');
    }
    updateSpreadChrome();
  }

  function recalcSpreads(preserveRatio = true) {
    syncDesktopBodyClass();
    const vp = $('spreadViewport');
    const content = $('spreadContent');
    const sheet = $('abBookSheet');
    if (!vp || !content || !sheet || !curChapter) return;

    if (!isDesktopSpreadMode()) {
      vp.style.width = '';
      vp.style.height = '';
      content.style.width = '';
      content.style.height = '';
      content.style.columnWidth = '';
      content.style.columnGap = '';
      content.style.transform = '';
      return;
    }

    const oldRatio = totalSpreads > 1 ? pageIndex / (totalSpreads - 1) : 0;

    // Measure inner sheet available box excluding running head/foot and padding
    const cs = getComputedStyle(sheet);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const rh = sheet.querySelector('.ab-running-head')?.offsetHeight || 26;
    const rf = sheet.querySelector('.ab-running-foot')?.offsetHeight || 30;

    const availW = Math.max(480, sheet.clientWidth - padX);
    const availH = Math.max(240, sheet.clientHeight - padY - rh - rf - 26);

    // Exact even integer viewport width so each column is strictly equal
    const W = Math.floor(Math.min(1128, availW) / 2) * 2;
    const colW = (W - SPREAD_GAP) / 2;
    spreadStride = W + SPREAD_GAP;

    // Snap viewport height strictly to integer multiple of computed line-height
    const probeP = content.querySelector('p.sr-block') || content;
    const lhPx = parseFloat(getComputedStyle(probeP).lineHeight) || 31;
    const H = Math.max(lhPx * 6, Math.floor(availH / lhPx) * lhPx);

    vp.style.width = `${W}px`;
    vp.style.height = `${H}px`;
    content.style.width = `${W}px`;
    content.style.height = `${H}px`;
    content.style.columnWidth = `${colW}px`;
    content.style.columnGap = `${SPREAD_GAP}px`;
    content.style.columnFill = 'auto';

    // Temporarily reset transform to measure true scrollWidth accurately
    content.classList.add('no-anim');
    content.style.transform = 'translate3d(0, 0, 0)';
    void content.offsetWidth;

    const sw = content.scrollWidth;
    totalSpreads = Math.max(1, Math.ceil((sw + 2) / spreadStride));

    if (pendingBlockIdx != null) {
      const target = content.querySelector(`[data-bidx="${pendingBlockIdx}"]`);
      if (target) {
        const relLeft = target.getBoundingClientRect().left - content.getBoundingClientRect().left;
        pageIndex = clamp(Math.floor((relLeft + 4) / spreadStride), 0, totalSpreads - 1);
        target.classList.add('highlight-pulse');
        setTimeout(() => target.classList.remove('highlight-pulse'), 2800);
      } else {
        pageIndex = 0;
      }
      pendingBlockIdx = null;
      pendingStartAt = null;
      pendingPageIndex = null;
    } else if (pendingStartAt === 'last') {
      pageIndex = totalSpreads - 1;
      pendingStartAt = null;
      pendingPageIndex = null;
    } else if (pendingStartAt === 'first') {
      pageIndex = 0;
      pendingStartAt = null;
      pendingPageIndex = null;
    } else if (pendingTargetRatio != null) {
      pageIndex = clamp(Math.round(pendingTargetRatio * (totalSpreads - 1)), 0, totalSpreads - 1);
      pendingTargetRatio = null;
      pendingPageIndex = null;
    } else if (pendingPageIndex != null) {
      pageIndex = clamp(pendingPageIndex, 0, totalSpreads - 1);
      pendingPageIndex = null;
    } else if (preserveRatio) {
      pageIndex = clamp(Math.round(oldRatio * (totalSpreads - 1)), 0, totalSpreads - 1);
    } else {
      pageIndex = clamp(pageIndex, 0, totalSpreads - 1);
    }

    applySpreadTransform(false);
  }

  function goToSpread(idx, animate = true) {
    pageIndex = clamp(idx, 0, totalSpreads - 1);
    applySpreadTransform(animate);
    if (pageIndex === totalSpreads - 1 && curBook && curChapter) {
      markChapterRead(curBook.id, curChapter.id, false);
      renderToc($('tocFilterInput').value);
      updateSpreadChrome();
    }
  }

  function nextSpread() {
    if (!curChapter || !curBook) return;
    if (pageIndex < totalSpreads - 1) {
      goToSpread(pageIndex + 1, true);
    } else if (curChapter.next_id) {
      markChapterRead(curBook.id, curChapter.id, false);
      openBookChapter(curBook.id, curChapter.next_id, { startAt: 'first' });
    } else {
      toast('已读到本书最后一页');
    }
  }

  function prevSpread() {
    if (!curChapter || !curBook) return;
    if (pageIndex > 0) {
      goToSpread(pageIndex - 1, true);
    } else if (curChapter.prev_id) {
      openBookChapter(curBook.id, curChapter.prev_id, { startAt: 'last' });
    } else {
      toast('已是本书第一页');
    }
  }

  /* -------------------------------------------------------------------------
     Shelf Home Rendering
     ------------------------------------------------------------------------- */
  function updateStats() {
    if (!catalog) return;
    $('statBooks').textContent = catalog.total_books;
    $('statChapters').textContent = catalog.total_chapters;
    $('statWords').textContent = `${(catalog.total_chars / 10000).toFixed(0)}万`;
    const totalDone = Object.values(readState).reduce((acc, arr) => acc + (arr?.length || 0), 0);
    const pct = catalog.total_chapters ? Math.round((totalDone / catalog.total_chapters) * 100) : 0;
    $('statProgress').textContent = `${pct}%`;
  }

  function renderResume() {
    const last = progState.last;
    const bar = $('resumeBar');
    if (!last || !bookMap.has(last.book_id)) { bar.hidden = true; return; }
    const b = bookMap.get(last.book_id);
    if (b.external_route) { bar.hidden = true; return; }
    bar.hidden = false;
    $('resumeTitle').textContent = `《${b.title}》 · ${last.ch_title || last.ch_id}`;
    const pageInfo = last.page_index != null ? `第 ${last.page_index + 1} 跨页 · ` : '';
    $('resumeMeta').textContent = `${b.author} · ${pageInfo}已读 ${Math.round((last.book_ratio ?? last.ratio ?? 0) * 100)}%`;
    $('btnResumeRead').onclick = () => openBookChapter(last.book_id, last.ch_id, {
      pageIndex: last.page_index ?? 0,
      scrollRatio: last.ratio || 0,
    });
  }

  function renderFeatured() {
    const featured = catalog.books.filter((b) => b.featured).sort((a, b) => a.rank - b.rank);
    $('featuredStage').innerHTML = featured.map((b) => {
      const done = getBookReadCount(b.id);
      const pct = b.chapter_count ? Math.round((done / b.chapter_count) * 100) : 0;
      const bp = progState.books?.[b.id];
      const targetCh = bp?.ch_id || 'ch-001';
      const targetPg = bp?.page_index ?? 0;
      const metaText = bp ? `第${bp.ch_num || 1}章 · ${pct}%` : `${b.chapter_count} 章 · ${(b.char_count / 10000).toFixed(1)}万字`;
      return `
        <article class="sr-hc-card" data-open-book="${b.id}" data-open-ch="${targetCh}" data-open-pg="${targetPg}">
          <div class="sr-hc-cover${b.cover_url ? ' has-cover-img' : ''}" style="--book-bg:${b.cover_bg};--book-accent:${b.cover_accent}">
            ${b.cover_url ? `<img class="sr-cover-img" src="${esc(b.cover_url)}" alt="${esc(b.title)}" loading="lazy" onerror="this.parentElement.classList.remove('has-cover-img');this.remove();" />` : ''}
            <div class="sr-hc-frame"></div>
            <div class="sr-hc-tag">MASTER · 0${b.rank}</div>
            <div class="sr-hc-title">${esc(b.title)}</div>
            <div class="sr-hc-author">${esc(b.author)}</div>
          </div>
          <div class="sr-hc-body">
            <p class="sr-hc-tagline">${esc(b.tagline)}</p>
            <div class="sr-hc-meta">
              <span>${esc(b.source_format)}</span>
              <span>${esc(metaText)}</span>
            </div>
            <div class="sr-prog-track"><i style="width:${pct}%"></i></div>
            <span class="sr-hc-cta">${bp ? '继续阅读 →' : '开始阅读 →'}</span>
          </div>
        </article>
      `;
    }).join('');
  }

  function renderCategories() {
    $('catTabs').innerHTML = (catalog.categories || []).map((c) => `
      <button type="button" class="sr-cat-tab${activeCat === c.id ? ' active' : ''}" data-cat="${c.id}">${esc(c.label)}</button>
    `).join('');
  }

  function renderShelf() {
    const list = activeCat === 'all' ? catalog.books : catalog.books.filter((b) => b.category === activeCat);
    const grid = $('shelfGrid');
    grid.classList.toggle('is-list', shelfViewMode === 'list');
    grid.innerHTML = list.map((b) => {
      const done = getBookReadCount(b.id);
      const pct = b.chapter_count ? Math.round((done / b.chapter_count) * 100) : 0;
      const bp = progState.books?.[b.id];
      const attr = b.external_route
        ? `data-ext-href="${b.external_route}"`
        : `data-open-book="${b.id}" data-open-ch="${bp?.ch_id || 'ch-001'}" data-open-pg="${bp?.page_index ?? 0}"`;
      return `
        <article class="sr-book-row" ${attr}>
          <div class="sr-mini-spine${b.cover_url ? ' has-cover-img' : ''}" style="--book-bg:${b.cover_bg};--book-accent:${b.cover_accent}">
            ${b.cover_url ? `<img class="sr-cover-img" src="${esc(b.cover_url)}" alt="${esc(b.title)}" loading="lazy" onerror="this.parentElement.classList.remove('has-cover-img');this.textContent='${esc(b.title.slice(0, 1))}';" />` : (shelfViewMode === 'grid' ? esc(b.title) : esc(b.title.slice(0, 1)))}
          </div>
          <div class="sr-row-info">
            <strong>${esc(b.title)}${b.featured ? ' <span style="font-family:var(--sr-mono);font-size:10px;color:var(--sr-accent);white-space:nowrap;display:inline-block">[镇馆]</span>' : ''}</strong>
            <small>${esc(b.author)} · ${esc(b.category_label)} · ${b.chapter_count} 章 · ${(b.char_count / 10000).toFixed(1)} 万字${b.external_route ? ' · 独立专馆' : ` · 已读 ${pct}%`}</small>
          </div>
          <span class="sr-hc-cta">${b.external_route ? '进入专馆 →' : (bp ? '继续 →' : '阅读 →')}</span>
        </article>
      `;
    }).join('');
  }

  function showHome() {
    curBook = null;
    curChapter = null;
    $('studyHome').hidden = false;
    $('readerView').hidden = true;
    $('readerView').classList.remove('toc-open');
    syncDesktopBodyClass();
    $('btnBackHome').style.display = 'none';
    $('btnToggleToc').style.display = 'none';
    $('btnBookmarkCh').style.display = 'none';
    if ($('btnFullscreen')) $('btnFullscreen').style.display = 'none';
    if (body.classList.contains('is-fullscreen-reading')) toggleFullscreenReading();
    $('topbarCurLabel').textContent = '书房 · 价值投资经典典藏';
    $('readProgressBar').style.width = '0%';
    history.pushState({}, '', '/study');
    updateStats();
    renderResume();
    renderFeatured();
    renderShelf();
    window.scrollTo({ top: 0 });
  }

  async function fetchToc(bid) {
    if (tocCache.has(bid)) return tocCache.get(bid);
    const data = await fetch(`/data/study/books/${encodeURIComponent(bid)}/toc.json`).then((r) => r.json());
    tocCache.set(bid, data);
    return data;
  }

  async function fetchChapter(bid, cid) {
    const key = `${bid}/${cid}`;
    if (chCache.has(key)) return chCache.get(key);
    const res = await fetch(`/data/study/books/${encodeURIComponent(bid)}/chapters/${encodeURIComponent(cid)}.json`);
    if (!res.ok) throw new Error('章节加载失败');
    const data = await res.json();
    chCache.set(key, data);
    return data;
  }

  function renderToc(filter = '') {
    if (!curToc || !curBook) return;
    $('tocBookTitle').textContent = curBook.title;
    const q = filter.trim().toLowerCase();
    const readSet = new Set(readState[curBook.id] || []);
    const items = q ? curToc.chapters.filter((c) => c.title.toLowerCase().includes(q)) : curToc.chapters;
    $('tocList').innerHTML = items.map((c) => `
      <button type="button" class="sr-toc-item${curChapter && c.id === curChapter.id ? ' active' : ''}" data-open-book="${curBook.id}" data-open-ch="${c.id}">
        <span>${esc(c.title)}</span>
        ${readSet.has(c.id) ? '<span style="color:var(--sr-accent);font-size:11px;flex-shrink:0">✓</span>' : ''}
      </button>
    `).join('');
  }

  function highlightInline(text, term) {
    const safe = esc(text);
    if (!term) return safe;
    const t = esc(term);
    try {
      const re = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      return safe.replace(re, (m) => `<mark class="sr-mark">${m}</mark>`);
    } catch { return safe; }
  }

  function updateBookmarkBtn() {
    if (!curBook || !curChapter) return;
    const saved = bookmarks.some((b) => b.book_id === curBook.id && b.ch_id === curChapter.id);
    $('btnBookmarkCh').textContent = saved ? '已收藏 ★' : '收藏';
    $('btnBookmarkCh').classList.toggle('active', saved);
  }

  async function openBookChapter(bid, cid, opts = {}) {
    const book = bookMap.get(bid);
    if (!book) return;
    if (book.external_route) { window.location.href = book.external_route; return; }

    try {
      $('studyHome').hidden = true;
      $('readerView').hidden = false;
      $('readerView').classList.remove('toc-open');
      syncDesktopBodyClass();
      $('btnBackHome').style.display = 'inline-flex';
      $('btnToggleToc').style.display = 'inline-flex';
      $('btnBookmarkCh').style.display = 'inline-flex';
      if ($('btnFullscreen')) $('btnFullscreen').style.display = 'inline-flex';
      $('spreadContent').innerHTML = '<div class="sr-loading">正在展开书页…</div>';

      const [toc, ch] = await Promise.all([fetchToc(bid), fetchChapter(bid, cid)]);
      curBook = book;
      curToc = toc;
      curChapter = ch;
      buildBookLayout(toc);

      $('topbarCurLabel').textContent = `《${book.title}》 · ${ch.title}`;
      updateBookmarkBtn();
      renderToc($('tocFilterInput').value);

      const chMap = new Map(toc.chapters.map((c) => [c.id, c]));
      const prevMeta = ch.prev_id ? chMap.get(ch.prev_id) : null;
      const nextMeta = ch.next_id ? chMap.get(ch.next_id) : null;
      const isDone = (readState[bid] || []).includes(ch.id);
      const qTerm = opts.highlightTerm || '';

      const blocksHtml = (ch.blocks || []).map((b, i) => {
        if (b.type === 'h2') return `<h2 class="sr-block sr-h2" data-bidx="${i}">${highlightInline(b.text, qTerm)}</h2>`;
        if (b.type === 'h3') return `<h3 class="sr-block sr-h3" data-bidx="${i}">${highlightInline(b.text, qTerm)}</h3>`;
        const clip = `<button type="button" class="sr-clip-btn" data-clip-bidx="${i}">摘录</button>`;
        if (b.type === 'quote') return `<blockquote class="sr-block sr-quote" data-bidx="${i}">${highlightInline(b.text, qTerm)}${clip}</blockquote>`;
        return `<p class="sr-block" data-bidx="${i}">${highlightInline(b.text, qTerm)}${clip}</p>`;
      }).join('');

      $('spreadContent').innerHTML = `
        <header class="ab-ch-title-page">
          <div class="sr-ch-book">《${esc(book.title)}》 · ${esc(book.author)}</div>
          <h1 class="sr-ch-title">${esc(ch.title)}</h1>
          <div class="sr-ch-meta">
            <span>第 ${ch.num} / ${toc.chapters.length} 章</span>
            <span>${ch.char_count.toLocaleString('en-US')} 字</span>
            <span>约 ${ch.read_min} 分钟读完</span>
          </div>
        </header>
        ${blocksHtml}
        <nav class="sr-ch-nav">
          ${prevMeta ? `<button type="button" class="sr-ch-nav-btn" data-open-book="${bid}" data-open-ch="${prevMeta.id}"><small>← 上一章</small><strong>${esc(prevMeta.title)}</strong></button>` : '<div></div>'}
          <button type="button" class="sr-btn ${isDone ? 'sr-btn-primary' : 'sr-btn-ghost'}" id="btnMarkRead">${isDone ? '已读完 ✓' : '标记已读'}</button>
          ${nextMeta ? `<button type="button" class="sr-ch-nav-btn right" data-open-book="${bid}" data-open-ch="${nextMeta.id}"><small>下一章 →</small><strong>${esc(nextMeta.title)}</strong></button>` : '<div></div>'}
        </nav>
      `;

      $('mobPrevCh').disabled = !prevMeta;
      $('mobPrevCh').onclick = () => prevMeta && openBookChapter(bid, prevMeta.id, { startAt: 'first' });
      $('mobNextCh').disabled = !nextMeta;
      $('mobNextCh').onclick = () => nextMeta && openBookChapter(bid, nextMeta.id, { startAt: 'first' });

      $('btnMarkRead').onclick = () => {
        const nowDone = markChapterRead(bid, ch.id, true);
        $('btnMarkRead').textContent = nowDone ? '已读完 ✓' : '标记已读';
        $('btnMarkRead').className = `sr-btn ${nowDone ? 'sr-btn-primary' : 'sr-btn-ghost'}`;
        renderToc($('tocFilterInput').value);
        updateSpreadChrome();
        toast(nowDone ? '已标记本章读完' : '已取消已读标记');
      };

      const url = new URL(window.location.href);
      url.searchParams.set('book', bid);
      url.searchParams.set('ch', ch.id);
      if (opts.blockIdx != null) url.searchParams.set('block', String(opts.blockIdx));
      else url.searchParams.delete('block');
      history.replaceState({}, '', url.pathname + url.search);

      pendingBlockIdx = opts.blockIdx ?? null;
      pendingStartAt = opts.startAt || null;
      pendingTargetRatio = opts.targetRatio != null ? opts.targetRatio : null;
      pendingPageIndex = opts.pageIndex != null ? opts.pageIndex : (pendingBlockIdx == null && !pendingStartAt && pendingTargetRatio == null ? 0 : null);

      if (isDesktopSpreadMode()) {
        requestAnimationFrame(() => {
          recalcSpreads(false);
        });
      } else {
        // Mobile vertical scroll
        if (opts.blockIdx != null) {
          requestAnimationFrame(() => {
            const t = $('spreadContent').querySelector(`[data-bidx="${opts.blockIdx}"]`);
            if (t) {
              t.scrollIntoView({ behavior: 'smooth', block: 'center' });
              t.classList.add('highlight-pulse');
              setTimeout(() => t.classList.remove('highlight-pulse'), 2800);
            }
          });
        } else if (opts.scrollRatio > 0) {
          requestAnimationFrame(() => {
            const maxS = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
            window.scrollTo({ top: maxS * opts.scrollRatio });
          });
        } else {
          window.scrollTo({ top: 0 });
        }
        saveExactProgress();
      }
    } catch (e) {
      $('spreadContent').innerHTML = `<div class="sr-loading">无法加载章节：${esc(e.message)}</div>`;
    }
  }

  /* -------------------------------------------------------------------------
     Search Modal & Notes Drawer
     ------------------------------------------------------------------------- */
  function openSearch(initialQ = '') {
    $('searchModal').hidden = false;
    $('modalSearchInput').value = initialQ;
    $('modalSearchInput').focus();
    if (initialQ) runSearch(initialQ);
  }
  function closeSearch() { $('searchModal').hidden = true; }

  async function runSearch(q) {
    const query = String(q || '').trim();
    if (!query) {
      $('searchMeta').textContent = '一次搜索，穿透巴菲特、格雷厄姆、霍华德·马克斯、李录、但斌及全部藏书。';
      $('searchResults').innerHTML = '';
      return;
    }
    $('searchMeta').textContent = `正在跨书房搜索「${query}」…`;
    const bid = $('modalSearchBook').value;
    try {
      const res = await fetch(`/api/study/search?q=${encodeURIComponent(query)}&book=${encodeURIComponent(bid)}`).then((r) => r.json());
      if (!res.ok) throw new Error(res.error || '搜索失败');
      $('searchMeta').textContent = `「${res.query}」共命中 ${res.total_matches} 处（横跨 ${res.total_books_hit} 部经典 · 耗时 ${res.elapsed_ms} ms）`;
      if (!res.groups.length) {
        $('searchResults').innerHTML = '<div class="sr-loading">未找到匹配段落，试试更简短的关键词。</div>';
        return;
      }
      $('searchResults').innerHTML = res.groups.map((g) => `
        <div class="sr-sg">
          <div class="sr-sg-head">
            <strong>《${esc(g.book_title)}》 <small style="font-family:var(--sr-sans);font-size:12px;color:var(--sr-muted);font-weight:400">${esc(g.author)}</small></strong>
            <span>${g.total_in_book} 处命中</span>
          </div>
          ${g.hits.map((h) => `
            <button type="button" class="sr-sr-item" data-jump-type="${g.route_type}" data-jump-book="${g.book_id}" data-jump-ch="${h.ch_id}" data-jump-blk="${h.block_idx}" data-jump-term="${esc(h.snippet_match)}">
              <div class="sr-sr-ch">${esc(h.ch_title)} · ${h.count} 处</div>
              <div class="sr-sr-snip">${esc(h.snippet_before)}<mark class="sr-mark">${esc(h.snippet_match)}</mark>${esc(h.snippet_after)}</div>
            </button>
          `).join('')}
        </div>
      `).join('');
    } catch (e) {
      $('searchMeta').textContent = `搜索出错：${e.message}`;
    }
  }

  function renderNotes() {
    document.querySelectorAll('[data-ntab]').forEach((b) => b.classList.toggle('active', b.dataset.ntab === activeNotesTab));
    const host = $('notesBody');
    if (activeNotesTab === 'quotes') {
      if (!quotes.length) { host.innerHTML = '<div class="sr-loading">暂未摘录金句。阅读时悬停段落点击「摘录」即可收藏。</div>'; return; }
      host.innerHTML = quotes.map((q, i) => `
        <div class="sr-note-card">
          <p>「${esc(q.text)}」</p>
          <div class="sr-note-foot">
            <span>《${esc(q.book_title)}》</span>
            <div style="display:flex;gap:6px">
              <button type="button" class="sr-btn sr-btn-ghost" style="height:24px;padding:0 7px;font-size:11px" data-jump-q="${i}">定位</button>
              <button type="button" class="sr-btn sr-btn-ghost" style="height:24px;padding:0 7px;font-size:11px" data-del-q="${i}">删除</button>
            </div>
          </div>
        </div>
      `).join('');
    } else {
      if (!bookmarks.length) { host.innerHTML = '<div class="sr-loading">暂未收藏章节书签。</div>'; return; }
      host.innerHTML = bookmarks.map((b, i) => `
        <div class="sr-note-card">
          <p style="font-weight:600">${esc(b.ch_title)}</p>
          <div class="sr-note-foot">
            <span>《${esc(b.book_title)}》</span>
            <div style="display:flex;gap:6px">
              <button type="button" class="sr-btn sr-btn-ghost" style="height:24px;padding:0 7px;font-size:11px" data-open-book="${b.book_id}" data-open-ch="${b.ch_id}">阅读</button>
              <button type="button" class="sr-btn sr-btn-ghost" style="height:24px;padding:0 7px;font-size:11px" data-del-bm="${i}">移除</button>
            </div>
          </div>
        </div>
      `).join('');
    }
  }

  /* -------------------------------------------------------------------------
     Bindings (4-Way Flip: Keyboard, Edge Buttons, Throttled Wheel, Scrubber)
     ------------------------------------------------------------------------- */
  function bindEvents() {
    $('btnBackHome').addEventListener('click', showHome);
    $('btnToggleToc').addEventListener('click', () => $('readerView').classList.toggle('toc-open'));
    $('mobOpenToc').addEventListener('click', () => $('readerView').classList.toggle('toc-open'));
    $('btnCloseToc').addEventListener('click', () => $('readerView').classList.remove('toc-open'));
    $('tocBackdrop').addEventListener('click', () => $('readerView').classList.remove('toc-open'));
    $('tocFilterInput').addEventListener('input', (e) => renderToc(e.target.value));

    // Edge flip zones
    $('abPrevZone').addEventListener('click', prevSpread);
    $('abNextZone').addEventListener('click', nextSpread);

    // Desktop footer mark-read toggle
    $('abFootMarkRead').addEventListener('click', () => {
      if (!curBook || !curChapter) return;
      const nowDone = markChapterRead(curBook.id, curChapter.id, true);
      renderToc($('tocFilterInput').value);
      updateSpreadChrome();
      toast(nowDone ? '已标记本章读完' : '已取消已读标记');
    });

    // Fullscreen toggle button + fullscreenchange sync
    $('btnFullscreen')?.addEventListener('click', toggleFullscreenReading);
    document.addEventListener('fullscreenchange', () => {
      const isFs = Boolean(document.fullscreenElement);
      body.classList.toggle('is-fullscreen-reading', isFs);
      const lbl = $('btnFullscreenLabel');
      if (lbl) lbl.textContent = isFs ? '退出全屏' : '全屏';
      $('btnFullscreen')?.classList.toggle('active', isFs);
      if (curChapter) setTimeout(() => recalcSpreads(true), 120);
    });

    // Whole-Book Continuous Overview Scrubber (hover preview + click/release jump across chapters!)
    const scEl = $('abScrubber');
    const scTip = $('abScrubTip');
    const previewScrub = (clientX) => {
      const rect = scEl.getBoundingClientRect();
      const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const info = resolveWholeBookTarget(ratio);
      if (scTip && info.ch) {
        scTip.hidden = false;
        scTip.style.left = `${(ratio * 100).toFixed(2)}%`;
        scTip.textContent = `第 ${info.ch.num} 章《${info.ch.title.slice(0, 18)}》 · 第 ${info.page} / ${bookLayout.totalPages} 页 · ${info.pct}%`;
      }
      return { ratio, info };
    };
    const commitScrub = (clientX) => {
      const { info } = previewScrub(clientX);
      if (!info.ch || !curBook) return;
      if (curChapter && info.ch.id === curChapter.id) {
        goToSpread(Math.round(info.inChRatio * (totalSpreads - 1)), true);
      } else {
        openBookChapter(curBook.id, info.ch.id, { targetRatio: info.inChRatio });
      }
    };
    scEl.addEventListener('pointermove', (e) => { previewScrub(e.clientX); });
    scEl.addEventListener('pointerleave', () => { if (!isScrubbing && scTip) scTip.hidden = true; });
    scEl.addEventListener('pointerdown', (e) => {
      isScrubbing = true;
      scEl.setPointerCapture?.(e.pointerId);
      previewScrub(e.clientX);
    });
    scEl.addEventListener('pointerup', (e) => {
      if (!isScrubbing) return;
      isScrubbing = false;
      commitScrub(e.clientX);
      setTimeout(() => { if (scTip && !isScrubbing) scTip.hidden = true; }, 650);
    });

    // Throttled wheel & trackpad swipe page-turning (Desktop >= 900px)
    $('readerView').addEventListener('wheel', (e) => {
      if (!isDesktopSpreadMode() || isOverlayOpen()) return;
      const absX = Math.abs(e.deltaX);
      const absY = Math.abs(e.deltaY);
      const dominant = absX > absY ? e.deltaX : e.deltaY;
      if (Math.abs(dominant) < 18) return;
      e.preventDefault();
      const now = performance.now();
      if (now - lastWheelAt < WHEEL_COOLDOWN_MS) return;
      lastWheelAt = now;
      if (dominant > 0) nextSpread();
      else prevSpread();
    }, { passive: false });

    // Typography popover
    $('btnToggleType').addEventListener('click', (e) => {
      e.stopPropagation();
      $('typePopover').hidden = !$('typePopover').hidden;
    });
    document.addEventListener('click', (e) => {
      if (!$('typePopover').hidden && !$('typePopover').contains(e.target) && e.target !== $('btnToggleType')) {
        $('typePopover').hidden = true;
      }
    });
    document.querySelectorAll('[data-set-paper]').forEach((b) => b.addEventListener('click', () => { prefs.paper = b.dataset.setPaper; applyPrefs(false); }));
    document.querySelectorAll('[data-set-font]').forEach((b) => b.addEventListener('click', () => { prefs.font = b.dataset.setFont; applyPrefs(true); }));
    document.querySelectorAll('[data-set-size]').forEach((b) => b.addEventListener('click', () => { prefs.size = b.dataset.setSize; applyPrefs(true); }));
    document.querySelectorAll('[data-set-leading]').forEach((b) => b.addEventListener('click', () => { prefs.leading = b.dataset.setLeading; applyPrefs(true); }));

    // Search
    $('heroSearchForm').addEventListener('submit', (e) => { e.preventDefault(); openSearch($('heroSearchInput').value.trim()); });
    $('quickChips').addEventListener('click', (e) => { const b = e.target.closest('[data-q]'); if (b) openSearch(b.dataset.q); });
    $('btnOpenSearch').addEventListener('click', () => openSearch(''));
    $('btnCloseSearch').addEventListener('click', closeSearch);
    $('searchModal').addEventListener('click', (e) => { if (e.target === $('searchModal')) closeSearch(); });
    $('modalSearchForm').addEventListener('submit', (e) => { e.preventDefault(); runSearch($('modalSearchInput').value); });
    $('modalSearchInput').addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => runSearch(e.target.value), 240);
    });
    $('modalSearchBook').addEventListener('change', () => runSearch($('modalSearchInput').value));

    document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
      shelfViewMode = b.dataset.view;
      document.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('active', x === b));
      renderShelf();
    }));

    $('btnBookmarkCh').addEventListener('click', () => {
      if (!curBook || !curChapter) return;
      const idx = bookmarks.findIndex((b) => b.book_id === curBook.id && b.ch_id === curChapter.id);
      if (idx >= 0) { bookmarks.splice(idx, 1); toast('已取消收藏'); }
      else {
        bookmarks.unshift({ book_id: curBook.id, book_title: curBook.title, ch_id: curChapter.id, ch_title: curChapter.title, ts: Date.now() });
        toast('已收藏至书签');
      }
      saveJson(LS_BOOKMARKS, bookmarks);
      updateBookmarkBtn();
      updateNotesPill();
    });

    $('btnOpenNotes').addEventListener('click', () => {
      renderNotes();
      $('notesBackdrop').hidden = false;
      $('notesDrawer').classList.add('open');
    });
    const closeNotes = () => { $('notesBackdrop').hidden = true; $('notesDrawer').classList.remove('open'); };
    $('btnCloseNotes').addEventListener('click', closeNotes);
    $('notesBackdrop').addEventListener('click', closeNotes);
    document.querySelectorAll('[data-ntab]').forEach((b) => b.addEventListener('click', () => { activeNotesTab = b.dataset.ntab; renderNotes(); }));

    $('btnExportNotes').addEventListener('click', () => {
      const lines = ['# 书房 · 我的价值投资金句笔记', ''];
      if (quotes.length) {
        lines.push('## 金句摘录');
        quotes.forEach((q) => lines.push(`> ${q.text}\n> —— 《${q.book_title}》 ${q.ch_title}\n`));
      }
      if (bookmarks.length) {
        lines.push('## 章节书签');
        bookmarks.forEach((b) => lines.push(`- 《${b.book_title}》 ${b.ch_title}`));
      }
      const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'study-room-notes.md';
      a.click();
      toast('已导出 Markdown 笔记');
    });

    document.addEventListener('click', (e) => {
      const catBtn = e.target.closest('[data-cat]');
      if (catBtn) {
        activeCat = catBtn.dataset.cat;
        document.querySelectorAll('.sr-cat-tab').forEach((t) => t.classList.toggle('active', t === catBtn));
        renderShelf();
        return;
      }
      const ext = e.target.closest('[data-ext-href]');
      if (ext) { window.location.href = ext.dataset.extHref; return; }
      const ob = e.target.closest('[data-open-book]');
      if (ob) {
        closeNotes();
        const pg = ob.dataset.openPg != null ? Number(ob.dataset.openPg) : null;
        openBookChapter(ob.dataset.openBook, ob.dataset.openCh || 'ch-001', { pageIndex: pg });
        return;
      }
      const sr = e.target.closest('[data-jump-book]');
      if (sr) {
        closeSearch();
        if (sr.dataset.jumpType === 'buffett') {
          window.location.href = `/buffett?ch=${encodeURIComponent(sr.dataset.jumpCh)}&block=${encodeURIComponent(sr.dataset.jumpBlk)}`;
        } else {
          openBookChapter(sr.dataset.jumpBook, sr.dataset.jumpCh, {
            blockIdx: Number(sr.dataset.jumpBlk),
            highlightTerm: sr.dataset.jumpTerm,
          });
        }
        return;
      }
      const clip = e.target.closest('[data-clip-bidx]');
      if (clip && curBook && curChapter) {
        const bidx = Number(clip.dataset.clipBidx);
        const blk = curChapter.blocks[bidx];
        if (!blk) return;
        quotes.unshift({ book_id: curBook.id, book_title: curBook.title, ch_id: curChapter.id, ch_title: curChapter.title, block_idx: bidx, text: blk.text.slice(0, 420), ts: Date.now() });
        saveJson(LS_QUOTES, quotes);
        updateNotesPill();
        toast('已摘录至书房金句本');
        return;
      }
      const jq = e.target.closest('[data-jump-q]');
      if (jq) {
        const q = quotes[Number(jq.dataset.jumpQ)];
        if (q) { closeNotes(); openBookChapter(q.book_id, q.ch_id, { blockIdx: q.block_idx }); }
        return;
      }
      const dq = e.target.closest('[data-del-q]');
      if (dq) { quotes.splice(Number(dq.dataset.delQ), 1); saveJson(LS_QUOTES, quotes); updateNotesPill(); renderNotes(); return; }
      const dbm = e.target.closest('[data-del-bm]');
      if (dbm) { bookmarks.splice(Number(dbm.dataset.delBm), 1); saveJson(LS_BOOKMARKS, bookmarks); updateNotesPill(); updateBookmarkBtn(); renderNotes(); }
    });

    // Mobile vertical scroll tracking
    let tick = false;
    window.addEventListener('scroll', () => {
      if (isDesktopSpreadMode() || tick) return;
      tick = true;
      requestAnimationFrame(() => {
        tick = false;
        if (curBook && curChapter) {
          const maxS = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
          const ratio = clamp(window.scrollY / maxS, 0, 1);
          $('readProgressBar').style.width = `${(ratio * 100).toFixed(1)}%`;
          saveExactProgress();
          if (ratio > 0.9) markChapterRead(curBook.id, curChapter.id, false);
        }
        $('btnScrollTop').hidden = window.scrollY < 480;
      });
    }, { passive: true });
    $('btnScrollTop').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

    // Keyboard shortcuts (ArrowRight/Down/PageDown/Space & ArrowLeft/Up/PageUp)
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        $('readerView').classList.remove('toc-open');
        closeSearch();
        closeNotes();
        $('typePopover').hidden = true;
        return;
      }
      if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
      if (e.key === '/') { e.preventDefault(); openSearch(''); return; }
      if ((e.key === 'f' || e.key === 'F') && curChapter && isDesktopSpreadMode() && !isOverlayOpen()) {
        e.preventDefault();
        toggleFullscreenReading();
        return;
      }
      if (!curChapter || isOverlayOpen()) return;

      if (isDesktopSpreadMode()) {
        if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) {
          e.preventDefault();
          nextSpread();
        } else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) {
          e.preventDefault();
          prevSpread();
        }
      } else {
        if (e.key === 'ArrowLeft' && curChapter.prev_id) openBookChapter(curBook.id, curChapter.prev_id);
        else if (e.key === 'ArrowRight' && curChapter.next_id) openBookChapter(curBook.id, curChapter.next_id);
      }
    });

    // ResizeObserver recalculates two-page spread cleanly on window resize
    if ('ResizeObserver' in window) {
      resizeObserver = new ResizeObserver(() => {
        if (curChapter && !$('readerView').hidden) {
          recalcSpreads(true);
        }
      });
      resizeObserver.observe($('abBookSheet'));
    }
    window.addEventListener('resize', () => {
      if (curChapter && !$('readerView').hidden) {
        recalcSpreads(true);
      } else {
        syncDesktopBodyClass();
      }
    });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (curChapter && isDesktopSpreadMode()) recalcSpreads(true);
      });
    }
  }

  async function init() {
    applyPrefs(false);
    updateNotesPill();
    bindEvents();
    catalog = await fetch('/data/study/catalog.json').then((r) => r.json());
    for (const b of catalog.books) bookMap.set(b.id, b);
    $('modalSearchBook').innerHTML = `<option value="">全部藏书</option>` + catalog.books.map((b) => `<option value="${b.id}">《${esc(b.title)}》</option>`).join('');

    updateStats();
    renderResume();
    renderFeatured();
    renderCategories();
    renderShelf();

    const params = new URLSearchParams(window.location.search);
    if (params.get('book') && bookMap.has(params.get('book'))) {
      const bid = params.get('book');
      const cid = params.get('ch') || 'ch-001';
      const bp = progState.books?.[bid];
      const savedPg = (!params.get('block') && bp && bp.ch_id === cid) ? (bp.page_index ?? 0) : null;
      openBookChapter(bid, cid, {
        blockIdx: params.get('block') ? Number(params.get('block')) : null,
        pageIndex: savedPg,
      });
    }
  }

  init().catch((err) => {
    $('featuredStage').innerHTML = `<div class="sr-loading">书房加载失败：${esc(err.message)}</div>`;
  });
})();
