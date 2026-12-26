export class ProceduralAudioEngine {
  private ctx: AudioContext | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineSub: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private screechGain: GainNode | null = null;
  private muted = false;
  private unlocked = false;

  unlock(): void {
    if (this.unlocked) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.unlocked = true;

      // Engine harmonic drone synth
      this.engineGain = this.ctx.createGain();
      this.engineGain.gain.value = 0.0;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 420;

      this.engineOsc = this.ctx.createOscillator();
      this.engineOsc.type = 'sawtooth';
      this.engineOsc.frequency.value = 65;

      this.engineSub = this.ctx.createOscillator();
      this.engineSub.type = 'triangle';
      this.engineSub.frequency.value = 32.5;

      this.engineOsc.connect(filter);
      this.engineSub.connect(filter);
      filter.connect(this.engineGain);
      this.engineGain.connect(this.ctx.destination);
      this.engineOsc.start();
      this.engineSub.start();

      // Tire screech filtered white noise loop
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
    } catch {
      // gracefully ignore blocked audio context
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted && this.engineGain && this.screechGain && this.ctx) {
      this.engineGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      this.screechGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    }
  }

  update(rpm: number, drifting: boolean, speedKmh: number, nitro: boolean): void {
    if (!this.ctx || !this.engineGain || !this.engineOsc || !this.engineSub || !this.screechGain) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const baseFreq = 52 + rpm * 145 + (nitro ? 42 : 0);
    this.engineOsc.frequency.setTargetAtTime(baseFreq, now, 0.06);
    this.engineSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.06);
    const eVol = 0.025 + Math.min(0.055, rpm * 0.045) + (nitro ? 0.025 : 0);
    this.engineGain.gain.setTargetAtTime(eVol, now, 0.08);
    const sVol = drifting && speedKmh > 22 ? Math.min(0.05, (speedKmh / 140) * 0.05) : 0;
    this.screechGain.gain.setTargetAtTime(sVol, now, 0.05);
  }

  playHorn(): void {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    [340, 425].forEach((freq) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'sawtooth';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      osc.connect(gain);
      gain.connect(this.ctx!.destination);
      osc.start(now);
      osc.stop(now + 0.36);
    });
  }

  playImpact(strength: number): void {
    if (this.muted || !this.ctx || strength <= 0.05) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140 * (0.7 + strength * 0.5), now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.22);
    gain.gain.setValueAtTime(Math.min(0.18, 0.06 + strength * 0.14), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  playExplosion(): void {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const buf = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * 0.55), this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(600, now);
    lp.frequency.exponentialRampToValueAtTime(90, now + 0.5);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
    src.connect(lp);
    lp.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(now);
  }

  playCashChime(): void {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    [523, 659, 784].forEach((f, idx) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0.05, now + idx * 0.06);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.06 + 0.28);
      osc.connect(gain);
      gain.connect(this.ctx!.destination);
      osc.start(now + idx * 0.06);
      osc.stop(now + idx * 0.06 + 0.3);
    });
  }

  dispose(): void {
    try {
      this.ctx?.close();
    } catch {
      // ignore
    }
  }
}
