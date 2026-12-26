export class ProceduralAudioEngine {
  private ctx: AudioContext | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineSub: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private screechGain: GainNode | null = null;
  private muted = false;
  private unlocked = false;
  private crosswalkTimer = 0;
  private sirenTimer = 0;
  private sirenOsc: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenHigh = false;

  unlock(): void {
    if (this.unlocked) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.unlocked = true;

      this.engineGain = this.ctx.createGain();
      this.engineGain.gain.value = 0.0;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 340; // Refined Rolls-Royce V12 acoustic hush

      this.engineOsc = this.ctx.createOscillator();
      this.engineOsc.type = 'sawtooth';
      this.engineOsc.frequency.value = 54;

      this.engineSub = this.ctx.createOscillator();
      this.engineSub.type = 'triangle';
      this.engineSub.frequency.value = 27;

      this.engineOsc.connect(filter);
      this.engineSub.connect(filter);
      filter.connect(this.engineGain);
      this.engineGain.connect(this.ctx.destination);
      this.engineOsc.start();
      this.engineSub.start();

      // Tire screech noise loop
      const buf = this.ctx.createBuffer(1, this.ctx.sampleRate * 1.5, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const noise = this.ctx.createBufferSource();
      noise.buffer = buf;
      noise.loop = true;

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1850;
      bp.Q.value = 5.5;

      this.screechGain = this.ctx.createGain();
      this.screechGain.gain.value = 0;
      noise.connect(bp);
      bp.connect(this.screechGain);
      this.screechGain.connect(this.ctx.destination);
      noise.start();

      // Authentic Hong Kong Police Force Hi-Lo two-tone siren (670Hz <-> 910Hz)
      this.sirenOsc = this.ctx.createOscillator();
      this.sirenOsc.type = 'sawtooth';
      this.sirenOsc.frequency.value = 670;
      const sirenFilter = this.ctx.createBiquadFilter();
      sirenFilter.type = 'lowpass';
      sirenFilter.frequency.value = 1400;
      this.sirenGain = this.ctx.createGain();
      this.sirenGain.gain.value = 0;
      this.sirenOsc.connect(sirenFilter);
      sirenFilter.connect(this.sirenGain);
      this.sirenGain.connect(this.ctx.destination);
      this.sirenOsc.start();
    } catch {
      // ignore blocked audio
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted && this.engineGain && this.screechGain && this.ctx) {
      this.engineGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      this.screechGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      this.sirenGain?.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    }
  }

  updateSiren(dt: number, stars: number, nearestCopDist: number): void {
    if (!this.ctx || !this.sirenOsc || !this.sirenGain) return;
    if (this.muted || this.ctx.state !== 'running' || stars <= 0 || nearestCopDist > 160) {
      this.sirenGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.12);
      return;
    }
    this.sirenTimer -= dt;
    if (this.sirenTimer <= 0) {
      this.sirenTimer = 0.42;
      this.sirenHigh = !this.sirenHigh;
      this.sirenOsc.frequency.setTargetAtTime(this.sirenHigh ? 910 : 670, this.ctx.currentTime, 0.015);
    }
    const proximity = Math.max(0.15, 1 - nearestCopDist / 160);
    this.sirenGain.gain.setTargetAtTime(0.024 * proximity, this.ctx.currentTime, 0.08);
  }

  playSprayChime(): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      g.gain.setValueAtTime(0.045, now + i * 0.07);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.07 + 0.35);
      osc.connect(g);
      g.connect(this.ctx!.destination);
      osc.start(now + i * 0.07);
      osc.stop(now + i * 0.07 + 0.38);
    });
  }

  playBustedThud(): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(36, now + 0.65);
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.72);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.75);
  }

  update(dt: number, driving: boolean, rpm: number, drifting: boolean, speedKmh: number, nearCrosswalk: boolean, ewGreen: boolean): void {
    if (!this.ctx || !this.engineGain || !this.engineOsc || !this.engineSub || !this.screechGain) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    if (driving) {
      const f = 46 + rpm * 120;
      this.engineOsc.frequency.setTargetAtTime(f, now, 0.06);
      this.engineSub.frequency.setTargetAtTime(f * 0.5, now, 0.06);
      this.engineGain.gain.setTargetAtTime(0.018 + rpm * 0.036, now, 0.08);
      const sVol = drifting && speedKmh > 22 ? Math.min(0.045, (speedKmh / 140) * 0.045) : 0;
      this.screechGain.gain.setTargetAtTime(sVol, now, 0.05);
    } else {
      this.engineGain.gain.setTargetAtTime(0, now, 0.12);
      this.screechGain.gain.setTargetAtTime(0, now, 0.08);
    }

    // Authentic Hong Kong pedestrian crossing electronic pulse ("哒哒哒—哒哒哒")!
    if (nearCrosswalk && !driving) {
      this.crosswalkTimer -= dt;
      if (this.crosswalkTimer <= 0) {
        this.crosswalkTimer = ewGreen ? 0.14 : 0.72;
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = ewGreen ? 1480 : 980;
        g.gain.setValueAtTime(0.014, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.05);
      }
    }
  }

  playHorn(isTram = false): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (isTram) {
      // Classic HK "Ding-Ding" brass bell!
      [0, 0.22].forEach((offset) => {
        const osc = this.ctx!.createOscillator();
        const g = this.ctx!.createGain();
        osc.type = 'sine';
        osc.frequency.value = 1760;
        g.gain.setValueAtTime(0.055, now + offset);
        g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.19);
        osc.connect(g);
        g.connect(this.ctx!.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.2);
      });
      return;
    }
    [320, 405].forEach((freq) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'sawtooth';
      osc.frequency.value = freq;
      g.gain.setValueAtTime(0.032, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc.connect(g);
      g.connect(this.ctx!.destination);
      osc.start(now);
      osc.stop(now + 0.32);
    });
  }

  playImpact(strength: number): void {
    if (this.muted || !this.ctx || strength <= 0.05) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(135, now);
    osc.frequency.exponentialRampToValueAtTime(30, now + 0.2);
    g.gain.setValueAtTime(Math.min(0.16, 0.05 + strength * 0.12), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  playAlertChime(): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.setValueAtTime(880, now + 0.1);
    g.gain.setValueAtTime(0.045, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  dispose(): void {
    try { this.ctx?.close(); } catch { /* ignore */ }
  }
}
