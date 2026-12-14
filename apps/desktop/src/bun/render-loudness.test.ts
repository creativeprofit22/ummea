// Split from render.test.ts: the slowest render test runs in its own worker under --parallel.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, DEFAULT_STYLE_PRESET, type Project } from "@ummea/core";
import { runFfmpeg } from "./ffmpeg";
import { measureLoudness, render } from "./render";
import { resolveTools, type Tools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let tools: Tools;
let dir: string;
let tone: string;
const lines: string[] = [];
const log = (line: string) => lines.push(line);
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });

const project = (): Project => ({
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
              range: { in: t(0), out: t(90) },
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
      ...lavfi("anoisesrc=color=pink:amplitude=0.05:sample_rate=48000:duration=3"),
      ...lavfi("sine=frequency=330:sample_rate=48000:duration=3"),
      "-filter_complex",
      "[0][1]amix=inputs=2:normalize=0,volume=-6dB",
      "-ac",
      "2",
      "-y",
      tone,
    ],
    { label: "fixture tone" },
  );
}, 300_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("two-pass loudness hits -16 and -23 LUFS within 1 LU", async () => {
  for (const target of [-16, -23]) {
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
    const args = ["-i", out, "-af", "loudnorm=print_format=json", "-f", "null", "-"];
    const measured = await measureLoudness(tools.ffmpeg, args, { label: "check loudness" });
    expect(Math.abs(Number(measured!.inputI) - target)).toBeLessThanOrEqual(1);
  }
  expect(lines.some((l) => /^loudness measured I=-?[\d.]+ LUFS/.test(l))).toBe(true);
}, 30_000);
