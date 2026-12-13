// Compiles a CORE-2 sequence into one FFmpeg run: inputs, video filter graph, graphics stdin input
// and audio mix. Ported (cut down) from supa 7de30c35 packages/video-render/src/
// compile-render-plan.ts, audio-mix.ts and ducking-intent.ts.
import {
  colorFilter,
  DRAFT_ENCODER,
  draftCodecArgs,
  encoderCodecArgs,
  encoderPixFmt,
  inputPath,
  type Encoder,
  type MediaInfo,
} from "./media";
import type { OverlayItem } from "./draw";
import { DEFAULT_STYLE_PRESET, type StylePreset } from "./style-preset";
import { keyframeExpression, keyframeRuns } from "./keyframes";
import { framesToMicroseconds, rationalTimeToMicroseconds, type FrameRange } from "./time";
import { sequenceEndFrame } from "./timeline";
import type {
  ImageItem,
  Keyframe,
  Project,
  Sequence,
  Track,
  Transform,
  TransformProperty,
  VideoItem,
} from "./timeline";

// Part of the draft cache key: bump whenever a change here alters rendered output.
export const RENDER_RECIPE_VERSION = 1;

export type RenderQuality = "draft" | "export";
type LoudnessTarget = Pick<StylePreset["mix"], "integratedLufs" | "truePeakDbtp">;
export type LoudnessMeasured = {
  inputI: string;
  inputTp: string;
  inputLra: string;
  inputThresh: string;
  targetOffset: string;
};

const LOUDNESS_RANGE_LU = 11;
const DRAFT_SHORT_SIDE = 540;
const AUDIO_BITRATE = "192k";
const OUTPUT_SAMPLE_RATE = 48_000;
// libx264 output depends on its thread count, so it stays fixed for the same bytes on every machine.
const ENCODER_THREADS = 6;
// Speech level the ducking depth is computed against, and the fixed ratio (supa ducking-intent.ts).
const REFERENCE_SPEECH_DBFS = -18;
const DUCK_RATIO = 8;
const THRESHOLD_MIN = 0.000976563;

type RenderPlanErrorCode =
  | "nested_sequence_unsupported"
  | "midi_needs_stem"
  | "missing_media"
  | "empty_sequence"
  | "unknown_sequence";

export class RenderPlanError extends Error {
  constructor(
    readonly code: RenderPlanErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RenderPlanError";
  }
}

type GraphicsInput = {
  inputIndex: number;
  endFrame: number;
  items: OverlayItem[];
};

type ArgsOptions = { measured?: LoudnessMeasured | null; threads?: number };

export type RenderPlan = {
  width: number;
  height: number;
  inputs: string[][];
  graphics: GraphicsInput | null;
  videoFilter: string;
  audio: { inputs: string[][]; filter: string } | null;
  args(options?: ArgsOptions): string[];
  measureArgs(): string[] | null;
};

type CompileOptions = {
  project: Project;
  sequenceId: string;
  media: ReadonlyMap<string, MediaInfo>;
  quality: RenderQuality;
  encoder: Encoder;
  outPath: string;
  loudness?: LoudnessTarget;
};

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

// Draft: short side 540 (never upscaled), long side scaled to match, both even.
export function renderSize(
  width: number,
  height: number,
  quality: RenderQuality,
): { width: number; height: number } {
  const short = Math.min(width, height);
  if (quality === "export" || short <= DRAFT_SHORT_SIDE) return { width, height };
  const scale = DRAFT_SHORT_SIDE / short;
  return { width: even(width * scale), height: even(height * scale) };
}

// Whole microseconds as seconds with six decimals.
function seconds(us: number): string {
  const sign = us < 0 ? "-" : "";
  const abs = Math.abs(us);
  return `${sign}${Math.floor(abs / 1e6)}.${String(abs % 1e6).padStart(6, "0")}`;
}

const permille = (n: number) => {
  const abs = Math.abs(n);
  const fraction = String(abs % 1000)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return `${n < 0 ? "-" : ""}${Math.floor(abs / 1000)}${fraction ? `.${fraction}` : ""}`;
};

