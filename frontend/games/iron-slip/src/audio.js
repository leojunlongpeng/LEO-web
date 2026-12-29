import { CombatEventType } from './contracts.js';

export function createAudioEngine() {
  let ctx = null;
  let masterGain = null;
  let compressor = null;
  let crowdGain = null;
  let crowdFilter = null;
  let muted = false;
  let beatTimer = 0;
  let crowdSurge = 0;

  function ensureNoiseBuffer(seconds = 1.0) {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  function unlock() {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    ctx = new AudioCtx();
    compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.knee.value = 18;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.14;

    masterGain = ctx.createGain();
    masterGain.gain.value = muted ? 0 : 0.72;

    compressor.connect(masterGain);
    masterGain.connect(ctx.destination);

    // Ambient crowd bed (looped filtered noise)
    const crowdSrc = ctx.createBufferSource();
    crowdSrc.buffer = ensureNoiseBuffer(2.5);
    crowdSrc.loop = true;

    crowdFilter = ctx.createBiquadFilter();
    crowdFilter.type = 'bandpass';
    crowdFilter.frequency.value = 520;
    crowdFilter.Q.value = 0.65;

    crowdGain = ctx.createGain();
    crowdGain.gain.value = 0.04;

    crowdSrc.connect(crowdFilter);
    crowdFilter.connect(crowdGain);
    crowdGain.connect(compressor);
    crowdSrc.start();
  }

  function setMuted(flag) {
    muted = !!flag;
    if (masterGain && ctx) {
      masterGain.gain.setTargetAtTime(muted ? 0 : 0.72, ctx.currentTime, 0.02);
    }
  }

  function playWhoosh() {
    if (!ctx || muted) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = ensureNoiseBuffer(0.18);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(680, now);
    filter.frequency.exponentialRampToValueAtTime(220, now + 0.16);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.12, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(compressor);
    src.start(now);
    src.stop(now + 0.18);
  }

  function playImpact(intensity = 1.0, blocked = false) {
    if (!ctx || muted) return;
    const now = ctx.currentTime;

    // Layer 1: Sub thump
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(blocked ? 95 : 135, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.16);
    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.42 * intensity, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(subGain);
    subGain.connect(compressor);
    osc.start(now);
    osc.stop(now + 0.19);

    // Layer 2: Leather slap
    const noise = ctx.createBufferSource();
    noise.buffer = ensureNoiseBuffer(0.12);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = blocked ? 420 : 1250;
    bp.Q.value = 1.1;
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.32 * intensity, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    noise.connect(bp);
    bp.connect(nGain);
    nGain.connect(compressor);
    noise.start(now);
    noise.stop(now + 0.12);
  }

  function playBell(rings = 1) {
    if (!ctx || muted) return;
    const now = ctx.currentTime;
    for (let r = 0; r < rings; r++) {
      const start = now + r * 0.28;
      [660, 1320, 1985].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        osc.type = i === 0 ? 'sine' : 'triangle';
        osc.frequency.value = freq;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.18 / (i + 1), start);
        g.gain.exponentialRampToValueAtTime(0.001, start + 1.1);
        osc.connect(g);
        g.connect(compressor);
        osc.start(start);
        osc.stop(start + 1.15);
      });
    }
  }

  function playHeartbeat() {
    if (!ctx || muted) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(58, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.14);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(g);
    g.connect(compressor);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  function update(dt, snapshot) {
    if (!ctx || !snapshot) return;

    // Crowd tension modulation
    crowdSurge = Math.max(0, crowdSurge - dt * 0.85);
    const tension = snapshot.matchTension || 0.2;
    if (crowdGain && crowdFilter) {
      const targetVol = 0.03 + tension * 0.07 + crowdSurge * 0.16;
      crowdGain.gain.setTargetAtTime(targetVol, ctx.currentTime, 0.12);
      crowdFilter.frequency.setTargetAtTime(420 + tension * 340 + crowdSurge * 480, ctx.currentTime, 0.15);
    }

    // Low HP / Stamina heartbeat
    const lowVital = snapshot.player.hp < 35 || snapshot.player.stamina < 22;
    if (lowVital) {
      beatTimer -= dt;
      if (beatTimer <= 0) {
        playHeartbeat();
        beatTimer = 0.72;
      }
    }

    if (!snapshot.events?.length) return;
    for (const ev of snapshot.events) {
      if (ev.type === CombatEventType.STRIKE_LAUNCH) playWhoosh();
      else if (ev.type === CombatEventType.HIT_COUNTER) {
        playImpact(1.45, false);
        crowdSurge = 1.0;
      } else if (ev.type === CombatEventType.HIT_CLEAN) {
        playImpact(ev.who === 'player' ? 1.15 : 1.0, false);
        crowdSurge = Math.max(crowdSurge, 0.45);
      } else if (ev.type === CombatEventType.HIT_BLOCKED) {
        playImpact(0.75, true);
      } else if (ev.type === CombatEventType.ROUND_START) {
        playBell(1);
      } else if (ev.type === CombatEventType.ROUND_END || ev.type === CombatEventType.KNOCKOUT) {
        playBell(3);
        crowdSurge = 1.0;
      }
    }
  }

  return {
    unlock,
    update,
    setMuted,
  };
}
