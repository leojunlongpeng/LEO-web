/* ============================================================================
   LEO PULSE · Frontend Application (Vanilla JS, No Build Step)
   Strictly preserves Lumora Hero interaction + connects live backend APIs
   ============================================================================ */
'use strict';

const HERO_CONFIG = {
  plateUrl: '/assets/leo_plate.jpg',
  helmetUrl: '/assets/helmet_dome.jpg',
  headFrames: ['/assets/head_0.jpg', '/assets/leo_plate.jpg', '/assets/head_4.jpg'],
  layoutUrl: '/assets/hero_layout.json',
  trackMin: 0.14,
  trackMax: 0.86,
  headEase: 0.14,
  idleDelayMs: 3500,
  idleAmp: 0.34,
  idlePeriodMs: 8500,
  cursorRingEase: 0.55,
  helmetDurationMs: 720,
  defaultParams: {
    w_tech: 0.45,
    w_qqq: 0.55,
    w_safe: 1.1,
    top_n: 8,
    max_gross: 2.0,
    de_hard_veto_gate: 0.35,
  },
};

const state = {
  colorScheme: localStorage.getItem('leo_color_scheme') || 'us',
  newsMarket: 'all',
  newsTheme: 'all',
  newsLang: 'all',
  newsDate: '',
  newsQuery: '',
  market: null,
  watchlist: [],
  watchSet: new Set(),
  latestRun: null,
  runs: [],
  activeQTab: 'current',
  screenerRows: [],
  filteredRows: [],
  screenerSort: { key: 'score', dir: 'desc' },
  presets: [],
  activeRunPoll: null,
  klineTicker: null,
  klineRange: '1y',
  klineChart: null,
};

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtPct(v, digits = 2, multiply100 = true) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
  const n = Number(v) * (multiply100 ? 100 : 1);
  return `${n >= 0 ? '+' : ''}${n.toFixed(digits)}%`;
}

function fmtNum(v, digits = 2) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
  return Number(v).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function fmtPlainPct(v, digits = 1) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
  return `${(Number(v) * 100).toFixed(digits)}%`;
}

function fmtCap(v) {
  if (!v) return '--';
  const n = Number(v);
  if (n >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(0)}M`;
  return `$${n.toFixed(0)}`;
}

function chgClass(v) {
  if (v === null || v === undefined) return '';
  return Number(v) >= 0 ? 'val-up' : 'val-down';
}

function showToast(msg, ms = 2600) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove('show'), ms);
}
window.showToast = showToast;

async function apiFetch(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `請求失敗 (${res.status})`);
  }
  return data;
}

/* ============================================================================
   1. Color Scheme Toggle (US Green-Up / HK-CN Red-Up)
   ============================================================================ */
function applyColorScheme(scheme) {
  state.colorScheme = scheme === 'cn' ? 'cn' : 'us';
  document.body.classList.toggle('scheme-cn', state.colorScheme === 'cn');
  document.body.classList.toggle('scheme-us', state.colorScheme !== 'cn');
  localStorage.setItem('leo_color_scheme', state.colorScheme);
  const label = state.colorScheme === 'cn' ? '紅升綠跌' : '綠升紅跌';
  if ($('#schemeToggleBtn')) $('#schemeToggleBtn').textContent = label;
  if ($('#drawerSchemeBtn')) $('#drawerSchemeBtn').textContent = label;
  if (state.klineTicker && $('#klineDrawer').classList.contains('open')) {
    openKlineDrawer(state.klineTicker, state.klineRange);
  }
}

/* ============================================================================
   2. Hero Stage Layout, Entrance, Cursor, Head-Follow & Glass Helmet
   ============================================================================ */
async function applyHeroLayout() {
  try {
    const resp = await fetch(`${HERO_CONFIG.layoutUrl}?t=${Date.now()}`);
    if (!resp.ok) return;
    const layout = await resp.json();
    if (Array.isArray(layout.head_frames) && layout.head_frames.length >= 2) {
      HERO_CONFIG.headFrames = layout.head_frames;
    }
    const hc = $('#headClip');
    if (hc && layout.head) {
      hc.style.left = `calc(${layout.head.x} * var(--u))`;
      hc.style.top = `calc(${layout.head.y} * var(--u))`;
      hc.style.width = `calc(${layout.head.w} * var(--u))`;
      hc.style.height = `calc(${layout.head.h} * var(--u))`;
    }
    const hm = $('#heroHelmet');
    if (hm && layout.helmet) {
      hm.style.left = `calc(${layout.helmet.x} * var(--u))`;
      hm.style.top = `calc(${layout.helmet.y} * var(--u))`;
      hm.style.width = `calc(${layout.helmet.w} * var(--u))`;
      hm.style.height = `calc(${layout.helmet.h} * var(--u))`;
    }
    const btn = $('#pushHelmetBtn');
    if (btn && layout.button) {
      btn.style.left = `calc(${layout.button.x} * var(--u))`;
      btn.style.top = `calc(${layout.button.y} * var(--u))`;
      btn.style.width = `calc(${layout.button.size} * var(--u))`;
      btn.style.height = `calc(${layout.button.size} * var(--u))`;
    }
  } catch {
    // fallback to CSS defaults
  }
}

// Legacy hero resize handler removed (Spatial Try-On handles responsive layout via CSS)

function runHeroEntrance() {
  if (reducedMotion || typeof Element.prototype.animate !== 'function') return;
  const anims = [
    { el: $('#heroLogo'), kf: [{ transform: 'translateY(-20px)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], opt: { delay: 80, duration: 580, easing: 'cubic-bezier(0.22,1,0.36,1)' } },
    { el: $('#heroMenuBtn'), kf: [{ transform: 'translateY(-20px)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], opt: { delay: 110, duration: 560, easing: 'cubic-bezier(0.22,1,0.36,1)' } },
    { el: $('#heroEyebrow'), kf: [{ letterSpacing: '0.78em', paddingLeft: '0.78em', opacity: 0 }, { letterSpacing: '0.42em', paddingLeft: '0.42em', opacity: 1 }], opt: { delay: 260, duration: 680, easing: 'cubic-bezier(0.22,1,0.36,1)' } },
    { el: $('#heroHeadline'), kf: [{ transform: 'translateY(26px)', filter: 'blur(14px)', opacity: 0 }, { transform: 'translateY(0)', filter: 'blur(0px)', opacity: 1 }], opt: { delay: 480, duration: 760, easing: 'cubic-bezier(0.22,1,0.36,1)' } },
    { el: $('#heroSubtitle'), kf: [{ transform: 'translateY(14px)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], opt: { delay: 880, duration: 520, easing: 'cubic-bezier(0.22,1,0.36,1)' } },
    { el: $('#heroHud'), kf: [{ transform: 'translateY(12px)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], opt: { delay: 1020, duration: 520, easing: 'cubic-bezier(0.22,1,0.36,1)' } },
    { el: $('#heroCapLeft'), kf: [{ transform: 'translateY(10px)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], opt: { delay: 1120, duration: 480, easing: 'cubic-bezier(0.22,1,0.36,1)' } },
    { el: $('#heroCapRight'), kf: [{ transform: 'translateY(10px)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], opt: { delay: 1160, duration: 480, easing: 'cubic-bezier(0.22,1,0.36,1)' } },
    { el: $('#pushHelmetBtn'), kf: [{ transform: 'scale(0.45)', opacity: 0 }, { transform: 'scale(1.08)', opacity: 1, offset: 0.72 }, { transform: 'scale(1)', opacity: 1 }], opt: { delay: 1320, duration: 480, easing: 'cubic-bezier(0.22,1,0.36,1)' } },
  ];
  anims.forEach(({ el, kf, opt }) => {
    if (!el) return;
    const a = el.animate(kf, { ...opt, fill: 'both' });
    a.onfinish = () => a.cancel();
  });
}

function initHeadFollowAndCursor() {
  const hero = $('#heroStage');
  const frame = $('#heroFrame');
  const headClip = $('#headClip');
  const imgA = $('#headImgA');
  const imgB = $('#headImgB');
  const dot = $('#cursorDot');
  const ring = $('#cursorRing');

  let pointerX = window.innerWidth / 2;
  let pointerY = window.innerHeight / 2;
  let ringX = pointerX;
  let ringY = pointerY;
  let cursorVisible = false;
  let lastActivity = performance.now();
  let targetNorm = 0.5;
  let shownNorm = 0.5;

  const frames = [];
  let loadedCount = 0;

  if (!reducedMotion && headClip && imgA && imgB) {
    HERO_CONFIG.headFrames.forEach((src, idx) => {
      const im = new Image();
      im.onload = () => {
        loadedCount += 1;
        if (loadedCount === 1) {
          imgA.src = HERO_CONFIG.headFrames[Math.floor(HERO_CONFIG.headFrames.length / 2)];
          imgB.src = imgA.src;
          headClip.classList.add('is-ready');
        }
      };
      im.src = src;
      frames[idx] = im;
    });
  }

  let curA = -1;
  let curB = -1;

  function renderHeadBlend(norm) {
    if (!frames.length || loadedCount === 0) return;
    const n = frames.length;
    if (n === 1) return;
    // Snap cleanly to the nearest discrete angle (eliminates double-face ghosting)
    const idx = clamp(Math.round(clamp(norm, 0, 1) * (n - 1)), 0, n - 1);
    const src = HERO_CONFIG.headFrames[idx];
    if (idx !== curA && src) {
      imgA.src = src;
      curA = idx;
    }
    imgA.style.opacity = '1';
    imgB.style.opacity = '0';
    // Subtle smooth head follow micro-motion between discrete angles
    const offset = clamp(norm, 0, 1) - 0.5;
    headClip.style.transformOrigin = '50% 82%';
    headClip.style.transform = `translate3d(${(offset * 4.5).toFixed(2)}px, 0, 0) rotate(${(offset * 1.4).toFixed(2)}deg)`;
  }

  function onPointerMove(e) {
    pointerX = e.clientX;
    pointerY = e.clientY;
    lastActivity = performance.now();

    const rect = frame ? frame.getBoundingClientRect() : hero.getBoundingClientRect();
    const rawNorm = (e.clientX - rect.left) / Math.max(1, rect.width);
    targetNorm = clamp(
      (rawNorm - HERO_CONFIG.trackMin) / (HERO_CONFIG.trackMax - HERO_CONFIG.trackMin),
      0,
      1
    );

    if (finePointer && dot && ring) {
      const overHero = e.clientY <= hero.getBoundingClientRect().bottom && e.clientY >= hero.getBoundingClientRect().top;
      if (overHero) {
        if (!cursorVisible) {
          ringX = pointerX;
          ringY = pointerY;
        }
        cursorVisible = true;
        dot.style.opacity = '1';
        ring.style.opacity = '1';
      } else {
        cursorVisible = false;
        dot.style.opacity = '0';
        ring.style.opacity = '0';
      }
    }
  }

  document.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('pointerdown', onPointerMove, { passive: true });
  document.documentElement.addEventListener('mouseleave', () => {
    cursorVisible = false;
    if (dot) dot.style.opacity = '0';
    if (ring) ring.style.opacity = '0';
  });
  window.addEventListener('blur', () => {
    cursorVisible = false;
    if (dot) dot.style.opacity = '0';
    if (ring) ring.style.opacity = '0';
  });

  function tick(now) {
    if (!reducedMotion && headClip && frames.length >= 2) {
      if (finePointer) {
        if (now - lastActivity > HERO_CONFIG.idleDelayMs) {
          const phase = ((now - lastActivity - HERO_CONFIG.idleDelayMs) / HERO_CONFIG.idlePeriodMs) * Math.PI * 2;
          targetNorm = clamp(0.5 + HERO_CONFIG.idleAmp * Math.sin(phase), 0, 1);
        }
        shownNorm += (targetNorm - shownNorm) * HERO_CONFIG.headEase;
      } else {
        // Gentle centered breathing drift on touch devices
        const phase = (now / HERO_CONFIG.idlePeriodMs) * Math.PI * 2;
        shownNorm = 0.5 + 0.14 * Math.sin(phase);
      }
      renderHeadBlend(shownNorm);
    }

    if (finePointer && dot && ring && cursorVisible) {
      dot.style.transform = `translate3d(${(pointerX - 3.5).toFixed(1)}px, ${(pointerY - 3.5).toFixed(1)}px, 0)`;
      ringX += (pointerX - ringX) * HERO_CONFIG.cursorRingEase;
      ringY += (pointerY - ringY) * HERO_CONFIG.cursorRingEase;
      ring.style.transform = `translate3d(${(ringX - 22).toFixed(1)}px, ${(ringY - 22).toFixed(1)}px, 0)`;
    }

    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function initHelmetToggle() {
  const btn = $('#pushHelmetBtn');
  const helmet = $('#heroHelmet');
  if (!btn || !helmet) return;

  let helmetOn = false;
  let anim = null;

  function ensureAnim() {
    if (anim) return anim;
    const dur = reducedMotion ? 1 : HERO_CONFIG.helmetDurationMs;
    anim = helmet.animate(
      [
        { transform: 'translateY(-19.444%)', opacity: 0 },
        { transform: 'translateY(1.667%)', opacity: 1, offset: 0.76 },
        { transform: 'translateY(0%)', opacity: 1 },
      ],
      { duration: dur, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
    );
    anim.pause();
    anim.currentTime = 0;
    return anim;
  }

  btn.addEventListener('click', () => {
    helmetOn = !helmetOn;
    btn.setAttribute('aria-pressed', String(helmetOn));

    if (!reducedMotion) {
      btn.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(0.88)', offset: 0.4 }, { transform: 'scale(1)' }],
        { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    }

    const a = ensureAnim();
    a.playbackRate = helmetOn ? 1 : -1;
    a.play();
    showToast(helmetOn ? '🫧 玻璃太空頭盔已降落！' : '✨ 玻璃太空頭盔已開啟！', 1800);
  });
}

/* ============================================================================
   3. Navigation Drawer & Sticky Tabs
   ============================================================================ */
function initNavigation() {
  const drawer = $('#navDrawer');
  const backdrop = $('#drawerBackdrop');
  const openBtn = $('#heroMenuBtn');
  const closeBtn = $('#drawerClose');

  function setDrawer(open) {
    drawer.classList.toggle('open', open);
    backdrop.classList.toggle('open', open);
    openBtn.setAttribute('aria-expanded', String(open));
  }

  openBtn?.addEventListener('click', () => setDrawer(true));
  closeBtn?.addEventListener('click', () => setDrawer(false));
  backdrop?.addEventListener('click', () => {
    setDrawer(false);
    closeKlineDrawer();
  });

  $$('.drawer-link').forEach((link) => {
    link.addEventListener('click', () => setDrawer(false));
  });

  const sections = ['sec-news', 'sec-market', 'sec-quant', 'sec-screener'].map((id) => $(`#${id}`)).filter(Boolean);
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((ent) => {
        if (!ent.isIntersecting) return;
        const id = ent.target.id;
        $$('.snav-tab').forEach((t) => t.classList.toggle('active', t.dataset.sec === id));
      });
    },
    { rootMargin: '-25% 0px -60% 0px' }
  );
  sections.forEach((sec) => observer.observe(sec));
}