// FFmpeg `volume` dB with three decimals, e.g. -6000 → -6.000dB.
function volume(milliDb: number | undefined): string | null {
  if (!milliDb) return null;
  const abs = Math.abs(milliDb);
  return `volume=${milliDb < 0 ? "-" : ""}${Math.floor(abs / 1000)}.${String(abs % 1000).padStart(3, "0")}dB`;
}

const isDefaultGeometry = (t: Transform) =>
  t.positionXPermille === 0 &&
  t.positionYPermille === 0 &&
  t.scaleXPermille === 1000 &&
  t.scaleYPermille === 1000 &&
  t.rotationMilliDegrees === 0;

function overlayCoordinate(axis: "x" | "y", position: number): string {
  const main = axis === "x" ? "main_w" : "main_h";
  const over = axis === "x" ? "overlay_w" : "overlay_h";
  const centred = `(${main}-${over})/2`;
  if (position === 0) return centred;
  return `${centred}${position < 0 ? "-" : "+"}${main}*${permille(Math.abs(position))}`;
}

// Transparent border around a keyed layer: perspective repeats edge pixels outside the frame.
const KEYED_PAD = 2;
// Most distinct held zoom poses that get their own branch (each one more read of the input).
const MAX_HELD = 4;
const GEOMETRY: readonly TransformProperty[] = [
  "positionXPermille",
  "positionYPermille",
  "scaleXPermille",
  "scaleYPermille",
  "rotationMilliDegrees",
];

// Sorted frames as inclusive [first, last] ranges.
function frameRanges(frames: readonly number[]): [number, number][] {
  const ranges: [number, number][] = [];
  for (const f of frames) {
    const last = ranges.at(-1);
    if (last && last[1] === f - 1) last[1] = f;
    else ranges.push([f, f]);
  }
  return ranges;
}

const between = (frames: readonly number[]) =>
  frameRanges(frames)
    .map(([a, b]) => `between(n,${a},${b})`)
    .join("+");

const quote = (e: string) => `'${e.replace(/[,;]/g, (c) => `\\${c}`)}'`;

// One way a keyed item is drawn: on `frames` (item-relative, sorted; null = every frame). A held zoom
// resizes the layer before the RGBA conversion (`zoom`) to a `size` canvas; `filters` run after fps.
type KeyedBranch = {
  frames: number[] | null;
  zoom: string | null;
  size: [number, number] | null;
  filters: string[];
  xy: string;
};

