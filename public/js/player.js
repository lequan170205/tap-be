// Web Audio player: every part has its own gain, so parts can be soloed,
// muted or set softer. Sound is synthesised, no samples to download.

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

export class Player {
  constructor() {
    this.ctx = null;
    this.score = null;
    this.bpm = 72;
    this.transpose = 0;
    this.timbre = 'organ';
    this.metronome = false;
    this.loop = null;           // { a: beat, b: beat }
    this.playing = false;
    this.pos = 0;               // in quarter notes
    this.partGain = [];
    this.levels = [];           // 0..1 per part (after mute/solo)
    this.onTick = null;
    this.onEnd = null;
    this._timer = null;
    this._voices = new Set();
  }

  _ensure() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.8;
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 3;
    this.master.connect(comp).connect(this.ctx.destination);
    this.click = this.ctx.createGain();
    this.click.gain.value = 0.35;
    this.click.connect(this.master);
  }

  setScore(score) {
    const was = this.playing;
    if (was) this.pause();
    this.score = score;
    this._ensurePartGains();
    if (this.pos > score.total) this.pos = 0;
    if (was) this.play();
  }

  _ensurePartGains() {
    if (!this.ctx || !this.score) return;
    while (this.partGain.length < this.score.parts.length) {
      const g = this.ctx.createGain();
      g.connect(this.master);
      this.partGain.push(g);
    }
    this.applyLevels();
  }

  setLevels(levels) { this.levels = levels; this.applyLevels(); }
  applyLevels() {
    if (!this.ctx) return;
    this.partGain.forEach((g, i) => {
      const v = this.levels[i] ?? 1;
      g.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03);
    });
  }

  // beats <-> audio time while playing
  _beatAt(t) { return this.pos0 + (t - this.t0) * this.bpm / 60; }
  _timeAt(beat) { return this.t0 + (beat - this.pos0) * 60 / this.bpm; }

  async play() {
    if (!this.score || this.playing) return;
    this._ensure();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this._ensurePartGains();
    this.playing = true;
    if (this.loop && (this.pos < this.loop.a || this.pos >= this.loop.b)) this.pos = this.loop.a;
    if (this.pos >= this.score.total - 1e-6) this.pos = 0;
    this.t0 = this.ctx.currentTime + 0.08;
    this.pos0 = this.pos;
    this._scheduledUntil = this.pos;
    this._nextClick = Math.ceil(this.pos / this._clickBeat() - 1e-9) * this._clickBeat();
    this._schedule();
    this._timer = setInterval(() => this._schedule(), 40);
    const raf = () => {
      if (!this.playing) return;
      const b = this._beatAt(this.ctx.currentTime);
      if (b >= this.pos0) this.pos = b;
      this.onTick?.(Math.max(this.pos0, b), b >= this.pos0);
      requestAnimationFrame(raf);
    };
    requestAnimationFrame(raf);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    clearInterval(this._timer);
    const now = this.ctx.currentTime;
    for (const v of this._voices) { try { v.stop(now + 0.05); } catch (e) {} }
    this._voices.clear();
    this.pos = Math.max(this.pos0, Math.min(this._beatAt(now), this.score.total));
    this.onTick?.(this.pos, true);
  }

  stop() {
    this.pause();
    if (this.loopOnce) { this.loop = this._savedLoop || null; this.loopOnce = false; }
    this.pos = this.loop ? this.loop.a : 0;
    this.onTick?.(this.pos, true);
  }

  seek(beat) {
    const was = this.playing;
    if (was) this.pause();
    this.pos = Math.max(0, Math.min(beat, this.score?.total || 0));
    this.onTick?.(this.pos, true);
    if (was) this.play();
  }

  setTempo(bpm) {
    if (this.playing) {
      const now = this.ctx.currentTime;
      const b = Math.max(this.pos0, this._beatAt(now));
      // re-anchor so the change applies from now; notes already scheduled keep their time
      const ahead = this._scheduledUntil;
      this.pause();
      this.bpm = bpm;
      this.pos = b;
      this.play();
      void ahead;
    } else this.bpm = bpm;
  }

  _beatsPerBar() {
    const m = /^(\d+)\/(\d+)$/.exec(this.score?.timeSig || '4/4');
    if (!m) return 4;
    const n = +m[1], d = +m[2];
    if (d === 8 && n % 3 === 0) return n / 3;
    return n;
  }
  _clickBeat() {
    const m = /^(\d+)\/(\d+)$/.exec(this.score?.timeSig || '4/4');
    if (!m) return 1;
    const n = +m[1], d = +m[2];
    if (d === 8 && n % 3 === 0) return 1.5;
    return 4 / d;
  }

  _clickAt(t, strong) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.value = strong ? 1760 : 1320;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(strong ? 0.9 : 0.55, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    o.connect(g).connect(this.click);
    o.start(t); o.stop(t + 0.08);
  }

  _schedule() {
    if (!this.playing) return;
    const now = this.ctx.currentTime;
    const horizon = this._beatAt(now + 0.25);
    const from = this._scheduledUntil;
    let to = Math.min(horizon, this.score.total);
    if (this.loop) to = Math.min(to, this.loop.b);
    if (to > from) {
      this.score.parts.forEach((p, pi) => {
        for (const n of p.notes) {
          if (n.start >= from - 1e-9 && n.start < to - 1e-9) {
            let end = n.start + n.dur;
            if (this.loop) end = Math.min(end, this.loop.b);
            this._note(pi, n.midi + this.transpose, this._timeAt(n.start), (end - n.start) * 60 / this.bpm);
          }
        }
      });
      if (this.metronome) {
        const cb = this._clickBeat(), bar = this._beatsPerBar() * cb;
        while (this._nextClick < to - 1e-9) {
          if (this._nextClick >= from - 1e-9) {
            const occ = this.score.timeline.find(o => this._nextClick >= o.start - 1e-9 && this._nextClick < o.start + o.len - 1e-9);
            const strong = occ ? Math.abs((this._nextClick - occ.start) % bar) < 1e-6 : false;
            this._clickAt(this._timeAt(this._nextClick), strong);
          }
          this._nextClick += cb;
        }
      }
      this._scheduledUntil = to;
    }
    const endBeat = this.loop ? this.loop.b : this.score.total;
    if (this._scheduledUntil >= endBeat - 1e-9 && this._beatAt(now) >= endBeat - 1e-9) {
      if (this.loop && this.loopOnce) {
        this.playing = false;
        clearInterval(this._timer);
        this.pos = this.loop.a;
        this.loop = this._savedLoop || null;
        this.loopOnce = false;
        this.onTick?.(this.pos, true);
        this.onEnd?.();
      } else if (this.loop) {
        // jump back to the start of the loop, keeping the beat grid
        this.t0 = this._timeAt(endBeat);
        this.pos0 = this.loop.a;
        this._scheduledUntil = this.loop.a;
        this._nextClick = Math.ceil(this.loop.a / this._clickBeat() - 1e-9) * this._clickBeat();
        this._schedule();
      } else {
        this.playing = false;
        clearInterval(this._timer);
        this.pos = 0;
        this.onTick?.(0, true);
        this.onEnd?.();
      }
    }
  }

  // play a stretch once (used by the measure editor), then restore the loop
  playRange(a, b) {
    if (this.playing) this.pause();
    if (!this.loopOnce) this._savedLoop = this.loop;
    this.loop = { a, b };
    this.loopOnce = true;
    this.pos = a;
    this.play();
  }

  // preview one note now (used by the editor)
  preview(midi, part = 0, dur = 0.5) {
    this._ensure();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    this._ensurePartGains();
    const g = this.partGain[part] ? this.partGain[part] : this.master;
    this._note(part, midi + this.transpose, this.ctx.currentTime + 0.02, dur, g === this.master ? this.master : null);
  }

  _note(part, midi, t, dur, dest) {
    const ctx = this.ctx;
    const out = dest || this.partGain[part] || this.master;
    const f = midiHz(midi);
    const env = ctx.createGain();
    env.connect(out);
    const rel = 0.09;
    const end = t + Math.max(0.06, dur - 0.02);
    const oscs = [];
    if (this.timbre === 'organ') {
      // sustained "aah"-like tone with gentle vibrato: good for holding pitch
      const filt = ctx.createBiquadFilter();
      filt.type = 'lowpass'; filt.frequency.value = Math.min(5000, f * 4); filt.Q.value = 0.7;
      filt.connect(env);
      const lfo = ctx.createOscillator(), lfoG = ctx.createGain();
      lfo.frequency.value = 5.2; lfoG.gain.setValueAtTime(0, t); lfoG.gain.linearRampToValueAtTime(f * 0.004, t + 0.35);
      lfo.connect(lfoG);
      for (const [type, mult, gain] of [['sawtooth', 1, 0.12], ['sine', 1, 0.35], ['triangle', 2, 0.06]]) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = type; o.frequency.value = f * mult; g.gain.value = gain;
        lfoG.connect(o.frequency);
        o.connect(g).connect(filt);
        oscs.push(o);
      }
      oscs.push(lfo);
      env.gain.setValueAtTime(0.0001, t);
      env.gain.exponentialRampToValueAtTime(0.5, t + 0.06);
      env.gain.setValueAtTime(0.5, end);
      env.gain.exponentialRampToValueAtTime(0.0001, end + rel * 1.6);
    } else {
      // plucked/struck piano-like tone: a few harmonics with decay
      for (const [mult, gain, type] of [[1, 0.5, 'sine'], [2, 0.16, 'sine'], [3, 0.07, 'sine'], [4, 0.03, 'sine'], [1, 0.08, 'triangle']]) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = type; o.frequency.value = f * mult * (mult > 1 ? 1.0008 : 1);
        g.gain.setValueAtTime(gain, t);
        g.gain.exponentialRampToValueAtTime(gain * 0.25, t + 0.6 / mult + 0.4);
        o.connect(g).connect(env);
        oscs.push(o);
      }
      env.gain.setValueAtTime(0.0001, t);
      env.gain.exponentialRampToValueAtTime(0.75, t + 0.005);
      const dEnd = Math.min(end, t + 1.2);
      env.gain.exponentialRampToValueAtTime(0.35, dEnd);
      if (end > dEnd + 1e-4) env.gain.setValueAtTime(0.35, end);
      env.gain.exponentialRampToValueAtTime(0.0001, end + rel);
    }
    for (const o of oscs) {
      o.start(t); o.stop(end + rel * 2 + 0.05);
      this._voices.add(o);
      o.onended = () => this._voices.delete(o);
    }
  }
}