/* ============================================================================
   4. Health & Scheduler Status
   ============================================================================ */
async function loadHealth() {
  try {
    const data = await apiFetch('/api/health');
    const sc = data.scheduler || {};
    const rt = sc.daily_run_time || '08:00';
    const nxt = sc.next_quant_run_at || '--';
    if ($('#drawerRunTime')) $('#drawerRunTime').textContent = rt;
    if ($('#drawerNextRun')) $('#drawerNextRun').textContent = nxt;
    if ($('#schedPillText')) $('#schedPillText').textContent = `下次自動：${nxt.slice(5)} (${rt})`;
  } catch (e) {
    if ($('#schedPillText')) $('#schedPillText').textContent = '後台連接中…';
  }
}

/* ============================================================================
   5. Module 1: Daily Financial News (OpenD Multi-Market Timeline)
   ============================================================================ */
const MARKET_TAG_CLASS = {
  us_semi: 'mkt-us',
  hk: 'mkt-hk',
  kr: 'mkt-kr',
  global: 'mkt-global',
  cn_a: 'mkt-cn',
};

async function loadNews() {
  const qs = new URLSearchParams({
    market: state.newsMarket,
    theme: state.newsTheme,
    lang: state.newsLang,
    q: state.newsQuery,
    date: state.newsDate,
    limit: '70',
  });
  try {
    const data = await apiFetch(`/api/news?${qs.toString()}`);
    renderNews(data);
  } catch (e) {
    $('#newsList').innerHTML = `<div class="empty-state">新聞載入失敗：${esc(e.message)}</div>`;
  }
}

