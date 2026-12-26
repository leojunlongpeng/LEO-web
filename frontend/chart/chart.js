/* ============================================================================
   Independent TradingView Superchart Controller (/chart & /chart/<symbol>)
   Clean, restrained dark aesthetic + SQLite persistent drawings
   ============================================================================ */
'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const FIB_LEVELS = [
    { r: 0,     c: '#94A3B8', f: 'rgba(148,163,184,0.05)' },
    { r: 0.236, c: '#F59E0B', f: 'rgba(245,158,11,0.04)' },
    { r: 0.382, c: '#38BDF8', f: 'rgba(56,189,248,0.04)' },
    { r: 0.5,   c: '#089981', f: 'rgba(8,153,129,0.06)' },
    { r: 0.618, c: '#F97316', f: 'rgba(249,115,22,0.07)' },
    { r: 0.786, c: '#A78BFA', f: 'rgba(167,139,250,0.04)' },
    { r: 1,     c: '#94A3B8', f: 'rgba(148,163,184,0.04)' },
  ];

  const state = {
    symbol: 'NVDA',
    tf: '1d',
    style: 'candles', // candles | area
    overlays: new Set(['MA']),
    subMode: 'NONE', // NONE | VOL | MACD | RSI
    tool: 'cursor',
    magnet: true,
    bars: [],
    idxByTime: new Map(),
    indicators: {},
    drawings: [],
    draft: null,
    hoverPt: null,
    selectedId: null,
    activePanel: null,
    syncing: false,
    mainChart: null,
    subChart: null,
    mainSeries: null,
    ovSeries: {},
    subSeries: [],
  };

  function getSchemeColors() {
    const cn = document.body.classList.contains('scheme-cn');
    return {
      up: cn ? '#F23645' : '#089981',
      down: cn ? '#089981' : '#F23645',
      upSoft: cn ? 'rgba(242,54,69,0.45)' : 'rgba(8,153,129,0.45)',
      downSoft: cn ? 'rgba(8,153,129,0.45)' : 'rgba(242,54,69,0.45)',
    };
  }

  function toast(msg) {
    const el = $('tvcToast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 1900);
  }

  function parseInitialSymbol() {
    const path = window.location.pathname;
    const m = path.match(/^\/chart\/(.+)$/i);
    if (m && m[1]) return decodeURIComponent(m[1]).trim().toUpperCase();
    const qs = new URLSearchParams(window.location.search).get('symbol');
    return (qs || 'NVDA').trim().toUpperCase();
  }

  function fmtNum(v, d = 2) {
    if (v == null || !Number.isFinite(Number(v))) return '--';
    return Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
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
  function timeKey(t) {
    if (t && typeof t === 'object' && 'year' in t) {
      return `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
    }
    return String(t);
  }

  function initCharts() {
    const common = (showTime) => ({
      layout: {
        background: { type: 'solid', color: '#0B0E11' },
        textColor: '#8B94A5',
        fontFamily: '"SF Mono","IBM Plex Mono",ui-monospace,monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#161A22' },
        horzLines: { color: '#161A22' },
      },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: '#475569', width: 1, style: 2, labelBackgroundColor: '#1E2430' },
        horzLine: { color: '#475569', width: 1, style: 2, labelBackgroundColor: '#1E2430' },
      },
      rightPriceScale: { borderColor: '#22262E', scaleMargins: { top: 0.12, bottom: 0.10 } },
      timeScale: { borderColor: '#22262E', visible: showTime, timeVisible: true, secondsVisible: false, rightOffset: 10 },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true },
    });

    state.mainChart = LightweightCharts.createChart($('tvcMainChart'), common(true));
    state.subChart = LightweightCharts.createChart($('tvcSubChart'), common(true));

    state.mainChart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      if (!r || state.syncing) return;
      state.syncing = true;
      try { state.subChart.timeScale().setVisibleLogicalRange(r); } catch {}
      state.syncing = false;
      redraw();
    });
    state.subChart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      if (!r || state.syncing) return;
      state.syncing = true;
      try { state.mainChart.timeScale().setVisibleLogicalRange(r); } catch {}
      state.syncing = false;
      redraw();
    });
    state.mainChart.subscribeCrosshairMove((p) => {
      if (!p || p.time === undefined || !state.bars.length) {
        updateOhlc(state.bars[state.bars.length - 1]);
        return;
      }
      const idx = state.idxByTime.get(timeKey(p.time));
      if (idx !== undefined) updateOhlc(state.bars[idx], idx > 0 ? state.bars[idx - 1] : null);
    });

    const ro = new ResizeObserver(() => resizeAll());
    ro.observe($('tvcMainChart').parentElement);
    ro.observe($('tvcSubWrap'));
  }

  function resizeAll() {
    const mEl = $('tvcMainChart');
    const mw = mEl.clientWidth;
    const mh = mEl.clientHeight;
    if (mw > 0 && mh > 0) {
      state.mainChart.applyOptions({ width: mw, height: mh });
      const dpr = window.devicePixelRatio || 1;
      const cv = $('tvcCanvas');
      cv.width = Math.round(mw * dpr);
      cv.height = Math.round(mh * dpr);
      cv.style.width = `${mw}px`;
      cv.style.height = `${mh}px`;
      cv.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const sEl = $('tvcSubChart');
    if (!$('tvcSubWrap').hidden && sEl.clientWidth > 0 && sEl.clientHeight > 0) {
      state.subChart.applyOptions({ width: sEl.clientWidth, height: sEl.clientHeight });
    }
    redraw();
  }

  function updateOhlc(b, prev = null) {
    if (!b) return;
    const sc = getSchemeColors();
    const ref = prev ? prev.close : b.open;
    const dp = b.close - ref;
    const pct = ref ? (dp / ref) * 100 : 0;
    const col = dp >= 0 ? sc.up : sc.down;
    $('tvcOhlc').innerHTML = `
      <span><em>開</em>${fmtNum(b.open)}</span>
      <span><em>高</em>${fmtNum(b.high)}</span>
      <span><em>低</em>${fmtNum(b.low)}</span>
      <span><em>收</em><strong style="color:${col}">${fmtNum(b.close)}</strong></span>
      <span style="color:${col}">${dp >= 0 ? '+' : ''}${dp.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)</span>
      <span><em>量</em>${fmtBig(b.volume)}</span>
    `;
  }

  function renderMainSeries() {
    if (state.mainSeries) {
      try { state.mainChart.removeSeries(state.mainSeries); } catch {}
      state.mainSeries = null;
    }
    Object.values(state.ovSeries).forEach((s) => {
      try { state.mainChart.removeSeries(s); } catch {}
    });
    state.ovSeries = {};
    if (!state.bars.length) return;

    const sc = getSchemeColors();
    if (state.style === 'area') {
      state.mainSeries = state.mainChart.addAreaSeries({
        topColor: 'rgba(8,153,129,0.28)',
        bottomColor: 'rgba(11,14,17,0)',
        lineColor: sc.up,
        lineWidth: 2,
      });
      state.mainSeries.setData(state.bars.map((b) => ({ time: b.time, value: b.close })));
    } else {
      state.mainSeries = state.mainChart.addCandlestickSeries({
        upColor: sc.up,
        downColor: sc.down,
        borderUpColor: sc.up,
        borderDownColor: sc.down,
        wickUpColor: sc.up,
        wickDownColor: sc.down,
      });
      state.mainSeries.setData(state.bars);
    }

    const parts = [];
    const addOv = (k, arr, col, lbl, w = 1.25, st = 0) => {
      if (!arr || !arr.length) return;
      const s = state.mainChart.addLineSeries({ color: col, lineWidth: w, lineStyle: st, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      s.setData(arr);
      state.ovSeries[k] = s;
      parts.push(`<span style="color:${col}">${lbl} ${arr[arr.length - 1]?.value ?? '--'}</span>`);
    };
    if (state.style === 'candles') {
      if (state.overlays.has('MA')) {
        addOv('ma5', state.indicators.ma?.ma5, '#F59E0B', 'MA5');
        addOv('ma10', state.indicators.ma?.ma10, '#38BDF8', 'MA10');
        addOv('ma20', state.indicators.ma?.ma20, '#E879F9', 'MA20');
        addOv('ma60', state.indicators.ma?.ma60, '#2DD4BF', 'MA60');
      }
      if (state.overlays.has('EMA')) {
        addOv('ema12', state.indicators.ema?.ema12, '#60A5FA', 'EMA12');
        addOv('ema26', state.indicators.ema?.ema26, '#FB923C', 'EMA26');
      }
      if (state.overlays.has('BOLL')) {
        addOv('bu', state.indicators.boll?.upper, '#A78BFA', 'BOLL-U', 1.1, 2);
        addOv('bm', state.indicators.boll?.mid, '#FDE047', 'BOLL-M', 1.1);
        addOv('bl', state.indicators.boll?.lower, '#A78BFA', 'BOLL-L', 1.1, 2);
      }
    }
    $('tvcIndLegend').innerHTML = parts.join('');
  }

  function renderSubPane() {
    state.subSeries.forEach((s) => { try { state.subChart.removeSeries(s); } catch {} });
    state.subSeries = [];
    const wrap = $('tvcSubWrap');
    if (state.subMode === 'NONE') {
      wrap.hidden = true;
      state.mainChart.applyOptions({ timeScale: { visible: true } });
      setTimeout(resizeAll, 16);
      return;
    }
    wrap.hidden = false;
    state.mainChart.applyOptions({ timeScale: { visible: false } });
    const sc = getSchemeColors();

    if (state.subMode === 'VOL') {
      const s = state.subChart.addHistogramSeries({ priceFormat: { type: 'volume' } });
      s.setData(state.bars.map((b) => ({ time: b.time, value: b.volume, color: b.close >= b.open ? sc.upSoft : sc.downSoft })));
      state.subSeries.push(s);
      $('tvcSubLegend').innerHTML = `VOL: ${fmtBig(state.bars.at(-1)?.volume)}`;
    } else if (state.subMode === 'MACD') {
      const m = state.indicators.macd || {};
      const h = state.subChart.addHistogramSeries({});
      h.setData((m.hist || []).map((p) => ({ time: p.time, value: p.value, color: p.value >= 0 ? sc.upSoft : sc.downSoft })));
      const d1 = state.subChart.addLineSeries({ color: '#F59E0B', lineWidth: 1.25, priceLineVisible: false });
      const d2 = state.subChart.addLineSeries({ color: '#38BDF8', lineWidth: 1.25, priceLineVisible: false });
      d1.setData(m.dif || []);
      d2.setData(m.dea || []);
      state.subSeries.push(h, d1, d2);
      $('tvcSubLegend').innerHTML = `MACD(12,26,9) <span style="color:#F59E0B">DIF:${m.dif?.at(-1)?.value ?? '--'}</span> <span style="color:#38BDF8">DEA:${m.dea?.at(-1)?.value ?? '--'}</span>`;
    } else if (state.subMode === 'RSI') {
      const r = state.indicators.rsi || {};
      const r6 = state.subChart.addLineSeries({ color: '#F59E0B', lineWidth: 1.25, priceLineVisible: false });
      const r12 = state.subChart.addLineSeries({ color: '#38BDF8', lineWidth: 1.25, priceLineVisible: false });
      const r24 = state.subChart.addLineSeries({ color: '#A78BFA', lineWidth: 1.15, priceLineVisible: false });
      r6.setData(r.rsi6 || []);
      r12.setData(r.rsi12 || []);
      r24.setData(r.rsi24 || []);
      state.subSeries.push(r6, r12, r24);
      $('tvcSubLegend').innerHTML = `RSI <span style="color:#F59E0B">6:${r.rsi6?.at(-1)?.value ?? '--'}</span> <span style="color:#38BDF8">12:${r.rsi12?.at(-1)?.value ?? '--'}</span>`;
    }
    setTimeout(() => {
      resizeAll();
      const rng = state.mainChart.timeScale().getVisibleLogicalRange();
      if (rng) {
        state.syncing = true;
        try { state.subChart.timeScale().setVisibleLogicalRange(rng); } catch {}
        state.syncing = false;
      }
    }, 20);
  }

  function applyRangePreset(rng) {
    const n = state.bars.length;
    if (!n) return;
    if (rng === 'all') {
      state.mainChart.timeScale().fitContent();
      return;
    }
    const barMap = { '1d': 1, '5d': 5, '1m': 22, '3m': 66, '6m': 130, ytd: 250, '1y': 252, '5y': 1260 };
    if (['1d', '5d'].includes(rng) && !['1m', '5m', '15m', '60m'].includes(state.tf)) {
      loadSymbol(state.symbol, rng === '1d' ? '1d_min' : '5d_min', false);
      return;
    }
    if (rng === 'ytd') {
      const yr = String(new Date().getFullYear());
      const ytdIdx = state.bars.findIndex((b) => String(b.time).startsWith(yr));
      const from = ytdIdx >= 0 ? ytdIdx : Math.max(0, n - 180);
      state.mainChart.timeScale().setVisibleLogicalRange({ from, to: n + 8 });
      return;
    }
    const cnt = barMap[rng] || 252;
    state.mainChart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - cnt), to: n + 8 });
  }

  async function loadSymbol(sym, tf = state.tf, pushUrl = true) {
    state.symbol = String(sym || 'NVDA').trim().toUpperCase();
    state.tf = tf;
    $('tvcSymLabel').textContent = state.symbol;
    $('tvcSymDot').textContent = state.symbol.replace(/^\^/, '').slice(0, 1);
    $('tvcLegBadge').textContent = state.symbol.replace(/^\^/, '').slice(0, 1);
    $('tvcLegName').textContent = `${state.symbol} · 載入中…`;
    document.title = `${state.symbol} · 看圖面板 | LEO.QUANT`;

    if (pushUrl) {
      history.pushState({}, '', `/chart/${encodeURIComponent(state.symbol)}`);
    }

    try {
      const d = await fetch(`/api/pro/kline/${encodeURIComponent(state.symbol)}?tf=${encodeURIComponent(tf)}&adjust=qfq`).then((r) => r.json());
      if (!d.ok || !d.bars?.length) {
        toast(`暫無 ${state.symbol} K 線數據`);
        $('tvcLegName').textContent = `${state.symbol} · 暫無數據`;
        return;
      }
      state.bars = d.bars;
      state.indicators = d.indicators || {};
      state.idxByTime = new Map();
      state.bars.forEach((b, i) => state.idxByTime.set(timeKey(b.time), i));
      $('tvcLegName').textContent = `${state.symbol} · ${d.name || d.ticker}`;
      $('tvcLegStatus').textContent = `● ${d.source.toUpperCase()} (${d.bar_count})`;

      renderMainSeries();
      renderSubPane();

      const n = state.bars.length;
      const fromIdx = ['1d_min', '5d_min'].includes(tf) ? 0 : Math.max(0, n - (n > 200 ? 180 : n));
      state.mainChart.timeScale().setVisibleLogicalRange({ from: fromIdx, to: n + 8 });
      updateOhlc(state.bars[n - 1], n > 1 ? state.bars[n - 2] : null);

      await loadDrawings();
      if (state.activePanel) renderDrawerPanel(state.activePanel);
    } catch {
      toast('載入行情失敗，請稍後再試');
    }
  }

  /* -------------------------------------------------------------------------
     Drawing Canvas (8 Essential Tools + SQLite Persistence)
     ------------------------------------------------------------------------- */
  async function loadDrawings() {
    try {
      const r = await fetch(`/api/pro/drawings/${encodeURIComponent(state.symbol)}`).then((x) => x.json());
      state.drawings = (r && r.ok && Array.isArray(r.items)) ? r.items : [];
    } catch { state.drawings = []; }
    state.drawings.forEach((d) => {
      (d.points || []).forEach((pt) => {
        if (pt.time != null) {
          const hit = state.idxByTime.get(timeKey(pt.time));
          if (hit !== undefined) pt.idx = hit;
        }
      });
    });
    updateDrawBadge();
    redraw();
  }

  function updateDrawBadge() {
    const el = $('tvcDrawBadge');
    if (state.tool !== 'cursor') {
      const names = { trendline: '趨勢線 (2點)', hline: '水平線 (1點)', fib_retrace: '斐波那契回撤 (2點)', text: '文字標註', ruler: '測距尺 (2點)' };
      el.hidden = false;
      el.textContent = `${names[state.tool] || state.tool}${state.drawings.length ? ` · 已存 ${state.drawings.length}` : ''}`;
    } else if (state.drawings.length) {
      el.hidden = false;
      el.textContent = `已存繪圖 ${state.drawings.length} 條`;
    } else {
      el.hidden = true;
    }
  }

  async function saveDrawing(d) {
    try {
      await fetch(`/api/pro/drawings/${encodeURIComponent(state.symbol)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(d),
      });
    } catch {}
    updateDrawBadge();
  }

  function ptToScreen(pt) {
    if (!state.mainSeries || !pt) return null;
    const idx = pt.idx != null ? pt.idx : (pt.time != null ? state.idxByTime.get(timeKey(pt.time)) : null);
    if (idx == null) return null;
    const x = state.mainChart.timeScale().logicalToCoordinate(idx);
    const y = state.mainSeries.priceToCoordinate(pt.price);
    if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
  }

  function screenToPt(x, y) {
    if (!state.mainSeries || !state.bars.length) return null;
    const logIdx = state.mainChart.timeScale().coordinateToLogical(x);
    let price = state.mainSeries.coordinateToPrice(y);
    if (logIdx == null || price == null) return null;
    const rIdx = Math.round(logIdx);
    const ci = Math.max(0, Math.min(state.bars.length - 1, rIdx));
    const bar = state.bars[ci];
    if (state.magnet && bar && rIdx >= 0 && rIdx < state.bars.length) {
      let best = price;
      let bd = 22;
      for (const c of [bar.high, bar.low, bar.open, bar.close]) {
        const cy = state.mainSeries.priceToCoordinate(c);
        if (cy != null && Math.abs(cy - y) < bd) { bd = Math.abs(cy - y); best = c; }
      }
      price = best;
    }
    return { idx: rIdx, time: bar?.time ?? null, price: Number(price.toFixed(price < 5 ? 3 : 2)) };
  }

  function redraw() {
    const cv = $('tvcCanvas');
    const ctx = cv.getContext('2d');
    const w = $('tvcMainChart').clientWidth;
    const h = $('tvcMainChart').clientHeight;
    if (!w || !h) return;
    ctx.clearRect(0, 0, w, h);
    const plotW = Math.max(40, w - 68);
    const sc = getSchemeColors();

    const list = [...state.drawings];
    if (state.draft) {
      list.push({ ...state.draft, points: state.hoverPt ? [...state.draft.points, state.hoverPt] : [...state.draft.points] });
    }
    list.forEach((d) => {
      const pts = (d.points || []).map(ptToScreen).filter(Boolean);
      if (!pts.length) return;
      ctx.save();
      ctx.font = '600 10.5px "SF Mono","IBM Plex Mono",monospace';
      if (d.type === 'hline') {
        const y = pts[0].y;
        ctx.strokeStyle = '#38BDF8';
        ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#0284C7';
        ctx.fillRect(plotW - 56, y - 9, 54, 18);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(String(d.points[0].price), plotW - 51, y + 4);
      } else if (d.type === 'trendline' && pts.length >= 2) {
        ctx.strokeStyle = '#60A5FA';
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y); ctx.stroke();
      } else if (d.type === 'text') {
        const t = d.text || '註解';
        const tw = ctx.measureText(t).width + 12;
        ctx.fillStyle = '#111317';
        ctx.strokeStyle = '#38BDF8';
        ctx.beginPath(); ctx.roundRect(pts[0].x, pts[0].y - 22, tw, 20, 4); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(t, pts[0].x + 6, pts[0].y - 9);
      } else if (d.type === 'ruler' && pts.length >= 2) {
        const p0 = d.points[0], p1 = d.points[1];
        const dp = p1.price - p0.price;
        const pct = p0.price ? dp / p0.price * 100 : 0;
        const nb = Math.abs((p1.idx || 0) - (p0.idx || 0));
        const x = Math.min(pts[0].x, pts[1].x), y = Math.min(pts[0].y, pts[1].y);
        const rw = Math.abs(pts[1].x - pts[0].x), rh = Math.abs(pts[1].y - pts[0].y);
        ctx.fillStyle = dp >= 0 ? 'rgba(8,153,129,0.14)' : 'rgba(242,54,69,0.14)';
        ctx.strokeStyle = dp >= 0 ? sc.up : sc.down;
        ctx.fillRect(x, y, rw, rh); ctx.strokeRect(x, y, rw, rh);
        const lbl = `${dp >= 0 ? '+' : ''}${dp.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${nb}根`;
        const lw = ctx.measureText(lbl).width + 12;
        ctx.fillStyle = dp >= 0 ? sc.up : sc.down;
        ctx.fillRect(x + rw / 2 - lw / 2, y + rh / 2 - 10, lw, 20);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(lbl, x + rw / 2 - lw / 2 + 6, y + rh / 2 + 4);
      } else if (d.type === 'fib_retrace' && pts.length >= 2) {
        const p0 = d.points[0], p1 = d.points[1];
        const span = p0.price - p1.price;
        const x1 = Math.min(pts[0].x, pts[1].x);
        const x2 = Math.max(plotW, Math.max(pts[0].x, pts[1].x));
        for (let i = 0; i < FIB_LEVELS.length; i += 1) {
          const lv = FIB_LEVELS[i];
          const pr = p1.price + span * lv.r;
          const py = state.mainSeries.priceToCoordinate(pr);
          if (py == null) continue;
          if (i > 0) {
            const ppy = state.mainSeries.priceToCoordinate(p1.price + span * FIB_LEVELS[i - 1].r);
            if (ppy != null) { ctx.fillStyle = lv.f; ctx.fillRect(x1, Math.min(py, ppy), x2 - x1, Math.abs(py - ppy)); }
          }
          ctx.strokeStyle = lv.c;
          ctx.lineWidth = (lv.r === 0.5 || lv.r === 0.618) ? 1.5 : 1.0;
          ctx.beginPath(); ctx.moveTo(x1, py); ctx.lineTo(x2, py); ctx.stroke();
          ctx.fillStyle = lv.c;
          ctx.fillText(`${(lv.r * 100).toFixed(1)}% (${pr.toFixed(2)})`, x1 + 6, py - 3);
        }
      }
      ctx.restore();
    });
  }

  /* -------------------------------------------------------------------------
     Right Overlay Drawer (Watchlist / News / Info)
     ------------------------------------------------------------------------- */
  async function renderDrawerPanel(panel) {
    const body = $('tvcDrawerBody');
    $('tvcDrawer').hidden = false;
    state.activePanel = panel;
    document.querySelectorAll('[data-panel]').forEach((b) => b.classList.toggle('active', b.dataset.panel === panel));
    if (panel === 'watch') {
      $('tvcDrawerTitle').textContent = '自選清單';
      body.innerHTML = '<div style="color:#6E7482;font-size:12px;padding:12px">載入自選…</div>';
      try {
        const [w, tv] = await Promise.all([
          fetch('/api/watchlist').then((r) => r.json()),
          fetch('/api/tv/home').then((r) => r.json()),
        ]);
        const list = (w?.items || []).length ? w.items.map((x) => ({ symbol: x.ticker, name: x.name, price: x.current_price, change_pct: x.since_added_pct })) : (tv?.trending?.us_stocks || []);
        body.innerHTML = list.map((it) => `
          <button type="button" class="tvc-w-row${it.symbol === state.symbol ? ' active' : ''}" data-pick="${esc(it.symbol)}">
            <div><strong class="tvc-num">${esc(it.symbol)}</strong><div style="font-size:11px;color:#6E7482">${esc(it.name || '')}</div></div>
            <div style="text-align:right" class="tvc-num">
              <div>${fmtNum(it.price)}</div>
              <div class="${(it.change_pct || 0) >= 0 ? 'tvc-up' : 'tvc-down'}" style="font-size:11px">${it.change_pct != null ? `${it.change_pct >= 0 ? '+' : ''}${Number(it.change_pct).toFixed(2)}%` : '--'}</div>
            </div>
          </button>
        `).join('');
      } catch {}
    } else if (panel === 'news') {
      $('tvcDrawerTitle').textContent = `${state.symbol} 即時資訊`;
      body.innerHTML = '<div style="color:#6E7482;font-size:12px;padding:12px">載入相關快訊…</div>';
      try {
        const d = await fetch(`/api/pro/intel/${encodeURIComponent(state.symbol)}`).then((r) => r.json());
        body.innerHTML = (d.news || []).map((n) => `
          <article class="tvc-news-item">
            <h4>${esc(n.title)}</h4>
            <small>${esc(n.source)} · ${esc(n.published_at)}</small>
            <p>${esc(n.summary || '')}</p>
          </article>
        `).join('') || '<div style="color:#6E7482;font-size:12px;padding:12px">暫無關聯快訊</div>';
      } catch {}
    } else if (panel === 'info') {
      $('tvcDrawerTitle').textContent = `${state.symbol} 標的簡況`;
      body.innerHTML = '<div style="color:#6E7482;font-size:12px;padding:12px">載入估值簡況…</div>';
      try {
        const q = await fetch(`/api/pro/quote/${encodeURIComponent(state.symbol)}`).then((r) => r.json());
        const v = q.valuation || {};
        body.innerHTML = `
          <div style="margin-bottom:12px">
            <div style="font-size:13px;color:#8B94A5">${esc(q.name)}</div>
            <div class="tvc-num" style="font-size:26px;font-weight:700;margin-top:2px">${fmtNum(q.quote?.price)}</div>
            <div class="tvc-num ${(q.quote?.change_pct || 0) >= 0 ? 'tvc-up' : 'tvc-down'}" style="font-size:12.5px">${q.quote?.change_pct != null ? `${q.quote.change_pct >= 0 ? '+' : ''}${q.quote.change_pct}%` : '--'}</div>
          </div>
          <div class="tvc-kv-grid">
            <div class="tvc-kv"><small>總市值</small><strong>${fmtBig(v.market_cap)}</strong></div>
            <div class="tvc-kv"><small>P/E (TTM)</small><strong>${fmtNum(v.pe_trailing)}</strong></div>
            <div class="tvc-kv"><small>預期 P/E</small><strong>${fmtNum(v.pe_forward)}</strong></div>
            <div class="tvc-kv"><small>PB</small><strong>${fmtNum(v.pb)}</strong></div>
            <div class="tvc-kv"><small>52週最高</small><strong>${fmtNum(v.week52_high)}</strong></div>
            <div class="tvc-kv"><small>52週最低</small><strong>${fmtNum(v.week52_low)}</strong></div>
            <div class="tvc-kv"><small>主力淨流入</small><strong>${fmtBig(q.capital_flow?.net_inflow)}</strong></div>
            <div class="tvc-kv"><small>營收增速</small><strong>${v.rev_yoy != null ? `${v.rev_yoy}%` : '--'}</strong></div>
          </div>
        `;
      } catch {}
    }
  }

  /* -------------------------------------------------------------------------
     Bindings
     ------------------------------------------------------------------------- */
  function openSearch() {
    $('tvcSearchModal').hidden = false;
    $('tvcSearchInput').value = '';
    $('tvcSearchInput').focus();
    runSearch('');
  }
  async function runSearch(q) {
    try {
      const d = await fetch(`/api/pro/search?q=${encodeURIComponent(q)}&limit=20`).then((r) => r.json());
      $('tvcSearchList').innerHTML = (d.items || []).map((it) => `
        <button type="button" class="tvc-sr-row" data-pick="${esc(it.ticker)}">
          <div><strong class="tvc-num">${esc(it.ticker)}</strong> <span style="color:#8B94A5;font-size:12.5px;margin-left:6px">${esc(it.name)}</span></div>
          <span class="tvc-sr-pill">${esc(it.market)}</span>
        </button>
      `).join('');
    } catch {}
  }

  function bindEvents() {
    $('tvcSymBtn').addEventListener('click', openSearch);
    $('tvcSearchClose').addEventListener('click', () => { $('tvcSearchModal').hidden = true; });
    $('tvcSearchModal').addEventListener('click', (e) => { if (e.target === $('tvcSearchModal')) $('tvcSearchModal').hidden = true; });
    let stT;
    $('tvcSearchInput').addEventListener('input', (e) => {
      clearTimeout(stT);
      stT = setTimeout(() => runSearch(e.target.value.trim()), 150);
    });
    $('tvcSearchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.value.trim()) {
        $('tvcSearchModal').hidden = true;
        loadSymbol(e.target.value.trim().toUpperCase());
      }
    });

    document.addEventListener('click', (e) => {
      const pick = e.target.closest('[data-pick]');
      if (pick) {
        $('tvcSearchModal').hidden = true;
        loadSymbol(pick.dataset.pick);
        return;
      }
      if (!e.target.closest('.tvc-pop-wrap')) {
        $('tvcIndPop').hidden = true;
        $('tvcMenuPop').hidden = true;
      }
    });

    // Timeframes
    document.querySelectorAll('[data-tf]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('[data-tf]').forEach((x) => x.classList.toggle('active', x === b));
        loadSymbol(state.symbol, b.dataset.tf, false);
      });
    });

    // Chart style
    document.querySelectorAll('[data-style]').forEach((b) => {
      b.addEventListener('click', () => {
        state.style = b.dataset.style;
        document.querySelectorAll('[data-style]').forEach((x) => x.classList.toggle('active', x === b));
        renderMainSeries();
      });
    });

    // Popovers
    $('tvcIndBtn').addEventListener('click', (e) => { e.stopPropagation(); $('tvcIndPop').hidden = !$('tvcIndPop').hidden; $('tvcMenuPop').hidden = true; });
    $('tvcMenuBtn').addEventListener('click', (e) => { e.stopPropagation(); $('tvcMenuPop').hidden = !$('tvcMenuPop').hidden; $('tvcIndPop').hidden = true; });
    document.querySelectorAll('[data-ov]').forEach((chk) => {
      chk.addEventListener('change', () => {
        if (chk.checked) state.overlays.add(chk.dataset.ov);
        else state.overlays.delete(chk.dataset.ov);
        renderMainSeries();
      });
    });
    document.querySelectorAll('input[name="tvcSub"]').forEach((r) => {
      r.addEventListener('change', () => { state.subMode = r.value; renderSubPane(); });
    });

    // Color scheme toggle
    $('tvcSchemeBtn').addEventListener('click', () => {
      const cn = document.body.classList.toggle('scheme-cn');
      $('tvcSchemeBtn').textContent = cn ? '紅升綠跌' : '綠升紅跌';
      renderMainSeries();
      renderSubPane();
      redraw();
    });

    // Screenshot PNG
    $('tvcShotBtn').addEventListener('click', () => {
      try {
        const cv = state.mainChart.takeScreenshot();
        const a = document.createElement('a');
        a.href = cv.toDataURL('image/png');
        a.download = `${state.symbol}_${state.tf}.png`;
        a.click();
        toast('已下載圖表截圖 PNG');
      } catch { toast('截圖失敗'); }
    });

    // Fullscreen
    $('tvcFsBtn').addEventListener('click', () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.().catch(() => {});
    });

    // Mobile draw rail toggle
    $('tvcToggleRail').addEventListener('click', () => $('tvcDrawRail').classList.toggle('collapsed'));

    // Bottom range bar
    document.querySelectorAll('#tvcRanges button').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#tvcRanges button').forEach((x) => x.classList.toggle('active', x === b));
        applyRangePreset(b.dataset.rng);
      });
    });

    // Right rail overlay drawers
    document.querySelectorAll('[data-panel]').forEach((b) => {
      b.addEventListener('click', () => {
        const p = b.dataset.panel;
        if (state.activePanel === p && !$('tvcDrawer').hidden) {
          $('tvcDrawer').hidden = true;
          state.activePanel = null;
          b.classList.remove('active');
        } else {
          renderDrawerPanel(p);
        }
      });
    });
    $('tvcDrawerClose').addEventListener('click', () => {
      $('tvcDrawer').hidden = true;
      state.activePanel = null;
      document.querySelectorAll('[data-panel]').forEach((x) => x.classList.remove('active'));
    });

    // Drawing tools
    document.querySelectorAll('[data-tool]').forEach((b) => {
      b.addEventListener('click', () => {
        state.tool = b.dataset.tool;
        state.draft = null;
        document.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('active', x === b));
        $('tvcCanvas').classList.toggle('active', state.tool !== 'cursor');
        updateDrawBadge();
      });
    });
    $('tvcMagnetBtn').addEventListener('click', () => {
      state.magnet = !state.magnet;
      $('tvcMagnetBtn').classList.toggle('active', state.magnet);
      toast(state.magnet ? '磁鐵吸附已開啟' : '磁鐵吸附已關閉');
    });
    $('tvcClearBtn').addEventListener('click', async () => {
      if (!state.drawings.length) return;
      if (!confirm(`清除 ${state.symbol} 全部繪圖？`)) return;
      state.drawings = [];
      redraw();
      updateDrawBadge();
      await fetch(`/api/pro/drawings/${encodeURIComponent(state.symbol)}`, { method: 'DELETE' }).catch(() => {});
      toast('已清空繪圖');
    });

    const cv = $('tvcCanvas');
    cv.addEventListener('pointerdown', (e) => {
      if (state.tool === 'cursor') return;
      const r = cv.getBoundingClientRect();
      const pt = screenToPt(e.clientX - r.left, e.clientY - r.top);
      if (!pt) return;
      if (state.tool === 'text') {
        const txt = window.prompt('輸入文字標註：', '關鍵位');
        if (txt) {
          const d = { id: `d_${Date.now().toString(36)}`, type: 'text', text: txt.trim(), points: [pt] };
          state.drawings.push(d);
          saveDrawing(d);
        }
        state.tool = 'cursor';
        cv.classList.remove('active');
        document.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === 'cursor'));
        redraw(); updateDrawBadge();
        return;
      }
      const need = state.tool === 'hline' ? 1 : 2;
      if (!state.draft) state.draft = { id: `d_${Date.now().toString(36)}`, type: state.tool, points: [pt] };
      else state.draft.points.push(pt);
      if (state.draft.points.length >= need) {
        const fin = state.draft;
        state.draft = null;
        state.drawings.push(fin);
        saveDrawing(fin);
        state.tool = 'cursor';
        cv.classList.remove('active');
        document.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === 'cursor'));
      }
      redraw(); updateDrawBadge();
    });
    cv.addEventListener('pointermove', (e) => {
      if (state.tool === 'cursor' || !state.draft) return;
      const r = cv.getBoundingClientRect();
      state.hoverPt = screenToPt(e.clientX - r.left, e.clientY - r.top);
      redraw();
    });

    window.addEventListener('keydown', (e) => {
      if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
      if (e.key === '/') { e.preventDefault(); openSearch(); }
      else if (e.key === 'Escape') {
        $('tvcSearchModal').hidden = true;
        $('tvcIndPop').hidden = true;
        $('tvcMenuPop').hidden = true;
        state.draft = null;
        state.tool = 'cursor';
        cv.classList.remove('active');
        document.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === 'cursor'));
        redraw(); updateDrawBadge();
      }
    });
  }

  function startClock() {
    const tick = () => {
      const now = new Date();
      const utc8 = new Date(now.getTime() + 8 * 3600 * 1000);
      const hh = String(utc8.getUTCHours()).padStart(2, '0');
      const mm = String(utc8.getUTCMinutes()).padStart(2, '0');
      const ss = String(utc8.getUTCSeconds()).padStart(2, '0');
      $('tvcClock').textContent = `${hh}:${mm}:${ss} (UTC+8)`;
    };
    tick();
    setInterval(tick, 1000);
  }

  initCharts();
  bindEvents();
  startClock();
  resizeAll();
  loadSymbol(parseInitialSymbol(), '1d', false);
})();
