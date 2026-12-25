/* ============================================================================
   LEO FIT · visionOS Spatial Try-On Arc Engine (Photorealistic Edition)
   Exact VirtualFit 3D arc math, 950ms laser scan reveal, rolling buy card,
   58px glass cursor (TRY ON / DRAG), Randomizer & Favorites
   ============================================================================ */
'use strict';

window.initSpatialTryOn = (() => {
  const { CATEGORIES, ITEMS, ITEM_MAP, getItemsByCategory } = window.LEO_WARDROBE;
  const { renderModelPhotoHTML, renderCardPhotoHTML } = window.LEO_RENDERER;

  const SAVED_KEY = 'leo_photo_outfits_v1';
  const FIT_LABELS = {
    S: 'S 緊身修身',
    M: 'M 標準合身',
    L: 'L 微闊鬆弛',
    XL: 'XL 寬鬆 Oversize',
  };
  const EASE = 'cubic-bezier(.2,.8,.2,1)';
  const SCAN_EASE = 'cubic-bezier(.65,0,.35,1)';
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(pointer: fine)').matches;

  function mod(n, m) {
    return ((n % m) + m) % m;
  }

  function loadSaved() {
    try {
      const raw = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function persistSaved(list) {
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify(list));
    } catch {
      // ignore
    }
  }

  return function init() {
    const hero = document.getElementById('heroStage');
    const stage = document.getElementById('vfStage');
    const arcEl = document.getElementById('vfArc');
    const roomEl = document.getElementById('vfRoom');
    const ghostEl = document.getElementById('vfGhost');
    const tabsEl = document.getElementById('vfTabs');
    const modelCur = document.getElementById('mCur');
    const modelNext = document.getElementById('mNext');
    const gridEl = document.getElementById('vfScanGrid');
    const scanEl = document.getElementById('vfScanLine');
    const curEl = document.getElementById('vfCursor');
    const buyThumb = document.getElementById('vfBuyThumb');
    const buyName = document.getElementById('vfBuyName');
    const buyPrice = document.getElementById('vfBuyPrice');
    const buyColorLabel = document.getElementById('vfBuyColorLabel');
    const buyDots = document.getElementById('vfBuyDots');
    const buyRemoveBtn = document.getElementById('vfRemoveLayerBtn');
    const savedDrawer = document.getElementById('savedLooksDrawer');
    const savedListEl = document.getElementById('savedLooksList');
    const savedCountBadge = document.getElementById('vfSavedCount');

    if (!hero || !stage || !arcEl || !modelCur || !modelNext) return;

    // Preload all full-body cutouts gently for instant scan-line reveals
    ITEMS.forEach((it) => {
      const im = new Image();
      im.src = it.modelImg;
    });

    if (buyRemoveBtn) buyRemoveBtn.classList.add('hidden');

    const state = {
      catId: 'all',
      cards: [],
      pos: 0,
      target: 0,
      intro: reducedMotion ? 1 : 0,
      sx: 0,
      sy: 0,
      tsX: 0,
      tsY: 0,
      dragging: false,
      dragStartX: 0,
      dragP0: 0,
      dragMoved: 0,
      lastX: 0,
      lastT: 0,
      vel: 0,
      lastWheelTime: 0,
      wheelAccum: 0,
      shownCardIdx: -1,
      shownSig: '',
      currentItem: ITEMS[0],
      size: 'M',
      swatchSelections: {}, // itemId -> swatchIdx
      scanAnims: [],
      savedLooks: loadSaved(),
    };

    const modelEl = document.getElementById('vfModel');
    const buyBtn = document.getElementById('vfBuyBtn');
    const sizeLabelEl = document.getElementById('vfSizeLabel');

    function syncBuyButtonState(item = state.currentItem) {
      if (!buyBtn || !item) return;
      const w = window.LEO_WALLET_STATE;
      const owned = Array.isArray(w?.owned_item_ids) && w.owned_item_ids.includes(item.id);
      const bp = Number(w?.buying_power_hkd ?? 50000);
      buyBtn.classList.remove('is-owned', 'is-locked');
      if (owned) {
        buyBtn.textContent = '✓ 已擁有';
        buyBtn.classList.add('is-owned');
        buyBtn.disabled = false;
      } else if (w && bp < Number(item.price || 0)) {
        buyBtn.textContent = `餘額不足 · HK$${item.price.toLocaleString()}`;
        buyBtn.classList.add('is-locked');
        buyBtn.disabled = false;
      } else {
        buyBtn.textContent = `購買 HK$${item.price.toLocaleString()}`;
        buyBtn.disabled = false;
      }
    }
    window.syncWardrobeBuyButton = syncBuyButtonState;

    // -----------------------------------------------------------------------
    // 1. Sliding Glass Category Tabs
    // -----------------------------------------------------------------------
    function buildTabs() {
      const buttons = CATEGORIES.map(
        (cat) =>
          `<button type="button" class="vf-tab${cat.id === state.catId ? ' active' : ''}" data-vf-cat="${cat.id}">${cat.icon} ${cat.label}</button>`
      ).join('');
      tabsEl.innerHTML = `<div class="vf-tab-pill" id="vfTabPill"></div>${buttons}`;
      requestAnimationFrame(moveTabPill);
    }

    function moveTabPill() {
      const pill = document.getElementById('vfTabPill');
      const active = tabsEl.querySelector('.vf-tab.active');
      if (!pill || !active) return;
      pill.style.width = `${active.offsetWidth}px`;
      pill.style.transform = `translateX(${active.offsetLeft - 5}px)`;
    }

    tabsEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-vf-cat]');
      if (!btn) return;
      const nextCat = btn.dataset.vfCat;
      if (nextCat === state.catId) {
        state.target += Math.min(5, state.cards.length || 5);
        return;
      }
      state.catId = nextCat;
      tabsEl.querySelectorAll('.vf-tab').forEach((b) => b.classList.toggle('active', b === btn));
      moveTabPill();
      buildArcForCategory(nextCat, true);
    });

    // -----------------------------------------------------------------------
    // 2. Build 3D Frosted-Glass Card Arc
    // -----------------------------------------------------------------------
    function computeCardWidth() {
      const isPhone = window.innerWidth <= 767;
      const cw = isPhone
        ? Math.min(window.innerWidth * 0.31, 168)
        : Math.min(window.innerWidth * 0.145, window.innerHeight * 0.32);
      hero.style.setProperty('--CW', `${cw.toFixed(1)}px`);
      return cw;
    }

    function buildArcForCategory(catId, animateSpin = false) {
      const baseItems = getItemsByCategory(catId);
      const repeated = [];
      if (baseItems.length > 0) {
        let copies = 1;
        while (baseItems.length * copies < 10) copies += 1;
        for (let c = 0; c < copies; c += 1) {
          baseItems.forEach((item) => repeated.push(item));
        }
      }

      arcEl.innerHTML = '';
      state.cards = repeated.map((item, i) => {
        const swIdx = state.swatchSelections[item.id] || 0;
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'vf-card glass';
        el.dataset.cardIdx = String(i);
        el.setAttribute('aria-label', item.name);
        el.innerHTML = `
          <div class="vf-sheen"></div>
          ${item.badge ? `<span class="vf-card-badge">${item.badge}</span>` : ''}
          <div class="vf-g">${renderCardPhotoHTML(item, swIdx)}</div>
          <div class="vf-card-meta">
            <div class="vf-c-name">${item.name}</div>
            <div class="vf-c-sub">HK$${item.price.toLocaleString()}</div>
          </div>
        `;
        el.addEventListener('pointerenter', () => {
          setCursorState('try');
          if (!reducedMotion) {
            el.querySelector('.vf-sheen')?.animate(
              [{ transform: 'translateX(-120%) skewX(-18deg)' }, { transform: 'translateX(220%) skewX(-18deg)' }],
              { duration: 950, easing: EASE }
            );
          }
        });
        el.addEventListener('pointerleave', () => setCursorState('drag'));
        arcEl.appendChild(el);
        return { el, item, seed: i * 1.37 };
      });

      state.target = 0;
      state.pos = animateSpin ? -1.4 : 0;
      state.shownCardIdx = -1;
      computeCardWidth();
    }

    // -----------------------------------------------------------------------
    // 3. Rolling Buy Card
    // -----------------------------------------------------------------------
    function rollText(container, newText) {
      if (!container) return;
      const oldSpan = container.querySelector('.vf-ln-cur');
      if (oldSpan && oldSpan.textContent === newText) return;
      if (reducedMotion || !oldSpan) {
        container.innerHTML = `<span class="vf-ln-cur">${newText}</span>`;
        return;
      }
      const nextSpan = document.createElement('span');
      nextSpan.className = 'vf-ln-cur';
      nextSpan.textContent = newText;
      container.appendChild(nextSpan);
      oldSpan.animate([{ transform: 'translateY(0%)' }, { transform: 'translateY(-110%)' }], { duration: 600, easing: EASE, fill: 'forwards' }).onfinish = () => oldSpan.remove();
      nextSpan.animate([{ transform: 'translateY(110%)' }, { transform: 'translateY(0%)' }], { duration: 620, easing: EASE, fill: 'forwards' });
    }

    function updateBuyCard(item, swIdx) {
      if (!item) return;
      const swatches = item.swatches || [];
      const idx = Math.max(0, Math.min(swatches.length - 1, swIdx));
      const curSw = swatches[idx];

      buyThumb.innerHTML = renderCardPhotoHTML(item, idx);
      if (!reducedMotion) {
        buyThumb.animate(
          [{ transform: 'translateY(55%) scale(.8)', opacity: 0.4 }, { transform: 'translateY(0) scale(1)', opacity: 1 }],
          { duration: 620, easing: EASE }
        );
      }
      rollText(buyName, item.name);
      rollText(buyPrice, `${item.subtitle} · HK$${item.price.toLocaleString()}`);
      rollText(buyColorLabel, curSw ? `色調面料 · ${curSw.name}` : '原版高定色');

      buyDots.innerHTML = swatches
        .map(
          (sw, i) =>
            `<button type="button" class="vf-dot${i === idx ? ' active' : ''}" data-vf-swatch="${i}" style="background:${sw.dot}" title="${sw.name}" aria-label="${sw.name}"></button>`
        )
        .join('');
      syncBuyButtonState(item);
    }

    // -----------------------------------------------------------------------
    // 4. 950ms Horizontal Laser Scan-Line Try-On Reveal
    // -----------------------------------------------------------------------
    function cancelScans() {
      state.scanAnims.forEach((a) => {
        try { a.cancel(); } catch {}
      });
      state.scanAnims = [];
    }

    function runTryOnScan(item, swIdx = 0, force = false) {
      if (!item) return;
      const sig = `${item.id}:${swIdx}`;
      updateBuyCard(item, swIdx);
      if (!force && sig === state.shownSig) return;

      cancelScans();
      state.currentItem = item;
      state.swatchSelections[item.id] = swIdx;
      state.shownSig = sig;

      const html = renderModelPhotoHTML(item, swIdx);
      if (reducedMotion) {
        modelCur.innerHTML = html;
        modelCur.style.opacity = '1';
        modelNext.style.clipPath = 'inset(0 -18% 100% -18%)';
        return;
      }

      modelNext.innerHTML = html;
      const aClip = modelNext.animate([{ clipPath: 'inset(0 -18% 100% -18%)' }, { clipPath: 'inset(0 -18% 0% -18%)' }], { duration: 950, easing: SCAN_EASE, fill: 'forwards' });
      const aGrid = gridEl.animate(
        [
          { clipPath: 'inset(0 -18% 100% -18%)', opacity: 0.65 },
          { clipPath: 'inset(0 -18% 0% -18%)', opacity: 0.72, offset: 0.5 },
          { clipPath: 'inset(100% -18% 0 -18%)', opacity: 0 },
        ],
        { duration: 1092, easing: SCAN_EASE }
      );
      const aScan = scanEl.animate(
        [
          { top: '0%', transform: 'scaleX(.2)', opacity: 0 },
          { top: '6%', transform: 'scaleX(1)', opacity: 1, offset: 0.08 },
          { top: '94%', transform: 'scaleX(1)', opacity: 1, offset: 0.92 },
          { top: '100%', transform: 'scaleX(.2)', opacity: 0 },
        ],
        { duration: 950, easing: SCAN_EASE }
      );
      const aSettle = modelNext.animate([{ transform: 'scale(1.015)' }, { transform: 'scale(1)' }], { duration: 1250, easing: 'ease-out' });

      state.scanAnims = [aClip, aGrid, aScan, aSettle];
      aClip.onfinish = () => {
        modelCur.innerHTML = html;
        modelCur.style.opacity = '1';
        cancelScans();
        modelNext.style.clipPath = 'inset(0 -18% 100% -18%)';
      };
    }

    // -----------------------------------------------------------------------
    // 5. Swatches, Size Chips, Randomizer & Favorites
    // -----------------------------------------------------------------------
    buyDots?.addEventListener('click', (e) => {
      const dot = e.target.closest('[data-vf-swatch]');
      if (!dot || !state.currentItem) return;
      const swIdx = Number(dot.dataset.vfSwatch);
      state.swatchSelections[state.currentItem.id] = swIdx;
      state.cards.forEach((c) => {
        if (c.item.id === state.currentItem.id) {
          const g = c.el.querySelector('.vf-g');
          if (g) g.innerHTML = renderCardPhotoHTML(c.item, swIdx);
        }
      });
      runTryOnScan(state.currentItem, swIdx, true);
    });

    document.getElementById('vfSizeChips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-vf-size]');
      if (!chip) return;
      const sz = chip.dataset.vfSize || 'M';
      state.size = sz;
      document.querySelectorAll('#vfSizeChips .vf-sz').forEach((c) => c.classList.toggle('active', c === chip));
      if (modelEl) modelEl.dataset.fit = sz;
      if (sizeLabelEl) sizeLabelEl.textContent = `尺碼 · ${FIT_LABELS[sz] || sz}`;
      window.showToast?.(`👕 已切換尺碼為「${FIT_LABELS[sz] || sz}」（頭部比例自動鎖定）`, 1800);
    });

    buyBtn?.addEventListener('click', async () => {
      const item = state.currentItem;
      if (!item) return;
      const w = window.LEO_WALLET_STATE;
      if (Array.isArray(w?.owned_item_ids) && w.owned_item_ids.includes(item.id)) {
        window.showToast?.(`「${item.name}」已經喺你衣櫥入面，隨時可以著上身！`, 2000);
        return;
      }
      const swIdx = state.swatchSelections[item.id] || 0;
      const swName = item.swatches?.[swIdx]?.name || '原版高定色';
      buyBtn.disabled = true;
      buyBtn.textContent = '結算緊…';
      try {
        const res = await fetch('/api/wallet/buy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            item_id: item.id,
            item_name: item.name,
            price_hkd: item.price,
            size: state.size,
            swatch_name: swName,
            card_img: item.cardImg,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          buyBtn.animate(
            [{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }],
            { duration: 280 }
          );
          window.showToast?.(`⚠️ ${data.error || '餘額不足，無法購買'}`, 3400);
        } else {
          window.LEO_WALLET_STATE = data.wallet;
          if (typeof window.renderWalletUI === 'function') window.renderWalletUI(data.wallet);
          window.showToast?.(`🛍️ 成功購入「${item.name}」（尺碼 ${state.size}）！已寫入我的訂單`, 3000);
        }
      } catch (err) {
        window.showToast?.(`購買失敗：${err.message}`, 2600);
      } finally {
        syncBuyButtonState(item);
      }
    });

    function renderSavedDrawer() {
      if (savedCountBadge) savedCountBadge.textContent = String(state.savedLooks.length);
      if (!savedListEl) return;
      if (!state.savedLooks.length) {
        savedListEl.innerHTML = '<div class="empty-state-sm">暫未有收藏造型，撳左側「❤️」就可以保存！</div>';
        return;
      }
      savedListEl.innerHTML = state.savedLooks
        .map((lk, idx) => {
          const item = ITEM_MAP[lk.id];
          if (!item) return '';
          const sw = item.swatches[lk.swatch || 0];
          return `
          <div class="saved-look-card">
            <div class="sl-preview">${renderCardPhotoHTML(item, lk.swatch || 0)}</div>
            <div class="sl-info">
              <div class="sl-name">${item.name}</div>
              <div class="sl-meta">${sw?.name || '原色'} · ${lk.createdAt}</div>
              <div class="sl-actions">
                <button type="button" class="btn-accent btn-sm" data-apply-saved="${idx}">換上</button>
                <button type="button" class="btn-glass btn-sm" data-del-saved="${idx}">刪除</button>
              </div>
            </div>
          </div>`;
        })
        .join('');
    }

    function setSavedDrawer(open) {
      savedDrawer?.classList.toggle('open', open);
      document.getElementById('drawerBackdrop')?.classList.toggle('open', open);
    }

    document.getElementById('vfRandomBtn')?.addEventListener('click', () => {
      const pickIdx = Math.floor(Math.random() * ITEMS.length);
      const item = ITEMS[pickIdx];
      const sw = Math.floor(Math.random() * item.swatches.length);
      runTryOnScan(item, sw, true);
      window.showToast?.(`🎲 隨機靈感：${item.name}（${item.swatches[sw].name}）`, 2000);
    });

    document.getElementById('vfSaveBtn')?.addEventListener('click', () => {
      if (!state.currentItem) return;
      const swIdx = state.swatchSelections[state.currentItem.id] || 0;
      state.savedLooks.unshift({ id: state.currentItem.id, swatch: swIdx, createdAt: new Date().toLocaleDateString('zh-HK') });
      if (state.savedLooks.length > 24) state.savedLooks.pop();
      persistSaved(state.savedLooks);
      renderSavedDrawer();
      window.showToast?.(`❤️ 已收藏「${state.currentItem.name}」`, 2000);
    });

    document.getElementById('vfSavedOpenBtn')?.addEventListener('click', () => {
      renderSavedDrawer();
      setSavedDrawer(true);
    });
    document.getElementById('savedLooksClose')?.addEventListener('click', () => setSavedDrawer(false));
    document.getElementById('drawerBackdrop')?.addEventListener('click', () => setSavedDrawer(false));

    document.getElementById('vfResetBtn')?.addEventListener('click', () => {
      state.swatchSelections = {};
      state.catId = 'all';
      tabsEl.querySelectorAll('.vf-tab').forEach((b) => b.classList.toggle('active', b.dataset.vfCat === 'all'));
      moveTabPill();
      buildArcForCategory('all', false);
      runTryOnScan(ITEMS[0], 0, true);
      window.showToast?.('↺ 已還原本尊原裝炭灰雙排西裝', 1800);
    });

    document.getElementById('vfModeToggle')?.addEventListener('click', () => {
      window.showToast?.('📸 真人寫實模式已啟用（點下方圓點可保護人臉獨立換色調）', 2200);
    });

    savedListEl?.addEventListener('click', (e) => {
      const app = e.target.closest('[data-apply-saved]');
      if (app) {
        const lk = state.savedLooks[Number(app.dataset.applySaved)];
        const item = lk && ITEM_MAP[lk.id];
        if (item) {
          runTryOnScan(item, lk.swatch || 0, true);
          setSavedDrawer(false);
          window.showToast?.(`✨ 已換上「${item.name}」`, 1800);
        }
        return;
      }
      const del = e.target.closest('[data-del-saved]');
      if (del) {
        state.savedLooks.splice(Number(del.dataset.delSaved), 1);
        persistSaved(state.savedLooks);
        renderSavedDrawer();
      }
    });

    // -----------------------------------------------------------------------
    // 6. 58px Glass Spatial Cursor (fine pointers over #heroStage only)
    // -----------------------------------------------------------------------
    let curX = window.innerWidth / 2;
    let curY = window.innerHeight / 2;
    let curTX = curX;
    let curTY = curY;

    function setCursorState(mode) {
      if (!curEl || !finePointer) return;
      curEl.classList.remove('is-try', 'is-drag', 'is-btn');
      if (mode) curEl.classList.add(`is-${mode}`);
    }

    if (finePointer && curEl) {
      hero.addEventListener('pointermove', (e) => {
        curTX = e.clientX;
        curTY = e.clientY;
        const rect = hero.getBoundingClientRect();
        curEl.classList.toggle('is-visible', e.clientY >= rect.top && e.clientY <= rect.bottom);
        state.tsX = (e.clientX / Math.max(1, window.innerWidth)) - 0.5;
        state.tsY = (e.clientY / Math.max(1, window.innerHeight)) - 0.5;
      }, { passive: true });
      hero.addEventListener('pointerleave', () => curEl.classList.remove('is-visible'));
      hero.querySelectorAll('button, a').forEach((el) => {
        if (!el.classList.contains('vf-card')) {
          el.addEventListener('pointerenter', () => setCursorState('btn'));
          el.addEventListener('pointerleave', () => setCursorState('drag'));
        }
      });
      setCursorState('drag');
    }

    // -----------------------------------------------------------------------
    // 7. Drag, Flick, Click, Wheel & Keys
    // -----------------------------------------------------------------------
    function getXsTable() {
      const W = window.innerWidth;
      return (W <= 767 ? [0, 0.36, 0.5, 0.56, 0.6, 0.62] : [0, 0.215, 0.345, 0.432, 0.49, 0.52]).map((k) => k * W);
    }

    function xAt(a, xs) {
      const i = Math.min(xs.length - 2, Math.floor(a));
      const f = Math.min(1, Math.max(0, a - i));
      return xs[i] + (xs[i + 1] - xs[i]) * f;
    }

    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      state.dragging = true;
      state.dragStartX = e.clientX;
      state.dragP0 = state.pos;
      state.dragMoved = 0;
      state.lastX = e.clientX;
      state.lastT = performance.now();
      state.vel = 0;
      curEl?.classList.add('is-down');
      setCursorState('drag');
    });

    window.addEventListener('pointermove', (e) => {
      if (!state.dragging) return;
      const xs = getXsTable();
      const dx = e.clientX - state.dragStartX;
      state.dragMoved = Math.max(state.dragMoved, Math.abs(dx));
      state.pos = state.dragP0 - dx / Math.max(120, xs[1]);
      const now = performance.now();
      const dt = Math.max(8, now - state.lastT);
      state.vel = (e.clientX - state.lastX) / dt;
      state.lastX = e.clientX;
      state.lastT = now;
    }, { passive: true });

    window.addEventListener('pointerup', (e) => {
      if (!state.dragging) return;
      state.dragging = false;
      curEl?.classList.remove('is-down');
      if (state.dragMoved < 6) {
        const cardEl = e.target.closest?.('.vf-card');
        if (cardEl) {
          const ci = Number(cardEl.dataset.cardIdx);
          const N = state.cards.length;
          if (N > 0) {
            const half = N / 2;
            const u = mod(ci - state.pos + half, N) - half;
            state.target = Math.round(state.pos + u);
          }
          return;
        }
      }
      state.target = Math.round(state.pos - state.vel * 3.2);
    });

    stage.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) && !e.shiftKey) return;
      e.preventDefault();
      state.wheelAccum += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const now = performance.now();
      if (Math.abs(state.wheelAccum) > 55 && now - state.lastWheelTime > 260) {
        state.target += state.wheelAccum > 0 ? 1 : -1;
        state.wheelAccum = 0;
        state.lastWheelTime = now;
      }
    }, { passive: false });

    document.getElementById('vfArrLeft')?.addEventListener('click', () => { state.target -= 1; });
    document.getElementById('vfArrRight')?.addEventListener('click', () => { state.target += 1; });

    window.addEventListener('keydown', (e) => {
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (window.scrollY > window.innerHeight * 0.6) return;
      if (e.key === 'ArrowLeft') state.target -= 1;
      if (e.key === 'ArrowRight') state.target += 1;
    });

    window.addEventListener('resize', () => {
      computeCardWidth();
      moveTabPill();
    });

    // -----------------------------------------------------------------------
    // 8. Main Animation Frame Loop
    // -----------------------------------------------------------------------
    function frameLoop(tMs) {
      const t = tMs * 0.001;
      const H = Math.max(540, hero.clientHeight || window.innerHeight);
      const xs = getXsTable();

      if (reducedMotion) {
        state.intro = 1;
        state.pos = state.target;
      } else {
        state.intro = Math.min(1, state.intro + 0.015);
        if (!state.dragging) state.pos += (state.target - state.pos) * 0.11;
      }
      const ie = 1 - Math.pow(1 - state.intro, 3);

      state.sx += (state.tsX - state.sx) * 0.06;
      state.sy += (state.tsY - state.sy) * 0.06;

      if (roomEl) {
        roomEl.style.transform = `translate3d(${(-state.sx * 22).toFixed(2)}px, ${(-state.sy * 14).toFixed(2)}px, 0) scale(${(1.08 - 0.03 * ie).toFixed(4)})`;
      }
      if (ghostEl) {
        ghostEl.style.transform = `translate(calc(-50% - ${(state.sx * 40).toFixed(1)}px), ${(-state.sy * 16).toFixed(1)}px)`;
        ghostEl.querySelectorAll('span').forEach((sp, i) => {
          sp.style.transform = `translateY(${((1 - ie) * (60 + 30 * i)).toFixed(1)}px)`;
        });
      }

      const N = state.cards.length;
      const half = N / 2;
      for (let i = 0; i < N; i += 1) {
        const { el, seed } = state.cards[i];
        const u = mod(i - state.pos + half, N) - half;
        const a = Math.abs(u);
        const sg = Math.sign(u);
        const x = sg * xAt(a, xs) * ie;

        let s, z, op, ry, blur = 0;
        if (a < 1) {
          s = 0.55 + 0.45 * a;
          z = -260 * (1 - a);
          op = a;
          ry = -sg * 16 * a;
        } else {
          s = 1 / (1 + 0.3 * Math.pow(a - 1, 1.15));
          z = -110 * (a - 1);
          ry = -sg * (16 + 9 * Math.min(2, a - 1));
          blur = Math.max(0, a - 1.6) * 2.2;
          op = a > 3.4 ? Math.max(0, 1 - (a - 3.4) / 0.8) : 1;
        }

        const bob = reducedMotion ? 0 : Math.sin(t * 1.1 + seed) * H * 0.006 * Math.min(1, a);
        const y = bob - (1 - s) * H * 0.04;
        ry += state.sx * 10;
        const finalOp = op * ie;

        if (finalOp < 0.015) {
          el.style.visibility = 'hidden';
        } else {
          el.style.visibility = 'visible';
          el.style.opacity = finalOp.toFixed(3);
          el.style.zIndex = String(a < 0.88 ? 1 : Math.round(100 - 10 * a));
          el.style.filter = blur > 0.1 ? `blur(${blur.toFixed(1)}px)` : 'none';
          el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) perspective(1300px) translateZ(${z.toFixed(1)}px) rotateY(${ry.toFixed(1)}deg) rotateX(${(-state.sy * 6).toFixed(1)}deg) scale(${(s * (0.6 + 0.4 * ie)).toFixed(4)})`;
        }
      }

      if (!state.dragging && Math.abs(state.target - state.pos) < 0.04 && N > 0) {
        const idx = mod(Math.round(state.target), N);
        if (idx !== state.shownCardIdx) {
          state.shownCardIdx = idx;
          const item = state.cards[idx].item;
          runTryOnScan(item, state.swatchSelections[item.id] || 0, false);
        }
      }

      if (finePointer && curEl) {
        curX += (curTX - curX) * 0.22;
        curY += (curTY - curY) * 0.22;
        curEl.style.transform = `translate3d(${(curX - 29).toFixed(1)}px, ${(curY - 29).toFixed(1)}px, 0)`;
      }

      requestAnimationFrame(frameLoop);
    }

    buildTabs();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(moveTabPill);
    }
    buildArcForCategory('all', false);
    renderSavedDrawer();
    modelCur.innerHTML = '';
    modelCur.style.opacity = '0';
    state.shownCardIdx = 0;
    runTryOnScan(ITEMS[0], 0, true);
    requestAnimationFrame(frameLoop);
  };
})();
