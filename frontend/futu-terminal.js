/* ============================================================================
   LEO PULSE — Futubull Web Pro Terminal Controller
   ============================================================================ */
'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const state = {
    ticker: 'NVDA',
    tf: '1d',
    adjust: 'qfq',
    leftTab: 'watch',
    rightTab: 'all',
    intelTab: 'news',
    watchlist: [],
    holdings: [],
    hotList: [],
    quotesMap: {},
    engine: null,
    latestIntel: null,
    latestRun: null,
    screenerRows: [],
    runTimer: null,
    runPoll: null,
    searchTimer: null,
  };

  const DEFAULT_HOT = [
    { ticker: 'NVDA', name: '英偉達 NVIDIA' },
    { ticker: 'AAPL', name: '蘋果 Apple' },
    { ticker: 'MSFT', name: '微軟 Microsoft' },
    { ticker: 'TSLA', name: '特斯拉 Tesla' },
    { ticker: 'AVGO', name: '博通 Broadcom' },
    { ticker: 'AMD', name: '超威 AMD' },
    { ticker: 'TSM', name: '台積電 TSMC' },
    { ticker: '0700.HK', name: '騰訊控股' },
    { ticker: '9988.HK', name: '阿里巴巴-W' },
    { ticker: '1810.HK', name: '小米集團-W' },
    { ticker: '600519.SS', name: '貴州茅台' },
    { ticker: 'QQQ', name: '納指100 ETF' },
  ];

  function toast(msg, ms = 2200) {
    const el = $('fpToast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), ms);
  }

  function fmtNum(v, d = 2) {
    if (v == null || !Number.isFinite(Number(v))) return '--';
    return Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtPct(v, d = 2) {
    if (v == null || !Number.isFinite(Number(v))) return '--';
    const n = Number(v);
    return `${n >= 0 ? '+' : ''}${n.toFixed(d)}%`;
  }
  function fmtBig(v) {
    if (v == null || !Number.isFinite(Number(v))) return '--';
    const abs = Math.abs(Number(v));
    const sign = Number(v) < 0 ? '-' : '';
    if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}T`;
    if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(1)}萬`;
    return `${sign}${abs.toFixed(0)}`;
  }
  function chgCls(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n === 0) return 'fp-flat';
    return n > 0 ? 'fp-up' : 'fp-down';
  }

  function applyScheme(scheme) {
    document.body.classList.toggle('scheme-cn', scheme === 'cn');
    document.body.classList.toggle('scheme-us', scheme !== 'cn');
    $('fpSchemeBtn').textContent = scheme === 'cn' ? '紅升綠跌' : '綠升紅跌';
    try { localStorage.setItem('leo_color_scheme', scheme); } catch {}
    window.dispatchEvent(new Event('fp-scheme-change'));
  }

  function syncThemeBtn() {
    const t = window.LIQUID_GLASS?.getTheme() || 'dark';
    $('fpThemeBtn').textContent = t === 'light' ? '淺色玻璃' : '暗黑玻璃';
  }

  async function api(url, opts = {}) {
    const r = await fetch(url, opts);
    return r.json();
  }

  /* -------------------------------------------------------------------------
     Indices Strip & OpenD Live PnL Snapshot
     ------------------------------------------------------------------------- */
  async function loadIndices() {
    try {
      const d = await api('/api/pro/indices');
      if (!d.ok) return;
      $('fpStatusDot').classList.toggle('off', !d.opend_online);
      $('fpStatusText').textContent = d.opend_online ? 'OPEND LIVE' : 'CLOUD / YF';
      $('fpIdxList').innerHTML = (d.indices || []).map((ix) => `
        <button type="button" class="fp-idx-pill" data-pick-tk="${esc(ix.ticker)}">
          <span class="fp-idx-lbl">${esc(ix.label)}</span>
          <span class="fp-mono">${fmtNum(ix.price, 2)}</span>
          <span class="fp-mono ${chgCls(ix.change_pct)}">${fmtPct(ix.change_pct, 2)}</span>
        </button>
      `).join('');
    } catch {}
  }

  async function loadOpendStrip() {
    try {
      const d = await api('/api/opend/portfolio');
      if (!d.ok) return;
      const snap = d.snapshot || {};
      $('fpOpendNav').textContent = snap.unit_nav != null ? Number(snap.unit_nav).toFixed(4) : '--';
      $('fpOpendToday').textContent = fmtPct(snap.today_return_pct);
      $('fpOpendToday').className = `fp-mono ${chgCls(snap.today_return_pct)}`;
      $('fpOpendCum').textContent = fmtPct(snap.cum_return_pct);
      $('fpOpendCum').className = `fp-mono ${chgCls(snap.cum_return_pct)}`;
      state.holdings = (d.holdings || []).map((h) => ({
        ticker: normalizeFromFutu(h.code || h.ticker || ''),
        name: h.name || h.code || '',
        change_pct: h.today_change_pct ?? h.pl_ratio_pct ?? null,
        weight: h.weight_pct ?? null,
      })).filter((h) => h.ticker);
      if (state.leftTab === 'holdings') renderLeftList();
    } catch {}
  }

  function normalizeFromFutu(s) {
    const up = String(s || '').trim().toUpperCase();
    if (up.startsWith('US.')) return up.slice(3);
    if (up.startsWith('HK.')) return `${up.slice(3).padStart(5, '0').slice(-4)}.HK`;
    if (up.startsWith('SH.')) return `${up.slice(3)}.SS`;
    if (up.startsWith('SZ.')) return `${up.slice(3)}.SZ`;
    return up;
  }

  /* -------------------------------------------------------------------------
     Left Collapsible Sidebar (Watchlist / Holdings / Hot)
     ------------------------------------------------------------------------- */
  async function loadWatchlistAndQuotes() {
    try {
      const [wl, ov] = await Promise.all([api('/api/watchlist'), api('/api/market/overview')]);
      if (ov?.quotes) state.quotesMap = ov.quotes;
      state.watchlist = (wl?.items || []).map((it) => ({
        ticker: it.ticker,
        name: it.name || it.ticker,
        price: it.current_price ?? state.quotesMap[it.ticker]?.price ?? null,
        change_pct: state.quotesMap[it.ticker]?.change_pct ?? it.since_added_pct ?? null,
      }));
      state.hotList = DEFAULT_HOT.map((h) => ({
        ...h,
        price: state.quotesMap[h.ticker]?.price ?? null,
        change_pct: state.quotesMap[h.ticker]?.change_pct ?? null,
      }));
      renderLeftList();
    } catch {}
  }

  function renderLeftList() {
    const host = $('fpWatchList');
    let rows = [];
    if (state.leftTab === 'watch') rows = state.watchlist;
    else if (state.leftTab === 'holdings') rows = state.holdings;
    else rows = state.hotList;

    if (!rows.length) {
      host.innerHTML = `<div class="fp-empty">${state.leftTab === 'watch' ? '暫無自選股，點擊上方 ＋ 加入' : (state.leftTab === 'holdings' ? '暫無持倉數據' : '載入中…')}</div>`;
      return;
    }
    host.innerHTML = rows.map((r) => {
      const q = state.quotesMap[r.ticker];
      const px = r.price ?? q?.price ?? null;
      const chg = r.change_pct ?? q?.change_pct ?? null;
      return `
        <button type="button" class="fp-w-row${r.ticker === state.ticker ? ' active' : ''}" data-pick-tk="${esc(r.ticker)}">
          <div class="fp-w-left">
            <span class="fp-w-tk">${esc(r.ticker)}</span>
            <span class="fp-w-nm">${esc(r.name || '')}</span>
          </div>
          <div class="fp-w-right">
            <span class="fp-w-px">${px != null ? fmtNum(px, 2) : '--'}</span>
            <span class="fp-w-chg ${chgCls(chg)}">${chg != null ? fmtPct(chg, 2) : '--'}</span>
          </div>
        </button>
      `;
    }).join('');
  }

  /* -------------------------------------------------------------------------
     Select Ticker -> Load K-line + Quote/Orderbook/CapFlow + Deep Intel + Drawings
     ------------------------------------------------------------------------- */
  async function selectTicker(ticker, tf = state.tf) {
    const sym = String(ticker || 'NVDA').trim().toUpperCase();
    state.ticker = sym;
    state.tf = tf;
    renderLeftList();
    $('fpQhSym').textContent = sym;
    $('fpQhName').textContent = '載入中…';

    try { localStorage.setItem('fp_last_ticker', sym); } catch {}
    const url = new URL(window.location.href);
    url.searchParams.set('symbol', sym);
    history.replaceState({}, '', url.pathname + url.search);

    await Promise.all([
      loadKline(sym, tf, state.adjust),
      loadQuoteDetail(sym),
      loadIntel(sym),
      state.engine.loadDrawings(sym),
    ]);
    syncWatchBtn();
  }

  async function loadKline(sym, tf, adjust) {
    $('fpSrcTag').textContent = 'LOADING…';
    try {
      const d = await api(`/api/pro/kline/${encodeURIComponent(sym)}?tf=${encodeURIComponent(tf)}&adjust=${encodeURIComponent(adjust)}`);
      if (!d.ok || !d.bars?.length) {
        $('fpSrcTag').textContent = 'NO DATA';
        toast(`暫無 ${sym} ${tf} K線數據`);
        return;
      }
      state.engine.setData(d);
      $('fpSrcTag').textContent = `${d.source.toUpperCase()} · ${d.bar_count} BARS`;
    } catch (e) {
      $('fpSrcTag').textContent = 'ERR';
    }
  }

  async function loadQuoteDetail(sym) {
    try {
      const d = await api(`/api/pro/quote/${encodeURIComponent(sym)}`);
      if (!d.ok) return;
      const q = d.quote || {};
      const val = d.valuation || {};
      $('fpQhSym').textContent = d.ticker;
      $('fpQhName').textContent = d.name || d.ticker;
      $('fpQhMkt').textContent = `${d.market} · ${d.currency}`;
      $('fpQhPrice').textContent = fmtNum(q.price, 2);
      $('fpQhPrice').className = `fp-qh-price ${chgCls(q.change_pct)}`;
      $('fpQhDelta').textContent = `${q.change != null && q.change >= 0 ? '+' : ''}${fmtNum(q.change, 2)} (${fmtPct(q.change_pct)})`;
      $('fpQhDelta').className = `fp-qh-delta ${chgCls(q.change_pct)}`;

      let ext = '';
      if (q.pre_price) ext += `盤前 ${fmtNum(q.pre_price)} (${fmtPct(q.pre_change_rate)}) `;
      if (q.after_price) ext += `盤後 ${fmtNum(q.after_price)} (${fmtPct(q.after_change_rate)})`;
      $('fpQhExt').textContent = ext.trim();

      renderRightPanel(d);
      if (q.price != null) {
        state.quotesMap[d.ticker] = { price: q.price, change_pct: q.change_pct };
        renderLeftList();
      }
    } catch {}
  }

  function renderRightPanel(d) {
    const ob = d.orderbook || { asks: [], bids: [], mode: 'indicative' };
    const maxVol = Math.max(1, ...[...(ob.asks || []), ...(ob.bids || [])].map((x) => x.volume || 0));
    const obHtml = `
      <div>
        <div class="fp-r-sec-head">
          <span>買賣五檔盤口</span>
          <span class="fp-r-mode">${ob.mode === 'live_opend' ? 'OPEND LV2' : '參考深度'}</span>
        </div>
        ${(ob.asks || []).map((a, i) => `
          <div class="fp-ob-row">
            <div class="fp-ob-bar ask" style="width:${Math.min(100, (a.volume / maxVol) * 100)}%"></div>
            <span class="fp-muted">賣${(ob.asks.length - i)}</span>
            <span class="fp-down">${fmtNum(a.price)}</span>
            <span class="sz">${fmtBig(a.volume)}</span>
          </div>
        `).join('')}
        <div class="fp-ob-mid">
          <span class="${chgCls(d.quote?.change_pct)}">${fmtNum(d.quote?.price)}</span>
          <span class="fp-muted">振幅 ${fmtNum(d.quote?.amplitude_pct, 2)}%</span>
        </div>
        ${(ob.bids || []).map((b, i) => `
          <div class="fp-ob-row">
            <div class="fp-ob-bar bid" style="width:${Math.min(100, (b.volume / maxVol) * 100)}%"></div>
            <span class="fp-muted">買${i + 1}</span>
            <span class="fp-up">${fmtNum(b.price)}</span>
            <span class="sz">${fmtBig(b.volume)}</span>
          </div>
        `).join('')}
      </div>
    `;

    const cf = d.capital_flow || {};
    const maxCf = Math.max(1, Math.abs(cf.super_in_flow || 0), Math.abs(cf.big_in_flow || 0), Math.abs(cf.mid_in_flow || 0), Math.abs(cf.sml_in_flow || 0));
    const cfRow = (lbl, v) => {
      const n = Number(v || 0);
      const pct = Math.min(100, (Math.abs(n) / maxCf) * 100);
      const col = n >= 0 ? 'var(--lg-up)' : 'var(--lg-down)';
      return `
        <div class="fp-cf-bar-row">
          <span class="fp-muted">${lbl}</span>
          <div class="fp-cf-track"><div class="fp-cf-fill" style="width:${pct}%;background:${col}"></div></div>
          <span class="fp-mono ${n >= 0 ? 'fp-up' : 'fp-down'}" style="text-align:right">${n >= 0 ? '+' : ''}${fmtBig(n)}</span>
        </div>
      `;
    };
    const cfHtml = `
      <div>
        <div class="fp-r-sec-head">
          <span>主力資金流向</span>
          <span class="fp-r-mode">${cf.mode === 'live_opend' ? 'OPEND 實時' : '量價估算'}</span>
        </div>
        <div class="fp-cf-net">
          <span class="fp-muted" style="font-size:11px">總淨流入</span>
          <strong class="fp-mono ${chgCls(cf.net_inflow)}" style="font-size:13px">${(cf.net_inflow || 0) >= 0 ? '+' : ''}${fmtBig(cf.net_inflow)}</strong>
        </div>
        ${cfRow('特大單', cf.super_in_flow)}
        ${cfRow('大單', cf.big_in_flow)}
        ${cfRow('中單', cf.mid_in_flow)}
        ${cfRow('小單', cf.sml_in_flow)}
      </div>
    `;

    const ticks = d.ticks || { items: [], mode: 'bar_tape' };
    const tkHtml = `
      <div>
        <div class="fp-r-sec-head">
          <span>逐筆成交明細</span>
          <span class="fp-r-mode">${ticks.mode === 'live_opend' ? '實時' : '近況'}</span>
        </div>
        ${(ticks.items || []).slice(0, 10).map((t) => `
          <div class="fp-tick-row">
            <span class="tm">${esc(t.time)}</span>
            <span class="${t.dir === 'up' ? 'fp-up' : (t.dir === 'down' ? 'fp-down' : 'fp-flat')}">${fmtNum(t.price)}</span>
            <span class="vl">${fmtBig(t.volume)}</span>
          </div>
        `).join('')}
      </div>
    `;

    const v = d.valuation || {};
    const valHtml = `
      <div>
        <div class="fp-r-sec-head"><span>核心估值與區間</span></div>
        <div class="fp-val-grid">
          <div class="fp-val-cell"><small>總市值</small><strong>${fmtBig(v.market_cap)}</strong></div>
          <div class="fp-val-cell"><small>市盈率 PE(TTM)</small><strong>${fmtNum(v.pe_trailing)}</strong></div>
          <div class="fp-val-cell"><small>預期 PE(Fwd)</small><strong>${fmtNum(v.pe_forward)}</strong></div>
          <div class="fp-val-cell"><small>市淨率 PB</small><strong>${fmtNum(v.pb)}</strong></div>
          <div class="fp-val-cell"><small>52週最高</small><strong>${fmtNum(v.week52_high)}</strong></div>
          <div class="fp-val-cell"><small>52週最低</small><strong>${fmtNum(v.week52_low)}</strong></div>
          <div class="fp-val-cell"><small>營收增速</small><strong class="${chgCls(v.rev_yoy)}">${v.rev_yoy != null ? fmtPct(v.rev_yoy, 1) : '--'}</strong></div>
          <div class="fp-val-cell"><small>股息率 / 換手</small><strong>${v.dividend_yield != null ? `${v.dividend_yield}%` : (v.turnover_rate != null ? `${v.turnover_rate}%` : '--')}</strong></div>
        </div>
      </div>
    `;

    if (state.rightTab === 'ob') $('fpRightBody').innerHTML = obHtml + tkHtml;
    else if (state.rightTab === 'cf') $('fpRightBody').innerHTML = cfHtml + valHtml;
    else $('fpRightBody').innerHTML = obHtml + cfHtml + valHtml + tkHtml;
  }

  /* -------------------------------------------------------------------------
     Bottom Multi-Dimensional Intel Zone
     ------------------------------------------------------------------------- */
  async function loadIntel(sym) {
    try {
      const d = await api(`/api/pro/intel/${encodeURIComponent(sym)}`);
      if (!d.ok) return;
      state.latestIntel = d;
      renderIntelNews(d);
      renderIntelEarnings(d);
      renderIntelRatings(d);
      renderIntelFinancials(d);
    } catch {}
  }

  function sentBadge(s) {
    const cls = s === '利好' ? 'bull' : (s === '利空' ? 'bear' : 'neut');
    return `<span class="fp-sent ${cls}">${esc(s || '中性')}</span>`;
  }

  function renderIntelNews(d) {
    const news = d.news || [];
    const listHtml = news.length ? news.map((n, i) => `
      <button type="button" class="fp-news-item" data-open-art="${i}">
        <div class="fp-ni-meta">
          ${sentBadge(n.sentiment)}
          <span>${esc(n.source)}</span>
          <span class="fp-mono">${esc(n.published_at)}</span>
        </div>
        <div class="fp-ni-title">${esc(n.title)}</div>
        <div class="fp-ni-sum">${esc(n.summary || '')}</div>
      </button>
    `).join('') : `<div class="fp-empty">暫無 ${esc(d.ticker)} 關聯快訊。</div>`;

    const r = d.ratings || {};
    const pinPct = (r.target_low && r.target_high && r.target_high > r.target_low && r.current_price)
      ? Math.max(0, Math.min(100, ((r.current_price - r.target_low) / (r.target_high - r.target_low)) * 100))
      : 50;

    const sideHtml = `
      <div class="fp-side-card">
        <h4>分析師一致目標價 (${esc(d.ticker)})</h4>
        <div style="display:flex;justify-content:space-between;align-items:baseline">
          <strong class="fp-mono" style="font-size:20px">${r.target_mean != null ? fmtNum(r.target_mean) : '--'}</strong>
          <span class="fp-mono ${chgCls(r.upside_pct)}" style="font-size:12px">${r.upside_pct != null ? `潛在空間 ${fmtPct(r.upside_pct, 1)}` : esc(r.recommendation || '')}</span>
        </div>
        <div class="fp-target-bar"><div class="fp-target-pin" style="left:${pinPct}%"></div></div>
        <div class="fp-target-nums">
          <span>低 ${fmtNum(r.target_low)}</span>
          <span>中位 ${fmtNum(r.target_median)}</span>
          <span>高 ${fmtNum(r.target_high)}</span>
        </div>
      </div>
      <div class="fp-side-card">
        <h4>同板塊與同行對比（點擊切換主圖）</h4>
        <div class="fp-peer-grid">
          ${(d.peers || []).map((p) => `
            <button type="button" class="fp-peer-card" data-pick-tk="${esc(p.ticker)}">
              <strong class="fp-mono" style="font-size:12px">${esc(p.ticker)}</strong>
              <div class="fp-muted" style="font-size:10.5px;margin-bottom:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.name)}</div>
              <div style="display:flex;justify-content:space-between;font-family:var(--lg-font-mono);font-size:11px">
                <span>${fmtNum(p.price)}</span>
                <span class="${chgCls(p.change_pct)}">${fmtPct(p.change_pct, 1)}</span>
              </div>
            </button>
          `).join('')}
        </div>
      </div>
      <div class="fp-side-card">
        <h4>重大事件 / 財報日曆</h4>
        ${(d.earnings_events || []).slice(0, 4).map((ev) => `
          <div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid var(--lg-border);font-size:12px">
            <span class="fp-mono fp-muted">${esc(ev.date)}</span>
            <span>${esc(ev.title)}</span>
          </div>
        `).join('') || '<div class="fp-muted" style="font-size:12px">暫無近期事件記錄</div>'}
      </div>
    `;

    $('fpIntelNews').innerHTML = `<div class="fp-intel-grid"><div>${listHtml}</div><div>${sideHtml}</div></div>`;
  }

  function renderIntelEarnings(d) {
    const evs = d.earnings_events || [];
    const q = d.financials?.quarterly || [];
    $('fpIntelEarnings').innerHTML = `
      <div class="fp-intel-grid">
        <div class="fp-side-card">
          <h4>近期財報與重要公告時間軸</h4>
          ${evs.map((e) => `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--lg-border)">
              <div><strong style="font-size:13px">${esc(e.title)}</strong><div class="fp-muted fp-mono" style="font-size:11px">${esc(e.date)}</div></div>
              <span class="fp-dd-mkt">${e.type === 'earnings' ? '財報預告' : '季報存檔'}</span>
            </div>
          `).join('') || '<div class="fp-empty">暫無公告記錄</div>'}
        </div>
        <div class="fp-side-card">
          <h4>近四季營收與淨利快照</h4>
          <table class="fp-data-table">
            <thead><tr><th>財季</th><th class="num">營收</th><th class="num">淨利潤</th><th class="num">毛利率</th></tr></thead>
            <tbody>
              ${q.map((r) => `<tr><td class="fp-mono">${esc(r.period)}</td><td class="num">${fmtBig(r.revenue)}</td><td class="num">${fmtBig(r.net_income)}</td><td class="num">${r.gross_margin != null ? `${r.gross_margin}%` : '--'}</td></tr>`).join('') || '<tr><td colspan="4" class="fp-empty">暫無季報數據</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderIntelRatings(d) {
    const r = d.ratings || {};
    const lf = d.leo_factor;
    $('fpIntelRatings').innerHTML = `
      <div class="fp-intel-grid">
        <div class="fp-side-card">
          <h4>華爾街機構評級與目標價</h4>
          <div class="fp-val-grid">
            <div class="fp-val-cell"><small>綜合評級</small><strong>${esc(r.recommendation || '--')}</strong></div>
            <div class="fp-val-cell"><small>覆蓋分析師</small><strong>${r.analyst_count ?? '--'} 人</strong></div>
            <div class="fp-val-cell"><small>目標價均值</small><strong>${fmtNum(r.target_mean)}</strong></div>
            <div class="fp-val-cell"><small>潛在空間</small><strong class="${chgCls(r.upside_pct)}">${r.upside_pct != null ? fmtPct(r.upside_pct, 1) : '--'}</strong></div>
          </div>
          <div style="margin-top:12px">
            <a href="/leo/insights" class="lg-btn lg-btn-accent" style="text-decoration:none">前往《深度洞見》閱讀完整研報 →</a>
          </div>
        </div>
        <div class="fp-side-card">
          <h4>LeoQuant 2 因子評分快照</h4>
          ${lf ? `
            <div class="fp-val-grid">
              <div class="fp-val-cell"><small>綜合分</small><strong>${fmtNum(lf.score, 1)}</strong></div>
              <div class="fp-val-cell"><small>目標權重</small><strong>${lf.target_weight != null ? `${(lf.target_weight * 100).toFixed(1)}%` : '--'}</strong></div>
              <div class="fp-val-cell"><small>12M-1M 動量</small><strong class="${chgCls(lf.m12_1)}">${lf.m12_1 != null ? fmtPct(lf.m12_1 * 100, 1) : '--'}</strong></div>
              <div class="fp-val-cell"><small>德行 Gate</small><strong>${fmtNum(lf.de_gate, 2)}</strong></div>
            </div>
          ` : `<div class="fp-empty">${esc(d.ticker)} 未在當前 90 隻科技核心池內，切換至 NVDA/MSFT/AVGO 可查看專屬因子。</div>`}
        </div>
      </div>
    `;
  }

  function renderIntelFinancials(d) {
    const f = d.financials || {};
    $('fpIntelFinancials').innerHTML = `
      <div class="fp-val-grid" style="grid-template-columns:repeat(auto-fill,minmax(160px,1fr));margin-bottom:14px">
        <div class="fp-val-cell"><small>總市值</small><strong>${fmtBig(f.market_cap)}</strong></div>
        <div class="fp-val-cell"><small>PE (TTM)</small><strong>${fmtNum(f.pe_trailing)}</strong></div>
        <div class="fp-val-cell"><small>PE (Forward)</small><strong>${fmtNum(f.pe_forward)}</strong></div>
        <div class="fp-val-cell"><small>PB 市淨率</small><strong>${fmtNum(f.pb)}</strong></div>
        <div class="fp-val-cell"><small>營收增速 YoY</small><strong class="${chgCls(f.rev_yoy)}">${f.rev_yoy != null ? fmtPct(f.rev_yoy, 1) : '--'}</strong></div>
        <div class="fp-val-cell"><small>毛利率</small><strong>${f.gross_margin != null ? `${f.gross_margin}%` : '--'}</strong></div>
        <div class="fp-val-cell"><small>ROE 淨資產收益率</small><strong>${f.roe != null ? `${f.roe}%` : '--'}</strong></div>
        <div class="fp-val-cell"><small>股息率</small><strong>${f.dividend_yield != null ? `${f.dividend_yield}%` : '--'}</strong></div>
      </div>
      <div style="overflow-x:auto">
        <table class="fp-data-table">
          <thead><tr><th>財季截止</th><th class="num">總營收</th><th class="num">淨利潤</th><th class="num">毛利率</th></tr></thead>
          <tbody>
            ${(f.quarterly || []).map((r) => `<tr><td class="fp-mono">${esc(r.period)}</td><td class="num">${fmtBig(r.revenue)}</td><td class="num">${fmtBig(r.net_income)}</td><td class="num">${r.gross_margin != null ? `${r.gross_margin}%` : '--'}</td></tr>`).join('') || '<tr><td colspan="4" class="fp-empty">暫無季度財務表</td></tr>'}
          </tbody>
        </table>
      </div>
    `;
  }

  async function loadAllMarketFlash() {
    try {
      const d = await api('/api/news?limit=24');
      if (!d.ok) return;
      $('fpIntelFlash').innerHTML = (d.items || []).map((n) => `
        <button type="button" class="fp-news-item" data-flash-id="${esc(n.id)}">
          <div class="fp-ni-meta">
            <span class="fp-dd-mkt">${esc(n.market || 'GLOBAL')}</span>
            <span>${esc(n.source || '')}</span>
            <span class="fp-mono">${esc(String(n.published_at || '').slice(5, 16))}</span>
          </div>
          <div class="fp-ni-title">${esc(n.title)}</div>
          <div class="fp-ni-sum">${esc(n.summary || '')}</div>
        </button>
      `).join('') || '<div class="fp-empty">暫無全市場快訊</div>';
    } catch {}
  }

  /* -------------------------------------------------------------------------
     LeoQuant 2 Embedded Live Pipeline & Screener
     ------------------------------------------------------------------------- */
  async function loadLeoQuantTab() {
    try {
      const [lr, wal] = await Promise.all([api('/api/quant/latest'), api('/api/wallet')]);
      if (wal?.wallet) {
        const w = wal.wallet;
        $('fpLqWallet').innerHTML = `模擬淨值 <strong class="fp-mono">HK$${Math.round(w.equity_hkd || 50000).toLocaleString()}</strong> · 可用購買力 <strong class="fp-mono">HK$${Math.round(w.buying_power_hkd || 0).toLocaleString()}</strong>`;
      }
      if (lr?.run) {
        state.latestRun = lr.run;
        state.screenerRows = lr.run.universe || [];
        renderLqConsole(lr.run.logs || ['LeoQuant 2 read-only engine ready.'], false);
        renderLqTable(lr.run.selected || state.screenerRows.slice(0, 12));
        setPipelineStage(5, true);
      }
    } catch {}
  }

  function setPipelineStage(active, done = false) {
    document.querySelectorAll('.fp-lq-step').forEach((el) => {
      const n = Number(el.dataset.lqstep);
      el.classList.toggle('done', done || n < active);
      el.classList.toggle('active', !done && n === active);
    });
  }

  function renderLqConsole(lines, running) {
    const box = $('fpLqConsole');
    const txt = (lines || []).join('\n');
    box.innerHTML = esc(txt) + (running ? '\n<span class="fp-lq-cursor"></span>' : '');
    box.scrollTop = box.scrollHeight;
  }

  function renderLqTable(rows) {
    $('fpLqBody').innerHTML = (rows || []).map((r) => `
      <tr style="cursor:pointer" data-pick-tk="${esc(r.ticker)}">
        <td class="fp-mono"><strong>${esc(r.ticker)}</strong></td>
        <td>${esc(r.theme_label || r.theme || '--')}</td>
        <td class="num">${fmtNum(r.price)}</td>
        <td class="num">${r.target_weight != null ? `${(r.target_weight * 100).toFixed(1)}%` : '--'}</td>
        <td class="num">${fmtNum(r.score, 1)}</td>
        <td class="num ${chgCls(r.m12_1)}">${r.m12_1 != null ? fmtPct(r.m12_1 * 100, 1) : '--'}</td>
        <td class="num">${fmtNum(r.de_gate, 2)}</td>
      </tr>
    `).join('') || '<tr><td colspan="7" class="fp-empty">暫無選股數據</td></tr>';
  }

  async function runLeoQuant() {
    const btn = $('fpRunLqBtn');
    btn.disabled = true;
    btn.textContent = 'RUNNING…';
    const t0 = performance.now();
    clearInterval(state.runTimer);
    state.runTimer = setInterval(() => {
      $('fpLqTimer').textContent = `LIVE ${((performance.now() - t0) / 1000).toFixed(2)}s`;
    }, 90);
    setPipelineStage(1, false);
    renderLqConsole(['[BOOT] Triggering read-only LeoQuant 2 execution pipeline...'], true);

    try {
      const res = await api('/api/quant/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'live_incremental' }),
      });
      if (!res.ok) throw new Error(res.error || '運行失敗');
      const runId = res.run_id;
      clearInterval(state.runPoll);
      state.runPoll = setInterval(async () => {
        try {
          const st = await api(`/api/quant/status?run_id=${encodeURIComponent(runId)}`);
          const lines = st.logs || [];
          renderLqConsole(lines, st.status === 'running');
          const elSec = (performance.now() - t0) / 1000;
          setPipelineStage(Math.min(5, Math.floor(elSec / 2) + 1), st.status === 'completed');
          if (st.status === 'completed' || st.status === 'failed') {
            clearInterval(state.runPoll);
            clearInterval(state.runTimer);
            btn.disabled = false;
            btn.textContent = 'RUN LEOQUANT 2';
            if (st.status === 'completed') {
              $('fpLqTimer').textContent = `DONE ${elSec.toFixed(2)}s`;
              toast('LeoQuant 2 運行完成！');
              loadLeoQuantTab();
            } else {
              $('fpLqTimer').textContent = 'FAILED';
              toast('LeoQuant 2 運行異常，請查看控制台');
            }
          }
        } catch {}
      }, 900);
    } catch (e) {
      clearInterval(state.runTimer);
      btn.disabled = false;
      btn.textContent = 'RUN LEOQUANT 2';
      renderLqConsole([`[ERROR] ${e.message}`], false);
    }
  }

  /* -------------------------------------------------------------------------
     Watchlist Toggle & Article Reader Drawer
     ------------------------------------------------------------------------- */
  function syncWatchBtn() {
    const inW = state.watchlist.some((w) => w.ticker === state.ticker);
    const btn = $('fpWatchToggleBtn');
    btn.textContent = inW ? '★ 已自選' : '＋ 自選';
    btn.classList.toggle('active', inW);
  }

  async function toggleWatch(sym) {
    const inW = state.watchlist.some((w) => w.ticker === sym);
    if (inW) {
      await api(`/api/watchlist/${encodeURIComponent(sym)}`, { method: 'DELETE' });
      toast(`已移除 ${sym}`);
    } else {
      await api('/api/watchlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: sym, price: state.quotesMap[sym]?.price || null }),
      });
      toast(`已加入自選 ${sym}`);
    }
    await loadWatchlistAndQuotes();
    syncWatchBtn();
  }

  function openArticleDrawer(title, meta, bodyText) {
    $('fpArtTitle').textContent = title;
    $('fpArtMeta').textContent = meta;
    $('fpArtBody').innerHTML = String(bodyText || '').split(/\n+/).map((p) => `<p style="margin:0 0 12px">${esc(p)}</p>`).join('');
    $('fpBackdrop').classList.add('open');
    $('fpArtDrawer').classList.add('open');
  }
  function closeDrawers() {
    $('fpBackdrop').classList.remove('open');
    $('fpArtDrawer').classList.remove('open');
    $('fpMenuDrawer').classList.remove('open');
  }

  /* -------------------------------------------------------------------------
     Bindings & Boot
     ------------------------------------------------------------------------- */
  function bindEvents() {
    // Theme & color scheme
    $('fpThemeBtn').addEventListener('click', () => {
      window.LIQUID_GLASS?.toggleTheme();
      syncThemeBtn();
    });
    $('fpSchemeBtn').addEventListener('click', () => {
      const next = document.body.classList.contains('scheme-cn') ? 'us' : 'cn';
      applyScheme(next);
    });

    // Menu drawer
    $('fpMenuBtn').addEventListener('click', () => {
      $('fpBackdrop').classList.add('open');
      $('fpMenuDrawer').classList.add('open');
    });
    $('fpBackdrop').addEventListener('click', closeDrawers);
    $('fpArtClose').addEventListener('click', closeDrawers);
    $('fpMenuClose').addEventListener('click', closeDrawers);

    // Search box + live dropdown
    const sInput = $('fpSearchInput');
    const sDd = $('fpSearchDd');
    sInput.addEventListener('input', () => {
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(async () => {
        try {
          const d = await api(`/api/pro/search?q=${encodeURIComponent(sInput.value.trim())}`);
          sDd.hidden = false;
          sDd.innerHTML = (d.items || []).map((it) => `
            <button type="button" class="fp-dd-item" data-pick-tk="${esc(it.ticker)}">
              <div class="fp-dd-left">
                <span class="fp-dd-tk">${esc(it.ticker)}</span>
                <span class="fp-dd-nm">${esc(it.name)}</span>
              </div>
              <span class="fp-dd-mkt">${esc(it.market)}</span>
            </button>
          `).join('') || '<div class="fp-empty">無匹配標的</div>';
        } catch {}
      }, 150);
    });
    sInput.addEventListener('focus', () => { if (!sDd.innerHTML) sInput.dispatchEvent(new Event('input')); else sDd.hidden = false; });
    sInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && sInput.value.trim()) {
        e.preventDefault();
        sDd.hidden = true;
        selectTicker(sInput.value.trim().toUpperCase());
        sInput.blur();
      }
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.fp-search-wrap')) sDd.hidden = true;
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
        e.preventDefault();
        sInput.focus();
      } else if (e.key === 'Escape') {
        closeDrawers();
        sDd.hidden = true;
      }
    });

    // Global click delegation for picking tickers / articles
    document.addEventListener('click', async (e) => {
      const tkBtn = e.target.closest('[data-pick-tk]');
      if (tkBtn) {
        sDd.hidden = true;
        selectTicker(tkBtn.dataset.pickTk);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      const artBtn = e.target.closest('[data-open-art]');
      if (artBtn && state.latestIntel) {
        const n = state.latestIntel.news?.[Number(artBtn.dataset.openArt)];
        if (n) openArticleDrawer(n.title, `${n.source} · ${n.published_at} · ${n.sentiment}`, n.content || n.summary);
        return;
      }
      const flBtn = e.target.closest('[data-flash-id]');
      if (flBtn) {
        try {
          const r = await api(`/api/news/article/${encodeURIComponent(flBtn.dataset.flashId)}`);
          if (r.ok && r.article) {
            openArticleDrawer(r.article.title, `${r.article.source} · ${r.article.published_at}`, r.article.full_content || r.article.summary);
          }
        } catch {}
      }
    });

    // Left sidebar tabs & collapse
    document.querySelectorAll('[data-left-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        state.leftTab = b.dataset.leftTab;
        document.querySelectorAll('[data-left-tab]').forEach((x) => x.classList.toggle('active', x === b));
        renderLeftList();
      });
    });
    $('fpCollapseBtn').addEventListener('click', () => {
      const col = $('fpStage').classList.toggle('left-collapsed');
      $('fpCollapseBtn').textContent = col ? '›' : '‹';
    });
    $('fpQuickAddForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = $('fpQuickAddInput').value.trim().toUpperCase();
      if (!val) return;
      $('fpQuickAddInput').value = '';
      await toggleWatch(val);
    });
    $('fpWatchToggleBtn').addEventListener('click', () => toggleWatch(state.ticker));

    // Right panel tabs
    document.querySelectorAll('[data-right-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        state.rightTab = b.dataset.rightTab;
        document.querySelectorAll('[data-right-tab]').forEach((x) => x.classList.toggle('active', x === b));
        loadQuoteDetail(state.ticker);
      });
    });

    // Timeframe & adjust
    document.querySelectorAll('[data-tf]').forEach((b) => {
      b.addEventListener('click', () => {
        state.tf = b.dataset.tf;
        document.querySelectorAll('[data-tf]').forEach((x) => x.classList.toggle('active', x === b));
        loadKline(state.ticker, state.tf, state.adjust);
      });
    });
    $('fpAdjustSelect').addEventListener('change', () => {
      state.adjust = $('fpAdjustSelect').value;
      loadKline(state.ticker, state.tf, state.adjust);
    });

    // Overlay indicators
    document.querySelectorAll('[data-ov]').forEach((b) => {
      b.addEventListener('click', () => {
        const on = state.engine.toggleOverlay(b.dataset.ov);
        b.classList.toggle('active', on);
      });
    });
    // Sub-pane indicator
    document.querySelectorAll('[data-sub]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('[data-sub]').forEach((x) => x.classList.toggle('active', x === b));
        state.engine.setSubPane(b.dataset.sub);
      });
    });

    // Drawing tools
    const TOOL_HINTS = {
      cursor: '滑鼠模式 · 滾輪縮放 / 拖曳平移 / 點擊錨點後按 Delete 刪除',
      trendline: '趨勢線：點擊 2 個點完成繪製',
      ray: '射線：點擊起點與方向點',
      hline: '水平價位線：點擊圖表任意位置',
      channel: '平行通道：依序點擊 3 個點',
      fib_retrace: '斐波那契回撤：點擊波段起點與終點',
      fib_ext: '斐波那契擴展：依序點擊 3 個點 (A→B→C)',
      elliott5: '艾略特五浪 (0-5)：依序點擊 6 個頂底點',
      elliott_abc: 'ABC 調整浪：依序點擊 4 個點 (0-A-B-C)',
      rect: '矩形區域：點擊對角 2 個點',
      ruler: '測距尺：點擊 2 個點量度漲跌幅與K線數',
      text: '文字標註：點擊目標位置輸入文字',
    };
    document.querySelectorAll('[data-tool]').forEach((b) => {
      b.addEventListener('click', () => {
        const t = b.dataset.tool;
        document.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('active', x === b));
        state.engine.setTool(t);
        $('fpDrawHint').textContent = TOOL_HINTS[t] || t;
      });
    });
    $('fpMagnetBtn').addEventListener('click', () => {
      const on = state.engine.toggleMagnet();
      $('fpMagnetBtn').classList.toggle('active', on);
      toast(on ? '磁吸模式已開啟（自動對齊 OHLC）' : '磁吸模式已關閉');
    });
    $('fpUndoBtn').addEventListener('click', () => state.engine.undoLast());
    $('fpClearDrawBtn').addEventListener('click', () => {
      if (confirm(`確定清除 ${state.ticker} 的全部畫線嗎？`)) state.engine.clearAll();
    });

    // Bottom intel sliding pill tabs
    const intelSlider = window.LIQUID_GLASS?.mountSlidingPill($('fpIntelTabs'), '.fp-itab.active');
    document.querySelectorAll('[data-itab]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.itab;
        state.intelTab = id;
        document.querySelectorAll('[data-itab]').forEach((x) => x.classList.toggle('active', x === b));
        document.querySelectorAll('.fp-intel-panel').forEach((p) => p.classList.toggle('active', p.dataset.ipanel === id));
        intelSlider?.sync();
        if (id === 'flash') loadAllMarketFlash();
        if (id === 'leoquant') loadLeoQuantTab();
      });
    });

    $('fpRunLqBtn').addEventListener('click', runLeoQuant);
  }

  async function boot() {
    syncThemeBtn();
    const savedScheme = (() => { try { return localStorage.getItem('leo_color_scheme'); } catch { return 'us'; } })();
    applyScheme(savedScheme === 'cn' ? 'cn' : 'us');

    state.engine = new window.FutuChartEngine.Engine({
      mainEl: $('fpMainChart'),
      subEl: $('fpSubChart'),
      canvas: $('fpDrawCanvas'),
      onOhlcHover: (b) => {
        if (!b) return;
        $('fpOhlcBar').innerHTML = `
          <span><em>O</em>${fmtNum(b.open)}</span>
          <span><em>H</em>${fmtNum(b.high)}</span>
          <span><em>L</em>${fmtNum(b.low)}</span>
          <span><em>C</em>${fmtNum(b.close)}</span>
          <span><em>V</em>${fmtBig(b.volume)}</span>
        `;
      },
      onLegendUpdate: (html) => { $('fpIndLegend').innerHTML = html; },
      onSubLegend: (html) => { $('fpSubLegend').innerHTML = html; },
      onDrawChange: (cnt) => { $('fpDrawCount').textContent = cnt ? `已存 ${cnt} 條` : ''; },
    });

    bindEvents();

    const params = new URLSearchParams(window.location.search);
    const startTicker = (params.get('symbol') || (() => { try { return localStorage.getItem('fp_last_ticker'); } catch { return 'NVDA'; } })() || 'NVDA').toUpperCase();

    await Promise.all([loadIndices(), loadOpendStrip(), loadWatchlistAndQuotes()]);
    await selectTicker(startTicker, '1d');
    loadLeoQuantTab();
  }

  boot();
})();
