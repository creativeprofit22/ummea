import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_BUILD, type MediaInfo } from "@ummea/core";
import type { Runner } from "./analyse";
import { MUSIC_PIPELINE_VERSION } from "./audio-analysis";
import { FfmpegError } from "./ffmpeg";
import {
  AnalysisCancelled,
  analyseMedia,
  CACHE_FILES,
  CACHE_INPUTS,
  cacheFiles,
  readReference,
  sourceDigest,
  type AnalyseOptions,
  type Part,
} from "./media-cache";
import { REFERENCE_VERSION, resetReferenceDecode } from "./reference";
import { cutFiles } from "./reference-cuts";
import { TranscriptError } from "./transcribe";

const KEY = "fake-key-77e1c0d2";
const fixture = (dir: string, name: string) =>
  Bun.file(join(import.meta.dir, "fixtures", dir, name)).text();
const ALL: Part[] = ["transcript", "silences", "loudness", "sceneCuts", "contactSheet", "music"];
const info: MediaInfo = {
  durationUs: 5_000_000,
  video: {
    width: 320,
    height: 180,
    rate: { numerator: 25, denominator: 1 },
  },
  audio: [{ index: 0 }],
};

let dir: string;
let source: string;
const runs: string[] = [];
let fetches = 0;

// The every-frame pictures and times a real decode leaves beside its frames; none, so no look-alike cuts.
const noCutFrames = (frames: string) => {
  const files = cutFiles(frames);
  writeFileSync(files.grey, "");
  writeFileSync(files.times, "");
};

// Plays recorded stderr and writes the files each pass would produce.
const run: Runner = async (_exe, args, options) => {
  runs.push(options.label);
  const out = args.at(-1)!;
  const emit = (text: string) => options.onStderr?.(text);
  if (options.label === "analyse audio") emit(await fixture("ffmpeg", "audio-pass.txt"));
  else if (options.label === "analyse video") {
    emit(await fixture("ffmpeg", "video-pass.txt"));
    // No frames: the gradual-cut finder sees nothing, so only the recorded scdet cuts come back.
    if (out !== "-") {
      writeFileSync(out, "");
      noCutFrames(out);
    }
  } else if (options.label === "contact sheet" || options.label === "extract flac")
    writeFileSync(out, "jpg-or-flac");
  else if (options.label === "analyse music") {
    // Two raw f32 outputs; silence reads as no tone, no onsets and no sections.
    for (const file of args.filter((a) => a.endsWith(".f32")))
      writeFileSync(file, new Uint8Array(new Float32Array(44_100).buffer));
  }
};

const api = async (url: string | URL | Request, init?: RequestInit) => {
  fetches++;
  const path = new URL(String(url)).pathname;
  const file =
    init?.method === "DELETE"
      ? "deleted"
      : path === "/v2/upload"
        ? "upload"
        : path === "/v2/transcript"
          ? "submitted"
          : "completed";
  return new Response(await fixture("assemblyai", `${file}.json`));
};

