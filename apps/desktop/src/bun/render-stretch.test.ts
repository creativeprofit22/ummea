import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_BUILD,
  type Project,
  STRETCH_ENGINE_SHA256,
  STRETCH_RECIPE_VERSION,
  type StretchJob,
} from "@ummea/core";
import * as ffmpeg from "./ffmpeg";
import { render } from "./render";
import { prepareStretch, stretchKey } from "./render-stretch";
import { resolveTools, type Tools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
const { runFfmpeg } = ffmpeg;
let tools: Tools;
let dir: string;
let tone: string;
const base = { quality: "draft" as const, outPath: "", toolsDir, log: () => {} };
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });

const project = (frames: number, extra: Record<string, unknown>): Project => ({
  id: id(99),
  name: "P",
  assets: [{ id: id(1), name: "tone", path: tone, media: "audio" }],
  sequences: [
    {
      id: id(10),
      name: "S",
      rate: { numerator: 30, denominator: 1 },
      width: 160,
      height: 90,
      audioSampleRate: 48_000,
      tracks: [
        {
          id: id(21),
          kind: "audio",
          items: [
            {
              id: id(31),
              kind: "audio",
              range: { in: t(0), out: t(frames) },
              source: { kind: "asset", assetId: id(1) },
              sourceIn: t(0),
              gainMilliDecibels: 0,
              ...extra,
            },
          ],
        },
      ],
    },
  ],
  activeSequenceId: id(10),
});

beforeAll(async () => {
  tools = await resolveTools(DEFAULT_BUILD, toolsDir);
  dir = mkdtempSync(join(tmpdir(), "ummea-stretch-"));
  tone = join(dir, "tone.wav");
  await runFfmpeg(
    tools.ffmpeg,
    [
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000:duration=1",
      "-ac",
      "2",
      "-y",
      tone,
    ],
    { label: "fixture tone" },
  );
}, 300_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Renders into its own cache and returns the stretched WAV it prepared, plus the log.
async function renderStretch(name: string, frames: number, extra: Record<string, unknown>) {
  const cacheDir = join(dir, `cache-${name}`);
  const lines: string[] = [];
  const outPath = join(dir, `${name}.mp4`);
  await render(project(frames, extra), id(10), {
    quality: "draft",
    outPath,
    toolsDir,
    cacheDir,
    log: (l) => lines.push(l),
  });
  const [wav] = readdirSync(join(cacheDir, "stretch"));
  return { wav: readFileSync(join(cacheDir, "stretch", wav!)), lines, outPath };
}

const samples = (wav: Buffer) => (wav.length - 44) / 8;

// RMS of the rendered sound between two times, decoded as mono float.
async function rms(path: string, from: number, to: number) {
  const raw = join(dir, `rms-${crypto.randomUUID()}.f32`);
  await runFfmpeg(
    tools.ffmpeg,
    [
      "-ss",
      String(from),
      "-t",
      String(to - from),
      "-i",
      path,
      "-vn",
      "-ac",
      "1",
      "-f",
      "f32le",
      "-y",
      raw,
    ],
    { label: "rms" },
  );
  const bytes = readFileSync(raw);
  const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  return Math.sqrt(pcm.reduce((s, v) => s + v * v, 0) / Math.max(1, pcm.length));
}

const job = (name: string, outLenUs: number, params: StretchJob["params"]): StretchJob => ({
  itemId: name,
  path: tone,
  sourceInUs: 0,
  sourceLenUs: 1_000_000,
  outLenUs,
  sampleRate: 48_000,
  params,
});

// The render's stretch step alone, into its own cache: the prepared WAV's bytes.
async function prepare(name: string, j: StretchJob) {
  const cacheDir = join(dir, `cache-${name}`);
  const { stretched } = await prepareStretch([j], tools, { ...base, cacheDir });
  return readFileSync(stretched.get(j.itemId)!);
}

test("a 2x stretch with +3 st fills twice the item's length", async () => {
  const a = await renderStretch("a", 60, { timeRatio: 2, pitchSemitones: 3 });
  expect(Math.abs(samples(a.wav) - 96_000)).toBeLessThanOrEqual(48_000 / 30);
  expect(a.lines.some((l) => /^stretch \S+ \+3\.0 st x2\.00 done in \d+ ms$/.test(l))).toBe(true);
  // The 1 s source is still sounding late in the 2 s item.
  expect(await rms(a.outPath, 1.6, 1.9)).toBeGreaterThan(0.05);
}, 30_000);

test("two stretch runs give the same bytes, and pitch alone keeps the length", async () => {
  const params = { timeRatio: 2, pitchSemitones: 3 };
  const [one, two, pitch] = await Promise.all([
    prepare("one", job("x", 2_000_000, params)),
    prepare("two", job("x", 2_000_000, params)),
    prepare("pitch", job("p", 1_000_000, { pitchSemitones: -5 })),
  ]);
  expect(one.equals(two)).toBe(true);
  expect(samples(pitch)).toBe(48_000);
}, 30_000);

test("stretched sound is decoded by the default build when the encoder uses another", async () => {
  const other = join(dir, "older", "ffmpeg.exe");
  const choose = spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({
    encoder: "libx264",
    build: "7.1",
    tools: { ...tools, ffmpeg: other },
    results: [],
  });
  const ran = new Map<string, string>();
  const run = spyOn(ffmpeg, "runFfmpeg").mockImplementation((path, args, options) => {
    ran.set(options.label, path);
    return runFfmpeg(path === other ? tools.ffmpeg : path, args, options);
  });
  try {
    await render(project(60, { timeRatio: 2 }), id(10), {
      ...base,
      quality: "export",
      outPath: join(dir, "older.mp4"),
      cacheDir: join(dir, "cache-older"),
    });
    expect(ran.get("stretch decode")).toBe(tools.ffmpeg);
    expect(ran.get("render export")).toBe(other);
  } finally {
    run.mockRestore();
    choose.mockRestore();
  }
}, 30_000);

test("the stretch cache key covers the engine, stretch recipe and FFmpeg build", () => {
  const job: StretchJob = {
    itemId: "a",
    path: "x.wav",
    sourceInUs: 0,
    sourceLenUs: 1_000_000,
    outLenUs: 2_000_000,
    sampleRate: 48_000,
    params: { pitchSemitones: 3, timeRatio: 2 },
  };
  const stat = { size: 10, mtimeMs: 1 };
  const key = stretchKey(job, stat);
  expect(
    stretchKey(job, stat, [STRETCH_ENGINE_SHA256, STRETCH_RECIPE_VERSION, DEFAULT_BUILD]),
  ).toBe(key);
  expect(stretchKey({ ...job, itemId: "b" }, stat)).toBe(key);
  for (const recipe of [
    ["0".repeat(64), STRETCH_RECIPE_VERSION, DEFAULT_BUILD],
    [STRETCH_ENGINE_SHA256, STRETCH_RECIPE_VERSION + 1, DEFAULT_BUILD],
    [STRETCH_ENGINE_SHA256, STRETCH_RECIPE_VERSION, "7.1"],
  ])
    expect(stretchKey(job, stat, recipe)).not.toBe(key);
});
