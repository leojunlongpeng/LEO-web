import { CombatEventType, GameState } from './contracts.js';

const QUALITY_ORDER = ['ULTRA', 'HIGH', 'LOW'];

export function createUiController(handlers = {}) {
  const el = {
    overlayTitle: document.getElementById('overlay-title'),
    overlayEnd: document.getElementById('overlay-end'),
    hudTop: document.getElementById('hud-top'),
    hudBottom: document.getElementById('hud-bottom'),
    btnStart: document.getElementById('btn-start'),
    btnRestart: document.getElementById('btn-restart'),
    btnQuality: document.getElementById('btn-quality'),
    btnMute: document.getElementById('btn-mute'),
    loadingStatus: document.getElementById('loading-status'),
    playerHp: document.getElementById('player-hp-bar'),
    playerStam: document.getElementById('player-stamina-bar'),
    playerGuard: document.getElementById('player-guard-chip'),
    oppHp: document.getElementById('opp-hp-bar'),
    oppStam: document.getElementById('opp-stamina-bar'),
    oppGuard: document.getElementById('opp-guard-chip'),
    roundNum: document.getElementById('round-num'),
    roundTimer: document.getElementById('round-timer'),
    statSlips: document.getElementById('stat-slips'),
    statCounters: document.getElementById('stat-counters'),
    statCombo: document.getElementById('stat-combo'),
    fxSlip: document.getElementById('fx-slip'),
    fxDamage: document.getElementById('fx-damage'),
    fxCounter: document.getElementById('fx-counter'),
    endKicker: document.getElementById('end-kicker'),
    endTitle: document.getElementById('end-title'),
    endSummary: document.getElementById('end-summary'),
  };

  let qualityIdx = 0;
  let muted = false;
  let bannerTimer = 0;
  let damageFlash = 0;

  function formatTimer(sec) {
    const s = Math.max(0, Math.ceil(sec || 0));
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function showBanner(text, duration = 0.65) {
    if (!el.fxCounter) return;
    el.fxCounter.textContent = text;
    el.fxCounter.classList.add('is-visible');
    bannerTimer = duration;
  }

  function setLoadingStatus(text) {
    if (el.loadingStatus) el.loadingStatus.textContent = text;
  }

  function bindActions() {
    el.btnStart?.addEventListener('click', () => {
      handlers.onStart?.();
    });
    el.btnRestart?.addEventListener('click', () => {
      handlers.onRestart?.();
    });
    el.btnQuality?.addEventListener('click', () => {
      qualityIdx = (qualityIdx + 1) % QUALITY_ORDER.length;
      const level = QUALITY_ORDER[qualityIdx];
      if (el.btnQuality) el.btnQuality.textContent = level;
      handlers.onQualityChange?.(level);
    });
    el.btnMute?.addEventListener('click', () => {
      muted = !muted;
      if (el.btnMute) el.btnMute.textContent = muted ? 'SFX OFF' : 'SFX ON';
      handlers.onMuteToggle?.(muted);
    });
  }

  function update(snapshot) {
    if (!snapshot) return;

    const isTitle = snapshot.gameState === GameState.TITLE;
    const isEnd = snapshot.gameState === GameState.VICTORY || snapshot.gameState === GameState.DEFEAT;
    const isFight = !isTitle && !isEnd;

    el.overlayTitle?.classList.toggle('is-hidden', !isTitle);
    el.overlayEnd?.classList.toggle('is-hidden', !isEnd);
    el.hudTop?.classList.toggle('is-hidden', !isFight);
    el.hudBottom?.classList.toggle('is-hidden', !isFight);

    if (el.playerHp) el.playerHp.style.width = `${Math.max(0, (snapshot.player.hp / snapshot.player.maxHp) * 100)}%`;
    if (el.playerStam) el.playerStam.style.width = `${Math.max(0, (snapshot.player.stamina / snapshot.player.maxStamina) * 100)}%`;
    if (el.oppHp) el.oppHp.style.width = `${Math.max(0, (snapshot.opponent.hp / snapshot.opponent.maxHp) * 100)}%`;
    if (el.oppStam) el.oppStam.style.width = `${Math.max(0, (snapshot.opponent.stamina / snapshot.opponent.maxStamina) * 100)}%`;

    if (el.playerGuard) el.playerGuard.textContent = `GUARD: ${snapshot.player.guardState.toUpperCase()}`;
    if (el.oppGuard) el.oppGuard.textContent = `GUARD: ${snapshot.opponent.guardState.toUpperCase()}`;

    if (el.roundNum) el.roundNum.textContent = String(snapshot.round || 1);
    if (el.roundTimer) el.roundTimer.textContent = formatTimer(snapshot.roundTimer);

    if (el.statSlips) el.statSlips.textContent = String(snapshot.player.stats.slips);
    if (el.statCounters) el.statCounters.textContent = String(snapshot.player.stats.counters);
    if (el.statCombo) el.statCombo.textContent = String(snapshot.player.stats.combo);

    if (el.fxSlip) {
      el.fxSlip.style.opacity = snapshot.player.slipWindow > 0 ? '0.95' : '0';
    }

    if (snapshot.events?.length) {
      for (const ev of snapshot.events) {
        if (ev.type === CombatEventType.SLIP) showBanner('SLIP!', 0.52);
        else if (ev.type === CombatEventType.HIT_COUNTER) showBanner('COUNTER 2X!', 0.65);
        else if (ev.type === CombatEventType.GUARD_BREAK) showBanner('GUARD BREAK!', 0.72);
        else if (ev.type === CombatEventType.HIT_CLEAN && ev.who === 'player') damageFlash = 1.0;
      }
    }

    if (damageFlash > 0) {
      damageFlash = Math.max(0, damageFlash - 0.08);
      if (el.fxDamage) el.fxDamage.style.opacity = String(damageFlash.toFixed(2));
    }

    if (bannerTimer > 0) {
      bannerTimer -= 0.016;
      if (bannerTimer <= 0) {
        el.fxCounter?.classList.remove('is-visible');
      }
    }

    if (isEnd) {
      const won = snapshot.gameState === GameState.VICTORY;
      if (el.endKicker) el.endKicker.textContent = snapshot.opponent.isKnockedOut ? 'KNOCKOUT' : `ROUND ${snapshot.round}`;
      if (el.endTitle) el.endTitle.textContent = won ? 'VICTORY' : 'DEFEAT';
      if (el.endSummary) {
        const st = snapshot.player.stats;
        el.endSummary.textContent = `命中 ${st.landed} · 摇闪 ${st.slips} · 反击暴击 ${st.counters}`;
      }
    }
  }

  return {
    update,
    bindActions,
    setLoadingStatus,
  };
}
