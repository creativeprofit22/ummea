import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  VIDEO_AGENT_PROMPT,
  createPolicy,
  runAgent,
  type AgentTool,
  type AskRequest,
} from "@ummea/agent";
import {
  assertValidTools,
  createFakeClaudeCode,
  createToolServer,
  type FakeTurn,
  type JsonRpcTransport,
} from "@ummea/agent/testing";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { z } from "zod";
import {
  DEFAULT_BUILD,
  DEFAULT_STYLE_PRESET,
  easingSpec,
  lookPreset,
  shapeGeometrySchema,
  type Command,
  type Project,
} from "@ummea/core";
import type { Runner } from "./analyse";
import * as ffmpeg from "./ffmpeg";
import { FfmpegError, runFfmpeg } from "./ffmpeg";
import { openJournal } from "./journal";
import { KIE_MAX_WAIT_MS } from "./kie";
import { CACHE_FILES, sourceDigest } from "./media-cache";
import { rgbToLab } from "./reference";
import { resolveTools } from "./toolchain";
import { ASSEMBLYAI_MICRO_USD_PER_HOUR, TRANSCRIPT_DEADLINE_MS } from "./transcribe";
import { clampRegion, sheetFrames } from "./frame-tools";
import { beatLabel, beatRows, musicKey, musicSummary } from "./music-tools";
import type { VideoToolsContext } from "./video-shared";
import { createVideoTools, notesFor } from "./video-tools";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const PROJECT = id(99);
const SEQ = id(10);
const CLIP = id(1);
const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};

let dir: string;
let clip: string;

