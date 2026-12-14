// Renders a sequence to MP4 in one FFmpeg pass: sources composited in the filter graph, graphics
// drawn by CPU Skia at output size and piped in through stdin, audio loudness-normalised in two passes.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import {
  captionLookFor,
  captionStateKey,
  compileRenderPlan,
  DEFAULT_BUILD,
  DIP_TOLERANCE_DB,
  DEFAULT_STYLE_PRESET,
  drawGraphicsFrame,
  gradeToCube,
  inputPath,
  isNeutralGrade,
  itemAssetId,
  loudnessPath,
  measureDucking,
  motionBlurFrom,
  nextKeyGain,
  NO_MOTION_BLUR,
  parseCube,
  parseLoudnorm,
  projectStyle,
  RenderPlanError,
  speechLevel,
  STRETCH_ENGINE_SHA256,
  stretchAudio,
  stretchNote,
  tapWindows,
  transformAt,
  type CaptionLook,
  type Encoder,
  type Grade,
  type LoudnessMeasured,
  type MediaInfo,
  type MotionBlur,
  type OverlayItem,
  type Project,
  type RenderPlan,
  type ReadonlyStylePreset,
  type RenderQuality,
  type StretchJob,
} from "@ummea/core";
import {
  FfmpegError,
  chooseEncoder,
  demoteEncoder,
  encoderSettings,
  probeMedia,
  runFfmpeg,
  toolsFor,
  type Log,
  type RunOptions,
} from "./ffmpeg";
import type { Tools } from "./toolchain";

const MAX_RENDERS = 1;
const STALL_MS = 60_000;
const CACHE_BYTES = 256 * 1024 * 1024;
const MEASURE_TAIL = 65_536;
// Measure passes spent calibrating the ducking key; the last one's loudness and gains are used.
const MAX_MEASURE_PASSES = 3;
// A dip further than this short of the asked depth is reported as a note.
const DIP_NOTE_DB = 2;

type RenderOptions = {
  quality: RenderQuality;
  outPath: string;
  toolsDir: string;
  log: Log;
  // Loudness and export blur come from it; unset uses the default preset.
  style?: ReadonlyStylePreset;
  signal?: AbortSignal;
  onSpawn?: (pid: number) => void;
  // Unset: drafts get none, exports get the style's blur.
  motionBlur?: MotionBlur;
  // Grade LUTs (<cacheDir>/luts) and stretched sound (<cacheDir>/stretch) are cached here;
  // required when the grade is not neutral or an item is pitch-shifted or time-stretched.
  cacheDir?: string;
};

type PlanGrade = { lutPath: string; graphics: boolean } | null;

type RenderResult = {
  ms: number;
  width: number;
  height: number;
  encoder: Encoder;
  graphicsDraws: number;
  // Advice only (ducking that missed its depth); never a failure.
  notes: string[];
};

// ---- one render at a time ----
let active = 0;
const waiting: (() => void)[] = [];

