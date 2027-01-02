import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import {
  lookPreset,
  projectStyle,
  copiesOf,
  DEFAULT_STYLE_PRESET,
  type Command,
  type MediaInfo,
  type OverlayItem,
  type Project,
} from "@ummea/core";
import { SOUND_LIMIT_MS, SOUNDS_TOTAL_MS, type MeasureSound } from "./clip-sound";
import { createEditTools } from "./edit-tools";
import { openJournal } from "./journal";
import { MEDIA_TOOL_TIMEOUT_MS } from "./video-shared";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const PROJECT = id(99);
const SEQ = id(10);
const IMAGE = id(1);
const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};
const line = {
  type: "line",
  points: [
    [100, 500],
    [900, 500],
  ],
};
const box = { xPermille: 0, yPermille: 0, widthPermille: 500, heightPermille: 500 };

// One graphics track: a stroked line (id 30) and a plain rect (id 31); one image track (id 32).
const items: Command[] = [
  {
    type: "addTrack",
    sequenceId: SEQ,
    index: 0,
    track: { id: id(20), kind: "graphics", items: [] },
  },
  { type: "addTrack", sequenceId: SEQ, index: 1, track: { id: id(21), kind: "video", items: [] } },
  {
    type: "addItem",
    sequenceId: SEQ,
    trackId: id(20),
    index: 0,
    item: {
      id: id(30),
      kind: "graphics",
      range: { in: t(0), out: t(30) },
      transform,
      layers: [{ kind: "shape", geometry: line, stroke: "#ffffff", strokeWidthPermille: 10 }],
    },
  } as Command,
  {
    type: "addItem",
    sequenceId: SEQ,
    trackId: id(20),
    index: 1,
    item: {
      id: id(31),
      kind: "graphics",
      range: { in: t(30), out: t(60) },
      transform,
      layers: [{ kind: "rect", box, color: "#ff0000" }],
    },
  } as Command,
  {
    type: "addItem",
    sequenceId: SEQ,
    trackId: id(21),
    index: 0,
    item: {
      id: id(32),
      kind: "image",
      range: { in: t(0), out: t(30) },
      assetId: IMAGE,
      transform,
    },
  } as Command,
];

const unread = async (): Promise<MediaInfo> => Promise.reject(new Error("no such file"));

const heard: MeasureSound = async (path) => (path.endsWith("loud.mp4") ? -9 : null);

