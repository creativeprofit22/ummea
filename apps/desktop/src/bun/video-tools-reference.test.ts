import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { VIDEO_AGENT_PROMPT, createPolicy, runAgent, type AskRequest } from "@ummea/agent";
import { createFakeClaudeCode, type FakeTurn } from "@ummea/agent/testing";
import { DEFAULT_BUILD, easingSpec } from "@ummea/core";
import type { Runner } from "./analyse";
import { FfmpegError, runFfmpeg } from "./ffmpeg";
import { CACHE_FILES, sourceDigest } from "./media-cache";
import { rgbToLab } from "./reference";
import { resolveTools } from "./toolchain";
import {
  toolsDir,
  id,
  t,
  PROJECT,
  CLIP,
  dir,
  clip,
  placeClip,
  setup,
  BARS,
  rgbOf,
  fills,
  useClip,
} from "./video-tools-fixtures";

useClip();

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

describe("video tools: references", () => {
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
    expect(ranged.content).toContain("\nChanges in place (advice only):\n- ");
    expect(ranged.content).toContain("\nNot read: ");
    const same = await call("compare_reference", { reference: CLIP, elements: true });
    expect(same.isError).toBeUndefined();
    const [plain, unchecked] = byAsset.content.split("; shapes not checked");
    // Without a range, the only word on changes in place is that they were not read.
    expect(unchecked).toBe(
      " (elements: true checks them)\nNot read: drift after landing, colour travel, background change (pass range).",
    );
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

  test("compare_reference names the frames of a range past the reference's end", async () => {
    const { call, journal } = setup({ referenceDecode: "cpu" });
    await call("edit_timeline", { commands: placeClip() });
    const half = join(dir, "half.mp4");
    const { ffmpeg: exe } = await resolveTools(DEFAULT_BUILD, toolsDir);
    await runFfmpeg(
      exe,
      ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=0.5", "-pix_fmt", "yuv420p", "-y", half],
      { label: "half-second fixture" },
    );
    const compare = async (outFrame: number) => {
      const range = { inFrame: 5, outFrame };
      const { content } = await call("compare_reference", { reference: half, range });
      expect(content).toStartWith(`Draft r1 frames 5-${outFrame} vs half.mp4:`);
      return content;
    };
    const past = await compare(30);
    expect(past).toContain("\nNot read: frames 15-30: after the reference ends. ");
    expect(past.match(/Not read:/g)).toHaveLength(1);
    expect(await compare(16)).toContain("\nNot read: frames 15-16: after the reference ends. ");
    const inside = await compare(15);
    expect(inside).toContain("\nNot read: ");
    expect(inside).not.toContain("after the reference ends");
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
    // Without a range, one note says changes in place were not read; nothing else is added.
    expect(JSON.parse(plain.content)).not.toHaveProperty("inPlace");
    expect(JSON.parse(plain.content).notes).toContain(
      "not read: drift after landing, colour travel, background change (pass range)",
    );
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
    const moves3 = join(dir, "three-moves.mp4");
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
        moves3,
      ],
      { label: "three moves fixture" },
    );
    const { call, journal } = setup({ referenceDecode: "cpu" });
    const { content } = await call("draft_look", {
      path: moves3,
      range: { startS: 1.3, endS: 1.9 },
    });
    type Key = { t: number; box: number[] };
    const { elements, inPlace, notRead } = JSON.parse(content) as {
      elements: { elements: { keys: Key[]; moves: object[] }[] }[];
      inPlace: unknown[];
      notRead: string;
    };
    // The square moves and stops: no drift, and the reply says how small a change it could see.
    expect(inPlace).toEqual([]);
    expect(notRead).toContain("can't be seen");
    // The biggest is the square; blended edges may add thin shades of their own.
    const { keys, moves } = elements[0]!.elements[0]!;
    expect(moves).toEqual([expect.objectContaining({ of: "position", easing: "linear" })]);
    expect((moves[0] as { misfit: number }).misfit).toBeLessThanOrEqual(0.02);
    const film = await call("draft_look", { path: moves3, elements: true });
    expect(film.content).not.toContain('"moves"');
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
});
