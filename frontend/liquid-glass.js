/* ============================================================================
   Apple Liquid Glass UI Runtime (Shared Optical SVG Refraction & Theme Toggle)
   ============================================================================ */
'use strict';

(() => {
  const LS_THEME = 'lg_theme_v1';

  function injectSharedOpticalFilter() {
    if (document.getElementById('lgOpticalSvg')) return;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('id', 'lgOpticalSvg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:fixed;width:0;height:0;overflow:hidden;pointer-events:none;';
    svg.innerHTML = `
      <defs>
        <filter id="lg-refract" x="-5%" y="-5%" width="110%" height="110%" color-interpolation-filters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.012 0.018" numOctaves="2" seed="7" result="noise"/>
          <feGaussianBlur in="noise" stdDeviation="1.8" result="softNoise"/>
          <feDisplacementMap in="SourceGraphic" in2="softNoise" scale="4" xChannelSelector="R" yChannelSelector="G"/>
        </filter>
      </defs>
    `;
    (document.body || document.documentElement).appendChild(svg);
  }

  function getTheme() {
    try {
      const saved = localStorage.getItem(LS_THEME);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {}
    return 'dark';
  }

  function setTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-lg-theme', next);
    if (document.body) document.body.setAttribute('data-lg-theme', next);
    try { localStorage.setItem(LS_THEME, next); } catch {}
    window.dispatchEvent(new CustomEvent('lg-theme-change', { detail: { theme: next } }));
    return next;
  }

  function toggleTheme() {
    return setTheme(getTheme() === 'dark' ? 'light' : 'dark');
  }

  function mountSlidingPill(trackEl, activeSelector = '.active') {
    if (!trackEl) return { sync: () => {} };
    let pill = trackEl.querySelector('.lg-sliding-pill');
    if (!pill) {
      pill = document.createElement('div');
      pill.className = 'lg-sliding-pill';
      trackEl.insertBefore(pill, trackEl.firstChild);
    }
    const sync = () => {
      const active = trackEl.querySelector(activeSelector);
      if (!active) { pill.style.opacity = '0'; return; }
      const tr = trackEl.getBoundingClientRect();
      const ar = active.getBoundingClientRect();
      if (ar.width === 0) return;
      pill.style.opacity = '1';
      pill.style.width = `${ar.width}px`;
      pill.style.transform = `translateX(${ar.left - tr.left - 3}px)`;
    };
    requestAnimationFrame(sync);
    window.addEventListener('resize', sync);
    return { sync };
  }

  let rafPending = false;
  let lastEvent = null;
  document.addEventListener('pointermove', (e) => {
    const card = e.target.closest?.('.lg-sheen');
    if (!card) return;
    lastEvent = { card, x: e.clientX, y: e.clientY };
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      if (!lastEvent) return;
      const r = lastEvent.card.getBoundingClientRect();
      lastEvent.card.style.setProperty('--lg-mx', `${(lastEvent.x - r.left).toFixed(0)}px`);
      lastEvent.card.style.setProperty('--lg-my', `${(lastEvent.y - r.top).toFixed(0)}px`);
    });
  }, { passive: true });

  // Apply theme immediately before first paint when possible
  setTheme(getTheme());
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      setTheme(getTheme());
      injectSharedOpticalFilter();
    });
  } else {
    injectSharedOpticalFilter();
  }

  window.LIQUID_GLASS = { setTheme, toggleTheme, getTheme, mountSlidingPill };
})();
