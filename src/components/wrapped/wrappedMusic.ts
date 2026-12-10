// La música del Wrapped, generada en el navegador (Web Audio): no hay archivo que
// descargar ni derechos de autor de por medio. Un loop de cuatro acordes con
// bajo, arpegio y una percusión suave.

const BPM = 104;
const STEP = 60 / BPM / 2; // corcheas
const STEPS = 32; // cuatro compases
const VOLUME = 0.22;
const LOOKAHEAD = 0.25;

// Re menor 7 · Sol · Do maj7 · La menor, en MIDI.
const CHORDS = [[62, 65, 69, 72], [59, 62, 67, 71], [60, 64, 67, 71], [57, 60, 64, 67]];
const BASS = [38, 43, 36, 45];
const ARP = [0, 2, 1, 3, 2, 1, 3, 2];
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

export interface WrappedMusic {
  setMuted: (muted: boolean) => void;
  setPaused: (paused: boolean) => void;
  /** El golpe del bombo: 1 cuando suena y baja hasta el siguiente. */
  pulse: () => number;
  stop: () => void;
}

/** Arranca la música. Tiene que llamarse desde un click: si no, el navegador la bloquea. */
export function startWrappedMusic(muted: boolean): WrappedMusic | null {
  if (typeof AudioContext === 'undefined') return null;
  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.gain.value = 0;
  master.connect(ctx.destination);
  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  tone.frequency.value = 2600;
  tone.connect(master);

  const noise = ctx.createBuffer(1, ctx.sampleRate * 0.1, ctx.sampleRate);
  const samples = noise.getChannelData(0);
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.random() * 2 - 1;

  const note = (type: OscillatorType, frequency: number, at: number, length: number, volume: number) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(volume, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0008, at + length);
    osc.connect(gain).connect(tone);
    osc.start(at);
    osc.stop(at + length + 0.02);
    return osc;
  };
  const hat = (at: number) => {
    const source = ctx.createBufferSource();
    const high = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    source.buffer = noise;
    high.type = 'highpass';
    high.frequency.value = 7000;
    gain.gain.setValueAtTime(0.09, at);
    gain.gain.exponentialRampToValueAtTime(0.0008, at + 0.05);
    source.connect(high).connect(gain).connect(master);
    source.start(at);
  };

  let step = 0;
  const startAt = ctx.currentTime + 0.08;
  let nextAt = startAt;
  const schedule = () => {
    while (nextAt < ctx.currentTime + LOOKAHEAD) {
      const bar = Math.floor(step / 8);
      const beat = step % 8;
      const chord = CHORDS[bar];
      if (beat === 0) for (const midi of chord) note('triangle', hz(midi), nextAt, STEP * 8, 0.07);
      note('triangle', hz(chord[ARP[beat]] + 12), nextAt, STEP * 1.6, 0.13);
      if (beat === 0 || beat === 3 || beat === 6) note('sine', hz(BASS[bar]), nextAt, STEP * 2, 0.5);
      if (beat === 0 || beat === 4) note('sine', 130, nextAt, 0.16, 0.7).frequency.exponentialRampToValueAtTime(45, nextAt + 0.12);
      if (beat % 2 === 1) hat(nextAt);
      step = (step + 1) % STEPS;
      nextAt += STEP;
    }
  };
  const timer = window.setInterval(schedule, 80);
  schedule();

  const fadeTo = (value: number) => master.gain.setTargetAtTime(value, ctx.currentTime, 0.18);
  fadeTo(muted ? 0 : VOLUME);

  return {
    setMuted: value => fadeTo(value ? 0 : VOLUME),
    setPaused: paused => {
      if (ctx.state === 'closed') return;
      // Suspendido el reloj del audio se frena: al volver sigue donde estaba.
      void (paused ? ctx.suspend() : ctx.resume());
    },
    pulse: () => {
      const beat = (ctx.currentTime - startAt) / (STEP * 4);
      return beat < 0 ? 0 : Math.exp(-(beat % 1) * 5);
    },
    stop: () => {
      window.clearInterval(timer);
      if (ctx.state === 'closed') return;
      fadeTo(0);
      window.setTimeout(() => { void ctx.close(); }, 700);
    }
  };
}
