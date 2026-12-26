/* ============================================================================
   Futu Pro Chart & Drawing Engine (Lightweight Charts 4.2.1 + HTML5 Canvas)
   Supports: Full-history candles/area, MA/EMA/BOLL/SAR/VWAP, VOL/MACD/KDJ/RSI,
   Trendline, Ray, HLine, Parallel Channel, Fibonacci Retracement & Extension,
   Elliott 5-Wave (0-1-2-3-4-5), ABC Wave, Rect Zone, Ruler, Text, Magnet Snap
   ============================================================================ */
'use strict';

window.FutuChartEngine = (() => {
  const LS_DRAW_PREFIX = 'fp_drawings_v1_';

  const FIB_RETRACE_LEVELS = [
    { ratio: 0,     color: '#94A3B8', fill: 'rgba(148,163,184,0.06)' },
    { ratio: 0.236, color: '#F59E0B', fill: 'rgba(245,158,11,0.05)' },
    { ratio: 0.382, color: '#38BDF8', fill: 'rgba(56,189,248,0.05)' },
    { ratio: 0.5,   color: '#10B981', fill: 'rgba(16,185,129,0.06)' },
    { ratio: 0.618, color: '#F97316', fill: 'rgba(249,115,22,0.08)' },
    { ratio: 0.786, color: '#A78BFA', fill: 'rgba(167,139,250,0.05)' },
    { ratio: 1,     color: '#94A3B8', fill: 'rgba(148,163,184,0.04)' },
  ];

  const FIB_EXT_LEVELS = [
    { ratio: 0.618, color: '#38BDF8' },
    { ratio: 1.0,   color: '#10B981' },
    { ratio: 1.272, color: '#F59E0B' },
    { ratio: 1.618, color: '#F97316' },
    { ratio: 2.618, color: '#EC4899' },
  ];

  const REQUIRED_PTS = {
    hline: 1,
    text: 1,
    trendline: 2,
    ray: 2,
    fib_retrace: 2,
    rect: 2,
    ruler: 2,
    channel: 3,
    fib_ext: 3,
    elliott_abc: 4,
    elliott5: 6,
  };

  function isLight() {
    return document.documentElement.getAttribute('data-lg-theme') === 'light';
  }
  function isCnScheme() {
    return document.body.classList.contains('scheme-cn');
  }
  function upColor() {
    if (isCnScheme()) return isLight() ? '#DC2626' : '#FF453A';
    return isLight() ? '#0E9F4C' : '#00C853';
  }
  function downColor() {
    if (isCnScheme()) return isLight() ? '#0E9F4C' : '#00C853';
    return isLight() ? '#DC2626' : '#FF453A';
  }
  function themeColors() {
    const lt = isLight();
    return {
      bg: lt ? '#FFFFFF' : '#0A0D14',
      text: lt ? '#334155' : '#9AA6BA',
      grid: lt ? 'rgba(15,23,42,0.065)' : 'rgba(148,163,184,0.09)',
      border: lt ? 'rgba(15,23,42,0.14)' : 'rgba(255,255,255,0.12)',
      crosshair: lt ? 'rgba(15,23,42,0.35)' : 'rgba(226,232,240,0.40)',
    };
  }

  class Engine {
    constructor(opts) {
      this.mainEl = opts.mainEl;
      this.subEl = opts.subEl;
      this.canvas = opts.canvas;
      this.ctx = this.canvas.getContext('2d');
      this.onOhlcHover = opts.onOhlcHover || (() => {});
      this.onLegendUpdate = opts.onLegendUpdate || (() => {});
      this.onDrawChange = opts.onDrawChange || (() => {});
      this.onSubLegend = opts.onSubLegend || (() => {});

      this.ticker = 'NVDA';
      this.timeframe = '1d';
      this.bars = [];
      this.barIdxByTime = new Map();
      this.indicators = {};
      this.overlays = new Set(['MA']);
      this.subPane = 'VOL'; // VOL | MACD | KDJ | RSI

      this.tool = 'cursor';
      this.magnet = true;
      this.drawings = [];
      this.draft = null;
      this.hoverPt = null;
      this.selectedId = null;
      this.dragState = null; // { id, ptIdx }
      this.syncingRange = false;

      this.mainChart = null;
      this.subChart = null;
      this.mainSeries = null;
      this.overlaySeries = {};
      this.subSeriesList = [];

      this._initCharts();
      this._bindCanvas();
      this._observeResize();

      window.addEventListener('lg-theme-change', () => this.applyTheme());
      window.addEventListener('fp-scheme-change', () => this.applyTheme());
    }

    _initCharts() {
      const tc = themeColors();
      const baseOpts = (showTime) => ({
        layout: {
          background: { type: 'solid', color: tc.bg },
          textColor: tc.text,
          fontFamily: '"SF Mono","IBM Plex Mono",ui-monospace,monospace',
          fontSize: 11,
        },
        grid: {
          vertLines: { color: tc.grid },
          horzLines: { color: tc.grid },
        },
        crosshair: {
          mode: LightweightCharts.CrosshairMode.Normal,
          vertLine: { color: tc.crosshair, width: 1, style: 2, labelBackgroundColor: '#1E293B' },
          horzLine: { color: tc.crosshair, width: 1, style: 2, labelBackgroundColor: '#1E293B' },
        },
        rightPriceScale: {
          borderColor: tc.border,
          scaleMargins: { top: 0.10, bottom: 0.12 },
        },
        timeScale: {
          borderColor: tc.border,
          timeVisible: true,
          secondsVisible: false,
          visible: showTime,
          rightOffset: 8,
        },
        handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true },
      });

      this.mainChart = LightweightCharts.createChart(this.mainEl, baseOpts(false));
      this.subChart = LightweightCharts.createChart(this.subEl, baseOpts(true));

      this.mainChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (!range || this.syncingRange) return;
        this.syncingRange = true;
        try { this.subChart.timeScale().setVisibleLogicalRange(range); } catch {}
        this.syncingRange = false;
        this.redrawOverlay();
      });
      this.subChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (!range || this.syncingRange) return;
        this.syncingRange = true;
        try { this.mainChart.timeScale().setVisibleLogicalRange(range); } catch {}
        this.syncingRange = false;
        this.redrawOverlay();
      });

      this.mainChart.subscribeCrosshairMove((param) => {
        if (!param || param.time === undefined || !this.bars.length) {
          this.onOhlcHover(this.bars[this.bars.length - 1] || null);
          return;
        }
        const idx = this.barIdxByTime.get(this._timeKey(param.time));
        if (idx !== undefined) {
          this.onOhlcHover(this.bars[idx]);
        }
      });
    }

    _timeKey(t) {
      if (t && typeof t === 'object' && 'year' in t) {
        return `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
      }
      return String(t);
    }

    _observeResize() {
      const ro = new ResizeObserver(() => {
        const mw = this.mainEl.clientWidth;
        const mh = this.mainEl.clientHeight;
        const sw = this.subEl.clientWidth;
        const sh = this.subEl.clientHeight;
        if (mw > 0 && mh > 0) {
          this.mainChart.applyOptions({ width: mw, height: mh });
          const dpr = window.devicePixelRatio || 1;
          this.canvas.width = Math.round(mw * dpr);
          this.canvas.height = Math.round(mh * dpr);
          this.canvas.style.width = `${mw}px`;
          this.canvas.style.height = `${mh}px`;
          this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
        if (sw > 0 && sh > 0) {
          this.subChart.applyOptions({ width: sw, height: sh });
        }
        this.redrawOverlay();
      });
      ro.observe(this.mainEl);
      ro.observe(this.subEl);
    }

    applyTheme() {
      const tc = themeColors();
      const opts = {
        layout: { background: { type: 'solid', color: tc.bg }, textColor: tc.text },
        grid: { vertLines: { color: tc.grid }, horzLines: { color: tc.grid } },
        rightPriceScale: { borderColor: tc.border },
        timeScale: { borderColor: tc.border },
      };
      this.mainChart.applyOptions(opts);
      this.subChart.applyOptions(opts);
      if (this.bars.length) {
        this._renderSeries();
        this._renderSubPane();
      }
      this.redrawOverlay();
    }

    setData(payload) {
      this.ticker = payload.ticker || this.ticker;
      this.timeframe = payload.timeframe || '1d';
      this.bars = payload.bars || [];
      this.indicators = payload.indicators || {};
      this.barIdxByTime = new Map();
      this.bars.forEach((b, i) => this.barIdxByTime.set(this._timeKey(b.time), i));

      this._renderSeries();
      this._renderSubPane();

      // Default view window: last ~160 bars on daily+, full intraday otherwise
      const n = this.bars.length;
      if (n > 0) {
        const isMin = this.timeframe === '1d_min' || this.timeframe === '5d_min';
        const fromIdx = isMin ? 0 : Math.max(0, n - (n > 200 ? 180 : n));
        try {
          this.mainChart.timeScale().setVisibleLogicalRange({ from: fromIdx, to: n + 6 });
          this.subChart.timeScale().setVisibleLogicalRange({ from: fromIdx, to: n + 6 });
        } catch {
          this.mainChart.timeScale().fitContent();
        }
        this.onOhlcHover(this.bars[n - 1]);
      }

      this._rebindDrawingIndices();
      this.redrawOverlay();
    }

    _clearSeries(chart, list) {
      list.forEach((s) => {
        try { chart.removeSeries(s); } catch {}
      });
      list.length = 0;
    }

    _renderSeries() {
      if (this.mainSeries) {
        try { this.mainChart.removeSeries(this.mainSeries); } catch {}
        this.mainSeries = null;
      }
      Object.values(this.overlaySeries).forEach((s) => {
        try { this.mainChart.removeSeries(s); } catch {}
      });
      this.overlaySeries = {};

      if (!this.bars.length) return;
      const isArea = this.timeframe === '1d_min' || this.timeframe === '5d_min';
      const up = upColor();
      const dn = downColor();

      if (isArea) {
        this.mainSeries = this.mainChart.addAreaSeries({
          topColor: 'rgba(77,163,255,0.28)',
          bottomColor: 'rgba(77,163,255,0.01)',
          lineColor: '#4DA3FF',
          lineWidth: 2,
        });
        this.mainSeries.setData(this.bars.map((b) => ({ time: b.time, value: b.close })));
      } else {
        this.mainSeries = this.mainChart.addCandlestickSeries({
          upColor: up,
          downColor: dn,
          borderUpColor: up,
          borderDownColor: dn,
          wickUpColor: up,
          wickDownColor: dn,
        });
        this.mainSeries.setData(this.bars);
      }

      const legendParts = [];
      const addLine = (key, data, color, label, lineWidth = 1.4, lineStyle = 0) => {
        if (!data || !data.length) return;
        const s = this.mainChart.addLineSeries({
          color,
          lineWidth,
          lineStyle,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
        s.setData(data);
        this.overlaySeries[key] = s;
        const lv = data[data.length - 1]?.value;
        legendParts.push(`<span style="color:${color}">${label}: ${lv != null ? lv : '--'}</span>`);
      };

      if (this.overlays.has('MA') && !isArea) {
        addLine('ma5', this.indicators.ma?.ma5, '#F59E0B', 'MA5', 1.2);
        addLine('ma10', this.indicators.ma?.ma10, '#38BDF8', 'MA10', 1.2);
        addLine('ma20', this.indicators.ma?.ma20, '#E879F9', 'MA20', 1.3);
        addLine('ma60', this.indicators.ma?.ma60, '#2DD4BF', 'MA60', 1.4);
      }
      if (this.overlays.has('EMA') && !isArea) {
        addLine('ema12', this.indicators.ema?.ema12, '#60A5FA', 'EMA12', 1.3);
        addLine('ema26', this.indicators.ema?.ema26, '#FB923C', 'EMA26', 1.3);
      }
      if (this.overlays.has('BOLL') && !isArea) {
        addLine('boll_u', this.indicators.boll?.upper, '#A78BFA', 'BOLL-U', 1.1, 2);
        addLine('boll_m', this.indicators.boll?.mid, '#FDE047', 'BOLL-M', 1.1);
        addLine('boll_l', this.indicators.boll?.lower, '#A78BFA', 'BOLL-L', 1.1, 2);
      }
      if (this.overlays.has('SAR') && !isArea && (this.indicators.sar || []).length) {
        const s = this.mainChart.addLineSeries({
          color: '#F472B6',
          lineWidth: 0,
          lineVisible: false,
          pointMarkersVisible: true,
          pointMarkersRadius: 2,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        s.setData(this.indicators.sar);
        this.overlaySeries.sar = s;
        legendParts.push(`<span style="color:#F472B6">SAR</span>`);
      }
      if (this.overlays.has('VWAP')) {
        addLine('vwap', this.indicators.vwap, '#FACC15', 'VWAP', 1.4, 2);
      }
      this.onLegendUpdate(legendParts.join(''));
    }

    _renderSubPane() {
      this._clearSeries(this.subChart, this.subSeriesList);
      if (!this.bars.length) return;
      const up = upColor();
      const dn = downColor();
      const upAlpha = isCnScheme() ? 'rgba(255,69,58,0.58)' : 'rgba(0,200,83,0.58)';
      const dnAlpha = isCnScheme() ? 'rgba(0,200,83,0.58)' : 'rgba(255,69,58,0.58)';

      if (this.subPane === 'VOL') {
        const s = this.subChart.addHistogramSeries({
          priceFormat: { type: 'volume' },
          priceScaleId: 'right',
        });
        s.setData(this.bars.map((b) => ({
          time: b.time,
          value: b.volume,
          color: b.close >= b.open ? upAlpha : dnAlpha,
        })));
        this.subSeriesList.push(s);
        const lv = this.bars[this.bars.length - 1]?.volume ?? 0;
        this.onSubLegend(`VOL: ${lv.toLocaleString('en-US')}`);
      } else if (this.subPane === 'MACD') {
        const m = this.indicators.macd || {};
        const h = this.subChart.addHistogramSeries({ priceScaleId: 'right' });
        h.setData((m.hist || []).map((p) => ({
          time: p.time,
          value: p.value,
          color: p.value >= 0 ? upAlpha : dnAlpha,
        })));
        const d1 = this.subChart.addLineSeries({ color: '#F59E0B', lineWidth: 1.3, priceLineVisible: false });
        d1.setData(m.dif || []);
        const d2 = this.subChart.addLineSeries({ color: '#38BDF8', lineWidth: 1.3, priceLineVisible: false });
        d2.setData(m.dea || []);
        this.subSeriesList.push(h, d1, d2);
        const difL = m.dif?.[m.dif.length - 1]?.value ?? '--';
        const deaL = m.dea?.[m.dea.length - 1]?.value ?? '--';
        this.onSubLegend(`MACD(12,26,9) <span style="color:#F59E0B">DIF:${difL}</span> <span style="color:#38BDF8">DEA:${deaL}</span>`);
      } else if (this.subPane === 'KDJ') {
        const k = this.indicators.kdj || {};
        const sk = this.subChart.addLineSeries({ color: '#F59E0B', lineWidth: 1.3, priceLineVisible: false });
        const sd = this.subChart.addLineSeries({ color: '#38BDF8', lineWidth: 1.3, priceLineVisible: false });
        const sj = this.subChart.addLineSeries({ color: '#E879F9', lineWidth: 1.2, priceLineVisible: false });
        sk.setData(k.k || []);
        sd.setData(k.d || []);
        sj.setData(k.j || []);
        this.subSeriesList.push(sk, sd, sj);
        this.onSubLegend(`KDJ(9,3,3) <span style="color:#F59E0B">K:${k.k?.at(-1)?.value ?? '--'}</span> <span style="color:#38BDF8">D:${k.d?.at(-1)?.value ?? '--'}</span> <span style="color:#E879F9">J:${k.j?.at(-1)?.value ?? '--'}</span>`);
      } else if (this.subPane === 'RSI') {
        const r = this.indicators.rsi || {};
        const r6 = this.subChart.addLineSeries({ color: '#F59E0B', lineWidth: 1.3, priceLineVisible: false });
        const r12 = this.subChart.addLineSeries({ color: '#38BDF8', lineWidth: 1.3, priceLineVisible: false });
        const r24 = this.subChart.addLineSeries({ color: '#A78BFA', lineWidth: 1.2, priceLineVisible: false });
        r6.setData(r.rsi6 || []);
        r12.setData(r.rsi12 || []);
        r24.setData(r.rsi24 || []);
        this.subSeriesList.push(r6, r12, r24);
        this.onSubLegend(`RSI <span style="color:#F59E0B">6:${r.rsi6?.at(-1)?.value ?? '--'}</span> <span style="color:#38BDF8">12:${r.rsi12?.at(-1)?.value ?? '--'}</span> <span style="color:#A78BFA">24:${r.rsi24?.at(-1)?.value ?? '--'}</span>`);
      }
      // Keep synced range
      const rng = this.mainChart.timeScale().getVisibleLogicalRange();
      if (rng) {
        this.syncingRange = true;
        try { this.subChart.timeScale().setVisibleLogicalRange(rng); } catch {}
        this.syncingRange = false;
      }
    }

    toggleOverlay(name) {
      if (this.overlays.has(name)) this.overlays.delete(name);
      else this.overlays.add(name);
      this._renderSeries();
      return this.overlays.has(name);
    }

    setSubPane(name) {
      this.subPane = name;
      this._renderSubPane();
    }

    // -------------------------------------------------------------------------
    // Drawing Persistence & Coordinate Mapping
    // -------------------------------------------------------------------------
    async loadDrawings(ticker) {
      this.ticker = ticker;
      let items = [];
      try {
        const res = await fetch(`/api/pro/drawings/${encodeURIComponent(ticker)}`).then((r) => r.json());
        if (res && res.ok && Array.isArray(res.items)) items = res.items;
      } catch {}
      if (!items.length) {
        try {
          const local = JSON.parse(localStorage.getItem(LS_DRAW_PREFIX + ticker) || '[]');
          if (Array.isArray(local)) items = local;
        } catch {}
      }
      this.drawings = items;
      this._rebindDrawingIndices();
      this.redrawOverlay();
      this.onDrawChange(this.drawings.length);
    }

    _mirrorLocal() {
      try {
        localStorage.setItem(LS_DRAW_PREFIX + this.ticker, JSON.stringify(this.drawings));
      } catch {}
    }

    async _persistDrawing(d) {
      this._mirrorLocal();
      try {
        await fetch(`/api/pro/drawings/${encodeURIComponent(this.ticker)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(d),
        });
      } catch {}
      this.onDrawChange(this.drawings.length);
    }

    async deleteDrawing(id) {
      this.drawings = this.drawings.filter((d) => d.id !== id);
      if (this.selectedId === id) this.selectedId = null;
      this._mirrorLocal();
      this.redrawOverlay();
      try {
        await fetch(`/api/pro/drawings/${encodeURIComponent(this.ticker)}/${encodeURIComponent(id)}`, { method: 'DELETE' });
      } catch {}
      this.onDrawChange(this.drawings.length);
    }

    async undoLast() {
      if (this.draft) { this.draft = null; this.redrawOverlay(); return; }
      const last = this.drawings[this.drawings.length - 1];
      if (last) await this.deleteDrawing(last.id);
    }

    async clearAll() {
      this.drawings = [];
      this.draft = null;
      this.selectedId = null;
      this._mirrorLocal();
      this.redrawOverlay();
      try {
        await fetch(`/api/pro/drawings/${encodeURIComponent(this.ticker)}`, { method: 'DELETE' });
      } catch {}
      this.onDrawChange(0);
    }

    setTool(toolName) {
      this.tool = toolName;
      this.draft = null;
      this.canvas.classList.toggle('drawing-active', toolName !== 'cursor');
      this.redrawOverlay();
    }

    toggleMagnet() {
      this.magnet = !this.magnet;
      return this.magnet;
    }

    _rebindDrawingIndices() {
      if (!this.bars.length) return;
      this.drawings.forEach((d) => {
        (d.points || []).forEach((pt) => {
          if (pt.time != null) {
            const hit = this.barIdxByTime.get(this._timeKey(pt.time));
            if (hit !== undefined) pt.idx = hit;
          }
          if (pt.idx == null) pt.idx = Math.max(0, this.bars.length - 10);
        });
      });
    }

    _ptToScreen(pt) {
      if (!this.mainSeries || pt == null) return null;
      const idx = pt.idx != null ? pt.idx : (pt.time != null ? this.barIdxByTime.get(this._timeKey(pt.time)) : null);
      if (idx == null) return null;
      const x = this.mainChart.timeScale().logicalToCoordinate(idx);
      const y = this.mainSeries.priceToCoordinate(pt.price);
      if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
      return { x, y };
    }

    _screenToPt(x, y) {
      if (!this.mainSeries || !this.bars.length) return null;
      let logIdx = this.mainChart.timeScale().coordinateToLogical(x);
      let price = this.mainSeries.coordinateToPrice(y);
      if (logIdx == null || price == null) return null;
      const rIdx = Math.round(logIdx);
      const clampedIdx = Math.max(0, Math.min(this.bars.length - 1, rIdx));
      const bar = this.bars[clampedIdx];
      if (this.magnet && bar && rIdx >= 0 && rIdx < this.bars.length) {
        const cands = [bar.high, bar.low, bar.open, bar.close];
        let best = cands[0];
        let bestDist = Infinity;
        for (const c of cands) {
          const cy = this.mainSeries.priceToCoordinate(c);
          if (cy != null && Math.abs(cy - y) < bestDist) {
            bestDist = Math.abs(cy - y);
            best = c;
          }
        }
        if (bestDist <= 22) price = best;
      }
      return {
        idx: rIdx,
        time: bar && rIdx >= 0 && rIdx < this.bars.length ? bar.time : null,
        price: Number(price.toFixed(price < 5 ? 3 : 2)),
      };
    }

    _bindCanvas() {
      const c = this.canvas;
      c.addEventListener('pointerdown', (e) => {
        if (this.tool === 'cursor') return;
        const rect = c.getBoundingClientRect();
        const pt = this._screenToPt(e.clientX - rect.left, e.clientY - rect.top);
        if (!pt) return;

        if (this.tool === 'text') {
          const txt = window.prompt('輸入圖表標註文字：', '關鍵支撐');
          if (!txt) { this.setTool('cursor'); return; }
          const d = { id: `d_${Date.now().toString(36)}`, type: 'text', timeframe: 'ALL', text: txt.trim(), points: [pt] };
          this.drawings.push(d);
          this._persistDrawing(d);
          this.redrawOverlay();
          this.setTool('cursor');
          return;
        }

        if (!this.draft) {
          this.draft = { id: `d_${Date.now().toString(36)}`, type: this.tool, timeframe: 'ALL', points: [pt] };
        } else {
          this.draft.points.push(pt);
        }

        const need = REQUIRED_PTS[this.tool] || 2;
        if (this.draft.points.length >= need) {
          const fin = this.draft;
          this.draft = null;
          this.drawings.push(fin);
          this.selectedId = fin.id;
          this._persistDrawing(fin);
          this.setTool('cursor');
        }
        this.redrawOverlay();
      });

      c.addEventListener('pointermove', (e) => {
        if (this.tool === 'cursor') return;
        const rect = c.getBoundingClientRect();
        this.hoverPt = this._screenToPt(e.clientX - rect.left, e.clientY - rect.top);
        if (this.draft) this.redrawOverlay();
      });

      // Allow selecting & deleting drawn objects cleanly in cursor mode via mainEl double-click
      this.mainEl.addEventListener('click', (e) => {
        if (this.tool !== 'cursor' || !this.drawings.length) return;
        const rect = this.mainEl.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        let hitId = null;
        for (let i = this.drawings.length - 1; i >= 0; i -= 1) {
          const d = this.drawings[i];
          for (const pt of d.points || []) {
            const s = this._ptToScreen(pt);
            if (s && Math.hypot(s.x - mx, s.y - my) < 12) { hitId = d.id; break; }
          }
          if (hitId) break;
        }
        if (hitId !== this.selectedId) {
          this.selectedId = hitId;
          this.redrawOverlay();
        }
      });

      window.addEventListener('keydown', (e) => {
        if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
        if (e.key === 'Escape') {
          this.draft = null;
          this.setTool('cursor');
          this.selectedId = null;
          this.redrawOverlay();
        } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedId) {
          e.preventDefault();
          this.deleteDrawing(this.selectedId);
        } else if (e.key === 'Enter' && this.draft && this.draft.points.length >= 2) {
          const fin = this.draft;
          this.draft = null;
          this.drawings.push(fin);
          this._persistDrawing(fin);
          this.setTool('cursor');
          this.redrawOverlay();
        }
      });
    }

    redrawOverlay() {
      const ctx = this.ctx;
      const w = this.mainEl.clientWidth;
      const h = this.mainEl.clientHeight;
      if (!w || !h) return;
      ctx.clearRect(0, 0, w, h);
      const plotW = Math.max(40, w - 66); // keep right price axis clean

      const list = [...this.drawings];
      if (this.draft) {
        const preview = { ...this.draft, points: this.hoverPt ? [...this.draft.points, this.hoverPt] : [...this.draft.points] };
        list.push(preview);
      }

      list.forEach((d) => {
        const isSel = d.id === this.selectedId;
        const pts = (d.points || []).map((p) => this._ptToScreen(p)).filter(Boolean);
        if (!pts.length) return;
        ctx.save();
        ctx.font = '600 10.5px "SF Mono","IBM Plex Mono",monospace';

        if (d.type === 'hline') {
          const p0 = d.points[0];
          const s0 = pts[0];
          ctx.strokeStyle = isSel ? '#FF9F0A' : '#38BDF8';
          ctx.lineWidth = isSel ? 2 : 1.5;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(0, s0.y);
          ctx.lineTo(plotW, s0.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = isSel ? '#FF9F0A' : '#0284C7';
          ctx.fillRect(plotW - 58, s0.y - 9, 56, 18);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(String(p0.price), plotW - 53, s0.y + 4);
        } else if (d.type === 'text') {
          const s0 = pts[0];
          const txt = d.text || '註解';
          const tw = ctx.measureText(txt).width + 12;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
          ctx.strokeStyle = isSel ? '#FF9F0A' : '#38BDF8';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(s0.x, s0.y - 22, tw, 20, 5);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#F8FAFC';
          ctx.fillText(txt, s0.x + 6, s0.y - 9);
        } else if (d.type === 'trendline' && pts.length >= 2) {
          ctx.strokeStyle = isSel ? '#FF9F0A' : '#60A5FA';
          ctx.lineWidth = isSel ? 2.4 : 1.8;
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          ctx.lineTo(pts[1].x, pts[1].y);
          ctx.stroke();
        } else if (d.type === 'ray' && pts.length >= 2) {
          const dx = pts[1].x - pts[0].x;
          const dy = pts[1].y - pts[0].y;
          const scale = dx !== 0 ? Math.max(1, (plotW - pts[0].x) / dx) : 20;
          ctx.strokeStyle = isSel ? '#FF9F0A' : '#38BDF8';
          ctx.lineWidth = isSel ? 2.4 : 1.8;
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          ctx.lineTo(pts[0].x + dx * scale, pts[0].y + dy * scale);
          ctx.stroke();
        } else if (d.type === 'channel' && pts.length >= 2) {
          const [a, b, c] = pts;
          ctx.strokeStyle = '#60A5FA';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          if (c) {
            const dy = c.y - (a.y + (b.y - a.y) * ((c.x - a.x) / (b.x - a.x || 1)));
            ctx.fillStyle = 'rgba(56, 189, 248, 0.11)';
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.lineTo(b.x, b.y + dy);
            ctx.lineTo(a.x, a.y + dy);
            ctx.closePath();
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(a.x, a.y + dy);
            ctx.lineTo(b.x, b.y + dy);
            ctx.stroke();
          }
        } else if (d.type === 'rect' && pts.length >= 2) {
          const x = Math.min(pts[0].x, pts[1].x);
          const y = Math.min(pts[0].y, pts[1].y);
          const rw = Math.abs(pts[1].x - pts[0].x);
          const rh = Math.abs(pts[1].y - pts[0].y);
          ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
          ctx.strokeStyle = isSel ? '#FF9F0A' : '#38BDF8';
          ctx.lineWidth = 1.4;
          ctx.fillRect(x, y, rw, rh);
          ctx.strokeRect(x, y, rw, rh);
        } else if (d.type === 'ruler' && pts.length >= 2) {
          const p0 = d.points[0];
          const p1 = d.points[1];
          const dp = p1.price - p0.price;
          const pct = p0.price ? (dp / p0.price) * 100 : 0;
          const nb = Math.abs((p1.idx ?? 0) - (p0.idx ?? 0));
          const x = Math.min(pts[0].x, pts[1].x);
          const y = Math.min(pts[0].y, pts[1].y);
          const rw = Math.abs(pts[1].x - pts[0].x);
          const rh = Math.abs(pts[1].y - pts[0].y);
          ctx.fillStyle = dp >= 0 ? 'rgba(0,200,83,0.14)' : 'rgba(255,69,58,0.14)';
          ctx.strokeStyle = dp >= 0 ? upColor() : downColor();
          ctx.setLineDash([4, 3]);
          ctx.fillRect(x, y, rw, rh);
          ctx.strokeRect(x, y, rw, rh);
          ctx.setLineDash([]);
          const lbl = `${dp >= 0 ? '+' : ''}${dp.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${nb}根`;
          const lw = ctx.measureText(lbl).width + 14;
          ctx.fillStyle = dp >= 0 ? '#0E7A3C' : '#B91C1C';
          ctx.beginPath();
          ctx.roundRect(x + rw / 2 - lw / 2, y + rh / 2 - 11, lw, 22, 6);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(lbl, x + rw / 2 - lw / 2 + 7, y + rh / 2 + 4);
        } else if (d.type === 'fib_retrace' && pts.length >= 2) {
          const p0 = d.points[0];
          const p1 = d.points[1];
          const x1 = Math.min(pts[0].x, pts[1].x);
          const x2 = Math.max(plotW, Math.max(pts[0].x, pts[1].x));
          const span = p0.price - p1.price;
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = 'rgba(255,255,255,0.45)';
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          ctx.lineTo(pts[1].x, pts[1].y);
          ctx.stroke();
          ctx.setLineDash([]);
          for (let i = 0; i < FIB_RETRACE_LEVELS.length; i += 1) {
            const lv = FIB_RETRACE_LEVELS[i];
            const pr = p1.price + span * lv.ratio;
            const py = this.mainSeries.priceToCoordinate(pr);
            if (py == null) continue;
            if (i > 0) {
              const prevPr = p1.price + span * FIB_RETRACE_LEVELS[i - 1].ratio;
              const prevPy = this.mainSeries.priceToCoordinate(prevPr);
              if (prevPy != null) {
                ctx.fillStyle = lv.fill;
                ctx.fillRect(x1, Math.min(py, prevPy), x2 - x1, Math.abs(py - prevPy));
              }
            }
            ctx.strokeStyle = lv.color;
            ctx.lineWidth = lv.ratio === 0.618 || lv.ratio === 0.5 ? 1.6 : 1.1;
            ctx.beginPath();
            ctx.moveTo(x1, py);
            ctx.lineTo(x2, py);
            ctx.stroke();
            ctx.fillStyle = lv.color;
            ctx.fillText(`${(lv.ratio * 100).toFixed(1)}% (${pr.toFixed(2)})`, x1 + 6, py - 3);
          }
        } else if (d.type === 'fib_ext' && pts.length >= 2) {
          ctx.strokeStyle = '#F59E0B';
          ctx.lineWidth = 1.4;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
          ctx.stroke();
          ctx.setLineDash([]);
          if (pts.length >= 3) {
            const diff = d.points[1].price - d.points[0].price;
            const base = d.points[2].price;
            const x1 = pts[2].x;
            FIB_EXT_LEVELS.forEach((lv) => {
              const pr = base + diff * lv.ratio;
              const py = this.mainSeries.priceToCoordinate(pr);
              if (py == null) return;
              ctx.strokeStyle = lv.color;
              ctx.lineWidth = lv.ratio === 1.618 ? 1.8 : 1.2;
              ctx.beginPath();
              ctx.moveTo(x1, py);
              ctx.lineTo(plotW, py);
              ctx.stroke();
              ctx.fillStyle = lv.color;
              ctx.fillText(`Ext ${lv.ratio.toFixed(3)} (${pr.toFixed(2)})`, x1 + 6, py - 3);
            });
          }
        } else if ((d.type === 'elliott5' || d.type === 'elliott_abc') && pts.length >= 1) {
          const labels = d.type === 'elliott5' ? ['0', '1', '2', '3', '4', '5'] : ['0', 'A', 'B', 'C'];
          const col = d.type === 'elliott5' ? '#FF9F0A' : '#A78BFA';
          ctx.strokeStyle = col;
          ctx.lineWidth = 2;
          ctx.beginPath();
          pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
          ctx.stroke();
          pts.forEach((p, idx) => {
            const lbl = labels[idx] || String(idx);
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#0A0D14';
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.fillStyle = '#0A0D14';
            ctx.font = '700 10.5px "SF Mono",monospace';
            ctx.fillText(lbl, p.x - 3.3, p.y + 3.8);
          });
        }

        // Control handles on selected drawing
        if (isSel || d === this.draft) {
          pts.forEach((p) => {
            ctx.fillStyle = '#FFFFFF';
            ctx.strokeStyle = '#FF9F0A';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          });
        }
        ctx.restore();
      });
    }
  }

  return { Engine };
})();
