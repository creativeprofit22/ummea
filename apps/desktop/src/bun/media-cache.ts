// Per-source analysis cache for the video tools in video-tools.ts: each part runs once per source
// digest and is stored under <cacheDir>/<digest>/. Parts fail independently; a failed part returns
// { error } and isn't cached.
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_BUILD,
  ONSET_DETECTOR_VERSION,
  PROBE_VERSION,
  SECTIONS_VERSION,
  TONE_ANALYZER_VERSION,
  type MediaInfo,
} from "@ummea/core";
import {
  analyseAudio,
  analyseVideo,
  contactSheet,
  type Loudness,
  type Motion,
  type Runner,
  type SceneCut,
  type Silence,
} from "./analyse";
import { analyseMusic, MUSIC_PIPELINE_VERSION, type MusicAnalysis } from "./audio-analysis";
import { BeatError, detectBeats, type Beats } from "./beats";
import { elapsed, probeMedia, runFfmpeg, type Log } from "./ffmpeg";
import {
  measureRange,
  measureReference,
  CUDA_FRAMES,
  REFERENCE_VERSION,
  referenceDecode,
  type Decode,
  type ElementBasis,
  type RangeReading,
  type ReferenceMeasure,
} from "./reference";
import { sourceHash } from "./source-hash" with { type: "macro" };
import { BEAT_RUNTIME, sha256File, type BeatRunner, type Tools } from "./toolchain";
import {
  TRANSCRIPT_VERSION,
  TranscriptError,
  extractFlac,
  transcribe,
  type Timing,
  type Transcript,
  type TranscriptErrorCode,
} from "./transcribe";

export type Part =
  | "transcript"
  | "silences"
  | "loudness"
  | "sceneCuts"
  | "motion"
  | "contactSheet"
  | "music"
  | "beats";
type PartErrorCode =
  | TranscriptErrorCode
  | "analysis_failed"
  | "no_audio"
  | "no_video"
  | "duration_unknown";
export type PartError = { error: PartErrorCode; message?: string };
export type MediaAnalysis = {
  digest: string;
  durationS: number | null;
  size: { width: number; height: number } | null;
  // Frames per second; missing without a picture.
  fps?: number;
  // As in MediaInfo.video.assumeBt709.
  assumeBt709?: true;
  transcript?: Transcript | PartError;
  silences?: Silence[] | PartError;
  loudness?: Loudness | PartError;
  sceneCuts?: SceneCut[] | PartError;
  motion?: Motion | PartError;
  contactSheet?: { path: string } | PartError;
  music?: MusicAnalysis | PartError;
  beats?: Beats | PartError;
};

export type AnalyseOptions = {
  parts: Part[];
  tools: Tools;
  cacheDir: string;
  getKey: () => Promise<string | null>;
  fetch?: typeof globalThis.fetch;
  run?: Runner;
  probe?: (path: string) => Promise<MediaInfo>;
  // Resolved only when beats are asked for and not cached, so other parts never fetch the model.
  beatRunner?: () => Promise<BeatRunner>;
  // Test seam: argv replacing the beat runner executable.
  beatLaunch?: string[];
  timing?: Partial<Timing>;
  signal?: AbortSignal;
  log?: Log;
};

const digests = new Map<string, Promise<string>>();

// Streaming SHA-256 of the file, memoised by path + size + mtime so big sources hash once.
export function sourceDigest(path: string): Promise<string> {
  const { size, mtimeMs } = statSync(path);
  const key = `${path}|${size}|${mtimeMs}`;
  let digest = digests.get(key);
  if (!digest) {
    digest = sha256File(path);
    digest.catch(() => digests.delete(key));
    digests.set(key, digest);
  }
  return digest;
}

function writeJson(file: string, value: unknown) {
  writeFileSync(`${file}.part`, JSON.stringify(value));
  renameSync(`${file}.part`, file);
}