const options = (extra: Partial<AnalyseOptions> = {}): AnalyseOptions => ({
  parts: ALL,
  tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  cacheDir: join(dir, "cache"),
  getKey: async () => KEY,
  fetch: api as typeof globalThis.fetch,
  run,
  probe: async () => info,
  timing: { pollMs: 1, backoffBaseMs: 1 },
  ...extra,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ummea-cache-"));
  source = join(dir, "clip.mp4");
  writeFileSync(source, `source bytes ${Math.random()}`);
  runs.length = 0;
  fetches = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("each part runs once per source; the second call reads the cache", async () => {
  const lines: string[] = [];
  const first = await analyseMedia(source, options({ log: (l) => lines.push(l) }));
  expect(runs.sort()).toEqual([
    "analyse audio",
    "analyse music",
    "analyse video",
    "contact sheet",
    "extract flac",
  ]);
  expect(fetches).toBe(4); // upload, submit, one poll, delete
  expect(first.durationS).toBe(5);
  expect(first.transcript).toMatchObject({ languageCode: "en" });
  expect(first.silences).toEqual([{ startS: 2, endS: 3 }]);
  expect(first.loudness).toMatchObject({ integratedLufs: -21.9 });
  expect(first.sceneCuts).toHaveLength(2);
  expect(existsSync((first.contactSheet as { path: string }).path)).toBe(true);
  expect(first.music).toEqual({ tone: null, chords: [], onsetsUs: [], sectionsUs: [] });
  expect(lines.at(-1)).toMatch(/^analyse [0-9a-f]{12} \[transcript,.*\] done in \d+ ms$/);

  runs.length = 0;
  fetches = 0;
  const second = await analyseMedia(
    source,
    options({ probe: async () => Promise.reject(new Error("probed again")) }),
  );
  expect(runs).toEqual([]);
  expect(fetches).toBe(0);
  expect(second).toEqual(first);
});

test("cuts and movement come from one video pass, read back from the cache", async () => {
  const both = await analyseMedia(source, options({ parts: ["sceneCuts", "motion"] }));
  expect(runs).toEqual(["analyse video"]);
  expect(both.sceneCuts).toHaveLength(2);
  expect(both.motion).toEqual({ rate: 4, steps: [] });
  const again = await analyseMedia(source, options({ parts: ["motion"] }));
  expect(runs).toEqual(["analyse video"]);
  expect(again.motion).toEqual(both.motion);
  expect(again.sceneCuts).toBeUndefined();
});

test("concurrent calls share one run per part", async () => {
  await Promise.all([analyseMedia(source, options()), analyseMedia(source, options())]);
  expect(runs.filter((r) => r === "analyse audio")).toHaveLength(1);
  expect(runs.filter((r) => r === "extract flac")).toHaveLength(1);
});

test("no key: transcript fails loudly, other parts still return, failure isn't cached", async () => {
  let asked = 0;
  const lines: string[] = [];
  const getKey = async () => (asked++, null);
  const out = await analyseMedia(source, options({ getKey, log: (l) => lines.push(l) }));
  expect(out.transcript).toEqual({ error: "assemblyai_key_missing" });
  expect(out.silences).toEqual([{ startS: 2, endS: 3 }]);
  expect(out.sceneCuts).toHaveLength(2);
  expect(fetches).toBe(0);
  expect(runs).not.toContain("extract flac");
  expect(lines.at(-1)).toContain("transcript failed: assemblyai_key_missing");
  await analyseMedia(source, options({ getKey, parts: ["transcript"] }));
  expect(asked).toBe(2);
});

test("unreadable key: transcript reports the read failure, not a missing key", async () => {
  const getKey = async () =>
    Promise.reject(new Error('secret "assemblyai_api_key" could not be read'));
  const out = await analyseMedia(source, options({ getKey, parts: ["transcript"] }));
  expect(out.transcript).toEqual({
    error: "analysis_failed",
    message: 'secret "assemblyai_api_key" could not be read',
  });
  expect(fetches).toBe(0);
  expect(runs).not.toContain("extract flac");
});

test("missing streams are named per part", async () => {
  const silent = { ...info, audio: [] };
  const out = await analyseMedia(
    source,
    options({ parts: [...ALL, "beats"], probe: async () => silent }),
  );
  expect(out.transcript).toEqual({ error: "no_audio" });
  expect(out.loudness).toEqual({ error: "no_audio" });
  expect(out.music).toEqual({ error: "no_audio" });
  expect(out.beats).toEqual({ error: "no_audio" });
  expect(out.sceneCuts).toHaveLength(2);
});

test("unknown length: timed parts fail without running or caching, untimed parts still run", async () => {
  const unknown = { ...info, durationUs: null };
  const out = await analyseMedia(source, options({ probe: async () => unknown }));
  expect(out.transcript).toEqual({ error: "duration_unknown" });
  expect(out.contactSheet).toEqual({ error: "duration_unknown" });
  const timed = await analyseMedia(
    source,
    options({ probe: async () => unknown, parts: ["motion"] }),
  );
  expect(timed.motion).toEqual({ error: "duration_unknown" });
  expect(out.sceneCuts).toHaveLength(2);
  expect(fetches).toBe(0);
  expect(runs).not.toContain("extract flac");
  expect(runs).not.toContain("contact sheet");
  const cache = join(dir, "cache", out.digest);
  for (const file of [CACHE_FILES.transcript, CACHE_FILES.contactSheet])
    expect(existsSync(join(cache, file))).toBe(false);
});

test("source digest is the file's SHA-256 and changes with the file", async () => {
  const bytes = await Bun.file(source).bytes();
  expect(await sourceDigest(source)).toBe(
    new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
  );
  writeFileSync(source, "different and longer content");
  expect(await sourceDigest(source)).toBe(
    new Bun.CryptoHasher("sha256").update("different and longer content").digest("hex"),
  );
});

// Holds the upload until released, so two callers are both waiting on one shared run.
function gatedUpload() {
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const atUpload = new Promise<void>((r) => (reached = r));
  let uploads = 0;
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (new URL(String(url)).pathname === "/v2/upload") {
      uploads++;
      reached();
      await gate;
    }
    return api(url, init);
  }) as typeof globalThis.fetch;
  return { fetch, release, atUpload, uploads: () => uploads };
}