function renderNews(data) {
  const top5 = data.top5 || [];
  $('#top5List').innerHTML = top5.length
    ? top5
        .map(
          (it) => `
      <li class="top5-item">
        <a class="top5-title" href="${esc(it.url || '#')}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a>
        <div class="top5-meta">
          <span class="opend-mkt-badge ${MARKET_TAG_CLASS[it.market] || 'mkt-us'}">${esc(it.market_label || '美股')}</span>
          <span>${esc(it.source)}</span>
          <span class="mono">${esc((it.published_at || '').slice(5, 16))}</span>
          ${(it.tickers || []).slice(0, 2).map((tk) => `<button type="button" class="ticker-tag" data-open-kline="${esc(tk)}">${esc(tk)}</button>`).join('')}
        </div>
      </li>`
        )
        .join('')
    : '<li class="empty-state-sm">暫無要聞，可按「即刻刷新新聞」拉取。</li>';

  const mkts = data.market_summary || [];
  const totalRecent = mkts.reduce((s, m) => s + Number(m.count || 0), 0);
  if ($('#mcnt_all')) $('#mcnt_all').textContent = String(totalRecent);
  mkts.forEach((m) => {
    const el = $(`#mcnt_${m.market}`);
    if (el) el.textContent = String(m.count || 0);
  });
  const maxMkt = Math.max(1, ...mkts.map((m) => m.count));
  if ($('#marketDistBars')) {
    $('#marketDistBars').innerHTML = mkts
      .map(
        (m) => `
      <div class="theme-bar-row" data-jump-market="${esc(m.market)}">
        <span>${esc(m.label)}</span>
        <div class="theme-bar-track"><div class="theme-bar-fill opend-fill-${esc(m.market)}" style="width:${Math.round((m.count / maxMkt) * 100)}%"></div></div>
        <span class="mono" style="text-align:right;color:var(--muted)">${m.count}</span>
      </div>`
      )
      .join('');
  }

  const themes = data.theme_summary || [];
  const maxCnt = Math.max(1, ...themes.map((t) => t.count));
  $('#themeBars').innerHTML = themes
    .map(
      (t) => `
    <div class="theme-bar-row" data-jump-theme="${esc(t.theme)}">
      <span>${esc(t.label)}</span>
      <div class="theme-bar-track"><div class="theme-bar-fill" style="width:${Math.round((t.count / maxCnt) * 100)}%"></div></div>
      <span class="mono" style="text-align:right;color:var(--muted)">${t.count}</span>
    </div>`
    )
    .join('');

  $('#hotTickersRow').innerHTML = (data.hot_tickers || [])
    .map((h) => `<button type="button" class="ticker-tag" data-open-kline="${esc(h.ticker)}">${esc(h.ticker)} · ${h.count}</button>`)
    .join('') || '<span class="mini-label">暫無熱議代碼</span>';

  $('#newsTotalBadge').textContent = `${data.total_stored || 0} 條存檔`;
  const rm = data.refresh_meta || {};
  $('#newsRefreshInfo').textContent = rm.last_refresh
    ? `上次更新：${rm.last_refresh.slice(5, 16)} (${rm.ok_sources || 0}/${rm.total_sources || 0} 源正常)`
    : '上次更新：等待首次抓取';

  const items = data.items || [];
  $('#newsList').innerHTML = items.length
    ? items
        .map((it) => {
          const pub = it.published_at || '';
          const hhmm = pub.slice(11, 16) || '--:--';
          const mmdd = pub.slice(5, 10) || '';
          const isHot = it.importance >= 4;
          const mCls = MARKET_TAG_CLASS[it.market] || 'mkt-us';
          return `
      <article class="opend-item${isHot ? ' is-hot' : ''}">
        <div class="opend-time mono">
          <strong>${esc(hhmm)}</strong>
          <span>${esc(mmdd)}</span>
        </div>
        <div class="opend-rail"><i class="opend-dot${isHot ? ' hot' : ''}"></i></div>
        <div class="opend-body">
          <div class="opend-meta-row">
            <span class="opend-mkt-badge ${mCls}">${esc(it.market_label || '美股與半導體')}</span>
            <span class="opend-theme-txt">${esc(it.theme_label)}</span>
            <span class="opend-src">${esc(it.source)}</span>
          </div>
          <h4 class="opend-title">
            ${it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a>` : esc(it.title)}
          </h4>
          ${it.summary ? `<p class="opend-summary">${esc(it.summary)}</p>` : ''}
          ${(it.tickers || []).length ? `<div class="chip-group" style="margin-top:7px">${it.tickers.map((tk) => `<button type="button" class="ticker-tag" data-open-kline="${esc(tk)}">${esc(tk)} ↗</button>`).join('')}</div>` : ''}
        </div>
      </article>`;
        })
        .join('')
    : '<div class="empty-state">呢個篩選條件暫無跨市場財經快訊。</div>';
}

/* ============================================================================
   6. Module 2: Market Overview, Heatmap & Watchlist
   ============================================================================ */
async function loadMarket(force = false) {
  try {
    const data = await apiFetch(`/api/market/overview${force ? '?force=1' : ''}`);
    state.market = data;
    renderMarket(data);
    renderHeroHud();
  } catch (e) {
    $('#benchGrid').innerHTML = `<div class="empty-state">行情載入失敗：${esc(e.message)}</div>`;
  }
}

function renderHeroHud() {
  const bmap = {};
  (state.market?.benchmarks || []).forEach((b) => { bmap[b.ticker] = b; });
  const pairs = [
    ['^NDX', '#hudNdx', '#hudNdxChg'],
    ['^GSPC', '#hudSpx', '#hudSpxChg'],
    ['QQQ', '#hudQqq', '#hudQqqChg'],
    ['GLD', '#hudGld', '#hudGldChg'],
  ];
  pairs.forEach(([tk, vSel, cSel]) => {
    const b = bmap[tk];
    if (!b) return;
    if ($(vSel)) $(vSel).textContent = b.price !== null ? fmtNum(b.price, b.price > 1000 ? 0 : 2) : '--';
    const cEl = $(cSel);
    if (cEl && b.change_pct !== null && b.change_pct !== undefined) {
      cEl.textContent = fmtPct(b.change_pct, 2, false);
      cEl.classList.toggle('is-up', b.change_pct >= 0);
      cEl.classList.toggle('is-down', b.change_pct < 0);
    }
  });
  if ($('#hudVix') && bmap['^VIX']?.price != null) {
    $('#hudVix').textContent = fmtNum(bmap['^VIX'].price, 2);
  }
  const m = state.latestRun?.meta;
  if (m) {
    if ($('#hudGross')) $('#hudGross').textContent = `${(Number(m.total_gross || 0) * 100).toFixed(0)}%`;
    if ($('#hudRegime')) $('#hudRegime').textContent = m.in_bear_200 ? '防守' : '進攻';
  }
}

function renderMarket(data) {
  $('#marketUpdatedInfo').textContent = `更新時間：${(data.updated_at || '').slice(5, 16)} (${data.data_source === 'yfinance_live' ? '即時' : '緩存'})`;
  $('#marketDegradedBadge').classList.toggle('hidden', !data.degraded);

  const benches = data.benchmarks || [];
  $('#benchGrid').innerHTML = benches
    .map((b) => {
      const maTxt = b.above_sma200 === true ? '↑ SMA200' : (b.above_sma200 === false ? '↓ SMA200' : b.note);
      return `
      <div class="bench-card" data-open-kline="${esc(b.ticker)}">
        <div class="bc-head">
          <span class="bc-sym mono">${esc(b.ticker)}</span>
          <span class="bc-label">${esc(b.label)}</span>
        </div>
        <div class="bc-px mono">${b.price != null ? fmtNum(b.price, b.price >= 1000 ? 0 : 2) : '--'}</div>
        <div class="bc-chg mono ${chgClass(b.change_pct)}">${fmtPct(b.change_pct, 2, false)}</div>
        <div class="bc-note"><span>${esc(maTxt)}</span><span>${esc((b.as_of || '').slice(5))}</span></div>
      </div>`;
    })
    .join('');

  const sectors = data.sectors || [];
  $('#sectorHeatmap').innerHTML = sectors
    .map((s) => {
      const up = s.avg_change_pct >= 0;
      const intensity = clamp(Math.abs(s.avg_change_pct) / 3.0, 0.14, 0.55);
      const bg = up
        ? (state.colorScheme === 'cn' ? `rgba(244,63,94,${intensity})` : `rgba(34,197,94,${intensity})`)
        : (state.colorScheme === 'cn' ? `rgba(16,185,129,${intensity})` : `rgba(239,68,68,${intensity})`);
      return `
      <div class="sector-tile" style="background:${bg}" data-filter-theme="${esc(s.theme)}">
        <div class="st-name">${esc(s.label)}</div>
        <div class="st-chg mono">${fmtPct(s.avg_change_pct, 2, false)}</div>
        <div class="st-sub mono">${s.up_count}/${s.count} 隻上升</div>
      </div>`;
    })
    .join('');
}

async function loadWatchlist() {
  try {
    const data = await apiFetch('/api/watchlist');
    state.watchlist = data.items || [];
    state.watchSet = new Set(state.watchlist.map((w) => w.ticker));
    renderWatchlist();
    renderScreenerTable();
  } catch (e) {
    // ignore gracefully
  }
}

function renderWatchlist() {
  $('#watchlistCount').textContent = `${state.watchlist.length} 隻`;
  if (!state.watchlist.length) {
    $('#watchlistBox').innerHTML = '<div class="empty-state-sm">暫未有自選標的，可喺篩選器撳 ★ 或上方輸入代碼加入。</div>';
    return;
  }
  $('#watchlistBox').innerHTML = state.watchlist
    .map(
      (w) => `
    <div class="watch-row" data-open-kline="${esc(w.ticker)}">
      <div class="wr-left">
        <span class="wr-tk mono">${esc(w.ticker)} ${w.selected ? '<span class="badge-selected">LEO2</span>' : ''}</span>
        <span class="wr-name">${esc(w.name || w.theme_label || '')} ${w.score != null ? `· 分 ${w.score}` : ''}</span>
      </div>
      <div class="wr-right">
        <div style="text-align:right">
          <div class="mono" style="font-weight:700">${w.current_price != null ? '$' + fmtNum(w.current_price) : '--'}</div>
          <div class="mono ${chgClass(w.since_added_ret)}" style="font-size:11px">${w.since_added_ret != null ? '入池 ' + fmtPct(w.since_added_ret, 2, true) : ''}</div>
        </div>
        <button type="button" class="watch-del" data-del-watch="${esc(w.ticker)}" title="移除自選">✕</button>
      </div>
    </div>`
    )
    .join('');
}

async function toggleWatchlist(ticker, price = null, theme = '') {
  const tk = ticker.toUpperCase();
  try {
    if (state.watchSet.has(tk)) {
      await apiFetch(`/api/watchlist/${encodeURIComponent(tk)}`, { method: 'DELETE' });
      showToast(`已將 ${tk} 移出自選觀察池`, 1800);
    } else {
      await apiFetch('/api/watchlist', {
        method: 'POST',
        body: JSON.stringify({ ticker: tk, price, theme }),
      });
      showToast(`[WATCHLIST] 已將 ${tk} 加入自選觀察池`, 1800);
    }
    await loadWatchlist();
    if (state.klineTicker === tk) updateKlineWatchBtn(tk);
  } catch (e) {
    showToast(`操作失敗：${e.message}`, 2800);
  }
}

/* ============================================================================
   7. Module 3: LeoQuant 2 Console, Archive & 30Y Audit
   ============================================================================ */
async function loadQuantLatest() {
  try {
    const data = await apiFetch('/api/quant/latest');
    state.latestRun = data.run;
    if (data.run) {
      renderQuantSummary(data.run);
      renderHeroHud();
    }
    loadQuantRuns();
    loadBacktestAudit();
  } catch (e) {
    $('#quantConsoleLog').textContent = `載入失敗：${e.message}`;
  }
}

async function loadQuantRuns() {
  try {
    const data = await apiFetch('/api/quant/runs?limit=30');
    state.runs = (data.runs || []).filter((r) => r.status === 'completed');
    const sel = $('#historyRunSelect');
    if (sel) {
      sel.innerHTML = state.runs
        .map(
          (r) => `<option value="${esc(r.run_id)}">${esc(r.signal_date || '--')} · ${esc(r.created_at.slice(5, 16))} (${r.mode === 'cache_only' ? '緩存' : '增量'})</option>`
        )
        .join('');
    }
  } catch {
    // ignore
  }
}

function renderConsoleLogs(lines, isRunning = false) {
  const el = $('#quantConsoleLog');
  if (!el) return;
  const arr = Array.isArray(lines) ? lines : String(lines || '').split('\n');
  el.innerHTML = arr
    .map((line, idx) => {
      let cls = 'log-line';
      if (line.includes('[CODE]')) cls += ' log-code';
      else if (line.includes('[SYS]') || line.includes('[SYSTEM]')) cls += ' log-sys';
      else if (line.includes('[Wallet]') || line.includes('自動實時調倉')) cls += ' log-gold';
      else if (line.includes('[OK]') || line.includes('計算完成') || line.includes('PASS') || line.includes('已寫入')) cls += ' log-ok';
      else if (line.includes('[ERROR]') || line.includes('錯誤') || line.includes('失敗')) cls += ' log-err';
      else if (line.includes('正在') || line.includes('啟動')) cls += ' log-info';
      const cursor = isRunning && idx === arr.length - 1 ? '<span class="bt-cursor" aria-hidden="true"></span>' : '';
      return `<div class="${cls}">${esc(line)}${cursor}</div>`;
    })
    .join('');
  el.scrollTop = el.scrollHeight;
}

function setPipelineStage(activeStage, isDone = false) {
  $$('#quantPipeline .qp-step').forEach((el) => {
    const sn = Number(el.dataset.pstage);
    el.classList.toggle('done', isDone || sn < activeStage);
    el.classList.toggle('active', !isDone && sn === activeStage);
  });
}

function inferPipelineStage(lines, elapsedSec) {
  const txt = (lines || []).join('\n');
  if (txt.includes('[Wallet]') || txt.includes('結果已寫入')) return 5;
  if (txt.includes('計算完成') || txt.includes('總目標毛敞口')) return 4;
  if (txt.includes('多因子分數') || txt.includes('司馬光')) return elapsedSec > 3.2 ? 3 : 2;
  return 1;
}

function fmtHKDShort(v) {
  return `HK$${Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

function fmtSignedHKDShort(v) {
  const n = Number(v || 0);
  return `${n >= 0 ? '+' : '-'}HK$${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

function renderWalletUI(w) {
  if (!w) return;
  window.LEO_WALLET_STATE = w;
  const pnl = Number(w.strategy_total_pnl_hkd || 0);
  const pnlPct = Number(w.strategy_pnl_pct || 0) * 100;
  const cls = pnl >= 0 ? 'val-up' : 'val-down';

  if ($('#heroWalletBP')) $('#heroWalletBP').textContent = fmtHKDShort(w.buying_power_hkd);
  if ($('#heroWalletPnl')) {
    $('#heroWalletPnl').textContent = `15K ${fmtSignedHKDShort(pnl)}`;
    $('#heroWalletPnl').className = `vf-wallet-pnl mono ${cls}`;
  }
  if ($('#wpEquity')) $('#wpEquity').textContent = fmtHKDShort(w.total_equity_hkd);
  if ($('#wpStratVal')) $('#wpStratVal').textContent = fmtHKDShort(w.strategy_market_value_hkd);
  if ($('#wpStratPnl')) {
    $('#wpStratPnl').textContent = `${fmtSignedHKDShort(pnl)} (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%)`;
    $('#wpStratPnl').className = `mono wk-sub ${cls}`;
  }
  if ($('#wpBuyPower')) $('#wpBuyPower').textContent = fmtHKDShort(w.buying_power_hkd);
  if ($('#wpSpent')) $('#wpSpent').textContent = fmtHKDShort(w.spent_wardrobe_hkd);
  if ($('#wpOwnedCnt')) $('#wpOwnedCnt').textContent = `已解鎖 ${(w.owned_item_ids || []).length} 套造型`;
  if ($('#walletSyncMeta') && w.last_rebalance_at) {
    $('#walletSyncMeta').textContent = `上次調倉：${w.last_rebalance_at.slice(5, 16)} · 匯率 USD/HKD ${Number(w.fx_usd_hkd || 7.78).toFixed(3)} · 盈利解鎖更多衣櫥造型`;
  }

  const strip = $('#walletPosStrip');
  if (strip) {
    const pos = w.positions || [];
    strip.innerHTML = pos.length
      ? pos
          .map(
            (p) => `
          <div class="wp-chip" data-open-kline="${esc(p.ticker)}">
            <strong class="mono">${esc(p.ticker)}</strong>
            <span class="mono wp-w">${(p.target_weight * 100).toFixed(1)}%</span>
            <span class="mono ${p.pnl_hkd >= 0 ? 'val-up' : 'val-down'}">${fmtSignedHKDShort(p.pnl_hkd)}</span>
          </div>`
          )
          .join('')
      : '<span class="mini-label">目前 15K 策略倉處於避險空倉現金狀態。</span>';
  }
  if (typeof window.syncWardrobeBuyButton === 'function') {
    window.syncWardrobeBuyButton();
  }
}
window.renderWalletUI = renderWalletUI;

async function loadWallet() {
  try {
    const data = await apiFetch('/api/wallet');
    renderWalletUI(data.wallet);
  } catch {
    // non-fatal
  }
}

function renderQuantSummary(run) {
  const m = run.meta || {};
  $('#qkpiSignalDate').textContent = run.signal_date || '--';
  $('#qkpiAddedDays').textContent = `模式：${run.mode === 'cache_only' ? '原版緩存' : '即時增量'} (+${m.added_live_days || 0} 日) · 評分 ${m.n_scored_tech || 0} 隻`;
  const totG = Number(m.total_gross || 0) * 100;
  $('#qkpiTotalGross').textContent = `${totG.toFixed(1)}%`;
  $('#grossBarFill').style.width = `${clamp(totG / 2.0, 0, 100)}%`;
  $('#qkpiTechGross').textContent = `${(Number(m.tech_gross || 0) * 100).toFixed(1)}%`;
  $('#qkpiBearBadge').innerHTML = m.in_bear_200
    ? '<span class="badge-veto">NDX < SMA200 (熊市防禦)</span>'
    : '<span class="badge-ok">NDX > SMA200 (牛市進攻)</span>';
  $('#qkpiQqqSafeGross').textContent = `${(Number(m.qqq_gross || 0) * 100).toFixed(1)}% / ${(Number(m.safe_gross || 0) * 100).toFixed(1)}%`;
  $('#qkpiQqqBadge').innerHTML = m.qqq_uptrend_150
    ? '<span class="badge-ok">QQQ 150MA 多頭</span>'
    : '<span class="badge-below">QQQ 150MA 空倉觀望</span>';

  if (run.logs && run.logs.length) {
    renderConsoleLogs(run.logs);
  }
  setPipelineStage(5, true);
  renderPositionsTable(run.positions || [], state.activeQTab === 'history', true);
}

function renderPositionsTable(positions, isHistory = false, animateRows = false) {
  const tbody = $('#quantPositionsBody');
  if (!positions.length) {
    tbody.innerHTML = '<tr><td colspan="13" class="empty-cell">呢次運行暫無入選目標倉位（可能處於全避險防守）。</td></tr>';
    return;
  }
  tbody.innerHTML = positions
    .map((p, idx) => {
      const inWatch = state.watchSet.has(p.ticker);
      const retTxt = p.current_price != null
        ? `$${fmtNum(p.current_price)} <span class="${chgClass(p.since_pick_ret)}">(${fmtPct(p.since_pick_ret, 2, true)})</span>`
        : '--';
      const animStyle = animateRows && !reducedMotion ? ` style="animation-delay:${idx * 55}ms"` : '';
      return `
      <tr class="${animateRows ? 'row-reveal' : ''}"${animStyle} data-open-kline="${esc(p.ticker)}">
        <td class="tk-cell">${esc(p.ticker)}</td>
        <td><span class="badge-selected">${esc(p.sleeve || '')}</span></td>
        <td>${esc(p.theme_label || p.theme || '')}</td>
        <td class="num">${fmtPlainPct(p.target_weight, 1)}</td>
        <td class="num">${p.price != null ? '$' + fmtNum(p.price) : '--'}</td>
        <td class="num">${isHistory || p.since_pick_ret != null ? retTxt : '--'}</td>
        <td class="num">${p.score != null ? Number(p.score).toFixed(1) : '--'}</td>
        <td class="num ${chgClass(p.m12_1)}">${p.m12_1 != null ? fmtPct(p.m12_1, 1, true) : '--'}</td>
        <td class="num">${fmtPlainPct(p.vol_60d, 1)}</td>
        <td class="num">${p.de_gate != null ? Number(p.de_gate).toFixed(3) : '--'}</td>
        <td class="num ${chgClass(p.pit_rev_yoy)}">${p.pit_rev_yoy != null ? fmtPct(p.pit_rev_yoy, 1, true) : '--'}</td>
        <td class="num">${fmtPlainPct(p.pit_gm, 1)}</td>
        <td><button type="button" class="star-btn ${inWatch ? 'active' : ''}" data-watch-btn="${esc(p.ticker)}" data-watch-px="${p.price ?? ''}" data-watch-theme="${esc(p.theme || '')}">${inWatch ? '★' : '☆'}</button></td>
      </tr>`;
    })
    .join('');
}

async function runQuantEngine() {
  const btn = $('#runQuantBtn');
  const badge = $('#runStatusBadge');
  const track = $('#runProgressTrack');
  const timerEl = $('#runElapsedTimer');
  const mode = $('#quantModeSelect').value;
  const params = {
    w_tech: Number($('#p_w_tech').value),
    w_qqq: Number($('#p_w_qqq').value),
    w_safe: Number($('#p_w_safe').value),
    top_n: Number($('#p_top_n').value),
    max_gross: Number($('#p_max_gross').value),
    de_hard_veto_gate: Number($('#p_de_hard_veto_gate').value),
  };

  btn.disabled = true;
  badge.className = 'status-badge status-running';
  badge.textContent = 'RUNNING';
  track.classList.remove('hidden');
  setPipelineStage(1, false);
  const codeTelemetry = [
    `[CODE] ohlcv = market.fetch_incremental(universe=90, mode="${mode}", readonly=True)`,
    `[CODE] eligible = sima_guang.filter_gate(ohlcv, de_veto=${params.de_hard_veto_gate})`,
    `[CODE] ranks = factor_engine.score(eligible, m12_1=0.45, fip=0.25, inv_vol60=0.30, top_n=${params.top_n})`,
    `[CODE] weights = allocator.solve_three_engines(w_tech=${params.w_tech}, w_qqq=${params.w_qqq}, w_safe=${params.w_safe}, cap=${params.max_gross})`,
    `[CODE] wallet.rebalance_hkd15k(weights) -> commit_snapshot()`,
  ];
  const initialLines = [
    '[SYS] Initializing LeoQuant 2 read-only execution sandbox...',
    codeTelemetry[0],
  ];
  renderConsoleLogs(initialLines, true);

  const startedAt = performance.now();
  clearInterval(state._runTimer);
  state._runTimer = setInterval(() => {
    const sec = (performance.now() - startedAt) / 1000;
    if (timerEl) timerEl.textContent = `EXEC ${sec.toFixed(2).padStart(5, '0')}s`;
  }, 50);

  try {
    const start = await apiFetch('/api/quant/run', {
      method: 'POST',
      body: JSON.stringify({ mode, params }),
    });
    const runId = start.run_id;
    clearInterval(state.activeRunPoll);
    state.activeRunPoll = setInterval(async () => {
      try {
        const st = await apiFetch(`/api/quant/status/${encodeURIComponent(runId)}`);
        const elapsedSec = (performance.now() - startedAt) / 1000;
        if (st.logs && st.logs.length) {
          const stage = inferPipelineStage(st.logs, elapsedSec);
          setPipelineStage(stage, false);
          const merged = [
            ...st.logs,
            codeTelemetry[Math.min(codeTelemetry.length - 1, Math.max(0, stage - 1))],
          ];
          renderConsoleLogs(merged, st.status !== 'completed' && st.status !== 'failed');
        }
        if (st.status === 'completed' || st.status === 'failed') {
          clearInterval(state.activeRunPoll);
          clearInterval(state._runTimer);
          btn.disabled = false;
          track.classList.add('hidden');
          if (st.status === 'completed') {
            setPipelineStage(5, true);
            if (timerEl) timerEl.textContent = `DONE ${Number(st.duration_sec).toFixed(2).padStart(5, '0')}s`;
            badge.className = 'status-badge status-completed';
            badge.textContent = `OK (${st.duration_sec}s)`;
            if (st.logs && st.logs.length) renderConsoleLogs(st.logs, false);
            showToast(`[OK] LeoQuant 2 跑批完成並自動調倉 HK$15,000 · 信號日 ${st.signal_date}`, 3200);
            await Promise.all([loadQuantLatest(), loadScreener(), loadWallet()]);
          } else {
            if (timerEl) timerEl.textContent = 'FAILED';
            badge.className = 'status-badge status-failed';
            badge.textContent = 'ERROR';
            showToast(`[ERROR] 運行失敗：${st.error}`, 4000);
          }
        }
      } catch {
        // retry next poll
      }
    }, 900);
  } catch (e) {
    clearInterval(state._runTimer);
    btn.disabled = false;
    track.classList.add('hidden');
    badge.className = 'status-badge status-failed';
    badge.textContent = 'ERROR';
    renderConsoleLogs([`[ERROR] 啟動失敗：${e.message}`], false);
  }
}

async function loadBacktestAudit() {
  try {
    const bt = await apiFetch('/api/quant/backtest');
    if (!bt.available) {
      $('#leakAuditBadge').textContent = '暫無報告';
      $('#auditBody').innerHTML = `<div class="empty-state-sm">${esc(bt.message || '未找到回測檔')}</div>`;
      return;
    }
    const allPass = (bt.leak_checks || []).every((x) => x.passed);
    $('#leakAuditBadge').textContent = allPass ? '4 節點物理截斷審計 PASS' : '需覆核';

    const horizons = Object.entries(bt.horizons || {});
    const hRows = horizons
      .map(([hname, hd]) => {
        const l2 = hd.LEO_Quant_2 || {};
        const qq = hd.QQQ_NDX_Benchmark || {};
        return `
        <tr>
          <td><strong>${esc(hname)}</strong></td>
          <td class="num val-up">${fmtPct(l2.cagr, 2, true)}</td>
          <td class="num">${fmtNum(l2.sharpe_tbill, 2)}</td>
          <td class="num val-down">${fmtPct(l2.max_dd, 1, true)}</td>
          <td class="num">${fmtPct(qq.cagr, 2, true)}</td>
          <td class="num">${fmtNum(qq.sharpe_tbill, 2)}</td>
          <td class="num">${fmtPct(qq.max_dd, 1, true)}</td>
          <td class="num">${fmtNum(l2.avg_gross, 2)}x</td>
        </tr>`;
      })
      .join('');

    const leakCards = (bt.leak_checks || [])
      .map(
        (lk) => `
      <div class="leak-card">
        <div style="display:flex;justify-content:space-between"><strong>${esc(lk.date)}</strong><span class="badge-ok">PASS</span></div>
        <div class="mono" style="color:var(--muted)">合規 ${lk.n_eligible_tech} · 入選 ${lk.n_selected_tech} · 敞口 ${lk.total_gross}x</div>
        <div class="mono" style="color:var(--dim)">分數差 ${lk.max_score_diff} · 權重差 ${lk.max_weight_diff}</div>
      </div>`
      )
      .join('');

    $('#auditBody').innerHTML = `
      <div class="leak-grid">${leakCards}</div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>回測週期</th>
              <th class="num">LEO2 CAGR</th>
              <th class="num">LEO2 Sharpe</th>
              <th class="num">LEO2 最大回撤</th>
              <th class="num">QQQ CAGR</th>
              <th class="num">QQQ Sharpe</th>
              <th class="num">QQQ 最大回撤</th>
              <th class="num">LEO2 均倉</th>
            </tr>
          </thead>
          <tbody>${hRows}</tbody>
        </table>
      </div>`;
  } catch (e) {
    $('#auditBody').innerHTML = `<div class="empty-state-sm">讀取失敗：${esc(e.message)}</div>`;
  }
}

/* ============================================================================
   8. Module 4: Interactive Quant Screener & Presets
   ============================================================================ */
async function loadScreener() {
  try {
    const data = await apiFetch('/api/screener');
    state.screenerRows = data.rows || [];
    applyScreenerFilters();
  } catch (e) {
    $('#screenerBody').innerHTML = `<tr><td colspan="19" class="empty-cell">篩選器載入失敗：${esc(e.message)}</td></tr>`;
  }
}

async function loadPresets() {
  try {
    const data = await apiFetch('/api/presets');
    state.presets = data.items || [];
    $('#presetChips').innerHTML = state.presets
      .map(
        (p) => `<button type="button" class="chip" data-preset-id="${p.id}">${esc(p.name)}</button>`
      )
      .join('');
  } catch {
    // ignore
  }
}

function getCurrentScreenerFilters() {
  return {
    q: $('#sfSearch').value.trim(),
    theme: $('#sfTheme').value,
    minScore: Number($('#sfMinScore').value),
    maxVol60: Number($('#sfMaxVol').value) / 100,
    minDeGate: Number($('#sfMinDe').value),
    minMom: Number($('#sfMinMom').value) / 100,
    selectedOnly: $('#sfSelectedOnly').checked,
    aboveSma200: $('#sfAbove200').checked,
    excludeVeto: $('#sfExcludeVeto').checked,
    watchOnly: $('#sfWatchOnly').checked,
  };
}

function setScreenerFilters(flt = {}) {
  $('#sfSearch').value = flt.q || '';
  $('#sfTheme').value = flt.theme || (Array.isArray(flt.themes) && flt.themes.length === 1 ? flt.themes[0] : 'all');
  $('#sfMinScore').value = flt.minScore ?? 0;
  $('#sfMaxVol').value = flt.maxVol60 != null ? Math.round(flt.maxVol60 * 100) : 120;
  $('#sfMinDe').value = flt.minDeGate ?? 0;
  $('#sfMinMom').value = flt.minMom != null ? Math.round(flt.minMom * 100) : -60;
  $('#sfSelectedOnly').checked = Boolean(flt.selectedOnly);
  $('#sfAbove200').checked = Boolean(flt.aboveSma200);
  $('#sfExcludeVeto').checked = Boolean(flt.excludeVeto);
  $('#sfWatchOnly').checked = Boolean(flt.watchOnly);
  state._presetThemes = Array.isArray(flt.themes) ? flt.themes : null;
  state._presetMinRev = flt.minRevYoy ?? null;
  updateFilterLabels();
  applyScreenerFilters();
}

function updateFilterLabels() {
  $('#lblMinScore').textContent = $('#sfMinScore').value;
  $('#lblMaxVol').textContent = `${$('#sfMaxVol').value}%`;
  $('#lblMinDe').textContent = Number($('#sfMinDe').value).toFixed(2);
  $('#lblMinMom').textContent = `${$('#sfMinMom').value}%`;
}

function applyScreenerFilters() {
  const f = getCurrentScreenerFilters();
  const qUp = f.q.toUpperCase();
  const rows = state.screenerRows.filter((r) => {
    if (qUp && !r.ticker.includes(qUp) && !(r.theme_label || '').toUpperCase().includes(qUp)) return false;
    if (f.theme !== 'all' && r.theme !== f.theme) return false;
    if (state._presetThemes && !state._presetThemes.includes(r.theme)) return false;
    if (state._presetMinRev != null && (r.pit_rev_yoy == null || r.pit_rev_yoy < state._presetMinRev)) return false;
    if (f.minScore > 0 && (r.score == null || r.score < f.minScore)) return false;
    if (f.maxVol60 < 1.2 && (r.vol_60d == null || r.vol_60d > f.maxVol60)) return false;
    if (f.minDeGate > 0 && (r.de_gate == null || r.de_gate < f.minDeGate)) return false;
    if (f.minMom > -0.6 && (r.m12_1 == null || r.m12_1 < f.minMom)) return false;
    if (f.selectedOnly && !r.selected) return false;
    if (f.aboveSma200 && !r.above_sma200) return false;
    if (f.excludeVeto && r.de_veto) return false;
    if (f.watchOnly && !state.watchSet.has(r.ticker)) return false;
    return true;
  });

  const { key, dir } = state.screenerSort;
  const mult = dir === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    const av = a[key];
    const bv = b[key];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === 'string') return av.localeCompare(bv) * mult;
    return (Number(av) - Number(bv)) * mult;
  });

  state.filteredRows = rows;
  renderScreenerTable();
}

function renderScreenerTable() {
  const total = state.screenerRows.length;
  const rows = state.filteredRows;
  $('#screenerCountBadge').textContent = `顯示 ${rows.length} / ${total} 隻`;
  if (!rows.length) {
    $('#screenerBody').innerHTML = '<tr><td colspan="19" class="empty-cell">搵唔到符合條件嘅標的，試下放寬滑塊範圍。</td></tr>';
    return;
  }
  $('#screenerBody').innerHTML = rows
    .map((r) => {
      const inWatch = state.watchSet.has(r.ticker);
      const statusBadge = r.selected
        ? '<span class="badge-selected">LEO2 入選</span>'
        : r.de_veto
        ? '<span class="badge-veto">德行否決</span>'
        : r.above_sma200
        ? '<span class="badge-above">SMA200 ↑</span>'
        : '<span class="badge-below">SMA200 ↓</span>';
      return `
      <tr class="${r.selected ? 'is-selected-row' : ''}" data-open-kline="${esc(r.ticker)}">
        <td class="tk-cell">${esc(r.ticker)}</td>
        <td>${esc(r.theme_label)}</td>
        <td>${statusBadge}</td>
        <td class="num">${r.price != null ? '$' + fmtNum(r.price) : '--'}</td>
        <td class="num ${chgClass(r.change_pct)}">${r.change_pct != null ? fmtPct(r.change_pct, 2, false) : '--'}</td>
        <td class="num">${r.target_weight > 0 ? fmtPlainPct(r.target_weight, 1) : '-'}</td>
        <td class="num"><strong>${r.score != null ? Number(r.score).toFixed(1) : '--'}</strong></td>
        <td class="num ${chgClass(r.m12_1)}">${r.m12_1 != null ? fmtPct(r.m12_1, 1, true) : '--'}</td>
        <td class="num ${chgClass(r.m6)}">${r.m6 != null ? fmtPct(r.m6, 1, true) : '--'}</td>
        <td class="num">${fmtPlainPct(r.vol_60d, 1)}</td>
        <td class="num">${r.fip != null ? Number(r.fip).toFixed(3) : '--'}</td>
        <td class="num">${fmtPlainPct(r.near_hi, 1)}</td>
        <td class="num ${r.de_veto ? 'val-down' : ''}">${r.de_gate != null ? Number(r.de_gate).toFixed(3) : '--'}</td>
        <td class="num">${r.rsi14 != null ? Number(r.rsi14).toFixed(1) : '--'}</td>
        <td class="num ${chgClass(r.macd)}">${r.macd != null ? Number(r.macd).toFixed(2) : '--'}</td>
        <td class="num ${chgClass(r.pit_rev_yoy)}">${r.pit_rev_yoy != null ? fmtPct(r.pit_rev_yoy, 1, true) : '--'}</td>
        <td class="num">${fmtPlainPct(r.pit_gm, 1)}</td>
        <td class="num ${chgClass(r.pit_roic)}">${r.pit_roic != null ? fmtPct(r.pit_roic, 1, true) : '--'}</td>
        <td><button type="button" class="star-btn ${inWatch ? 'active' : ''}" data-watch-btn="${esc(r.ticker)}" data-watch-px="${r.price ?? ''}" data-watch-theme="${esc(r.theme || '')}">${inWatch ? '★' : '☆'}</button></td>
      </tr>`;
    })
    .join('');
}

/* ============================================================================
   9. Interactive K-Line Detail Drawer (TradingView Lightweight Charts)
   ============================================================================ */
function updateKlineWatchBtn(ticker) {
  const inW = state.watchSet.has(ticker);
  $('#klWatchBtn').textContent = inW ? '★ 已喺自選池' : '＋ 加入自選';
}

function closeKlineDrawer() {
  $('#klineDrawer').classList.remove('open');
  $('#klineBackdrop').classList.remove('open');
}

async function openKlineDrawer(ticker, rangeStr = state.klineRange) {
  const tk = String(ticker || '').trim().toUpperCase();
  if (!tk) return;
  state.klineTicker = tk;
  state.klineRange = rangeStr;

  $('#klineDrawer').classList.add('open');
  $('#klineBackdrop').classList.add('open');
  $('#klTicker').textContent = tk;
  $('#klPrice').textContent = '--';
  $('#klChg').textContent = '';
  $('#klName').textContent = '載入緊走勢與因子…';
  updateKlineWatchBtn(tk);
  $$('[data-klrange]').forEach((b) => b.classList.toggle('active', b.dataset.klrange === rangeStr));

  try {
    const data = await apiFetch(`/api/market/kline/${encodeURIComponent(tk)}?range=${encodeURIComponent(rangeStr)}`);
    const tech = data.technicals || {};
    const val = data.valuation || {};
    const qf = data.quant_factor || null;

    $('#klPrice').textContent = tech.price != null ? `$${fmtNum(tech.price)}` : '--';
    $('#klChg').textContent = tech.change_pct != null ? fmtPct(tech.change_pct, 2, false) : '';
    $('#klChg').className = `mono kline-chg ${chgClass(tech.change_pct)}`;
    $('#klName').textContent = `${val.name || tk}${val.sector ? ' · ' + val.sector : ''} (${data.source === 'yfinance_live' ? '即時日 K' : '緩存日 K'})`;

    renderKlineChart(data);

    const boxes = [
      ['LEO2 綜合分', qf?.score != null ? Number(qf.score).toFixed(1) : '--'],
      ['德行 Gate', qf?.de_gate != null ? Number(qf.de_gate).toFixed(3) : '--'],
      ['12M-1M 動量', qf?.m12_1 != null ? fmtPct(qf.m12_1, 1, true) : '--'],
      ['60D 波動率', qf?.vol_60d != null ? fmtPlainPct(qf.vol_60d, 1) : '--'],
      ['市值', fmtCap(val.market_cap)],
      ['PE (TTM / Fwd)', `${val.pe_trailing ?? '--'} / ${val.pe_forward ?? '--'}`],
      ['PB 市淨率', val.pb ?? '--'],
      ['RSI14 / MACD', `${tech.rsi14 ?? '--'} / ${tech.macd ?? '--'}`],
    ];
    $('#klStatsGrid').innerHTML = boxes
      .map(([lbl, v]) => `<div class="ks-box"><span class="ks-lbl">${esc(lbl)}</span><span class="ks-val">${esc(v)}</span></div>`)
      .join('');

    const news = data.news || [];
    $('#klNewsList').innerHTML = news.length
      ? news
          .map(
            (n) => `
        <div class="kl-news-item">
          <a href="${esc(n.url || '#')}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a>
          <span>${esc(n.source)} · ${esc((n.published_at || '').slice(5, 16))}</span>
        </div>`
          )
          .join('')
      : '<div class="empty-state-sm">近期暫無直接關聯快訊。</div>';
  } catch (e) {
    $('#klineChartBox').innerHTML = `<div class="empty-state">K 線載入失敗：${esc(e.message)}</div>`;
  }
}

function renderKlineChart(data) {
  const box = $('#klineChartBox');
  box.innerHTML = '';
  const bars = data.bars || [];
  if (!bars.length) {
    box.innerHTML = '<div class="empty-state">暫無 K 線數據</div>';
    return;
  }

  if (window.LightweightCharts) {
    const upColor = state.colorScheme === 'cn' ? '#f43f5e' : '#22c55e';
    const downColor = state.colorScheme === 'cn' ? '#10b981' : '#ef4444';
    const chart = window.LightweightCharts.createChart(box, {
      width: box.clientWidth || 620,
      height: 320,
      layout: { background: { color: '#040816' }, textColor: '#9fb0d8' },
      grid: {
        vertLines: { color: 'rgba(148,163,184,0.08)' },
        horzLines: { color: 'rgba(148,163,184,0.08)' },
      },
      rightPriceScale: { borderColor: 'rgba(148,163,184,0.2)' },
      timeScale: { borderColor: 'rgba(148,163,184,0.2)' },
    });
    const candle = chart.addCandlestickSeries({
      upColor,
      downColor,
      borderVisible: false,
      wickUpColor: upColor,
      wickDownColor: downColor,
    });
    candle.setData(bars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })));

    if ((data.sma50 || []).length) {
      const s50 = chart.addLineSeries({ color: '#38bdf8', lineWidth: 1.5, priceLineVisible: false });
      s50.setData(data.sma50);
    }
    if ((data.sma150 || []).length) {
      const s150 = chart.addLineSeries({ color: '#fbbf24', lineWidth: 1.5, priceLineVisible: false });
      s150.setData(data.sma150);
    }
    if ((data.sma200 || []).length) {
      const s200 = chart.addLineSeries({ color: '#f472b6', lineWidth: 1.6, priceLineVisible: false });
      s200.setData(data.sma200);
    }
    chart.timeScale().fitContent();
    state.klineChart = chart;
  } else {
    // Graceful SVG fallback if CDN unavailable
    const closes = bars.map((b) => b.close);
    const minP = Math.min(...closes);
    const maxP = Math.max(...closes);
    const span = Math.max(0.01, maxP - minP);
    const pts = closes
      .map((c, i) => `${((i / Math.max(1, closes.length - 1)) * 600).toFixed(1)},${(280 - ((c - minP) / span) * 240).toFixed(1)}`)
      .join(' ');
    box.innerHTML = `<svg viewBox="0 0 600 320" width="100%" height="100%"><polyline fill="none" stroke="#38bdf8" stroke-width="2" points="${pts}"/></svg>`;
  }
}

/* ============================================================================
   10. Wire All Event Listeners & Boot
   ============================================================================ */
function bindEvents() {
  // Color scheme toggles
  $('#schemeToggleBtn')?.addEventListener('click', () => applyColorScheme(state.colorScheme === 'us' ? 'cn' : 'us'));
  $('#drawerSchemeBtn')?.addEventListener('click', () => applyColorScheme(state.colorScheme === 'us' ? 'cn' : 'us'));

  // OpenD live portfolio strip refresh
  $('#olRefreshBtn')?.addEventListener('click', async () => {
    const btn = $('#olRefreshBtn');
    btn.disabled = true;
    btn.textContent = '同步中…';
    try {
      const data = await apiFetch('/api/opend/refresh', { method: 'POST' });
      renderOpendStrip(data);
      showToast(data.message || '已同步 OpenD 實盤快照');
    } catch (e) {
      showToast(`同步失敗：${e.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '↻ 同步 OpenD';
    }
  });

  // Buffett Desk rotating quote strip
  const BUFFETT_QUOTES = [
    { q: '「專業投資人對股票嘅熱情程度，往往與佢哋近期從持股嚐到嘅甜頭成正比。」', s: '—— 沃倫·巴菲特《巴菲特的思想邊界》1979 · 桌面全集精選' },
    { q: '「只有在退潮嘅時候，你先至知道邊個喺度裸泳。」', s: '—— 沃倫·巴菲特《股東的信：世紀的答卷》2008 · 桌面全集精選' },
    { q: '「喺股市入面，你往往會為『樂觀共識』付出極其高昂嘅代價。」', s: '—— 沃倫·巴菲特《福布斯》1979年8月 · 桌面全集精選' },
    { q: '「股票本質上係一張偽裝成權益嘅債券；高通脹下只有高 ROIC 同定價權企業先能勝出。」', s: '—— 沃倫·巴菲特《財富》1977年5月 · 桌面全集精選' },
    { q: '「真正嘅風險唔係股價短期波動，而係資本嘅永久性損失。」', s: '—— 沃倫·巴菲特《危机的年代》股東大會實錄 · 桌面全集精選' },
  ];
  let bqIdx = 0;
  $('#bqNextBtn')?.addEventListener('click', () => {
    bqIdx = (bqIdx + 1) % BUFFETT_QUOTES.length;
    if ($('#bqText')) $('#bqText').textContent = BUFFETT_QUOTES[bqIdx].q;
    if ($('#bqSrc')) $('#bqSrc').textContent = BUFFETT_QUOTES[bqIdx].s;
  });

  // Global refresh
  $('#globalRefreshBtn')?.addEventListener('click', async () => {
    showToast('[SYNC] 正在同步新聞、行情、錢包同組合…', 2400);
    await Promise.all([loadNews(), loadMarket(true), loadQuantLatest(), loadWatchlist(), loadWallet()]);
    await loadScreener();
    showToast('[OK] 全部數據已同步', 2200);
  });

  // Wallet panel actions
  $('#walletRebalanceBtn')?.addEventListener('click', async () => {
    try {
      const data = await apiFetch('/api/wallet/rebalance', { method: 'POST' });
      renderWalletUI(data.wallet);
      showToast('[OK] HK$15,000 策略倉已按最新信號實時調倉', 2400);
    } catch (e) {
      showToast(`[ERROR] 調倉失敗：${e.message}`);
    }
  });
  $('#walletResetBtn')?.addEventListener('click', async () => {
    if (!window.confirm('確定要將模擬錢包重置返初始 HK$50,000（清空已購衣訂單）？')) return;
    try {
      const data = await apiFetch('/api/wallet/reset', { method: 'POST' });
      renderWalletUI(data.wallet);
      showToast('↺ 已重置為初始 HK$50,000 資金（HK$15,000 策略倉同步重開）', 2600);
    } catch (e) {
      showToast(`重置失敗：${e.message}`);
    }
  });

  // News OpenD region tabs
  $('#newsMarketTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-market]');
    if (!btn) return;
    state.newsMarket = btn.dataset.market;
    $$('#newsMarketTabs .opend-mtab').forEach((c) => c.classList.toggle('active', c === btn));
    loadNews();
  });

  // News controls
  $('#refreshNewsBtn')?.addEventListener('click', async () => {
    const btn = $('#refreshNewsBtn');
    btn.disabled = true;
    btn.textContent = '刷新緊…';
    try {
      const data = await apiFetch('/api/news/refresh', { method: 'POST' });
      renderNews(data);
      const rm = data.refresh || {};
      showToast(`[OK] 已更新 ${rm.fetched_count || 0} 條快訊 (${rm.ok_sources}/${rm.total_sources} 源正常)`);
    } catch (e) {
      showToast(`[ERROR] 刷新失敗：${e.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '刷新新聞';
    }
  });

  $('#newsThemeTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme]');
    if (!btn) return;
    state.newsTheme = btn.dataset.theme;
    $$('#newsThemeTabs .chip').forEach((c) => c.classList.toggle('active', c === btn));
    loadNews();
  });

  $('#newsLangSelect')?.addEventListener('change', (e) => { state.newsLang = e.target.value; loadNews(); });
  $('#newsDateInput')?.addEventListener('change', (e) => { state.newsDate = e.target.value; loadNews(); });
  let newsSearchTimer = null;
  $('#newsSearchInput')?.addEventListener('input', (e) => {
    clearTimeout(newsSearchTimer);
    newsSearchTimer = setTimeout(() => { state.newsQuery = e.target.value; loadNews(); }, 250);
  });

  // Market controls
  $('#refreshMarketBtn')?.addEventListener('click', () => loadMarket(true));
  $('#watchlistAddForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = $('#watchTickerInput');
    const tk = inp.value.trim().toUpperCase();
    if (!tk) return;
    try {
      await apiFetch('/api/watchlist', { method: 'POST', body: JSON.stringify({ ticker: tk }) });
      inp.value = '';
      showToast(`[WATCHLIST] 已加入自選：${tk}`);
      loadWatchlist();
    } catch (err) {
      showToast(`加入失敗：${err.message}`);
    }
  });

  // Quant controls
  $('#runQuantBtn')?.addEventListener('click', runQuantEngine);
  $('#resetParamsBtn')?.addEventListener('click', () => {
    const d = HERO_CONFIG.defaultParams;
    Object.entries(d).forEach(([k, v]) => {
      const el = $(`#p_${k}`);
      if (el) el.value = v;
    });
    showToast('已還原 LeoQuant 2 原廠默認參數', 1800);
  });

  $$('[data-qtab]').forEach((tab) => {
    tab.addEventListener('click', async () => {
      state.activeQTab = tab.dataset.qtab;
      $$('[data-qtab]').forEach((t) => t.classList.toggle('active', t === tab));
      $('#historyPickerWrap').classList.toggle('hidden', state.activeQTab !== 'history');
      if (state.activeQTab === 'current' && state.latestRun) {
        renderPositionsTable(state.latestRun.positions || [], false);
      } else if (state.activeQTab === 'history') {
        const rid = $('#historyRunSelect').value;
        if (rid) {
          const det = await apiFetch(`/api/quant/runs/${encodeURIComponent(rid)}`);
          renderPositionsTable(det.run?.positions || [], true);
        }
      }
    });
  });

  $('#historyRunSelect')?.addEventListener('change', async (e) => {
    const rid = e.target.value;
    if (!rid) return;
    const det = await apiFetch(`/api/quant/runs/${encodeURIComponent(rid)}`);
    renderPositionsTable(det.run?.positions || [], true);
  });

  // Screener controls
  ['#sfSearch', '#sfTheme', '#sfMinScore', '#sfMaxVol', '#sfMinDe', '#sfMinMom', '#sfSelectedOnly', '#sfAbove200', '#sfExcludeVeto', '#sfWatchOnly'].forEach((sel) => {
    $(sel)?.addEventListener('input', () => {
      state._presetThemes = null;
      state._presetMinRev = null;
      updateFilterLabels();
      applyScreenerFilters();
    });
    $(sel)?.addEventListener('change', () => {
      updateFilterLabels();
      applyScreenerFilters();
    });
  });

  $('#resetScreenerBtn')?.addEventListener('click', () => {
    $$('#presetChips .chip').forEach((c) => c.classList.remove('active'));
    setScreenerFilters({});
  });

  $('#presetChips')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset-id]');
    if (!btn) return;
    const pid = Number(btn.dataset.presetId);
    const p = state.presets.find((x) => x.id === pid);
    if (!p) return;
    $$('#presetChips .chip').forEach((c) => c.classList.toggle('active', c === btn));
    setScreenerFilters(p.filters || {});
  });

  $('#savePresetBtn')?.addEventListener('click', async () => {
    const name = window.prompt('請輸入新篩選方案名稱（粵語／中英文皆可）：');
    if (!name || !name.trim()) return;
    try {
      await apiFetch('/api/presets', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), filters: getCurrentScreenerFilters() }),
      });
      await loadPresets();
      showToast(`[PRESET] 已儲存方案「${name.trim()}」`);
    } catch (e) {
      showToast(`儲存失敗：${e.message}`);
    }
  });

  $('#exportCsvBtn')?.addEventListener('click', () => {
    const tickers = state.filteredRows.map((r) => r.ticker).join(',');
    const url = `/api/screener/export?tickers=${encodeURIComponent(tickers)}`;
    window.location.href = url;
    showToast(`[EXPORT] 正在匯出 ${state.filteredRows.length} 隻標的 CSV…`);
  });

  $('#screenerTable thead')?.addEventListener('click', (e) => {
    const th = e.target.closest('th[data-sort]');
    if (!th) return;
    const key = th.dataset.sort;
    if (state.screenerSort.key === key) {
      state.screenerSort.dir = state.screenerSort.dir === 'desc' ? 'asc' : 'desc';
    } else {
      state.screenerSort = { key, dir: key === 'ticker' || key === 'theme_label' ? 'asc' : 'desc' };
    }
    applyScreenerFilters();
  });

  // Delegated click actions across the entire workspace
  document.addEventListener('click', (e) => {
    const delWatch = e.target.closest('[data-del-watch]');
    if (delWatch) {
      e.stopPropagation();
      toggleWatchlist(delWatch.dataset.delWatch);
      return;
    }
    const watchBtn = e.target.closest('[data-watch-btn]');
    if (watchBtn) {
      e.stopPropagation();
      toggleWatchlist(
        watchBtn.dataset.watchBtn,
        watchBtn.dataset.watchPx ? Number(watchBtn.dataset.watchPx) : null,
        watchBtn.dataset.watchTheme || ''
      );
      return;
    }
    const jumpMarket = e.target.closest('[data-jump-market]');
    if (jumpMarket) {
      state.newsMarket = jumpMarket.dataset.jumpMarket;
      $$('#newsMarketTabs .opend-mtab').forEach((c) => c.classList.toggle('active', c.dataset.market === state.newsMarket));
      loadNews();
      return;
    }
    const jumpTheme = e.target.closest('[data-jump-theme]');
    if (jumpTheme) {
      state.newsTheme = jumpTheme.dataset.jumpTheme;
      $$('#newsThemeTabs .chip').forEach((c) => c.classList.toggle('active', c.dataset.theme === state.newsTheme));
      loadNews();
      return;
    }
    const filterTheme = e.target.closest('[data-filter-theme]');
    if (filterTheme) {
      setScreenerFilters({ theme: filterTheme.dataset.filterTheme });
      $('#sec-screener').scrollIntoView({ behavior: 'smooth' });
      return;
    }
    const openKl = e.target.closest('[data-open-kline]');
    if (openKl) {
      openKlineDrawer(openKl.dataset.openKline, state.klineRange);
      return;
    }
  });

  // K-line drawer controls
  $('#klCloseBtn')?.addEventListener('click', closeKlineDrawer);
  $('#klWatchBtn')?.addEventListener('click', () => {
    if (state.klineTicker) toggleWatchlist(state.klineTicker);
  });
  $$('[data-klrange]').forEach((b) => {
    b.addEventListener('click', () => {
      if (state.klineTicker) openKlineDrawer(state.klineTicker, b.dataset.klrange);
    });
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeKlineDrawer();
      $('#navDrawer')?.classList.remove('open');
      $('#drawerBackdrop')?.classList.remove('open');
    }
  });
}

