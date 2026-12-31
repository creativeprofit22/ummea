import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AgentTool } from "@ummea/agent";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { z } from "zod";
import { DEFAULT_BUILD, DEFAULT_STYLE_PRESET, shapeGeometrySchema } from "@ummea/core";
import type { Runner } from "./analyse";
import * as ffmpeg from "./ffmpeg";
import { runFfmpeg } from "./ffmpeg";
import { openJournal } from "./journal";
import { resolveTools } from "./toolchain";
import { clampRegion, rangeFrames, rangeGrid, sheetFrames } from "./frame-tools";
import {
  toolsDir,
  id,
  t,
  PROJECT,
  SEQ,
  CLIP,
  transform,
  dir,
  startProject,
  placeClip,
  setup,
  BARS,
  rgbOf,
  near,
  fills,
  colourAt,
  useClip,
} from "./video-tools-fixtures";

useClip();

describe("video tools: frames and drafts", () => {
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
  type Row = [frame: number, x: number, y: number, w: number, h: number, dx: number, dy: number];

  // A 16x16 red square dropping 40 px over frames 2 to 7, then lying still.
  const dropTop = (f: number) => 10 + Math.round(40 * Math.min(1, Math.max(0, f - 2) / 5) ** 2);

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
    expect(sheet.content).toContain("region ignored: add range to zoom");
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
    const line =
      "Drafts show no motion blur; exports do. To see it, pass blur: true with a short range.";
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

  test("render_draft with blur: true says so and sends its own, larger sheet", async () => {
    const { call, journal } = setup();
    const keyframes = [
      { property: "positionXPermille", frame: 0, value: 0 },
      { property: "positionXPermille", frame: 2, value: 200 },
    ];
    await call("edit_timeline", {
      commands: [fills(1, { range: { in: t(0), out: t(3) }, keyframes })],
    });
    const sizeOf = async ({ images }: Awaited<ReturnType<typeof call>>) => {
      const { data } = images![0] as { data: string };
      const { width, height } = await loadImage(Buffer.from(data, "base64"));
      return { width, height };
    };
    const plain = await call("render_draft", {});
    const blurred = await call("render_draft", { blur: true });
    expect(blurred.content).toContain(" ms, with export motion blur. Sheet, ");
    expect(blurred.content).not.toContain("Drafts show no motion blur");
    // Four cells across, then two by two.
    expect(await sizeOf(plain)).toEqual({ width: 1568, height: 220 });
    expect(await sizeOf(blurred)).toEqual({ width: 1568, height: 884 });
    const again = await call("render_draft", { blur: true });
    expect(again.content).toEndWith(
      "reused, with export motion blur. Sheet already sent for this draft.",
    );
    journal.close();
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

  describe("view_frames sheet with a range", () => {
    const BAR = id(60);
    // 90 frames at 30 fps: the left half changes colour every frame, the right half stays grey.
    async function barClip(run?: Runner) {
      const path = join(dir, "bars.mp4");
      if (!existsSync(path)) {
        const raw = new Uint8Array(160 * 90 * 3 * 90).fill(128);
        for (let f = 0; f < 90; f++)
          for (let y = 0; y < 90; y++)
            for (let x = 0; x < 80; x++)
              raw.set(rgbOf(BARS[f % BARS.length]!), ((f * 90 + y) * 160 + x) * 3);
        writeFileSync(join(dir, "bars.rgb"), raw);
        const { ffmpeg: exe } = await resolveTools(DEFAULT_BUILD, toolsDir);
        const input = ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "160x90", "-r", "30"];
        const output = ["-c:v", "libx264", "-qp", "4", "-pix_fmt", "yuv444p", "-y", path];
        await runFfmpeg(exe, [...input, "-i", join(dir, "bars.rgb"), ...output], {
          label: "bars clip",
        });
      }
      const made = setup(run ? { run, maxImagesPerRun: 1 } : {});
      await made.call("edit_timeline", {
        commands: [{ type: "addAsset", asset: { id: BAR, name: "bars", path, media: "video" } }],
      });
      const sheet = (range: object, region?: object) =>
        made.call("view_frames", { source: { kind: "sheet", assetId: BAR, range }, region });
      return { ...made, sheet };
    }
    // The colour a quarter in from the left of each cell.
    async function cells(images: unknown[] | undefined, count: number, w = 160, h = 90) {
      const picture = await loadImage(
        Buffer.from((images as { data: string }[])[0]!.data, "base64"),
      );
      const canvas = createCanvas(picture.width, picture.height);
      const g = canvas.getContext("2d");
      g.drawImage(picture, 0, 0);
      const { cols, width, height } = rangeGrid(count, w, h);
      const colours = Array.from({ length: count }, (_, n) => {
        const x = (n % cols) * (width + 2) + width / 4;
        const y = Math.floor(n / cols) * (height + 18) + 18 + height / 2;
        return Array.from(g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data).slice(0, 3);
      });
      return { colours, size: [picture.width, picture.height] };
    }

    test("shows every frame of a second, from partway in, in order with its time", async () => {
      const { sheet } = await barClip();
      const seen = await sheet({ startS: 0.5, endS: 1.5 });
      expect(seen.content).toStartWith(
        "asset bars sheet, every frame, source frames 15-44 at 30 fps, left to right, at s: 0.50 0.53 0.56 0.60 ",
      );
      expect(seen.content).toEndWith(" 1.43 1.46. 19 images left this run.");
      expect(seen.images).toHaveLength(1);
      const { colours, size } = await cells(seen.images, 30);
      expect(Math.max(...size)).toBeLessThanOrEqual(1568);
      for (const [n, rgb] of colours.entries()) near(rgb, BARS[(15 + n) % BARS.length]!);
    }, 30_000);

    test("skips evenly over a long range and says so", async () => {
      const { sheet } = await barClip();
      const seen = await sheet({ startS: 0, endS: 3 });
      expect(seen.content).toContain(
        "1 frame in 3 (0.1 s apart; a shorter range shows more), source frames 0-87 at 30 fps, left to right, at s: 0.00 0.10 0.20",
      );
      const { colours } = await cells(seen.images, 30);
      for (const [n, rgb] of colours.entries()) near(rgb, BARS[(n * 3) % BARS.length]!);
    }, 30_000);

    test("names the source frames it shows when it starts partway in and skips", async () => {
      const { sheet } = await barClip();
      const seen = await sheet({ startS: 0.5, endS: 2.9 });
      expect(seen.content).toContain(
        "shows more), source frames 15-84 at 30 fps, left to right, at s: 0.50 0.60 ",
      );
      const { colours } = await cells(seen.images, 24);
      for (const [n, rgb] of colours.entries()) near(rgb, BARS[(15 + n * 3) % BARS.length]!);
    }, 30_000);

    test("ends the source frames at the last one shown when the picture ends early", async () => {
      const { sheet } = await barClip((exe, args, options) => {
        const short = [...args];
        short[short.indexOf("-frames:v") + 1] = "4";
        return runFfmpeg(exe, short, options);
      });
      const seen = await sheet({ startS: 0.5, endS: 2.9 });
      expect(seen.content).toContain("source frames 15-24 at 30 fps, ");
    }, 30_000);

    test("zooms into a region", async () => {
      const { sheet } = await barClip();
      const seen = await sheet({ startS: 0, endS: 0.2 }, { x: 100, y: 10, width: 200, height: 60 });
      expect(seen.content).toContain(", zoomed (region clamped to the frame).");
      const { colours } = await cells(seen.images, 6, 60, 60);
      for (const rgb of colours) near(rgb, "#808080");
    }, 30_000);

    test("refuses a still, a backwards range and one past the end", async () => {
      const { sheet, call } = await barClip();
      const wrong = "is not valid. Pass startS before endS, both within 0-3 s.";
      expect(await sheet({ startS: 2, endS: 1 })).toEqual({
        content: `Range 2-1 s ${wrong}`,
        isError: true,
      });
      expect((await sheet({ startS: 2, endS: 9 })).content).toBe(`Range 2-9 s ${wrong}`);
      const path = join(dir, "sheet-still.png");
      writeFileSync(path, createCanvas(20, 20).toBuffer("image/png"));
      const asset = { id: id(61), name: "still", path, media: "image" };
      await call("edit_timeline", { commands: [{ type: "addAsset", asset }] });
      const range = { startS: 0, endS: 1 };
      const still = await call("view_frames", {
        source: { kind: "sheet", assetId: id(61), range },
      });
      expect(still).toEqual({
        content: "Asset still is a still image. Use kind asset with seconds [0].",
        isError: true,
      });
    }, 30_000);

    test("costs one image, given back when it fails", async () => {
      let fail = true;
      const { sheet } = await barClip(async (exe, args, options) => {
        if (fail) throw new Error("ffmpeg exited 1");
        return runFfmpeg(exe, args, options);
      });
      const range = { startS: 0, endS: 1 };
      expect((await sheet(range)).content).toBe("ffmpeg exited 1");
      fail = false;
      expect((await sheet(range)).content).toEndWith(". 0 images left this run.");
      expect((await sheet(range)).content).toContain("Image budget used (1 per run)");
    }, 30_000);

    test("rangeFrames and rangeGrid fit any rate and shape on one sheet", () => {
      for (const rate of [24, 25, 30_000 / 1001, 30])
        expect(rangeFrames({ startS: 1.01, endS: 2.01 }, rate)).toMatchObject({ step: 1 });
      for (const rate of [50, 60]) {
        expect(rangeFrames({ startS: 1, endS: 1.5 }, rate)).toMatchObject({ step: 1 });
        expect(rangeFrames({ startS: 1, endS: 2 }, rate)).toMatchObject({ step: 2 });
      }
      expect(rangeFrames({ startS: 0, endS: 60 }, 30)).toEqual({ first: 0, step: 60, count: 30 });
      expect(rangeFrames({ startS: 1, endS: 1.001 }, 30)).toEqual({ first: 30, step: 1, count: 1 });
      const cols = [
        [1920, 1080, 5],
        [1080, 1080, 6],
        [1080, 1920, 8],
      ] as const;
      for (const [w, h, wanted] of cols) expect(rangeGrid(30, w, h).cols).toBe(wanted);
      for (const count of [1, 2, 7, 24, 30])
        for (const [w, h] of [...cols, [4000, 100], [100, 4000]] as const) {
          const grid = rangeGrid(count, w, h);
          const rows = Math.ceil(count / grid.cols);
          expect(grid.cols * (grid.width + 2) - 2).toBeLessThanOrEqual(1568);
          expect(rows * (grid.height + 18)).toBeLessThanOrEqual(1568);
        }
    });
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
