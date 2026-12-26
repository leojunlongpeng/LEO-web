/* ============================================================================
   【书房】 Private Study Room — Interactive Cross-Book Reader Controller
   ============================================================================ */
'use strict';

(() => {
  const LS_PREFS = 'sr_prefs_v1';
  const LS_PROGRESS = 'sr_progress_v1'; // { last: {book_id, ch_id, ratio}, books: { [bid]: {ch_id, ch_num, ratio} } }
  const LS_READ = 'sr_read_v1';         // { [bid]: [ch_id, ...] }
  const LS_BOOKMARKS = 'sr_bookmarks_v1';
  const LS_QUOTES = 'sr_quotes_v1';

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

  function loadJson(k, fb) {
    try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch { return fb; }
  }
  function saveJson(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch {}
  }

  const prefs = Object.assign({ paper: 'ivory', font: 'serif', size: 'md', leading: 'normal' }, loadJson(LS_PREFS, {}));
  let progState = loadJson(LS_PROGRESS, { last: null, books: {} });
  let readState = loadJson(LS_READ, {});
  let bookmarks = loadJson(LS_BOOKMARKS, []);
  let quotes = loadJson(LS_QUOTES, []);

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function toast(msg, ms = 2200) {
    const el = $('srToast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), ms);
  }

  function applyPrefs() {
    body.dataset.paper = prefs.paper;
    body.dataset.font = prefs.font;
    body.dataset.size = prefs.size;
    body.dataset.leading = prefs.leading;
    document.querySelectorAll('[data-set-paper]').forEach((b) => b.classList.toggle('active', b.dataset.setPaper === prefs.paper));
    document.querySelectorAll('[data-set-font]').forEach((b) => b.classList.toggle('active', b.dataset.setFont === prefs.font));
    document.querySelectorAll('[data-set-size]').forEach((b) => b.classList.toggle('active', b.dataset.setSize === prefs.size));
    document.querySelectorAll('[data-set-leading]').forEach((b) => b.classList.toggle('active', b.dataset.setLeading === prefs.leading));
    saveJson(LS_PREFS, prefs);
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
    if (!last || !bookMap.has(last.book_id)) {
      bar.hidden = true;
      return;
    }
    const b = bookMap.get(last.book_id);
    if (b.external_route) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    $('resumeTitle').textContent = `《${b.title}》 · ${last.ch_title || last.ch_id}`;
    $('resumeMeta').textContent = `${b.author} · 上次读至 ${Math.round((last.ratio || 0) * 100)}%`;
    $('btnResumeRead').onclick = () => openBookChapter(last.book_id, last.ch_id, { scrollRatio: last.ratio || 0 });
  }

  function renderFeatured() {
    const featured = catalog.books.filter((b) => b.featured).sort((a, b) => a.rank - b.rank);
    $('featuredStage').innerHTML = featured.map((b) => {
      const done = getBookReadCount(b.id);
      const pct = b.chapter_count ? Math.round((done / b.chapter_count) * 100) : 0;
      const bp = progState.books?.[b.id];
      const targetCh = bp?.ch_id || 'ch-001';
      const metaText = bp ? `第${bp.ch_num || 1}章 · ${pct}%` : `${b.chapter_count} 章 · ${(b.char_count / 10000).toFixed(1)}万字`;
      return `
        <article class="sr-hc-card" data-open-book="${b.id}" data-open-ch="${targetCh}">
          <div class="sr-hc-cover" style="--book-bg:${b.cover_bg};--book-accent:${b.cover_accent}">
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
      const chAttr = b.external_route ? `data-ext-href="${b.external_route}"` : `data-open-book="${b.id}" data-open-ch="${bp?.ch_id || 'ch-001'}"`;
      return `
        <article class="sr-book-row" ${chAttr}>
          <div class="sr-mini-spine" style="--book-bg:${b.cover_bg};--book-accent:${b.cover_accent}">${esc(b.title.slice(0, 1))}</div>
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
    $('btnBackHome').style.display = 'none';
    $('btnToggleToc').style.display = 'none';
    $('btnBookmarkCh').style.display = 'none';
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
    if (book.external_route) {
      window.location.href = book.external_route;
      return;
    }
    try {
      $('studyHome').hidden = true;
      $('readerView').hidden = false;
      $('readerView').classList.remove('mob-toc-open');
      $('btnBackHome').style.display = 'inline-flex';
      $('btnToggleToc').style.display = 'inline-flex';
      $('btnBookmarkCh').style.display = 'inline-flex';
      $('bookArticle').innerHTML = '<div class="sr-loading">正在展开书页…</div>';

      const [toc, ch] = await Promise.all([fetchToc(bid), fetchChapter(bid, cid)]);
      curBook = book;
      curToc = toc;
      curChapter = ch;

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
        const clip = `<button type="button" class="sr-clip-btn" data-clip-bidx="${i}">摘录金句</button>`;
        if (b.type === 'quote') return `<blockquote class="sr-block sr-quote" data-bidx="${i}">${highlightInline(b.text, qTerm)}${clip}</blockquote>`;
        return `<p class="sr-block" data-bidx="${i}">${highlightInline(b.text, qTerm)}${clip}</p>`;
      }).join('');

      $('bookArticle').innerHTML = `
        <header class="sr-ch-head">
          <div class="sr-ch-book">《${esc(book.title)}》 · ${esc(book.author)}</div>
          <h1 class="sr-ch-title">${esc(ch.title)}</h1>
          <div class="sr-ch-meta">
            <span>第 ${ch.num} / ${toc.chapters.length} 章</span>
            <span>${ch.char_count.toLocaleString('en-US')} 字</span>
            <span>约 ${ch.read_min} 分钟读完</span>
          </div>
        </header>
        <div class="sr-ch-body">${blocksHtml}</div>
        <nav class="sr-ch-nav">
          ${prevMeta ? `<button type="button" class="sr-ch-nav-btn" data-open-book="${bid}" data-open-ch="${prevMeta.id}"><small>← 上一章</small><strong>${esc(prevMeta.title)}</strong></button>` : '<div></div>'}
          <button type="button" class="sr-btn ${isDone ? 'sr-btn-primary' : 'sr-btn-ghost'}" id="btnMarkRead">${isDone ? '已读完 ✓' : '标记已读'}</button>
          ${nextMeta ? `<button type="button" class="sr-ch-nav-btn right" data-open-book="${bid}" data-open-ch="${nextMeta.id}"><small>下一章 →</small><strong>${esc(nextMeta.title)}</strong></button>` : '<div></div>'}
        </nav>
      `;

      $('mobPrevCh').disabled = !prevMeta;
      $('mobPrevCh').onclick = () => prevMeta && openBookChapter(bid, prevMeta.id);
      $('mobNextCh').disabled = !nextMeta;
      $('mobNextCh').onclick = () => nextMeta && openBookChapter(bid, nextMeta.id);

      $('btnMarkRead').onclick = () => {
        const nowDone = markChapterRead(bid, ch.id, true);
        $('btnMarkRead').textContent = nowDone ? '已读完 ✓' : '标记已读';
        $('btnMarkRead').className = `sr-btn ${nowDone ? 'sr-btn-primary' : 'sr-btn-ghost'}`;
        renderToc($('tocFilterInput').value);
        toast(nowDone ? '已标记本章读完' : '已取消已读标记');
      };

      const url = new URL(window.location.href);
      url.searchParams.set('book', bid);
      url.searchParams.set('ch', ch.id);
      if (opts.blockIdx != null) url.searchParams.set('block', String(opts.blockIdx));
      else url.searchParams.delete('block');
      history.replaceState({}, '', url.pathname + url.search);

      if (opts.blockIdx != null) {
        requestAnimationFrame(() => {
          const t = document.querySelector(`[data-bidx="${opts.blockIdx}"]`);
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

      progState.last = { book_id: bid, ch_id: ch.id, ch_title: ch.title, ratio: opts.scrollRatio || 0, ts: Date.now() };
      progState.books = progState.books || {};
      progState.books[bid] = { ch_id: ch.id, ch_num: ch.num, ch_title: ch.title, ratio: opts.scrollRatio || 0 };
      saveJson(LS_PROGRESS, progState);
    } catch (e) {
      $('bookArticle').innerHTML = `<div class="sr-loading">无法加载章节：${esc(e.message)}</div>`;
    }
  }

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
      if (!quotes.length) {
        host.innerHTML = '<div class="sr-loading">暂未摘录金句。阅读时悬停段落点击「摘录金句」即可收藏。</div>';
        return;
      }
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
      if (!bookmarks.length) {
        host.innerHTML = '<div class="sr-loading">暂未收藏章节书签。</div>';
        return;
      }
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

  function bindEvents() {
    $('btnBackHome').addEventListener('click', showHome);
    $('btnToggleToc').addEventListener('click', () => {
      const rv = $('readerView');
      if (window.innerWidth <= 820) rv.classList.toggle('mob-toc-open');
      else rv.classList.toggle('toc-collapsed');
    });
    $('mobOpenToc').addEventListener('click', () => $('readerView').classList.toggle('mob-toc-open'));
    $('btnCloseToc').addEventListener('click', () => {
      $('readerView').classList.remove('mob-toc-open');
      if (window.innerWidth > 820) $('readerView').classList.add('toc-collapsed');
    });
    $('tocBackdrop').addEventListener('click', () => $('readerView').classList.remove('mob-toc-open'));
    $('tocFilterInput').addEventListener('input', (e) => renderToc(e.target.value));

    $('btnToggleType').addEventListener('click', (e) => {
      e.stopPropagation();
      $('typePopover').hidden = !$('typePopover').hidden;
    });
    document.addEventListener('click', (e) => {
      if (!$('typePopover').hidden && !$('typePopover').contains(e.target) && e.target !== $('btnToggleType')) {
        $('typePopover').hidden = true;
      }
    });
    document.querySelectorAll('[data-set-paper]').forEach((b) => b.addEventListener('click', () => { prefs.paper = b.dataset.setPaper; applyPrefs(); }));
    document.querySelectorAll('[data-set-font]').forEach((b) => b.addEventListener('click', () => { prefs.font = b.dataset.setFont; applyPrefs(); }));
    document.querySelectorAll('[data-set-size]').forEach((b) => b.addEventListener('click', () => { prefs.size = b.dataset.setSize; applyPrefs(); }));
    document.querySelectorAll('[data-set-leading]').forEach((b) => b.addEventListener('click', () => { prefs.leading = b.dataset.setLeading; applyPrefs(); }));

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
      if (idx >= 0) {
        bookmarks.splice(idx, 1);
        toast('已取消收藏');
      } else {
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
        openBookChapter(ob.dataset.openBook, ob.dataset.openCh || 'ch-001');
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

    let tick = false;
    window.addEventListener('scroll', () => {
      if (tick) return;
      tick = true;
      requestAnimationFrame(() => {
        tick = false;
        const maxS = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const ratio = Math.min(1, Math.max(0, window.scrollY / maxS));
        if (curBook && curChapter) {
          $('readProgressBar').style.width = `${(ratio * 100).toFixed(1)}%`;
          progState.last = { book_id: curBook.id, ch_id: curChapter.id, ch_title: curChapter.title, ratio, ts: Date.now() };
          progState.books = progState.books || {};
          progState.books[curBook.id] = { ch_id: curChapter.id, ch_num: curChapter.num, ch_title: curChapter.title, ratio };
          saveJson(LS_PROGRESS, progState);
          if (ratio > 0.9) markChapterRead(curBook.id, curChapter.id, false);
        }
        $('btnScrollTop').hidden = window.scrollY < 480;
      });
    }, { passive: true });
    $('btnScrollTop').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeSearch(); closeNotes(); $('typePopover').hidden = true; }
      if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
      if (e.key === '/') { e.preventDefault(); openSearch(''); }
      else if (curChapter && e.key === 'ArrowLeft' && curChapter.prev_id) openBookChapter(curBook.id, curChapter.prev_id);
      else if (curChapter && e.key === 'ArrowRight' && curChapter.next_id) openBookChapter(curBook.id, curChapter.next_id);
    });
  }

  async function init() {
    applyPrefs();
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
      openBookChapter(params.get('book'), params.get('ch') || 'ch-001', {
        blockIdx: params.get('block') ? Number(params.get('block')) : null,
      });
    }
  }

  init().catch((err) => {
    $('featuredStage').innerHTML = `<div class="sr-loading">书房加载失败：${esc(err.message)}</div>`;
  });
})();