const readJson = async <T>(file: string): Promise<T | null> =>
  existsSync(file) ? ((await Bun.file(file).json()) as T) : null;

// Concurrent callers for the same digest and pass share one run. Each caller waits on its own
// signal; the run itself is cancelled only once every waiting caller has aborted.
type Shared = {
  promise: Promise<unknown>;
  controller: AbortController;
  waiters: number;
  logs: Set<Log>;
};
const inflight = new Map<string, Shared>();
type Work<T> = (signal: AbortSignal, log: Log) => Promise<T>;
type Caller = { signal?: AbortSignal; log?: Log };

// A caller left a shared run; neutral so the probe or any part can raise it.
export class AnalysisCancelled extends Error {
  constructor() {
    super("Analysis was cancelled");
    this.name = "AnalysisCancelled";
  }
}

function once<T>(key: string, work: Work<T>, caller: Caller = {}): Promise<T> {
  const { signal, log } = caller;
  if (signal?.aborted) return Promise.reject(new AnalysisCancelled());
  let shared = inflight.get(key);
  if (!shared) {
    const entry: Shared = {
      promise: Promise.resolve(),
      controller: new AbortController(),
      waiters: 0,
      logs: new Set(),
    };
    const fanOut: Log = (line) => entry.logs.forEach((l) => l(line));
    const drop = () => inflight.get(key) === entry && inflight.delete(key);
    entry.promise = work(entry.controller.signal, fanOut);
    entry.promise.then(drop, drop);
    inflight.set(key, entry);
    shared = entry;
  }
  const entry = shared;
  entry.waiters++;
  if (log) entry.logs.add(log);
  return new Promise<T>((resolve, reject) => {
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      signal?.removeEventListener("abort", onAbort);
      if (log) entry.logs.delete(log);
      entry.waiters--;
    };
    const onAbort = () => {
      leave();
      if (entry.waiters === 0) {
        if (inflight.get(key) === entry) inflight.delete(key);
        entry.controller.abort();
      }
      reject(new AnalysisCancelled());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    entry.promise.then(
      (value) => (leave(), resolve(value as T)),
      (error) => (leave(), reject(error)),
    );
  });
}

async function cached<T>(file: string, key: string, work: Work<T>, caller: Caller): Promise<T> {
  const hit = await readJson<T>(file);
  if (hit !== null) return hit;
  return once(
    key,
    async (signal, log) => {
      const value = await work(signal, log);
      writeJson(file, value);
      return value;
    },
    caller,
  );
}

function toPartError(error: unknown): PartError {
  if (error instanceof TranscriptError) return { error: error.code };
  if (error instanceof AnalysisCancelled) return { error: "cancelled" };
  if (error instanceof BeatError && error.code === "cancelled") return { error: "cancelled" };
  return { error: "analysis_failed", message: (error as Error).message };
}

// Everything that decides a cached part's output. Versions live beside the code they describe, and
// FFmpeg-made parts carry the FFmpeg build, so a change there re-runs analysis without editing this file.
export const CACHE_INPUTS = {
  ffmpeg: DEFAULT_BUILD,
  probe: PROBE_VERSION,
  transcript: TRANSCRIPT_VERSION,
  // Hashes of the code itself: hand-bumped versions here kept missing filter, parser and maths changes.
  analyse: sourceHash("analyse.ts"),
  // Gradual and look-alike cuts come from the reference maths (filters in reference-decode.ts), so they also name the scene-cut cache.
  gradual: sourceHash(
    "reference-decode.ts",
    "reference-cuts.ts",
    "reference-motion.ts",
    "reference-colour.ts",
  ),
  music: `${TONE_ANALYZER_VERSION}-${ONSET_DETECTOR_VERSION}-${SECTIONS_VERSION}-${MUSIC_PIPELINE_VERSION}`,
  // Device stays out of the key: CPU and CUDA give the same beats (supa's parity runs).
  beats: `${BEAT_RUNTIME.version}-${BEAT_RUNTIME.exe.sha256.slice(0, 8)}`,
  reference: REFERENCE_VERSION,
  cudaFrames: CUDA_FRAMES,
};

