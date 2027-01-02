// Audio mix for a render: one bus per track, ducking and two-pass loudnorm. Ported (cut down)
// from supa 7de30c35 packages/video-render/src/audio-mix.ts and ducking-intent.ts.
import { DUCK_RATIO, REFERENCE_SPEECH_DBFS, TAP_SAMPLE_RATE, TAP_WINDOW_SAMPLES } from "./ducking";
import { seconds, volume } from "./render-format";
import { shapeParts, toneFilters, type SoundShape } from "./render-shape";
import type { StretchParams } from "./stretch";
import type { StylePreset } from "./style-preset";
import { sequenceUs, type FrameRange, type FrameRate } from "./time";
import type { Sequence } from "./timeline";

export type LoudnessTarget = Pick<StylePreset["mix"], "integratedLufs" | "truePeakDbtp">;
export type LoudnessMeasured = {
  inputI: string;
  inputTp: string;
  inputLra: string;
  inputThresh: string;
  targetOffset: string;
};
export type LoudnessResult = LoudnessMeasured | "silent";

const LOUDNESS_RANGE_LU = 11;
const SILENT_PEAK_DBTP = -70;
// Rumble cut plus FFT denoise; no model download (supa docs/features/voice-cleanup.md).
const VOICE_CLEANUP = "highpass=f=80,afftdn=nr=12:nf=-40";
const OUTPUT_SAMPLE_RATE = 48_000;
const THRESHOLD_MIN = 0.000976563;

