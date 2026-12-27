// A one-clip project and the tools run on it, shared by the video-tools tests so they run on separate workers.
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { DEFAULT_BUILD, type Command, type Project } from "@ummea/core";
import { runFfmpeg } from "./ffmpeg";
import { openJournal } from "./journal";
import { resolveTools } from "./toolchain";
import type { VideoToolsContext } from "./video-shared";
import { createVideoTools } from "./video-tools";

export const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
export const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
export const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
export const PROJECT = id(99);
export const SEQ = id(10);
export const CLIP = id(1);
export const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};

export let dir: string;
export let clip: string;

export function startProject(): Project {
  return {
    id: PROJECT,
    name: "Demo",
    assets: [{ id: CLIP, name: "clip", path: clip, media: "video" }],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        rate: { numerator: 30, denominator: 1 },
        width: 160,
        height: 90,
        audioSampleRate: 48_000,
        tracks: [],
      },
    ],
    activeSequenceId: SEQ,
  };
}

// One small edit: a video track and an audio track, each holding the 1 s clip.
export const placeClip = (frames = 30): Command[] => [
  { type: "addTrack", sequenceId: SEQ, index: 0, track: { id: id(20), kind: "video", items: [] } },
  { type: "addTrack", sequenceId: SEQ, index: 1, track: { id: id(21), kind: "audio", items: [] } },
  {
    type: "addItem",
    sequenceId: SEQ,
    trackId: id(20),
    index: 0,
    item: {
      id: id(30),
      kind: "video",
      range: { in: t(0), out: t(frames) },
      source: { kind: "asset", assetId: CLIP },
      sourceIn: t(0),
      transform,
      gainMilliDecibels: 0,
    },
  },
  {
    type: "addItem",
    sequenceId: SEQ,
    trackId: id(21),
    index: 0,
    item: {
      id: id(31),
      kind: "audio",
      range: { in: t(0), out: t(frames) },
      source: { kind: "asset", assetId: CLIP },
      sourceIn: t(0),
      gainMilliDecibels: 0,
    },
  },
];

export function setup(overrides: Partial<VideoToolsContext> = {}) {
  const journal = openJournal(":memory:");
  journal.createProject(startProject());
  const work = mkdtempSync(join(dir, "run-"));
  const tools = createVideoTools({
    journal,
    projectId: PROJECT,
    runId: "run-1",
    appDataDir: work,
    toolsDir,
    cacheDir: join(work, "cache"),
    getKey: async () => null,
    log: () => {},
    ...overrides,
  });
  const byName = (name: string) => tools.find((tool) => tool.name === name)!;
  const call = async (
    name: string,
    input: Record<string, unknown>,
    signal = new AbortController().signal,
  ) => {
    const tool = byName(name);
    const returned = (await tool.execute(tool.parameters.parse(input), {
      signal,
    })) as string | { content: string; isError?: boolean; images?: unknown[] };
    return typeof returned === "string" ? { content: returned } : returned;
  };
  return { journal, tools, call, work };
}

export const BARS = ["#ffffff", "#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff"];
export const rgbOf = (hex: string) =>
  [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

export const colourAt = async (data: string) => {
  const picture = await loadImage(Buffer.from(data, "base64"));
  const canvas = createCanvas(picture.width, picture.height);
  const paint = canvas.getContext("2d");
  paint.drawImage(picture, 0, 0);
  const pixel = paint.getImageData(picture.width / 2, picture.height / 2, 1, 1).data;
  return { size: [picture.width, picture.height], rgb: Array.from(pixel).slice(0, 3) };
};
export const near = (rgb: number[], hex: string) =>
  expect(Math.max(...rgbOf(hex).map((v, i) => Math.abs(v - rgb[i]!)))).toBeLessThan(30);

// A track of full-frame fills, one per frame, cycling through BARS.
export const fills = (frames: number, extra: object = {}) => ({
  type: "addTrack",
  sequenceId: SEQ,
  index: 0,
  track: {
    id: id(40),
    kind: "graphics",
    items: Array.from({ length: frames }, (_, f) => ({
      id: id(100 + f),
      kind: "graphics",
      range: { in: t(f), out: t(f + 1) },
      transform,
      layers: [
        {
          kind: "shape",
          geometry: {
            type: "polygon",
            points: [
              [0, 0],
              [1_000, 0],
              [1_000, 1_000],
              [0, 1_000],
            ],
          },
          fill: BARS[f % BARS.length],
          stroke: BARS[f % BARS.length],
          strokeWidthPermille: 1,
        },
      ],
      ...extra,
    })),
  },
});

// Call once per test file: hooks at this module's top level would run for the first file only when files share a process.
export function useClip() {
  beforeAll(async () => {
    const { ffmpeg } = await resolveTools(DEFAULT_BUILD, toolsDir);
    dir = mkdtempSync(join(tmpdir(), "ummea-video-tools-"));
    clip = join(dir, "clip.mp4");
    await runFfmpeg(
      ffmpeg,
      [
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=160x90:r=30:d=1",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000:duration=1",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        "-y",
        clip,
      ],
      { label: "fixture clip" },
    );
  }, 300_000);

  // Analysis a test left running can hold files for a moment on Windows, and Bun's rmSync ignores maxRetries.
  afterAll(async () => {
    for (let tries = 50; ; tries--) {
      try {
        return rmSync(dir, { recursive: true, force: true });
      } catch (error) {
        if (tries === 0) throw error;
        await Bun.sleep(100);
      }
    }
  }, 30_000);
}
