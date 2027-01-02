// Deterministic synthetic sounds with known class, key and tempo (supa test_signals.rs):
// interleaved stereo f32 at 48 kHz, plus mono sectioned tracks at 22.05 kHz. Tests only.

export const RATE = 48_000;
export const CHANNELS = 2;

// C minor, i–iv–i–v (bass C2, F2, G2), at 70 BPM.
export const C_MINOR_CHORDS = [
  [36, 60, 63, 67],
  [41, 53, 56, 60],
  [36, 60, 63, 67],
  [43, 55, 58, 62],
];
// A major, I–IV–I–V (bass A2, D2, E2), at 120 BPM.
export const A_MAJOR_CHORDS = [
  [45, 57, 61, 64],
  [38, 50, 54, 57],
  [45, 57, 61, 64],
  [40, 52, 56, 59],
];
// D minor with a D2 bass.
export const D_MINOR_PAD = [38, 50, 53, 57];

const midiHz = (note: number) => 440 * 2 ** ((note - 69) / 12);
const frames = (seconds: number) => Math.round(seconds * RATE);

// Xorshift64 noise in −1..1, the same for the same seed; the u64 is kept as two u32 halves.
export class Noise {
  private hi: number;
  private lo: number;
  constructor(seed: bigint) {
    this.hi = Number(seed >> 32n) >>> 0;
    this.lo = Number(seed & 0xffff_ffffn) >>> 0;
  }
  next(): number {
    let { hi, lo } = this;
    // x ^= x << 13
    hi = (hi ^ ((hi << 13) | (lo >>> 19))) >>> 0;
    lo = (lo ^ (lo << 13)) >>> 0;
    // x ^= x >> 7
    lo = (lo ^ ((lo >>> 7) | (hi << 25))) >>> 0;
    hi = (hi ^ (hi >>> 7)) >>> 0;
    // x ^= x << 17
    hi = (hi ^ ((hi << 17) | (lo >>> 15))) >>> 0;
    lo = (lo ^ (lo << 17)) >>> 0;
    this.hi = hi;
    this.lo = lo;
    // (x >> 11) as f64 / 2^52 − 1
    return (hi * 2 ** 21 + (lo >>> 11)) / 2 ** 52 - 1;
  }
}

function stereo(mono: Float64Array): Float32Array {
  const out = new Float32Array(mono.length * 2);
  for (let i = 0; i < mono.length; i++) out[2 * i] = out[2 * i + 1] = mono[i]!;
  return out;
}

const ANCHOR = 1024;

// The chord's notes with partials 1–4 at 1/n, for `length` samples at `rate`. Each note's phase
// turns by rotation, re-anchored on exact sin/cos every ANCHOR samples; partials 2–4 come from
// multiple-angle identities. Equal to summing Math.sin per partial up to rounding, and far faster.
function chordWave(chord: number[], length: number, rate: number): Float64Array {
  const out = new Float64Array(length);
  for (const note of chord) {
    const w = (2 * Math.PI * midiHz(note)) / rate;
    const sw = Math.sin(w);
    const cw = Math.cos(w);
    let s = 0;
    let c = 1;
    for (let i = 0; i < length; i++) {
      if (i % ANCHOR === 0) {
        s = Math.sin(w * i);
        c = Math.cos(w * i);
      } else {
        const next = s * cw + c * sw;
        c = c * cw - s * sw;
        s = next;
      }
      const s2 = 2 * s * c;
      const c2 = c * c - s * s;
      const s3 = s2 * c + c2 * s;
      out[i] = out[i]! + s + s2 / 2 + s3 / 3 + (2 * s2 * c2) / 4;
    }
  }
  return out;
}

// Each beat re-strikes the current chord (decaying) with a 5 ms noise click; chords change
// every `beatsPerChord` beats.
export function chordLoop(chords: number[][], bpm: number, beatsPerChord: number, seconds: number) {
  const total = frames(seconds);
  const beatFrames = frames(60 / bpm);
  const out = new Float64Array(total);
  const noise = new Noise(0x9e37_79b9_7f4a_7c15n);
  // Every strike of a chord is the same waveform, so each is computed once.
  const strikes = new Map<number[], Float64Array>();
  const strike = (chord: number[]) => {
    let wave = strikes.get(chord);
    if (!wave) {
      wave = chordWave(chord, beatFrames, RATE);
      for (let i = 0; i < beatFrames; i++) wave[i] = 0.05 * Math.exp(-i / RATE / 0.5) * wave[i]!;
      strikes.set(chord, wave);
    }
    return wave;
  };
  for (let beat = 0, start = 0; start < total; beat++, start += beatFrames) {
    const wave = strike(chords[Math.floor(beat / beatsPerChord) % chords.length]!);
    const end = Math.min(total, start + beatFrames);
    for (let i = 0; i < end - start; i++) {
      let v = wave[i]!;
      if (i / RATE < 0.005) v += 0.3 * noise.next();
      out[start + i] = out[start + i]! + v;
    }
  }
  return stereo(out);
}

