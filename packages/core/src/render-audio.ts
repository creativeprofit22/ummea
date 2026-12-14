// Audio mix for a render: one bus per track, ducking and two-pass loudnorm. Ported (cut down)
// from supa 7de30c35 packages/video-render/src/audio-mix.ts and ducking-intent.ts.
import { seconds, volume } from "./render-format";
import type { StylePreset } from "./style-preset";
import { framesToMicroseconds, type FrameRange } from "./time";
import type { Sequence } from "./timeline";

export type LoudnessTarget = Pick<StylePreset["mix"], "integratedLufs" | "truePeakDbtp">;
export type LoudnessMeasured = {
  inputI: string;
  inputTp: string;
  inputLra: string;
  inputThresh: string;
  targetOffset: string;
};

const LOUDNESS_RANGE_LU = 11;
const OUTPUT_SAMPLE_RATE = 48_000;
// Speech level the ducking depth is computed against, and the fixed ratio (supa ducking-intent.ts).
const REFERENCE_SPEECH_DBFS = -18;
const DUCK_RATIO = 8;
const THRESHOLD_MIN = 0.000976563;

// sidechaincompress threshold that pulls speech-level music down by `depth` at ratio 8.
function duckingThreshold(depthMilliDb: number): number {
  const depthDb = Math.abs(depthMilliDb) / 1000;
  const db = REFERENCE_SPEECH_DBFS - depthDb / (1 - 1 / DUCK_RATIO);
  return Math.min(1, Math.max(THRESHOLD_MIN, 10 ** (db / 20)));
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function loudnormFilter(
  target: LoudnessTarget,
  measured?: LoudnessMeasured | null,
  json = false,
): string {
  let f = `loudnorm=I=${target.integratedLufs.toFixed(1)}:TP=${target.truePeakDbtp.toFixed(1)}:LRA=${LOUDNESS_RANGE_LU.toFixed(1)}`;
  if (measured) {
    f += `:measured_I=${measured.inputI}:measured_TP=${measured.inputTp}:measured_LRA=${measured.inputLra}:measured_thresh=${measured.inputThresh}:offset=${measured.targetOffset}:linear=true`;
  }
  return json ? `${f}:print_format=json` : f;
}

const finite = (s: unknown): s is string =>
  typeof s === "string" && Number.isFinite(Number.parseFloat(s));

// Reads the JSON block loudnorm prints at the end of a measure run; null when silent or absent.
export function parseLoudnorm(stderr: string): LoudnessMeasured | null {
  const start = stderr.lastIndexOf("{");
  const end = stderr.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(stderr.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const m = {
    inputI: json.input_i,
    inputTp: json.input_tp,
    inputLra: json.input_lra,
    inputThresh: json.input_thresh,
    targetOffset: json.target_offset,
  };
  return Object.values(m).every(finite) ? (m as LoudnessMeasured) : null;
}

export type AudioSource = {
  path: string;
  sourceInUs: number;
  range: FrameRange;
  gain: number;
  fades?: { inFrames: number; outFrames: number };
};

type AudioOptions = {
  base: number;
  json: boolean;
  measured?: LoudnessMeasured | null;
  loudness: LoudnessTarget;
  dur: string;
};

const mix = (labels: string[], tail: string[]) =>
  labels.length === 1
    ? `[${labels[0]}]${tail.length ? tail.join(",") : "anull"}`
    : `${labels.map((l) => `[${l}]`).join("")}${[`amix=inputs=${labels.length}:duration=longest:normalize=0`, ...tail].join(",")}`;

// One source: its FFmpeg input args and the chain that trims, fades and places it as [a<index>].
function sourceChain(
  source: AudioSource,
  index: number,
  sr: number,
  us: (frames: number) => number,
): { input: string[]; part: string } {
  const startUs = us(source.range.in.value);
  const lenUs = us(source.range.out.value) - startUs;
  const input = ["-vn", "-ss", seconds(source.sourceInUs), "-t", seconds(lenUs), "-i", source.path];
  const f = [
    `aresample=${sr}`,
    "aformat=sample_fmts=fltp:channel_layouts=stereo",
    `atrim=duration=${seconds(lenUs)}`,
    "asetpts=PTS-STARTPTS",
  ];
  const gain = volume(source.gain);
  if (gain) f.push(gain);
  const fades = source.fades;
  if (fades && fades.inFrames > 0)
    f.push(`afade=t=in:st=0.000000:d=${seconds(us(fades.inFrames))}:curve=tri`);
  if (fades && fades.outFrames > 0) {
    const outUs = us(source.range.out.value - fades.outFrames) - startUs;
    f.push(`afade=t=out:st=${seconds(outUs)}:d=${seconds(lenUs - outUs)}:curve=tri`);
  }
  if (startUs > 0) {
    const samples = (BigInt(startUs) * BigInt(sr) + 500_000n) / 1_000_000n;
    f.push(`adelay=delays=${samples}S:all=1`);
  }
  return { input, part: `[${index}:a:0]${f.join(",")}[a${index}]` };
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

// Ducking: key = mix of audible sidechain buses, padded to the sequence length. Returns the
// graph parts and, per bus, the label to feed the master mix.
function duckGraph(
  sequence: Sequence,
  buses: readonly Bus[],
  dur: string,
): { parts: string[]; final: string[] } {
  const busOf = new Map(buses.map((b) => [b.trackId, b.label]));
  const ducks: { bus: string; keys: string[]; filter: string }[] = [];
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
    ducks.push({ bus, keys, filter });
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
  ducks.forEach((duck, i) => {
    const keyLabels = duck.keys.map(take);
    parts.push(`${mix(keyLabels, [`apad=whole_dur=${dur}`])}[k${i}]`);
    finalLabels.set(duck.bus, `d${i}`);
  });
  // Bus inputs to the compressors are taken after the keys so asplit names stay ordered.
  ducks.forEach((duck, i) => parts.push(`[${take(duck.bus)}][k${i}]${duck.filter}[d${i}]`));
  const final = buses.map((b) =>
    finalLabels.get(b.label) === b.label ? take(b.label) : finalLabels.get(b.label)!,
  );
  return { parts, final };
}

// Audio mix: one bus per track, ducking, loudnorm. `base` is the first audio input index.
export function compileAudio(
  sources: readonly { trackId: string; source: AudioSource }[],
  sequence: Sequence,
  { base, json, measured, loudness, dur }: AudioOptions,
): { inputs: string[][]; filter: string } | null {
  if (sources.length === 0) return null;
  const us = (frames: number) =>
    framesToMicroseconds(frames, sequence.rate, "nearestTiesAwayFromZero");
  const inputs: string[][] = [];
  const parts: string[] = [];
  const busItems = new Map<string, string[]>();
  sources.forEach(({ trackId, source }, n) => {
    const chain = sourceChain(source, base + n, sequence.audioSampleRate, us);
    inputs.push(chain.input);
    parts.push(chain.part);
    busItems.set(trackId, [...(busItems.get(trackId) ?? []), `a${base + n}`]);
  });
  const { parts: busParts, buses } = trackBuses(sequence, busItems);
  const duck = duckGraph(sequence, buses, dur);
  parts.push(
    ...busParts,
    ...duck.parts,
    `${mix(duck.final, [`apad=whole_dur=${dur}`, `atrim=duration=${dur}`, loudnormFilter(loudness, measured, json), `aresample=${OUTPUT_SAMPLE_RATE}`])}[amix]`,
  );
  return { inputs, filter: parts.join(";") };
}