for (const aborted of ["first", "second"] as const)
  test(`${aborted} of two concurrent callers aborts: only it is cancelled, the run is shared`, async () => {
    const gated = gatedUpload();
    const abort = new AbortController();
    const linesA: string[] = [];
    const linesB: string[] = [];
    const withSignal = (lines: string[], signal?: AbortSignal) =>
      options({ parts: ["transcript"], fetch: gated.fetch, signal, log: (l) => lines.push(l) });
    const a = analyseMedia(
      source,
      withSignal(linesA, aborted === "first" ? abort.signal : undefined),
    );
    const b = analyseMedia(
      source,
      withSignal(linesB, aborted === "second" ? abort.signal : undefined),
    );
    await gated.atUpload;
    await Bun.sleep(20); // let the other caller join the shared run
    abort.abort();
    const [cancelled, kept] = aborted === "first" ? [a, b] : [b, a];
    expect((await cancelled).transcript).toEqual({ error: "cancelled" });
    gated.release();
    expect((await kept).transcript).toMatchObject({ languageCode: "en" });
    expect(gated.uploads()).toBe(1);
    // The caller still waiting gets the shared run's lines, even if it didn't start the run.
    const keptLines = aborted === "first" ? linesB : linesA;
    expect(keptLines.some((l) => l.startsWith("assemblyai transcript"))).toBe(true);
    expect(runs.filter((r) => r === "extract flac")).toHaveLength(1);
  });

test("the shared run is cancelled once every waiting caller aborts", async () => {
  const gated = gatedUpload();
  const abort = new AbortController();
  const opts = options({ parts: ["transcript"], fetch: gated.fetch, signal: abort.signal });
  const both = Promise.all([analyseMedia(source, opts), analyseMedia(source, opts)]);
  await gated.atUpload;
  abort.abort();
  gated.release();
  for (const out of await both) expect(out.transcript).toEqual({ error: "cancelled" });
  const again = await analyseMedia(source, options({ parts: ["transcript"] }));
  expect(again.transcript).toMatchObject({ languageCode: "en" });
});

test("size is the upright frame, so a quarter-turned clip swaps width and height", async () => {
  const turned: MediaInfo = { ...info, video: { ...info.video!, rotation: 90 } };
  const out = await analyseMedia(source, options({ parts: [], probe: async () => turned }));
  expect(out.size).toEqual({ width: 180, height: 320 });
});

test("each part is cached under its versioned file name", async () => {
  const out = await analyseMedia(source, options());
  const cache = join(dir, "cache", out.digest);
  for (const part of ["probe", "transcript", "audio", "video", "contactSheet", "music"] as const)
    expect(existsSync(join(cache, CACHE_FILES[part]))).toBe(true);
  for (const file of ["transcript.json", "audio.json", "video.json", "probe-v2.json"])
    expect(existsSync(join(cache, file))).toBe(false);
});

// Regression: cuts read before the look-alike finder must not be served again.
test("scene cuts and references cached before the look-alike cut finder are read again", () => {
  const old = cacheFiles({ ...CACHE_INPUTS, gradual: "0000000000", reference: 19 });
  expect(REFERENCE_VERSION).toBeGreaterThan(19);
  for (const part of ["video", "reference", "referenceCuda", "referenceElements"] as const)
    expect(CACHE_FILES[part]).not.toBe(old[part]);
});

// Regression: ranged reads gained speed curves in a reference-*.ts file, so older references are measured again.
test("references cached before the speed curves are read again", () => {
  const old = cacheFiles({ ...CACHE_INPUTS, reference: 20 });
  expect(REFERENCE_VERSION).toBeGreaterThan(20);
  for (const part of ["reference", "referenceCuda", "referenceElements"] as const)
    expect(CACHE_FILES[part]).not.toBe(old[part]);
  expect(CACHE_FILES.video).toBe(old.video);
});

