// Split from render.test.ts: the slowest render test runs in its own worker under --parallel.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, DEFAULT_STYLE_PRESET, type Project } from "@ummea/core";
import { parseLoudness } from "./analyse";
import { runFfmpeg } from "./ffmpeg";
import { render } from "./render";
import { resolveTools, type Tools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let tools: Tools;
let dir: string;
let tone: string;
let peaky: string;
const lines: string[] = [];
const log = (line: string) => lines.push(line);
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });

const project = (path = tone): Project => ({
  id: id(99),
  name: "P",
  assets: [{ id: id(1), name: "tone", path, media: "audio" }],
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
              range: { in: t(0), out: t(120) },
              source: { kind: "asset", assetId: id(1) },
              sourceIn: t(0),
              gainMilliDecibels: 0,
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
  dir = mkdtempSync(join(tmpdir(), "ummea-loudness-"));
  tone = join(dir, "tone.wav");
  const lavfi = (graph: string) => ["-f", "lavfi", "-i", graph];
  await runFfmpeg(
    tools.ffmpeg,
    [
      ...lavfi("anoisesrc=color=pink:amplitude=0.05:sample_rate=48000:duration=4:seed=1"),
      ...lavfi("sine=frequency=330:sample_rate=48000:duration=4"),
      "-filter_complex",
      "[0][1]amix=inputs=2:normalize=0,volume=-6dB,volume='if(lt(t,3),1,0.5)':eval=frame",
      "-ac",
      "2",
      "-y",
      tone,
    ],
    { label: "fixture tone" },
  );
  // A bed with near-0 dBFS one-sample clicks (no loudness of their own): linear loudnorm refuses it.
  peaky = join(dir, "peaky.wav");
  await runFfmpeg(
    tools.ffmpeg,
    [
      ...lavfi("anoisesrc=color=pink:amplitude=0.2:sample_rate=48000:duration=4:seed=1"),
      ...lavfi("aevalsrc='0.95*eq(mod(n\\,24000)\\,0)':s=48000:d=6"),
      "-filter_complex",
      "[0][1]amix=inputs=2:normalize=0",
      "-ac",
      "2",
      "-y",
      peaky,
    ],
    { label: "fixture peaky" },
  );
}, 300_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Integrated loudness by ebur128: the same BS.1770 gating as loudnorm's input_i, without its
// 192 kHz true-peak resampling, and independent of the loudnorm the render used.
const loudnessOf = async (path: string) => {
  let stderr = "";
  await runFfmpeg(tools.ffmpeg, ["-i", path, "-vn", "-af", "ebur128", "-f", "null", "-"], {
    label: "check loudness",
    logLevel: "info",
    onStderr: (text) => (stderr += text),
  });
  const lufs = parseLoudness(stderr).integratedLufs;
  if (lufs === null) throw new Error(`${path} measured silent`);
  return lufs;
};

test("two-pass loudness hits -16 and -23 LUFS within 1 LU", async () => {
  // Side by side: this file is the suite's long pole under --parallel.
  const measured = await Promise.all(
    [-16, -23].map(async (target) => {
      const out = join(dir, `loud${target}.mp4`);
      await render(project(), id(10), {
        quality: "draft",
        outPath: out,
        toolsDir,
        log,
        style: {
          ...DEFAULT_STYLE_PRESET,
          mix: { ...DEFAULT_STYLE_PRESET.mix, integratedLufs: target },
        },
      });
      return { target, lufs: await loudnessOf(out) };
    }),
  );
  for (const { target, lufs } of measured) {
    expect(Math.abs(lufs - target)).toBeLessThanOrEqual(1);
  }
  expect(lines.some((l) => /^loudness measured I=-?[\d.]+ LUFS/.test(l))).toBe(true);
  expect(lines).toContain("loudness pass 2: loudnorm linear");
}, 30_000);

test("peaks past the ceiling take a fixed gain plus limiter and still hit -16 within 1 LU", async () => {
  const own: string[] = [];
  const out = join(dir, "peaky.mp4");
  await render(project(peaky), id(10), {
    quality: "draft",
    outPath: out,
    toolsDir,
    log: (l) => own.push(l),
  });
  expect(own).toContain("loudness pass 2: fixed gain (true_peak_limited)");
  expect(Math.abs((await loudnessOf(out)) + 16)).toBeLessThanOrEqual(1);
}, 30_000);
