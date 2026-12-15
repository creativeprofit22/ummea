// Per-source analysis cache for the video tools in video-tools.ts: each part runs once per source
// digest and is stored under <cacheDir>/<digest>/. Parts fail independently; a failed part returns
// { error } and isn't cached.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  ONSET_DETECTOR_VERSION,
  SECTIONS_VERSION,
  TONE_ANALYZER_VERSION,
  type MediaInfo,
} from "@ummea/core";
import {
  analyseAudio,
  analyseVideo,
  contactSheet,
  sceneStills,
  type Loudness,
  type Runner,
  type SceneCut,
  type Silence,
  type Still,
} from "./analyse";
import { analyseMusic, type MusicAnalysis } from "./audio-analysis";
import { BeatError, detectBeats, type Beats } from "./beats";
import { elapsed, probeMedia, runFfmpeg, type Log } from "./ffmpeg";
import { BEAT_RUNTIME, sha256File, type BeatRunner, type Tools } from "./toolchain";
import {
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
  | "contactSheet"
  | "stills"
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
  transcript?: Transcript | PartError;
  silences?: Silence[] | PartError;
  loudness?: Loudness | PartError;
  sceneCuts?: SceneCut[] | PartError;
  contactSheet?: { path: string } | PartError;
  stills?: Still[] | PartError;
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

// Bump a part's version when its filter, threshold, model or parser changes, so old results stop being read.
export const CACHE_FILES = {
  probe: "probe-v2.json",
  transcript: "transcript-v1.json",
  audio: "audio-v1.json",
  video: "video-v1.json",
  contactSheet: "contact-sheet-v1.jpg",
  stills: "stills-v2.json",
  // Named from the detector versions, so bumping one re-runs the analysis.
  music: `music-${TONE_ANALYZER_VERSION}-${ONSET_DETECTOR_VERSION}-${SECTIONS_VERSION}.json`,
  // Device stays out of the key: CPU and CUDA give the same beats (supa's parity runs).
  beats: `beats-${BEAT_RUNTIME.version}.json`,
} as const;

function probeSummary(info: MediaInfo) {
  const durationS = info.durationUs === null ? null : info.durationUs / 1e6;
  const hasAudio = info.audio.length > 0;
  const hasVideo = info.video !== null;
  // Frames reach filters upright (FFmpeg autorotates), so a quarter turn swaps the sides.
  const turned = info.video?.rotation === 90 || info.video?.rotation === 270;
  const size = info.video && {
    width: turned ? info.video.height : info.video.width,
    height: turned ? info.video.width : info.video.height,
  };
  // Timed parts need a known length; guessing one would cache squashed timings for good.
  const timedAudio = hasAudio && durationS !== null;
  const timedVideo = hasVideo && durationS !== null;
  return { durationS, size, hasAudio, hasVideo, timedAudio, timedVideo };
}

export async function analyseMedia(path: string, options: AnalyseOptions): Promise<MediaAnalysis> {
  const started = performance.now();
  const { tools, cacheDir, signal, log } = options;
  const run = options.run ?? runFfmpeg;
  const want = new Set(options.parts);
  const digest = await sourceDigest(path);
  const dir = join(cacheDir, digest);
  mkdirSync(dir, { recursive: true });
  const short = digest.slice(0, 12);

  const caller = { signal, log };
  const info = await cached(
    join(dir, CACHE_FILES.probe),
    `${digest}|probe`,
    (signal, log) =>
      options.probe ? options.probe(path) : probeMedia(tools.ffprobe, path, { signal, log }),
    caller,
  );
  const { durationS, size, hasAudio, hasVideo, timedAudio, timedVideo } = probeSummary(info);
  const noAudio: PartErrorCode = hasAudio ? "duration_unknown" : "no_audio";
  const noVideo: PartErrorCode = hasVideo ? "duration_unknown" : "no_video";
  const knownS = () => {
    if (durationS === null) throw new Error("duration_unknown");
    return durationS;
  };
  const result: MediaAnalysis = { digest, durationS, size };
  const outcomes: string[] = [];

  const part = async <T>(
    name: string,
    needs: boolean,
    missing: PartErrorCode,
    work: () => Promise<T>,
  ) => {
    if (!needs) return { error: missing } satisfies PartError;
    try {
      return await work();
    } catch (error) {
      const failure = toPartError(error);
      outcomes.push(`${name} failed: ${failure.error}`);
      return failure;
    }
  };

  // One entry per JSON-cached pass; the cache file and the shared-run key both come from `file`.
  const cachedPart = <T>(spec: {
    parts: Part[];
    name: string;
    file: "transcript" | "audio" | "video" | "music" | "beats";
    needs: boolean;
    missing: PartErrorCode;
    work: Work<T>;
    assign: (value: T | PartError) => void;
  }) => ({
    parts: spec.parts,
    start: () =>
      part(spec.name, spec.needs, spec.missing, () =>
        cached(join(dir, CACHE_FILES[spec.file]), `${digest}|${spec.file}`, spec.work, caller),
      ).then(spec.assign),
  });

  const table = [
    cachedPart({
      parts: ["transcript"],
      name: "transcript",
      file: "transcript",
      needs: timedAudio,
      missing: noAudio,
      work: async (signal, log) => {
        // Missing or unreadable key fails before the FLAC extraction is paid for.
        const key = await options.getKey();
        if (!key) throw new TranscriptError("assemblyai_key_missing");
        const audio = await extractFlac(tools.ffmpeg, path, dir, { run, signal, log });
        return transcribe({
          audio,
          durationMs: Math.max(1, Math.round(knownS() * 1000)),
          key,
          fetch: options.fetch,
          timing: options.timing,
          signal,
          log,
        });
      },
      assign: (v) => void (result.transcript = v),
    }),
    cachedPart({
      parts: ["silences", "loudness"],
      name: "audio",
      file: "audio",
      needs: hasAudio,
      missing: "no_audio",
      work: (signal, log) => analyseAudio(tools.ffmpeg, path, { run, signal, log }),
      assign: (v) => {
        const failed = "error" in v;
        if (want.has("silences")) result.silences = failed ? v : v.silences;
        if (want.has("loudness")) result.loudness = failed ? v : v.loudness;
      },
    }),
    cachedPart({
      parts: ["sceneCuts"],
      name: "sceneCuts",
      file: "video",
      needs: hasVideo,
      missing: "no_video",
      work: (signal, log) => analyseVideo(tools.ffmpeg, path, { run, signal, log }),
      assign: (v) => void (result.sceneCuts = "error" in v ? v : v.sceneCuts),
    }),
    cachedPart({
      parts: ["music"],
      name: "music",
      file: "music",
      needs: hasAudio,
      missing: "no_audio",
      work: (signal, log) => analyseMusic(tools.ffmpeg, path, { tmpDir: dir, run, signal, log }),
      assign: (v) => void (result.music = v),
    }),
    cachedPart({
      parts: ["beats"],
      name: "beats",
      file: "beats",
      needs: hasAudio,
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
      assign: (v) => void (result.beats = v),
    }),
  ];

  // The sheet and stills manage files beside their cache entry, so they stay hand-written.
  const sheetPart = async () => {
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
            durationS: knownS(),
          });
          renameSync(part, sheet);
        },
        caller,
      );
    return { path: sheet };
  };

  const stillsPart = async () => {
    const stillsDir = join(dir, "stills");
    const saved = await cached(
      join(dir, CACHE_FILES.stills),
      `${digest}|stills`,
      async (signal, log) => {
        const work = mkdtempSync(join(dir, "stills-part-"));
        try {
          const stills = await sceneStills(tools.ffmpeg, path, work, {
            run,
            signal,
            log,
            durationS: knownS(),
          });
          rmSync(stillsDir, { recursive: true, force: true });
          renameSync(work, stillsDir);
          return stills.map((s) => ({ file: basename(s.path), t: s.t }));
        } finally {
          rmSync(work, { recursive: true, force: true });
        }
      },
      caller,
    );
    return saved.map((s) => ({ path: join(stillsDir, s.file), t: s.t }));
  };

  const jobs: Promise<void>[] = [];
  for (const entry of table) if (entry.parts.some((p) => want.has(p))) jobs.push(entry.start());
  if (want.has("contactSheet"))
    jobs.push(
      part("contactSheet", timedVideo, noVideo, sheetPart).then(
        (v) => void (result.contactSheet = v),
      ),
    );
  if (want.has("stills"))
    jobs.push(
      part("stills", timedVideo, noVideo, stillsPart).then((v) => void (result.stills = v)),
    );

  await Promise.all(jobs);
  const failures = outcomes.length ? `; ${outcomes.join("; ")}` : "";
  log?.(`analyse ${short} [${options.parts.join(",")}] done in ${elapsed(started)} ms${failures}`);
  return result;
}