test("aborting during the probe throws a neutral cancellation, not a transcript error", async () => {
  const abort = new AbortController();
  let reached!: () => void;
  const atProbe = new Promise<void>((r) => (reached = r));
  const probe = () => (reached(), new Promise<MediaInfo>(() => {}));
  const out = analyseMedia(source, options({ parts: ["sceneCuts"], probe, signal: abort.signal }));
  await atProbe;
  abort.abort();
  const error = await out.catch((e: Error) => e);
  expect(error).toBeInstanceOf(AnalysisCancelled);
  expect(error).not.toBeInstanceOf(TranscriptError);
  expect((error as Error).message).not.toMatch(/transcri/i);
});

test("beats run once through the runner, then read from beats-rs-1.1.0-8cb481e8.json", async () => {
  const beatRun: Runner = async (exe, args, opts) => {
    await run(exe, args, opts);
    if (opts.label === "beats audio") writeFileSync(args.at(-1)!, "ok");
  };
  let resolved = 0;
  const beatOptions = options({
    parts: ["beats"],
    run: beatRun,
    beatRunner: async () => (resolved++, { exe: "unused", models: "m", cuda: null }),
    beatLaunch: [process.execPath, join(import.meta.dir, "fake-beat-runner.ts")],
  });
  const first = await analyseMedia(source, beatOptions);
  expect(first.beats).toEqual({
    beats: [0.5, 1, 1.5, 2, 2.5],
    downbeats: [0.5, 2.5],
    tempoBpm: 120,
    device: "cpu",
  });
  expect(existsSync(join(dir, "cache", first.digest, CACHE_FILES.beats))).toBe(true);
  runs.length = 0;
  const second = await analyseMedia(source, beatOptions);
  expect(second.beats).toEqual(first.beats);
  expect(runs).toEqual([]);
  expect(resolved).toBe(1);
});

// Regression: five fixes were stale results served after a parser, pipeline, runner or FFmpeg change
// because a hand-kept cache name missed it. Every input must re-key exactly the parts it feeds.
test("changing any analysis input renames exactly the cache files it feeds", () => {
  const all = Object.keys(CACHE_FILES);
  const feeds: Record<keyof typeof CACHE_INPUTS, string[]> = {
    ffmpeg: all.filter((part) => part !== "transcript"),
    probe: ["probe", "video", "contactSheet", "reference", "referenceCuda", "referenceElements"],
    transcript: ["transcript"],
    analyse: ["audio", "video", "contactSheet"],
    gradual: ["video"],
    music: ["music"],
    beats: ["beats"],
    reference: ["reference", "referenceCuda", "referenceElements"],
    cudaFrames: ["referenceCuda"],
  };
  expect(Object.keys(feeds).sort()).toEqual(Object.keys(CACHE_INPUTS).sort());
  for (const [input, parts] of Object.entries(feeds)) {
    const bumped = {
      ...CACHE_INPUTS,
      [input]: `${String(CACHE_INPUTS[input as keyof typeof CACHE_INPUTS])}x`,
    };
    const renamed = Object.entries(cacheFiles(bumped))
      .filter(([part, file]) => file !== CACHE_FILES[part as keyof typeof CACHE_FILES])
      .map(([part]) => part);
    expect(renamed.sort(), input).toEqual([...parts].sort());
  }
  expect(new Set(Object.values(CACHE_FILES)).size).toBe(all.length);
  expect(CACHE_FILES.music).toContain(MUSIC_PIPELINE_VERSION);
  expect(CACHE_FILES.music).toContain(DEFAULT_BUILD);
});

// Regression: four analyse.ts fixes were stale cached analysis because a hand-bumped version missed a
// filter, parser or gradual-cut change. Cache names now hash the source, so any edit re-keys them.
test("analysis cache names follow the analyse.ts and reference maths source", () => {
  const hash = (...files: string[]) => {
    const h = createHash("sha256");
    for (const f of files)
      h.update(readFileSync(join(import.meta.dir, f), "utf8").replaceAll("\r\n", "\n"));
    return h.digest("hex").slice(0, 10);
  };
  expect(CACHE_INPUTS.analyse).toBe(hash("analyse.ts"));
  expect(CACHE_INPUTS.gradual).toBe(
    hash("reference-decode.ts", "reference-cuts.ts", "reference-motion.ts", "reference-colour.ts"),
  );
  for (const part of ["audio", "video", "contactSheet"] as const)
    expect(CACHE_FILES[part]).toContain(CACHE_INPUTS.analyse);
  expect(CACHE_FILES.video).toContain(CACHE_INPUTS.gradual);
  // A hand-kept version beside the hash would be the old drift again.
  expect(readFileSync(join(import.meta.dir, "analyse.ts"), "utf8")).not.toMatch(/_VERSION\b/);
});