// Keyed video/image layer, split by what each frame needs: held poses (identity included) are a
// plain resize placed on even pixels, as FFmpeg's overlay rounds positions (within 1 px); only
// moving frames run `perspective` with per-frame corners. With more than one branch, each reads its
// own copy of the input and keeps only its frames, so no branch waits on frames held for another.
function keyedBranches(
  keys: readonly Keyframe[],
  t: Transform,
  W: number,
  H: number,
  length: number,
  quality: RenderQuality,
): KeyedBranch[] {
  const P = KEYED_PAD;
  const hw = W / 2 + P;
  const hh = H / 2 + P;
  const moving: number[] = [];
  const held = new Map<string, { values: number[]; frames: number[] }>();
  for (const run of keyframeRuns(keys, GEOMETRY, t, length)) {
    const frames = Array.from({ length: run.end - run.start + 1 }, (_, i) => run.start + i);
    const [, , sx, sy, rot] = run.values as [number, number, number, number, number];
    // Rotated or degenerate holds are rare: they take the per-frame path.
    if (frames.length === 1 || rot !== 0 || sx * W < 2000 || sy * H < 2000) {
      moving.push(...frames);
      continue;
    }
    const id = run.values.join(",");
    const pose = held.get(id) ?? { values: run.values, frames: [] };
    pose.frames.push(...frames);
    held.set(id, pose);
  }
  const isIdentity = (v: number[]) => v[0] === 0 && v[1] === 0 && v[2] === 1000 && v[3] === 1000;
  // Map order is first appearance; the sort is stable, so ties stay deterministic.
  const ranked = [...held.values()]
    .filter((pose) => !isIdentity(pose.values))
    .sort((a, b) => b.frames.length - a.frames.length);
  for (const pose of ranked.slice(MAX_HELD)) moving.push(...pose.frames);
  moving.sort((a, b) => a - b);
  const poses = [...held.values()].filter(
    (pose) => isIdentity(pose.values) || ranked.indexOf(pose) < MAX_HELD,
  );
  const split = poses.length + (moving.length > 0 ? 1 : 0) > 1;
  const whole = (frames: number[]) => (split ? frames : null);
  const branches: KeyedBranch[] = [];
  for (const { values, frames } of poses) {
    if (isIdentity(values)) {
      branches.push({ frames: whole(frames), zoom: null, size: null, filters: [], xy: "x=0:y=0" });
      continue;
    }
    const [px, py, sxp, syp] = values as [number, number, number, number];
    // Even left/top edge (overlay rounds to the chroma grid), size chosen so the far edge lands true.
    const edge = (centre: number, half: number) => {
      const lo = 2 * Math.round((centre - half) / 2);
      return [lo, Math.round(centre + half) - lo] as const;
    };
    const [x, w] = edge(W / 2 + (px * W) / 1000, (W * sxp) / 2000);
    const [y, h] = edge(H / 2 + (py * H) / 1000, (H * syp) / 2000);
    branches.push({
      frames: whole(frames),
      zoom: `scale=w='max(1\\,round(iw*${w}/${W}))':h='max(1\\,round(ih*${h}/${H}))':flags=lanczos`,
      size: [w, h],
      filters: [],
      xy: `x=${x}:y=${y}`,
    });
  }

  if (moving.length > 0) {
    // perspective counts the frames it sees from 1; map that back to the item frame inline, since
    // FFmpeg has only registers 0-9 (keyframeExpression uses 0-8, rotation uses 9).
    let n = "(in-1)";
    if (split) {
      let at = 0;
      let offset = 0;
      const terms: string[] = [];
      for (const [a, b] of frameRanges(moving)) {
        const d = a - at - offset;
        if (d !== 0) terms.push(at === 0 ? String(d) : `gte(in-1,${at})*${d}`);
        offset += d;
        at += b - a + 1;
      }
      n = `(in-1${terms.map((x) => `+${x}`).join("")})`;
    }
    const value = (property: TransformProperty) =>
      keyframeExpression(keys, property, t[property], n);
    const keyed = (property: TransformProperty) => keys.some((k) => k.property === property);
    const term = (property: TransformProperty, factor: number, add = 0): string =>
      keyed(property)
        ? `${add}+(${value(property)})*${factor / 1000}`
        : String(add + (t[property] * factor) / 1000);
    const offX = term("positionXPermille", W, W / 2 + P);
    const offY = term("positionYPermille", H, H / 2 + P);
    const sx = term("scaleXPermille", hw);
    const sy = term("scaleYPermille", hh);
    const rotated = keyed("rotationMilliDegrees") || t.rotationMilliDegrees !== 0;
    const sign = (s: number, e: string) => (s < 0 ? `-(${e})` : `+(${e})`);
    const corner = (su: number, sv: number): [string, string] => {
      if (!rotated) return [`${offX}${sign(su, sx)}`, `${offY}${sign(sv, sy)}`];
      const r = `st(9,(${value("rotationMilliDegrees")})*${Math.PI / 180_000});`;
      return [
        `${r}${offX}${sign(su, `cos(ld(9))*(${sx})`)}${sign(-sv, `sin(ld(9))*(${sy})`)}`,
        `${r}${offY}${sign(su, `sin(ld(9))*(${sx})`)}${sign(sv, `cos(ld(9))*(${sy})`)}`,
      ];
    };
    const corners = [corner(-1, -1), corner(1, -1), corner(-1, 1), corner(1, 1)]
      .map(([x, y], i) => `x${i}=${quote(x)}:y${i}=${quote(y)}`)
      .join(":");
    const interpolation = quality === "draft" ? "linear" : "cubic";
    branches.push({
      frames: whole(moving),
      zoom: null,
      size: null,
      filters: [
        `pad=${W + 2 * P}:${H + 2 * P}:${P}:${P}:color=black@0`,
        "format=gbrap",
        `perspective=${corners}:sense=destination:eval=frame:interpolation=${interpolation}`,
      ],
      xy: `x=-${P}:y=-${P}`,
    });
  }
  return branches;
}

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