// sidechaincompress threshold that pulls speech-level music down by `depth` at ratio 8.
function duckingThreshold(depthMilliDb: number): number {
  const depthDb = Math.abs(depthMilliDb) / 1000;
  const db = REFERENCE_SPEECH_DBFS - depthDb / (1 - 1 / DUCK_RATIO);
  return Math.min(1, Math.max(THRESHOLD_MIN, 10 ** (db / 20)));
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// Headroom under the true-peak ceiling loudnorm's linear mode needs, and the limiter's margin
// (sample peak, so true peak and AAC overshoot still fit). supa audio_mix.rs fixed_gain_reason.
const TRUE_PEAK_HEADROOM_DB = 0.5;
const LIMITER_HEADROOM_DB = 1;

export type LoudnessPath =
  | "loudnorm_linear"
  | "true_peak_limited"
  | "zero_loudness_range"
  | "loudness_range_above_target";

// Where loudnorm's linear mode would refuse (and silently go dynamic, missing the target), the
// export applies the measured gain itself instead.
export function loudnessPath(measured: LoudnessMeasured, target: LoudnessTarget): LoudnessPath {
  const gain = target.integratedLufs - Number(measured.inputI);
  const lra = Number(measured.inputLra);
  if (Number(measured.inputTp) + gain > target.truePeakDbtp - TRUE_PEAK_HEADROOM_DB)
    return "true_peak_limited";
  if (lra === 0) return "zero_loudness_range";
  if (lra > LOUDNESS_RANGE_LU) return "loudness_range_above_target";
  return "loudnorm_linear";
}

function loudnormFilter(
  target: LoudnessTarget,
  measured?: LoudnessResult | null,
  json = false,
): string {
  // Single-pass loudnorm can emit NaN on silence, which the AAC encoder rejects.
  if (measured === "silent") return "anull";
  let f = `loudnorm=I=${target.integratedLufs.toFixed(1)}:TP=${target.truePeakDbtp.toFixed(1)}:LRA=${LOUDNESS_RANGE_LU.toFixed(1)}`;
  if (measured) {
    const path = loudnessPath(measured, target);
    if (path !== "loudnorm_linear") {
      const gain = `volume=${(target.integratedLufs - Number(measured.inputI)).toFixed(2)}dB`;
      if (path !== "true_peak_limited") return gain;
      const limit = 10 ** ((target.truePeakDbtp - LIMITER_HEADROOM_DB) / 20);
      return `${gain},alimiter=limit=${limit.toFixed(4)}:level=0:latency=1`;
    }
    f += `:measured_I=${measured.inputI}:measured_TP=${measured.inputTp}:measured_LRA=${measured.inputLra}:measured_thresh=${measured.inputThresh}:offset=${measured.targetOffset}:linear=true`;
  }
  return json ? `${f}:print_format=json` : f;
}

const finite = (s: unknown): s is string =>
  typeof s === "string" && Number.isFinite(Number.parseFloat(s));

function loudnormJson(stderr: string): Record<string, unknown> | null {
  const start = stderr.lastIndexOf("{");
  const end = stderr.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(stderr.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// input_i is also "-inf" for audible audio under 400 ms (one gating block), so the peak must agree.
export function isSilentLoudnorm(stderr: string): boolean {
  const json = loudnormJson(stderr);
  if (json?.input_i !== "-inf") return false;
  return json.input_tp === "-inf" || Number(json.input_tp) <= SILENT_PEAK_DBTP;
}

// Reads the JSON block loudnorm prints at the end of a measure run; null when silent or absent.
export function parseLoudnorm(stderr: string): LoudnessMeasured | null {
  const json = loudnormJson(stderr);
  if (!json) return null;
  const m = {
    inputI: json.input_i,
    inputTp: json.input_tp,
    inputLra: json.input_lra,
    inputThresh: json.input_thresh,
    targetOffset: json.target_offset,
  };
  return Object.values(m).every(finite) ? (m as LoudnessMeasured) : null;
}

// sourceInUs is where reading starts, handle included. Handles (frames) stretch the source past its
// range for a transition; crossfadeNext names the source it crossfades into over both handles.
export type AudioSource = {
  id?: string;
  path: string;
  sourceInUs: number;
  range: FrameRange;
  gain: number;
  fades?: { inFrames: number; outFrames: number };
  handles?: { head: number; tail: number };
  crossfadeNext?: string;
  cleanup?: boolean;
  // Keyed volume and place, tone and room; absent leaves the chain as it always was.
  shape?: SoundShape;
  // Pitch/time still to apply: set until the render prepares the stretched file.
  stretch?: StretchParams;
};

type AudioOptions = {
  base: number;
  json: boolean;
  measured?: LoudnessResult | null;
  loudness: LoudnessTarget;
  dur: string;
  // Sidechain key gain per duck, in duck order; heard only by the compressor.
  keyGainsDb?: readonly number[];
  // Adds [tap]: per duck, music before and after ducking and the key, 8 kHz, 50 ms frames.
  tap?: boolean;
};

export type Duck = { trackId: string; askedDb: number };

const mix = (labels: string[], tail: string[]) =>
  labels.length === 1
    ? `[${labels[0]}]${tail.length ? tail.join(",") : "anull"}`
    : `${labels.map((l) => `[${l}]`).join("")}${[`amix=inputs=${labels.length}:duration=longest:normalize=0`, ...tail].join(",")}`;

const delay = (startUs: number, sr: number) =>
  `adelay=delays=${(BigInt(startUs) * BigInt(sr) + 500_000n) / 1_000_000n}S:all=1`;

// One source: its FFmpeg input args and the chain that trims, fades, shapes and (unless linked by a
// crossfade) places it, labelled `label`.
function sourceChain(
  source: AudioSource,
  index: number,
  sr: number,
  rate: FrameRate,
  label: string,
  place: boolean,
): { input: string[]; parts: string[]; startUs: number } {
  const us = sequenceUs(rate);
  const { head, tail } = source.handles ?? { head: 0, tail: 0 };
  const inUs = us(source.range.in.value);
  const startUs = us(source.range.in.value - head);
  const lenUs = us(source.range.out.value + tail) - startUs;
  const input = ["-vn", "-ss", seconds(source.sourceInUs), "-t", seconds(lenUs), "-i", source.path];
  const f = [
    `aresample=${sr}`,
    "aformat=sample_fmts=fltp:channel_layouts=stereo",
    ...(source.cleanup ? [VOICE_CLEANUP] : []),
    ...toneFilters(source.shape?.tone, sr),
    `atrim=duration=${seconds(lenUs)}`,
    "asetpts=PTS-STARTPTS",
  ];
  const gain = volume(source.gain);
  if (gain) f.push(gain);
  const fades = source.fades;
  if (fades && fades.inFrames > 0)
    f.push(`afade=t=in:st=${seconds(inUs - startUs)}:d=${seconds(us(fades.inFrames))}:curve=tri`);
  if (fades && fades.outFrames > 0) {
    const outUs = us(source.range.out.value - fades.outFrames) - startUs;
    const endUs = us(source.range.out.value) - startUs;
    f.push(`afade=t=out:st=${seconds(outUs)}:d=${seconds(endUs - outUs)}:curve=tri`);
  }
  const placing = place && startUs > 0 ? [delay(startUs, sr)] : [];
  const context = { label, sampleRate: sr, rate, head, lenUs, exact: !place };
  const shaped = shapeParts(source.shape, context, `${label}b`);
  if (shaped.parts.length === 0)
    return { input, parts: [`[${index}:a:0]${[...f, ...placing].join(",")}[${label}]`], startUs };
  const parts = [
    `[${index}:a:0]${f.join(",")}[${label}b]`,
    ...shaped.parts,
    `[${shaped.out}]${placing[0] ?? "anull"}[${label}]`,
  ];
  return { input, parts, startUs };
}

// Placed sources as [a<index>]; a crossfade chain becomes one [a<first index>], folded with
// equal-power acrossfade over each window and then delayed to where the chain starts.
function placeSources(
  sources: readonly { trackId: string; source: AudioSource }[],
  base: number,
  sr: number,
  rate: FrameRate,
): { inputs: string[][]; parts: string[]; placed: { trackId: string; label: string }[] } {
  const us = sequenceUs(rate);
  const byId = new Map(sources.flatMap(({ source }, n) => (source.id ? [[source.id, n]] : [])));
  const incoming = new Set(sources.map(({ source }) => source.crossfadeNext).filter((x) => !!x));
  const next = (n: number) => {
    const to = sources[n]!.source.crossfadeNext;
    return to === undefined ? undefined : byId.get(to);
  };
  const linked = (n: number) => next(n) !== undefined || incoming.has(sources[n]!.source.id);
  const chain = (n: number, label: string, place: boolean) =>
    sourceChain(sources[n]!.source, base + n, sr, rate, label, place);
  const inputs: string[][] = [];
  const parts: string[] = [];
  const placed: { trackId: string; label: string }[] = [];
  sources.forEach(({ trackId, source }, n) => {
    const label = `a${base + n}`;
    if (!linked(n)) {
      const own = chain(n, label, true);
      inputs.push(own.input);
      parts.push(...own.parts);
      placed.push({ trackId, label });
      return;
    }
    inputs.push(chain(n, label, false).input);
    if (incoming.has(source.id)) return;
    const first = chain(n, `p${base + n}`, false);
    parts.push(...first.parts);
    let current = `p${base + n}`;
    for (let from = n, to = next(n); to !== undefined; from = to, to = next(to)) {
      parts.push(...chain(to, `p${base + to}`, false).parts);
      const a = sources[from]!.source;
      const b = sources[to]!.source;
      const d = us((a.handles?.tail ?? 0) + (b.handles?.head ?? 0));
      const last = next(to) === undefined;
      const tail = last && first.startUs > 0 ? `,${delay(first.startUs, sr)}` : "";
      const out = last ? label : `x${base + to}`;
      parts.push(
        `[${current}][p${base + to}]acrossfade=d=${seconds(d)}:c1=qsin:c2=qsin${tail}[${out}]`,
      );
      current = out;
    }
    placed.push({ trackId, label });
  });
  return { inputs, parts, placed };
}

type Bus = { trackId: string; label: string };

// One bus [t<n>] per track that has audible items, in track order.
function trackBuses(
  sequence: Sequence,
  busItems: ReadonlyMap<string, string[]>,
): { parts: string[]; buses: Bus[] } {
  const parts: string[] = [];
  const buses: Bus[] = [];
  for (const track of sequence.tracks) {
    const labels = busItems.get(track.id);
    if (!labels) continue;
    const gain = track.kind === "audio" ? volume(track.gainMilliDecibels) : null;
    const label = `t${buses.length}`;
    parts.push(`${mix(labels, gain ? [gain] : [])}[${label}]`);
    buses.push({ trackId: track.id, label });
  }
  return { parts, buses };
}

const TAP_FORMAT = `aformat=sample_fmts=flt:sample_rates=${TAP_SAMPLE_RATE}:channel_layouts=mono`;

// Ducking: key = mix of audible sidechain buses, padded to the sequence length. Returns the
// graph parts, per bus the label to feed the master mix, and the ducks in order.
function duckGraph(
  sequence: Sequence,
  buses: readonly Bus[],
  { dur, keyGainsDb = [], tap = false }: Pick<AudioOptions, "dur" | "keyGainsDb" | "tap">,
): { parts: string[]; final: string[]; ducks: Duck[] } {
  const busOf = new Map(buses.map((b) => [b.trackId, b.label]));
  const ducks: { trackId: string; askedDb: number; bus: string; keys: string[]; filter: string }[] =
    [];
  for (const track of sequence.tracks) {
    if (track.kind !== "audio" || !track.ducking || track.ducking.depthMilliDecibels === 0)
      continue;
    const bus = busOf.get(track.id);
    const keys = track.ducking.sidechainTrackIds
      .map((id) => busOf.get(id))
      .filter((l): l is string => !!l);
    if (!bus || keys.length === 0) continue;
    const d = track.ducking;
    const filter = `sidechaincompress=threshold=${duckingThreshold(d.depthMilliDecibels).toFixed(6)}:ratio=${DUCK_RATIO}:attack=${clamp(d.attackMs, 0.01, 2000)}:release=${clamp(d.releaseMs, 0.01, 9000)}`;
    ducks.push({
      trackId: track.id,
      askedDb: Math.abs(d.depthMilliDecibels) / 1000,
      bus,
      keys,
      filter,
    });
  }
  // A label is consumable once: asplit every bus used more than once.
  const parts: string[] = [];
  const uses = new Map<string, number>(buses.map((b) => [b.label, 1]));
  for (const duck of ducks) for (const k of duck.keys) uses.set(k, (uses.get(k) ?? 0) + 1);
  const taken = new Map<string, number>();
  const take = (label: string) => {
    const n = uses.get(label) ?? 1;
    if (n === 1) return label;
    const i = taken.get(label) ?? 0;
    taken.set(label, i + 1);
    return `${label}s${i}`;
  };
  for (const [label, n] of uses)
    if (n > 1)
      parts.push(
        `[${label}]asplit=${n}${Array.from({ length: n }, (_, i) => `[${label}s${i}]`).join("")}`,
      );
  const finalLabels = new Map(buses.map((b) => [b.label, b.label]));
  const gainOf = (i: number) => {
    const g = keyGainsDb[i] ?? 0;
    return g === 0 ? null : `volume=${g.toFixed(1)}dB`;
  };
  ducks.forEach((duck, i) => {
    const keyLabels = duck.keys.map(take);
    const gain = gainOf(i);
    if (tap) {
      parts.push(`${mix(keyLabels, [`apad=whole_dur=${dur}`, "asplit=2"])}[kt${i}][kg${i}]`);
      parts.push(`[kg${i}]${gain ?? "anull"}[k${i}]`);
    } else
      parts.push(`${mix(keyLabels, [...(gain ? [gain] : []), `apad=whole_dur=${dur}`])}[k${i}]`);
    finalLabels.set(duck.bus, `d${i}`);
  });
  // Bus inputs to the compressors are taken after the keys so asplit names stay ordered.
  ducks.forEach((duck, i) => {
    const bus = take(duck.bus);
    if (tap)
      parts.push(
        `[${bus}]asplit=2[mp${i}][mc${i}]`,
        `[mc${i}][k${i}]${duck.filter},asplit=2[d${i}][dt${i}]`,
      );
    else parts.push(`[${bus}][k${i}]${duck.filter}[d${i}]`);
  });
  if (tap && ducks.length > 0) {
    const taps: string[] = [];
    ducks.forEach((_, i) => {
      for (const [from, to] of [
        [`mp${i}`, `tm${i}`],
        [`dt${i}`, `td${i}`],
        [`kt${i}`, `tk${i}`],
      ]) {
        parts.push(`[${from}]${TAP_FORMAT},apad=whole_dur=${dur}[${to}]`);
        taps.push(`[${to}]`);
      }
    });
    parts.push(
      `${taps.join("")}amerge=inputs=${taps.length},asetnsamples=n=${TAP_WINDOW_SAMPLES}:p=1[tap]`,
    );
  }
  const final = buses.map((b) =>
    finalLabels.get(b.label) === b.label ? take(b.label) : finalLabels.get(b.label)!,
  );
  return { parts, final, ducks: ducks.map(({ trackId, askedDb }) => ({ trackId, askedDb })) };
}

// Audio mix: one bus per track, ducking, loudnorm. `base` is the first audio input index.
export function compileAudio(
  sources: readonly { trackId: string; source: AudioSource }[],
  sequence: Sequence,
  { base, json, measured, loudness, dur, keyGainsDb, tap }: AudioOptions,
): { inputs: string[][]; filter: string; ducks: Duck[] } | null {
  if (sources.length === 0) return null;
  const { audioSampleRate, rate } = sequence;
  const { inputs, parts, placed } = placeSources(sources, base, audioSampleRate, rate);
  const busItems = new Map<string, string[]>();
  for (const { trackId, label } of placed)
    busItems.set(trackId, [...(busItems.get(trackId) ?? []), label]);
  const { parts: busParts, buses } = trackBuses(sequence, busItems);
  const duck = duckGraph(sequence, buses, { dur, keyGainsDb, tap });
  parts.push(
    ...busParts,
    ...duck.parts,
    `${mix(duck.final, [`apad=whole_dur=${dur}`, `atrim=duration=${dur}`, loudnormFilter(loudness, measured, json), `aresample=${OUTPUT_SAMPLE_RATE}`])}[amix]`,
  );
  return { inputs, filter: parts.join(";"), ducks: duck.ducks };
}