test("readReference measures once per source; the second call reads the cache", async () => {
  // One 64x64 grey frame and one cut at 2 s, as the reference pass would leave them.
  const reference: Runner = async (_exe, args, options) => {
    runs.push(options.label);
    writeFileSync(args.at(-1)!, new Uint8Array(64 * 64 * 3).fill(128));
    noCutFrames(args.at(-1)!);
    options.onStderr?.("[Parsed_metadata_4 @ 0] frame:0 pts:50 pts_time:2\n");
  };
  const lines: string[] = [];
  const opts = {
    tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
    cacheDir: join(dir, "cache"),
    run: reference,
    probe: async () => info,
    log: (l: string) => lines.push(l),
  };
  const first = await readReference(source, opts);
  expect(runs).toEqual(["reference"]);
  expect(first.shotsS).toEqual([2, 3]);
  expect(first.swatches).toHaveLength(1);
  expect(lines.at(-1)).toMatch(
    /^reference [0-9a-f]{12} done in \d+ ms \(2 shots, energy calm, (cpu|cuda)\)$/,
  );

  runs.length = 0;
  const second = await readReference(source, {
    ...opts,
    probe: async () => Promise.reject(new Error("probed again")),
  });
  expect(second).toEqual(first);
  expect(runs).toEqual([]);
});

test("readReference refuses a source without video or a known duration, before measuring", async () => {
  const opts = { tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" }, run };
  const read = (name: string, probe: MediaInfo) =>
    readReference(source, { ...opts, cacheDir: join(dir, name), probe: async () => probe });
  const audioOnly = { ...info, video: null };
  const endless = { ...info, durationUs: null };
  await expect(read("cache-audio", audioOnly)).rejects.toThrow("no_video");
  await expect(read("cache-endless", endless)).rejects.toThrow("duration_unknown");
  expect(runs).toEqual([]);
});

test("readReference takes the cuda file first when both are cached, and only cpu's when asked for cpu", async () => {
  const lines: string[] = [];
  const opts = {
    tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
    cacheDir: join(dir, "cache"),
    run: (async (_exe, args) => {
      runs.push(args.includes("-hwaccel") ? "cuda" : "cpu");
      writeFileSync(args.at(-1)!, new Uint8Array(64 * 64 * 3).fill(128));
      noCutFrames(args.at(-1)!);
    }) satisfies Runner,
    probe: async () => info,
    log: (l: string) => lines.push(l),
  };
  await readReference(source, { ...opts, decode: "cuda" });
  // A cuda file alone never answers a cpu read.
  await readReference(source, { ...opts, decode: "cpu" });
  expect(runs).toEqual(["cuda", "cpu"]);

  runs.length = 0;
  for (const decode of ["cuda", "cpu"] as const) {
    await readReference(source, { ...opts, decode });
    expect(lines.at(-1)).toEndWith(`, ${decode})`);
  }
  expect(runs).toEqual([]);
});

test("a cuda reference run that falls back is cached and logged as cpu", async () => {
  const reference: Runner = async (_exe, args) => {
    runs.push(args.includes("-hwaccel") ? "cuda" : "cpu");
    if (args.includes("-hwaccel"))
      throw new FfmpegError("failed", "ffmpeg reference failed (exit 1): no CUDA", "", "exit");
    writeFileSync(args.at(-1)!, new Uint8Array(64 * 64 * 3).fill(128));
    noCutFrames(args.at(-1)!);
  };
  const lines: string[] = [];
  const opts = {
    tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
    cacheDir: join(dir, "cache"),
    run: reference,
    probe: async () => info,
    log: (l: string) => lines.push(l),
    decode: "cuda" as const,
  };
  let first;
  try {
    first = await readReference(source, opts);
  } finally {
    resetReferenceDecode();
  }
  expect(runs).toEqual(["cuda", "cpu"]);
  const cache = join(dir, "cache", await sourceDigest(source));
  expect(existsSync(join(cache, CACHE_FILES.reference))).toBe(true);
  expect(existsSync(join(cache, CACHE_FILES.referenceCuda))).toBe(false);
  expect(lines.filter((l) => l.includes("retrying on cpu"))).toHaveLength(1);
  expect(lines.at(-1)).toMatch(/, cpu\)$/);

  // A new launch tries cuda again; the saved cpu result must be reused, not re-measured.
  runs.length = 0;
  const again = await readReference(source, opts);
  expect(runs).toEqual([]);
  expect(again).toEqual(first);
  expect(lines.at(-1)).toMatch(/, cpu\)$/);
});

