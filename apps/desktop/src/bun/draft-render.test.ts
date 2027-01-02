import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  DEFAULT_BUILD,
  DEFAULT_STYLE_PRESET,
  RENDER_RECIPE_VERSION,
  STRETCH_ENGINE_SHA256,
  STRETCH_RECIPE_VERSION,
  lookPreset,
  type MotionBlur,
  NO_MOTION_BLUR,
  type OverlayItem,
  projectSchema,
  resolveStylePreset,
  type Project,
  type ReadonlyStylePreset,
  type Sequence,
  stylePresetSchema,
} from "@ummea/core";
import {
  NOT_IN_DRAFTS,
  createDraftRenderer,
  draftName,
  hasStreaks,
  recipeFor,
} from "./draft-render";
import { probeMedia, runFfmpeg } from "./ffmpeg";
import { CPU, drawnWith, openCard, resetCard } from "./gpu";
import type { Snapshot } from "./journal";
import * as renderModule from "./render";
import * as renderDecode from "./render-decode";
import { resolveTools } from "./toolchain";

const work = mkdtempSync(join(tmpdir(), "ummea-draft-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
afterEach(() => mock.restore());

// A fake render that writes its output, so no FFmpeg run is needed.
function fakeRender(
  projectId: string,
  seen: { cacheDir?: string; ranges?: unknown[] } = {},
  end = 30,
) {
  spyOn(renderModule, "render").mockImplementation(async (_project, _sequenceId, options) => {
    seen.cacheDir = options.cacheDir;
    seen.ranges?.push(options.range ?? null);
    writeFileSync(options.outPath, "video");
    return {
      ms: 1,
      width: 160,
      height: 90,
      encoder: "libx264",
      build: DEFAULT_BUILD,
      graphicsDraws: 0,
      drawnBy: CPU,
      decode: "software",
      notes: [],
    };
  });
  return createDraftRenderer({
    load: () =>
      ({
        project: {
          activeSequenceId: "seq",
          sequences: [
            {
              id: "seq",
              width: 160,
              height: 90,
              tracks: [
                {
                  items: [
                    { range: { out: { value: end, rateNumerator: 30, rateDenominator: 1 } } },
                  ],
                },
              ],
            },
          ],
        } as unknown as Project,
        revision: 1,
      }) as Snapshot,
    appDataDir: work,
    projectId,
    toolsDir: work,
    cacheDir: join(work, "cache"),
    log: () => {},
    style: DEFAULT_STYLE_PRESET,
  });
}

test("a style.mix change at the same revision names a different draft", async () => {
  const sequence = {
    id: "seq",
    width: 1920,
    height: 1080,
    tracks: [] as Sequence["tracks"],
  } as Sequence;
  const quiet = {
    ...DEFAULT_STYLE_PRESET,
    mix: { ...DEFAULT_STYLE_PRESET.mix, integratedLufs: -23 },
  };
  const renderer = (style: typeof DEFAULT_STYLE_PRESET) =>
    createDraftRenderer({
      load: () =>
        ({
          project: { activeSequenceId: "seq", sequences: [sequence] } as unknown as Project,
          revision: 3,
        }) as Snapshot,
      appDataDir: work,
      projectId: "p",
      toolsDir: work,
      cacheDir: join(work, "cache"),
      log: () => {},
      style,
    });
  const dir = join(work, "drafts", "p");
  mkdirSync(dir, { recursive: true });
  // Both drafts already exist, so no FFmpeg run is needed to read their paths.
  for (const style of [DEFAULT_STYLE_PRESET, quiet])
    writeFileSync(join(dir, `${draftName(3, "seq", style)}.mp4`), "");
  const signal = new AbortController().signal;
  const a = await renderer(DEFAULT_STYLE_PRESET)(undefined, signal);
  const b = await renderer(quiet)(undefined, signal);
  expect(a.path).not.toBe(b.path);
  expect(a.ms).toBeNull();
  expect(draftName(3, "seq", DEFAULT_STYLE_PRESET)).toBe(draftName(3, "seq", DEFAULT_STYLE_PRESET));
});

test("a failed rename removes the part file and rethrows", async () => {
  const draft = fakeRender("rename-fails");
  spyOn(fs, "renameSync").mockImplementation(() => {
    throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
  });
  await expect(draft(undefined, new AbortController().signal)).rejects.toThrow("EBUSY");
  const left = readdirSync(join(work, "drafts", "rename-fails"));
  expect(left.filter((file) => file.endsWith(".part.mp4"))).toEqual([]);
});

test("the first draft sweeps part files older than an hour and keeps younger ones", async () => {
  const dir = join(work, "drafts", "sweep");
  mkdirSync(dir, { recursive: true });
  const stale = join(dir, "r0-seq-x.old.part.mp4");
  const live = join(dir, "r0-seq-x.live.part.mp4");
  writeFileSync(stale, "");
  writeFileSync(live, "");
  const twoHoursAgo = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
  utimesSync(stale, twoHoursAgo, twoHoursAgo);
  const drafted = await fakeRender("sweep")(undefined, new AbortController().signal);
  const left = readdirSync(dir);
  expect(left).not.toContain("r0-seq-x.old.part.mp4");
  expect(left).toContain("r0-seq-x.live.part.mp4");
  expect(left).toContain(basename(drafted.path));
});

test("a type preset change gives a new draft name", () => {
  const anton = resolveStylePreset({ type: { roles: { display: "Anton" } } });
  expect(draftName(3, "seq", DEFAULT_STYLE_PRESET)).not.toBe(draftName(3, "seq", anton));
});

test("a grade change gives a new draft name", () => {
  const warm = resolveStylePreset({ colour: { grade: { temperature: 0.2 } } });
  expect(draftName(3, "seq", DEFAULT_STYLE_PRESET)).not.toBe(draftName(3, "seq", warm));
});

test("a layout change gives a new draft name", () => {
  const narrow = resolveStylePreset({ layout: { maxTextWidth: 0.5 } });
  expect(draftName(3, "seq", DEFAULT_STYLE_PRESET)).not.toBe(draftName(3, "seq", narrow));
});

test("a caption look or palette change gives a new draft name", () => {
  const pill = resolveStylePreset({ captionLook: { highlight: "pill" } });
  const teal = resolveStylePreset({ colour: { palette: { accent: "#00b3a4" } } });
  expect(draftName(3, "seq", DEFAULT_STYLE_PRESET)).not.toBe(draftName(3, "seq", pill));
  expect(draftName(3, "seq", DEFAULT_STYLE_PRESET)).not.toBe(draftName(3, "seq", teal));
});

test("the draft render gets the cache folder for grade LUTs", async () => {
  const seen: { cacheDir?: string } = {};
  await fakeRender("cache-dir", seen)(undefined, new AbortController().signal);
  expect(seen.cacheDir).toBe(join(work, "cache"));
});

test("with no explicit style, the project's look names the draft and styles the render", async () => {
  const styles: (ReadonlyStylePreset | undefined)[] = [];
  spyOn(renderModule, "render").mockImplementation(async (_project, _sequenceId, options) => {
    styles.push(options.style);
    writeFileSync(options.outPath, "video");
    return {
      ms: 1,
      width: 160,
      height: 90,
      encoder: "libx264",
      build: DEFAULT_BUILD,
      graphicsDraws: 0,
      drawnBy: CPU,
      decode: "software",
      notes: [],
    };
  });
  const sequence = {
    id: "seq",
    width: 160,
    height: 90,
    tracks: [{ items: [{ range: { out: { value: 30, rateNumerator: 30, rateDenominator: 1 } } }] }],
  };
  const renderer = (look?: string) =>
    createDraftRenderer({
      load: () =>
        ({
          project: { activeSequenceId: "seq", sequences: [sequence], look } as unknown as Project,
          revision: 4,
        }) as Snapshot,
      appDataDir: work,
      projectId: "look",
      toolsDir: work,
      cacheDir: join(work, "cache"),
      log: () => {},
    });
  const signal = new AbortController().signal;
  const plain = await renderer()(undefined, signal);
  const punch = await renderer("punch")(undefined, signal);
  expect(basename(plain.path)).toBe(`${draftName(4, "seq", DEFAULT_STYLE_PRESET)}.mp4`);
  expect(basename(punch.path)).toBe(`${draftName(4, "seq", lookPreset("punch"))}.mp4`);
  expect(punch.path).not.toBe(plain.path);
  expect(styles).toEqual([DEFAULT_STYLE_PRESET, lookPreset("punch")]);
});

test("a motion blur change keeps the draft name, and the draft render uses no motion blur", async () => {
  const blurred = resolveStylePreset({
    motion: { blurSamples: 15 },
  });
  expect(draftName(1, "seq", blurred)).toBe(draftName(1, "seq", DEFAULT_STYLE_PRESET));
  const blurs: MotionBlur[] = [];
  spyOn(renderModule, "render").mockImplementation(async (_project, _sequenceId, options) => {
    blurs.push(renderModule.motionBlurFor(options, blurred));
    writeFileSync(options.outPath, "video");
    return {
      ms: 1,
      width: 160,
      height: 90,
      encoder: "libx264",
      build: DEFAULT_BUILD,
      graphicsDraws: 0,
      drawnBy: CPU,
      decode: "software",
      notes: [],
    };
  });
  const sequence = {
    id: "seq",
    width: 160,
    height: 90,
    tracks: [{ items: [{ range: { out: { value: 30, rateNumerator: 30, rateDenominator: 1 } } }] }],
  };
  await createDraftRenderer({
    load: () =>
      ({
        project: { activeSequenceId: "seq", sequences: [sequence] } as unknown as Project,
        revision: 1,
      }) as Snapshot,
    appDataDir: work,
    projectId: "motion",
    toolsDir: work,
    cacheDir: join(work, "cache"),
    log: () => {},
    style: blurred,
  })(undefined, new AbortController().signal);
  expect(blurs).toEqual([NO_MOTION_BLUR]);
  expect(renderModule.motionBlurFor({ quality: "export" }, blurred)).not.toEqual(NO_MOTION_BLUR);
});

test("with soft particles a draft streaks as its export, so the style's blur names it", async () => {
  const blurred = resolveStylePreset({ motion: { blurSamples: 1 } });
  const name = (style: ReadonlyStylePreset, blur: boolean, streaks: boolean) =>
    draftName(1, "seq", style, recipeFor(), null, blur, streaks);
  const names = [DEFAULT_STYLE_PRESET, blurred].flatMap((style) => [
    name(style, false, true),
    name(style, true, true),
  ]);
  expect(new Set([...names, name(DEFAULT_STYLE_PRESET, false, false)]).size).toBe(5);
  const items = [{ kind: "graphics" } as OverlayItem];
  for (const style of [DEFAULT_STYLE_PRESET, blurred])
    expect(renderModule.streakFor({ quality: "draft" }, style, items)).toEqual(
      renderModule.graphicsBlurFor({ quality: "export" }, style, items),
    );
  const layers = (layer: object) =>
    ({ tracks: [{ kind: "graphics", items: [{ kind: "graphics", layers: [layer] }] }] }) as never;
  expect(hasStreaks(layers({ kind: "particles", shape: "leaf" }))).toBe(true);
  expect(hasStreaks(layers({ kind: "particles", shape: "dot" }))).toBe(false);
});

test("an item's motionBlur true opts in to export blur when the preset turns it off", () => {
  const off = resolveStylePreset({ motion: { blurSamples: 1 } });
  const item = (motionBlur?: boolean) =>
    ({ kind: "graphics", ...(motionBlur === undefined ? {} : { motionBlur }) }) as OverlayItem;
  const exp = { quality: "export" } as const;
  const optIn = renderModule.graphicsBlurFor(exp, off, [item(), item(true)]);
  expect(optIn.blurByDefault).toBe(false);
  expect(optIn.blur).toEqual(renderModule.motionBlurFor(exp, DEFAULT_STYLE_PRESET));
  expect(optIn.blur.most).toBe(64);
  expect(renderModule.graphicsBlurFor(exp, off, [item(), item(false)])).toEqual({
    blur: renderModule.motionBlurFor(exp, off),
    blurByDefault: true,
  });
  const asExport = { quality: "draft", exportBlur: true } as const;
  for (const style of [DEFAULT_STYLE_PRESET, off])
    for (const items of [[item()], [item(), item(true)], [item(false)]])
      expect(renderModule.graphicsBlurFor(asExport, style, items)).toEqual(
        renderModule.graphicsBlurFor(exp, style, items),
      );
  expect(renderModule.graphicsBlurFor({ quality: "draft" }, off, [item(true)])).toEqual({
    blur: NO_MOTION_BLUR,
    blurByDefault: true,
  });
  const override = { quality: "export", motionBlur: NO_MOTION_BLUR } as const;
  expect(renderModule.graphicsBlurFor(override, off, [item(true)]).blur).toBe(NO_MOTION_BLUR);
  expect(renderModule.graphicsBlurFor(exp, DEFAULT_STYLE_PRESET, [item(true)])).toEqual({
    blur: renderModule.motionBlurFor(exp, DEFAULT_STYLE_PRESET),
    blurByDefault: true,
  });
});

test("exportBlursGraphics is true only for moving graphics an export would blur", () => {
  const at = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
  const key = (property: string) => ({
    keyframes: [
      { property, frame: 0, value: 0 },
      { property, frame: 9, value: 500 },
    ],
  });
  const slide = key("positionXPermille");
  const item = (id: string, extra: object = {}) => ({
    id,
    kind: "graphics",
    range: { in: at(0), out: at(30) },
    transform: {},
    layers: [],
    ...extra,
  });
  const track = (items: object[], extra: object = {}) => ({ kind: "graphics", items, ...extra });
  const blurs = (tracks: object[], style: ReadonlyStylePreset = DEFAULT_STYLE_PRESET) =>
    renderModule.exportBlursGraphics({ tracks } as unknown as Sequence, style);
  const off = resolveStylePreset({ motion: { blurSamples: 1 } });
  expect(blurs([track([item("a", slide)])])).toBe(true);
  // Moved by the camera alone: only an item with a depth, and only while the camera moves.
  const filmed = (extra: object, camera: object) =>
    renderModule.exportBlursGraphics(
      { tracks: [track([item("a", extra)])], camera } as unknown as Sequence,
      DEFAULT_STYLE_PRESET,
    );
  expect(filmed({ depthPermille: 0 }, key("xPermille"))).toBe(true);
  expect(filmed({ depthPermille: 0 }, { xPermille: 200 })).toBe(false);
  expect(filmed({}, key("xPermille"))).toBe(false);
  // Only the focus moves, which is held through each frame.
  expect(filmed({ depthPermille: 0 }, { blurPermille: 20, ...key("focusPermille") })).toBe(false);
  expect(filmed({ depthPermille: 0 }, { blurPermille: 20, ...key("xPermille") })).toBe(true);
  expect(blurs([track([item("a")])])).toBe(false);
  expect(blurs([track([item("a", { ...slide, motionBlur: false })])])).toBe(false);
  // The preset is off, but one item opts in; the others stay sharp.
  expect(blurs([track([item("a", slide)])], off)).toBe(false);
  expect(blurs([track([item("a", { ...slide, motionBlur: true })])], off)).toBe(true);
  expect(blurs([track([item("a", slide), item("b", { motionBlur: true })])], off)).toBe(false);
  // A hidden track draws nothing, yet its item still leads a visible follower.
  const hidden = track([item("a", slide)], { hidden: true });
  expect(blurs([hidden])).toBe(false);
  expect(blurs([hidden, track([item("b", { follow: { itemId: "a" } })])])).toBe(true);
  // Counting numbers step, so they never blur.
  const counter = {
    layers: [{ kind: "text", text: "{count}", count: { from: 0, to: 9 } }],
    transform: { countPermille: 0 },
  };
  const counting = item("a", { ...counter, ...key("countPermille") });
  expect(blurs([track([counting])])).toBe(false);
  // Neither does a gradient's flow, unless its item moves too.
  const sky = {
    layers: [{ kind: "rect", texture: { kind: "radialGradient", colors: ["ink", "bg"] } }],
    transform: {},
  };
  const flowing = key("flowPermille");
  expect(blurs([track([item("a", { ...sky, ...flowing })])])).toBe(false);
  const both = { keyframes: [...flowing.keyframes, ...slide.keyframes] };
  expect(blurs([track([item("a", { ...sky, ...both })])])).toBe(true);
  // Soft particles streak in a draft already, unless something beside them moves; hard ones don't.
  const soft = { kind: "particles", shape: "dot", softnessPermille: 500 };
  const form = { kind: "particles", shape: "form", softnessPermille: 500, from: soft, to: soft };
  expect(blurs([track([item("a", { layers: [soft], ...slide })])])).toBe(false);
  expect(blurs([track([item("a", { layers: [form], ...key("formPermille") })])])).toBe(false);
  expect(blurs([track([item("a", { layers: [soft, { kind: "rect" }], ...slide })])])).toBe(true);
  expect(blurs([track([item("a", { layers: [{ ...soft, softnessPermille: undefined }] })])])).toBe(
    true,
  );
  // A still follower takes its leader's place, not its count or fade.
  const follower = item("b", { follow: { itemId: "a" } });
  expect(blurs([track([counting, follower])])).toBe(false);
  const fading = track([item("a", key("opacityPermille"))], { hidden: true });
  expect(blurs([fading, track([follower])])).toBe(false);
  expect(blurs([track([item("a", { ...slide, motionBlur: false }), follower])])).toBe(true);
});

test("every style group is in the draft name unless listed in NOT_IN_DRAFTS", () => {
  const base = draftName(1, "seq", DEFAULT_STYLE_PRESET);
  for (const key of Object.keys(stylePresetSchema.shape)) {
    const group = DEFAULT_STYLE_PRESET[key as keyof ReadonlyStylePreset] as Record<string, unknown>;
    const fields = Object.keys(group);
    const hashed = fields.filter((field) => {
      const probe = { ...DEFAULT_STYLE_PRESET, [key]: { ...group, [field]: "__probe__" } };
      return draftName(1, "seq", probe as unknown as ReadonlyStylePreset) !== base;
    });
    if (NOT_IN_DRAFTS.includes(key)) {
      expect(hashed, `style group "${key}" is listed as baked but draftName reads it`).toEqual([]);
    } else {
      expect(hashed, `style group "${key}" is not fully in the draft cache key`).toEqual(fields);
    }
  }
});

test("a reused draft without notes reports none, and a corrupt notes file fails naming it", async () => {
  const draft = fakeRender("notes");
  const first = await draft(undefined, new AbortController().signal);
  const reused = await draft(undefined, new AbortController().signal);
  expect(reused.notes).toEqual([]);
  const notes = first.path.replace(/\.mp4$/, ".notes.json");
  writeFileSync(notes, "{not json");
  await expect(draft(undefined, new AbortController().signal)).rejects.toThrow(
    `draft notes ${notes}`,
  );
});

test("a stretch engine or stretch recipe change gives a new draft name", () => {
  const recipe = [
    RENDER_RECIPE_VERSION,
    STRETCH_ENGINE_SHA256,
    STRETCH_RECIPE_VERSION,
    CPU,
    "software",
    "libx264",
    DEFAULT_BUILD,
  ];
  const name = draftName(3, "seq", DEFAULT_STYLE_PRESET);
  expect(draftName(3, "seq", DEFAULT_STYLE_PRESET, recipe)).toBe(name);
  const engine = [
    RENDER_RECIPE_VERSION,
    "0".repeat(64),
    STRETCH_RECIPE_VERSION,
    CPU,
    "software",
    "libx264",
    DEFAULT_BUILD,
  ];
  const version = [
    RENDER_RECIPE_VERSION,
    STRETCH_ENGINE_SHA256,
    STRETCH_RECIPE_VERSION + 1,
    CPU,
    "software",
    "libx264",
    DEFAULT_BUILD,
  ];
  expect(draftName(3, "seq", DEFAULT_STYLE_PRESET, engine)).not.toBe(name);
  expect(draftName(3, "seq", DEFAULT_STYLE_PRESET, version)).not.toBe(name);
});

// Regression: draftName used to list the groups it hashed, so each new group served stale drafts.
test("a style group draftName has never heard of still changes the draft name", () => {
  const extra = {
    ...DEFAULT_STYLE_PRESET,
    sparkle: { amount: 1 },
  } as unknown as ReadonlyStylePreset;
  const more = {
    ...DEFAULT_STYLE_PRESET,
    sparkle: { amount: 2 },
  } as unknown as ReadonlyStylePreset;
  const base = draftName(1, "seq", DEFAULT_STYLE_PRESET);
  expect(draftName(1, "seq", extra)).not.toBe(base);
  expect(draftName(1, "seq", more)).not.toBe(draftName(1, "seq", extra));
  const nested = {
    ...DEFAULT_STYLE_PRESET,
    colour: { ...DEFAULT_STYLE_PRESET.colour, shadow: {} },
  };
  expect(draftName(1, "seq", nested as unknown as ReadonlyStylePreset)).not.toBe(base);
});

test("the same style built in a different key order shares a draft", () => {
  const reversed = Object.fromEntries(Object.entries(DEFAULT_STYLE_PRESET).reverse());
  expect(draftName(1, "seq", reversed as unknown as ReadonlyStylePreset)).toBe(
    draftName(1, "seq", DEFAULT_STYLE_PRESET),
  );
});

test("a range names its own draft; a whole-sequence range shares the full draft", async () => {
  const seen = { ranges: [] as unknown[] };
  const draft = fakeRender("ranges", seen);
  const signal = new AbortController().signal;
  const base = draftName(1, "seq", DEFAULT_STYLE_PRESET);
  const part = await draft(undefined, signal, { range: { inFrame: 10, outFrame: 20 } });
  expect(basename(part.path)).toBe(`${base}-f10-20.mp4`);
  expect(part.range).toEqual({ inFrame: 10, outFrame: 20 });
  const whole = await draft(undefined, signal, { range: { inFrame: 0, outFrame: 30 } });
  expect(basename(whole.path)).toBe(`${base}.mp4`);
  expect(whole.range).toBeNull();
  expect(seen.ranges).toEqual([{ inFrame: 10, outFrame: 20 }, null]);
  await expect(draft(undefined, signal, { range: { inFrame: 0, outFrame: 31 } })).rejects.toThrow(
    "Range out 31 is past the end (30 frames). Use 30 or less.",
  );
  await expect(draft(undefined, signal, { range: { inFrame: 9, outFrame: 9 } })).rejects.toThrow(
    "Range in 9 must be below out 9.",
  );
});

test("asked frames reuse a full or range draft holding them, else render short ranges", async () => {
  const seen = { ranges: [] as unknown[] };
  const draft = fakeRender("covering", seen, 300);
  const signal = new AbortController().signal;
  const base = draftName(1, "seq", DEFAULT_STYLE_PRESET);
  await draft(undefined, signal, { range: { inFrame: 10, outFrame: 20 } });
  const names = async (frames: number[]) =>
    (await draft.forFrames(undefined, signal, frames)).map((d) =>
      basename(d.path, ".mp4").slice(base.length),
    );
  const rendered = () => seen.ranges.splice(0);
  rendered();
  const inside = await draft.forFrames(undefined, signal, [12, 19]);
  expect(inside.map((d) => basename(d.path))).toEqual(Array(2).fill(`${base}-f10-20.mp4`));
  expect(inside[0]!.ms).toBeNull();
  expect(rendered()).toEqual([]);
  // Far-apart groups render apart, two frames at least and inside the sequence; order is as asked.
  expect(await names([299, 12, 150, 140, 299])).toEqual([
    "-f298-300",
    "-f10-20",
    "-f140-151",
    "-f140-151",
    "-f298-300",
  ]);
  expect(rendered()).toEqual([
    { inFrame: 140, outFrame: 151 },
    { inFrame: 298, outFrame: 300 },
  ]);
  await expect(names([12, 300])).rejects.toThrow(
    "Frame 300 is past the end (300 frames). Pick frames below 300.",
  );
  // A one-frame draft can't be read back, so it is not reused.
  await draft(undefined, signal, { range: { inFrame: 60, outFrame: 61 } });
  expect(await names([60])).toEqual(["-f60-62"]);
  rendered();
  // Groups covering most of the sequence render the full draft instead.
  expect(await names([30, 60, 90, 120, 150, 180])).toEqual(Array(6).fill(""));
  expect(rendered()).toEqual([null]);
  // Once the full draft exists it wins.
  expect(await names([12])).toEqual([""]);
  expect(rendered()).toEqual([]);
});

test("a blurred draft never shares a file with the plain one of its range", async () => {
  const draft = fakeRender("blur-names");
  const signal = new AbortController().signal;
  const range = { inFrame: 3, outFrame: 9 };
  const plain = await draft(undefined, signal, { range });
  const blurred = await draft(undefined, signal, { range, blur: true });
  expect(blurred.path).not.toBe(plain.path);
  expect(renderModule.render).toHaveBeenCalledTimes(2);
  expect(await draft(undefined, signal, { range })).toMatchObject({ path: plain.path, ms: null });
  expect(await draft(undefined, signal, { range, blur: true })).toMatchObject({
    path: blurred.path,
    ms: null,
  });
  const [held] = await draft.forFrames(undefined, signal, [5]);
  expect(held!.path).toBe(plain.path);
  expect(renderModule.render).toHaveBeenCalledTimes(2);
  // A blurred draft alone is never handed out as a plain one.
  await draft(undefined, signal, { range: { inFrame: 20, outFrame: 24 }, blur: true });
  const [sharp] = await draft.forFrames(undefined, signal, [22]);
  expect(basename(sharp!.path)).toBe(
    `${draftName(1, "seq", DEFAULT_STYLE_PRESET, recipeFor(), { inFrame: 22, outFrame: 24 })}.mp4`,
  );

  const more = resolveStylePreset({ motion: { blurSamples: 32 } });
  const name = (style: ReadonlyStylePreset, blur: boolean) =>
    draftName(1, "seq", style, recipeFor(), range, blur);
  expect(name(more, false)).toBe(name(DEFAULT_STYLE_PRESET, false));
  expect(name(more, true)).not.toBe(name(DEFAULT_STYLE_PRESET, true));
});

test("a blurred draft shows the blur of an export of the same frames", async () => {
  const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
  const { ffmpeg } = await resolveTools(DEFAULT_BUILD, toolsDir);
  const at = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
  const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
  const item = {
    id: id(30),
    kind: "graphics",
    range: { in: at(0), out: at(9) },
    transform: {
      positionXPermille: 0,
      positionYPermille: 0,
      scaleXPermille: 1_000,
      scaleYPermille: 1_000,
      rotationMilliDegrees: 0,
      opacityPermille: 1_000,
    },
    keyframes: [
      { property: "positionXPermille", frame: 0, value: -200 },
      { property: "positionXPermille", frame: 8, value: 200 },
    ],
    layers: [
      {
        kind: "rect",
        box: { xPermille: 475, yPermille: 450, widthPermille: 50, heightPermille: 100 },
        color: "#ffffff",
      },
    ],
  };
  const project = projectSchema.parse({
    id: id(99),
    name: "P",
    assets: [],
    sequences: [
      {
        id: id(10),
        name: "S",
        rate: { numerator: 30, denominator: 1 },
        width: 1920,
        height: 1080,
        audioSampleRate: 48_000,
        tracks: [{ id: id(20), kind: "graphics", items: [item] }],
      },
    ],
    activeSequenceId: id(10),
  });
  const cacheDir = join(work, "cache");
  const log = () => {};
  const range = { inFrame: 3, outFrame: 6 };
  const signal = new AbortController().signal;
  const draft = createDraftRenderer({
    load: () => ({ project, revision: 1 }) as Snapshot,
    appDataDir: work,
    projectId: "same-blur",
    toolsDir,
    cacheDir,
    log,
  });
  const outPath = join(work, "same-blur.mp4");
  await renderModule.render(project, id(10), {
    quality: "export",
    outPath,
    toolsDir,
    cacheDir,
    log,
    range,
  });
  const pixels = async (path: string) => {
    const raw = `${path}.gray`;
    await runFfmpeg(
      ffmpeg,
      ["-i", path, "-vf", "scale=960:540:flags=area,format=gray", "-f", "rawvideo", "-y", raw],
      { label: "read back" },
    );
    return fs.readFileSync(raw);
  };
  const exported = await pixels(outPath);
  const blurred = await pixels((await draft(undefined, signal, { range, blur: true })).path);
  const plain = await pixels((await draft(undefined, signal, { range })).path);
  expect(exported).toHaveLength(960 * 540 * 3);
  // Mean difference over the frame, 0 to 255.
  const apart = (a: Uint8Array, b: Uint8Array) => {
    expect(a.length).toBe(b.length);
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
    return sum / a.length;
  };
  expect(apart(blurred, exported)).toBeLessThan(0.05);
  expect(apart(plain, exported)).toBeGreaterThan(0.4);
  expect(apart(plain, blurred)).toBeGreaterThan(0.4);
}, 30_000);

test("a range starting after the clip audio has ended renders", async () => {
  const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
  const tools = await resolveTools(DEFAULT_BUILD, toolsDir);
  const clip = join(work, "short-sound.mp4");
  await runFfmpeg(
    tools.ffmpeg,
    ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=2", "-f", "lavfi", "-i", "sine=d=0.5"].concat([
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      "-y",
      clip,
    ]),
    { label: "fixture" },
  );
  const at = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
  const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
  const item = {
    id: id(30),
    kind: "video",
    range: { in: at(0), out: at(60) },
    source: { kind: "asset", assetId: id(2) },
    sourceIn: at(0),
    transform: {
      positionXPermille: 0,
      positionYPermille: 0,
      scaleXPermille: 1_000,
      scaleYPermille: 1_000,
      rotationMilliDegrees: 0,
      opacityPermille: 1_000,
    },
    gainMilliDecibels: 0,
  };
  const project = projectSchema.parse({
    id: id(99),
    name: "P",
    assets: [{ id: id(2), name: "clip", path: clip, media: "video" }],
    sequences: [
      {
        id: id(10),
        name: "S",
        rate: { numerator: 30, denominator: 1 },
        width: 160,
        height: 90,
        audioSampleRate: 48_000,
        tracks: [{ id: id(20), kind: "video", items: [item] }],
      },
    ],
    activeSequenceId: id(10),
  });
  const draft = createDraftRenderer({
    load: () => ({ project, revision: 1 }) as Snapshot,
    appDataDir: work,
    projectId: "short-sound",
    toolsDir,
    cacheDir: join(work, "cache"),
    log: () => {},
  });
  const part = await draft(undefined, new AbortController().signal, {
    range: { inFrame: 30, outFrame: 60 },
  });
  const info = await probeMedia(tools.ffprobe, part.path);
  expect(info.video).not.toBeNull();
  expect(info.audio).toHaveLength(1);
}, 30_000);

