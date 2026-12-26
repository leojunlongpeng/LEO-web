/* ============================================================================
   Restrained TradingView Homepage Market Overview Controller (tv-home.js)
   Every card/index/row clicks cleanly to /chart/<SYMBOL>
   ============================================================================ */
'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const state = {
    data: null,
    region: 'US',
    activeFocusSym: 'DJI',
    activeRange: '1y',
    trendCat: 'us_stocks',
    breadthPeriod: 'p_1w',
    quoteCat: 'indices',
    quoteView: 'overview',
    screenStrat: 'all',
    screenQuery: '',
    areaChart: null,
    areaSeries: null,
    areaBarsCache: new Map(),
  };

  function fmtNum(v, d = 2) {
    if (v == null || !Number.isFinite(Number(v))) return '--';
    return Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtPct(v) {
    if (v == null || !Number.isFinite(Number(v))) return '--';
    const n = Number(v);
    return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
  }
  function fmtBig(v) {
    if (v == null || !Number.isFinite(Number(v))) return '--';
    const a = Math.abs(Number(v));
    if (a >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
    if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
    if (a >= 1e4) return `${(v / 1e4).toFixed(1)}萬`;
    return String(Math.round(v));
  }
  function chgCls(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n === 0) return 'tv-flat';
    return n > 0 ? 'tv-up' : 'tv-down';
  }
  function ratingHtml(r) {
    if (r === 'strong_buy') return '<span class="tv-rating strong_buy">▲ 強力買入</span>';
    if (r === 'buy') return '<span class="tv-rating buy">^ 買進</span>';
    if (r === 'sell') return '<span class="tv-rating sell">v 賣出</span>';
    return '<span class="tv-rating neutral">= 中立</span>';
  }
  function goChart(sym) {
    const clean = encodeURIComponent(String(sym || 'NVDA').replace(/^\^/, ''));
    window.location.href = `/chart/${clean}`;
  }

  /* -------------------------------------------------------------------------
     Module 1: 市場焦點 & Clean Area Chart
     ------------------------------------------------------------------------- */
  function initAreaChart() {
    const el = $('tvAreaChart');
    if (!el || !window.LightweightCharts) return;
    state.areaChart = LightweightCharts.createChart(el, {
      layout: {
        background: { type: 'solid', color: '#050608' },
        textColor: '#787E8C',
        fontFamily: '"SF Mono","IBM Plex Mono",ui-monospace,monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: '#14171D' },
      },
      rightPriceScale: { borderColor: '#1E222B', scaleMargins: { top: 0.14, bottom: 0.10 } },
      timeScale: { borderColor: '#1E222B', timeVisible: true },
      crosshair: {
        vertLine: { color: '#334155', width: 1, style: 2 },
        horzLine: { color: '#334155', width: 1, style: 2 },
      },
      handleScroll: false,
      handleScale: false,
    });
    new ResizeObserver(() => {
      if (el.clientWidth > 0) state.areaChart.applyOptions({ width: el.clientWidth, height: el.clientHeight });
    }).observe(el);
  }

  function renderFocusCards() {
    if (!state.data) return;
    const allIdx = state.data.indices || [];
    let subset = allIdx;
    if (state.region === 'US') subset = allIdx.filter((x) => ['DJI', 'NDX', 'SPX', 'RUT'].includes(x.symbol));
    else if (state.region === 'HK') subset = allIdx.filter((x) => ['HSI', 'CSI300', 'NDX', 'SPX'].includes(x.symbol));
    else subset = allIdx.slice(0, 4);
    if (!subset.some((x) => x.symbol === state.activeFocusSym) && subset.length) {
      state.activeFocusSym = subset[0].symbol;
    }

    $('tvFocusCards').innerHTML = subset.map((ix) => `
      <button type="button" class="tv-idx-card${ix.symbol === state.activeFocusSym ? ' active' : ''}" data-focus-sym="${esc(ix.symbol)}">
        <span class="tv-circle-logo">${esc(ix.symbol.slice(0, 2))}</span>
        <div style="min-width:0">
          <span class="tv-idx-name">${esc(ix.name)} · ${esc(ix.symbol)}</span>
          <span class="tv-idx-px tv-num">${fmtNum(ix.price, 2)}</span>
          <span class="tv-idx-chg tv-num ${chgCls(ix.change_pct)}">${fmtPct(ix.change_pct)}</span>
        </div>
      </button>
    `).join('');

    $('tvOpenFullChart').href = `/chart/${encodeURIComponent(state.activeFocusSym)}`;
    $('tvOpenFullChart').querySelector('span').textContent = `全螢幕進入 ${state.activeFocusSym} 看圖面板`;
  }

  async function loadAreaSeries(sym, rng) {
    if (!state.areaChart) return;
    const tf = rng === '1d' ? '1d_min' : '1d';
    const key = `${sym}|${tf}`;
    let bars = state.areaBarsCache.get(key);
    if (!bars) {
      try {
        const res = await fetch(`/api/pro/kline/${encodeURIComponent(sym)}?tf=${tf}&adjust=qfq`).then((r) => r.json());
        bars = res?.bars || [];
        state.areaBarsCache.set(key, bars);
      } catch { bars = []; }
    }
    if (!bars.length) return;
    const sliceMap = { '1d': bars.length, '1m': 22, '3m': 66, '1y': 252, '5y': 1260, all: bars.length };
    const vis = bars.slice(-Math.min(bars.length, sliceMap[rng] || 252));
    const isUp = vis[vis.length - 1].close >= vis[0].close;
    const lineCol = isUp ? '#089981' : '#F23645';
    if (state.areaSeries) {
      try { state.areaChart.removeSeries(state.areaSeries); } catch {}
    }
    state.areaSeries = state.areaChart.addAreaSeries({
      lineColor: lineCol,
      lineWidth: 2,
      topColor: isUp ? 'rgba(8,153,129,0.28)' : 'rgba(242,54,69,0.26)',
      bottomColor: 'rgba(5,6,8,0)',
    });
    state.areaSeries.setData(vis.map((b) => ({ time: b.time, value: b.close })));
    state.areaChart.timeScale().fitContent();
  }

  /* -------------------------------------------------------------------------
     Module 2: Trending Cards + Twin Concentric Semicircle Dot-Matrix Gauges
     ------------------------------------------------------------------------- */
  function renderTrending() {
    if (!state.data) return;
    const list = state.data.trending?.[state.trendCat] || [];
    $('tvTrendTrack').innerHTML = list.map((it) => `
      <a href="/chart/${encodeURIComponent(it.symbol)}" class="tv-sec-card">
        <div class="tv-sc-top">
          <span class="tv-circle-logo">${esc(it.symbol.slice(0, 2))}</span>
          <div style="min-width:0">
            <span class="tv-sc-sym">${esc(it.symbol)}</span>
            <span class="tv-sc-nm">${esc(it.name)}</span>
          </div>
        </div>
        <div>
          <span class="tv-sc-px tv-num">${fmtNum(it.price, 2)}</span>
          <span class="tv-sc-chg tv-num ${chgCls(it.change_pct)}">${fmtPct(it.change_pct)}</span>
        </div>
      </a>
    `).join('');
  }

  function renderDotGaugeSvg(svgId, pctId, lblId, legId, upPct, upLabel, downLabel, upCnt, downCnt) {
    const svg = $(svgId);
    if (!svg) return;
    const cx = 160, cy = 158;
    const rings = [
      { r: 126, count: 29 },
      { r: 108, count: 25 },
      { r: 90,  count: 21 },
    ];
    let totalDots = 0;
    const allPts = [];
    rings.forEach((rg) => {
      for (let i = 0; i < rg.count; i += 1) {
        const ang = Math.PI - (i / (rg.count - 1)) * Math.PI;
        allPts.push({ x: cx + rg.r * Math.cos(ang), y: cy - rg.r * Math.sin(ang), norm: i / (rg.count - 1) });
      }
      totalDots += rg.count;
    });
    // Sort left-to-right so green smoothly fills from left!
    allPts.sort((a, b) => a.norm - b.norm);
    const upThreshold = Math.round((upPct / 100) * totalDots);
    svg.innerHTML = allPts.map((pt, idx) => {
      const col = idx < upThreshold ? '#089981' : '#F23645';
      return `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="4.2" fill="${col}" opacity="0.92" />`;
    }).join('');
    $(pctId).textContent = `${upPct}%`;
    $(lblId).textContent = upLabel;
    $(legId).innerHTML = `
      <span><i style="background:#089981"></i>${upLabel} <strong class="tv-num">${upCnt}</strong></span>
      <span><i style="background:#F23645"></i>${downLabel} <strong class="tv-num">${downCnt}</strong></span>
    `;
  }

  function renderBreadth() {
    if (!state.data?.breadth) return;
    const b1 = state.data.breadth[state.breadthPeriod] || state.data.breadth.p_1w;
    const b2 = state.data.breadth.sma200;
    renderDotGaugeSvg('tvGaugeAd', 'tvGaugeAdPct', 'tvGaugeAdLbl', 'tvGaugeAdLeg', b1.up_pct, '上漲', '下跌', b1.up, b1.down);
    renderDotGaugeSvg('tvGaugeMa', 'tvGaugeMaPct', 'tvGaugeMaLbl', 'tvGaugeMaLeg', b2.up_pct, '高於 200MA', '低於 200MA', b2.up, b2.down);
  }

  /* -------------------------------------------------------------------------
     Module 3: 主要指數與精選證券極簡報價表
     ------------------------------------------------------------------------- */
  function renderQuotesTable() {
    if (!state.data) return;
    const map = {
      indices: state.data.indices || [],
      us_stocks: state.data.trending?.us_stocks || [],
      semi: state.data.trending?.semi || [],
      hk_stocks: state.data.trending?.hk_stocks || [],
    };
    const rows = map[state.quoteCat] || [];
    $('tvQuoteBody').innerHTML = rows.map((r) => `
      <tr data-go-chart="${esc(r.symbol)}">
        <td>
          <div class="tv-sym-cell">
            <span class="tv-circle-logo sm">${esc(r.symbol.slice(0, 2))}</span>
            <span class="tv-code-pill">${esc(r.symbol)}</span>
            <span class="tv-row-nm">${esc(r.name)}</span>
          </div>
        </td>
        <td class="num">${fmtNum(r.price, 2)}</td>
        <td class="num ${chgCls(r.change_pct)}">${fmtPct(r.change_pct)}</td>
        <td class="num ${chgCls(r.change)}">${r.change != null ? `${r.change >= 0 ? '+' : ''}${fmtNum(r.change, 2)}` : '--'}</td>
        <td class="num">${fmtNum(r.high, 2)}</td>
        <td class="num">${fmtNum(r.low, 2)}</td>
        <td style="text-align:right">${ratingHtml(r.rating)}</td>
      </tr>
    `).join('') || '<tr><td colspan="7" style="text-align:center;color:#6E7482;padding:24px">暫無數據</td></tr>';
  }

  /* -------------------------------------------------------------------------
     Module 4: 輕量級股票篩選器
     ------------------------------------------------------------------------- */
  function renderScreener() {
    if (!state.data) return;
    let rows = [...(state.data.screener || [])];
    if (state.screenStrat === 'selected') rows = rows.filter((r) => r.selected);
    else if (state.screenStrat === 'mcap') rows.sort((a, b) => (b.market_cap || 0) - (a.market_cap || 0));
    else if (state.screenStrat === 'growth') rows = rows.filter((r) => (r.score || 0) >= 65 && r.above_sma200);
    else if (state.screenStrat === 'near_hi') rows = rows.filter((r) => (r.near_hi || 0) >= 0.88);
    if (state.screenQuery) {
      const q = state.screenQuery.toLowerCase();
      rows = rows.filter((r) => r.symbol.toLowerCase().includes(q) || (r.name || '').toLowerCase().includes(q) || (r.sector || '').toLowerCase().includes(q));
    }
    rows = rows.slice(0, 24);
    $('tvScreenBody').innerHTML = rows.map((r) => `
      <tr data-go-chart="${esc(r.symbol)}">
        <td>
          <div class="tv-sym-cell">
            <span class="tv-circle-logo sm">${esc(r.symbol.slice(0, 2))}</span>
            <span class="tv-code-pill">${esc(r.symbol)}</span>
            <span class="tv-row-nm">${esc(r.name)}</span>
          </div>
        </td>
        <td class="num">${fmtNum(r.price, 2)}</td>
        <td class="num ${chgCls(r.change_pct)}">${fmtPct(r.change_pct)}</td>
        <td class="num">${fmtBig(r.volume)}</td>
        <td class="num">${fmtBig(r.market_cap)}</td>
        <td class="num">${r.pe != null ? fmtNum(r.pe, 1) : '--'}</td>
        <td style="color:#8B94A5">${esc(r.sector)}</td>
        <td style="text-align:right">${ratingHtml(r.rating)}</td>
      </tr>
    `).join('') || '<tr><td colspan="8" style="text-align:center;color:#6E7482;padding:24px">未找到符合條件之標的</td></tr>';
  }

  /* -------------------------------------------------------------------------
     Events & Boot
     ------------------------------------------------------------------------- */
  function bindEvents() {
    document.addEventListener('click', (e) => {
      const goRow = e.target.closest('[data-go-chart]');
      if (goRow) {
        goChart(goRow.dataset.goChart);
        return;
      }
      const fc = e.target.closest('[data-focus-sym]');
      if (fc) {
        state.activeFocusSym = fc.dataset.focusSym;
        renderFocusCards();
        loadAreaSeries(state.activeFocusSym, state.activeRange);
        return;
      }
    });

    // Region switcher
    document.querySelectorAll('[data-tv-region]').forEach((b) => {
      b.addEventListener('click', () => {
        state.region = b.dataset.tvRegion;
        document.querySelectorAll('[data-tv-region]').forEach((x) => x.classList.toggle('active', x === b));
        renderFocusCards();
        loadAreaSeries(state.activeFocusSym, state.activeRange);
      });
    });

    // Area chart range
    document.querySelectorAll('[data-tv-rng]').forEach((b) => {
      b.addEventListener('click', () => {
        state.activeRange = b.dataset.tvRng;
        document.querySelectorAll('[data-tv-rng]').forEach((x) => x.classList.toggle('active', x === b));
        loadAreaSeries(state.activeFocusSym, state.activeRange);
      });
    });

    // Trending tabs + arrows
    document.querySelectorAll('[data-tv-trend]').forEach((b) => {
      b.addEventListener('click', () => {
        state.trendCat = b.dataset.tvTrend;
        document.querySelectorAll('[data-tv-trend]').forEach((x) => x.classList.toggle('active', x === b));
        renderTrending();
      });
    });
    $('tvTrendPrev')?.addEventListener('click', () => { $('tvTrendTrack').scrollLeft -= 460; });
    $('tvTrendNext')?.addEventListener('click', () => { $('tvTrendTrack').scrollLeft += 460; });

    // Breadth period switcher
    document.querySelectorAll('[data-tv-bp]').forEach((b) => {
      b.addEventListener('click', () => {
        state.breadthPeriod = b.dataset.tvBp;
        document.querySelectorAll('[data-tv-bp]').forEach((x) => x.classList.toggle('active', x === b));
        renderBreadth();
      });
    });

    // Quotes table category pills
    document.querySelectorAll('[data-tv-qcat]').forEach((b) => {
      b.addEventListener('click', () => {
        state.quoteCat = b.dataset.tvQcat;
        document.querySelectorAll('[data-tv-qcat]').forEach((x) => x.classList.toggle('active', x === b));
        renderQuotesTable();
      });
    });

    // Screener strategy pills + search
    document.querySelectorAll('[data-tv-strat]').forEach((b) => {
      b.addEventListener('click', () => {
        state.screenStrat = b.dataset.tvStrat;
        document.querySelectorAll('[data-tv-strat]').forEach((x) => x.classList.toggle('active', x === b));
        renderScreener();
      });
    });
    $('tvScreenSearch')?.addEventListener('input', (e) => {
      state.screenQuery = e.target.value.trim();
      renderScreener();
    });

    // Hero top-right hamburger drawer wiring
    const menuBtn = $('heroMenuBtn');
    const drawer = $('navDrawer');
    const bd = $('drawerBackdrop');
    const closeBtn = $('drawerClose');
    const setMenu = (open) => {
      drawer?.classList.toggle('open', open);
      bd?.classList.toggle('open', open);
      menuBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    menuBtn?.addEventListener('click', () => setMenu(!drawer?.classList.contains('open')));
    closeBtn?.addEventListener('click', () => setMenu(false));
    bd?.addEventListener('click', () => setMenu(false));
    drawer?.querySelectorAll('[data-jump]').forEach((a) => {
      a.addEventListener('click', () => setMenu(false));
    });
  }

  // Global helpers expected by spatialTryOn.js
  window.showToast = (msg, ms = 2400) => {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(window.showToast._t);
    window.showToast._t = setTimeout(() => el.classList.remove('show'), ms);
  };

  window.renderWalletUI = (w) => {
    if (!w) return;
    window.LEO_WALLET_STATE = w;
    const bpEl = $('heroWalletBP');
    const pnlEl = $('heroWalletPnl');
    if (bpEl) bpEl.textContent = `HK$${Math.round(w.buying_power_hkd || 0).toLocaleString('en-US')}`;
    if (pnlEl) {
      const p = Number(w.strategy_pnl_hkd || 0);
      pnlEl.textContent = `15K ${p >= 0 ? '+' : ''}${Math.round(p)}`;
      pnlEl.style.color = p >= 0 ? '#089981' : '#F23645';
    }
    if (typeof window.syncWardrobeBuyButton === 'function') {
      window.syncWardrobeBuyButton();
    }
  };

  async function boot() {
    // Boot 3D VirtualFit LEO character & garment carousel immediately!
    if (typeof window.initSpatialTryOn === 'function') {
      window.initSpatialTryOn();
    }
    initAreaChart();
    bindEvents();
    try {
      const [tv, wal] = await Promise.all([
        fetch('/api/tv/home').then((r) => r.json()),
        fetch('/api/wallet').then((r) => r.json()).catch(() => null),
      ]);
      if (wal?.wallet) {
        window.renderWalletUI(wal.wallet);
      }
      if (tv?.ok) {
        state.data = tv;
        const ndx = (tv.indices || []).find((x) => x.symbol === 'NDX');
        if (ndx && $('hudNdx')) {
          $('hudNdx').textContent = fmtNum(ndx.price, 0);
          $('hudNdxChg').textContent = fmtPct(ndx.change_pct);
        }
        renderFocusCards();
        loadAreaSeries(state.activeFocusSym, state.activeRange);
        renderTrending();
        renderBreadth();
        renderQuotesTable();
        renderScreener();
      }
    } catch {}
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
