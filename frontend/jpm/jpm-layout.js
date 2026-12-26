/* ============================================================================
   J.P. Morgan Institutional Shared Shell & Utilities (jpm-layout.js)
   ============================================================================ */
'use strict';

window.JPM_SHELL = (() => {
  const NAV_ITEMS = [
    { id: 'chart',     label: '看圖面板',       href: '/chart' },
    { id: 'study',     label: '书房',           href: '/study' },
    { id: 'insights',  label: '深度洞見',       href: '/leo/insights' },
    { id: 'portfolio', label: '實盤盈虧',       href: '/leo/portfolio' },
    { id: 'lab',       label: '回測壓測實驗室', href: '/leo/lab' },
    { id: 'news',      label: '資訊中心',       href: '/leo/news' },
  ];

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtHKD(val, digits = 0) {
    const n = Number(val || 0);
    return `HK$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  }

  function fmtSignedHKD(val, digits = 0) {
    const n = Number(val || 0);
    const sign = n >= 0 ? '+' : '-';
    return `${sign}HK$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  }

  function showToast(msg, ms = 2800) {
    let el = document.getElementById('jpmToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'jpmToast';
      el.className = 'jpm-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove('show'), ms);
  }

  function makeQrSvg(seedText) {
    const s = String(seedText || 'JPM-LEO');
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const size = 21;
    const rects = [];
    function finder(ox, oy) {
      for (let r = 0; r < 7; r += 1) {
        for (let c = 0; c < 7; c += 1) {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          if (border || core) {
            rects.push(`<rect x="${ox + c}" y="${oy + r}" width="1" height="1" fill="#1B1918"/>`);
          }
        }
      }
    }
    finder(0, 0);
    finder(size - 7, 0);
    finder(0, size - 7);
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        const inTL = r < 8 && c < 8;
        const inTR = r < 8 && c >= size - 8;
        const inBL = r >= size - 8 && c < 8;
        if (inTL || inTR || inBL) continue;
        h ^= (r * 31 + c * 17 + 13);
        h = Math.imul(h, 16777619);
        if ((h >>> 0) % 3 === 0 || (r === 6 && c % 2 === 0) || (c === 6 && r % 2 === 0)) {
          rects.push(`<rect x="${c}" y="${r}" width="1" height="1" fill="#1B1918"/>`);
        }
      }
    }
    return `<svg viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#FFFFFF"/>${rects.join('')}</svg>`;
  }

  function ensureLiquidGlass() {
    if (!document.querySelector('link[href="/liquid-glass.css"]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/liquid-glass.css';
      document.head.appendChild(link);
    }
    if (!document.querySelector('script[src="/liquid-glass.js"]')) {
      const sc = document.createElement('script');
      sc.src = '/liquid-glass.js';
      sc.defer = true;
      document.head.appendChild(sc);
    }
  }

  function init({ activePage = '', breadcrumbs = [] } = {}) {
    ensureLiquidGlass();
    const headerHost = document.getElementById('jpmHeader');
    if (headerHost) {
      const navHtml = NAV_ITEMS.map(
        (it) => `<a href="${it.href}" class="jpm-nav-link${it.id === activePage ? ' active' : ''}">${it.label}</a>`
      ).join('');
      const mobHtml = [
        `<a href="/">← 返回主頁（試衣間＋行情）</a>`,
        ...NAV_ITEMS.map((it) => `<a href="${it.href}" class="${it.id === activePage ? 'active' : ''}">${it.label}</a>`),
        `<a href="/leo/orders" class="${activePage === 'orders' ? 'active' : ''}">我的購衣與帳戶帳單</a>`,
        `<a href="/neon-bay" class="jpm-menu-game-link"><span>维港豪车 · HONG KONG（3D 开放世界）</span><span class="jpm-new-badge">3D</span></a>`,
        `<a href="/fart-raft" class="jpm-menu-game-link"><span>💨 放屁漂流大作戰（多人開黑）</span><span class="jpm-new-badge">NEW · 多人</span></a>`,
      ].join('');
      headerHost.className = 'jpm-header';
      headerHost.innerHTML = `
        <div class="jpm-header-inner">
          <div class="jpm-header-left">
            <a href="/leo/insights" class="jpm-wordmark">
              <span class="jpm-wordmark-main">LEO.QUANT</span>
              <span class="jpm-wordmark-sub">Research Desk</span>
            </a>
            <a href="/" class="jpm-back-home">← 返回主頁</a>
          </div>
          <nav class="jpm-nav" aria-label="機構子分頁導覽">${navHtml}</nav>
          <div class="jpm-header-right">
            <a href="/leo/orders" class="jpm-equity-chip jpm-num" id="jpmHeaderEquity">
              <span>帳戶淨值</span>
              <strong>讀取中…</strong>
            </a>
            <button type="button" class="jpm-menu-btn" id="jpmMenuBtn" aria-label="展開選單">
              <svg width="18" height="14" viewBox="0 0 18 14" fill="none"><path d="M0 1h18M0 7h18M0 13h18" stroke="#1B1918" stroke-width="1.6"/></svg>
            </button>
          </div>
        </div>
        <div class="jpm-mobile-nav" id="jpmMobileNav">${mobHtml}</div>
      `;
      const menuBtn = document.getElementById('jpmMenuBtn');
      const menuPanel = document.getElementById('jpmMobileNav');
      menuBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        menuPanel?.classList.toggle('open');
      });
      document.addEventListener('click', (e) => {
        if (menuPanel?.classList.contains('open') && !menuPanel.contains(e.target) && !menuBtn?.contains(e.target)) {
          menuPanel.classList.remove('open');
        }
      });
    }

    const bcHost = document.getElementById('jpmBreadcrumb');
    if (bcHost) {
      bcHost.className = 'jpm-breadcrumb-bar';
      const trail = [{ label: '首頁', href: '/leo' }, ...breadcrumbs];
      bcHost.innerHTML = `
        <div class="jpm-breadcrumb">
          ${trail
            .map((b, i) => {
              const isLast = i === trail.length - 1;
              const sep = i > 0 ? '<span class="sep">/</span>' : '';
              return `${sep}${isLast ? `<span class="cur">${esc(b.label)}</span>` : `<a href="${esc(b.href)}">${esc(b.label)}</a>`}`;
            })
            .join('')}
        </div>
      `;
    }

    const footerHost = document.getElementById('jpmFooter');
    if (footerHost) {
      footerHost.className = 'jpm-footer';
      footerHost.innerHTML = `
        <div class="jpm-container">
          <div class="jpm-footer-grid">
            <div>
              <div class="jpm-wordmark-main" style="color:#FFFFFF;font-size:22px">LEO.QUANT</div>
              <p style="margin:12px 0 0;max-width:340px;color:#A8A199;line-height:1.7">
                維多利亞港個人量化投研與私人銀行級介面實驗室。嚴格遵守機構克制美學，與主頁空間感試衣間 100% 樣式隔離。
              </p>
            </div>
            <div>
              <h4>研究與實驗室</h4>
              <a href="/study">书房（大师价值投资典藏）</a>
              <a href="/leo/insights">深度洞見（巴菲特 × 研報）</a>
              <a href="/buffett">巴菲特全集·十卷本（专馆）</a>
              <a href="/leo/lab">策略回測與壓力測試實驗室</a>
              <a href="/leo/news">仿富途零跳轉資訊中心</a>
            </div>
            <div>
              <h4>工作台與帳戶</h4>
              <a href="/leo/orders">我的購衣與帳戶帳單</a>
              <a href="/">返回主頁（試衣間＋行情）</a>
              <a href="/chart">看圖面板（Superchart）</a>
              <a href="/neon-bay">维港豪车 · HONG KONG（3D 开放世界）</a>
              <a href="/fart-raft">💨 放屁漂流大作戰（多人開黑）</a>
            </div>
            <div>
              <h4>資料來源</h4>
              <span style="display:block;padding:4px 0;color:#8E877E">桌面《美股調研》深度研報</span>
              <span style="display:block;padding:4px 0;color:#8E877E">《巴菲特全集》十卷本精選</span>
              <span style="display:block;padding:4px 0;color:#8E877E">LeoQuant 2 唯讀引擎</span>
            </div>
          </div>
          <div class="jpm-footer-bottom">
            <span>© 2026 LEO.QUANT Private Research. All rights reserved.</span>
            <span>免責聲明：本站模擬帳戶、策略信號及峰會預約均作個人展示與投研用途，不構成任何投資建議。</span>
          </div>
        </div>
      `;
    }

    // Load live wallet readout in sub-page header
    fetch('/api/wallet')
      .then((r) => r.json())
      .then((d) => {
        if (!d || !d.ok || !d.wallet) return;
        const el = document.getElementById('jpmHeaderEquity');
        if (el) {
          el.innerHTML = `<span>可用購衣</span><strong>${fmtHKD(d.wallet.buying_power_hkd)}</strong>`;
        }
      })
      .catch(() => {});
  }

  return { init, esc, fmtHKD, fmtSignedHKD, showToast, makeQrSvg };
})();
