// FFmpeg media analysis for inspect_media (docs/research/agent.md "Media understanding"):
// silences + loudness in one audio pass, scene cuts in one low-size video pass, and frames.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inputPath } from "@ummea/core";
import { runFfmpeg, type Log, type RunOptions } from "./ffmpeg";

export type Runner = (exe: string, args: string[], options: RunOptions) => Promise<void>;
export type PassOptions = { run?: Runner; signal?: AbortSignal; log?: Log };

export type Silence = { startS: number; endS: number };
export type Loudness = {
  integratedLufs: number | null;
  lraLu: number | null;
  truePeakDbfs: number | null;
  // Short-term (3 s window) loudness each second; null while too quiet to measure.
  shortTerm: { t: number; lufs: number | null }[];
};
export type SceneCut = { t: number; score: number; kind: "hard" | "soft" };
export type Still = { path: string; t: number };

export const HARD_CUT_SCORE = 10;
// Changing this: bump CACHE_FILES.video in media-cache.ts.
const SOFT_CUT_SCORE = 6;
const SILENT_LUFS = -70;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const lines = (text: string) => text.split(/\r?\n/);
const num = (text: string | undefined) => {
  const n = Number(text);
  return text !== undefined && Number.isFinite(n) ? n : null;
};

export function parseSilences(stderr: string, durationS?: number): Silence[] {
  const out: Silence[] = [];
  let start: number | null = null;
  for (const line of lines(stderr)) {
    const s = line.match(/silence_start: (-?[\d.]+)/);
    if (s) start = Math.max(0, Number(s[1]));
    const e = line.match(/silence_end: (-?[\d.]+)/);
    if (e && start !== null) {
      out.push({ startS: round3(start), endS: round3(Number(e[1])) });
      start = null;
    }
  }
  if (start !== null && durationS !== undefined && durationS > start)
    out.push({ startS: round3(start), endS: round3(durationS) });
  return out;
}

const FRAME_LINE = /\[Parsed_ebur128[^\]]*\] t: ([\d.]+).*?\sS:\s*(-?[\d.]+)/;

// The 100 ms frame log is large; keep only the frame lines nearest each whole second.
export function keepLine(line: string): boolean {
  const m = line.match(/\[Parsed_ebur128[^\]]*\] t: ([\d.]+)/);
  if (!m) return true;
  const t = Number(m[1]);
  return Math.abs(t - Math.round(t)) < 0.05;
}

export function parseLoudness(stderr: string): Loudness {
  const all = lines(stderr);
  const shortTerm: Loudness["shortTerm"] = [];
  const seen = new Set<number>();
  for (const line of all) {
    const m = line.match(FRAME_LINE);
    if (!m) continue;
    const t = Number(m[1]);
    const second = Math.round(t);
    if (second < 1 || Math.abs(t - second) >= 0.05 || seen.has(second)) continue;
    seen.add(second);
    const s = Number(m[2]);
    shortTerm.push({ t: second, lufs: s <= SILENT_LUFS ? null : s });
  }
  const at = all.findIndex((l) => /\[Parsed_ebur128[^\]]*\] Summary:/.test(l));
  if (at < 0) throw new Error("ebur128 summary missing from FFmpeg output");
  const summary = all.slice(at);
  const field = (pattern: RegExp) => {
    for (const l of summary) {
      const m = l.match(pattern);
      if (m) return num(m[1]);
    }
    return null;
  };
  const integrated = field(/^\s+I:\s+(-?[\d.]+) LUFS/);
  if (integrated === null)
    throw new Error("ebur128 integrated loudness missing from FFmpeg output");
  return {
    integratedLufs: integrated !== null && integrated <= SILENT_LUFS ? null : integrated,
    lraLu: field(/^\s+LRA:\s+(-?[\d.]+) LU/),
    truePeakDbfs: field(/^\s+Peak:\s+(-?[\d.inf]+) dBFS/),
    shortTerm,
  };
}

