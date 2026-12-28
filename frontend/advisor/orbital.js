(() => {
  "use strict";
  const root = document.getElementById("orbital-quant-root");
  if (!root) return;
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const DPR = () => Math.min(window.devicePixelRatio || 1, 2);

  /* ---------------------------------------------------------------------
     Shared market data feed: ticker ribbon + K-line + subcharts all read
     from the same MarketFeed cache. Uses real /api/pro endpoints first;
     only when unavailable does it fall back to a deterministic shared
     offline series (marked OFFLINE SIM), never mixing sources.
     --------------------------------------------------------------------- */
  const SYMBOLS = {
    NVDA:    { label: "NVDA",    name: "NVIDIA",                 venue: "NASDAQ · PERP", api: "NVDA",   seed: 117, base: 142.84, vol: 0.024 },
    SPX:     { label: "SPX",     name: "S&P 500 Index",          venue: "INDEX · CASH",  api: "SPX",    seed: 223, base: 6048.12, vol: 0.009 },
    "XAU/USD": { label: "XAU/USD", name: "Gold Spot",            venue: "FX · SPOT",     api: "XAUUSD", seed: 337, base: 2642.50, vol: 0.008 },
    SOX:     { label: "SOX",     name: "PHLX Semiconductor",     venue: "INDEX · CASH",  api: "SOX",    seed: 449, base: 5184.90, vol: 0.018 },
  };
  const TF_CONFIG = {
    "1D": { api: "5m",  bars: 78,  label: "1D" },
    "1W": { api: "60m", bars: 65,  label: "1W" },
    "1M": { api: "1d",  bars: 24,  label: "1M" },
    "1Y": { api: "1y",  bars: 260, label: "1Y" },
  };

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function syntheticBars(symKey, tf) {
    const cfg = SYMBOLS[symKey];
    const tfCfg = TF_CONFIG[tf] || TF_CONFIG["1M"];
    const rng = mulberry32(cfg.seed * 31 + tfCfg.bars * 7 + tf.length);
    const n = tfCfg.bars;
    const now = Date.now();
    const stepMs = tf === "1D" ? 5 * 60e3 : tf === "1W" ? 60 * 60e3 : tf === "1M" ? 86400e3 : 86400e3 * 3;
    let price = cfg.base * (0.90 + rng() * 0.12);
    const bars = [];
    const drift = (cfg.base - price) / n;
    for (let i = 0; i < n; i++) {
      const shock = (rng() - 0.5) * 2 * cfg.vol * price;
      const open = price;
      let close = Math.max(0.01, open + drift + shock + (rng() - 0.5) * cfg.vol * price * 0.4);
      if (i === n - 2) close = cfg.base * (1 + (rng() - 0.5) * 0.018);
      if (i === n - 1) close = cfg.base;
      const high = Math.max(open, close) * (1 + rng() * cfg.vol * 0.65);
      const low = Math.min(open, close) * (1 - rng() * cfg.vol * 0.65);
      const vol = Math.round((0.7 + rng() * 1.8) * 1e6 * (cfg.base > 3000 ? 0.22 : 1));
      bars.push({ time: new Date(now - (n - 1 - i) * stepMs).toISOString(), open, high, low, close, volume: vol });
      price = close;
    }
    return bars;
  }

  async function fetchJSON(url, timeout = 6500) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetch(url, { signal: ctl.signal, headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } finally {
      clearTimeout(timer);
    }
  }

  const MarketFeed = {
    summaries: {},
    seriesCache: new Map(),
    active: "NVDA",
    activeTf: "1D",
    async loadSummary(symKey, force = false) {
      const cfg = SYMBOLS[symKey];
      if (!force && this.summaries[symKey] && this.summaries[symKey].loaded) return this.summaries[symKey];
      let summary = {
        symbol: symKey, price: cfg.base, changePct: 0, change: 0, source: "OFFLINE SIM", live: false, name: cfg.name,
      };
      try {
        const q = await fetchJSON(`/api/pro/quote/${encodeURIComponent(cfg.api)}`);
        const quote = q && q.quote ? q.quote : null;
        const qp = quote ? Number(quote.price) : NaN;
        if (quote && Number.isFinite(qp) && qp > 0) {
          summary = {
            symbol: symKey, price: qp,
            change: Number(quote.change || 0),
            changePct: Number(quote.change_pct || 0),
            source: (q.source || "API").toString().toUpperCase(),
            live: true, name: q.name || cfg.name,
          };
        }
      } catch (e) { /* keep shared offline series summary */ }
      if (!summary.live) {
        const bars = syntheticBars(symKey, "1M");
        const last = bars[bars.length - 1], prev = bars[bars.length - 2] || last;
        summary.price = last.close;
        summary.change = last.close - prev.close;
        summary.changePct = prev.close ? (summary.change / prev.close) * 100 : 0;
        summary.source = "OFFLINE SIM";
      }
      summary.loaded = true;
      this.summaries[symKey] = summary;
      return summary;
    },
    async loadSeries(symKey, tf, force = false) {
      const key = symKey + "|" + tf;
      if (!force && this.seriesCache.has(key)) return this.seriesCache.get(key);
      const cfg = SYMBOLS[symKey];
      const tfCfg = TF_CONFIG[tf] || TF_CONFIG["1M"];
      let bars = null, source = "OFFLINE SIM", live = false;
      try {
        const d = await fetchJSON(`/api/pro/kline/${encodeURIComponent(cfg.api)}?tf=${encodeURIComponent(tfCfg.api)}&adjust=qfq`, 7000);
        if (d && d.ok && Array.isArray(d.bars)) {
          const parsed = d.bars.map((b) => ({
            time: b.time, open: Number(b.open), high: Number(b.high), low: Number(b.low),
            close: Number(b.close), volume: Number(b.volume || 0),
          })).filter((b) => Number.isFinite(b.close));
          if (parsed.length >= 8) {
            bars = parsed.slice(-Math.max(tfCfg.bars, Math.min(parsed.length, tfCfg.bars)));
            source = (d.source || "API").toString().toUpperCase();
            live = true;
          }
        }
      } catch (e) { /* fallback below */ }
      if (!bars) bars = syntheticBars(symKey, tf);
      // Ensure the active symbol's ticker summary uses the exact same series last close.
      const last = bars[bars.length - 1], prev = bars[bars.length - 2] || last;
      const out = { bars, source, live, liveLabel: live ? source : "OFFLINE SIM" };
      this.seriesCache.set(key, out);
      if (symKey === this.active) {
        const s = this.summaries[symKey] || { symbol: symKey, name: cfg.name };
        s.price = last.close;
        s.change = last.close - prev.close;
        s.changePct = prev.close ? (s.change / prev.close) * 100 : 0;
        s.source = out.liveLabel;
        s.live = live;
        s.loaded = true;
        this.summaries[symKey] = s;
        renderTicker();
      }
      return out;
    },
  };

  /* ----------------------------- ticker ribbon ----------------------------- */
  function fmtPrice(v, sym) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "—";
    if (sym === "XAU/USD") return n.toFixed(2);
    if (sym === "SPX" || sym === "SOX") return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return n.toFixed(2);
  }
  function fmtPct(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "—";
    return (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
  }
  function fmtTime(v, tf) {
    const raw = String(v == null ? "" : v).trim();
    if (/^\d{9,13}(\.\d+)?$/.test(raw)) {
      const n = Number(raw);
      const d = new Date(n > 1e12 ? n : n * 1000);
      if (!Number.isNaN(d.getTime())) {
        if (tf === "1D" || tf === "1W") {
          const mm = String(d.getMonth() + 1).padStart(2, "0");
          const dd = String(d.getDate()).padStart(2, "0");
          const hh = String(d.getHours()).padStart(2, "0");
          const mi = String(d.getMinutes()).padStart(2, "0");
          return `${mm}-${dd} ${hh}:${mi}`;
        }
        return d.toISOString().slice(0, 10);
      }
    }
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return (tf === "1D" || tf === "1W") ? raw.slice(11, 16) : raw.slice(0, 10);
    return raw.slice(0, 12);
  }
  function renderTicker() {
    const track = $("tickerTrack");
    if (!track) return;
    const keys = Object.keys(SYMBOLS);
    const buildSet = (hidden) => {
      const wrap = document.createElement("div");
      wrap.className = "orbital-ticker-set";
      if (hidden) wrap.setAttribute("aria-hidden", "true");
      keys.forEach((k, idx) => {
        const s = MarketFeed.summaries[k];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "orbital-ticker-item" + (k === MarketFeed.active ? " active" : "");
        btn.dataset.symbol = k;
        btn.title = s && s.live ? (s.source || "LIVE") : "离线推演序列（行情源不可用时）";
        const price = s ? fmtPrice(s.price, k) : "—";
        const pct = s ? fmtPct(s.changePct) : "—";
        const cls = s && Number(s.changePct) < 0 ? "down" : "up";
        btn.innerHTML = `<strong>${k}</strong><span>${price}</span><span class="${cls}">${pct}</span>`;
        btn.addEventListener("click", () => switchSymbol(k));
        wrap.appendChild(btn);
        if (idx < keys.length - 1) {
          const sep = document.createElement("span");
          sep.className = "orbital-ticker-sep"; sep.textContent = "·";
          wrap.appendChild(sep);
        }
      });
      return wrap;
    };
    track.innerHTML = "";
    track.appendChild(buildSet(false));
    track.appendChild(buildSet(true));
  }

  /* ----------------------------- K-line instrument ------------------------- */
  const chartState = {
    bars: [], tf: "1D", symbol: "NVDA", source: "—", hover: null, hoverX: 0, hoverY: 0,
  };
  function ema(values, period) {
    const out = []; let k = 2 / (period + 1), prev = null;
    values.forEach((v) => { prev = prev === null ? v : v * k + prev * (1 - k); out.push(prev); });
    return out;
  }
  function estimateHurstAt(rets) {
    if (rets.length < 8) return 0.5;
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const var1 = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
    if (var1 <= 1e-12) return 0.5;
    const sums = [];
    for (let i = 0; i < rets.length - 1; i += 2) sums.push(rets[i] + rets[i + 1]);
    const m2 = sums.reduce((a, b) => a + b, 0) / Math.max(1, sums.length);
    const var2 = sums.length ? sums.reduce((a, b) => a + (b - m2) ** 2, 0) / sums.length : var1;
    const vr = var2 / (2 * var1);
    const h = 0.5 + 0.5 * Math.log2(Math.max(vr, 1e-6));
    return clamp(h, 0.15, 0.92);
  }
  function computeIndicators(bars) {
    const closes = bars.map((b) => b.close);
    const ema21 = ema(closes, 21);
    const rets = [];
    for (let i = 1; i < closes.length; i++) rets.push(Math.log(closes[i] / Math.max(1e-9, closes[i - 1])));
    const hurst = [];
    for (let i = 0; i < bars.length; i++) {
      const win = rets.slice(Math.max(0, i - 1 - 23), Math.max(1, i));
      hurst.push(estimateHurstAt(win));
    }
    // Hawkes-style self-exciting jump intensity from absolute returns.
    const hawkes = [];
    for (let i = 0; i < bars.length; i++) {
      let lam = 0.18;
      const baseIdx = Math.max(0, i - 1);
      for (let j = 1; j <= Math.min(18, baseIdx + 1); j++) {
        const r = Math.abs(rets[baseIdx - j] || 0);
        lam += Math.exp(-0.26 * j) * r * 38;
      }
      hawkes.push(lam);
    }
    // rolling rough-vol band
    const band = [];
    for (let i = 0; i < bars.length; i++) {
      const win = rets.slice(Math.max(0, i - 12), Math.max(1, i));
      const sd = Math.sqrt(win.reduce((a, b) => a + b * b, 0) / Math.max(1, win.length));
      band.push((sd || 0.01) * closes[i] * 1.25);
    }
    return { ema21, hurst, hawkes, band };
  }
  const chartIndicators = { ema21: [], hurst: [], hawkes: [], band: [] };

  function setupCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * DPR()));
    const h = Math.max(1, Math.round(rect.height * DPR()));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(DPR(), 0, 0, DPR(), 0, 0);
    return { ctx, w: rect.width, h: rect.height };
  }
  function drawKline() {
    const canvas = $("klineCanvas");
    if (!canvas) return;
    const { ctx, w, h } = setupCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    const bars = chartState.bars;
    if (!bars.length) {
      ctx.fillStyle = "rgba(148,163,184,.65)";
      ctx.font = '12px "JetBrains Mono", monospace';
      ctx.fillText("加载市场微结构数据…", 16, h / 2);
      return;
    }
    const pad = { l: 8, r: 74, t: 18, b: 24 };
    const plotW = Math.max(40, w - pad.l - pad.r);
    const plotH = Math.max(40, h - pad.t - pad.b);
    const highs = bars.map((b) => b.high), lows = bars.map((b) => b.low);
    let maxP = Math.max(...highs), minP = Math.min(...lows);
    const span = Math.max(1e-9, maxP - minP); maxP += span * 0.08; minP -= span * 0.08;
    const yOf = (p) => pad.t + (maxP - p) / (maxP - minP) * plotH;
    const xOf = (i) => pad.l + (i + 0.5) / bars.length * plotW;
    const step = plotW / bars.length;
    const bodyW = Math.max(1.2, Math.min(8, step * 0.56));

    // background grid
    ctx.save();
    ctx.strokeStyle = "rgba(148,163,184,.10)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + i * plotH / 4;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + plotW, y); ctx.stroke();
    }
    for (let i = 0; i <= 5; i++) {
      const x = pad.l + i * plotW / 5;
      ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + plotH); ctx.stroke();
    }
    // volume profile (right side)
    const bins = 18, binVol = new Array(bins).fill(0);
    bars.forEach((b) => {
      const idx = clamp(Math.floor((b.close - minP) / (maxP - minP) * bins), 0, bins - 1);
      binVol[idx] += b.volume || 1;
    });
    const maxVol = Math.max(...binVol, 1);
    binVol.forEach((v, i) => {
      const y = pad.t + (bins - 1 - i) / bins * plotH;
      const bw = (v / maxVol) * 58;
      ctx.fillStyle = i === bins - 1 ? "rgba(56,189,248,.20)" : "rgba(56,189,248,.10)";
      ctx.fillRect(pad.l + plotW + 6, y + 1, bw, Math.max(1.5, plotH / bins - 2));
    });

    // rough volatility envelope
    const ind = chartIndicators;
    if (ind.band && ind.band.length === bars.length) {
      ctx.beginPath();
      bars.forEach((b, i) => { const x = xOf(i), y = yOf(b.close + ind.band[i]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      for (let i = bars.length - 1; i >= 0; i--) { const x = xOf(i), y = yOf(bars[i].close - ind.band[i]); ctx.lineTo(x, y); }
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + plotH);
      grad.addColorStop(0, "rgba(56,189,248,.10)");
      grad.addColorStop(1, "rgba(56,189,248,.01)");
      ctx.fillStyle = grad; ctx.fill();
    }

    // candles
    bars.forEach((b, i) => {
      const x = xOf(i), up = b.close >= b.open;
      const col = up ? "#10B981" : "#F43F5E";
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.globalAlpha = 0.82;
      ctx.beginPath(); ctx.moveTo(x, yOf(b.high)); ctx.lineTo(x, yOf(b.low)); ctx.stroke();
      const yO = yOf(b.open), yC = yOf(b.close);
      const top = Math.min(yO, yC), bh = Math.max(1.2, Math.abs(yC - yO));
      ctx.fillRect(x - bodyW / 2, top, bodyW, bh);
      ctx.globalAlpha = 1;
    });

    // EMA21 with glow
    if (ind.ema21 && ind.ema21.length === bars.length) {
      ctx.save();
      ctx.beginPath();
      ind.ema21.forEach((v, i) => { const x = xOf(i), y = yOf(v); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.strokeStyle = "#38BDF8"; ctx.lineWidth = 1.5;
      ctx.shadowColor = "rgba(56,189,248,.85)"; ctx.shadowBlur = 9;
      ctx.stroke(); ctx.restore();
    }

    // Champagne diamond singularity signals
    let lastSignal = -10;
    bars.forEach((b, i) => {
      if (i < 3 || i > bars.length - 4 || i - lastSignal < 16) return;
      const prev = bars[i - 1], next = bars[i + 1];
      const localMin = b.low <= prev.low && b.low <= next.low;
      const localMax = b.high >= prev.high && b.high >= next.high;
      if (!localMin && !localMax) return;
      lastSignal = i;
      const x = xOf(i), y = yOf(localMin ? b.low : b.high) + (localMin ? 9 : -9);
      ctx.save(); ctx.translate(x, y); ctx.rotate(Math.PI / 4);
      ctx.shadowColor = "rgba(245,208,138,.95)"; ctx.shadowBlur = 12;
      ctx.fillStyle = "#F5D08A"; ctx.fillRect(-3, -3, 6, 6);
      ctx.restore();
    });

    // last price line + label
    const last = bars[bars.length - 1];
    const yLast = yOf(last.close);
    ctx.save(); ctx.setLineDash([3, 4]); ctx.strokeStyle = "rgba(226,232,240,.35)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(pad.l, yLast); ctx.lineTo(pad.l + plotW, yLast); ctx.stroke(); ctx.restore();
    const priceTxt = fmtPrice(last.close, chartState.symbol);
    ctx.font = '10px "JetBrains Mono", monospace';
    const tw = ctx.measureText(priceTxt).width;
    ctx.fillStyle = "rgba(56,189,248,.18)"; ctx.strokeStyle = "rgba(56,189,248,.45)";
    ctx.beginPath(); ctx.roundRect(pad.l + plotW + 3, yLast - 9, Math.min(64, tw + 10), 18, 5); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#BAE6FD"; ctx.fillText(priceTxt, pad.l + plotW + 8, yLast + 3.5);

    // axis labels
    ctx.fillStyle = "rgba(148,163,184,.72)"; ctx.font = '9px "JetBrains Mono", monospace';
    for (let i = 0; i <= 4; i++) {
      const p = maxP - i * (maxP - minP) / 4;
      ctx.fillText(fmtPrice(p, chartState.symbol), pad.l + plotW + 6, pad.t + i * plotH / 4 + 3);
    }
    for (let i = 0; i < bars.length; i += Math.max(1, Math.floor(bars.length / 4))) {
      const d = fmtTime(bars[i].time, chartState.tf);
      ctx.fillText(d, clamp(xOf(i) - 16, pad.l, pad.l + plotW - 30), h - 6);
    }

    // crosshair
    if (chartState.hover != null && chartState.hover >= 0 && chartState.hover < bars.length) {
      const i = chartState.hover, b = bars[i], x = xOf(i), y = yOf(b.close);
      ctx.save(); ctx.setLineDash([2, 3]); ctx.strokeStyle = "rgba(226,232,240,.35)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + plotH); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + plotW, y); ctx.stroke();
      ctx.restore();
      ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fillStyle = "#E2E8F0"; ctx.fill();
      const tip = $("klineTooltip");
      if (tip) {
        tip.hidden = false;
        tip.style.left = clamp(x + 12, 8, w - 165) + "px";
        tip.style.top = clamp(y - 10, 8, h - 72) + "px";
        tip.innerHTML = `${fmtTime(b.time, chartState.tf)}<br>O ${fmtPrice(b.open, chartState.symbol)} H ${fmtPrice(b.high, chartState.symbol)}<br>L ${fmtPrice(b.low, chartState.symbol)} C ${fmtPrice(b.close, chartState.symbol)}<br>VOL ${(b.volume || 0).toLocaleString("en-US")}`;
      }
    } else {
      const tip = $("klineTooltip"); if (tip) tip.hidden = true;
    }
  }
  function tfLabelLen(tf) { return tf === "1D" || tf === "1W" ? 16 : 10; }

  function drawSubcharts() {
    const bars = chartState.bars;
    const ind = chartIndicators;
    function drawLine(canvasId, series, color, fillColor, valueEl, fmt) {
      const canvas = $(canvasId); if (!canvas) return;
      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);
      if (!series || !series.length) return;
      const min = Math.min(...series), max = Math.max(...series);
      const span = Math.max(1e-9, max - min);
      const xOf = (i) => 2 + i / Math.max(1, series.length - 1) * (w - 4);
      const yOf = (v) => 5 + (max - v) / span * (h - 10);
      // baseline glow
      ctx.beginPath();
      series.forEach((v, i) => { const x = xOf(i), y = yOf(v); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.lineTo(w - 2, h - 2); ctx.lineTo(2, h - 2); ctx.closePath();
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, fillColor); grad.addColorStop(1, "rgba(6,10,20,0)");
      ctx.fillStyle = grad; ctx.fill();
      ctx.beginPath();
      series.forEach((v, i) => { const x = xOf(i), y = yOf(v); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.strokeStyle = color; ctx.lineWidth = 1.35;
      ctx.shadowColor = color; ctx.shadowBlur = 7; ctx.stroke();
      ctx.shadowBlur = 0;
      const val = series[series.length - 1];
      if (valueEl) valueEl.textContent = fmt(val);
    }
    drawLine("hurstCanvas", ind.hurst, "#F5D08A", "rgba(245,208,138,.10)", $("hurstValue"), (v) => "H = " + Number(v).toFixed(3));
    drawLine("hawkesCanvas", ind.hawkes, "#38BDF8", "rgba(56,189,248,.10)", $("hawkesValue"), (v) => "λ = " + Number(v).toFixed(2));
  }

  function updateKlineHeader() {
    const s = MarketFeed.summaries[chartState.symbol] || {};
    const cfg = SYMBOLS[chartState.symbol];
    $("klineSymbolName").textContent = s.name || cfg.name;
    $("klineVenue").textContent = cfg.venue;
    const priceEl = $("klinePrice"), changeEl = $("klineChange");
    priceEl.textContent = fmtPrice(s.price, chartState.symbol);
    const sign = Number(s.changePct) >= 0 ? "+" : "";
    changeEl.textContent = `${sign}${Number(s.change || 0).toFixed(2)} (${fmtPct(s.changePct)})`;
    changeEl.className = "orbital-mono " + (Number(s.changePct) < 0 ? "down" : "up");
    const badge = $("klineSourceBadge");
    badge.textContent = s.live ? `LIVE · ${s.source || "API"}` : "OFFLINE SIM";
    badge.className = "orbital-source-badge " + (s.live ? "live" : "offline");
  }

  async function loadAndDraw() {
    const sym = chartState.symbol, tf = chartState.tf;
    const out = await MarketFeed.loadSeries(sym, tf);
    chartState.bars = out.bars;
    chartState.source = out.liveLabel;
    Object.assign(chartIndicators, computeIndicators(out.bars));
    // loadSeries already aligned this symbol's summary to the exact last bar close
    updateKlineHeader();
    drawKline();
    drawSubcharts();
  }
  async function switchSymbol(symKey) {
    if (!SYMBOLS[symKey]) return;
    MarketFeed.active = symKey; chartState.symbol = symKey;
    document.querySelectorAll("#symbolTabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.symbol === symKey)));
    updateKlineHeader();
    await loadAndDraw();
  }
  async function switchTimeframe(tf) {
    if (!TF_CONFIG[tf]) return;
    chartState.tf = tf; MarketFeed.activeTf = tf;
    document.querySelectorAll("#timeframeTabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tf === tf)));
    await loadAndDraw();
  }
  function bindKlineEvents() {
    document.querySelectorAll("#symbolTabs button").forEach((b) => b.addEventListener("click", () => switchSymbol(b.dataset.symbol)));
    document.querySelectorAll("#timeframeTabs button").forEach((b) => b.addEventListener("click", () => switchTimeframe(b.dataset.tf)));
    const canvas = $("klineCanvas");
    if (canvas) {
      canvas.addEventListener("mousemove", (ev) => {
        const rect = canvas.getBoundingClientRect();
        const x = ev.clientX - rect.left;
        const padL = 8, padR = 74, plotW = Math.max(40, rect.width - padL - padR);
        const idx = Math.floor((x - padL) / plotW * chartState.bars.length);
        chartState.hover = (idx >= 0 && idx < chartState.bars.length) ? idx : null;
        drawKline();
      });
      canvas.addEventListener("mouseleave", () => { chartState.hover = null; drawKline(); });
    }
    window.addEventListener("resize", () => { drawKline(); drawSubcharts(); });
  }

  /* ---------------------------------------------------------------------
     Three.js WebGL background: 128×128 Riemann wave manifold + 2400 particles
     --------------------------------------------------------------------- */
  function initBackground() {
    if (!window.THREE) { root.classList.add("orbital-webgl-fallback"); return; }
    const canvas = $("riemann-bg-canvas");
    if (!canvas) return;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "high-performance" });
    } catch (e) { root.classList.add("orbital-webgl-fallback"); return; }
    renderer.setPixelRatio(DPR());
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(52, window.innerWidth / window.innerHeight, 0.1, 40);
    camera.position.set(0, 1.35, 5.2);
    camera.lookAt(0, 0.0, 0);
    const uniforms = { uTime: { value: 0 } };
    const vert = `
      uniform float uTime;
      varying vec2 vUv;
      varying float vElev;
      varying vec3 vWorld;
      void main() {
        vUv = uv;
        vec3 p = position;
        float x = p.x, y = p.y;
        float h = 0.62 * sin(x * 1.55 + uTime * 0.34)
                + 0.38 * cos(y * 1.90 - uTime * 0.26)
                + 0.24 * sin((x + y) * 2.55 + uTime * 0.20)
                + 0.16 * sin(x * 4.2 + uTime * 0.45) * cos(y * 3.4 - uTime * 0.36);
        p.z += h;
        vElev = h;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`;
    const frag = `
      uniform float uTime;
      varying vec2 vUv;
      varying float vElev;
      varying vec3 vWorld;
      float gridLine(vec2 uv, float n) {
        vec2 g = abs(fract(uv * n - 0.5) - 0.5) / max(fwidth(uv * n), vec2(1e-5));
        return 1.0 - min(min(g.x, g.y), 1.0);
      }
      void main() {
        float lines = gridLine(vUv, 108.0) * 0.34;
        float topo = 1.0 - smoothstep(0.0, 0.055, abs(fract(vElev * 4.2 - uTime * 0.025) - 0.5));
        float ridge = smoothstep(0.52, 1.25, vElev);
        vec3 deep = vec3(0.018, 0.045, 0.12);
        vec3 mid  = vec3(0.05, 0.22, 0.48);
        vec3 ice  = vec3(0.22, 0.74, 0.97);
        vec3 col = mix(deep, mid, smoothstep(-1.0, 0.55, vElev));
        col = mix(col, ice, ridge * 0.52);
        vec3 gold = vec3(0.96, 0.81, 0.54);
        col = mix(col, gold, smoothstep(0.86, 1.35, vElev) * 0.56);
        col += vec3(0.16, 0.54, 0.92) * (lines + topo * 0.42);
        float edge = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x)
                   * smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.72, vUv.y);
        float alpha = (0.30 + 0.26 * lines + 0.24 * topo + 0.20 * ridge) * edge;
        gl_FragColor = vec4(col, alpha);
      }`;
    const geo = new THREE.PlaneGeometry(9.6, 6.8, 128, 128);
    const mat = new THREE.ShaderMaterial({
      uniforms, vertexShader: vert, fragmentShader: frag,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, extensions: { derivatives: true },
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(0, -1.25, 0);
    scene.add(mesh);

    // 2,400 additive light particles along vector-flow field
    const count = 2400;
    const pos = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 10;
      pos[i * 3 + 1] = (Math.random() - 0.2) * 4.2;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 7;
      seeds[i] = Math.random() * Math.PI * 2;
    }
    const pgeo = new THREE.BufferGeometry();
    pgeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const pmat = new THREE.PointsMaterial({
      color: 0x7dd3fc, size: 0.022, transparent: true, opacity: 0.62,
      depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true,
    });
    const points = new THREE.Points(pgeo, pmat);
    scene.add(points);

    let visible = true, raf = 0;
    const start = performance.now();
    const mouse = { x: 0, y: 0 };
    window.addEventListener("pointermove", (ev) => {
      mouse.x = (ev.clientX / window.innerWidth - 0.5) * 2;
      mouse.y = (ev.clientY / window.innerHeight - 0.5) * 2;
    }, { passive: true });
    const observer = new IntersectionObserver((entries) => {
      visible = entries[0] && entries[0].isIntersecting;
      if (visible) { cancelAnimationFrame(raf); raf = requestAnimationFrame(tick); }
    }, { threshold: 0.01 });
    observer.observe(canvas);
    function tick(now) {
      if (!visible) return;
      const t = (now - start) / 1000;
      uniforms.uTime.value = t;
      // gentle camera parallax
      camera.position.x += (mouse.x * 0.38 - camera.position.x) * 0.025;
      camera.position.y += (1.35 - mouse.y * 0.18 - camera.position.y) * 0.025;
      camera.lookAt(0, 0, 0);
      // flow particles
      const arr = pgeo.attributes.position.array;
      for (let i = 0; i < count; i++) {
        const ix = i * 3;
        arr[ix] += Math.sin(t * 0.22 + seeds[i]) * 0.0018;
        arr[ix + 1] += Math.cos(t * 0.33 + seeds[i]) * 0.0011;
        arr[ix + 2] += 0.0022 + Math.sin(t * 0.17 + seeds[i]) * 0.0012;
        if (arr[ix + 2] > 3.2) arr[ix + 2] = -3.8;
        if (arr[ix + 1] > 2.8) arr[ix + 1] = -0.8;
      }
      pgeo.attributes.position.needsUpdate = true;
      renderer.render(scene, camera);
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    window.addEventListener("resize", () => {
      renderer.setPixelRatio(DPR());
      renderer.setSize(window.innerWidth, window.innerHeight, false);
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
    }, { passive: true });
  }

  /* ---------------------------------------------------------------------
     Quant Lab: 96×96 morphing obsidian glass manifold (4 models, 0.8s blend)
     --------------------------------------------------------------------- */
  const LAB_MODELS = {
    signature: {
      name: "SIGNATURE_VOL_3D · M⁴", title: "路径签名粗糙波动率 × 马利亚万核", badge: "ASYMMETRIC SMILE",
      eq: "\\mathbb{E}\\left[\\exp\\left(\\int_0^T \\sigma_s\\,dW_s\\right)\\right]=\\sum_{n=0}^{\\infty}\\int_{0<t_1<\\cdots<t_n<T}\\mathbb{E}\\!\\left[\\prod_{j=1}^{n}\\sigma_{t_j}\\right]dt_1\\cdots dt_n",
      desc: "以路径签名与马利亚万核刻画粗糙波动率的非对称翘尾结构，重建隐含波动率微笑的局部曲率与尾部奇点。",
      sliders: [["Malliavin Coupling", 0.42], ["Hurst Memory τ", 0.64]],
      hudA: "κ = 0.42 · H = 0.64", hudB: "λ₁ = 2.841", entropy: "S_vN = 1.942 nats",
    },
    ricci: {
      name: "RICCI_FLOW_3D · M⁴", title: "随机里奇流 × 持续同调层论", badge: "CURVATURE DIFFUSION",
      eq: "\\frac{\\partial g_{ij}}{\\partial t}=-2R_{ij}+\\kappa\\nabla_i\\nabla_j\\Phi(\\sigma,\\tau)",
      desc: "将隐含波动率曲面视为黎曼度量并沿归一化里奇流演化，追踪高曲率凸峰扩散拉平与拓扑持续同调特征。",
      sliders: [["Ricci Coupling κ", 0.42], ["Flow Memory τ", 0.64]],
      hudA: "R_ij = -0.0418 · κ = 0.42", hudB: "λ₁ = 2.841", entropy: "S_vN = 1.942 nats",
    },
    mfg: {
      name: "MFG_HJBI_3D · 𝕄²", title: "麦基恩-弗拉索夫平均场博弈 × HJBI", badge: "MEAN-FIELD EQUILIBRIUM",
      eq: "\\begin{aligned}\\partial_t u+\\tfrac12\\sigma^2\\Delta u+H(x,\\nabla u,m)&=0\\\\ -\\partial_t m-\\tfrac12\\sigma^2\\Delta m-\\nabla\\!\\cdot(m\\nabla_p H)&=0\\end{aligned}",
      desc: "刻画连续体交易者在势能谷中的双峰博弈与均衡收敛，HJBI 算子给出最优执行与风险控制的耦合解。",
      sliders: [["Interaction Coupling κ", 0.42], ["Memory Decay τ", 0.64]],
      hudA: "m* = 0.51 · γ = 1.84", hudB: "V* = 0.937", entropy: "S_vN = 1.388 nats",
    },
    schrodinger: {
      name: "SCHRODINGER_BRIDGE · 𝕄²", title: "薛定谔桥最优传输 × 费雪信息几何", badge: "ENTROPIC TRANSPORT",
      eq: "\\inf_{\\pi\\in\\Pi(\\mu_0,\\mu_1)}\\left\\{\\int c(x,y)\\,d\\pi+\\varepsilon\\,\\mathrm{KL}(\\pi\\,\\|\\,\\mu_0\\otimes\\mu_1)\\right\\}",
      desc: "在双高斯分布峰之间以发光测地线流求解熵正则最优传输，费雪信息度量刻画概率路径的局部几何。",
      sliders: [["Transport Coupling κ", 0.42], ["Entropic Memory τ", 0.64]],
      hudA: "W₂ = 0.618 · ε = 0.21", hudB: "I_F = 1.764", entropy: "S_vN = 0.912 nats",
    },
  };

  function initLab() {
    if (!window.THREE) { root.classList.add("orbital-webgl-fallback"); return; }
    const canvas = $("manifoldLabCanvas");
    if (!canvas) return;
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(DPR());
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 30);
    camera.position.set(0, 1.7, 4.9);
    camera.lookAt(0, -0.05, 0);
    const group = new THREE.Group(); scene.add(group);
    const U = {
      uTime: { value: 0 },
      uW: { value: new THREE.Vector4(1, 0, 0, 0) },
      uCoupling: { value: 0.42 },
      uMemory: { value: 0.64 },
    };
    const vert = `
      uniform float uTime;
      uniform vec4 uW;
      uniform float uCoupling;
      uniform float uMemory;
      varying vec2 vUv;
      varying float vElev;
      varying vec3 vWorld;
      float hSignature(vec2 p) {
        float x = p.x, y = p.y;
        return 0.58 * sin(x * 2.25 + 1.25 * exp(-2.6 * x * x) * sin(y * 2.1 + uCoupling * 2.0))
             + 0.30 * cos(y * 2.7 + uTime * 0.12)
             + 0.22 * sin((x - y) * 3.1 + uCoupling * 1.7)
             + 0.14 * sin(x * 5.2 - y * 2.2 + uTime * 0.20);
      }
      float hRicci(vec2 p) {
        float x = p.x, y = p.y;
        float t = uMemory * 1.6;
        float b1 = exp(-2.8 * ((x - 0.26) * (x - 0.26) + (y + 0.10) * (y + 0.10))) / (1.0 + 0.35 * t);
        float b2 = exp(-3.3 * ((x + 0.42) * (x + 0.42) + (y - 0.28) * (y - 0.28))) / (1.0 + 0.25 * t);
        return 0.36 * sin(x * 2.0 + uTime * 0.10) * cos(y * 2.2 - uTime * 0.08)
             + 0.72 * b1 + 0.52 * b2 + 0.10 * sin((x + y) * 3.6);
      }
      float hMfg(vec2 p) {
        float x = p.x, y = p.y;
        float wells = -0.62 * cos(x * 2.5) * cos(y * 2.45);
        float coupling = 0.26 * sin(x * 3.3 + uCoupling * 2.8) * sin(y * 2.8 - uMemory * 2.0);
        float valley = -0.28 * exp(-1.8 * (x * x + y * y));
        return wells + coupling + valley + 0.12 * sin((x - y) * 4.0 + uTime * 0.11);
      }
      float hBridge(vec2 p) {
        float x = p.x, y = p.y;
        float a = exp(-3.7 * ((x - 0.46) * (x - 0.46) + (y - 0.20) * (y - 0.20)));
        float b = exp(-3.7 * ((x + 0.46) * (x + 0.46) + (y + 0.20) * (y + 0.20)));
        float bridge = 0.22 * exp(-1.6 * ((x * 0.4 + y * 0.9) * (x * 0.4 + y * 0.9))) * (1.0 + 0.35 * uMemory);
        return 0.78 * a + 0.78 * b - 0.34 * exp(-2.1 * (x * x + y * y)) + bridge + 0.08 * sin((x + y) * 4.2);
      }
      void main() {
        vUv = uv;
        vec3 p = position;
        vec2 q = p.xy / 2.2;
        float h = uW.x * hSignature(q) + uW.y * hRicci(q) + uW.z * hMfg(q) + uW.w * hBridge(q);
        p.z += h * 0.86;
        vElev = h;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`;
    const frag = `
      uniform float uTime;
      varying vec2 vUv;
      varying float vElev;
      varying vec3 vWorld;
      void main() {
        vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
        vec3 viewDir = normalize(cameraPosition - vWorld);
        float fres = pow(1.0 - max(dot(n, viewDir), 0.0), 2.1);
        vec3 base = mix(vec3(0.025, 0.065, 0.14), vec3(0.06, 0.22, 0.42), smoothstep(-0.9, 0.9, vElev));
        float rim = smoothstep(0.42, 1.25, vElev);
        vec3 col = mix(base, vec3(0.20, 0.73, 0.96), rim * 0.48);
        vec3 gold = vec3(0.96, 0.81, 0.54);
        col = mix(col, gold, smoothstep(0.88, 1.32, vElev) * 0.68);
        float topo = 1.0 - smoothstep(0.0, 0.08, abs(fract(vElev * 3.8 - uTime * 0.025) - 0.5));
        col += vec3(0.22, 0.68, 0.98) * (0.18 + topo * 0.26);
        col += vec3(0.35, 0.68, 0.95) * fres * 0.55;
        float alpha = 0.78 + fres * 0.15;
        gl_FragColor = vec4(col, alpha);
      }`;
    const geo = new THREE.PlaneGeometry(4.4, 4.4, 96, 96);
    const mat = new THREE.ShaderMaterial({
      uniforms: U, vertexShader: vert, fragmentShader: frag,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      extensions: { derivatives: true },
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI * 0.36;
    mesh.position.y = -0.2;
    group.add(mesh);
    // subtle wireframe topology overlay sharing the same vertex shader
    const wireMat = new THREE.ShaderMaterial({
      uniforms: U, vertexShader: vert,
      fragmentShader: "precision highp float; void main(){ gl_FragColor = vec4(0.22,0.74,0.97,0.16); }",
      transparent: true, depthWrite: false, wireframe: true,
    });
    const wireMesh = new THREE.Mesh(geo, wireMat);
    wireMesh.rotation.copy(mesh.rotation);
    wireMesh.position.copy(mesh.position);
    group.add(wireMesh);

    // resize
    function resize() {
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(1, rect.width), h = Math.max(1, rect.height);
      renderer.setPixelRatio(DPR());
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    resize();
    const ro = new ResizeObserver(resize); ro.observe(canvas);

    let active = "signature";
    let weights = [1, 0, 0, 0];
    let targetWeights = [1, 0, 0, 0];
    let targetRotX = -0.16, targetRotY = 0.0, rotX = -0.16, rotY = 0.0;
    let dragging = false, lastX = 0, lastY = 0;
    let autoRotate = !reducedMotion;
    let visible = true;
    const start = performance.now();

    function renderEquation(key) {
      const m = LAB_MODELS[key];
      const eq = $("labEquation");
      if (eq) {
        if (window.katex) {
          try {
            katex.render(m.eq, eq, { throwOnError: false, displayMode: true, strict: "ignore" });
          } catch (e) { eq.textContent = m.eq; }
        } else { eq.textContent = m.eq; }
      }
    }
    function setModelUI(key) {
      const m = LAB_MODELS[key];
      $("labPanelTitle").textContent = m.title;
      $("labBadge").textContent = m.badge;
      $("labDescription").textContent = m.desc;
      $("hudModelName").textContent = m.name;
      $("hudMetricA").textContent = m.hudA;
      $("hudMetricB").textContent = m.hudB;
      $("hudEntropy").textContent = "MESH 96×96 | " + m.entropy;
      $("slider1Label").textContent = m.sliders[0][0];
      $("slider2Label").textContent = m.sliders[1][0];
      $("slider1Val").textContent = (Number($("sliderCoupling").value) / 100).toFixed(2);
      $("slider2Val").textContent = (Number($("sliderMemory").value) / 100).toFixed(2);
      renderEquation(key);
    }
    function selectModel(key) {
      if (!LAB_MODELS[key]) return;
      active = key;
      targetWeights = [0, 0, 0, 0];
      targetWeights[["signature", "ricci", "mfg", "schrodinger"].indexOf(key)] = 1;
      document.querySelectorAll("#labTabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.model === key)));
      setModelUI(key);
    }
    document.querySelectorAll("#labTabs button").forEach((b) => b.addEventListener("click", () => selectModel(b.dataset.model)));
    $("sliderCoupling").addEventListener("input", (e) => {
      U.uCoupling.value = Number(e.target.value) / 100;
      $("slider1Val").textContent = U.uCoupling.value.toFixed(2);
    });
    $("sliderMemory").addEventListener("input", (e) => {
      U.uMemory.value = Number(e.target.value) / 100;
      $("slider2Val").textContent = U.uMemory.value.toFixed(2);
    });
    $("labAutoRotate").addEventListener("click", () => {
      autoRotate = !autoRotate;
      $("labAutoRotate").setAttribute("aria-pressed", String(autoRotate));
      $("labAutoRotate").textContent = autoRotate ? "↻ 自动旋转" : "Ⅱ 手动模式";
    });
    $("labSendAgent").addEventListener("click", () => {
      const m = LAB_MODELS[active];
      const prompt = `请基于「${m.title}」模型做深度推演：参数 κ=${(Number($("sliderCoupling").value)/100).toFixed(2)}，τ=${(Number($("sliderMemory").value)/100).toFixed(2)}。请解释该模型的数学结构、适用边界，并给出一个可验证的金融应用方案。`;
      if (window.LeoBizAgent && typeof window.LeoBizAgent.openAndSend === "function") {
        window.LeoBizAgent.openAndSend(prompt, "quant_review");
      } else {
        const trigger = $("open-ai-drawer-nav"); if (trigger) trigger.click();
      }
    });

    // pointer drag rotation (touch-action pan-y in CSS preserves page scroll)
    canvas.addEventListener("pointerdown", (ev) => {
      dragging = true; lastX = ev.clientX; lastY = ev.clientY;
      try { canvas.setPointerCapture(ev.pointerId); } catch (e) {}
    });
    canvas.addEventListener("pointermove", (ev) => {
      if (!dragging) return;
      const dx = ev.clientX - lastX, dy = ev.clientY - lastY;
      lastX = ev.clientX; lastY = ev.clientY;
      targetRotY += dx * 0.006;
      targetRotX = clamp(targetRotX + dy * 0.004, -0.85, 0.35);
    });
    function endDrag(ev) {
      dragging = false;
      try { if (ev && ev.pointerId != null) canvas.releasePointerCapture(ev.pointerId); } catch (e) {}
    }
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("pointerleave", (ev) => { if (dragging) endDrag(ev); });

    const observer = new IntersectionObserver((entries) => {
      visible = entries[0] && entries[0].isIntersecting;
      if (visible) { cancelAnimationFrame(raf); raf = requestAnimationFrame(tick); }
    }, { threshold: 0.02 });
    observer.observe(canvas);
    let raf = 0;
    function tick(now) {
      if (!visible) return;
      const t = (now - start) / 1000;
      U.uTime.value = t;
      // 0.8s smooth morph weights
      for (let i = 0; i < 4; i++) weights[i] += (targetWeights[i] - weights[i]) * 0.085;
      U.uW.value.set(weights[0], weights[1], weights[2], weights[3]);
      if (autoRotate && !dragging) targetRotY += 0.0022;
      rotX += (targetRotX - rotX) * 0.075;
      rotY += (targetRotY - rotY) * 0.075;
      group.rotation.x = rotX;
      group.rotation.y = rotY;
      renderer.render(scene, camera);
      raf = requestAnimationFrame(tick);
    }
    setModelUI(active);
    raf = requestAnimationFrame(tick);
  }

  async function bootMarket() {
    renderTicker();
    bindKlineEvents();
    const keys = Object.keys(SYMBOLS);
    await Promise.all(keys.map((k) => MarketFeed.loadSummary(k)));
    MarketFeed.active = "NVDA"; chartState.symbol = "NVDA"; chartState.tf = "1D";
    renderTicker();
    await loadAndDraw();
  }

  // Expose tiny hook for the agent-side lab prompt use.
  window.LeoBizOrbital = { switchSymbol, switchTimeframe };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { initBackground(); initLab(); bootMarket(); });
  } else {
    initBackground(); initLab(); bootMarket();
  }
})();