test("an export with something moving inside the shutter is put together on the card", () => {
  const at = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
  const slide = {
    keyframes: [
      { property: "positionXPermille", frame: 0, value: 0 },
      { property: "positionXPermille", frame: 9, value: 500 },
    ],
  };
  const onCard = (
    extra: object,
    options: Parameters<typeof renderModule.rendersOnCard>[1] = { quality: "export" },
    style: ReadonlyStylePreset = DEFAULT_STYLE_PRESET,
    camera?: object,
  ) => {
    const range = { in: at(0), out: at(30) };
    const item = { id: "a", kind: "graphics", range, transform: {}, layers: [], ...extra };
    const sequence = { tracks: [{ kind: "graphics", items: [item] }], camera };
    return renderModule.rendersOnCard(sequence as unknown as Sequence, options, style);
  };
  expect(onCard({})).toBe(false);
  expect(onCard(slide)).toBe(true);
  expect(onCard({ ...slide, motionBlur: false })).toBe(false);
  expect(onCard({ ...slide, kind: "caption", text: "one" })).toBe(true);
  expect(onCard(slide, { quality: "draft" })).toBe(false);
  expect(onCard(slide, { quality: "export", motionBlur: NO_MOTION_BLUR })).toBe(false);
  const off = resolveStylePreset({ motion: { blurSamples: 1 } });
  expect(onCard(slide, { quality: "export" }, off)).toBe(false);
  expect(onCard({ ...slide, motionBlur: true }, { quality: "export" }, off)).toBe(true);
  const asExport = { quality: "draft", exportBlur: true } as const;
  expect(onCard({}, asExport)).toBe(false);
  expect(onCard(slide, asExport)).toBe(true);
  expect(onCard({ ...slide, motionBlur: false }, asExport)).toBe(false);
  expect(onCard(slide, asExport, off)).toBe(false);
  expect(onCard({ ...slide, motionBlur: true }, asExport, off)).toBe(true);
  // The camera's focus blur is drawn on it in drafts too.
  const deep = { depthPermille: 900 };
  expect(onCard(deep, { quality: "draft" }, DEFAULT_STYLE_PRESET, { blurPermille: 20 })).toBe(true);
  expect(onCard(deep, { quality: "draft" }, DEFAULT_STYLE_PRESET, {})).toBe(false);
});