export function parseSceneCuts(stderr: string): SceneCut[] {
  const out: SceneCut[] = [];
  for (const line of lines(stderr)) {
    const m = line.match(/lavfi\.scd\.score: ([\d.]+), lavfi\.scd\.time: ([\d.]+)/);
    if (!m) continue;
    const score = Number(m[1]);
    out.push({ t: round3(Number(m[2])), score, kind: score >= HARD_CUT_SCORE ? "hard" : "soft" });
  }
  return out;
}

// Streams stderr line by line through keepLine, so long sources never hold the full frame log.
function stderrSink() {
  let pending = "";
  const kept: string[] = [];
  return {
    onStderr(text: string) {
      const parts = (pending + text).split(/\r?\n/);
      pending = parts.pop() ?? "";
      for (const line of parts) if (keepLine(line)) kept.push(line);
    },
    text: () => [...kept, pending].join("\n"),
  };
}

export async function analyseAudio(
  ffmpeg: string,
  source: string,
  options: PassOptions & { durationS?: number } = {},
): Promise<{ silences: Silence[]; loudness: Loudness }> {
  const { run = runFfmpeg, signal, log } = options;
  const sink = stderrSink();
  // Changing this or its parsers: bump CACHE_FILES.audio in media-cache.ts.
  const filter = "silencedetect=noise=-35dB:d=0.4,ebur128=peak=true:framelog=info";
  await run(
    ffmpeg,
    ["-i", inputPath(source), "-map", "0:a:0", "-vn", "-af", filter, "-f", "null", "-"],
    {
      label: "analyse audio",
      logLevel: "info",
      onStderr: sink.onStderr,
      signal,
      log,
    },
  );
  const text = sink.text();
  return { silences: parseSilences(text, options.durationS), loudness: parseLoudness(text) };
}

export async function analyseVideo(
  ffmpeg: string,
  source: string,
  options: PassOptions = {},
): Promise<{ sceneCuts: SceneCut[] }> {
  const { run = runFfmpeg, signal, log } = options;
  const sink = stderrSink();
  const filter = `scale=320:-2,scdet=threshold=${SOFT_CUT_SCORE}`;
  await run(
    ffmpeg,
    ["-i", inputPath(source), "-map", "0:v:0", "-an", "-vf", filter, "-f", "null", "-"],
    {
      label: "analyse video",
      logLevel: "info",
      onStderr: sink.onStderr,
      signal,
      log,
    },
  );
  return { sceneCuts: parseSceneCuts(sink.text()) };
}

// Changing this or the sheet filter: bump CACHE_FILES.contactSheet in media-cache.ts.
export const SHEET_GRID = { cols: 4, rows: 4 } as const;

// One JPEG grid of evenly spaced frames, long edge at most 1568 px.
export async function contactSheet(
  ffmpeg: string,
  source: string,
  out: string,
  options: PassOptions & { durationS: number; cols?: number; rows?: number },
): Promise<void> {
  const {
    run = runFfmpeg,
    signal,
    log,
    durationS,
    cols = SHEET_GRID.cols,
    rows = SHEET_GRID.rows,
  } = options;
  const rate = ((cols * rows) / Math.max(durationS, 0.04)).toFixed(6);
  const cell = `${Math.floor(1568 / cols)}:${Math.floor(1568 / rows)}`;
  const filter = `fps=${rate},scale=${cell}:force_original_aspect_ratio=decrease,tile=${cols}x${rows}`;
  await run(
    ffmpeg,
    [
      "-i",
      inputPath(source),
      "-map",
      "0:v:0",
      "-an",
      "-vf",
      filter,
      "-frames:v",
      "1",
      "-q:v",
      "4",
      "-y",
      out,
    ],
    { label: "contact sheet", signal, log },
  );
}

export type Region = { x: number; y: number; width: number; height: number };