export const cMinorLoop70 = () => chordLoop(C_MINOR_CHORDS, 70, 2, 12);
export const aMajorLoop120 = () => chordLoop(A_MAJOR_CHORDS, 120, 2, 8);

// A held D minor chord with a 50 ms attack: a key but no tempo, 8 s.
export function dMinorPad(): Float32Array {
  const mono = chordWave(D_MINOR_PAD, frames(8), RATE);
  for (let i = 0; i < mono.length; i++) mono[i] = 0.05 * Math.min(i / RATE / 0.05, 1) * mono[i]!;
  return stereo(mono);
}

export function whiteNoise(seconds: number): Float32Array {
  const noise = new Noise(0x2545_f491_4f6c_dd1dn);
  return stereo(Float64Array.from({ length: frames(seconds) }, () => 0.5 * noise.next()));
}

// RBJ band-pass (constant peak gain, Q 1) around `hz` at `rate`.
function bandPass(hz: number, rate: number) {
  const w0 = (2 * Math.PI * hz) / rate;
  const alpha = Math.sin(w0) / 2;
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b2 = -alpha / a0;
  const a1 = (-2 * Math.cos(w0)) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return (x: number) => {
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
}

// Band-passed noise (800 Hz, Q 1) swelling up and back down over 1.5 s.
export function whoosh(): Float32Array {
  const total = frames(1.5);
  const noise = new Noise(0x1234_5678_9abc_def1n);
  const filter = bandPass(800, RATE);
  return stereo(
    Float64Array.from(
      { length: total },
      (_, i) => filter(noise.next()) * Math.sin((Math.PI * i) / total),
    ),
  );
}

// A 30 ms noise burst at 0.3 s in 1 s.
export function noiseClick(): Float32Array {
  const noise = new Noise(0x0bad_cafe_dead_beefn);
  const [from, to] = [frames(0.3), frames(0.33)];
  return stereo(
    Float64Array.from({ length: frames(1) }, (_, i) =>
      i >= from && i < to ? 0.8 * noise.next() : 0,
    ),
  );
}

export const silence = (seconds: number) => new Float32Array(frames(seconds) * CHANNELS);

// The first `seconds` of `samples`.
export const firstSeconds = (samples: Float32Array, seconds: number) =>
  samples.slice(0, Math.min(frames(seconds) * CHANNELS, samples.length));

// One part of sectionedTrack: a sustained chord or noise band-passed around `hz` (Q 1).
export type Part = { chord: number[] } | { noise: number };

// The rate sectionedTrack is made at (the section segmenter's rate).
export const SECTION_RATE = 22_050;

// Mono f32 at SECTION_RATE: each part for its seconds back to back, with a 20 ms fade at each
// join so a boundary is only a change of part. Boundaries sit at the running sums of the lengths.
export function sectionedTrack(parts: [Part, number][]): Float32Array {
  const rate = SECTION_RATE;
  const lengths = parts.map(([, seconds]) => Math.round(seconds * rate));
  const out = new Float32Array(lengths.reduce((a, b) => a + b, 0));
  const noise = new Noise(0x5eed_1234_abcd_0042n);
  // Repeated chord parts of one length are the same samples, so each is computed once.
  const chordParts = new Map<string, Float32Array>();
  let at = 0;
  parts.forEach(([part], p) => {
    const total = lengths[p]!;
    const fade = Math.trunc(0.02 * rate);
    const envelope = (i: number) => {
      const edge = Math.min(i, total - 1 - Math.min(i, total - 1));
      return Math.min(edge / fade, 1);
    };
    if ("chord" in part) {
      const key = `${part.chord}|${total}`;
      let wave = chordParts.get(key);
      if (!wave) {
        const tone = chordWave(part.chord, total, rate);
        wave = Float32Array.from(tone, (v, i) => 0.05 * envelope(i) * v);
        chordParts.set(key, wave);
      }
      out.set(wave, at);
    } else {
      const filter = bandPass(part.noise, rate);
      for (let i = 0; i < total; i++) out[at + i] = 0.5 * envelope(i) * filter(noise.next());
    }
    at += total;
  });
  return out;
}

export type NoteSound = {
  seconds?: number;
  // Partials per note, at 1/n.
  partials?: number;
  // Seconds to fall to 1/e; held when left out.
  decay?: number;
  // String stiffness: partial n sits at n·sqrt(1 + stretch·n²).
  stretch?: number;
  // Notes start one after another, evenly spread, instead of together.
  arpeggio?: boolean;
};

// MIDI notes (fractions allowed) with a 5 ms attack, as a note or chord sound effect.
export function noteSound(
  notes: number[],
  { seconds = 0.6, partials = 4, decay, stretch = 0, arpeggio = false }: NoteSound = {},
): Float32Array {
  const out = new Float64Array(frames(seconds));
  const each = arpeggio ? Math.floor(out.length / notes.length) : out.length;
  notes.forEach((note, k) => {
    const from = arpeggio ? k * each : 0;
    for (let n = 1; n <= partials; n++) {
      const hz = midiHz(note) * n * Math.sqrt(1 + stretch * n * n);
      if (hz >= RATE / 2) break;
      const w = (2 * Math.PI * hz) / RATE;
      for (let i = 0; i < each; i++) {
        const s = i / RATE;
        const level = Math.min(s / 0.005, 1) * (decay ? Math.exp(-s / decay) : 1);
        out[from + i] = out[from + i]! + (0.1 / n) * level * Math.sin(w * i);
      }
    }
  });
  return stereo(out);
}

// The rate songWith is made at: the tone reader's own, so nothing is decimated.
export const SONG_RATE = 12_000;
// Buzzy like a saw synth: the 5th partial is a major third over its note, whatever the chord.
const SONG_PARTIALS = 6;

export type SongPart = { chord: number[]; seconds: number };

// Mono song at SONG_RATE with known chords, struck twice a second: optional kick, snare and hats,
// a bass on each chord's first note, and a melody stepping through `scale` every quarter second.
export function songWith(
  parts: readonly SongPart[],
  { drums = 0, bass = false, melody }: { drums?: number; bass?: boolean; melody?: number[] } = {},
): Float32Array {
  const rate = SONG_RATE;
  const total = Math.round(parts.reduce((sum, p) => sum + p.seconds, 0) * rate);
  const out = new Float32Array(total);
  const noise = new Noise(0x1357_9bdf_2468_acedn);
  const add = (from: number, seconds: number, wave: (s: number) => number) => {
    const end = Math.min(total, from + Math.round(seconds * rate));
    for (let i = from; i < end; i++) out[i] = out[i]! + wave((i - from) / rate);
  };
  const tone = (from: number, seconds: number, note: number, level: number, decay: number) => {
    const w = 2 * Math.PI * midiHz(note);
    add(from, seconds, (s) => {
      let body = 0;
      for (let n = 1; n <= SONG_PARTIALS; n++) body += Math.sin(n * w * s) / n;
      return level * Math.min(1, s / 0.005) * Math.exp(-s / decay) * body;
    });
  };
  let at = 0;
  for (const { chord, seconds } of parts) {
    for (let s = 0; s < seconds - 1e-6; s += 0.5) {
      const from = Math.round((at + s) * rate);
      const ring = Math.min(0.5, seconds - s);
      for (const note of chord) tone(from, ring, note, 0.1, 0.6);
      if (bass) tone(from, ring, chord[0]! - 24, 0.2, 0.4);
    }
    at += seconds;
  }
  for (let beat = 0; beat * 0.25 * rate < total; beat++) {
    const from = Math.round(beat * 0.25 * rate);
    if (melody) tone(from, 0.25, melody[(beat * 3) % melody.length]!, 0.08, 0.3);
    if (!drums) continue;
    add(from, 0.05, (s) => drums * 0.3 * Math.exp(-s / 0.015) * noise.next());
    if (beat % 2 === 0)
      add(from, 0.2, (s) =>
        beat % 4 === 0
          ? drums *
            Math.exp(-s / 0.08) *
            Math.sin(2 * Math.PI * (45 * s + 4 * (1 - Math.exp(-s / 0.03))))
          : drums * 0.6 * Math.exp(-s / 0.06) * noise.next(),
      );
  }
  return out;
}

// A cup set down: a knock of noise and a few short, unrelated rings that bend a little.
export function cup(): Float32Array {
  const noise = new Noise(0x0c0f_fee0_0c0f_fee1n);
  const knock = bandPass(900, RATE);
  return stereo(
    Float64Array.from({ length: frames(1) }, (_, i) => {
      const s = i / RATE;
      const body = knock(noise.next()) * Math.exp(-s / 0.03);
      const rings = [487, 1013, 1122].reduce(
        (sum, hz, n) =>
          sum + Math.sin(2 * Math.PI * hz * s * (1 + 0.03 * Math.exp(-s / 0.02))) / (n + 2),
        0,
      );
      return 0.6 * body + 0.05 * rings * Math.exp(-s / 0.025) + 0.002 * noise.next();
    }),
  );
}

// A page turning: crackling noise in uneven bursts.
export function page(): Float32Array {
  const noise = new Noise(0x0bad_0bad_1234_4321n);
  const paper = bandPass(3_000, RATE);
  let level = 0;
  return stereo(
    Float64Array.from({ length: frames(1.5) }, (_, i) => {
      if (i % 960 === 0) level = Math.abs(noise.next()) * Math.sin((Math.PI * i) / frames(1.5));
      return 0.5 * level * paper(noise.next());
    }),
  );
}

// Room sound: low rumble and soft hiss.
export function room(): Float32Array {
  const noise = new Noise(0x7777_1111_3333_5555n);
  const rumble = bandPass(160, RATE);
  return stereo(
    Float64Array.from(
      { length: frames(4) },
      () => 0.1 * rumble(noise.next()) + 0.004 * noise.next(),
    ),
  );
}
