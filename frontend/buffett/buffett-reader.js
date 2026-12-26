/* ============================================================================
   Buffett Private Library — Reader Controller
   Lazy per-chapter JSON · Full-Text Search · 3 Paper Themes · Quotes & Bookmarks
   ============================================================================ */
'use strict';

(() => {
  const LS_PREFS = 'bl_prefs_v1';
  const LS_PROGRESS = 'bl_progress_v1';
  const LS_READ_SET = 'bl_read_chapters_v1';
  const LS_BOOKMARKS = 'bl_bookmarks_v1';
  const LS_QUOTES = 'bl_quotes_v1';

  const body = document.body;
  const $ = (id) => document.getElementById(id);

  let manifest = null;
  let chapterMap = new Map();
  let chapterCache = new Map();
  let currentChapter = null;
  let activeNotesTab = 'quotes';
  let searchTimer = null;

  function loadJson(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch {
      return fallback;
    }
  }
  function saveJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
  }

  const prefs = Object.assign(
    { paper: 'ivory', font: 'serif', size: 'md', leading: 'normal' },
    loadJson(LS_PREFS, {}),
  );
  let readSet = new Set(loadJson(LS_READ_SET, []));
  let bookmarks = loadJson(LS_BOOKMARKS, []);
  let quotes = loadJson(LS_QUOTES, []);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg, ms = 2200) {
    const el = $('blToast');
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

  function updateNotesBadge() {
    $('notesCountPill').textContent = String(bookmarks.length + quotes.length);
  }

  function updateStats() {
    if (!manifest) return;
    $('statVols').textContent = manifest.total_volumes;
    $('statChs').textContent = manifest.total_chapters;
    $('statPages').textContent = manifest.total_pages.toLocaleString('en-US');
    $('statWords').textContent = `${(manifest.total_chars / 10000).toFixed(1)}萬`;
    const pct = manifest.total_chapters ? Math.round((readSet.size / manifest.total_chapters) * 100) : 0;
    $('statReadPct').textContent = `${pct}%`;
  }

  function renderResumeCard() {
    const prog = loadJson(LS_PROGRESS, null);
    const card = $('resumeCard');
    if (!prog || !prog.ch_id || !chapterMap.has(prog.ch_id)) {
      card.hidden = true;
      return;
    }
    const meta = chapterMap.get(prog.ch_id);
    card.hidden = false;
    $('resumeTitle').textContent = meta.title;
    $('resumeMeta').textContent = `第 ${meta.vol_num} 卷《${meta.vol_title}》 · 已讀至 ${Math.round((prog.ratio || 0) * 100)}%`;
    $('btnResumeRead').onclick = () => openChapter(prog.ch_id, { scrollRatio: prog.ratio || 0 });
  }

  function renderShelf() {
    if (!manifest) return;
    updateStats();
    renderResumeCard();

    $('volumeGrid').innerHTML = manifest.volumes.map((vol) => {
      const doneCount = vol.chapters.filter((c) => readSet.has(c.id)).length;
      const pct = vol.chapter_count ? Math.round((doneCount / vol.chapter_count) * 100) : 0;
      const firstId = vol.chapters[0]?.id || '';
      const lastProg = loadJson(LS_PROGRESS, null);
      const resumeId = lastProg && vol.chapters.some((c) => c.id === lastProg.ch_id) ? lastProg.ch_id : firstId;
      const ctaLabel = resumeId === firstId ? '開始閱讀 →' : '繼續閱讀 →';
      return `
        <article class="bl-vol-card">
          <div>
            <div class="bl-vol-top">
              <span class="bl-vol-num">VOL. ${String(vol.num).padStart(2, '0')}</span>
              <span class="bl-vol-span">${esc(vol.year_span)}</span>
            </div>
            <h3 class="bl-vol-title">${esc(vol.title)}</h3>
            <p class="bl-vol-sub">${esc(vol.subtitle)}</p>
            <div class="bl-vol-meta" style="margin-top:10px">
              <span>${vol.chapter_count} 章</span>
              <span>${vol.pages} 頁</span>
              <span>${(vol.char_count / 10000).toFixed(1)} 萬字</span>
              <span>已讀 ${pct}%</span>
            </div>
            <div class="bl-vol-prog" style="margin-top:8px"><i style="width:${pct}%"></i></div>
          </div>
          <div>
            <div class="bl-vol-actions">
              <button type="button" class="bl-btn bl-btn-ghost" data-toggle-vol-chs="${vol.id}">展開目錄 (${vol.chapter_count})</button>
              <button type="button" class="bl-btn bl-btn-primary" data-open-ch="${resumeId}">${ctaLabel}</button>
            </div>
            <div class="bl-vol-chs" id="vchs-${vol.id}" hidden>
              ${vol.chapters.map((c) => `
                <button type="button" class="bl-vol-ch-item" data-open-ch="${c.id}">
                  <span>${readSet.has(c.id) ? '✓ ' : ''}${esc(c.title)}</span>
                  <span class="bl-num" style="color:var(--bl-muted);font-size:11px;flex-shrink:0">p.${c.start_page}</span>
                </button>
              `).join('')}
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  function renderToc(filterText = '') {
    if (!manifest) return;
    const q = filterText.trim().toLowerCase();
    const curId = currentChapter?.id || '';
    $('tocTree').innerHTML = manifest.volumes.map((vol) => {
      const chs = q
        ? vol.chapters.filter((c) => c.title.toLowerCase().includes(q) || String(c.year).includes(q))
        : vol.chapters;
      if (q && !chs.length) return '';
      const containsCur = chs.some((c) => c.id === curId);
      const isOpen = Boolean(q) || containsCur || (!curId && vol.num === 1);
      return `
        <details class="bl-toc-vol" ${isOpen ? 'open' : ''}>
          <summary>
            <span>VOL.${String(vol.num).padStart(2, '0')} ${esc(vol.title)}</span>
            <span class="bl-num" style="font-size:11px;color:var(--bl-muted)">${chs.length}</span>
          </summary>
          ${chs.map((c) => `
            <button type="button" class="bl-toc-ch${c.id === curId ? ' active' : ''}" data-open-ch="${c.id}">
              <span>${esc(c.title)}</span>
              ${readSet.has(c.id) ? '<span class="bl-read-check">✓</span>' : ''}
            </button>
          `).join('')}
        </details>
      `;
    }).join('');
  }

  function updateBookmarkBtn() {
    if (!currentChapter) return;
    const saved = bookmarks.some((b) => b.ch_id === currentChapter.id);
    const btn = $('btnBookmarkCh');
    btn.textContent = saved ? '已收藏 ★' : '收藏本章';
    btn.classList.toggle('active', saved);
  }

  function showShelf() {
    currentChapter = null;
    $('shelfView').hidden = false;
    $('readerView').hidden = true;
    $('btnBackShelf').style.display = 'none';
    $('btnToggleToc').style.display = 'none';
    $('btnBookmarkCh').style.display = 'none';
    $('topbarCurLabel').textContent = '沃倫·巴菲特全集（十卷本）';
    $('readProgressBar').style.width = '0%';
    history.pushState({}, '', '/buffett');
    renderShelf();
    window.scrollTo({ top: 0 });
  }

  async function fetchChapter(chId) {
    if (chapterCache.has(chId)) return chapterCache.get(chId);
    const res = await fetch(`/data/buffett/chapters/${encodeURIComponent(chId)}.json`);
    if (!res.ok) throw new Error('章節載入失敗');
    const ch = await res.json();
    chapterCache.set(chId, ch);
    return ch;
  }

  function highlightInline(text, term) {
    const safe = esc(text);
    if (!term) return safe;
    const t = esc(term);
    if (!t) return safe;
    try {
      const re = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      return safe.replace(re, (m) => `<mark class="bl-mark">${m}</mark>`);
    } catch {
      return safe;
    }
  }

  async function openChapter(chId, opts = {}) {
    try {
      $('shelfView').hidden = true;
      $('readerView').hidden = false;
      $('readerView').classList.remove('mob-toc-open');
      $('btnBackShelf').style.display = 'inline-flex';
      $('btnToggleToc').style.display = 'inline-flex';
      $('btnBookmarkCh').style.display = 'inline-flex';
      $('bookArticle').innerHTML = '<div class="bl-loading">正在展開書頁…</div>';

      const ch = await fetchChapter(chId);
      currentChapter = ch;

      $('topbarCurLabel').textContent = `VOL.${String(ch.vol_num).padStart(2, '0')} · ${ch.title}`;
      updateBookmarkBtn();
      renderToc($('tocFilterInput').value);

      const prevMeta = ch.prev_id ? chapterMap.get(ch.prev_id) : null;
      const nextMeta = ch.next_id ? chapterMap.get(ch.next_id) : null;
      const qTerm = opts.highlightTerm || '';

      const blocksHtml = (ch.blocks || []).map((b, i) => {
        if (b.type === 'h2') {
          return `<h2 class="bl-block bl-h2" data-block-idx="${i}">${highlightInline(b.text, qTerm)}</h2>`;
        }
        if (b.type === 'h3') {
          return `<h3 class="bl-block bl-h3" data-block-idx="${i}">${highlightInline(b.text, qTerm)}</h3>`;
        }
        const clipBtn = `<button type="button" class="bl-clip-btn" data-clip-idx="${i}" title="摘錄至金句本">摘錄金句</button>`;
        if (b.type === 'qa') {
          return `<p class="bl-block bl-qa" data-block-idx="${i}"><span class="bl-speaker">${esc(b.speaker)}</span>${highlightInline(b.text, qTerm)}${clipBtn}</p>`;
        }
        if (b.type === 'quote') {
          return `<blockquote class="bl-block bl-quote" data-block-idx="${i}">${highlightInline(b.text, qTerm)}${clipBtn}</blockquote>`;
        }
        return `<p class="bl-block" data-block-idx="${i}">${highlightInline(b.text, qTerm)}${clipBtn}</p>`;
      }).join('');

      $('bookArticle').innerHTML = `
        <header class="bl-ch-header">
          <div class="bl-ch-vol">VOL. ${String(ch.vol_num).padStart(2, '0')} · ${esc(ch.vol_title)}</div>
          <h1 class="bl-ch-title">${esc(ch.title)}</h1>
          <div class="bl-ch-meta">
            <span>年份：${esc(ch.year || '--')}</span>
            <span>頁碼：p.${ch.start_page}–${ch.end_page}</span>
            <span>${ch.char_count.toLocaleString('en-US')} 字</span>
            <span>約 ${ch.read_min} 分鐘讀畢</span>
          </div>
        </header>
        <div class="bl-ch-body">${blocksHtml}</div>
        <nav class="bl-ch-nav" aria-label="章節切換">
          ${prevMeta ? `<button type="button" class="bl-ch-nav-btn" data-open-ch="${prevMeta.id}"><small>← 上一章</small><strong>${esc(prevMeta.title)}</strong></button>` : '<div></div>'}
          <button type="button" class="bl-btn ${readSet.has(ch.id) ? 'bl-btn-primary' : 'bl-btn-ghost'}" id="btnMarkRead">${readSet.has(ch.id) ? '已讀畢 ✓' : '標記已讀'}</button>
          ${nextMeta ? `<button type="button" class="bl-ch-nav-btn right" data-open-ch="${nextMeta.id}"><small>下一章 →</small><strong>${esc(nextMeta.title)}</strong></button>` : '<div></div>'}
        </nav>
      `;

      $('mobPrevCh').disabled = !prevMeta;
      $('mobPrevCh').onclick = () => prevMeta && openChapter(prevMeta.id);
      $('mobNextCh').disabled = !nextMeta;
      $('mobNextCh').onclick = () => nextMeta && openChapter(nextMeta.id);

      $('btnMarkRead').onclick = () => {
        if (readSet.has(ch.id)) readSet.delete(ch.id);
        else readSet.add(ch.id);
        saveJson(LS_READ_SET, Array.from(readSet));
        $('btnMarkRead').textContent = readSet.has(ch.id) ? '已讀畢 ✓' : '標記已讀';
        $('btnMarkRead').className = `bl-btn ${readSet.has(ch.id) ? 'bl-btn-primary' : 'bl-btn-ghost'}`;
        renderToc($('tocFilterInput').value);
        toast(readSet.has(ch.id) ? '已標記本章為讀畢' : '已取消已讀標記');
      };

      const url = new URL(window.location.href);
      url.searchParams.set('ch', ch.id);
      if (opts.blockIdx != null) url.searchParams.set('block', String(opts.blockIdx));
      else url.searchParams.delete('block');
      history.replaceState({}, '', url.pathname + url.search);

      // Scroll positioning
      if (opts.blockIdx != null) {
        requestAnimationFrame(() => {
          const target = document.querySelector(`[data-block-idx="${opts.blockIdx}"]`);
          if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            target.classList.add('highlight-pulse');
            setTimeout(() => target.classList.remove('highlight-pulse'), 2800);
          }
        });
      } else if (opts.scrollRatio > 0) {
        requestAnimationFrame(() => {
          const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
          window.scrollTo({ top: maxScroll * opts.scrollRatio });
        });
      } else {
        window.scrollTo({ top: 0 });
      }

      saveJson(LS_PROGRESS, { ch_id: ch.id, ratio: opts.scrollRatio || 0, ts: Date.now() });
    } catch (err) {
      $('bookArticle').innerHTML = `<div class="bl-loading">無法載入章節：${esc(err.message)}</div>`;
    }
  }

  function openSearchModal(initialQ = '') {
    $('searchModal').hidden = false;
    $('modalSearchInput').value = initialQ;
    $('modalSearchInput').focus();
    if (initialQ) runSearch(initialQ);
  }

  function closeSearchModal() {
    $('searchModal').hidden = true;
  }

  async function runSearch(q) {
    const query = String(q || '').trim();
    if (!query) {
      $('searchMeta').textContent = '輸入關鍵字即可毫秒級檢索全集 495 萬字正文。';
      $('searchResults').innerHTML = '';
      return;
    }
    $('searchMeta').textContent = `正在搜尋「${query}」…`;
    const vol = $('modalSearchVol').value;
    try {
      const url = `/api/buffett/search?q=${encodeURIComponent(query)}&vol=${encodeURIComponent(vol)}&limit=60`;
      const res = await fetch(url).then((r) => r.json());
      if (!res.ok) throw new Error(res.error || '搜尋失敗');
      $('searchMeta').textContent = `「${res.query}」命中 ${res.total_matches} 次（橫跨 ${res.total_chapters_hit} 章 · 耗時 ${res.elapsed_ms} ms）`;
      if (!res.results.length) {
        $('searchResults').innerHTML = '<div class="bl-loading">搵唔到相符段落，試吓換個簡短關鍵詞。</div>';
        return;
      }
      $('searchResults').innerHTML = res.results.map((r) => `
        <button type="button" class="bl-sr-item" data-jump-ch="${r.ch_id}" data-jump-blk="${r.block_idx}" data-jump-term="${esc(r.snippet_match)}">
          <div class="bl-sr-head">
            <strong>${esc(r.title)}</strong>
            <span>VOL.${String(r.vol_num).padStart(2, '0')} · ${r.match_count_in_ch} 處</span>
          </div>
          <div class="bl-sr-snip">${esc(r.snippet_before)}<mark class="bl-mark">${esc(r.snippet_match)}</mark>${esc(r.snippet_after)}</div>
        </button>
      `).join('');
    } catch (e) {
      $('searchMeta').textContent = `搜尋失敗：${e.message}`;
    }
  }

  function renderNotesDrawer() {
    document.querySelectorAll('[data-ntab]').forEach((b) => b.classList.toggle('active', b.dataset.ntab === activeNotesTab));
    const host = $('notesBody');
    if (activeNotesTab === 'quotes') {
      if (!quotes.length) {
        host.innerHTML = '<div class="bl-loading">暫未摘錄金句。閱讀時懸停或點擊段落旁「摘錄金句」即可收藏！</div>';
        return;
      }
      host.innerHTML = quotes.map((q, idx) => `
        <div class="bl-note-card">
          <p>「${esc(q.text)}」</p>
          <div class="bl-note-foot">
            <span>VOL.${String(q.vol_num).padStart(2, '0')} · ${esc(q.ch_title.slice(0, 18))}</span>
            <div style="display:flex;gap:6px">
              <button type="button" class="bl-btn bl-btn-ghost" style="height:24px;padding:0 7px;font-size:11px" data-open-quote="${idx}">定位</button>
              <button type="button" class="bl-btn bl-btn-ghost" style="height:24px;padding:0 7px;font-size:11px" data-del-quote="${idx}">刪除</button>
            </div>
          </div>
        </div>
      `).join('');
    } else {
      if (!bookmarks.length) {
        host.innerHTML = '<div class="bl-loading">暫未收藏章節書籤。</div>';
        return;
      }
      host.innerHTML = bookmarks.map((b, idx) => `
        <div class="bl-note-card">
          <p style="font-weight:600">${esc(b.title)}</p>
          <div class="bl-note-foot">
            <span>VOL.${String(b.vol_num).padStart(2, '0')} · ${esc(b.vol_title)}</span>
            <div style="display:flex;gap:6px">
              <button type="button" class="bl-btn bl-btn-ghost" style="height:24px;padding:0 7px;font-size:11px" data-open-ch="${b.ch_id}">閱讀</button>
              <button type="button" class="bl-btn bl-btn-ghost" style="height:24px;padding:0 7px;font-size:11px" data-del-bm="${idx}">移除</button>
            </div>
          </div>
        </div>
      `).join('');
    }
  }

  function bindEvents() {
    $('btnBackShelf').addEventListener('click', showShelf);

    $('btnToggleToc').addEventListener('click', () => {
      const rv = $('readerView');
      if (window.innerWidth <= 860) rv.classList.toggle('mob-toc-open');
      else rv.classList.toggle('toc-collapsed');
    });
    $('mobOpenToc').addEventListener('click', () => {
      $('readerView').classList.toggle('mob-toc-open');
    });
    $('btnCloseToc').addEventListener('click', () => {
      $('readerView').classList.remove('mob-toc-open');
      if (window.innerWidth > 860) $('readerView').classList.add('toc-collapsed');
    });
    $('tocBackdrop').addEventListener('click', () => $('readerView').classList.remove('mob-toc-open'));
    $('tocFilterInput').addEventListener('input', (e) => renderToc(e.target.value));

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
    document.querySelectorAll('[data-set-paper]').forEach((b) => b.addEventListener('click', () => { prefs.paper = b.dataset.setPaper; applyPrefs(); }));
    document.querySelectorAll('[data-set-font]').forEach((b) => b.addEventListener('click', () => { prefs.font = b.dataset.setFont; applyPrefs(); }));
    document.querySelectorAll('[data-set-size]').forEach((b) => b.addEventListener('click', () => { prefs.size = b.dataset.setSize; applyPrefs(); }));
    document.querySelectorAll('[data-set-leading]').forEach((b) => b.addEventListener('click', () => { prefs.leading = b.dataset.setLeading; applyPrefs(); }));

    // Search
    $('shelfSearchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      openSearchModal($('shelfSearchInput').value.trim());
    });
    $('shelfQuickTags').addEventListener('click', (e) => {
      const b = e.target.closest('[data-quick-q]');
      if (b) openSearchModal(b.dataset.quickQ);
    });
    $('btnOpenSearch').addEventListener('click', () => openSearchModal(''));
    $('btnCloseSearch').addEventListener('click', closeSearchModal);
    $('searchModal').addEventListener('click', (e) => {
      if (e.target === $('searchModal')) closeSearchModal();
    });
    $('modalSearchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      runSearch($('modalSearchInput').value);
    });
    $('modalSearchInput').addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => runSearch(e.target.value), 240);
    });
    $('modalSearchVol').addEventListener('change', () => runSearch($('modalSearchInput').value));

    // Bookmark chapter
    $('btnBookmarkCh').addEventListener('click', () => {
      if (!currentChapter) return;
      const idx = bookmarks.findIndex((b) => b.ch_id === currentChapter.id);
      if (idx >= 0) {
        bookmarks.splice(idx, 1);
        toast('已取消章節書籤');
      } else {
        bookmarks.unshift({
          ch_id: currentChapter.id,
          title: currentChapter.title,
          vol_num: currentChapter.vol_num,
          vol_title: currentChapter.vol_title,
          ts: Date.now(),
        });
        toast('已收藏本章至書籤');
      }
      saveJson(LS_BOOKMARKS, bookmarks);
      updateBookmarkBtn();
      updateNotesBadge();
    });

    // Notes drawer
    $('btnOpenNotes').addEventListener('click', () => {
      renderNotesDrawer();
      $('notesBackdrop').hidden = false;
      $('notesDrawer').classList.add('open');
    });
    const closeNotes = () => {
      $('notesBackdrop').hidden = true;
      $('notesDrawer').classList.remove('open');
    };
    $('btnCloseNotes').addEventListener('click', closeNotes);
    $('notesBackdrop').addEventListener('click', closeNotes);
    document.querySelectorAll('[data-ntab]').forEach((b) => b.addEventListener('click', () => {
      activeNotesTab = b.dataset.ntab;
      renderNotesDrawer();
    }));
    $('btnExportNotes').addEventListener('click', () => {
      const lines = ['# 我的巴菲特全集學習筆記', ''];
      if (quotes.length) {
        lines.push('## 金句摘錄');
        quotes.forEach((q) => {
          lines.push(`> ${q.text}\n> —— VOL.${String(q.vol_num).padStart(2, '0')}《${q.ch_title}》\n`);
        });
      }
      if (bookmarks.length) {
        lines.push('## 收藏章節書籤');
        bookmarks.forEach((b) => lines.push(`- VOL.${String(b.vol_num).padStart(2, '0')} ${b.title}`));
      }
      const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'buffett-reading-notes.md';
      a.click();
      toast('已匯出 Markdown 筆記');
    });

    // Delegated clicks
    document.addEventListener('click', (e) => {
      const tog = e.target.closest('[data-toggle-vol-chs]');
      if (tog) {
        const el = $(`vchs-${tog.dataset.toggleVolChs}`);
        if (el) el.hidden = !el.hidden;
        return;
      }
      const openCh = e.target.closest('[data-open-ch]');
      if (openCh) {
        closeNotes();
        openChapter(openCh.dataset.openCh);
        return;
      }
      const sr = e.target.closest('[data-jump-ch]');
      if (sr) {
        closeSearchModal();
        openChapter(sr.dataset.jumpCh, {
          blockIdx: Number(sr.dataset.jumpBlk),
          highlightTerm: sr.dataset.jumpTerm,
        });
        return;
      }
      const clip = e.target.closest('[data-clip-idx]');
      if (clip && currentChapter) {
        const bidx = Number(clip.dataset.clipIdx);
        const blk = currentChapter.blocks[bidx];
        if (!blk) return;
        const txt = blk.type === 'qa' ? `${blk.speaker}：${blk.text}` : blk.text;
        quotes.unshift({
          ch_id: currentChapter.id,
          vol_num: currentChapter.vol_num,
          ch_title: currentChapter.title,
          block_idx: bidx,
          text: txt.slice(0, 420),
          ts: Date.now(),
        });
        saveJson(LS_QUOTES, quotes);
        updateNotesBadge();
        toast('已摘錄至我的巴菲特金句本');
        return;
      }
      const oq = e.target.closest('[data-open-quote]');
      if (oq) {
        const q = quotes[Number(oq.dataset.openQuote)];
        if (q) {
          closeNotes();
          openChapter(q.ch_id, { blockIdx: q.block_idx });
        }
        return;
      }
      const dq = e.target.closest('[data-del-quote]');
      if (dq) {
        quotes.splice(Number(dq.dataset.delQuote), 1);
        saveJson(LS_QUOTES, quotes);
        updateNotesBadge();
        renderNotesDrawer();
        return;
      }
      const dbm = e.target.closest('[data-del-bm]');
      if (dbm) {
        bookmarks.splice(Number(dbm.dataset.delBm), 1);
        saveJson(LS_BOOKMARKS, bookmarks);
        updateNotesBadge();
        updateBookmarkBtn();
        renderNotesDrawer();
      }
    });

    // Scroll progress & auto-save
    let scrollTick = false;
    window.addEventListener('scroll', () => {
      if (scrollTick) return;
      scrollTick = true;
      requestAnimationFrame(() => {
        scrollTick = false;
        const maxS = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const ratio = Math.min(1, Math.max(0, window.scrollY / maxS));
        if (currentChapter) {
          $('readProgressBar').style.width = `${(ratio * 100).toFixed(1)}%`;
          saveJson(LS_PROGRESS, { ch_id: currentChapter.id, ratio, ts: Date.now() });
          if (ratio > 0.9 && !readSet.has(currentChapter.id)) {
            readSet.add(currentChapter.id);
            saveJson(LS_READ_SET, Array.from(readSet));
          }
        }
        $('btnScrollTop').hidden = window.scrollY < 480;
      });
    }, { passive: true });
    $('btnScrollTop').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeSearchModal();
        closeNotes();
        $('typePopover').hidden = true;
      }
      if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
      if (e.key === '/') {
        e.preventDefault();
        openSearchModal('');
      } else if (currentChapter && e.key === 'ArrowLeft' && currentChapter.prev_id) {
        openChapter(currentChapter.prev_id);
      } else if (currentChapter && e.key === 'ArrowRight' && currentChapter.next_id) {
        openChapter(currentChapter.next_id);
      }
    });
  }

  async function init() {
    applyPrefs();
    updateNotesBadge();
    bindEvents();

    const res = await fetch('/data/buffett/manifest.json');
    manifest = await res.json();
    for (const v of manifest.volumes) {
      for (const c of v.chapters) {
        chapterMap.set(c.id, { ...c, vol_num: v.num, vol_title: v.title });
      }
    }
    $('modalSearchVol').innerHTML = `<option value="">全部十卷</option>` + manifest.volumes.map(
      (v) => `<option value="${v.id}">VOL.${String(v.num).padStart(2, '0')} ${esc(v.title)}</option>`,
    ).join('');

    renderShelf();
    renderToc();

    const params = new URLSearchParams(window.location.search);
    if (params.get('ch') && chapterMap.has(params.get('ch'))) {
      openChapter(params.get('ch'), {
        blockIdx: params.get('block') ? Number(params.get('block')) : null,
      });
    }
  }

  init().catch((err) => {
    $('volumeGrid').innerHTML = `<div class="bl-loading">書庫載入失敗：${esc(err.message)}</div>`;
  });
})();