function startProject(): Project {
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
const placeClip = (frames = 30): Command[] => [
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

function setup(overrides: Partial<VideoToolsContext> = {}) {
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

const BARS = ["#ffffff", "#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff"];
const rgbOf = (hex: string) =>
  [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

const colourAt = async (data: string) => {
  const picture = await loadImage(Buffer.from(data, "base64"));
  const canvas = createCanvas(picture.width, picture.height);
  const paint = canvas.getContext("2d");
  paint.drawImage(picture, 0, 0);
  const pixel = paint.getImageData(picture.width / 2, picture.height / 2, 1, 1).data;
  return { size: [picture.width, picture.height], rgb: Array.from(pixel).slice(0, 3) };
};
const near = (rgb: number[], hex: string) =>
  expect(Math.max(...rgbOf(hex).map((v, i) => Math.abs(v - rgb[i]!)))).toBeLessThan(30);

// A track of full-frame fills, one per frame, cycling through BARS.
const fills = (frames: number, extra: object = {}) => ({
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

// Runs FFmpeg, except a draft_look range read: that gets black frames with `paint` drawn on the large ones.
const rangeFrames =
  (paint: (rgb: Uint8Array, t: number) => void): Runner =>
  async (exe, args, options) => {
    if (options.label !== "reference range") return runFfmpeg(exe, args, options);
    const graph = args[args.indexOf("-filter_complex") + 1]!;
    const count = Number(args[args.indexOf("-frames:v") + 1]);
    const rate = Number(graph.match(/fps=([\d.]+)/)![1]);
    const startS = Number(args[args.indexOf("-ss") + 1]);
    const paths = args.filter((_, i) => args[i - 1] === "-y");
    const sizes = [...graph.matchAll(/scale=(\d+):(\d+)/g)].map((m) => +m[1]! * +m[2]! * 3);
    paths.forEach((path, k) => {
      const all = new Uint8Array(count * sizes[k]!);
      for (let f = 0; k === 0 && f < count; f++)
        paint(all.subarray(f * sizes[k]!, (f + 1) * sizes[k]!), startS + f / rate);
      writeFileSync(path, all);
    });
  };

async function listTools(tools: readonly AgentTool[]) {
  const server = createToolServer({ name: "ummea", version: "0.0.0", tools });
  let reply: unknown;
  const transport: JsonRpcTransport = {
    async send(message) {
      reply = message;
    },
  };
  await server.connect(transport);
  transport.onmessage?.({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  await Bun.sleep(0);
  return (reply as { result: { tools: { name: string }[] } }).result.tools;
}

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

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("video tools", () => {
  test("a fake model edits, renders a draft and reads back a measurement with zero asks", async () => {
    const { journal, tools } = setup();
    const asked: AskRequest[] = [];
    const policy = createPolicy({
      tools,
      projectId: PROJECT,
      roots: [dir],
      budget: { get: journal.budget, charge: journal.charge },
      ask: async (request) => {
        asked.push(request);
        return false;
      },
    });
    const call = (name: string, input: Record<string, unknown> = {}): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const fake = createFakeClaudeCode([
      call("read_project"),
      call("edit_timeline", { commands: placeClip() }),
      call("render_draft"),
      call("measure", { source: { kind: "draft" } }),
      {
        text: "Placed the clip and checked the draft.",
        ...call("view_frames", { source: { kind: "draft", frames: [15] } }),
      },
    ]);
    const result = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: dir,
      system: VIDEO_AGENT_PROMPT,
      prompt: "Put the clip on the timeline and check it.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });

    const run = fake.runs[0]!;
    expect(result.ok).toBe(true);
    expect(asked).toEqual([]);
    expect(run.denied).toEqual([]);
    expect(run.toolResults.filter((r) => r.isError)).toEqual([]);
    expect(journal.history(PROJECT)).toHaveLength(1);
    expect(run.toolResults[2]!.text).toMatch(/^Draft r1: .*r1-.*\.mp4, 160x90, 30 frames/);
    const measured = JSON.parse(run.toolResults[3]!.text) as {
      loudness: { integratedLufs: number };
    };
    expect(measured.loudness.integratedLufs).toBeNumber();
    expect(
      Math.abs(measured.loudness.integratedLufs - DEFAULT_STYLE_PRESET.mix.integratedLufs),
    ).toBeLessThan(2);
    expect(run.toolResults[4]!.images).toHaveLength(1);
    expect(run.toolResults[4]!.images[0]!.mimeType).toBe("image/jpeg");
    journal.close();
  }, 30_000);

  test("the agent imports a file, undoes it, and can't import from outside the allowed folders", async () => {
    const { journal, tools } = setup();
    const second = join(dir, "second.mp4");
    copyFileSync(clip, second);
    const outside = resolve(dir, "..", "outside.mp4");
    const policy = createPolicy({ tools, projectId: PROJECT, roots: [dir] });
    const call = (name: string, input: Record<string, unknown> = {}): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const fake = createFakeClaudeCode([
      call("import_media", { paths: [second, clip] }),
      call("import_media", { paths: [outside] }),
      call("edit_timeline", {
        commands: [
          { type: "addAsset", asset: { id: id(5), name: "x", path: outside, media: "video" } },
        ],
      }),
      { text: "Imported and undone.", ...call("undo") },
    ]);
    const result = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: dir,
      system: VIDEO_AGENT_PROMPT,
      prompt: "Import second.mp4.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });
    const run = fake.runs[0]!;
    expect(result.ok).toBe(true);
    const [imported, refused, refusedEdit, undone] = run.toolResults;
    expect(imported!.text).toStartWith("Added 1, reused 1, failed 0. Revision 1.");
    expect(imported!.text).toMatch(/second\.mp4 video 1(\.\d+)? s 160x90/);
    expect(imported!.text).toContain(`${CLIP} clip video (reused)`);
    expect(refused!.text).toContain(`Path not allowed: ${outside}`);
    expect(refusedEdit!.text).toContain("Path not allowed");
    expect(journal.history(PROJECT).map((e) => [e.label, e.actor, e.runId])).toEqual([
      ["import 1 file", "agent", "run-1"],
    ]);
    expect(undone!.text).toStartWith("Undid 1 step.");
    expect(journal.load(PROJECT).project.assets.map((a) => a.id)).toEqual([CLIP]);
    journal.close();
  }, 30_000);

  test("the agent drafts a look from a reference, applies it in one step with zero asks, and undo restores it", async () => {
    const { journal, tools, call: direct } = setup({ referenceDecode: "cpu" });
    const before = journal.load(PROJECT).project;
    // Read-only and cached, so the scripted model can pass back exactly what the tool returns.
    const first = await direct("draft_look", { path: clip });
    expect(first.isError).toBeUndefined();
    expect(first.images).toHaveLength(1);
    const result = JSON.parse(first.content) as {
      draft: Record<string, unknown>;
      fontsForTypeRoles: string[];
    };
    expect(Object.keys(result.draft).length).toBeGreaterThan(0);
    expect(result.fontsForTypeRoles).toContain("Inter");
    // The agent learns the project id from read_project; findTarget rejects any other.
    const read = JSON.parse((await direct("read_project", {})).content) as { id: string };
    expect(read.id).toBe(PROJECT);
    const asked: AskRequest[] = [];
    const policy = createPolicy({
      tools,
      projectId: PROJECT,
      roots: [dir],
      ask: async (request) => {
        asked.push(request);
        return false;
      },
    });
    const turn = (name: string, input: Record<string, unknown> = {}): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const outside = resolve(dir, "..", "outside.mp4");
    const apply = {
      type: "setProperty",
      target: "project",
      id: read.id,
      key: "style",
      value: result.draft,
    };
    const fake = createFakeClaudeCode([
      turn("draft_look", { path: clip }),
      turn("draft_look", { path: outside }),
      turn("edit_timeline", { commands: [apply] }),
      { text: "Applied the reference look, then undid it.", ...turn("undo") },
    ]);
    const run = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: dir,
      system: VIDEO_AGENT_PROMPT,
      prompt: "Match this reference.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });
    const [drafted, refused, applied, undone] = fake.runs[0]!.toolResults;
    expect(run.ok).toBe(true);
    expect(asked).toEqual([]);
    expect(drafted!.text).toBe(first.content);
    expect(refused!.text).toContain(`Path not allowed: ${outside}`);
    expect(applied!.isError).toBeFalsy();
    expect(journal.history(PROJECT)).toHaveLength(1);
    expect(undone!.text).toStartWith("Undid 1 step.");
    expect(journal.load(PROJECT).project).toEqual(before);
    // Saved overrides are visible, so a hand edit can extend them instead of replacing them.
    const read2 = async () => JSON.parse((await direct("read_project", {})).content) as object;
    expect(await read2()).not.toHaveProperty("style");
    journal.apply(PROJECT, {
      baseRevision: journal.load(PROJECT).revision,
      commands: [apply],
      actor: "user",
      label: "Style",
    } as Parameters<typeof journal.apply>[1]);
    expect(await read2()).toHaveProperty("style", result.draft);
    journal.close();
  }, 30_000);

  test("compare_reference compares the draft with a reference asset or path, as advice", async () => {
    const { call, journal } = setup({ referenceDecode: "cpu" });
    await call("edit_timeline", { commands: placeClip() });
    const byAsset = await call("compare_reference", { reference: CLIP });
    expect(byAsset.isError).toBeUndefined();
    expect(byAsset.content).toStartWith("Draft r1 vs clip.mp4:\nshot");
    expect(byAsset.content).toContain("Notes (advice only):");
    const byPath = await call("compare_reference", { reference: clip });
    expect(byPath.content).toBe(byAsset.content);
    const ranged = await call("compare_reference", {
      reference: CLIP,
      range: { inFrame: 10, outFrame: 20 },
    });
    expect(ranged.content).toStartWith("Draft r1 frames 10-20 vs clip.mp4:");
    const same = await call("compare_reference", { reference: CLIP, elements: true });
    expect(same.isError).toBeUndefined();
    const [plain, unchecked] = byAsset.content.split("; shapes not checked");
    expect(unchecked).toBe(" (elements: true checks them)");
    expect(same.content).toStartWith(`${plain}\n`);
    expect(same.content).toContain("Elements (advice only):");
    // The draft against a reference it does not resemble: notes, and strips for the first four.
    const moving = join(dir, "square.mp4");
    const { ffmpeg: exe } = await resolveTools(DEFAULT_BUILD, toolsDir);
    await runFfmpeg(
      exe,
      [
        "-f",
        "lavfi",
        "-i",
        "color=black:s=320x180:r=30:d=1",
        "-f",
        "lavfi",
        "-i",
        "color=red:s=40x40:r=30:d=1",
        "-filter_complex",
        "overlay=x='20+200*t':y=70,format=yuv420p",
        "-y",
        moving,
      ],
      { label: "square fixture" },
    );
    const noted = await call("compare_reference", { reference: moving, elements: true });
    expect(noted.content).toContain("missing from the draft");
    expect(noted.content).toContain("Images: the first 4 lines above");
    expect(noted.images).toHaveLength(4);
    // One still fill over the whole draft, while the reference's square keeps moving.
    const fill = fills(1);
    fill.track.items[0]!.range.out = t(30);
    await call("edit_timeline", { commands: [{ ...fill, index: 2 }] });
    const held = await call("compare_reference", { reference: moving });
    expect(held.content).toContain(
      "- Frames 0-29: nothing moves in ours; the reference keeps moving. Fine if meant.",
    );
    const audio = await call("compare_reference", { reference: id(77) });
    expect(audio.isError).toBe(true);
    journal.close();
  }, 30_000);

  test("compare_reference refuses a late range and frees strip images it could not draw", async () => {
    let failStrips = true;
    const run: Runner = async (exe, args, options) => {
      if (failStrips && options?.label === "element strip")
        throw new FfmpegError("failed", "failed", "boom", "exit");
      return runFfmpeg(exe, args, options);
    };
    const { call, journal } = setup({ referenceDecode: "cpu", run, maxImagesPerRun: 4 });
    await call("edit_timeline", { commands: placeClip() });
    const short = join(dir, "short-square.mp4");
    const { ffmpeg: exe } = await resolveTools(DEFAULT_BUILD, toolsDir);
    await runFfmpeg(
      exe,
      [
        "-f",
        "lavfi",
        "-i",
        "color=black:s=320x180:r=30:d=1",
        "-f",
        "lavfi",
        "-i",
        "color=red:s=40x40:r=30:d=1",
        "-filter_complex",
        "overlay=x='20+200*t':y=70,format=yuv420p",
        "-y",
        short,
      ],
      { label: "square fixture" },
    );
    const blink = join(dir, "blink.mp4");
    await runFfmpeg(
      exe,
      ["-f", "lavfi", "-i", "color=black:s=320x180:r=30:d=0.2", "-pix_fmt", "yuv420p", "-y", blink],
      { label: "short fixture" },
    );
    const late = await call("compare_reference", {
      reference: blink,
      range: { inFrame: 10, outFrame: 20 },
    });
    expect(late.isError).toBe(true);
    expect(late.content).toContain("after the reference ends");
    const args = { reference: short, elements: true };
    expect((await call("compare_reference", args)).isError).toBe(true);
    failStrips = false;
    expect((await call("compare_reference", args)).images).toHaveLength(4);
    const spent = await call("compare_reference", args);
    expect(spent.images).toBeUndefined();
    expect(spent.content).toContain("some strips skipped: image budget used");
    expect(spent.content).not.toContain("Images: the first");
    journal.close();
  }, 30_000);

  test("compare_reference says when faint reference shapes in the window were not compared", async () => {
    const { call, journal, work } = setup({ referenceDecode: "cpu" });
    await call("edit_timeline", { commands: placeClip() });
    await call("draft_look", { path: clip, elements: true });
    const file = join(work, "cache", await sourceDigest(clip), CACHE_FILES.referenceElements);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    const compare = async (faint: number, args: object = {}) => {
      const sheet = {
        colour: "#f0f0f0",
        faint: "darker",
        box: [100, 100, 500, 500],
        centroid: [300, 300],
        area: 160,
        atS: 0.6,
        fromS: 0.6,
        toS: 0.9,
        keys: [],
      };
      const elements = Array.from({ length: faint }, () => sheet);
      writeFileSync(
        file,
        JSON.stringify({ ...saved, elements: [{ shot: 0, startS: 0, endS: 1, elements }] }),
      );
      const result = await call("compare_reference", { reference: CLIP, elements: true, ...args });
      return result.content;
    };
    const none = await compare(0);
    expect(none).toEndWith("Elements (advice only):\nno differences found");
    expect(await compare(1)).toBe(
      `${none}\n1 faint reference shape (seen by a shadow or line) not compared; check it with view_frames.`,
    );
    expect(await compare(3)).toBe(
      `${none}\n3 faint reference shapes (seen by a shadow or line) not compared; check them with view_frames.`,
    );
    // view_frames takes asset ids only, so a reference passed by path doesn't name it.
    expect(await compare(3, { reference: clip })).toEndWith("not compared; check frames.");
    const before = { range: { inFrame: 0, outFrame: 10 } };
    expect(await compare(3, before)).toBe(await compare(0, before));
    journal.close();
  }, 30_000);

  test("draft_look adds elements and camera only when asked, leaving the default response as it was", async () => {
    const { call, journal } = setup({ referenceDecode: "cpu" });
    const plain = await call("draft_look", { path: clip });
    expect(JSON.parse(plain.content)).not.toHaveProperty("elements");
    expect(JSON.parse(plain.content)).not.toHaveProperty("camera");
    const asked = await call("draft_look", { path: clip, elements: true });
    const { elements, camera, ...rest } = JSON.parse(asked.content) as {
      elements: unknown;
      camera: unknown;
      notes: string[];
    };
    expect(Array.isArray(elements)).toBe(true);
    expect(Array.isArray(camera)).toBe(true);
    expect(rest.notes.pop()).toContain("read_craft_doc motion-and-graphics");
    expect(rest.notes.pop()).toMatch(/^\d+ of \d+ shapes left out; /);
    // The clip has no trackable fast move, so only the note on motion blur differs.
    const unclear = "can't tell if fast moves are sharp or blurred (0 read); blur unchanged";
    const notRead = "motion blur not read; pass elements: true to read it";
    expect(rest.notes).toContain(unclear);
    expect(JSON.stringify(rest).replace(unclear, notRead)).toBe(plain.content);
    journal.close();
  }, 30_000);

  test("draft_look lists shapes in a range, says what it left out and refuses a bad range", async () => {
    // The range read gets frames with the same shapes: 20 white bars up to 0.4 s, then from 0.5 s five sets
    // of 120, each in its own colour for 0.1 s.
    const { call, journal, work } = setup({
      referenceDecode: "cpu",
      run: rangeFrames((rgb, t) => {
        const f = Math.round(t * 30);
        if (f > 12 && f < 15) return;
        const [bars, hex] =
          f <= 12 ? [20, BARS[0]!] : [120, BARS[1 + Math.min(4, Math.floor((f - 15) / 3))]!];
        for (let i = 0; i < bars; i++) {
          const [x, y] = [10 + (i % 12) * 38, 10 + Math.floor(i / 12) * 23];
          for (let dy = 0; dy < 5; dy++)
            for (let dx = 0; dx < 20; dx++) rgb.set(rgbOf(hex), ((y + dy) * 480 + x + dx) * 3);
        }
      }),
    });
    await call("draft_look", { path: clip, elements: true });
    // The measurement is swapped for a busy one: 20 shapes in the first half, 600 in the second.
    const file = join(work, "cache", await sourceDigest(clip), CACHE_FILES.referenceElements);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    const swatches = ["#000000", ...BARS].map((hex) => ({
      hex,
      lab: rgbToLab(...rgbOf(hex)),
      share: 0.1,
    }));
    const elementBasis = { ...saved.elementBasis, width: 480, height: 270, swatches, accents: [] };
    const shape = (i: number) => ({
      colour: "#e03030",
      box: [0, 0, 100, 100],
      centroid: [50, 50],
      area: 1000 - i,
      atS: i < 20 ? 0 : 0.6,
      fromS: i < 20 ? 0 : 0.6,
      toS: i < 20 ? 0.4 : 0.9,
      keys: Array.from({ length: 5 }, (_, k) => ({ t: 0.123 + k / 10, box: [101, 202, 303, 404] })),
      easing: "back-out",
    });
    // As many camera moves as the busiest study clip.
    const camera = Array.from({ length: 23 }, (_, shot) => ({
      shot,
      startS: 0.123,
      endS: 0.456,
      keys: Array.from({ length: 5 }, (_, k) => ({
        t: 0.123 + k / 10,
        scale: 1012,
        x: -103,
        y: 104,
        rotation: 1.25,
      })),
    }));
    const elements = Array.from({ length: 620 }, (_, i) => shape(i));
    writeFileSync(
      file,
      JSON.stringify({
        ...saved,
        elementBasis,
        camera,
        elements: [{ shot: 0, startS: 0, endS: 1, elements }],
      }),
    );
    const look = async (args: object) => {
      const { content } = await call("draft_look", { path: clip, ...args });
      // A 39,853-character reply with its sheet reached the agent whole; 51,982 was flagged as cut.
      expect(content.length).toBeLessThan(39_853);
      const { elements: shots, notes } = JSON.parse(content) as {
        elements: { elements: { toS: number }[] }[];
        notes: string[];
      };
      const listed = shots.flatMap((s) => s.elements);
      return { listed, note: notes.filter((n) => n.includes("left out")) };
    };
    const whole = await look({ elements: true });
    expect(whole.listed).toHaveLength(8);
    expect(whole.note).toEqual([
      expect.stringMatching(
        /^612 of 620 shapes left out; to list more, pass the busiest stretch next: /,
      ),
    ]);
    const named = (note: string[]) =>
      JSON.parse(note[0]!.match(/range (\{.*\})\.$/)![1]!) as { startS: number; endS: number };
    const busiest = named(whole.note);
    expect(busiest.startS).toBeGreaterThan(0.4);
    expect(busiest.startS).toBeLessThanOrEqual(0.6);
    expect(busiest.endS).toBeGreaterThanOrEqual(0.9);
    expect((await look({ range: busiest })).listed.length).toBeGreaterThan(20);
    const early = await look({ range: { startS: 0, endS: 0.5 } });
    expect(early.listed).toHaveLength(20);
    expect(early.listed.every((e) => e.toS === 0.4)).toBe(true);
    expect(early.note).toEqual([]);
    const late = await look({ range: { startS: 0.5, endS: 1 } });
    expect(late.listed.length).toBeGreaterThan(20);
    expect(late.listed.length).toBeLessThan(480);
    expect(late.note).toEqual([
      expect.stringMatching(
        new RegExp(`^${600 - late.listed.length} of 600 shapes left out; to list more, pass the`),
      ),
    ]);
    const closer = named(late.note);
    expect(closer.startS).toBeGreaterThanOrEqual(0.5);
    expect(closer.endS).toBeLessThanOrEqual(1);
    expect(closer.endS - closer.startS).toBeCloseTo(0.25, 1);
    expect((await look({ range: closer })).listed.length).toBeGreaterThan(20);
    const shortest = await look({ range: { startS: 0.6, endS: 0.8 } });
    expect(shortest.note).toEqual([
      expect.stringMatching(/^\d+ of \d+ shapes left out; the biggest that fit are listed\.$/),
    ]);
    for (const [startS, endS] of [
      [0.5, 0.2],
      [0.5, 0.5],
      [-1, 0.5],
      [0.5, 9],
      [8, 9],
    ]) {
      const bad = await call("draft_look", { path: clip, range: { startS, endS } });
      expect(bad.isError).toBe(true);
      expect(bad.content).toMatch(
        /not valid\. Pass startS before endS, both within 0-1(\.\d+)? s\./,
      );
    }
    journal.close();
  }, 30_000);

  test("draft_look points at the motion guide once, and not after it was opened", async () => {
    const hinted = async (call: ReturnType<typeof setup>["call"], args: object) =>
      (await call("draft_look", { path: clip, ...args })).content.includes("motion-and-graphics");
    const first = setup({ referenceDecode: "cpu" });
    expect(await hinted(first.call, {})).toBe(false);
    const failed = await first.call("draft_look", { path: clip, range: { startS: 8, endS: 9 } });
    expect(failed.isError).toBe(true);
    expect(await hinted(first.call, { elements: true })).toBe(true);
    expect(await hinted(first.call, { elements: true })).toBe(false);
    first.journal.close();
    const opened = setup({ referenceDecode: "cpu", cacheDir: join(first.work, "cache") });
    await opened.call("read_craft_doc", { name: "motion-and-graphics" });
    expect(await hinted(opened.call, { elements: true })).toBe(false);
    opened.journal.close();
  }, 30_000);

  test("draft_look gives its image back when a range holds no frame", async () => {
    const { call, journal } = setup({ referenceDecode: "cpu", maxImagesPerRun: 1 });
    // Between the frames at 0.5 and 0.533 s.
    const failed = await call("draft_look", { path: clip, range: { startS: 0.51, endS: 0.52 } });
    expect(failed.isError).toBe(true);
    expect(failed.content).toContain("No video frame between");
    const plain = await call("draft_look", { path: clip });
    expect(plain.images).toHaveLength(1);
    journal.close();
  }, 30_000);

  test("draft_look with a range returns the one move inside it, start to end", async () => {
    const moves = join(dir, "three-moves.mp4");
    const { ffmpeg: exe } = await resolveTools(DEFAULT_BUILD, toolsDir);
    // Right at 0.3-0.7 s, down at 1.4-1.8 s, left at 2.5-2.9 s.
    const go = (from: number) => `min(max((t-${from})/0.4\\,0)\\,1)`;
    await runFfmpeg(
      exe,
      [
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=320x180:r=30:d=3.2",
        "-f",
        "lavfi",
        "-i",
        "color=c=white:s=40x40:r=30:d=3.2",
        "-filter_complex",
        `overlay=x='20+200*${go(0.3)}-200*${go(2.5)}':y='20+100*${go(1.4)}',format=yuv420p`,
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-y",
        moves,
      ],
      { label: "three moves fixture" },
    );
    const { call, journal } = setup({ referenceDecode: "cpu" });
    const { content } = await call("draft_look", {
      path: moves,
      range: { startS: 1.3, endS: 1.9 },
    });
    type Key = { t: number; box: number[] };
    const { elements } = JSON.parse(content) as { elements: { elements: { keys: Key[] }[] }[] };
    // The biggest is the square; blended edges may add thin shades of their own.
    const { keys } = elements[0]!.elements[0]!;
    for (const { t } of keys) {
      expect(t).toBeGreaterThanOrEqual(1.3);
      expect(t).toBeLessThanOrEqual(1.9);
    }
    const near = (box: number[], want: number[]) =>
      box.forEach((v, i) => expect(Math.abs(v - want[i]!)).toBeLessThanOrEqual(8));
    // Down only: x stays, y grows by 100 of 180 px.
    near(keys[0]!.box, [688, 111, 813, 333]);
    near(keys.at(-1)!.box, [688, 667, 813, 889]);
    const start = keys.filter((k) => k.box[1]! <= keys[0]!.box[1]! + 3).at(-1)!;
    const end = keys.find((k) => k.box[1]! >= keys.at(-1)!.box[1]! - 3)!;
    expect(Math.abs(start.t - 1.4)).toBeLessThanOrEqual(0.04);
    expect(Math.abs(end.t - 1.8)).toBeLessThanOrEqual(0.04);
    journal.close();
  }, 30_000);

  test("draft_look reads a long range at a lower rate, 900 frames at most, and says so", async () => {
    const asked: string[][] = [];
    const blank = rangeFrames(() => {});
    const { call, journal, work } = setup({
      referenceDecode: "cpu",
      run: (exe, args, options) => {
        if (options.label === "reference range") asked.push(args);
        return blank(exe, args, options);
      },
    });
    await call("draft_look", { path: clip, elements: true });
    // The clip is made out to be 60 s long, with small frames.
    const folder = join(work, "cache", await sourceDigest(clip));
    const edit = (name: string, change: (saved: Record<string, unknown>) => object) => {
      const file = join(folder, name);
      const saved = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify({ ...saved, ...change(saved) }));
    };
    edit(CACHE_FILES.reference, () => ({ durationS: 60 }));
    edit(CACHE_FILES.referenceElements, (saved) => ({
      elementBasis: { ...(saved.elementBasis as object), width: 32, height: 18 },
    }));
    const notes = async (endS: number) => {
      const { content } = await call("draft_look", { path: clip, range: { startS: 0, endS } });
      return (JSON.parse(content).notes as string[]).filter((n) => n.includes("Long range"));
    };
    expect(await notes(60)).toEqual([
      "Long range: shapes read at 15 frames a second; pass a shorter range for finer steps.",
    ]);
    expect(await notes(1)).toEqual([]);
    const said = asked.map((args) => [
      args.join(" ").match(/fps=([\d.]+)/)![1],
      args[args.indexOf("-frames:v") + 1],
    ]);
    expect(said).toEqual([
      ["15.000000", "900"],
      ["30.000000", "31"],
    ]);
    journal.close();
  }, 30_000);

  test("draft_look reports easings a keyframe accepts", async () => {
    const moving = join(dir, "eased.mp4");
    const { ffmpeg: exe } = await resolveTools(DEFAULT_BUILD, toolsDir);
    const slide = "overlay=x='20+200*(1-pow(1-min(t/0.8\\,1)\\,2))':y=70,format=yuv420p";
    await runFfmpeg(
      exe,
      [
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=320x180:r=30:d=1.2",
        "-f",
        "lavfi",
        "-i",
        "color=c=white:s=40x40:r=30:d=1.2",
        "-filter_complex",
        slide,
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-y",
        moving,
      ],
      { label: "eased fixture" },
    );
    const { call, journal } = setup({ referenceDecode: "cpu" });
    const asked = await call("draft_look", { path: moving, elements: true });
    const { elements, camera } = JSON.parse(asked.content) as {
      elements: { elements: { easing?: string }[] }[];
      camera: { easing?: string }[];
    };
    const easings = [...elements.flatMap((s) => s.elements), ...camera].flatMap((e) =>
      e.easing && e.easing !== "bounce" ? [e.easing] : [],
    );
    expect(easings).toContain("easeOut");
    expect(easings.filter((e) => !easingSpec(e))).toEqual([]);
    journal.close();
  }, 30_000);

  test("draft_look says camera was not measured when this FFmpeg has no vidstabdetect", async () => {
    const run: Runner = async (exe, args, options) => {
      if (args.join(" ").includes("vidstabdetect"))
        throw new FfmpegError("failed", "failed", "No such filter: 'vidstabdetect'", "exit");
      return runFfmpeg(exe, args, options);
    };
    const { call, journal } = setup({ referenceDecode: "cpu", run });
    const asked = JSON.parse((await call("draft_look", { path: clip, elements: true })).content);
    expect(Array.isArray(asked.elements)).toBe(true);
    expect(asked.camera).toBeNull();
    journal.close();
  }, 30_000);

  test("draft_look on a file with no video says what to pass instead", async () => {
    const { call, journal } = setup();
    const { ffmpeg } = await resolveTools(DEFAULT_BUILD, toolsDir);
    const audio = join(dir, "tone.m4a");
    await runFfmpeg(
      ffmpeg,
      ["-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-c:a", "aac", "-y", audio],
      { label: "audio fixture" },
    );
    const result = await call("draft_look", { path: audio });
    expect(result.isError).toBe(true);
    expect(result.content).toBe(`${audio} has no video stream. Pass a video file.`);
    await call("edit_timeline", { commands: placeClip() });
    const compared = await call("compare_reference", { reference: audio });
    expect(compared.content).toBe(result.content);
    journal.close();
  }, 30_000);

  test("draft_look notes a skipped sheet and a preset that already matches", async () => {
    const { call, journal } = setup({ referenceDecode: "cpu", maxImagesPerRun: 0 });
    const first = await call("draft_look", { path: clip });
    expect(first.images).toBeUndefined();
    const drafted = JSON.parse(first.content) as { draft: unknown; notes: string[] };
    expect(drafted.notes).toContain("contact sheet skipped: image budget used");
    expect(drafted.notes).not.toContain("the current preset already matches");
    await call("edit_timeline", {
      commands: [
        { type: "setProperty", target: "project", id: PROJECT, key: "style", value: drafted.draft },
      ],
    });
    const again = JSON.parse((await call("draft_look", { path: clip })).content);
    expect(again.notes).toContain("the current preset already matches");
    journal.close();
  }, 30_000);

  test("draft_look still drafts when the contact sheet fails, and says so", async () => {
    const run: Runner = async (exe, args, options) => {
      if (args.join(" ").includes("contact-sheet"))
        throw new FfmpegError("failed", "failed", "boom", "exit");
      return runFfmpeg(exe, args, options);
    };
    const { call, journal } = setup({ referenceDecode: "cpu", run });
    const result = await call("draft_look", { path: clip });
    expect(result.isError).toBeUndefined();
    expect(result.images).toBeUndefined();
    expect(result.content).toContain("no contact sheet (");
    journal.close();
  }, 30_000);

  test("a cancelled call stops analysis instead of running on in the background", async () => {
    const { call, journal } = setup();
    const aborted = AbortSignal.abort();
    for (const [name, input] of [
      ["measure", { source: { kind: "asset", assetId: CLIP } }],
      ["read_transcript", { assetId: CLIP }],
      ["analyse_music", { assetId: CLIP }],
      ["view_frames", { source: { kind: "sheet", assetId: CLIP } }],
    ] as const) {
      const result = await call(name, input, aborted);
      expect(result.isError).toBe(true);
      expect(result.content).toContain("cancelled");
    }
    journal.close();
  });

  test("every tool is named in the prompt, every tool name there exists, and tiers are declared", () => {
    const { tools } = setup();
    assertValidTools(tools);
    const names = tools.map((tool) => tool.name).sort();
    const snakeCase = [...new Set(VIDEO_AGENT_PROMPT.match(/\b[a-z]+(?:_[a-z]+)+\b/g))];
    expect(snakeCase.filter((word) => !names.includes(word))).toEqual([]);
    expect(names.filter((name) => !new RegExp(`\\b${name}\\b`).test(VIDEO_AGENT_PROMPT))).toEqual(
      [],
    );
    expect(Object.fromEntries(tools.map((tool) => [tool.name, tool.tier]))).toEqual({
      read_project: "auto",
      read_craft_doc: "auto",
      read_transcript: "budget",
      analyse_music: "auto",
      measure: "auto",
      view_frames: "auto",
      draft_look: "auto",
      compare_reference: "auto",
      trace_shape: "auto",
      import_media: "auto",
      search_stock: "auto",
      fetch_stock: "auto",
      generate_image: "budget",
      edit_timeline: "auto",
      punch_in: "auto",
      motion_preset: "auto",
      make_captions: "auto",
      place_sounds: "auto",
      score_tones: "auto",
      undo: "auto",
      render_draft: "auto",
      export_video: "auto",
    });
    for (const tool of tools) expect(tool.parameters.def.type).toBe("object");
  });

  test("long tools declare a time limit past the server default and their own deadline", () => {
    const { tools } = setup();
    const limits = new Map(tools.map((tool) => [tool.name, tool.timeoutMs]));
    expect(
      [...limits]
        .filter(([, ms]) => ms !== undefined)
        .map(([name]) => name)
        .sort(),
    ).toEqual([
      "analyse_music",
      "compare_reference",
      "draft_look",
      "export_video",
      "fetch_stock",
      "generate_image",
      "measure",
      "place_sounds",
      "read_transcript",
      "render_draft",
      "score_tones",
      "trace_shape",
      "view_frames",
    ]);
    for (const ms of limits.values()) if (ms !== undefined) expect(ms).toBeGreaterThan(120_000);
    expect(limits.get("generate_image")).toBeGreaterThan(KIE_MAX_WAIT_MS);
    expect(limits.get("read_transcript")).toBeGreaterThan(TRANSCRIPT_DEADLINE_MS);
  });

  test("taste extremes are applied, and measurements come back as notes, not errors", async () => {
    const quiet = {
      ...DEFAULT_STYLE_PRESET,
      mix: { ...DEFAULT_STYLE_PRESET.mix, integratedLufs: -40 },
    };
    const { call } = setup({ style: quiet });
    // A 1-frame shot and a -96 dB item are odd choices, not broken ones.
    const edit = await call("edit_timeline", { commands: placeClip(1) });
    expect(edit.isError).toBeUndefined();
    const measured = await call("measure", { source: { kind: "asset", assetId: CLIP } });
    expect(measured.isError).toBeUndefined();
    const notes = (JSON.parse(measured.content) as { notes: string[] }).notes;
    expect(notes.some((note) => note.includes("preset target is -40 LUFS"))).toBe(true);
    const doc = await call("read_craft_doc", { name: "sound-and-music" });
    expect(doc.content).toContain('Style preset mix: {"integratedLufs":-40');
    const captions = await call("read_craft_doc", { name: "captions" });
    expect(captions.content).toContain("Style preset caption: {");
    expect(captions.content).toContain('Style preset captionLook: {"role":');
    const art = await call("read_craft_doc", { name: "art-direction" });
    expect(art.content).toContain("# Art direction");
    expect(art.content).toContain("Style preset colour: {");
    const relay = await call("read_craft_doc", { name: "style-relay" });
    expect(relay.content).toContain("# Style: relay");
    expect(relay.content).toContain("Style preset shape: {");
    // This project has no look, so the doc itself must carry the shadow values.
    expect(relay.content).toContain(JSON.stringify(lookPreset("relay").shape.shadow));
  }, 30_000);

  test("broken input is an error that says what to do next", async () => {
    const { call } = setup();
    const empty = await call("render_draft", {});
    expect(empty).toEqual({
      content: `Sequence ${SEQ} is empty. Add items with edit_timeline.`,
      isError: true,
    });
    const ranged = await call("render_draft", { range: { inFrame: 0, outFrame: 5 } });
    expect(ranged).toEqual(empty);
    const missing = await call("view_frames", { source: { kind: "sheet", assetId: id(77) } });
    expect(missing.content).toBe(`No asset ${id(77)}. Check the ids in read_project.`);
    const bad = await call("edit_timeline", {
      commands: [{ type: "removeItem", sequenceId: SEQ, itemId: id(77) }],
    });
    expect(bad.isError).toBe(true);
  });

  test("edit_timeline sets a clip's blend mode and rejects an unknown one", async () => {
    const { call, journal } = setup();
    await call("edit_timeline", { commands: placeClip() });
    const blend = (value: string) =>
      call("edit_timeline", {
        commands: [{ type: "setProperty", target: "item", id: id(30), key: "blend", value }],
      });
    expect((await blend("screen")).isError).toBeFalsy();
    const item = journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items[0]!;
    expect(item).toMatchObject({ blend: "screen" });
    expect((await blend("overlay")).isError).toBe(true);
  });

  test("a failed FFmpeg pass tells the agent why, in one line", async () => {
    const run: Runner = async () => {
      throw new Error("ffmpeg exited 1: Invalid data found\nfull stderr here");
    };
    const { call } = setup({ run, getKey: async () => "test-key" });
    const transcript = await call("read_transcript", { assetId: CLIP });
    expect(transcript).toEqual({
      content:
        "Transcript failed (analysis_failed: ffmpeg exited 1: Invalid data found). Tell the user; other tools still work.",
      isError: true,
    });
    const measured = await call("measure", { source: { kind: "asset", assetId: CLIP } });
    const out = JSON.parse(measured.content) as Record<string, unknown>;
    const reason = "analysis_failed: ffmpeg exited 1: Invalid data found";
    expect([out.loudness, out.silences, out.cuts]).toEqual([reason, reason, reason]);
    const sheet = await call("view_frames", { source: { kind: "sheet", assetId: CLIP } });
    expect(sheet.content).toBe(`No contact sheet (${reason}). Try seconds instead.`);
  });

  test("view_frames clamps a region that runs past the frame edge", async () => {
    const { call } = setup();
    await call("edit_timeline", { commands: placeClip(5) });
    const region = { x: 100, y: 50, width: 200, height: 200 };
    const zoomed = await call("view_frames", { source: { kind: "draft", frames: [0] }, region });
    expect(zoomed.isError).toBeUndefined();
    expect(zoomed.images).toHaveLength(1);
    expect(zoomed.content).toContain("region clamped to the frame");
    const asset = await call("view_frames", {
      source: { kind: "asset", assetId: CLIP, seconds: [0] },
      region,
    });
    expect(asset.images).toHaveLength(1);
    const outside = await call("view_frames", {
      source: { kind: "asset", assetId: CLIP, seconds: [0] },
      region: { x: 160, y: 0, width: 10, height: 10 },
    });
    expect(outside).toEqual({
      content: "region starts outside the frame (160x90). Pick x < 160 and y < 90.",
      isError: true,
    });
  }, 30_000);

  test("trace_shape traces a hexagon from an image asset back into polygon points", async () => {
    const png = join(dir, "hexagon.png");
    const canvas = createCanvas(320, 180);
    const g = canvas.getContext("2d");
    g.fillStyle = "#101418";
    g.fillRect(0, 0, 320, 180);
    g.fillStyle = "#e0302a";
    g.beginPath();
    for (let i = 0; i < 6; i++)
      g.lineTo(160 + 60 * Math.cos((i * Math.PI) / 3), 90 + 60 * Math.sin((i * Math.PI) / 3));
    g.closePath();
    g.fill();
    writeFileSync(png, canvas.toBuffer("image/png"));
    const style = {
      ...DEFAULT_STYLE_PRESET,
      colour: {
        ...DEFAULT_STYLE_PRESET.colour,
        palette: { ...DEFAULT_STYLE_PRESET.colour.palette, accent: "#e0302a" },
      },
    };
    const { call, journal } = setup({ style });
    const logo = id(6);
    await call("edit_timeline", {
      commands: [
        { type: "addAsset", asset: { id: logo, name: "logo", path: png, media: "image" } },
      ],
    });
    const region = { x: 80, y: 10, width: 160, height: 160 };
    const args = { assetId: logo, seconds: 0, region };
    type Traced = { shapes: { geometry: { points: [number, number][] } }[]; iou: number };
    for (const colour of ["#e0302a", "accent"]) {
      const result = await call("trace_shape", { ...args, colour });
      expect(result.isError).toBeUndefined();
      const traced = JSON.parse(result.content) as Traced;
      expect(traced.shapes).toHaveLength(1);
      expect(traced.iou).toBeGreaterThanOrEqual(0.9);
      const { geometry } = traced.shapes[0]!;
      expect(shapeGeometrySchema.safeParse({ type: "polygon", ...geometry }).success).toBe(true);
      // Permille of the whole frame: the hexagon spans x 100-220 of 320.
      expect(Math.min(...geometry.points.map((p) => p[0]))).toBeCloseTo(312, -1);
    }
    const none = await call("trace_shape", { ...args, colour: "#00ff00" });
    expect(none.isError).toBe(true);
    expect(none.content).toContain("No #00ff00 shape in the region. Try the exact colour");
    journal.close();
  }, 30_000);

  // A 16x16 red square dropping 40 px over frames 2 to 7, then lying still.
  const dropTop = (f: number) => 10 + Math.round(40 * Math.min(1, Math.max(0, f - 2) / 5) ** 2);
  type Row = [frame: number, x: number, y: number, w: number, h: number, dx: number, dy: number];
  const followRows = (content: string) =>
    content
      .split("frame x y w h dx dy\n")[1]!
      .split("\n")
      .map((line) => line.split(" ").map(Number) as Row);

  test("trace_shape follows an object through a video asset", async () => {
    const { ffmpeg: exe } = await resolveTools(DEFAULT_BUILD, toolsDir);
    const raw = join(dir, "drop.rgb");
    const video = join(dir, "drop.mp4");
    const rgb = new Uint8Array(160 * 90 * 3 * 20).fill(16);
    for (let f = 0; f < 20; f++)
      for (let y = dropTop(f); y < dropTop(f) + 16; y++)
        for (let x = 60; x < 76; x++) rgb.set([224, 48, 42], ((f * 90 + y) * 160 + x) * 3);
    writeFileSync(raw, rgb);
    const input = ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "160x90", "-r", "15", "-i", raw];
    const codec = ["-c:v", "libx264", "-qp", "8", "-pix_fmt", "yuv420p", "-y", video];
    await runFfmpeg(exe, [...input, ...codec], { label: "drop fixture" });
    const { call, journal } = setup();
    const drop = id(6);
    await call("edit_timeline", {
      commands: [
        { type: "addAsset", asset: { id: drop, name: "drop", path: video, media: "video" } },
      ],
    });
    const region = { x: 40, y: 0, width: 60, height: 90 };
    const args = { assetId: drop, region, colour: "#e0302a" };
    const result = await call("trace_shape", { ...args, range: { inFrame: 1, outFrame: 20 } });
    expect(result.isError).toBeUndefined();
    expect(result.content).toStartWith("drop frames 1-19 at 15 fps.");
    expect(result.content).toContain("lands and rests 7.");
    expect(result.content).toContain("runs at 30 fps: multiply frame counts by 2");
    const rows = followRows(result.content);
    expect(rows.map((r) => r[0])).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
    for (const [f, x, y] of rows) {
      expect(Math.abs((x * 160) / 1000 - 68)).toBeLessThan(1);
      expect(Math.abs((y * 90) / 1000 - dropTop(f) - 8)).toBeLessThan(1);
    }

    const error = async (input: Record<string, unknown>) => {
      const failure = await call("trace_shape", { ...args, ...input });
      expect(failure.isError).toBe(true);
      return failure.content;
    };
    const range = { inFrame: 0, outFrame: 10 };
    const one = "Pass seconds (one frame) or range (follow), exactly one of them.";
    expect(await error({})).toBe(one);
    expect(await error({ range, seconds: 0 })).toBe(one);
    expect(await error({ seconds: 0, assetId: undefined })).toBe(
      "seconds needs assetId. For the draft, pass range.",
    );
    expect(await error({ range: { inFrame: 0, outFrame: 400 } })).toContain("the limit is 240");
    expect(await error({ range, region: { ...region, x: 160 } })).toContain(
      "region starts outside the frame (160x90)",
    );
    expect(await error({ range, colour: "#00ff00" })).toContain("No #00ff00 object in the region");
    journal.close();
  }, 30_000);

  test("trace_shape follows an object in the draft, on timeline frames and sequence pixels", async () => {
    const { call, journal } = setup();
    await call("edit_timeline", {
      commands: [
        {
          type: "addTrack",
          sequenceId: SEQ,
          index: 0,
          track: {
            id: id(40),
            kind: "graphics",
            items: [
              {
                id: id(41),
                kind: "graphics",
                range: { in: t(0), out: t(40) },
                transform,
                layers: [
                  {
                    kind: "shape",
                    geometry: { type: "ellipse", centre: [500, 300], rx: 100, ry: 100 },
                    fill: "#ff0000",
                    stroke: "#ff0000",
                    strokeWidthPermille: 1,
                  },
                ],
                keyframes: [
                  { property: "positionYPermille", frame: 10, value: 0, easing: "linear" },
                  { property: "positionYPermille", frame: 20, value: 400 },
                ],
              },
            ],
          },
        },
      ],
    });
    const result = await call("trace_shape", {
      region: { x: 40, y: 0, width: 80, height: 90 },
      range: { inFrame: 8, outFrame: 32 },
      colour: "#ff0000",
    });
    expect(result.content).toStartWith("draft r1 frames 8-31 at 30 fps.");
    expect(result.content).toContain("lands and rests 20.");
    const rows = followRows(result.content);
    expect(rows).toHaveLength(24);
    // Within 1 px of 90; dy is the offset from where it ends, as a position key wants it.
    for (const [f, , y, , , dx, dy] of rows) {
      const offset = 400 * Math.min(1, Math.max(0, f - 10) / 10);
      expect(Math.abs(y - 300 - offset)).toBeLessThan(12);
      expect(Math.abs(dy - (offset - 400))).toBeLessThan(15);
      expect(Math.abs(dx)).toBeLessThan(5);
    }
    journal.close();
  }, 30_000);

  test("a still JPEG reads at 0 s, and a time past a video's end is still an error", async () => {
    const jpg = join(dir, "still.jpg");
    const canvas = createCanvas(1280, 720);
    const g = canvas.getContext("2d");
    g.fillStyle = "#101418";
    g.fillRect(0, 0, 1280, 720);
    g.fillStyle = "#e0302a";
    g.fillRect(400, 160, 480, 400);
    const bytes = canvas.toBuffer("image/jpeg");
    // FFmpeg only drops the frame on a seek when the JPEG is larger than its first 2 KB probe.
    expect(bytes.length).toBeGreaterThan(2_048);
    writeFileSync(jpg, bytes);
    const { call } = setup();
    const still = id(7);
    await call("edit_timeline", {
      commands: [
        { type: "addAsset", asset: { id: still, name: "still", path: jpg, media: "image" } },
      ],
    });
    const seen = await call("view_frames", {
      source: { kind: "asset", assetId: still, seconds: [0] },
    });
    const traced = await call("trace_shape", {
      assetId: still,
      seconds: 0,
      region: { x: 300, y: 100, width: 680, height: 520 },
      colour: "#e0302a",
    });
    expect([seen, traced].filter((r) => r.isError).map((r) => r.content)).toEqual([]);
    expect(seen.images).toHaveLength(1);
    const late = await call("view_frames", {
      source: { kind: "asset", assetId: CLIP, seconds: [5] },
    });
    expect(late.isError).toBe(true);
    expect(late.images).toBeUndefined();
    expect(late.content).toContain("No frame at 5 s");

    const png = join(dir, "still.png");
    writeFileSync(png, canvas.toBuffer("image/png"));
    const broken = join(dir, "broken.png");
    writeFileSync(broken, "not an image");
    await call("edit_timeline", {
      commands: [
        { type: "addAsset", asset: { id: id(8), name: "png", path: png, media: "image" } },
        { type: "addAsset", asset: { id: id(9), name: "broken", path: broken, media: "image" } },
      ],
    });
    const latePng = await call("view_frames", {
      source: { kind: "asset", assetId: id(8), seconds: [1] },
    });
    expect(latePng.isError).toBe(true);
    expect(latePng.content).toContain("No frame at 1 s");
    // A corrupt file keeps its own error.
    const corrupt = await call("view_frames", {
      source: { kind: "asset", assetId: id(9), seconds: [0] },
    });
    expect(corrupt.isError).toBe(true);
    expect(corrupt.content).not.toContain("No frame at");
  }, 30_000);

  test("view_frames keeps to the image budget", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_exe, args) => {
      calls.push(args);
      writeFileSync(args.at(-1)!, new Uint8Array([0xff, 0xd8, 0xff]));
    };
    const { call, tools } = setup({ run, maxImagesPerRun: 2 });
    expect(tools.find((tool) => tool.name === "view_frames")!.description).toContain("2 per run");
    const first = await call("view_frames", {
      source: { kind: "asset", assetId: CLIP, seconds: [0, 0.5, 0.9] },
      region: { x: 40, y: 20, width: 80, height: 45 },
    });
    expect(first.images).toHaveLength(2);
    expect(first.content).toBe(
      "asset clip at 0 s, 0.5 s, zoomed. 0 images left this run; the rest were over budget.",
    );
    expect(calls[0]).toContain(
      "crop=80:45:40:20,scale=768:768:force_original_aspect_ratio=decrease:out_color_matrix=bt601:flags=bicubic+accurate_rnd,format=yuvj444p|yuvj422p|yuvj420p",
    );
    const second = await call("view_frames", {
      source: { kind: "asset", assetId: CLIP, seconds: [0] },
    });
    expect(second).toEqual({
      content: "Image budget used (2 per run). Use measure or read_transcript instead.",
      isError: true,
    });
  });

  test("full-size view_frames keeps its name, text and inputs, and returns export frames", async () => {
    // One solid colour per frame, taller than a draft's 540 px.
    const project = startProject();
    const journal = openJournal(":memory:");
    journal.createProject({
      ...project,
      sequences: [{ ...project.sequences[0]!, width: 600, height: 800 }],
    });
    const plain = setup();
    const { tools, call, work } = setup({ journal, fullSizeFrames: true });
    const listed = (tools: AgentTool[]) =>
      tools.map((tool) => [tool.name, tool.description, z.toJSONSchema(tool.parameters)]);
    expect(listed(tools)).toEqual(listed(plain.tools));

    await call("edit_timeline", { commands: [fills(3)] });
    // Pinned: a busy GPU made these tiny exports take seconds.
    await ffmpeg.chooseEncoder({ settings: { encoder: "libx264" }, toolsDir, log: () => {} });
    const seen = await call("view_frames", {
      source: { kind: "draft", frames: [0, 2] },
    });
    ffmpeg.resetEncoderChoice();
    expect(seen.content).toBe("draft r1 frames 0, 2, full size. 18 images left this run.");
    const images = seen.images as { data: string }[];
    for (const [n, hex] of [BARS[0]!, BARS[2]!].entries()) {
      const { size, rgb } = await colourAt(images[n]!.data);
      expect(size).toEqual([600, 800]);
      near(rgb, hex);
    }
    // No draft was rendered for it.
    expect(existsSync(join(work, "drafts"))).toBe(false);
    const past = await call("view_frames", {
      source: { kind: "draft", frames: [3] },
    });
    expect(past.content).toBe("Frame 3 is past the end (3 frames). Pick frames below 3.");
    journal.close();
  }, 30_000);

  test("view_frames after an edit renders short ranges, not the whole draft", async () => {
    const { call, work } = setup();
    const drafts = join(work, "drafts", PROJECT);
    await call("edit_timeline", { commands: [fills(90)] });
    const past = await call("view_frames", { source: { kind: "draft", frames: [3, 90] } });
    expect(past.content).toBe("Frame 90 is past the end (90 frames). Pick frames below 90.");
    expect(existsSync(drafts)).toBe(false);
    // The last frame first, so order and each range's own start both matter.
    const seen = await call("view_frames", { source: { kind: "draft", frames: [89, 3, 4] } });
    expect(seen.content).toBe(
      "draft r1 frames 89, 3, 4 (range drafts 88-90, 3-5). 17 images left this run.",
    );
    const images = seen.images as { data: string }[];
    expect(images).toHaveLength(3);
    for (const [n, frame] of [89, 3, 4].entries())
      near((await colourAt(images[n]!.data)).rgb, BARS[frame % BARS.length]!);
    const files = readdirSync(drafts).filter((file) => file.endsWith(".mp4"));
    expect(files.map((file) => file.match(/-f\d+-\d+\.mp4$/)?.[0]).sort()).toEqual([
      "-f3-5.mp4",
      "-f88-90.mp4",
    ]);
  }, 30_000);

  test("view_frames says a region is ignored on a contact sheet", async () => {
    const { call } = setup();
    const sheet = await call("view_frames", {
      source: { kind: "sheet", assetId: CLIP },
      region: { x: 40, y: 20, width: 80, height: 45 },
    });
    expect(sheet.images).toHaveLength(1);
    expect(sheet.content).not.toContain(", zoomed");
    expect(sheet.content).toContain("region ignored: use seconds to zoom");
  }, 30_000);

  test("view_frames budget holds across concurrent calls", async () => {
    const run: Runner = async (_exe, args) => {
      await Bun.sleep(5);
      writeFileSync(args.at(-1)!, new Uint8Array([0xff, 0xd8, 0xff]));
    };
    const { call } = setup({ run, maxImagesPerRun: 2 });
    const source = { kind: "asset", assetId: CLIP, seconds: [0, 0.5] };
    const results = await Promise.all([
      call("view_frames", { source }),
      call("view_frames", { source }),
    ]);
    expect(results.reduce((n, r) => n + (r.images?.length ?? 0), 0)).toBe(2);
  });

  test("a render_draft range past the end or backwards says how to fix it", async () => {
    const { call } = setup();
    await call("edit_timeline", { commands: placeClip() });
    const past = await call("render_draft", { range: { inFrame: 0, outFrame: 100_000 } });
    expect(past.isError).toBe(true);
    expect(past.content).toMatch(
      /^Range out 100000 is past the end \(\d+ frames\)\. Use \d+ or less\.$/,
    );
    const backwards = await call("render_draft", { range: { inFrame: 9, outFrame: 3 } });
    expect(backwards).toEqual({ content: "Range in 9 must be below out 3.", isError: true });
  });

  test("concurrent render_draft calls share one render and the same file", async () => {
    const { call } = setup();
    await call("edit_timeline", { commands: placeClip() });
    const results = await Promise.all([call("render_draft", {}), call("render_draft", {})]);
    expect(results.filter((r) => r.isError)).toEqual([]);
    const paths = results.map((r) => r.content.match(/^Draft r1: (.*?\.mp4),/)?.[1]);
    expect(paths[0]).toBeString();
    expect(paths[1]).toBe(paths[0]);
    expect(results.filter((r) => r.content.includes(", reused."))).toHaveLength(1);
    expect(results.flatMap((r) => r.images ?? [])).toHaveLength(1);
  }, 30_000);

  test("render_draft sends one sheet per draft with no image allowance, cells matching their frames", async () => {
    const { call, journal } = setup({ maxImagesPerRun: 0 });
    // Every frame its own colour, so a cell one frame off shows the wrong one.
    await call("edit_timeline", { commands: [fills(40)] });
    const range = { inFrame: 10, outFrame: 30 };
    const first = await call("render_draft", { range });
    expect(first.isError).toBeUndefined();
    expect(first.images).toHaveLength(1);
    const frames = first.content
      .match(/Sheet, left to right, top to bottom: frames ([\d, ]+)\.$/)![1]!
      .split(", ")
      .map(Number);
    expect(frames).toEqual(sheetFrames(20).map((n) => n + 10));
    const { data, mimeType } = first.images![0] as { data: string; mimeType: string };
    expect(mimeType).toBe("image/jpeg");
    const sheet = await loadImage(Buffer.from(data, "base64"));
    expect(sheet.width).toBe(1568);
    const ctx = createCanvas(sheet.width, sheet.height).getContext("2d");
    ctx.drawImage(sheet, 0, 0);
    const seen = frames.map((_, i) => {
      const x = ((i % 4) + 0.5) * (sheet.width / 4);
      const y = (Math.floor(i / 4) + 0.5) * (sheet.height / 4);
      const px = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
      const off = (hex: string) => rgbOf(hex).reduce((n, v, k) => n + Math.abs(v - px[k]!), 0);
      return [...BARS].sort((a, b) => off(a) - off(b))[0];
    });
    expect(seen).toEqual(frames.map((f) => BARS[f % BARS.length]));

    const again = await call("render_draft", { range });
    expect(again.images).toBeUndefined();
    expect(again.content).toEndWith("reused. Sheet already sent for this draft.");
    const other = await call("render_draft", { range: { inFrame: 30, outFrame: 33 } });
    expect(other.images).toHaveLength(1);
    expect(other.content).toEndWith("frames 30, 31, 32.");
    await call("edit_timeline", {
      commands: [
        { type: "setProperty", target: "project", id: PROJECT, key: "name", value: "Edited" },
      ],
    });
    expect((await call("render_draft", { range })).images).toHaveLength(1);
    const view = await call("view_frames", { source: { kind: "draft", frames: [12] } });
    expect(view).toEqual({
      content:
        "Image budget used (0 per run). render_draft still returns a sheet for a new draft or range.",
      isError: true,
    });
    journal.close();
  }, 30_000);

  test("a draft sheet leaves the allowance alone, and a failed one is a note, then retried", async () => {
    let fail: (() => void) | null = () => {
      throw new Error("ffmpeg exited 1: no space left\nfull stderr here");
    };
    const run: Runner = async (exe, args, options) => {
      if (options.label === "draft sheet") fail?.();
      return runFfmpeg(exe, args, options);
    };
    const { call, journal } = setup({ run, maxImagesPerRun: 1 });
    await call("edit_timeline", { commands: [fills(3)] });
    const failed = await call("render_draft", {});
    expect(failed.isError).toBeUndefined();
    expect(failed.images).toBeUndefined();
    expect(failed.content).toMatch(
      /^Draft r1: .*\. No sheet \(ffmpeg exited 1: no space left\)\.$/,
    );
    const stop = new AbortController();
    fail = () => stop.abort();
    expect(await call("render_draft", {}, stop.signal)).toEqual({
      content: "ffmpeg draft sheet cancelled",
      isError: true,
    });
    fail = null;
    expect((await call("render_draft", {})).images).toHaveLength(1);
    const view = await call("view_frames", { source: { kind: "draft", frames: [1] } });
    expect(view.images).toHaveLength(1);
    journal.close();
  }, 30_000);

  test("render_draft notes corners on a curve, fresh or reused, only in the frames it covers", async () => {
    const { call, journal } = setup();
    const curve = Array.from({ length: 10 }, (_, i) => {
      const a = (i * Math.PI) / 5;
      return [Math.round(500 + 250 * Math.cos(a)), Math.round(500 + 444 * Math.sin(a))];
    });
    const layer = {
      kind: "shape",
      geometry: { type: "polygon", points: curve },
      stroke: "#ffffff",
      strokeWidthPermille: 10,
    };
    const { track, ...add } = fills(12);
    const items = track.items.map((item, f) => (f === 8 ? { ...item, layers: [layer] } : item));
    const edit = await call("edit_timeline", {
      commands: [{ ...add, track: { ...track, items } }],
    });
    expect(edit.isError).toBeUndefined();
    const note = `Notes: Frames 8-8: the outline of item ${id(108)} shows corners, up to 2.0 px off a smooth curve. Fine if meant. Sheet`;
    const fresh = await call("render_draft", {});
    expect(fresh.content).toContain("rendered in");
    expect(fresh.content).toContain(note);
    const reused = await call("render_draft", {});
    expect(reused.content).toContain("reused.");
    expect(reused.content).toContain(note);
    const away = await call("render_draft", { range: { inFrame: 0, outFrame: 8 } });
    expect(away.content).not.toContain("Notes:");
    journal.close();
  }, 30_000);

  test("render_draft says when an export will add motion blur, and only then", async () => {
    const line = "Drafts show no motion blur; exports do.";
    const off = {
      ...DEFAULT_STYLE_PRESET,
      motion: { ...DEFAULT_STYLE_PRESET.motion, blurSamples: 1 },
    };
    const slide = {
      keyframes: [
        { property: "positionXPermille", frame: 0, value: 0 },
        { property: "positionXPermille", frame: 2, value: 200 },
      ],
    };
    const reply = async (item: object, style = DEFAULT_STYLE_PRESET) => {
      const { call, journal } = setup({ style });
      const edit = await call("edit_timeline", {
        commands: [fills(1, { range: { in: t(0), out: t(3) }, ...item })],
      });
      expect(edit.isError).toBeUndefined();
      const { content } = await call("render_draft", {});
      expect(content).toStartWith("Draft r1:");
      journal.close();
      return content;
    };
    expect(await reply(slide)).toContain(`. ${line} Sheet`);
    expect(await reply({})).not.toContain(line);
    expect(await reply({ ...slide, motionBlur: false })).not.toContain(line);
    expect(await reply(slide, off)).not.toContain(line);
  }, 30_000);

  test("sheetFrames spreads distinct frames and keeps both ends", () => {
    for (const count of [1, 5, 16, 17, 150]) {
      const frames = sheetFrames(count);
      expect(frames).toHaveLength(Math.min(16, count));
      expect(frames[0]).toBe(0);
      expect(frames.at(-1)).toBe(count - 1);
      expect(frames.every((f, i) => i === 0 || f > frames[i - 1]!)).toBe(true);
    }
  });

  test("undo reverts this run's steps and stops at the user's edit", async () => {
    const { journal, call } = setup();
    const edit = (actor: "user" | "agent", label: string, name: string, runId?: string) =>
      journal.apply(PROJECT, {
        baseRevision: journal.load(PROJECT).revision,
        commands: [
          { type: "setProperty", target: "project", id: PROJECT, key: "name", value: name },
        ],
        actor,
        label,
        ...(runId ? { runId } : {}),
      });
    edit("agent", "rename 1", "A", "run-1");
    edit("user", "user rename", "B");
    edit("agent", "rename 2", "C", "run-1");
    const undone = await call("undo", { steps: 5 });
    expect(undone.content).toBe('Undid 1 step. Revision 4. Stopped at "user rename" by the user.');
    expect(journal.load(PROJECT).project.name).toBe("B");
  });

  test("a fake model punches in on a jump cut with zero asks, and undo restores it", async () => {
    const { journal, tools } = setup();
    const asked: AskRequest[] = [];
    const policy = createPolicy({
      tools,
      projectId: PROJECT,
      roots: [dir],
      budget: { get: journal.budget, charge: journal.charge },
      ask: async (request) => {
        asked.push(request);
        return false;
      },
    });
    const call = (name: string, input: Record<string, unknown> = {}): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const fake = createFakeClaudeCode([
      call("edit_timeline", { commands: placeClip() }),
      {
        text: "Punched in.",
        ...call("punch_in", { sequenceId: SEQ, trackId: id(20), cutFrames: [10, 20] }),
      },
    ]);
    const result = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: dir,
      system: VIDEO_AGENT_PROMPT,
      prompt: "Punch in on the jump cuts.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });
    const run = fake.runs[0]!;
    expect(result.ok).toBe(true);
    expect(asked).toEqual([]);
    expect(run.toolResults.filter((r) => r.isError)).toEqual([]);
    const item = () => {
      const placed = journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items[0]!;
      if (placed.kind !== "video") throw new Error("expected the video item");
      return placed;
    };
    const scaleX = item().keyframes!.filter((k) => k.property === "scaleXPermille");
    expect(scaleX.map((k) => [k.frame, k.value])).toEqual([
      [0, 1_000],
      [10, 1_100],
      [20, 1_000],
    ]);
    const undone = await tools
      .find((tool) => tool.name === "undo")!
      .execute({ steps: 1 }, { signal: new AbortController().signal });
    expect(String(undone)).toStartWith("Undid 1 step.");
    expect(item().keyframes ?? []).toEqual([]);
    journal.close();
  });

  test("motion_preset keys an entrance as one undo step, and errors name the fix", async () => {
    const { call, journal } = setup();
    await call("edit_timeline", { commands: placeClip(30) });
    const done = await call("motion_preset", { sequenceId: SEQ, itemId: id(30), entrance: "slam" });
    expect(done.content).toStartWith("Done.");
    const item = () => journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items[0]!;
    const keys = (item() as { keyframes?: { property: string }[] }).keyframes ?? [];
    // slam never leaves full opacity, so it keys none.
    expect(keys.some((k) => k.property === "scaleXPermille")).toBe(true);
    expect(keys.some((k) => k.property === "opacityPermille")).toBe(false);
    const short = await call("motion_preset", {
      sequenceId: SEQ,
      itemId: id(30),
      entrance: "cursorDrag",
      exit: "cursorDrag",
    });
    expect(short).toMatchObject({ isError: true });
    expect(short.content).toContain('set entrance or exit to "none"');
    const missing = await call("motion_preset", { sequenceId: SEQ, itemId: id(77) });
    expect(missing.content).toContain("Check the ids in read_project");
    expect((await call("undo", { steps: 1 })).content).toStartWith("Undid 1 step.");
    expect((item() as { keyframes?: unknown[] }).keyframes ?? []).toEqual([]);
    const noDraw = await call("motion_preset", { sequenceId: SEQ, itemId: id(30), stagger: 500 });
    expect(noDraw.content).toContain("set entrance or exit to drawOn");
    const line = {
      type: "line",
      points: [
        [100, 500],
        [900, 500],
      ],
    };
    await call("edit_timeline", {
      commands: [
        {
          type: "addTrack",
          sequenceId: SEQ,
          index: 0,
          track: { id: id(23), kind: "graphics", items: [] },
        },
        {
          type: "addItem",
          sequenceId: SEQ,
          trackId: id(23),
          index: 0,
          item: {
            id: id(33),
            kind: "graphics",
            range: { in: t(0), out: t(30) },
            transform,
            layers: [{ kind: "shape", geometry: line, stroke: "#ffffff", strokeWidthPermille: 10 }],
          },
        },
      ],
    });
    const graphic = () =>
      journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items[0] as Record<string, unknown>;
    const staggered = await call("motion_preset", {
      sequenceId: SEQ,
      itemId: id(33),
      entrance: "drawOn",
      exit: "none",
      stagger: 600,
    });
    expect(staggered.content).toStartWith("Done.");
    expect(graphic().drawStaggerPermille).toBe(600);
    expect((await call("undo", { steps: 1 })).content).toStartWith("Undid 1 step.");
    expect(graphic().drawStaggerPermille).toBeUndefined();
    expect(graphic().keyframes ?? []).toEqual([]);
    journal.close();
  });

  // Regression: the tool once forwarded a hand-picked slice of the preset and dropped the caption look.
  test("motion_preset moves a caption in the box of the run's style preset", async () => {
    const captionMoves = async (style: typeof DEFAULT_STYLE_PRESET) => {
      const { call, journal } = setup({ style });
      await call("edit_timeline", {
        commands: [
          {
            type: "addTrack",
            sequenceId: SEQ,
            index: 0,
            track: { id: id(22), kind: "caption", items: [] },
          },
          {
            type: "addItem",
            sequenceId: SEQ,
            trackId: id(22),
            index: 0,
            item: { id: id(32), kind: "caption", range: { in: t(0), out: t(60) }, text: "Hello" },
          },
        ],
      });
      const done = await call("motion_preset", {
        sequenceId: SEQ,
        itemId: id(32),
        entrance: "cursorDrag",
        exit: "none",
      });
      expect(done.content).toStartWith("Done.");
      const item = journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items[0]!;
      journal.close();
      return ((item as { keyframes?: { property: string }[] }).keyframes ?? []).filter(
        (k) => k.property === "positionYPermille",
      );
    };
    const top = {
      ...DEFAULT_STYLE_PRESET,
      captionLook: { ...DEFAULT_STYLE_PRESET.captionLook, position: "top" as const },
    };
    const bottom = await captionMoves(DEFAULT_STYLE_PRESET);
    expect(bottom.length).toBeGreaterThan(0);
    expect(await captionMoves(top)).not.toEqual(bottom);
  });

  test("a punch-in with nothing to zoom says why instead of a bare empty edit", async () => {
    const { call, journal } = setup();
    await call("edit_timeline", { commands: placeClip(30) });
    const none = await call("punch_in", { sequenceId: SEQ, trackId: id(20), cutFrames: [10, 11] });
    expect(none).toMatchObject({ isError: true });
    expect(none.content).toStartWith("Nothing to zoom:");
    journal.close();
  });

  test("read_transcript prices itself from the probed length, and nothing once cached", async () => {
    const { tools } = setup();
    const transcript = tools.find((tool) => tool.name === "read_transcript")!;
    expect(await transcript.costMicroUsd!({ assetId: CLIP })).toBe(
      Math.ceil((1 / 3600) * ASSEMBLYAI_MICRO_USD_PER_HOUR),
    );
    expect(await transcript.costMicroUsd!({ assetId: id(77) })).toBe(0);
  });

  test("a fake model cuts a transcript filler candidate with zero asks, and undo restores it", async () => {
    const { journal, tools, call: direct, work } = setup();
    // A false start, an "Um," and a 1.2 s gap; cached, so the transcript costs nothing.
    const w = (text: string, startMs: number, endMs: number) => ({ text, startMs, endMs });
    const transcript = {
      languageCode: "en",
      speechModel: "universal-2",
      text: "I went to the I went to the store. Um, it was closed.",
      words: [
        w("I", 0, 200),
        w("went", 250, 500),
        w("to", 550, 650),
        w("the", 700, 850),
        w("I", 1300, 1450),
        w("went", 1500, 1750),
        w("to", 1800, 1900),
        w("the", 1950, 2050),
        w("store.", 2100, 2600),
        w("Um,", 2650, 2900),
        w("it", 2950, 3050),
        w("was", 3100, 3300),
        w("closed.", 4500, 5000),
      ],
    };
    const cache = join(work, "cache", await sourceDigest(clip));
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, CACHE_FILES.transcript), JSON.stringify(transcript));
    const asked: AskRequest[] = [];
    const policy = createPolicy({
      tools,
      projectId: PROJECT,
      roots: [dir],
      budget: { get: journal.budget, charge: journal.charge },
      ask: async (request) => {
        asked.push(request);
        return false;
      },
    });
    const turn = (name: string, input: Record<string, unknown> = {}): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const cut = { sequenceId: SEQ, trackIds: [id(20), id(21)], startFrame: 79, endFrame: 87 };
    const fake = createFakeClaudeCode([
      turn("edit_timeline", { commands: placeClip(150) }),
      turn("read_transcript", { assetId: CLIP, candidates: true, itemId: id(30) }),
      {
        text: "Cut the um.",
        ...turn("edit_timeline", { commands: [{ type: "rippleDelete", ...cut }] }),
      },
    ]);
    const result = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: dir,
      system: VIDEO_AGENT_PROMPT,
      prompt: "Cut the fillers.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });
    const run = fake.runs[0]!;
    expect(result.ok).toBe(true);
    expect(asked).toEqual([]);
    expect(run.toolResults.filter((r) => r.isError)).toEqual([]);
    const advice = run.toolResults[1]!.text;
    expect(advice).toContain("Candidates (advice; nothing is cut)");
    expect(advice).toContain('retake f0-f39 "I went to the"');
    expect(advice).toContain('filler f79-f87 "um"');
    expect(advice).toContain("pause f104-f130");
    expect(advice).toContain("Fillers in the asset: 1, 0.3 s; um 1.");
    expect(advice).not.toMatch(/score|reason/i);
    const video = () => journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items;
    expect(video().map((i) => [i.range.in.value, i.range.out.value])).toEqual([
      [0, 79],
      [79, 142],
    ]);
    expect((await direct("undo", { steps: 1 })).content).toStartWith("Undid 1 step.");
    expect(video().map((i) => [i.range.in.value, i.range.out.value])).toEqual([[0, 150]]);

    const snapped = await direct("read_transcript", {
      assetId: CLIP,
      itemId: id(30),
      snapFrames: [80, 0],
    });
    expect(snapped.content).toContain("f80 → f79 word_start");
    expect(snapped.content).toContain("f0 stays (already on a word edge)");
    const noItem = await direct("read_transcript", { assetId: CLIP, snapFrames: [80] });
    expect(noItem).toEqual({
      content: "snapFrames needs itemId: pass the item placing this asset.",
      isError: true,
    });
    const unknown = await direct("read_transcript", {
      assetId: CLIP,
      candidates: true,
      itemId: id(77),
    });
    expect(unknown).toMatchObject({
      isError: true,
      content: `No item ${id(77)}. Check the ids in read_project.`,
    });
    const seconds = await direct("read_transcript", { assetId: CLIP, candidates: true });
    expect(seconds.content).toContain('filler 2.65-2.90s "um"');
    journal.close();
  }, 30_000);

  test("a fake model splits on a downbeat from analyse_music with zero asks, and undo restores it", async () => {
    const { journal, tools, call: direct, work } = setup();
    // Cached like the transcript test, so no model runs: 120 BPM, downbeats every 2 s.
    const cache = join(work, "cache", await sourceDigest(clip));
    mkdirSync(cache, { recursive: true });
    const beats = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5];
    writeFileSync(
      join(cache, CACHE_FILES.beats),
      JSON.stringify({ beats, downbeats: [0, 2, 4], tempoBpm: 120, device: "cpu" }),
    );
    writeFileSync(
      join(cache, CACHE_FILES.music),
      JSON.stringify({
        tone: {
          class: "tonal",
          key: { tonic: "A", mode: "minor", confidence: 0.81 },
          tempo: { bpm: 119.8, confidence: 0.9 },
        },
        onsetsUs: [],
        sectionsUs: [2_000_000],
      }),
    );
    const asked: AskRequest[] = [];
    const policy = createPolicy({
      tools,
      projectId: PROJECT,
      roots: [dir],
      budget: { get: journal.budget, charge: journal.charge },
      ask: async (request) => {
        asked.push(request);
        return false;
      },
    });
    const turn = (name: string, input: Record<string, unknown> = {}): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const split = (itemId: string) => ({ type: "splitItem", sequenceId: SEQ, itemId, frame: 60 });
    const fake = createFakeClaudeCode([
      turn("edit_timeline", { commands: placeClip(150) }),
      turn("analyse_music", { assetId: CLIP, itemId: id(30) }),
      {
        text: "Cut on the downbeat.",
        ...turn("edit_timeline", { commands: [split(id(30)), split(id(31))] }),
      },
    ]);
    const result = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: dir,
      system: VIDEO_AGENT_PROMPT,
      prompt: "Cut on the music.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });
    const run = fake.runs[0]!;
    expect(result.ok).toBe(true);
    expect(asked).toEqual([]);
    expect(run.toolResults.filter((r) => r.isError)).toEqual([]);
    const read = run.toolResults[1]!.text;
    expect(read).toStartWith(
      `Tempo 120 BPM, 10 beats, 3 downbeats, key A minor (0.81); sections f60. 10 beats in range, sequence ${SEQ} frames:`,
    );
    expect(read).toContain("\nf60 *\n");
    expect(read).toContain("\nf75\n");
    const video = () => journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items;
    expect(video().map((i) => [i.range.in.value, i.range.out.value])).toEqual([
      [0, 60],
      [60, 150],
    ]);
    expect((await direct("undo", { steps: 1 })).content).toStartWith("Undid 1 step.");
    expect(video().map((i) => [i.range.in.value, i.range.out.value])).toEqual([[0, 150]]);

    const paged = await direct("analyse_music", { assetId: CLIP, fromS: 1, limit: 3 });
    expect(paged.content).toEndWith(
      "8 beats in range, source seconds:\n1.00\n1.50\n2.00 *\nMore: call again with fromS 2.50.",
    );
    journal.close();
  });

  test("read_transcript maps candidates and snaps through a stretched audio item's timeRatio", async () => {
    const { journal, call: direct, work } = setup();
    const w = (text: string, startMs: number, endMs: number) => ({ text, startMs, endMs });
    const words = [
      w("I", 0, 200),
      w("went", 250, 500),
      w("to", 550, 650),
      w("the", 700, 850),
      w("I", 1300, 1450),
      w("went", 1500, 1750),
      w("to", 1800, 1900),
      w("the", 1950, 2050),
      w("store.", 2100, 2600),
      w("Um,", 2650, 2900),
      w("it", 2950, 3050),
      w("was", 3100, 3300),
      w("closed.", 4500, 5000),
    ];
    const cache = join(work, "cache", await sourceDigest(clip));
    mkdirSync(cache, { recursive: true });
    writeFileSync(
      join(cache, CACHE_FILES.transcript),
      JSON.stringify({ languageCode: "en", speechModel: "universal-2", text: "", words }),
    );
    const commands = placeClip(400);
    const audio = commands[3] as Extract<Command, { type: "addItem" }>;
    if (audio.item.kind !== "audio") throw new Error("placeClip's second item is audio");
    audio.item = { ...audio.item, range: { in: t(10), out: t(400) }, timeRatio: 2 };
    expect((await direct("edit_timeline", { commands })).isError).toBeFalsy();
    const read = await direct("read_transcript", {
      assetId: CLIP,
      itemId: id(31),
      candidates: true,
      fromS: 2.5,
      toS: 3,
      snapFrames: [170],
    });
    // Source frames 79-87 at 30 fps land at 10 + 2 * frame.
    expect(read.content).toContain('filler f168-f184 "um"');
    expect(read.content).not.toContain("retake");
    expect(read.content).not.toContain("pause f");
    expect(read.content).toContain("f170 → f168 word_start");
    journal.close();
  });

  test("analyse_music maps beats through a stretched audio item's timeRatio", async () => {
    const { journal, call: direct, work } = setup();
    const cache = join(work, "cache", await sourceDigest(clip));
    mkdirSync(cache, { recursive: true });
    const beats = [0, 1, 2, 3, 4];
    writeFileSync(
      join(cache, CACHE_FILES.beats),
      JSON.stringify({ beats, downbeats: [0, 2, 4], tempoBpm: 60, device: "cpu" }),
    );
    writeFileSync(
      join(cache, CACHE_FILES.music),
      JSON.stringify({ tone: null, onsetsUs: [], sectionsUs: [2_000_000] }),
    );
    const commands = placeClip(250);
    const audio = commands[3] as Extract<Command, { type: "addItem" }>;
    if (audio.item.kind !== "audio") throw new Error("placeClip's second item is audio");
    audio.item = {
      ...audio.item,
      range: { in: t(10), out: t(250) },
      sourceIn: t(30),
      timeRatio: 2,
    };
    expect((await direct("edit_timeline", { commands })).isError).toBeFalsy();
    const read = (await direct("analyse_music", { assetId: CLIP, itemId: id(31) })).content;
    // Source 2.0 s = frame 60, so in + 2 * (60 - sourceIn) = 10 + 60.
    expect(read).toContain("sections f70.");
    expect(read).toEndWith(`4 beats in range, sequence ${SEQ} frames:\nf10\nf70 *\nf130\nf190 *`);
    journal.close();
  });

  test("export_video writes the MP4 and its captions beside it, never overwriting", async () => {
    const folder = join(dir, "export-project");
    const { call, journal } = setup({ projectFolder: folder });
    const choose = spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({
      encoder: "libx264",
      build: DEFAULT_BUILD,
      tools: await resolveTools(DEFAULT_BUILD, toolsDir),
      results: [],
    });
    try {
      expect((await call("edit_timeline", { commands: placeClip() })).isError).toBeUndefined();
      const bare = await call("export_video", { name: "plain" });
      expect(bare.content).toStartWith(
        `Exported ${join(folder, "exports", "plain.mp4")}, 160x90, 1 s, libx264`,
      );
      expect(bare.content).not.toContain("Captions");
      expect(existsSync(join(folder, "exports", "plain.srt"))).toBe(false);
      const captions: Command[] = [
        {
          type: "addTrack",
          sequenceId: SEQ,
          index: 2,
          track: { id: id(22), kind: "caption", items: [] },
        },
        {
          type: "addItem",
          sequenceId: SEQ,
          trackId: id(22),
          index: 0,
          item: {
            id: id(32),
            kind: "caption",
            range: { in: t(3), out: t(27) },
            text: "Hello there.",
          },
        },
      ];
      expect((await call("edit_timeline", { commands: captions })).isError).toBeUndefined();
      // An earlier export already holds the default name, so this one takes -2 and leaves it be.
      const earlier = join(folder, "exports", "Demo-160x90.mp4");
      writeFileSync(earlier, "earlier");
      const result = await call("export_video", {});
      const mp4 = join(folder, "exports", "Demo-160x90-2.mp4");
      const srt = join(folder, "exports", "Demo-160x90-2.srt");
      expect(result.content).toStartWith(`Exported ${mp4}`);
      expect(result.content).toContain(`Captions: ${srt}.`);
      expect(readFileSync(srt, "utf8")).toBe("1\n00:00:00,100 --> 00:00:00,900\nHello there.\n");
      expect(readFileSync(earlier, "utf8")).toBe("earlier");
    } finally {
      choose.mockRestore();
      journal.close();
    }
  }, 30_000);

  test("make_captions builds cues from the cached transcript, refits in place, and undoes in one step", async () => {
    const { journal, call, work } = setup();
    const args = { sequenceId: SEQ, trackId: id(40), itemIds: [id(30)] };
    await call("edit_timeline", { commands: placeClip(120) });
    const missing = await call("make_captions", args);
    expect(missing.isError).toBe(true);
    expect(missing.content).toContain("Call read_transcript on it first.");

    const w = (text: string, startMs: number, endMs: number) => ({ text, startMs, endMs });
    const words = [
      w("Hello", 0, 300),
      w("there", 350, 600),
      w("everyone.", 650, 1100),
      w("This", 1800, 2000),
      w("is", 2050, 2150),
      w("a", 2200, 2250),
      w("caption", 2300, 2700),
      w("test.", 2750, 3200),
    ];
    const cache = join(work, "cache", await sourceDigest(clip));
    mkdirSync(cache, { recursive: true });
    const transcript = { languageCode: "en", speechModel: "universal-2", text: "", words };
    writeFileSync(join(cache, CACHE_FILES.transcript), JSON.stringify(transcript));

    const cues = () =>
      journal.load(PROJECT).project.sequences[0]!.tracks.find((tr) => tr.id === id(40))?.items ??
      [];
    const made = await call("make_captions", args);
    expect(made.content).toMatch(/^Added \d+ caption cues on track /);
    const first = cues();
    expect(first.length).toBeGreaterThan(0);
    const text = first.map((c) => (c.kind === "caption" ? c.text : "")).join(" ");
    expect(text.replace(/\s+/g, " ")).toBe(words.map((x) => x.text).join(" "));
    const again = await call("make_captions", args);
    expect(again.content).toContain(`replacing ${first.length}`);
    expect(cues()).toEqual(first);
    expect((await call("undo", { steps: 2 })).content).toStartWith("Undid 2 steps.");
    expect(cues()).toEqual([]);

    const videoTrack = await call("make_captions", { ...args, trackId: id(20) });
    expect(videoTrack.isError).toBe(true);
    expect(videoTrack.content).toContain("is a video track");
    journal.close();
  });

  test("no video generation tool", () => {
    const { tools } = setup();
    const generators = tools.filter((t) =>
      /generat|video_gen|text_to_video|image_to_video/.test(t.name),
    );
    expect(generators.map((t) => t.name)).toEqual(["generate_image"]);
    const gen = generators[0]!;
    expect(Object.keys((gen.parameters as unknown as { shape: object }).shape).sort()).toEqual([
      "prompt",
      "quality",
      "referenceAssetId",
      "size",
    ]);
    expect(gen.description).not.toMatch(/video/i);
  });

  test("prompt and tool schemas stay under their ceilings", async () => {
    const { tools } = setup();
    const listed = await listTools(tools);
    expect(listed.map((tool) => tool.name)).toHaveLength(22);
    // Raised from 18,000 for TRANS-1, to 21,000 for CORE-4's split and ripple and to 21,500 for
    // CAPTION-1's caption word timings, to 23,000 for CAPTION-2's per-item caption look, to 23,500
    // for AUDIO-2's pitch and time settings, to 24,000 for AUDIO-4's analyse_music, to 26,000 for
    // AUDIO-5's place_sounds and score_tones (25,654 measured, next 500 up), to 27,000 for PROJECT-1's
    // import_media and asset commands (26,785 measured; owner's calls), to 28,000 for DELIVER-1's
    // export_video (27,502 measured, next 500 up), to 28,500 for LOOK-8's draft_look (28,174 measured),
    // to 31,000 for SHAPE-1's shape layers (30,587 measured), to 31,500 for GFX-2's text weight, width,
    // italic and outline (31,459 measured), to 32,500 for GFX-3's layer rotation and shadow (32,206
    // measured), to 33,000 for GFX-4's shape masks and wipes (32,672 measured), to 33,500 for FX-1's
    // lottie layers (33,060 measured), to 34,500 for LOOK-16's compare_reference (34,010 measured),
    // to 35,500 for LOOK-19's trace_shape (35,060 measured), to 36,500 for GFX-7's shape morphTo
    // (36,051 measured), to 37,500 for GFX-8's 3D turns and z points (37,267 measured), to 40,500
    // for FX-2's particle layers (40,161 measured), to 42,500 for FX-3's texture fills (42,139
    // measured), to 43,000 for STOCK-1's asset source (42,539 measured), to 43,500 for STOCK-2's
    // search_stock and fetch_stock (43,184 measured), to 44,500 for GEN-2's generate_image and kie
    // asset source (44,001 measured), to 45,500 for STYLE-1's motion patterns (45,193 measured), to 46,000 for FX-6's item tint (45,615
    // measured), to 46,500 for GFX-10's gradient fills (46,296 measured), to 47,000 for
    // GFX-11's cover-fit image fill (46,534 measured), to 47,500 for GFX-13's counting numbers (47,497 measured), to 48,000
    // for GFX-14's morphMatch (47,634 measured). GFX-15's follow fits: short names for shared parts save about 3,000. So do GFX-16's list of forms, GFX-17's paths and GFX-18's repeat (47,689 measured) and AGENT-6's ellipse note (47,785 measured) and AGENT-7's draft sheet (47,913 measured) and GFX-19's still masks (47,989 measured).
    // Raised to 48,500 for DETAIL-12's range on trace_shape (48,414 measured, with its region and range units).
    expect(JSON.stringify(listed).length).toBeLessThanOrEqual(48_500);
    expect(JSON.stringify(listed.find((tool) => tool.name === "edit_timeline"))).toContain(
      "rx, ry: permille of frame height; equal = circle",
    );
    for (const { inputSchema } of listed as unknown as { inputSchema: { $defs?: object } }[])
      for (const [, name] of JSON.stringify(inputSchema).matchAll(/"\$ref":"#\/\$defs\/([^"]+)"/g))
        expect(inputSchema.$defs).toHaveProperty([name!]);
    expect(VIDEO_AGENT_PROMPT.length).toBeLessThanOrEqual(6_000);
  });
});

describe("clampRegion", () => {
  test("keeps a region inside the frame and floors it to whole pixels", () => {
    expect(clampRegion({ x: 10.7, y: 5.2, width: 40.9, height: 20.5 }, 100, 50)).toEqual({
      x: 10,
      y: 5,
      width: 40,
      height: 20,
    });
  });

  test("trims overflow, keeps at least 2 px a side, and rejects a start outside", () => {
    expect(clampRegion({ x: 90, y: 40, width: 50, height: 50 }, 100, 50)).toEqual({
      x: 90,
      y: 40,
      width: 10,
      height: 10,
    });
    expect(clampRegion({ x: 99.5, y: 0, width: 1, height: 1 }, 100, 50)).toEqual({
      x: 98,
      y: 0,
      width: 2,
      height: 2,
    });
    expect(clampRegion({ x: 100, y: 0, width: 5, height: 5 }, 100, 50)).toBeNull();
  });
});

describe("notesFor", () => {
  const style = DEFAULT_STYLE_PRESET;
  const base = { digest: "d", durationS: null, size: null };

  test("flags loudness off target and peaks over the preset", () => {
    const lufs = style.mix.integratedLufs - 3;
    const peak = style.mix.truePeakDbtp + 0.5;
    const notes = notesFor(
      style,
      { ...base, loudness: { integratedLufs: lufs, lraLu: 5, truePeakDbfs: peak, shortTerm: [] } },
      [],
      null,
    );
    expect(notes).toEqual([
      `Loudness ${lufs} LUFS; the preset target is ${style.mix.integratedLufs} LUFS.`,
      `Peak ${peak} dBFS is over the preset ${style.mix.truePeakDbtp} dBTP.`,
    ]);
  });

  test("reports mean shot length and long or short shots against the pacing preset", () => {
    const { shotMinS, shotMaxS } = style.pacing;
    const cuts = [shotMinS / 2, shotMinS / 2 + shotMaxS + 1];
    const duration = cuts[1]! + shotMinS;
    const notes = notesFor(style, base, cuts, duration);
    expect(notes[0]).toStartWith("Mean shot ");
    expect(notes).toContain(`1 shots run past ${shotMaxS} s; fine if the hold is the point.`);
    expect(notes).toContain(`1 shots are under ${shotMinS} s; fine for a burst.`);
    expect(notesFor(style, base, [], 10)).toEqual([]);
  });
});

describe("analyse_music helpers", () => {
  const beats = {
    beats: [0, 0.5, 1, 1.5],
    downbeats: [0, 1],
    tempoBpm: null,
    device: "cpu" as const,
  };
  const seconds = beatLabel(null);
  const tone = (bpm: number | null) => ({
    tone: {
      class: "tonal" as const,
      key: null,
      tempo: bpm === null ? null : { bpm, confidence: 0.9 },
    },
    onsetsUs: [],
    sectionsUs: [500_000],
  });

  test("beatRows keeps the fromS-toS window and stars downbeats", () => {
    expect(beatRows(beats, 0.5, 1.5, seconds)).toEqual([
      { s: 0.5, row: "0.50" },
      { s: 1, row: "1.00 *" },
    ]);
    expect(beatRows(beats, 0, undefined, () => null)).toEqual([]);
  });

  test("musicKey names a failed, missing or keyless analysis", () => {
    expect(musicKey({ error: "analysis_failed", message: "boom\nmore" })).toBe(
      "key unknown (analysis_failed: boom)",
    );
    expect(musicKey(undefined)).toBe("key unknown");
    expect(musicKey(tone(null) as never)).toBe("key unknown");
  });

  test("musicSummary falls back to the tone tempo, then unknown, and lists no sections on error", () => {
    expect(musicSummary(beats, tone(98) as never, seconds)).toBe(
      "Tempo 98 BPM, 4 beats, 2 downbeats, key unknown; sections 0.50.",
    );
    expect(musicSummary(beats, { error: "analysis_failed" }, seconds)).toBe(
      "Tempo unknown BPM, 4 beats, 2 downbeats, key unknown (analysis_failed); sections none.",
    );
  });
});