export function cacheFiles(v: typeof CACHE_INPUTS) {
  const ff = `ffmpeg-${v.ffmpeg}`;
  // The probe decides how a source's colours are read, so parts made of its pixels carry its version.
  const px = `p${v.probe}-${ff}`;
  return {
    probe: `probe-v${v.probe}-${ff}.json`,
    // The FLAC sent is lossless, so the FFmpeg build can't change a transcript; keeping it out avoids a paid re-run.
    transcript: `transcript-v${v.transcript}.json`,
    audio: `audio-${v.analyse}-${ff}.json`,
    video: `video-${v.analyse}-${v.gradual}-${px}.json`,
    contactSheet: `contact-sheet-${v.analyse}-${px}.jpg`,
    music: `music-${v.music}-${ff}.json`,
    beats: `beats-${v.beats}-${ff}.json`,
    reference: `reference-v${v.reference}-${px}.json`,
    // GPU-decoded results are kept apart so cpu and cuda measurements are never mixed.
    referenceCuda: `reference-v${v.reference}-cuda-${v.cudaFrames}-${px}.json`,
    // Elements decode on the CPU on every path, so one file serves both.
    referenceElements: `reference-elements-v${v.reference}-${px}.json`,
  } as const;
}

export const CACHE_FILES = cacheFiles(CACHE_INPUTS);

// Frames reach filters upright (FFmpeg autorotates), so a quarter turn swaps the sides.
export function uprightSize({ width, height, rotation }: NonNullable<MediaInfo["video"]>) {
  const turned = rotation === 90 || rotation === 270;
  return turned ? { width: height, height: width } : { width, height };
}

function probeSummary(info: MediaInfo) {
  const durationS = info.durationUs === null ? null : info.durationUs / 1e6;
  const hasAudio = info.audio.length > 0;
  const hasVideo = info.video !== null;
  const size = info.video && uprightSize(info.video);
  // Timed parts need a known length; guessing one would cache squashed timings for good.
  const timedAudio = hasAudio && durationS !== null;
  const timedVideo = hasVideo && durationS !== null;
  const assumeBt709 = info.video?.assumeBt709;
  const fps = info.video && info.video.rate.numerator / info.video.rate.denominator;
  return { durationS, size, fps, assumeBt709, hasAudio, hasVideo, timedAudio, timedVideo };
}

// Everything a part needs, built once after the probe.
type PartContext = ReturnType<typeof probeSummary> & {
  path: string;
  dir: string;
  digest: string;
  tools: Tools;
  run: Runner;
  caller: Caller;
  options: AnalyseOptions;
  want: Set<Part>;
  noAudio: PartErrorCode;
  noVideo: PartErrorCode;
  result: MediaAnalysis;
  outcomes: string[];
};

function knownS(ctx: PartContext) {
  if (ctx.durationS === null) throw new Error("duration_unknown");
  return ctx.durationS;
}

async function runPart<T>(
  ctx: PartContext,
  name: string,
  needs: boolean,
  missing: PartErrorCode,
  work: () => Promise<T>,
) {
  if (!needs) return { error: missing } satisfies PartError;
  try {
    return await work();
  } catch (error) {
    const failure = toPartError(error);
    ctx.outcomes.push(`${name} failed: ${failure.error}`);
    return failure;
  }
}

// One JSON-cached pass; the cache file and the shared-run key both come from `file`.
function cachedPart<T>(
  ctx: PartContext,
  spec: {
    name: string;
    file: "transcript" | "audio" | "video" | "music" | "beats";
    needs: boolean;
    missing: PartErrorCode;
    work: Work<T>;
  },
) {
  const file = join(ctx.dir, CACHE_FILES[spec.file]);
  return runPart(ctx, spec.name, spec.needs, spec.missing, () =>
    cached(file, `${ctx.digest}|${spec.file}`, spec.work, ctx.caller),
  );
}