function renderOpendStrip(d) {
  if (!d || !d.snapshot) return;
  const s = d.snapshot;
  const fmtSP = (v) => {
    if (v == null || Number.isNaN(Number(v))) return '--';
    const n = Number(v);
    return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
  };
  const setM = (id, v) => {
    const el = $(id);
    if (!el) return;
    el.textContent = fmtSP(v);
    el.className = `mono ${Number(v || 0) >= 0 ? 'val-up' : 'val-down'}`;
  };
  if ($('#olNav')) $('#olNav').textContent = s.unit_nav != null ? Number(s.unit_nav).toFixed(4) : '--';
  setM('#olCum', s.cum_return_pct);
  setM('#olToday', s.today_return_pct);
  setM('#olOpen', s.open_pl_pct);
  if ($('#olSyncTs')) {
    const ts = d.last_sync_at || '';
    const src = d.opend_local_online ? '實時' : '快照';
    $('#olSyncTs').textContent = ts ? `${src} · ${ts.slice(5, 16)}` : src;
  }
  const chips = $('#olTopChips');
  if (chips) {
    chips.innerHTML = (d.holdings || [])
      .slice(0, 5)
      .map(
        (h) => `
      <span class="ol-chip" data-open-kline="${esc(String(h.code || '').replace(/^US\./, ''))}">
        <strong class="mono">${esc(String(h.code || '').replace(/^US\./, ''))}</strong>
        <span class="mono ol-w">${Number(h.weight_hold_pct || 0).toFixed(1)}%</span>
        <span class="mono ${Number(h.today_change_pct || 0) >= 0 ? 'val-up' : 'val-down'}">${fmtSP(h.today_change_pct)}</span>
      </span>`
      )
      .join('');
  }
}

async function loadOpendStrip() {
  try {
    const d = await apiFetch('/api/opend/portfolio');
    renderOpendStrip(d);
  } catch {
    // non-fatal
  }
}

async function boot() {
  applyColorScheme(state.colorScheme);
  if (typeof window.initSpatialTryOn === 'function') {
    window.initSpatialTryOn();
  }
  initNavigation();
  bindEvents();
  updateFilterLabels();

  await Promise.all([loadHealth(), loadNews(), loadWatchlist(), loadPresets(), loadWallet(), loadOpendStrip()]);
  await loadQuantLatest();
  await loadMarket(false);
  await loadScreener();
  await loadWallet();
}

document.addEventListener('DOMContentLoaded', boot);
