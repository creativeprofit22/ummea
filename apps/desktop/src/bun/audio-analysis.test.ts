import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "@ummea/core";
import { CHANNELS, RATE, aMajorLoop120 } from "@ummea/core/test-signals";
import type { Runner } from "./analyse";
import { analyseMusic } from "./audio-analysis";
import { runFfmpeg } from "./ffmpeg";
import { analyseMedia } from "./media-cache";
import { floatWav } from "./render-stretch";
import { resolveTools, type Tools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let tools: Tools;
let dir: string;
let source: string;

beforeAll(async () => {
  tools = await resolveTools(DEFAULT_BUILD, toolsDir);
  dir = mkdtempSync(join(tmpdir(), "ummea-music-"));
  source = join(dir, "a-major-120.wav");
  const stereo = aMajorLoop120();
  const channels = Array.from({ length: CHANNELS }, (_, c) =>
    stereo.filter((_, i) => i % CHANNELS === c),
  );
  writeFileSync(source, floatWav(channels, RATE));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Within 2 % of `wanted`, or of half or double it.
const nearTempo = (bpm: number, wanted: number) =>
  [wanted, wanted / 2, wanted * 2].some((target) => Math.abs(bpm - target) <= target * 0.02);

test("a decoded A major loop at 120 BPM reads its key, tempo and onsets", async () => {
  const lines: string[] = [];
  const tmp = mkdtempSync(join(dir, "tmp-"));
  const music = await analyseMusic(tools.ffmpeg, source, {
    tmpDir: tmp,
    log: (l) => lines.push(l),
  });
  expect(music.tone?.class).toBe("tonal");
  expect([music.tone?.key?.tonic, music.tone?.key?.mode]).toEqual(["A", "major"]);
  expect(nearTempo(music.tone!.tempo!.bpm, 120)).toBe(true);
  // A strike every 0.5 s over 8 s, minus the edges.
  expect(music.onsetsUs.length).toBeGreaterThanOrEqual(10);
  expect(music.onsetsUs.every((t, i) => i === 0 || music.onsetsUs[i - 1]! < t)).toBe(true);
  expect(lines.at(-1)).toMatch(/^music analysis done in \d+ ms$/);
  expect(readdirSync(tmp)).toEqual([]);
});

test("the music part is cached per source digest", async () => {
  let runs = 0;
  const run: Runner = (exe, args, options) => (runs++, runFfmpeg(exe, args, options));
  const options = {
    parts: ["music" as const],
    tools,
    cacheDir: join(dir, "cache"),
    getKey: async () => null,
    run,
  };
  const first = await analyseMedia(source, options);
  expect(runs).toBe(1);
  expect(first.music).toMatchObject({ tone: { key: { tonic: "A", mode: "major" } } });
  const second = await analyseMedia(source, options);
  expect(runs).toBe(1);
  expect(second.music).toEqual(first.music);
});