type AudioSource = {
  path: string;
  sourceInUs: number;
  range: FrameRange;
  gain: number;
  fades?: { inFrames: number; outFrames: number };
};

type VideoContext = {
  W: number;
  H: number;
  rateText: string;
  quality: RenderQuality;
  us: (frames: number) => number;
  input: string[];
  last: string;
};

// One video/image item as overlay chains on `ctx.last`; each extra branch re-reads `ctx.input`.
function videoItemChains(
  item: VideoItem | ImageItem,
  index: number,
  ctx: VideoContext,
): { inputs: string[][]; chains: string[]; last: string } {
  const { W, H, rateText, quality, us } = ctx;
  const inputs: string[][] = [];
  const chains: string[] = [];
  let last = ctx.last;
  const startUs = us(item.range.in.value);
  const lenUs = us(item.range.out.value) - startUs;
  const t = item.transform;
  const keys = item.keyframes?.length ? item.keyframes : null;
  const length = item.range.out.value - item.range.in.value;
  const unkeyedXy = isDefaultGeometry(t)
    ? "x=0:y=0"
    : `x='${overlayCoordinate("x", t.positionXPermille)}':y='${overlayCoordinate("y", t.positionYPermille)}'`;
  const branches: KeyedBranch[] = keys
    ? keyedBranches(keys, t, W, H, length, quality)
    : [{ frames: null, zoom: null, size: null, filters: [], xy: unkeyedXy }];
  const tail: string[] = [];
  if (!keys && (t.scaleXPermille !== 1000 || t.scaleYPermille !== 1000))
    tail.push(
      `scale=w='max(1\\,round(iw*${permille(t.scaleXPermille)}))':h='max(1\\,round(ih*${permille(t.scaleYPermille)}))':flags=lanczos`,
    );
  if (!keys && t.rotationMilliDegrees !== 0)
    tail.push(
      `rotate=angle=${permille(t.rotationMilliDegrees)}*PI/180:ow=rotw(iw):oh=roth(ih):c=black@0`,
    );
  if (t.opacityPermille !== 1000) tail.push(`colorchannelmixer=aa=${permille(t.opacityPermille)}`);
  const start = item.range.in.value;
  // Half a frame either side, so float times never miss a boundary frame.
  const at = (f: number) => seconds(Math.round((us(start + f) + us(start + f - 1)) / 2));
  for (const [b, branch] of branches.entries()) {
    const input = index + b;
    inputs.push(ctx.input);
    const label = b === 0 ? `${index}` : `${index}k${b}`;
    const [w, h] = branch.size ?? [W, H];
    const chain = [
      "setpts=PTS-STARTPTS",
      // Drop unused frames before scaling: fps first, so select's n is the item frame.
      ...(branch.frames ? [`fps=${rateText}`, `select=${quote(between(branch.frames))}`] : []),
      `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos`,
      ...(branch.zoom ? [branch.zoom] : []),
      "format=rgba",
      `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black@0`,
      ...tail,
      ...(branch.frames ? [] : [`fps=${rateText}`]),
      ...branch.filters,
      `setpts=PTS+${seconds(startUs)}/TB`,
    ];
    chains.push(`[${input}:v:0]${chain.join(",")}[v${label}]`);
    const window = branch.frames
      ? `enable=${quote(
          frameRanges(branch.frames)
            .map(([a, z]) => `between(t,${at(a)},${at(z + 1)})`)
            .join("+"),
        )}`
      : `enable='gte(t\\,${seconds(startUs)})*lt(t\\,${seconds(startUs + lenUs)})'`;
    const out = b === branches.length - 1 ? `c${index}` : `c${index}b${b}`;
    chains.push(
      `[${last}][v${label}]overlay=${branch.xy}:format=auto:eof_action=pass:${window}[${out}]`,
    );
    last = out;
  }
  return { inputs, chains, last };
}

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
function compileAudio(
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

type ItemContext = Omit<VideoContext, "input" | "last"> & { dur: string };

type CollectedItems = {
  inputs: string[][];
  chains: string[];
  last: string;
  overlays: OverlayItem[];
  audioSources: { trackId: string; source: AudioSource }[];
};

// Walks the tracks in order: tracks[0] is the bottom layer.
function collectItems(
  sequence: Sequence,
  project: Project,
  media: ReadonlyMap<string, MediaInfo>,
  ctx: ItemContext,
): CollectedItems {
  const { W, H, rateText, quality, us, dur } = ctx;
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  const assetFor = (assetId: string, need: "video" | "audio", itemId: string) => {
    const asset = assets.get(assetId);
    const info = media.get(assetId);
    if (!asset || !info)
      throw new RenderPlanError("missing_media", `item ${itemId}: no media info for ${assetId}`);
    if (need === "video" ? !info.video : info.audio.length === 0)
      throw new RenderPlanError(
        "missing_media",
        `item ${itemId}: ${asset.name} has no ${need} stream`,
      );
    return { path: inputPath(asset.path), info };
  };
  const nested = (itemId: string) =>
    new RenderPlanError(
      "nested_sequence_unsupported",
      `item ${itemId} uses a nested sequence, which render does not support yet`,
    );

  const inputs: string[][] = [];
  const chains: string[] = [`color=c=black:s=${W}x${H}:r=${rateText}:d=${dur}[base]`];
  let last = "base";
  const overlays: OverlayItem[] = [];
  const audioSources: { trackId: string; source: AudioSource }[] = [];
  const anySolo = sequence.tracks.some((t) => t.kind === "audio" && t.solo);
  const audible = (t: Track) =>
    t.kind === "audio" ? !t.muted && (!anySolo || !!t.solo) : t.kind === "video" && !anySolo;

  for (const track of sequence.tracks) {
    const hidden = track.kind !== "audio" && !!track.hidden;
    for (const item of track.items) {
      if (item.kind === "graphics" || item.kind === "caption") {
        if (!hidden) overlays.push(item);
        continue;
      }
      if (item.kind === "midi") {
        if (audible(track))
          throw new RenderPlanError(
            "midi_needs_stem",
            `MIDI item ${item.id} needs a rendered audio stem before it can be mixed`,
          );
        continue;
      }
      const startUs = us(item.range.in.value);
      const lenUs = us(item.range.out.value) - startUs;
      if (item.kind === "audio") {
        if (!audible(track)) continue;
        if (item.source.kind !== "asset") throw nested(item.id);
        const { path } = assetFor(item.source.assetId, "audio", item.id);
        audioSources.push({
          trackId: track.id,
          source: {
            path,
            sourceInUs: rationalTimeToMicroseconds(item.sourceIn, "nearestTiesAwayFromZero"),
            range: item.range,
            gain: item.gainMilliDecibels,
            ...(item.fades ? { fades: item.fades } : {}),
          },
        });
        continue;
      }
      // video or image
      let assetId: string;
      if (item.kind === "video") {
        if (item.source.kind !== "asset") throw nested(item.id);
        assetId = item.source.assetId;
      } else assetId = item.assetId;
      const { path, info } = assetFor(assetId, "video", item.id);
      const sourceInUs =
        item.kind === "video"
          ? rationalTimeToMicroseconds(item.sourceIn, "nearestTiesAwayFromZero")
          : 0;
      if (item.kind === "video" && audible(track) && info.audio.length > 0) {
        audioSources.push({
          trackId: track.id,
          source: { path, sourceInUs, range: item.range, gain: item.gainMilliDecibels },
        });
      }
      if (hidden) continue;
      const index = inputs.length;
      const input =
        item.kind === "image"
          ? ["-loop", "1", "-t", seconds(lenUs), "-i", path]
          : ["-ss", seconds(sourceInUs), "-t", seconds(lenUs), "-i", path];
      const built = videoItemChains(item, index, { W, H, rateText, quality, us, input, last });
      inputs.push(...built.inputs);
      chains.push(...built.chains);
      last = built.last;
    }
  }
  return { inputs, chains, last, overlays, audioSources };
}

// The rawvideo stdin input the graphics are drawn into, overlaid on `last` as one layer.
function graphicsInput(
  overlays: OverlayItem[],
  index: number,
  W: number,
  H: number,
  rateText: string,
  last: string,
): { input: string[]; graphics: GraphicsInput; chain: string } {
  return {
    input: [
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      `${W}x${H}`,
      "-r",
      rateText,
      "-i",
      "pipe:0",
    ],
    graphics: {
      inputIndex: index,
      endFrame: Math.max(...overlays.map((o) => o.range.out.value)),
      items: overlays,
    },
    chain: `[${last}][${index}:v:0]overlay=x=0:y=0:format=auto:eof_action=pass[g]`,
  };
}

export function compileRenderPlan(options: CompileOptions): RenderPlan {
  const { project, media, quality, encoder, outPath } = options;
  const loudness = options.loudness ?? DEFAULT_STYLE_PRESET.mix;
  const sequence = project.sequences.find((s) => s.id === options.sequenceId);
  if (!sequence)
    throw new RenderPlanError("unknown_sequence", `sequence ${options.sequenceId} not found`);
  const rate = sequence.rate;
  const rateText = `${rate.numerator}/${rate.denominator}`;
  const us = (frames: number) => framesToMicroseconds(frames, rate, "nearestTiesAwayFromZero");
  const durationFrames = sequenceEndFrame(sequence);
  if (durationFrames === 0)
    throw new RenderPlanError("empty_sequence", `sequence "${sequence.name}" has no items`);
  const dur = seconds(us(durationFrames));
  const { width: W, height: H } = renderSize(sequence.width, sequence.height, quality);

  const collected = collectItems(sequence, project, media, { W, H, rateText, quality, us, dur });
  const { inputs, chains, overlays, audioSources } = collected;
  let last = collected.last;
  let graphics: GraphicsInput | null = null;
  if (overlays.length > 0) {
    const g = graphicsInput(overlays, inputs.length, W, H, rateText, last);
    inputs.push(g.input);
    graphics = g.graphics;
    chains.push(g.chain);
    last = "g";
  }
  const pix = encoderPixFmt(quality === "draft" ? DRAFT_ENCODER : encoder);
  chains.push(`[${last}]${colorFilter(pix)}[vout]`);
  const videoFilter = chains.join(";");

  const audioBase = inputs.length;
  const audioOptions = { base: audioBase, json: false, loudness, dur };
  const audio = compileAudio(audioSources, sequence, audioOptions);

  return {
    width: W,
    height: H,
    inputs,
    graphics,
    videoFilter,
    audio,
    args({ measured, threads } = {}) {
      const a = measured
        ? compileAudio(audioSources, sequence, { ...audioOptions, measured })
        : audio;
      const graph = a ? `${videoFilter};${a.filter}` : videoFilter;
      const threadArgs = threads ? ["-filter_complex_threads", String(threads)] : [];
      return [
        ...threadArgs,
        ...inputs.flat(),
        ...(a?.inputs.flat() ?? []),
        "-filter_complex",
        graph,
        "-map",
        "[vout]",
        ...(a ? ["-map", "[amix]", "-c:a", "aac", "-b:a", AUDIO_BITRATE] : []),
        ...(quality === "draft" ? draftCodecArgs() : encoderCodecArgs(encoder)),
        "-threads",
        String(ENCODER_THREADS),
        "-t",
        dur,
        "-movflags",
        "+faststart",
        "-fflags",
        "+bitexact",
        "-map_metadata",
        "-1",
        "-y",
        outPath,
      ];
    },
    measureArgs() {
      const a = compileAudio(audioSources, sequence, { ...audioOptions, base: 0, json: true });
      if (!a) return null;
      return [...a.inputs.flat(), "-filter_complex", a.filter, "-map", "[amix]", "-f", "null", "-"];
    },
  };
}