function setup(probe = unread, soundFor: (signal?: AbortSignal) => MeasureSound = () => heard) {
  const journal = openJournal(":memory:");
  const project: Project = {
    id: PROJECT,
    name: "Demo",
    assets: [{ id: IMAGE, name: "still", path: "/nowhere/still.png", media: "image" }],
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
  journal.createProject(project);
  const ctx = {
    journal,
    projectId: PROJECT,
    runId: "run-1",
    appDataDir: "",
    toolsDir: "",
    cacheDir: "",
    getKey: async () => null,
    log: () => {},
  };
  const tools = createEditTools(ctx, {
    load: () => journal.load(PROJECT),
    styleOf: () => DEFAULT_STYLE_PRESET,
    probe,
    soundFor,
  });
  const call = async (tool: keyof typeof tools, input: Record<string, unknown>) => {
    const { execute, parameters } = tools[tool];
    const signal = new AbortController().signal;
    const r = (await execute(parameters.parse(input), { signal })) as
      | string
      | { content: string; isError?: boolean };
    return typeof r === "string" ? { content: r } : r;
  };
  const item = (itemId: string) =>
    journal
      .load(PROJECT)
      .project.sequences[0]!.tracks.flatMap((tr) => tr.items)
      .find((i) => i.id === itemId) as Record<string, unknown>;
  return { journal, tools, call, item };
}

describe("edit tools", () => {
  test("motion_preset stagger sets drawStaggerPermille in one undo step", async () => {
    const { call, item, journal } = setup();
    await call("editTimeline", { commands: items });
    const r = await call("motionPreset", {
      sequenceId: SEQ,
      itemId: id(30),
      entrance: "drawOn",
      exit: "none",
      stagger: 250,
    });
    expect(r.content).toStartWith("Done.");
    expect(item(id(30)).drawStaggerPermille).toBe(250);
    expect((await call("undo", {})).content).toStartWith("Undid 1 step.");
    expect(item(id(30)).drawStaggerPermille).toBeUndefined();
    journal.close();
  });

  test("a glow and its keyed strength are set in one step, and one undo takes both off", async () => {
    const { item, call, journal } = setup();
    await call("editTimeline", { commands: items });
    const before = structuredClone(item(id(30)));
    const layers = (before.layers as object[]).map((layer) => ({
      ...layer,
      glow: { strengthPermille: 800, reachPermille: 120, hotPermille: 300 },
    }));
    const keyframes = [
      { property: "glowPermille", frame: 0, value: 0, easing: "easeOut" },
      { property: "glowPermille", frame: 6, value: 1_000 },
    ];
    const set = (key: string, value: unknown) => ({
      type: "setProperty",
      target: "item",
      id: id(30),
      key,
      value,
    });
    const commands = [set("layers", layers), set("keyframes", keyframes)];
    expect((await call("editTimeline", { commands })).content).toStartWith("Done.");
    expect(item(id(30))).toMatchObject({ layers, keyframes });
    expect((await call("undo", {})).content).toStartWith("Undid 1 step.");
    expect(item(id(30))).toEqual(before);
    journal.close();
  });

  test("a halo and its flow are set in one step, and one undo takes both off", async () => {
    const { item, call, journal } = setup();
    await call("editTimeline", { commands: items });
    const before = structuredClone(item(id(30)));
    const shadow = {
      color: "#000000",
      colors: ["#4f7cff", "#a34bff"],
      blurPermille: 80,
      offsetXPermille: 0,
      offsetYPermille: 0,
    };
    const value = {
      layers: (before.layers as object[]).map((layer) => ({ ...layer, shadow })),
      keyframes: [
        { property: "flowPermille", frame: 0, value: 0, easing: "linear" },
        { property: "flowPermille", frame: 6, value: 1_000 },
      ],
    };
    const commands = Object.entries(value).map(([key, v]) => ({
      type: "setProperty",
      target: "item",
      id: id(30),
      key,
      value: v,
    }));
    expect((await call("editTimeline", { commands })).content).toStartWith("Done.");
    expect(item(id(30))).toMatchObject(value);
    expect((await call("undo", {})).content).toStartWith("Undid 1 step.");
    expect(item(id(30))).toEqual(before);
    journal.close();
  });

  test("the craft doc's camera is taken as written, and half a scene gives a note", async () => {
    const { call, journal } = setup();
    await call("editTimeline", { commands: items });
    const doc = resolve(import.meta.dir, "../../../../docs/craft/motion-and-graphics.md");
    const written = readFileSync(doc, "utf8").match(/`(\{"zPermille".*?\})`/)![1]!;
    const camera = JSON.parse(written) as object;
    const film = { type: "setProperty", target: "sequence", id: SEQ, key: "camera", value: camera };
    const place = (n: number) => ({
      type: "setProperty",
      target: "item",
      id: id(n),
      key: "depthPermille",
      value: 500,
    });
    const said = async (...commands: object[]) =>
      (await call("editTimeline", { commands })).content.split("\n").slice(1);
    const flat = `Note: sequence ${SEQ} has items with depthPermille but no camera, so they draw flat. Set its camera.`;
    const empty = `Note: sequence ${SEQ} has a camera but no item with depthPermille, so nothing moves. Set depthPermille on the graphics items it should move.`;
    expect(await said(film)).toEqual([empty]);
    // Said once, not on every later edit.
    expect(await said({ ...film, value: { zPermille: 5 } })).toEqual([]);
    await call("undo", { steps: 2 });
    expect(await said(place(30))).toEqual([flat]);
    expect(await said(film, place(31))).toEqual([]);
    expect(journal.load(PROJECT).project.sequences[0]!.camera as object).toEqual(camera);
    const sharp = `Note: sequence ${SEQ} has a camera with a focusPermille but no blurPermille, so nothing goes soft. Set blurPermille in its camera.`;
    const focus = [{ property: "focusPermille", frame: 0, value: 500 }];
    expect(await said({ ...film, value: { keyframes: focus } })).toEqual([sharp]);
    expect(await said({ ...film, value: { keyframes: focus, blurPermille: 15 } })).toEqual([]);
    expect(await said({ ...film, value: { focusPermille: 0 } })).toEqual([sharp]);
    journal.close();
  });

  test("the craft doc's plan is taken as written, and undo restores what was there", async () => {
    const { call, journal } = setup();
    const doc = resolve(import.meta.dir, "../../../../docs/craft/story-and-hooks.md");
    const written = readFileSync(doc, "utf8").match(/`(\{"leads".*?\})`/)![1]!;
    const plan = JSON.parse(written) as object;
    const save = (value: object) =>
      call("editTimeline", {
        commands: [{ type: "setProperty", target: "sequence", id: SEQ, key: "plan", value }],
      });
    const saved = () => journal.load(PROJECT).project.sequences[0]!;
    const empty = saved();
    expect((await save(plan)).content).toStartWith("Done.");
    expect(saved().plan as object).toEqual(plan);
    await save({ leads: "song", parts: [] });
    expect(saved().plan as object).toEqual({ leads: "song", parts: [] });
    const { revision } = journal.load(PROJECT);
    expect((await save({ ...plan, leads: "logo" })).isError).toBe(true);
    expect(journal.load(PROJECT).revision).toBe(revision);
    expect(saved().plan as object).toEqual({ leads: "song", parts: [] });
    await call("undo", {});
    expect(saved().plan as object).toEqual(plan);
    await call("undo", {});
    expect(saved()).toEqual(empty);
    expect(saved()).not.toHaveProperty("plan");
    journal.close();
  });

  test("the craft doc's drum is taken as written: leader, slider and soft sides", async () => {
    const { call, item, journal } = setup();
    const doc = resolve(import.meta.dir, "../../../../docs/craft/motion-and-graphics.md");
    const part = readFileSync(doc, "utf8").split("## Round a drum")[1]!.split("\n## ")[0]!;
    const [leader, slider, camera] = [...part.matchAll(/`(\{".*?\})`/g)].map(
      (m) => JSON.parse(m[1]!.replace("<leader>", id(40))) as Record<string, unknown>,
    );
    const track = (n: number, fields: object) => ({
      type: "addTrack",
      sequenceId: SEQ,
      index: 0,
      track: {
        id: id(n + 10),
        kind: "graphics",
        items: [
          { id: id(n), kind: "graphics", range: { in: t(0), out: t(151) }, transform, ...fields },
        ],
      },
    });
    const film = { type: "setProperty", target: "sequence", id: SEQ, key: "camera", value: camera };
    const commands = [track(40, leader!), track(41, slider!), film];
    const { content } = await call("editTimeline", { commands });
    expect(content).toStartWith("Done.");
    expect(content).not.toContain("Note:");
    expect(item(id(40))).toMatchObject(leader!);
    expect(item(id(41))).toMatchObject(slider!);
    expect(journal.load(PROJECT).project.sequences[0]!.camera as object).toEqual(camera!);
    journal.close();
  });

  test("the craft doc's soft lights are taken as written", async () => {
    const { call, item, journal } = setup();
    await call("editTimeline", { commands: items });
    const doc = resolve(import.meta.dir, "../../../../docs/craft/motion-and-graphics.md");
    const written = [...readFileSync(doc, "utf8").matchAll(/`(\{"layers".*?\})`/g)].map(
      (m) => JSON.parse(m[1]!) as Record<string, unknown>,
    );
    expect(written.map((w) => Object.keys(w))).toEqual([["layers", "mask"], ["layers"]]);
    for (const light of written) {
      const commands = Object.entries(light).map(([key, value]) => ({
        type: "setProperty",
        target: "item",
        id: id(30),
        key,
        value,
      }));
      expect((await call("editTimeline", { commands })).content).toStartWith("Done.");
      expect(item(id(30))).toMatchObject(light);
    }
    journal.close();
  });

  test("one edit of a repeat's lists updates every copy, and one undo restores them", async () => {
    const { call, item, journal } = setup();
    await call("editTimeline", { commands: items });
    const set = (key: string, value: unknown) => ({
      type: "setProperty",
      target: "item",
      id: id(31),
      key,
      value,
    });
    const bars = (sizes: [number, number][], colors: string[]) => ({
      count: 3,
      step: [100, 0],
      sizes,
      colors,
    });
    const copies = () =>
      copiesOf(item(id(31)) as unknown as Extract<OverlayItem, { kind: "graphics" }>).map(
        ({ copy, layers }) => [
          copy?.sizePermille[1],
          "color" in layers[0]! ? layers[0].color : undefined,
        ],
      );
    const layers = [{ kind: "rect", box, color: "each" }];
    const before = bars(
      [
        [1_000, 700],
        [1_000, 300],
      ],
      ["ink"],
    );
    await call("editTimeline", { commands: [set("layers", layers), set("repeat", before)] });
    const drawn = [
      [700, "ink"],
      [300, "ink"],
      [700, "ink"],
    ];
    expect(copies()).toEqual(drawn);
    const after = bars(
      [
        [1_000, 400],
        [1_000, 900],
        [1_000, 100],
      ],
      ["accent", "ink"],
    );
    const r = await call("editTimeline", { commands: [set("repeat", after)] });
    expect(r.content).toStartWith("Done.");
    expect(copies()).toEqual([
      [400, "accent"],
      [900, "ink"],
      [100, "accent"],
    ]);
    expect((await call("undo", {})).content).toStartWith("Undid 1 step.");
    expect(copies()).toEqual(drawn);
    const tooMany = await call("editTimeline", {
      commands: [set("repeat", { ...before, count: 501 })],
    });
    expect(tooMany.content).toContain("repeat takes 2 to 500 copies, got 501");
    journal.close();
  });

  test("motion_preset pattern staggers a group, and one undo removes it", async () => {
    const { call, item, journal } = setup();
    await call("editTimeline", { commands: items });
    const both = [id(30), id(32)];
    const r = await call("motionPreset", { sequenceId: SEQ, itemIds: both, pattern: "snap" });
    expect(r.content).toStartWith("Done.");
    for (const itemId of both) expect(item(itemId).keyframes).toBeDefined();
    expect((await call("undo", {})).content).toStartWith("Undid 1 step.");
    for (const itemId of both) expect(item(itemId).keyframes).toBeUndefined();
    journal.close();
  });

  test("motion_preset leave slides items out toward a side, and one undo removes it", async () => {
    const { call, item, journal } = setup();
    await call("editTimeline", { commands: items });
    const leave = { sequenceId: SEQ, itemIds: [id(30), id(32)], pattern: "leave", seconds: 0.2 };
    const r = await call("motionPreset", { ...leave, toward: "up" });
    expect(r.content).toStartWith("Done.");
    const { range, keyframes } = item(id(30)) as unknown as Extract<
      OverlayItem,
      { kind: "graphics" }
    >;
    const last = keyframes!.at(-1)!;
    expect(last.property).toBe("positionYPermille");
    expect(last.value).toBeLessThan(0);
    expect(last.frame).toBe(range.out.value - range.in.value - 1);
    expect((await call("undo", {})).content).toStartWith("Undid 1 step.");
    expect(item(id(30)).keyframes).toBeUndefined();
    const staggered = await call("motionPreset", { ...leave, gapSeconds: 0.1 });
    expect(staggered).toMatchObject({ isError: true });
    expect(staggered.content).toContain("not leave. Drop it.");
    journal.close();
  });

  test("motion_preset leave measures footage at its upright size, whole frame if unreadable", async () => {
    const video = { width: 1920, height: 1080, rate: { numerator: 30, denominator: 1 } };
    const tall = async () => ({ durationUs: null, audio: [], video: { ...video, rotation: 90 } });
    const ends = [];
    for (const probe of [unread, tall]) {
      const { call, item, journal } = setup(probe);
      await call("editTimeline", { commands: items });
      const leave = { sequenceId: SEQ, itemId: id(32), pattern: "leave", seconds: 0.2 };
      expect((await call("motionPreset", leave)).content).toStartWith("Done.");
      ends.push((item(id(32)).keyframes as { value: number }[]).at(-1)!.value);
      journal.close();
    }
    // 50.6 of 160 px wide: its right edge, at 105.3, ends 16.9 px in.
    expect(ends).toEqual([-667, -553]);
  });

  test("motion_preset rejects mixed arguments and changes nothing", async () => {
    const { call, journal } = setup();
    await call("editTimeline", { commands: items });
    const revision = journal.load(PROJECT).revision;
    const run = async (args: object) =>
      (await call("motionPreset", { sequenceId: SEQ, ...args })).content;
    expect(await run({})).toContain("exactly one of itemId or itemIds");
    expect(await run({ itemId: id(30), itemIds: [id(30)] })).toContain("exactly one of");
    expect(await run({ itemId: id(30), pattern: "snap", entrance: "pop" })).toContain("not both");
    expect(await run({ itemId: id(30), seconds: 1 })).toContain("seconds needs a pattern");
    expect(await run({ itemIds: [id(30)] })).toContain("itemIds needs a pattern");
    expect(journal.load(PROJECT).revision).toBe(revision);
    journal.close();
  });

  test("motion_preset stagger is bounded to whole permille", () => {
    const { tools, journal } = setup();
    const parse = (stagger: number) =>
      tools.motionPreset.parameters.safeParse({ sequenceId: SEQ, itemId: id(30), stagger }).success;
    expect([parse(0), parse(1000), parse(-1), parse(1001), parse(2.5)]).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
    journal.close();
  });

  test("motion_preset fails loudly on choices the item can't take, and changes nothing", async () => {
    const { call, item, journal } = setup();
    await call("editTimeline", { commands: items });
    const revision = journal.load(PROJECT).revision;
    const noStrokes = await call("motionPreset", {
      sequenceId: SEQ,
      itemId: id(31),
      entrance: "drawOn",
    });
    expect(noStrokes).toMatchObject({ isError: true });
    expect(noStrokes.content).toContain("add a stroked shape layer");
    const wipeOnImage = await call("motionPreset", {
      sequenceId: SEQ,
      itemId: id(32),
      entrance: "circleWipe",
    });
    expect(wipeOnImage).toMatchObject({ isError: true });
    expect(wipeOnImage.content).toContain("circleWipe masks graphics layers; this is a image item");
    const staggerAlone = await call("motionPreset", {
      sequenceId: SEQ,
      itemId: id(30),
      stagger: 500,
    });
    expect(staggerAlone.content).toContain("set entrance or exit to drawOn");
    const missing = await call("motionPreset", { sequenceId: SEQ, itemId: id(77) });
    expect(missing.content).toContain(`No item ${id(77)} in sequence ${SEQ}`);
    expect(journal.load(PROJECT).revision).toBe(revision);
    expect(item(id(32)).mask).toBeUndefined();
    journal.close();
  });

  test("motion_preset wipes set a mask on a graphics item, and undo removes it", async () => {
    const { call, item, journal } = setup();
    await call("editTimeline", { commands: items });
    for (const wipe of ["circleWipe", "chevronWipe"]) {
      const r = await call("motionPreset", {
        sequenceId: SEQ,
        itemId: id(31),
        entrance: wipe,
        exit: "none",
      });
      expect(r.content).toStartWith("Done.");
      expect(item(id(31)).mask).toBeDefined();
      await call("undo", {});
      expect(item(id(31)).mask).toBeUndefined();
    }
    journal.close();
  });

  test("edit_timeline holds a mask still and lets it go, one undo step each", async () => {
    const { call, item, journal } = setup();
    await call("editTimeline", { commands: items });
    const mask = { type: "ellipse", centre: [500, 500], rx: 200, ry: 200 };
    const set = (key: string, value?: unknown) => ({
      type: "setProperty",
      target: "item",
      id: id(31),
      key,
      value,
    });
    const still = () => item(id(31)).maskStill;
    const on = await call("editTimeline", {
      commands: [set("mask", mask), set("maskStill", true)],
    });
    expect(on.content).toStartWith("Done.");
    expect(still()).toBe(true);
    expect((await call("editTimeline", { commands: [set("maskStill")] })).content).toStartWith(
      "Done.",
    );
    expect("maskStill" in item(id(31))).toBe(false);
    expect((await call("undo", {})).content).toStartWith("Undid 1 step.");
    expect(still()).toBe(true);
    expect((await call("undo", {})).content).toStartWith("Undid 1 step.");
    expect(still()).toBeUndefined();
    expect(item(id(31)).mask).toBeUndefined();
    journal.close();
  });

  test("edit_timeline sets and clears follow, and says how to fix a bad one", async () => {
    const { call, item, journal } = setup();
    await call("editTimeline", { commands: items });
    const set = (value?: unknown) =>
      call("editTimeline", {
        commands: [{ type: "setProperty", target: "item", id: id(31), key: "follow", value }],
      });
    const follow = { itemId: id(30), upright: true };
    await set(follow);
    expect(item(id(31)).follow).toEqual(follow);
    const lost = await set({ itemId: id(77) });
    expect(lost).toMatchObject({ isError: true });
    expect(lost.content).toContain("Clear its follow or follow another item");
    expect(item(id(31)).follow).toEqual(follow);
    await set();
    expect(Object.hasOwn(item(id(31)), "follow")).toBe(false);
    journal.close();
  });

  test("edit_timeline merges style edits, clears with null or no value, and undo restores", async () => {
    const { call, journal } = setup();
    const set = (value?: unknown) => ({
      type: "setProperty",
      target: "project",
      id: PROJECT,
      key: "style",
      ...(value === undefined ? {} : { value }),
    });
    const edit = async (...commands: object[]) =>
      expect((await call("editTimeline", { commands })).content).toStartWith("Done.");
    const style = () => journal.load(PROJECT).project.style;
    const roles = { display: DEFAULT_STYLE_PRESET.type.roles.text };

    await edit(set({ motion: { blurSamples: 1 }, colour: { palette: { bg: "#101010" } } }));
    await edit(set({ type: { roles } }));
    await edit(set({ colour: { palette: { ink: "#fafafa" } } }));
    const full = {
      motion: { blurSamples: 1 },
      colour: { palette: { bg: "#101010", ink: "#fafafa" } },
      type: { roles },
    };
    expect(style()).toEqual(full);

    await edit(
      set({ motion: { blurShutter: 0.25 } }),
      set({ motion: { blurSamples: null }, type: null, grain: { amount: null } }),
    );
    const cleared = { motion: { blurShutter: 0.25 }, colour: full.colour, grain: {} };
    expect(style()).toEqual(cleared);
    await call("undo", {});
    expect(style()).toEqual(full);

    await edit(set());
    expect(Object.hasOwn(journal.load(PROJECT).project, "style")).toBe(false);
    await call("undo", {});
    expect(style()).toEqual(full);

    // Clearing first in one call starts the next edit from nothing.
    await edit(set(), set({ motion: { blurSamples: 4 } }));
    expect(style()).toEqual({ motion: { blurSamples: 4 } });
    await call("undo", {});
    expect(style()).toEqual(full);

    expect(await call("editTimeline", { commands: [set("loud")] })).toMatchObject({
      isError: true,
    });
    expect(style()).toEqual(full);

    // One easing means every job, so it replaces the saved job easings the edit doesn't set itself.
    const feel = () => style()?.motionFeel;
    const jobs = { arriveEasing: "bouncy", leaveEasing: "bouncy" };
    await edit(set({ motionFeel: { ...jobs, moveSeconds: 0.4 } }));
    await edit(set({ motionFeel: { easing: "linear" } }));
    expect(feel()).toEqual({ moveSeconds: 0.4, easing: "linear" });
    await call("undo", {});
    expect(feel()).toEqual({ ...jobs, moveSeconds: 0.4 });
    await edit(set({ motionFeel: { easing: "linear", leaveEasing: "easeIn" } }));
    expect(feel()).toEqual({ moveSeconds: 0.4, easing: "linear", leaveEasing: "easeIn" });
    await edit(set({ motionFeel: { travelEasing: "easeOut" } }));
    await edit(set({ motionFeel: { easing: null } }));
    expect(feel()).toEqual({ moveSeconds: 0.4, leaveEasing: "easeIn", travelEasing: "easeOut" });
    journal.close();
  });

  test("a null shadow or dash in a style edit turns the look's own off", async () => {
    const { call, journal } = setup();
    const set = (key: string, value: unknown) => ({
      type: "setProperty",
      target: "project",
      id: PROJECT,
      key,
      value,
    });
    const shape = () => projectStyle(journal.load(PROJECT).project).shape;
    await call("editTimeline", { commands: [set("look", "collage")] });
    expect(shape().shadow).not.toBeNull();
    expect(shape().dashPermille).not.toBeNull();
    const off = { shadow: null, dashPermille: null };
    await call("editTimeline", { commands: [set("style", { shape: off })] });
    expect(shape()).toMatchObject(off);
    // Clearing the group brings the look's own back.
    await call("editTimeline", { commands: [set("style", { shape: null })] });
    expect(shape()).toEqual(lookPreset("collage").shape);
    journal.close();
  });

  test("edit_timeline notes a points morph that folds, only when the edit touches it", async () => {
    const { call, item, journal } = setup();
    // The same L shape; the folding copy starts two corners further round.
    const corners = [
      [100, 100],
      [400, 100],
      [400, 600],
      [900, 600],
      [900, 900],
      [100, 900],
    ];
    const layer = (points: number[][], colour = "#ffffff") => ({
      kind: "shape",
      geometry: { type: "polygon", points: corners },
      morphTo: { type: "polygon", points },
      morphMatch: "points",
      stroke: colour,
      strokeWidthPermille: 10,
    });
    const folding = [...corners.slice(2), ...corners.slice(0, 2)];
    const setLayers = (itemId: string, ...layers: object[]) => ({
      type: "setProperty",
      target: "item",
      id: itemId,
      key: "layers",
      value: layers,
    });
    const edit = async (...commands: object[]) =>
      (await call("editTimeline", { commands })).content;
    const note = (itemId: string) =>
      `\nNote: morph drawn with nearest points, so it no longer folds: item ${itemId} step 1. To keep "points", list corners in the same order around each form.`;

    expect(await edit(...items)).toBe("Done. Revision 1.");
    expect(await edit(setLayers(id(30), layer(corners)))).toBe("Done. Revision 2.");
    expect(await edit(setLayers(id(30), layer(folding)))).toBe(`Done. Revision 3.${note(id(30))}`);
    expect(item(id(30)).layers).toEqual([layer(folding)]);

    // Other items, and other layers of the same item, don't bring the note back.
    expect(await edit(setLayers(id(31), { kind: "rect", box, color: "#00ff00" }))).toBe(
      "Done. Revision 4.",
    );
    expect(
      await edit(setLayers(id(30), layer(folding), { kind: "rect", box, color: "#00ff00" })),
    ).toBe("Done. Revision 5.");

    const added = {
      ...item(id(31)),
      id: id(33),
      range: { in: t(60), out: t(90) },
      layers: [layer(folding, "#ff0000")],
    };
    expect(
      await edit({ type: "addItem", sequenceId: SEQ, trackId: id(20), index: 2, item: added }),
    ).toBe(`Done. Revision 6.${note(id(33))}`);
    journal.close();
  });

  test("edit_timeline notes a morph that still folds on screen, with or without points match", async () => {
    const { call, item, journal } = setup();
    const layer = {
      kind: "shape",
      geometry: {
        type: "polygon",
        points: [
          [886, 505],
          [665, 625],
          [638, 753],
          [562, 887],
          [425, 775],
          [221, 797],
          [271, 553],
          [93, 449],
          [254, 288],
          [396, 272],
          [503, 326],
          [688, 126],
          [836, 226],
          [633, 455],
        ],
      },
      morphTo: {
        type: "polygon",
        points: [
          [233, 747],
          [288, 542],
          [95, 459],
          [285, 326],
          [410, 353],
          [498, 237],
          [566, 321],
          [654, 364],
          [653, 464],
          [791, 565],
          [843, 719],
          [579, 611],
          [484, 941],
          [328, 826],
        ],
      },
      stroke: "#ffffff",
      strokeWidthPermille: 10,
    };
    const edit = async (...commands: object[]) =>
      (await call("editTimeline", { commands })).content;
    const setLayers = (value: object[]) =>
      edit({ type: "setProperty", target: "item", id: id(30), key: "layers", value });
    const note = `\nNote: morph folds through itself on screen: item ${id(30)} step 1. Reorder corners or add an in-between form.`;

    await edit(...items);
    expect(await setLayers([layer])).toBe(`Done. Revision 2.${note}`);
    const points = { ...layer, morphMatch: "points" };
    expect(await setLayers([points])).toBe(`Done. Revision 3.${note}`);
    expect(item(id(30)).layers).toEqual([points]);
    expect(await setLayers([points, { kind: "rect", box, color: "#00ff00" }])).toBe(
      "Done. Revision 4.",
    );
    journal.close();
  });

  test("edit_timeline says what an added file sounds like, and undo takes it out", async () => {
    const { call, journal } = setup();
    const before = journal.load(PROJECT).project;
    const add = (n: number, name: string, media: string) => ({
      type: "addAsset",
      asset: { id: id(n), name, path: join(tmpdir(), name), media, soundLufs: -1 },
    });
    const r = await call("editTimeline", {
      commands: [add(71, "loud.mp4", "video"), add(72, "quiet.mp4", "video")],
    });
    expect(r.content).toBe(
      `Done. Revision 1.\nAsset ${id(71)} loud.mp4: own sound -9 LUFS.\nAsset ${id(72)} quiet.mp4: silent.`,
    );
    expect(journal.undo(PROJECT, 1).project).toEqual(before);
    journal.close();
  });

  test("tools that listen to added files outlast the listening", () => {
    const { tools, journal } = setup();
    expect(tools.editTimeline.timeoutMs).toBe(MEDIA_TOOL_TIMEOUT_MS);
    expect(tools.importMediaTool.timeoutMs).toBe(MEDIA_TOOL_TIMEOUT_MS);
    expect(SOUNDS_TOTAL_MS + SOUND_LIMIT_MS).toBeLessThan(MEDIA_TOOL_TIMEOUT_MS);
    journal.close();
  });

  test("edit_timeline stopped while it listens changes nothing", async () => {
    const stop = new AbortController();
    let given: AbortSignal | undefined;
    const { tools, journal } = setup(unread, (signal) => async () => {
      given = signal;
      stop.abort(new Error("stopped"));
      signal?.throwIfAborted();
      return -9;
    });
    const { execute, parameters } = tools.editTimeline;
    const asset = { id: id(71), name: "a", path: join(tmpdir(), "a.mp4"), media: "video" };
    const input = parameters.parse({ commands: [{ type: "addAsset", asset }] });
    expect(await execute(input, { signal: stop.signal })).toEqual({
      content: "stopped",
      isError: true,
    });
    expect(given).toBe(stop.signal);
    expect(journal.load(PROJECT).revision).toBe(0);
    journal.close();
  });

  test("edit_timeline keeps an edit the user makes while it listens", async () => {
    const rename = (value: string) =>
      ({ type: "setProperty", target: "project", id: PROJECT, key: "name", value }) as Command;
    const { call, journal } = setup(unread, () => async () => {
      const { revision } = journal.load(PROJECT);
      journal.apply(PROJECT, {
        baseRevision: revision,
        commands: [rename(`Mine ${revision}`)],
        actor: "user",
        label: "rename",
      });
      return -9;
    });
    const add = (n: number) => ({
      type: "addAsset",
      asset: { id: id(n), name: "a", path: join(tmpdir(), `${n}.mp4`), media: "video" },
    });
    expect((await call("editTimeline", { commands: [add(71)] })).content).toStartWith(
      "Done. Revision 2.",
    );
    const { project } = journal.load(PROJECT);
    expect(project.name).toBe("Mine 0");
    expect(project.assets.find((a) => a.id === id(71))?.soundLufs).toBe(-9);

    // The bad device would fail too; the stale revision is what the agent has to hear about.
    for (const extra of [{}, { device: { kind: "phone", itemId: id(40) } }]) {
      const { revision } = journal.load(PROJECT);
      const input = { commands: [add(72)], baseRevision: revision, ...extra };
      expect(await call("editTimeline", input)).toEqual({
        content: `Project changed: expected revision ${revision}, found ${revision + 1}. Reload and retry.`,
        isError: true,
      });
    }
    const after = journal.load(PROJECT);
    expect(after.project.name).toBe("Mine 3");
    expect(after.project.assets.some((a) => a.id === id(72))).toBe(false);
    journal.close();
  });

  test("edit_timeline refuses an SVG or an empty call before listening", async () => {
    let listened = 0;
    const { call, journal } = setup(unread, () => async () => ++listened);
    const add = (n: number, name: string, media: string) => ({
      type: "addAsset",
      asset: { id: id(n), name, path: join(tmpdir(), name), media },
    });
    const commands = [add(71, "a.mp4", "video"), add(72, "b.svg", "image")];
    expect((await call("editTimeline", { commands })).content).toContain("is an SVG");
    expect((await call("editTimeline", {})).content).toStartWith("Nothing to do");
    expect(listened).toBe(0);
    journal.close();
  });

  test("edit_timeline reports addAsset paths for the folder check", () => {
    const { tools, journal } = setup();
    const addAsset = {
      type: "addAsset",
      asset: { id: id(2), name: "b", path: "/media/b.mp4", media: "video" },
    };
    const rename = { type: "setProperty", target: "project", id: PROJECT, key: "name", value: "X" };
    const args = tools.editTimeline.parameters.parse({ commands: [rename, addAsset] });
    expect(tools.editTimeline.paths?.(args)).toEqual(["/media/b.mp4"]);
    journal.close();
  });

  test("punch_in with nothing to zoom says why and leaves the timeline alone", async () => {
    const { call, journal } = setup();
    await call("editTimeline", { commands: items });
    const revision = journal.load(PROJECT).revision;
    const r = await call("punchIn", {
      sequenceId: SEQ,
      trackId: id(21),
      cutFrames: [15],
      zoomPermille: 1000,
    });
    expect(r).toMatchObject({ isError: true });
    expect(r.content).toStartWith("Nothing to zoom");
    expect(journal.load(PROJECT).revision).toBe(revision);
    journal.close();
  });

  describe("device", () => {
    const PHONE = id(40);
    const place = { itemId: PHONE, trackId: id(20), startFrame: 5, endFrame: 45 };
    type Drawn = { layers: { kind: string; box?: Record<string, number>; texture?: object }[] };
    const pictureIn = (made: Record<string, unknown>) =>
      (made as unknown as Drawn).layers.find((l) =>
        JSON.stringify(l.texture ?? "").includes("image"),
      );

    test("one call adds the track and the phone, and one undo removes both", async () => {
      const { call, item, journal } = setup();
      const r = await call("editTimeline", {
        commands: items.slice(0, 1),
        device: { kind: "phone", ...place, rotationYMilliDegrees: 25_000, xPermille: 120 },
      });
      expect(r).toEqual({ content: "Done. Revision 1." });
      expect(item(PHONE)).toMatchObject({
        kind: "graphics",
        range: { in: t(5), out: t(45) },
        transform: { positionXPermille: 120, rotationYMilliDegrees: 25_000 },
      });
      expect(JSON.stringify(journal.load(PROJECT).project)).not.toContain("device");
      expect((await call("undo", {})).content).toStartWith("Undid 1 step.");
      expect(journal.load(PROJECT).project.sequences[0]!.tracks).toEqual([]);
      journal.close();
    });

    test("an existing item gets a new screen and keeps its place, keys and timing", async () => {
      const { call, item, journal } = setup();
      await call("editTimeline", { commands: items, device: { kind: "phone", ...place } });
      const keyframes = [
        { property: "rotationYMilliDegrees", frame: 0, value: -20_000 },
        { property: "rotationYMilliDegrees", frame: 30, value: 20_000 },
      ];
      await call("editTimeline", {
        commands: [
          { type: "setProperty", target: "item", id: PHONE, key: "keyframes", value: keyframes },
        ],
      });
      const { layers: before, ...kept } = item(PHONE);
      const text = {
        kind: "text",
        box: { ...box, widthPermille: 1_200 },
        text: "Hi",
        color: "ink",
        fontSizePermille: 40,
      };
      const ellipse = {
        kind: "shape",
        geometry: { type: "ellipse", centre: [500, 500], rx: 500, ry: 500 },
        stroke: "ink",
        strokeWidthPermille: 1,
      };
      const r = await call("editTimeline", {
        device: { kind: "phone", itemId: PHONE, layers: [text, ellipse], xPermille: 50 },
      });
      const { layers, ...after } = item(PHONE);
      expect(after).toEqual(kept);
      expect(layers).toHaveLength((before as unknown[]).length + 2);
      expect(r.content.split("\n").slice(1)).toEqual([
        "Note: device.layers 0, 1 (from 0) run past the screen's edge or corner and show there. Keep them inside 0-1000 (radii are of its height), clear of the corners.",
        `Note: item ${PHONE} kept its own place and timing; xPermille did nothing. Move it with commands.`,
      ]);
      journal.close();
    });

    test("a morph on the screen that folds is noted, only when it is new", async () => {
      const { call, journal } = setup();
      const corners = [
        [100, 100],
        [400, 100],
        [400, 600],
        [900, 600],
        [900, 900],
        [100, 900],
      ];
      const folding = [...corners.slice(2), ...corners.slice(0, 2)];
      const layer = (points: number[][], stroke = "#ffffff") => ({
        kind: "shape",
        geometry: { type: "polygon", points: corners },
        morphTo: { type: "polygon", points },
        morphMatch: "points",
        stroke,
        strokeWidthPermille: 10,
      });
      const show = async (device: object, commands?: object[]) =>
        (await call("editTimeline", { commands, device: { kind: "phone", ...device } })).content;
      const note = `\nNote: morph drawn with nearest points, so it no longer folds: item ${PHONE} step 1. To keep "points", list corners in the same order around each form.`;

      const placed = await show({ ...place, layers: [layer(folding)] }, items);
      expect(placed).toBe(`Done. Revision 1.${note}`);
      const rebuild = (...layers: object[]) => show({ itemId: PHONE, layers });
      expect(await rebuild(layer(folding), layer(corners))).toBe("Done. Revision 2.");
      expect(await rebuild(layer(folding, "#ff0000"))).toBe(`Done. Revision 3.${note}`);
      expect(await rebuild(layer(corners))).toBe("Done. Revision 4.");
      const other = { ...place, itemId: id(41), startFrame: 50, endFrame: 80 };
      expect(await show({ ...other, layers: [layer(corners)] })).toBe("Done. Revision 5.");
      journal.close();
    });

    test("a window takes the picture's own shape", async () => {
      const { call, item, journal } = setup();
      const dir = mkdtempSync(join(tmpdir(), "ummea-device-"));
      const path = join(dir, "wide.png");
      writeFileSync(path, createCanvas(300, 100).toBuffer("image/png"));
      const asset = { id: id(2), name: "Wide", path, media: "image" };
      const r = await call("editTimeline", {
        commands: [...items.slice(0, 1), { type: "addAsset", asset }],
        device: { kind: "window", ...place, assetId: id(2), heightPermille: 300 },
      });
      expect(r.content).toBe("Done. Revision 1.");
      const { box: screen } = pictureIn(item(PHONE))!;
      const shape = (screen!.widthPermille! * 160) / (screen!.heightPermille! * 90);
      expect(shape).toBeCloseTo(3, 1);
      rmSync(dir, { recursive: true, force: true });
      journal.close();
    });

    test("the smallest window is placed", async () => {
      const { call, item, journal } = setup();
      const r = await call("editTimeline", {
        commands: items.slice(0, 1),
        device: { kind: "window", ...place, heightPermille: 50 },
      });
      expect(r).toEqual({ content: "Done. Revision 1." });
      expect(item(PHONE)).toMatchObject({ kind: "graphics" });
      journal.close();
    });

    test("errors name the field and the fix, and change nothing", async () => {
      const { call, journal } = setup();
      await call("editTimeline", { commands: items });
      const { revision } = journal.load(PROJECT);
      const refused = async (device?: object) => {
        const r = await call(
          "editTimeline",
          device ? { device: { kind: "phone", ...device } } : {},
        );
        expect(r.isError).toBe(true);
        return r.content;
      };
      expect(await refused()).toBe("Nothing to do: give commands or device.");
      expect(await refused({ itemId: PHONE })).toBe(
        `device needs trackId, startFrame, endFrame to place new item ${PHONE}.`,
      );
      expect(await refused({ ...place, kind: "tablet" })).toBe("device.kind: Use phone or window.");
      expect(await refused({ ...place, endFrame: 5 })).toBe(
        "device.endFrame: must be over startFrame 5.",
      );
      expect(await refused({ ...place, trackId: id(21) })).toBe(
        `device.trackId: ${id(21)} is not a graphics track; use one that is.`,
      );
      expect(await refused({ ...place, trackId: id(77) })).toBe(
        `device.trackId: No track ${id(77)}. Check the ids in read_project.`,
      );
      expect(await refused({ ...place, itemId: id(32) })).toBe(
        `device.itemId: ${id(32)} is not a graphics item; use a new UUID.`,
      );
      expect(await refused({ ...place, assetId: id(78) })).toContain(`No asset ${id(78)}`);
      expect(await refused({ ...place, kind: "window", aspect: 5, heightPermille: 1_500 })).toBe(
        "device.heightPermille: 1500 makes it 4.2 frames wide; use 675 or less.",
      );
      expect(journal.load(PROJECT).revision).toBe(revision);
      journal.close();
    });

    test("a layer too big for the device's size is named as given, with what fits", async () => {
      const { call, journal } = setup();
      await call("editTimeline", { commands: items });
      const { revision } = journal.load(PROJECT);
      const show = (layers: object[], heightPermille = 2_000) =>
        call("editTimeline", { device: { kind: "phone", ...place, heightPermille, layers } });
      const words = { kind: "text", box, text: "Hi", color: "ink" };
      const text = (fontSizePermille: number) => ({ ...words, fontSizePermille });
      const line = (y: number, strokeWidthPermille = 10) => ({
        kind: "shape",
        geometry: {
          type: "line",
          points: [
            [500, 500],
            [500, y],
          ],
        },
        stroke: "ink",
        strokeWidthPermille,
      });
      const tooBig = (field: string, fits: string) =>
        `device.layers.${field} at this device size; use ${fits}, or lower device.heightPermille.`;
      // Off the screen, so it draws nothing; the next layer still counts as 1.
      const off = { kind: "rect", box: { ...box, xPermille: 1_500 }, color: "ink" };
      const cases: [object[], string, number?][] = [
        [[text(600)], tooBig("0.fontSizePermille: 600 is too big", "522 or less")],
        [[off, line(600, 150)], tooBig("1.strokeWidthPermille: 150 is too big", "104 or less")],
        [[line(1_500)], tooBig("0.geometry.points.1.1: 1500 is too big", "1025 or less")],
        [[line(-500)], tooBig("0.geometry.points.1.1: -500 is too small", "-18 or more")],
        [
          [{ ...words, step: 8 }],
          tooBig("0.step: 8 is too big", "fontSizePermille 521 or less instead"),
        ],
        [
          [{ ...text(40), box: { ...box, widthPermille: 0.001 } }],
          "device.layers.0.box.widthPermille: 0.001 is too small at this device size; use 1 or more, or raise device.heightPermille.",
          50,
        ],
      ];
      for (const [layers, content, height] of cases)
        expect(await show(layers, height)).toMatchObject({ isError: true, content });
      expect(journal.load(PROJECT).revision).toBe(revision);

      // What each error says to use does fit.
      const fitting = [text(522), line(1_025), line(-18), line(600, 104)];
      expect((await show(fitting)).isError).toBeUndefined();
      journal.close();
    });
  });

  test("undo stops at another run's step", async () => {
    const { call, journal } = setup();
    journal.apply(PROJECT, {
      baseRevision: journal.load(PROJECT).revision,
      commands: [
        {
          type: "setProperty",
          target: "project",
          id: PROJECT,
          key: "name",
          value: "other",
        } as Command,
      ],
      actor: "agent",
      runId: "run-2",
      label: "other run",
    });
    await call("editTimeline", {
      commands: [
        { type: "setProperty", target: "project", id: PROJECT, key: "name", value: "mine" },
      ],
    });
    const r = await call("undo", { steps: 5 });
    expect(r.content).toContain("Undid 1 step.");
    expect(r.content).toContain('Stopped at "other run" by the another run.');
    expect(journal.load(PROJECT).project.name).toBe("other");
    journal.close();
  });
});