function transcriptPart(ctx: PartContext) {
  const { tools, path, dir, run, options } = ctx;
  return cachedPart(ctx, {
    name: "transcript",
    file: "transcript",
    needs: ctx.timedAudio,
    missing: ctx.noAudio,
    work: async (signal, log) => {
      // Missing or unreadable key fails before the FLAC extraction is paid for.
      const key = await options.getKey();
      if (!key) throw new TranscriptError("assemblyai_key_missing");
      const audio = await extractFlac(tools.ffmpeg, path, dir, { run, signal, log });
      return transcribe({
        audio,
        durationMs: Math.max(1, Math.round(knownS(ctx) * 1000)),
        key,
        fetch: options.fetch,
        timing: options.timing,
        signal,
        log,
      });
    },
  }).then((v) => void (ctx.result.transcript = v));
}

function audioPart(ctx: PartContext) {
  const { tools, path, run, want, result } = ctx;
  return cachedPart(ctx, {
    name: "audio",
    file: "audio",
    needs: ctx.hasAudio,
    missing: "no_audio",
    work: (signal, log) => analyseAudio(tools.ffmpeg, path, { run, signal, log }),
  }).then((v) => {
    const failed = "error" in v;
    if (want.has("silences")) result.silences = failed ? v : v.silences;
    if (want.has("loudness")) result.loudness = failed ? v : v.loudness;
  });
}

function videoPart(ctx: PartContext) {
  const { tools, path, dir, run, durationS, assumeBt709, want, result } = ctx;
  return cachedPart(ctx, {
    name: "sceneCuts",
    file: "video",
    needs: ctx.hasVideo,
    missing: "no_video",
    work: (signal, log) =>
      analyseVideo(tools.ffmpeg, path, {
        durationS,
        assumeBt709,
        tmpDir: dir,
        run,
        signal,
        log,
      }),
  }).then((v) => {
    const failed = "error" in v;
    if (want.has("sceneCuts")) result.sceneCuts = failed ? v : v.sceneCuts;
    if (want.has("motion"))
      result.motion = failed ? v : (v.motion ?? { error: "duration_unknown" });
  });
}

function musicPart(ctx: PartContext) {
  const { tools, path, dir, run } = ctx;
  return cachedPart(ctx, {
    name: "music",
    file: "music",
    needs: ctx.hasAudio,
    missing: "no_audio",
    work: (signal, log) => analyseMusic(tools.ffmpeg, path, { tmpDir: dir, run, signal, log }),
  }).then((v) => void (ctx.result.music = v));
}

function beatsPart(ctx: PartContext) {
  const { tools, path, dir, run, options } = ctx;
  return cachedPart(ctx, {
    name: "beats",
    file: "beats",
    needs: ctx.hasAudio,
    missing: "no_audio",
    work: async (signal, log) => {
      if (!options.beatRunner) throw new Error("no beat runner configured");
      return detectBeats(await options.beatRunner(), tools.ffmpeg, path, {
        tmpDir: dir,
        run,
        signal,
        log,
        ...(options.beatLaunch ? { launch: options.beatLaunch } : {}),
      });
    },
  }).then((v) => void (ctx.result.beats = v));
}

// The sheet is an image, not JSON, so it skips cachedPart.
function contactSheetPart(ctx: PartContext) {
  const { tools, path, dir, digest, run } = ctx;
  return runPart(ctx, "contactSheet", ctx.timedVideo, ctx.noVideo, async () => {
    const sheet = join(dir, CACHE_FILES.contactSheet);
    if (!existsSync(sheet))
      await once(
        `${digest}|sheet`,
        async (signal, log) => {
          const part = join(dir, "contact-sheet.part.jpg");
          await contactSheet(tools.ffmpeg, path, part, {
            run,
            signal,
            log,
            durationS: knownS(ctx),
            assumeBt709: ctx.assumeBt709,
          });
          renameSync(part, sheet);
        },
        ctx.caller,
      );
    return { path: sheet };
  }).then((v) => void (ctx.result.contactSheet = v));
}

