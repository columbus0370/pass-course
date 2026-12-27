/** All sounds are synthesized (no files, no licences). Everything is a no-op until unlock() runs in a tap handler. */
const MUTE_KEY = 'pass-course.muted';

type Name = 'kick' | 'shot' | 'trap' | 'call' | 'spot' | 'eagle' | 'feint' | 'tackle' | 'whistle' | 'cheer' | 'sigh' | 'tap' | 'step';

let ctx: AudioContext | null = null;
let master: GainNode;
let noise: AudioBuffer;
let muted = false;
try {
  muted = localStorage.getItem(MUTE_KEY) === '1';
} catch {
  /* private mode */
}

const tone = (type: OscillatorType, f0: number, f1: number, at: number, dur: number, vol: number): void => {
  const c = ctx!;
  const o = c.createOscillator();
  const g = c.createGain();
  const t = c.currentTime + at;
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.02);
};

const hiss = (filter: BiquadFilterType, freq: number, at: number, attack: number, dur: number, vol: number): void => {
  const c = ctx!;
  const s = c.createBufferSource();
  s.buffer = noise;
  s.loop = true;
  const f = c.createBiquadFilter();
  f.type = filter;
  f.frequency.value = freq;
  f.Q.value = 0.8;
  const g = c.createGain();
  const t = c.currentTime + at;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f).connect(g).connect(master);
  s.start(t, Math.random());
  s.stop(t + dur + 0.02);
};

const SOUNDS: Record<Name, () => void> = {
  kick: () => (tone('sine', 170, 55, 0, 0.13, 0.7), hiss('highpass', 1800, 0, 0.004, 0.04, 0.25)),
  shot: () => (tone('sine', 210, 45, 0, 0.2, 0.95), hiss('bandpass', 1200, 0, 0.004, 0.12, 0.5)),
  trap: () => (tone('sine', 120, 70, 0, 0.09, 0.5), hiss('lowpass', 700, 0, 0.004, 0.06, 0.25)),
  call: () => (tone('triangle', 420, 620, 0, 0.09, 0.3), tone('triangle', 620, 500, 0.09, 0.14, 0.3)),
  spot: () => (tone('sine', 1046, 1046, 0, 0.18, 0.28), tone('sine', 1568, 1568, 0.08, 0.32, 0.28)),
  eagle: () => (tone('sawtooth', 220, 880, 0, 0.3, 0.12), hiss('bandpass', 900, 0, 0.2, 0.5, 0.25)),
  feint: () => hiss('bandpass', 1500, 0, 0.05, 0.22, 0.6),
  tackle: () => (tone('square', 110, 50, 0, 0.12, 0.3), hiss('lowpass', 900, 0, 0.004, 0.14, 0.6)),
  whistle: () => [0, 0.05, 0.1, 0.15, 0.2].forEach((t) => tone('square', 2250, 2150, t, 0.07, 0.08)),
  cheer: () => (hiss('bandpass', 900, 0, 0.25, 2.4, 0.9), hiss('bandpass', 1700, 0.05, 0.3, 1.8, 0.4)),
  sigh: () => hiss('bandpass', 420, 0, 0.15, 1.0, 0.6),
  step: () => (hiss('lowpass', 520, 0, 0.006, 0.07, 0.16), tone('sine', 85, 55, 0, 0.05, 0.1)),
  tap: () => tone('sine', 700, 700, 0, 0.05, 0.15),
};

export const audio = {
  /** Call from a tap handler: browsers only start audio on a user gesture. */
  unlock(): void {
    try {
      if (!ctx) {
        ctx = new AudioContext();
        master = ctx.createGain();
        master.gain.value = muted ? 0 : 0.6;
        master.connect(ctx.destination);
        noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const d = noise.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        // Quiet stadium murmur.
        const s = ctx.createBufferSource();
        s.buffer = noise;
        s.loop = true;
        const f = ctx.createBiquadFilter();
        f.type = 'bandpass';
        f.frequency.value = 480;
        const g = ctx.createGain();
        g.gain.value = 0.045;
        s.connect(f).connect(g).connect(master);
        s.start();
        document.addEventListener('visibilitychange', () => void (document.hidden ? ctx?.suspend() : ctx?.resume()));
      }
      void ctx.resume();
    } catch {
      ctx = null; // no Web Audio: play silently
    }
  },
  play(name: Name): void {
    if (ctx && !muted && ctx.state === 'running') SOUNDS[name]();
  },
  get muted(): boolean {
    return muted;
  },
  toggleMute(): void {
    muted = !muted;
    if (ctx) master.gain.value = muted ? 0 : 0.6;
    try {
      localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {
      /* private mode */
    }
  },
};
