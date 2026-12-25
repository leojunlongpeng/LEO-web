/* ============================================================================
   Fart Raft — Pure Web Audio API Procedural Sound Engine (Zero External Files)
   ============================================================================ */
'use strict';

window.FartAudio = (() => {
  let ctx = null;
  let muted = localStorage.getItem('fr_muted') === '1';

  function ensureCtx() {
    if (muted) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function unlock() {
    ensureCtx();
  }

  function isMuted() {
    return muted;
  }

  function toggleMute() {
    muted = !muted;
    localStorage.setItem('fr_muted', muted ? '1' : '0');
    return muted;
  }

  function createNoiseBuffer(ac, dur) {
    const len = Math.max(1, Math.floor(ac.sampleRate * dur));
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  function playFart(charge = 0.5, isGolden = false) {
    const ac = ensureCtx();
    if (!ac) return;
    const t0 = ac.currentTime;
    const c = Math.max(0.05, Math.min(1, Number(charge) || 0.4));
    const dur = 0.14 + c * 0.42;

    // Main low brassy buzz oscillator
    const osc = ac.createOscillator();
    osc.type = 'sawtooth';
    const baseFreq = (135 - c * 62) * (0.9 + Math.random() * 0.22);
    osc.frequency.setValueAtTime(baseFreq * 1.18, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(38, baseFreq * 0.58), t0 + dur);

    // Sputter LFO for hilarious flapping texture
    const lfo = ac.createOscillator();
    const lfoGain = ac.createGain();
    lfo.frequency.setValueAtTime(16 + (1 - c) * 14, t0);
    lfoGain.gain.setValueAtTime(18 + c * 28, t0);
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    const filter = ac.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(420 + c * 320, t0);
    filter.Q.setValueAtTime(5.5, t0);

    const gain = ac.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.18 + c * 0.14, t0 + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ac.destination);

    // Breath puff noise layer
    const noise = ac.createBufferSource();
    noise.buffer = createNoiseBuffer(ac, dur);
    const nFilter = ac.createBiquadFilter();
    nFilter.type = 'bandpass';
    nFilter.frequency.setValueAtTime(240 + c * 180, t0);
    nFilter.Q.setValueAtTime(1.8, t0);
    const nGain = ac.createGain();
    nGain.gain.setValueAtTime(0.06 + c * 0.08, t0);
    nGain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);

    noise.connect(nFilter);
    nFilter.connect(nGain);
    nGain.connect(ac.destination);

    osc.start(t0);
    lfo.start(t0);
    noise.start(t0);
    osc.stop(t0 + dur + 0.02);
    lfo.stop(t0 + dur + 0.02);
    noise.stop(t0 + dur + 0.02);

    if (isGolden) {
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        const sOsc = ac.createOscillator();
        const sGain = ac.createGain();
        sOsc.type = 'triangle';
        const st = t0 + i * 0.055;
        sOsc.frequency.setValueAtTime(freq, st);
        sGain.gain.setValueAtTime(0.001, st);
        sGain.gain.linearRampToValueAtTime(0.09, st + 0.015);
        sGain.gain.exponentialRampToValueAtTime(0.001, st + 0.22);
        sOsc.connect(sGain);
        sGain.connect(ac.destination);
        sOsc.start(st);
        sOsc.stop(st + 0.24);
      });
    }
  }

  function playFizzle() {
    const ac = ensureCtx();
    if (!ac) return;
    const t0 = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(620, t0);
    osc.frequency.exponentialRampToValueAtTime(190, t0 + 0.34);
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.11, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.36);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + 0.38);
  }

  function playSlap() {
    const ac = ensureCtx();
    if (!ac) return;
    const t0 = ac.currentTime;
    const noise = ac.createBufferSource();
    noise.buffer = createNoiseBuffer(ac, 0.11);
    const filter = ac.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(1100, t0);
    const gain = ac.createGain();
    gain.gain.setValueAtTime(0.26, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.09);
    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ac.destination);
    noise.start(t0);
    noise.stop(t0 + 0.11);

    // Crisp pop
    const osc = ac.createOscillator();
    const og = ac.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, t0);
    osc.frequency.exponentialRampToValueAtTime(95, t0 + 0.06);
    og.gain.setValueAtTime(0.18, t0);
    og.gain.exponentialRampToValueAtTime(0.001, t0 + 0.07);
    osc.connect(og);
    og.connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + 0.08);
  }

  function playBeans() {
    const ac = ensureCtx();
    if (!ac) return;
    const t0 = ac.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      const st = t0 + i * 0.055;
      osc.frequency.setValueAtTime(freq, st);
      gain.gain.setValueAtTime(0.001, st);
      gain.gain.linearRampToValueAtTime(0.12, st + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, st + 0.24);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(st);
      osc.stop(st + 0.26);
    });
  }

  function playBump(intensity = 0.6) {
    const ac = ensureCtx();
    if (!ac) return;
    const t0 = ac.currentTime;
    const k = Math.max(0.2, Math.min(1, intensity));
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(160 * (0.9 + k * 0.2), t0);
    osc.frequency.exponentialRampToValueAtTime(52, t0 + 0.14);
    gain.gain.setValueAtTime(0.22 * k, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.16);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + 0.18);
  }

  function playSplash() {
    const ac = ensureCtx();
    if (!ac) return;
    const t0 = ac.currentTime;
    const noise = ac.createBufferSource();
    noise.buffer = createNoiseBuffer(ac, 0.45);
    const filter = ac.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(900, t0);
    filter.frequency.exponentialRampToValueAtTime(220, t0 + 0.42);
    const gain = ac.createGain();
    gain.gain.setValueAtTime(0.24, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.45);
    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ac.destination);
    noise.start(t0);
    noise.stop(t0 + 0.46);
  }

  function playCheckpoint() {
    const ac = ensureCtx();
    if (!ac) return;
    const t0 = ac.currentTime;
    [440, 554.37, 659.25, 880].forEach((freq, i) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'triangle';
      const st = t0 + i * 0.08;
      osc.frequency.setValueAtTime(freq, st);
      gain.gain.setValueAtTime(0.001, st);
      gain.gain.linearRampToValueAtTime(0.14, st + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, st + 0.3);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(st);
      osc.stop(st + 0.32);
    });
  }

  function playVictory() {
    const ac = ensureCtx();
    if (!ac) return;
    const t0 = ac.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5, 1318.5];
    const times = [0, 0.11, 0.22, 0.34, 0.5, 0.62, 0.78];
    notes.forEach((freq, i) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = i >= 5 ? 'triangle' : 'square';
      const st = t0 + times[i];
      osc.frequency.setValueAtTime(freq, st);
      gain.gain.setValueAtTime(0.001, st);
      gain.gain.linearRampToValueAtTime(i >= 5 ? 0.14 : 0.08, st + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, st + (i === notes.length - 1 ? 0.7 : 0.22));
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(st);
      osc.stop(st + 0.75);
    });
  }

  return {
    unlock,
    isMuted,
    toggleMute,
    playFart,
    playFizzle,
    playSlap,
    playBeans,
    playBump,
    playSplash,
    playCheckpoint,
    playVictory,
  };
})();
