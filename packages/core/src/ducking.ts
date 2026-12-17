// Measured ducking: how far the mix turned music down under speech, read from a tap of the mix
// graph, and the sidechain key gain that brings it to the asked depth. Ported from supa 7de30c35
// apps/desktop/src-tauri/crates/render/src/audio_mix.rs (measure_ducking, next_ducking_key_gain).

export const DUCK_RATIO = 8;
// Speech level the compressor threshold is computed for (render-audio.ts duckingThreshold).
export const REFERENCE_SPEECH_DBFS = -18;
export const TAP_WINDOW_SAMPLES = 400;
export const TAP_SAMPLE_RATE = 8_000;
export const KEY_GAIN_MIN_DB = -12;
export const KEY_GAIN_MAX_DB = 24;
// A dip this close to the asked depth needs no more calibration.
export const DIP_TOLERANCE_DB = 1;
const MEASURABLE_DIP_DB = 1;
const SPEECH_DBFS = -40;
const QUIET_DBFS = -50;
const MUSIC_AUDIBLE_DBFS = -60;
// "Between speech" windows sit at least 700 ms from any speech, past the release.
const BETWEEN_MARGIN_WINDOWS = Math.round((0.7 * TAP_SAMPLE_RATE) / TAP_WINDOW_SAMPLES);
const SILENT_DBFS = -120;

// Levels of one tap window (TAP_WINDOW_SAMPLES at TAP_SAMPLE_RATE): music before ducking, music after it, and the key (speech).
export type DuckingWindow = { music: number; ducked: number; speech: number };

const tenth = (n: number) => Math.round(n * 10) / 10;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 0 ? (s[m - 1]! + s[m]!) / 2 : s[m]!;
}

// Interleaved f32le with 3 channels per duck (music, ducked, key), cut into TAP_WINDOW_SAMPLES windows;
// one list of windows per duck. A trailing partial window is dropped.
export function tapWindows(bytes: Uint8Array, ducks: number): DuckingWindow[][] {
  const channels = ducks * 3;
  const samples = new Float32Array(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.byteLength & ~3)),
  );
  const per = TAP_WINDOW_SAMPLES * channels;
  const out: DuckingWindow[][] = Array.from({ length: ducks }, () => []);
  const power = new Float64Array(channels);
  const level = (p: number) => {
    const mean = p / TAP_WINDOW_SAMPLES;
    return mean > 0 ? Math.max(SILENT_DBFS, 10 * Math.log10(mean)) : SILENT_DBFS;
  };
  for (let start = 0; start + per <= samples.length; start += per) {
    power.fill(0);
    for (let i = 0; i < per; i++) {
      const s = samples[start + i]!;
      if (Number.isFinite(s)) power[i % channels]! += s * s;
    }
    for (let d = 0; d < ducks; d++)
      out[d]!.push({
        music: level(power[d * 3]!),
        ducked: level(power[d * 3 + 1]!),
        speech: level(power[d * 3 + 2]!),
      });
  }
  return out;
}

// Dip = median reduction during speech minus median reduction well between speech, so the
// music's own level changes cancel out. null when no speech plays over audible music.
export function measureDucking(windows: readonly DuckingWindow[]): number | null {
  const speech = windows.map((w) => w.speech >= SPEECH_DBFS);
  const distance = windows.map(() => Number.POSITIVE_INFINITY);
  for (let i = 0, last = -1; i < windows.length; i++) {
    if (speech[i]) last = i;
    if (last >= 0) distance[i] = i - last;
  }
  for (let i = windows.length - 1, last = -1; i >= 0; i--) {
    if (speech[i]) last = i;
    if (last >= 0) distance[i] = Math.min(distance[i]!, last - i);
  }
  const audible = (w: DuckingWindow) => w.music > MUSIC_AUDIBLE_DBFS;
  const reduction = (w: DuckingWindow) => w.music - w.ducked;
  const during = median(windows.filter((w, i) => speech[i] && audible(w)).map(reduction));
  if (during === null) return null;
  const between = windows.filter(
    (w, i) => w.speech < QUIET_DBFS && distance[i]! >= BETWEEN_MARGIN_WINDOWS && audible(w),
  );
  return tenth(during - (median(between.map(reduction)) ?? 0));
}

// Median key level over speech windows, or null when nobody speaks.
export function speechLevel(windows: readonly DuckingWindow[]): number | null {
  return median(windows.map((w) => w.speech).filter((l) => l >= SPEECH_DBFS));
}

// Next key gain: with a measurable dip, step by the missing depth over the compressor slope;
// otherwise put median speech at the reference level. Clamped, rounded to 0.1 dB.
export function nextKeyGain(
  dip: number,
  speech: number | null,
  gainDb: number,
  askedDb: number,
): number {
  let next: number;
  if (dip >= MEASURABLE_DIP_DB) next = gainDb + (askedDb - dip) / (1 - 1 / DUCK_RATIO);
  else if (speech !== null) next = REFERENCE_SPEECH_DBFS - speech;
  else return gainDb;
  return tenth(Math.min(KEY_GAIN_MAX_DB, Math.max(KEY_GAIN_MIN_DB, next)));
}