test("the card, its driver and the CPU each name their own draft", () => {
  const names = [CPU, "one, driver 1", "one, driver 2", "two, driver 1"].map((by) =>
    draftName(1, "seq", DEFAULT_STYLE_PRESET, recipeFor({ drawnBy: by })),
  );
  expect(new Set(names).size).toBe(4);
  expect(names[0]).toBe(draftName(1, "seq", DEFAULT_STYLE_PRESET));
});

test("the encoder and its FFmpeg build each name their own draft", () => {
  const names = [
    {},
    { encoder: "h264_nvenc" as const },
    { build: "7.1" as const },
    { encoder: "h264_nvenc" as const, build: "7.1" as const },
  ].map((made) => draftName(1, "seq", DEFAULT_STYLE_PRESET, recipeFor(made)));
  expect(new Set(names).size).toBe(4);
});

test("footage decoded on the card names its own draft, by what the render ended up using", async () => {
  const mode = spyOn(renderDecode, "decodeMode").mockResolvedValue("card");
  let used: "card" | "software" = "card";
  const render = spyOn(renderModule, "render").mockImplementation(async (_p, _s, options) => {
    writeFileSync(options.outPath, "new");
    const made = { encoder: "libx264", build: DEFAULT_BUILD, decode: used, drawnBy: CPU } as const;
    return { ms: 1, width: 160, height: 90, ...made, graphicsDraws: 0, notes: [] };
  });
  const out = { value: 30, rateNumerator: 30, rateDenominator: 1 };
  const tracks = [{ kind: "video", items: [{ kind: "video", range: { in: out, out } }] }];
  const sequence = { id: "seq", width: 160, height: 90, tracks };
  const project = { activeSequenceId: "seq", sequences: [sequence] } as unknown as Project;
  const nameOf = (decode: "card" | "software") =>
    `${draftName(1, "seq", DEFAULT_STYLE_PRESET, recipeFor({ decode }))}.mp4`;
  expect(nameOf("card")).not.toBe(nameOf("software"));
  const make = (projectId: string) =>
    createDraftRenderer({
      load: () => ({ project, revision: 1 }) as Snapshot,
      appDataDir: work,
      projectId,
      toolsDir: work,
      cacheDir: join(work, "cache"),
      log: () => {},
      style: DEFAULT_STYLE_PRESET,
    });
  const { signal } = new AbortController();
  try {
    const draft = make("decoded");
    expect(basename((await draft(undefined, signal)).path)).toBe(nameOf("card"));
    await draft(undefined, signal);
    expect(render).toHaveBeenCalledTimes(1);
    used = "software";
    expect(basename((await make("fell-back-decode")(undefined, signal)).path)).toBe(
      nameOf("software"),
    );
    // Card decoding is still on, but this revision is known to end up in software.
    const damaged = make("fell-back-again");
    const first = await damaged(undefined, signal);
    const calls = render.mock.calls.length;
    expect(await damaged(undefined, signal)).toMatchObject({ path: first.path, ms: null });
    const [frame] = await damaged.forFrames(undefined, signal, [4]);
    expect(frame!.path).toBe(first.path);
    expect(render).toHaveBeenCalledTimes(calls);
  } finally {
    mode.mockRestore();
    render.mockRestore();
  }
});