// Start order is log order; a builder runs when any of its parts is wanted.
const PARTS: { parts: Part[]; start: (ctx: PartContext) => Promise<void> }[] = [
  { parts: ["transcript"], start: transcriptPart },
  { parts: ["silences", "loudness"], start: audioPart },
  { parts: ["sceneCuts", "motion"], start: videoPart },
  { parts: ["music"], start: musicPart },
  { parts: ["beats"], start: beatsPart },
  { parts: ["contactSheet"], start: contactSheetPart },
];

// The source's cache folder and its probe, cached there.
async function probed(
  path: string,
  options: Pick<ReferenceOptions, "tools" | "cacheDir" | "probe" | "signal" | "log">,
) {
  const digest = await sourceDigest(path);
  const dir = join(options.cacheDir, digest);
  mkdirSync(dir, { recursive: true });
  const caller = { signal: options.signal, log: options.log };
  const info = await cached(
    join(dir, CACHE_FILES.probe),
    `${digest}|probe`,
    (signal, log) =>
      options.probe
        ? options.probe(path)
        : probeMedia(options.tools.ffprobe, path, { signal, log }),
    caller,
  );
  return { digest, dir, caller, info };
}

export async function analyseMedia(path: string, options: AnalyseOptions): Promise<MediaAnalysis> {
  const started = performance.now();
  const { tools, log } = options;
  const want = new Set(options.parts);
  const { digest, dir, caller, info } = await probed(path, options);
  const summary = probeSummary(info);
  const ctx: PartContext = {
    ...summary,
    path,
    dir,
    digest,
    tools,
    run: options.run ?? runFfmpeg,
    caller,
    options,
    want,
    noAudio: summary.hasAudio ? "duration_unknown" : "no_audio",
    noVideo: summary.hasVideo ? "duration_unknown" : "no_video",
    result: {
      digest,
      durationS: summary.durationS,
      size: summary.size,
      ...(summary.fps && { fps: summary.fps }),
      ...(summary.assumeBt709 && { assumeBt709: summary.assumeBt709 }),
    },
    outcomes: [],
  };

  await Promise.all(PARTS.filter((p) => p.parts.some((n) => want.has(n))).map((p) => p.start(ctx)));
  const failures = ctx.outcomes.length ? `; ${ctx.outcomes.join("; ")}` : "";
  log?.(
    `analyse ${digest.slice(0, 12)} [${options.parts.join(",")}] done in ${elapsed(started)} ms${failures}`,
  );
  return ctx.result;
}

export type ReferenceOptions = {
  tools: Tools;
  cacheDir: string;
  run?: Runner;
  probe?: (path: string) => Promise<MediaInfo>;
  signal?: AbortSignal;
  log?: Log;
  // Decode path to try first; defaults to referenceDecode().
  decode?: Decode;
  // Also list each shot's flat-colour elements (LOOK-17) and camera moves (LOOK-18).
  elements?: boolean;
};

const referenceFile = (decode: Decode) =>
  decode === "cuda" ? CACHE_FILES.referenceCuda : CACHE_FILES.reference;

// Read only with elements, so kept in their file: the main file may come from a read without them.
type ElementField = "elements" | "camera" | "elementBasis" | "surface" | "timing" | "fastEdges";

type ReferenceRead = { measure: ReferenceMeasure; decode: Decode };

function referenceSource(info: MediaInfo) {
  const { durationS, hasVideo, size, assumeBt709 } = probeSummary(info);
  if (!hasVideo || !info.video) throw new Error("no_video");
  if (durationS === null) throw new Error("duration_unknown");
  const { rate } = info.video;
  return { durationS, size, assumeBt709, sourceRate: rate.numerator / rate.denominator };
}