test("readReference with elements measures them once, caches them apart and leaves the default without", async () => {
  // Grey frames: the 64x64 measure frame, or three 480x270 element frames for a 320x180 source.
  const reference: Runner = async (_exe, args, options) => {
    runs.push(options.label);
    const elements = options.label === "reference elements";
    if (elements) {
      // The vidstab result path sits escaped inside the filter; forward slashes need no escapes once removed.
      const result = args
        .join(" ")
        .match(/result=(.*?):fileformat/)![1]!
        .replace(/\\/g, "");
      writeFileSync(result, "VID.STAB 1\nFrame 1 (List 0 [])\nFrame 2 (List 0 [])\n");
    }
    writeFileSync(
      args.at(-1)!,
      new Uint8Array(elements ? 3 * 480 * 270 * 3 : 64 * 64 * 3).fill(128),
    );
    noCutFrames(args.at(-1)!);
  };
  const opts = {
    tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
    cacheDir: join(dir, "cache-elements"),
    run: reference,
    probe: async () => info,
    decode: "cpu" as const,
  };
  const withElements = await readReference(source, { ...opts, elements: true });
  expect(runs.sort()).toEqual(["reference", "reference elements"]);
  expect(withElements.elements).toEqual([]);
  expect(withElements.camera).toEqual([]);
  const cache = join(dir, "cache-elements", await sourceDigest(source));
  expect(CACHE_FILES.referenceElements).toContain(`-v${REFERENCE_VERSION}-`);
  expect(existsSync(join(cache, CACHE_FILES.referenceElements))).toBe(true);
  expect(readFileSync(join(cache, CACHE_FILES.reference), "utf8")).not.toContain("elements");
  expect(readFileSync(join(cache, CACHE_FILES.reference), "utf8")).not.toContain("camera");
  expect(JSON.parse(readFileSync(join(cache, CACHE_FILES.referenceElements), "utf8"))).toEqual({
    elements: [],
    camera: [],
    // What a draft is measured with, so both sides are tracked alike.
    elementBasis: withElements.elementBasis,
    surface: {},
    timing: {},
    fastEdges: { verdict: "unclear", moves: 0 },
  });
  expect(withElements.elementBasis).toMatchObject({ width: 480, height: 270, cutsS: [] });

  runs.length = 0;
  expect(await readReference(source, { ...opts, elements: true })).toEqual(withElements);
  const plain = await readReference(source, opts);
  expect(plain).not.toHaveProperty("elements");
  expect(plain).not.toHaveProperty("camera");
  expect(plain).not.toHaveProperty("elementBasis");
  for (const field of ["surface", "timing", "fastEdges"]) expect(plain).not.toHaveProperty(field);
  expect(runs).toEqual([]);

  // A plain cuda read, then an elements read that falls back to cpu: the next launch reads the older cuda
  // file, which knows nothing about shapes, and must still give all that was read with them.
  let gpuWorks = true;
  const cuda = {
    ...opts,
    cacheDir: join(dir, "cache-elements-cuda"),
    decode: "cuda" as const,
    run: (async (exe, args, options) => {
      if (args.includes("-hwaccel") && !gpuWorks)
        throw new FfmpegError("failed", "ffmpeg reference failed (exit 1): no CUDA", "", "exit");
      return reference(exe, args, options);
    }) satisfies Runner,
  };
  await readReference(source, cuda);
  gpuWorks = false;
  let read;
  try {
    read = await readReference(source, { ...cuda, elements: true });
  } finally {
    resetReferenceDecode();
  }
  expect(read.fastEdges).toEqual({ verdict: "unclear", moves: 0 });
  runs.length = 0;
  expect(await readReference(source, { ...cuda, elements: true })).toEqual(read);
  expect(runs).toEqual([]);
});