// On Windows' software card; elsewhere there is none to name a draft after.
describe.if(process.platform === "win32")("a sequence with a tilted card", () => {
  let by = "";
  beforeAll(async () => {
    resetCard();
    await openCard({ log: () => {}, adapter: "Microsoft" });
    by = await drawnWith({ log: () => {} });
  }, 30_000);
  afterAll(() => resetCard());

  const signal = new AbortController().signal;
  const nameOf = (drawnBy: string) =>
    `${draftName(1, "seq", DEFAULT_STYLE_PRESET, recipeFor({ drawnBy }))}.mp4`;
  // drawnBy: what the fake render says it drew with.
  function tilted(projectId: string, drawnBy: () => string, scene: "tilted" | "soft" = "tilted") {
    const item = {
      id: "card",
      kind: "graphics",
      range: {
        in: { value: 0, rateNumerator: 30, rateDenominator: 1 },
        out: { value: 30, rateNumerator: 30, rateDenominator: 1 },
      },
      transform: scene === "tilted" ? { rotationYMilliDegrees: 30_000 } : {},
      layers: [{ kind: "rect" }],
      ...(scene === "soft" ? { depthPermille: 900 } : {}),
    };
    const tracks = [{ kind: "graphics", items: [item] }];
    const render = spyOn(renderModule, "render").mockImplementation(async (_p, _s, options) => {
      writeFileSync(options.outPath, "new");
      const notes = ["a note"];
      const size = { width: 160, height: 90 };
      const made = { encoder: "libx264", build: DEFAULT_BUILD, decode: "software" } as const;
      return { ms: 1, ...size, ...made, graphicsDraws: 0, drawnBy: drawnBy(), notes };
    });
    const camera = scene === "soft" ? { blurPermille: 20 } : undefined;
    const sequence = { id: "seq", width: 160, height: 90, tracks, camera };
    const project = { activeSequenceId: "seq", sequences: [sequence] } as unknown as Project;
    const draft = createDraftRenderer({
      load: () => ({ project, revision: 1 }) as Snapshot,
      appDataDir: work,
      projectId,
      toolsDir: work,
      cacheDir: join(work, "cache"),
      log: () => {},
      style: DEFAULT_STYLE_PRESET,
    });
    return { draft, render, files: () => readdirSync(join(work, "drafts", projectId)).sort() };
  }

  test.each(["tilted", "soft"] as const)(
    "asked frames reuse the %s draft drawn on the card",
    async (scene) => {
      expect(by).toStartWith("microsoft-basic-render-driver, driver ");
      const { draft, render } = tilted(`on-card-${scene}`, () => by, scene);
      const full = await draft(undefined, signal);
      expect(basename(full.path)).toBe(nameOf(by));
      const [frame] = await draft.forFrames(undefined, signal, [4]);
      expect(frame!.path).toBe(full.path);
      expect(frame!.notes).toEqual(["a note"]);
      expect(render).toHaveBeenCalledTimes(1);
    },
  );

  test("a card that fails part-way leaves a CPU draft, and nothing under the card's name", async () => {
    const { draft, files } = tilted("fell-back", () => CPU);
    const made = await draft(undefined, signal);
    expect(basename(made.path)).toBe(nameOf(CPU));
    expect(made.notes).toEqual(["a note"]);
    expect(files()).toEqual([nameOf(CPU), nameOf(CPU).replace(".mp4", ".notes.json")].sort());
  });

  test("a CPU draft that is already there is kept", async () => {
    const dir = join(work, "drafts", "kept");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, nameOf(CPU)), "old");
    const { draft, files } = tilted("kept", () => CPU);
    const made = await draft(undefined, signal);
    expect(fs.readFileSync(made.path, "utf8")).toBe("old");
    expect(files()).toEqual([nameOf(CPU)]);
  });
});