// A cuda run that fell back is saved under the cpu name: the file always names the path that ran.
// cudaFailed is in memory only, so a later launch tries cuda first and must reuse that cpu file.
async function cachedReference(dir: string, first: Decode): Promise<ReferenceRead | null> {
  const order: Decode[] = first === "cuda" ? ["cuda", "cpu"] : ["cpu"];
  for (const decode of order) {
    const measure = await readJson<ReferenceMeasure>(join(dir, referenceFile(decode)));
    if (measure) return { measure, decode };
  }
  return null;
}

function saveReference(dir: string, { measure, decode }: ReferenceRead) {
  const { elements, camera, elementBasis, surface, timing, fastEdges, ...main } = measure;
  writeJson(join(dir, referenceFile(decode)), main);
  if (!elements) return;
  writeJson(join(dir, CACHE_FILES.referenceElements), {
    elements,
    elementBasis,
    camera,
    surface,
    timing,
    fastEdges,
  } satisfies Record<ElementField, unknown>);
}

function measureAndSave(
  path: string,
  { digest, dir, caller }: Pick<Awaited<ReturnType<typeof probed>>, "digest" | "dir" | "caller">,
  { size, ...source }: ReturnType<typeof referenceSource>,
  decode: Decode,
  options: ReferenceOptions,
): Promise<ReferenceRead> {
  return once(
    `${digest}|reference${options.elements ? "|elements" : ""}`,
    async (signal, log) => {
      const result = await measureReference(options.tools.ffmpeg, path, {
        ...source,
        tmpDir: dir,
        run: options.run,
        signal,
        log,
        decode,
        ...(options.elements && size && { elements: size }),
      });
      saveReference(dir, result);
      return result;
    },
    caller,
  );
}

// Reference-video measurements (reference.ts), cached per source digest beside the other parts.
export async function readReference(
  path: string,
  options: ReferenceOptions,
): Promise<ReferenceMeasure> {
  const started = performance.now();
  const entry = await probed(path, options);
  const { digest, dir, info } = entry;
  const source = referenceSource(info);
  const first = options.decode ?? referenceDecode();
  const elementsHit = options.elements
    ? await readJson<Pick<ReferenceMeasure, ElementField>>(join(dir, CACHE_FILES.referenceElements))
    : null;
  // Asked for elements and none cached: measure again with them, whatever the main file holds.
  const mustMeasure = options.elements && !elementsHit;
  const hit = mustMeasure ? null : await cachedReference(dir, first);
  const { measure, decode } = hit ?? (await measureAndSave(path, entry, source, first, options));
  options.log?.(
    `reference ${digest.slice(0, 12)} done in ${elapsed(started)} ms ` +
      `(${measure.shotsS.length} shots, energy ${measure.energy.level}, ${decode})`,
  );
  return elementsHit && !measure.elements ? { ...measure, ...elementsHit } : measure;
}

// The shapes of a stretch of the reference, read again closely (measureRange). Not cached.
export async function readReferenceRange(
  path: string,
  range: { startS: number; endS: number },
  basis: ElementBasis,
  options: Omit<ReferenceOptions, "decode" | "elements">,
): Promise<RangeReading> {
  const started = performance.now();
  const { digest, dir, info } = await probed(path, options);
  if (!info.video) throw new Error("no_video");
  const { rate, assumeBt709 } = info.video;
  const reading = await measureRange(options.tools.ffmpeg, path, basis, range, {
    sourceRate: rate.numerator / rate.denominator,
    assumeBt709,
    tmpDir: dir,
    run: options.run,
    signal: options.signal,
    log: options.log,
  });
  options.log?.(
    `reference range ${digest.slice(0, 12)} ${range.startS}-${range.endS} s at ${reading.rate} fps done in ${elapsed(started)} ms`,
  );
  return reading;
}