// One JPEG at tS seconds, optionally cropped to a region in the file's own pixels, then fitted in a
// maxEdge box (a small region is enlarged, which is the point of zooming in).
export async function grabFrame(
  ffmpeg: string,
  source: string,
  tS: number,
  out: string,
  options: PassOptions & { region?: Region; maxEdge: number },
): Promise<void> {
  const { run = runFfmpeg, signal, log, region, maxEdge } = options;
  const r = region && {
    x: Math.round(region.x),
    y: Math.round(region.y),
    w: Math.max(2, Math.round(region.width)),
    h: Math.max(2, Math.round(region.height)),
  };
  const crop = r ? `crop=${r.w}:${r.h}:${r.x}:${r.y},` : "";
  const filter = `${crop}scale=${maxEdge}:${maxEdge}:force_original_aspect_ratio=decrease`;
  await run(
    ffmpeg,
    [
      "-ss",
      Math.max(0, tS).toFixed(3),
      "-i",
      inputPath(source),
      "-map",
      "0:v:0",
      "-an",
      "-vf",
      filter,
      "-frames:v",
      "1",
      "-q:v",
      "4",
      "-y",
      out,
    ],
    { label: "grab frame", signal, log },
  );
}

export function parseShowinfoTimes(stderr: string): number[] {
  const out: number[] = [];
  for (const line of lines(stderr)) {
    const m = line.match(/\[Parsed_showinfo[^\]]*\] n:\s*\d+ .*?pts_time:\s*(-?[\d.]+)/);
    if (m) out.push(round3(Number(m[1])));
  }
  return out;
}

// Indexes to keep: drop stills closer than minGapS to the last kept one, then thin evenly to max.
export function pickStills(times: number[], max: number, minGapS: number): number[] {
  const spaced: number[] = [];
  for (let i = 0; i < times.length; i++) {
    const last = spaced.at(-1);
    if (last === undefined || times[i]! - times[last]! >= minGapS) spaced.push(i);
  }
  if (spaced.length <= max) return spaced;
  return Array.from({ length: max }, (_, k) => spaced[Math.floor((k * spaced.length) / max)]!);
}

// Scene-aware stills at 768 px: every scene change plus a density floor, near-duplicates dropped.
export async function sceneStills(
  ffmpeg: string,
  source: string,
  outDir: string,
  options: PassOptions & { durationS: number; max?: number; threshold?: number },
): Promise<Still[]> {
  // Changing these defaults: bump CACHE_FILES.stills in media-cache.ts.
  const { run = runFfmpeg, signal, log, durationS, max = 12, threshold = 0.3 } = options;
  const floor = Math.max(durationS / max, 0.5).toFixed(3);
  const select = `select='gt(scene\\,${threshold})+isnan(prev_selected_t)+gte(t-prev_selected_t\\,${floor})'`;
  const filter = `${select},showinfo,scale=768:768:force_original_aspect_ratio=decrease`;
  let stderr = "";
  const pattern = join(outDir, "still-%03d.jpg");
  await run(
    ffmpeg,
    [
      "-i",
      inputPath(source),
      "-map",
      "0:v:0",
      "-an",
      "-vf",
      filter,
      "-fps_mode",
      "vfr",
      "-q:v",
      "4",
      "-y",
      pattern,
    ],
    { label: "scene stills", logLevel: "info", onStderr: (t) => (stderr += t), signal, log },
  );
  const times = parseShowinfoTimes(stderr);
  const files = readdirSync(outDir)
    .filter((f) => /^still-\d{3}\.jpg$/.test(f))
    .sort();
  if (files.length !== times.length)
    throw new Error(`scene stills: ${files.length} files but ${times.length} showinfo times`);
  const keep = new Set(pickStills(times, max, Math.max(durationS / (max * 4), 0.25)));
  const stills: Still[] = [];
  files.forEach((file, i) => {
    const path = join(outDir, file);
    if (keep.has(i)) stills.push({ path, t: times[i]! });
    else rmSync(path, { force: true });
  });
  return stills;
}