async function acquire(log: Log, signal?: AbortSignal): Promise<void> {
  if (active < MAX_RENDERS) {
    active++;
    return;
  }
  log(`render queued behind ${active + waiting.length}`);
  await new Promise<void>((resolve, reject) => {
    const go = () => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    };
    const cancel = () => {
      waiting.splice(waiting.indexOf(go), 1);
      reject(new FfmpegError("cancelled", "render cancelled while queued"));
    };
    waiting.push(go);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

function release(): void {
  const next = waiting.shift();
  if (next) next();
  else active--;
}

// Shipped with the app (assets/fonts, OFL, pinned by manifest.json), so text renders the same on
// every machine and never falls back to a system font.
const DEFAULT_FONT = "Inter";
// Bundled build copies them next to the main script; dev and tests read them from assets.
const FONT_DIRS = [join(import.meta.dir, "fonts"), join(import.meta.dir, "../../assets/fonts")];

type FontEntry = { family: string; file: string; sha256: string };

// Throws naming the first file that is missing or whose SHA-256 differs from the manifest.
export function checkFonts(dir: string): (FontEntry & { path: string })[] {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as {
    fonts: FontEntry[];
  };
  return manifest.fonts.map((font) => {
    const path = join(dir, font.file);
    if (!existsSync(path)) throw new Error(`render font missing: ${path}`);
    const got = new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex");
    if (got !== font.sha256)
      throw new Error(
        `render font SHA-256 mismatch: ${path} (expected ${font.sha256}, got ${got})`,
      );
    return { ...font, path };
  });
}

let fontsReady = false;
// Tests only: other test files in the same process may have loaded the fonts already.
export const forgetFonts = () => {
  fontsReady = false;
};
export function registerFonts(log: Log): void {
  if (fontsReady) return;
  const started = performance.now();
  const dir = FONT_DIRS.find((d) => existsSync(join(d, "manifest.json")));
  if (!dir) throw new Error(`render font manifest missing: ${FONT_DIRS.join(" or ")}`);
  const fonts = checkFonts(dir);
  for (const font of fonts)
    if (!GlobalFonts.registerFromPath(font.path, font.family))
      throw new Error(`render font failed to load: ${font.path}`);
  fontsReady = true;
  const families = new Set(fonts.map((f) => f.family)).size;
  log(
    `render fonts loaded: ${families} families, ${fonts.length} files in ${Math.round(performance.now() - started)} ms`,
  );
}

type FrameSource = { frames: AsyncGenerator<Uint8Array>; draws: () => number };

// Sub-frame offsets in frames, fixed per sample (diffusion-studio-2 @9186df4 encoder.mjs:41-57,
// blobbies runtime.mjs:72-78): centred straddles the frame; "frame" opens at it, so hits land clean.
function blurOffsets(blur: MotionBlur): number[] {
  const n = blur.samples;
  return Array.from({ length: n }, (_, s) =>
    blur.start === "frame" ? (blur.shutter * (s + 0.5)) / n : blur.shutter * ((s + 0.5) / n - 0.5),
  );
}

const timedCaption = (i: OverlayItem) => i.kind === "caption" && !!i.words?.length;

// Equal keys draw equal pixels: keyed transforms and caption word state (highlight, eases).
const keyOf = (shown: readonly OverlayItem[], frame: number, look: Readonly<CaptionLook>) =>
  shown
    .map((i) => {
      let key = i.keyframes?.length
        ? `${i.id}@${Object.values(transformAt(i, frame)).join(":")}`
        : i.id;
      if (i.kind === "caption" && i.words?.length)
        key += `#${captionStateKey(i.words, frame - i.range.in.value, captionLookFor(i, look))}`;
      return key;
    })
    .join(",");

// Pull-based: a frame is drawn only when FFmpeg takes the previous one. Frames showing the same
// items at the same keyframed values and caption word state reuse one buffer, so a still title is
// drawn once, not once per frame, and a fade or highlight redraws only while it changes. With motion blur, only frames whose keyed
// values change inside the shutter are sub-sampled; which items show is still the output frame's.
export function graphicsFrames(
  items: readonly OverlayItem[],
  endFrame: number,
  width: number,
  height: number,
  signal?: AbortSignal,
  blur: MotionBlur = NO_MOTION_BLUR,
  type: ReadonlyStylePreset["type"] = DEFAULT_STYLE_PRESET.type,
  layout: ReadonlyStylePreset["layout"] = DEFAULT_STYLE_PRESET.layout,
  captionLook: Readonly<CaptionLook> = DEFAULT_STYLE_PRESET.captionLook,
  palette: ReadonlyStylePreset["colour"]["palette"] = DEFAULT_STYLE_PRESET.colour.palette,
): FrameSource {
  let draws = 0;
  const offsets = blur.samples > 1 ? blurOffsets(blur) : [];
  async function* frames() {
    const ctx = createCanvas(width, height).getContext("2d");
    const empty = new Uint8Array(width * height * 4);
    const cache = new Map<string, Uint8Array>();
    let accA: Uint32Array | null = null;
    let accC: Uint32Array | null = null;
    // getImageData gives straight alpha; canvas.data() is premultiplied, which FFmpeg's rgba
    // input would darken twice.
    const draw = (shown: readonly OverlayItem[], at: number) => {
      drawGraphicsFrame(
        ctx,
        shown,
        width,
        height,
        DEFAULT_FONT,
        at,
        type,
        layout,
        captionLook,
        palette,
      );
      draws++;
      const data = ctx.getImageData(0, 0, width, height).data;
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    };
    const remember = (key: string, pixels: Uint8Array) => {
      if ((cache.size + 1) * pixels.length > CACHE_BYTES) cache.delete(cache.keys().next().value!);
      cache.set(key, pixels);
    };
    // Premultiplied integer average, so transparent samples add no dark fringe and identical
    // samples return the exact input pixels.
    const average = (shown: readonly OverlayItem[], frame: number, subKeys: string[]) => {
      accA ??= new Uint32Array(width * height);
      accC ??= new Uint32Array(width * height * 3);
      accA.fill(0);
      accC.fill(0);
      for (let s = 0; s < subKeys.length;) {
        let weight = 1;
        while (subKeys[s + weight] === subKeys[s]) weight++;
        const px = draw(shown, frame + offsets[s]!);
        for (let p = 0, c = 0; p < px.length; p += 4, c += 3) {
          const a = px[p + 3]! * weight;
          if (a === 0) continue;
          accA[p >> 2]! += a;
          accC[c]! += px[p]! * a;
          accC[c + 1]! += px[p + 1]! * a;
          accC[c + 2]! += px[p + 2]! * a;
        }
        s += weight;
      }
      const n = subKeys.length;
      const out = new Uint8Array(width * height * 4);
      for (let p = 0, c = 0; p < out.length; p += 4, c += 3) {
        const a = accA[p >> 2]!;
        if (a === 0) continue;
        out[p] = Math.round(accC[c]! / a);
        out[p + 1] = Math.round(accC[c + 1]! / a);
        out[p + 2] = Math.round(accC[c + 2]! / a);
        out[p + 3] = Math.round(a / n);
      }
      return out;
    };
    for (let frame = 0; frame < endFrame; frame++) {
      if (signal?.aborted) return;
      const shown = items.filter((i) => i.range.in.value <= frame && frame < i.range.out.value);
      if (shown.length === 0) {
        yield empty;
        continue;
      }
      let key = keyOf(shown, frame, captionLook);
      let at = frame;
      let subKeys: string[] | null = null;
      if (offsets.length > 0 && shown.some((i) => i.keyframes?.length || timedCaption(i))) {
        const keys = offsets.map((o) => keyOf(shown, frame + o, captionLook));
        if (keys.every((k) => k === keys[0])) {
          // Still across the shutter: one plain draw, sharing the cache with unblurred frames.
          key = keys[0]!;
          at = frame + offsets[0]!;
        } else subKeys = keys;
      }
      const cacheKey = subKeys ? subKeys.join("|") : key;
      let pixels = cache.get(cacheKey);
      if (!pixels) {
        pixels = subKeys ? average(shown, frame, subKeys) : draw(shown, at);
        remember(cacheKey, pixels);
      }
      yield pixels;
    }
  }
  return { frames: frames(), draws: () => draws };
}

function usedAssetIds(project: Project, sequenceId: string): string[] {
  const tracks = project.sequences.find((s) => s.id === sequenceId)?.tracks ?? [];
  const ids = tracks.flatMap((t) => t.items.map(itemAssetId));
  return [...new Set(ids.filter((id) => id !== null))];
}

async function probeAll(
  project: Project,
  sequenceId: string,
  ffprobe: string,
  options: RenderOptions,
): Promise<Map<string, MediaInfo>> {
  const byPath = new Map<string, Promise<MediaInfo>>();
  const media = new Map<string, MediaInfo>();
  await Promise.all(
    usedAssetIds(project, sequenceId).map(async (id) => {
      const asset = project.assets.find((a) => a.id === id);
      if (!asset)
        throw new RenderPlanError(
          "missing_media",
          `asset ${id} is used on the timeline but missing from the project`,
        );
      let info = byPath.get(asset.path);
      if (!info) {
        info = probeMedia(ffprobe, asset.path, { log: options.log, signal: options.signal });
        byPath.set(asset.path, info);
      }
      media.set(id, await info);
    }),
  );
  return media;
}

const ms = (started: number) => Math.round(performance.now() - started);

function importedCube(grade: Readonly<Grade>) {
  if (grade.cubePath === undefined) return undefined;
  const path = inputPath(grade.cubePath);
  try {
    return parseCube(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`grade cube ${path}: ${(error as Error).message}`);
  }
}

// Writes the style's grade as a .cube named by its hash (reused when present); null when neutral.
export function gradeLut(
  grade: Readonly<Grade>,
  cacheDir: string | undefined,
  log: Log,
): PlanGrade {
  if (isNeutralGrade(grade)) return null;
  if (!cacheDir) throw new Error("render needs a cache folder (cacheDir) for a colour grade LUT");
  const started = performance.now();
  const { text, hash } = gradeToCube(grade, importedCube(grade));
  const dir = join(cacheDir, "luts");
  const file = join(dir, `${hash}.cube`);
  const short = hash.slice(0, 12);
  if (existsSync(file)) {
    log(`grade lut ${short} reused`);
  } else {
    mkdirSync(dir, { recursive: true });
    // Unique part file, so two renders writing the same LUT never share one.
    const part = `${file}.${crypto.randomUUID()}.part`;
    writeFileSync(part, text);
    try {
      renameSync(part, file);
    } catch (error) {
      rmSync(part, { force: true });
      if (!existsSync(file)) throw error;
    }
    log(`grade lut ${short} written in ${ms(started)} ms`);
  }
  return { lutPath: file, graphics: grade.gradeGraphics };
}

// 32-bit float stereo WAV; fixed header, so equal samples give equal bytes.
export function floatWav(channels: Float32Array[], sampleRate: number): Uint8Array {
  const ch = channels.length;
  const frames = channels[0]?.length ?? 0;
  const data = frames * ch * 4;
  const out = new Uint8Array(44 + data);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  text(0, "RIFF");
  v.setUint32(4, 36 + data, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 3, true);
  v.setUint16(22, ch, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * ch * 4, true);
  v.setUint16(32, ch * 4, true);
  v.setUint16(34, 32, true);
  text(36, "data");
  v.setUint32(40, data, true);
  for (let i = 0, at = 44; i < frames; i++)
    for (let c = 0; c < ch; c++, at += 4) v.setFloat32(at, channels[c]![i]!, true);
  return out;
}

const samplesOf = (us: number, sampleRate: number) => Math.round((us * sampleRate) / 1_000_000);

// Decodes the job's source window to stereo float at the sequence rate, padded or cut to length.
async function decodeWindow(job: StretchJob, tools: Tools, options: RenderOptions) {
  const raw = join(os.tmpdir(), `ummea-stretch-${crypto.randomUUID()}.f32`);
  try {
    await runFfmpeg(
      tools.ffmpeg,
      [
        "-ss",
        (job.sourceInUs / 1_000_000).toFixed(6),
        "-t",
        (job.sourceLenUs / 1_000_000).toFixed(6),
        "-i",
        job.path,
        "-vn",
        "-ac",
        "2",
        "-ar",
        String(job.sampleRate),
        "-f",
        "f32le",
        "-y",
        raw,
      ],
      { label: "stretch decode", log: options.log, signal: options.signal, stallMs: STALL_MS },
    );
    const bytes = readFileSync(raw);
    const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
    const n = samplesOf(job.sourceLenUs, job.sampleRate);
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let i = 0; i < n && 2 * i + 1 < pcm.length; i++) {
      left[i] = pcm[2 * i]!;
      right[i] = pcm[2 * i + 1]!;
    }
    return [left, right];
  } finally {
    rmSync(raw, { force: true });
  }
}

// Pitch-shifts and time-stretches each job into <cacheDir>/stretch/<key>.wav, keyed by the source
// file, window, params and engine; returns the prepared file per item, and advice notes.
export async function prepareStretch(
  jobs: readonly StretchJob[],
  tools: Tools,
  options: RenderOptions,
): Promise<{ stretched: Map<string, string>; notes: string[] }> {
  const stretched = new Map<string, string>();
  const notes: string[] = [];
  if (jobs.length === 0) return { stretched, notes };
  if (!options.cacheDir)
    throw new Error("render needs a cache folder (cacheDir) for pitch-shifted or stretched sound");
  const dir = join(options.cacheDir, "stretch");
  for (const job of jobs) {
    const started = performance.now();
    const stat = statSync(job.path);
    const { itemId, path, ...rest } = job;
    const key = new Bun.CryptoHasher("sha256")
      .update(
        JSON.stringify({ path, size: stat.size, mtimeMs: stat.mtimeMs, ...rest }) +
          STRETCH_ENGINE_SHA256,
      )
      .digest("hex");
    const file = join(dir, `${key}.wav`);
    const { pitchSemitones = 0, timeRatio = 1 } = job.params;
    const what = `stretch ${itemId} ${signed(pitchSemitones)} st x${timeRatio.toFixed(2)}`;
    const note = stretchNote(job.params);
    if (note) notes.push(`Item ${itemId}: ${note}.`);
    stretched.set(itemId, file);
    if (existsSync(file)) {
      options.log(`${what} reused`);
      continue;
    }
    const input = await decodeWindow(job, tools, options);
    const outSamples = samplesOf(job.outLenUs, job.sampleRate);
    // Exact played length: the ratio of the sample counts, not the rounded item setting.
    const ratio = input[0]!.length > 0 ? outSamples / input[0]!.length : 1;
    const output = await stretchAudio(input, job.sampleRate, { ...job.params, timeRatio: ratio });
    mkdirSync(dir, { recursive: true });
    const part = `${file}.${crypto.randomUUID()}.part`;
    writeFileSync(part, floatWav(output, job.sampleRate));
    try {
      renameSync(part, file);
    } catch (error) {
      rmSync(part, { force: true });
      if (!existsSync(file)) throw error;
    }
    options.log(`${what} done in ${ms(started)} ms`);
  }
  return { stretched, notes };
}

// Runs a loudnorm print_format=json pass and parses its result; null when silent or unparseable.
export async function measureLoudness(
  ffmpeg: string,
  args: string[],
  options: Omit<RunOptions, "logLevel" | "onStderr">,
): Promise<LoudnessMeasured | null> {
  let tail = "";
  await runFfmpeg(ffmpeg, args, {
    ...options,
    logLevel: "info",
    onStderr: (text) => (tail = (tail + text).slice(-MEASURE_TAIL)),
  });
  return parseLoudnorm(tail);
}

type Calibration = {
  measured: LoudnessMeasured | null;
  keyGainsDb: number[];
  notes: string[];
};

const signed = (db: number) => `${db >= 0 ? "+" : ""}${db.toFixed(1)}`;

// One measure pass: loudness, and with ducks the dip per duck from the tap file (null per duck
// when no speech plays over music; null overall when the tap could not be read).
async function measurePass(
  plan: RenderPlan,
  tools: Tools,
  options: RenderOptions,
  pass: number,
  keyGainsDb: number[],
  tapPath: string | undefined,
) {
  const args = plan.measureArgs({ keyGainsDb, ...(tapPath ? { tapPath } : {}) });
  if (!args) return null;
  const measured = await measureLoudness(tools.ffmpeg, args, {
    label: pass === 1 ? "loudness measure" : `loudness measure ${pass}`,
    log: options.log,
    signal: options.signal,
    belowNormal: true,
    stallMs: STALL_MS,
  });
  if (!tapPath) return { measured, windows: null };
  try {
    return { measured, windows: tapWindows(readFileSync(tapPath), plan.ducks.length) };
  } catch (error) {
    options.log(`ducking tap unreadable: ${(error as Error).message}; key gain stays`);
    return { measured, windows: null };
  }
}

// Up to 3 measure passes: each re-measures loudness and the achieved dip per duck, then steps the
// sidechain key gain toward the asked depth. Same input, same gains.
async function measure(
  plan: RenderPlan,
  tools: Tools,
  options: RenderOptions,
  style: ReadonlyStylePreset,
): Promise<Calibration> {
  const { log } = options;
  const ducks = plan.ducks;
  let gains = ducks.map(() => 0);
  const notes: string[] = [];
  let tapPath = ducks.length
    ? join(os.tmpdir(), `ummea-tap-${crypto.randomUUID()}.f32`)
    : undefined;
  let result: Awaited<ReturnType<typeof measurePass>> = null;
  let dips: (number | null)[] = [];
  let passes = 0;
  try {
    while (passes < MAX_MEASURE_PASSES) {
      passes++;
      try {
        result = await measurePass(plan, tools, options, passes, gains, tapPath);
      } catch (error) {
        // A broken tap graph must not cost the render: measure loudness alone, gains at 0.
        if (!tapPath || !(error instanceof FfmpegError) || error.failure !== "exit") throw error;
        log(`ducking tap failed: ${error.message}; key gain 0`);
        tapPath = undefined;
        gains = ducks.map(() => 0);
        result = await measurePass(plan, tools, options, passes, gains, undefined);
      }
      if (!result?.windows) {
        dips = [];
        break;
      }
      const windows = result.windows;
      dips = windows.map((w) => measureDucking(w));
      const next = gains.map((gain, i) => {
        const dip = dips[i];
        const asked = ducks[i]!.askedDb;
        if (dip === null || dip === undefined || Math.abs(dip - asked) <= DIP_TOLERANCE_DB)
          return gain;
        return nextKeyGain(dip, speechLevel(windows[i]!), gain, asked);
      });
      if (next.every((g, i) => g === gains[i]) || passes === MAX_MEASURE_PASSES) break;
      gains = next;
    }
  } finally {
    if (tapPath) rmSync(tapPath, { force: true });
  }
  const measured = result?.measured ?? null;
  log(
    measured
      ? `loudness measured I=${measured.inputI} LUFS TP=${measured.inputTp} dBTP`
      : "no loudnorm result; single-pass loudnorm",
  );
  if (measured) {
    const path = loudnessPath(measured, style.mix);
    log(
      `loudness pass 2: ${path === "loudnorm_linear" ? "loudnorm linear" : `fixed gain (${path})`}`,
    );
  }
  ducks.forEach((duck, i) => {
    const dip = dips[i];
    if (dip === undefined) return;
    if (dip === null) {
      log(`ducking ${duck.trackId} not measured: no speech over music`);
      notes.push("Ducking not measured: no speech over music.");
      return;
    }
    log(
      `ducking ${duck.trackId} dip ${dip.toFixed(1)} dB (asked ${duck.askedDb}) key gain ${signed(gains[i]!)} dB, ${passes} pass${passes === 1 ? "" : "es"}`,
    );
    if (duck.askedDb - dip > DIP_NOTE_DB)
      notes.push(`Music dips ${dip.toFixed(1)} dB under speech; asked ${duck.askedDb} dB.`);
  });
  return { measured, keyGainsDb: gains, notes };
}

const planFor = (
  project: Project,
  sequenceId: string,
  media: Map<string, MediaInfo>,
  encoder: Encoder,
  options: RenderOptions,
  grade: PlanGrade,
  style: ReadonlyStylePreset,
  stretched?: ReadonlyMap<string, string>,
) =>
  compileRenderPlan({
    project,
    sequenceId,
    media,
    quality: options.quality,
    encoder,
    outPath: options.outPath,
    loudness: style.mix,
    grade,
    ...(stretched ? { stretched } : {}),
  });

async function encodeOnce(
  plan: RenderPlan,
  { measured, keyGainsDb }: Calibration,
  tools: Tools,
  options: RenderOptions,
  style: ReadonlyStylePreset,
) {
  const threads = Math.max(1, Math.floor(os.availableParallelism() / 2));
  const g = plan.graphics;
  const blur =
    options.motionBlur ??
    (options.quality === "export" ? motionBlurFrom(style.motion) : NO_MOTION_BLUR);
  const source = g
    ? graphicsFrames(
        g.items,
        g.endFrame,
        plan.width,
        plan.height,
        options.signal,
        blur,
        style.type,
        style.layout,
        style.captionLook,
        style.colour.palette,
      )
    : null;
  await runFfmpeg(tools.ffmpeg, plan.args({ measured, threads, keyGainsDb }), {
    label: `render ${options.quality}`,
    log: options.log,
    signal: options.signal,
    belowNormal: true,
    stallMs: STALL_MS,
    ...(source ? { input: source.frames } : {}),
    ...(options.onSpawn ? { onSpawn: options.onSpawn } : {}),
  });
  return { plan, draws: source?.draws() ?? 0 };
}

export async function render(
  project: Project,
  sequenceId: string,
  options: RenderOptions,
): Promise<RenderResult> {
  const { log, quality } = options;
  await acquire(log, options.signal);
  const started = performance.now();
  try {
    registerFonts(log);
    const style = options.style ?? projectStyle(project);
    const grade = gradeLut(style.colour.grade, options.cacheDir, log);
    let encoder: Encoder = "libx264";
    let tools = await toolsFor(DEFAULT_BUILD, options.toolsDir);
    if (quality === "export") {
      const choice = await chooseEncoder({
        settings: encoderSettings(),
        toolsDir: options.toolsDir,
        log,
      });
      encoder = choice.encoder;
      tools = choice.tools;
    }
    const media = await probeAll(project, sequenceId, tools.ffprobe, options);
    // Measured outside the fallback: a failed audio pass says nothing about the video encoder.
    const draft = planFor(project, sequenceId, media, encoder, options, grade, style);
    const { stretched, notes } = await prepareStretch(draft.stretchJobs, tools, options);
    const plan = stretched.size
      ? planFor(project, sequenceId, media, encoder, options, grade, style, stretched)
      : draft;
    const calibration = await measure(plan, tools, options, style);
    let result;
    try {
      result = await encodeOnce(plan, calibration, tools, options, style);
    } catch (error) {
      if (!(error instanceof FfmpegError) || error.failure !== "exit" || encoder === "libx264")
        throw error;
      rmSync(options.outPath, { force: true });
      const fallback = await demoteEncoder(`${encoder} render failed: ${error.message}`);
      encoder = fallback.encoder;
      const fallbackPlan = planFor(
        project,
        sequenceId,
        media,
        encoder,
        options,
        grade,
        style,
        stretched,
      );
      result = await encodeOnce(fallbackPlan, calibration, fallback.tools, options, style);
    }
    const out = {
      ms: ms(started),
      width: result.plan.width,
      height: result.plan.height,
      encoder,
      graphicsDraws: result.draws,
      notes: [...notes, ...calibration.notes],
    };
    log(
      `render ${quality} done in ${out.ms} ms, ${out.width}x${out.height}, encoder ${encoder}, ${out.graphicsDraws} graphics draws`,
    );
    return out;
  } catch (error) {
    // FFmpeg -y creates the output at start; a failed or cancelled render leaves no partial file.
    rmSync(options.outPath, { force: true });
    log(`render ${quality} failed after ${ms(started)} ms: ${(error as Error).message}`);
    throw error;
  } finally {
    release();
  }
}
