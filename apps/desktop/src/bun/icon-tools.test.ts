import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Project } from "@ummea/core";
import { iconSet } from "./icon-tools";
import { SEQ, PROJECT, clip, id, setup, useClip } from "./video-tools-fixtures";

useClip();

const TRACK = id(50);
const ICON = id(60);
const place = { itemId: ICON, trackId: TRACK, startFrame: 0, endFrame: 30 };
const look = { sizePermille: 700, color: "accent" };

function start() {
  const made = setup();
  made.journal.apply(PROJECT, {
    baseRevision: made.journal.load(PROJECT).revision,
    commands: [
      {
        type: "addTrack",
        sequenceId: SEQ,
        index: 0,
        track: { id: TRACK, kind: "graphics", items: [] },
      },
    ],
    actor: "user",
    label: "track",
  });
  const project = () => made.journal.load(PROJECT).project;
  const icon = () => {
    const item = itemsOf(project()).find((i) => i.id === ICON);
    if (item?.kind !== "graphics") throw new Error("no icon item");
    return item;
  };
  const show = (input: object) => made.call("place_icon", { ...look, ...input });
  return { ...made, project, icon, show };
}
const itemsOf = (project: Project) =>
  project.sequences.flatMap((s) =>
    s.tracks.flatMap((t) => t.items as { id: string; kind: string }[]),
  ) as Extract<Project["sequences"][number]["tracks"][number], { kind: "graphics" }>["items"];

test("places an icon as shape layers in one undo step, with a short reply", async () => {
  const { journal, project, icon, show, call } = start();
  const steps = journal.history(PROJECT).length;
  const reply = await show({ ...place, name: "Microphone", xPermille: 120, yPermille: -80 });
  expect(reply.isError).toBeUndefined();
  expect(reply.content).toMatch(
    /^Done\. Revision \d+\.\nPlaced mic \(line, 3 layers, 63 px\)\. Also: mic-vocal, [\w, -]+\.$/,
  );
  expect(reply.content.length).toBeLessThan(200);
  expect(icon().layers.every((l) => l.kind === "shape" && l.stroke === "accent")).toBe(true);
  expect(icon().transform).toMatchObject({ positionXPermille: 120, positionYPermille: -80 });
  expect(journal.history(PROJECT)).toHaveLength(steps + 1);
  await call("undo", {});
  expect(itemsOf(project())).toEqual([]);
});

test("a second call swaps the drawing and keeps place, time and keys", async () => {
  const { journal, icon, show } = start();
  await show({ ...place, name: "mic", xPermille: 120 });
  journal.apply(PROJECT, {
    baseRevision: journal.load(PROJECT).revision,
    commands: [
      {
        type: "setProperty",
        target: "item",
        id: ICON,
        key: "keyframes",
        value: [{ property: "opacityPermille", frame: 5, value: 500, easing: "linear" }],
      },
    ],
    actor: "user",
    label: "key",
  });
  const { layers: before, ...kept } = icon();
  const reply = await show({ itemId: ICON, name: "heart", solid: true, xPermille: 0 });
  expect(reply.content).toContain("Placed heart (solid, 1 layer, 63 px)");
  expect(reply.content).toContain("xPermille did nothing");
  const { layers: after, ...now } = icon();
  expect(now).toEqual(kept);
  expect(after).not.toEqual(before);
});

test("swapping a line icon that draws on for a solid one keeps its keys and says they do nothing", async () => {
  const { journal, icon, show } = start();
  await show({ ...place, name: "mic" });
  const value = [
    { property: "drawPermille" as const, frame: 0, value: 0, easing: "linear" },
    { property: "drawPermille" as const, frame: 10, value: 1_000 },
  ];
  journal.apply(PROJECT, {
    baseRevision: journal.load(PROJECT).revision,
    commands: [{ type: "setProperty", target: "item", id: ICON, key: "keyframes", value }],
    actor: "user",
    label: "key",
  });
  const note = "Note: its draw-on keys do nothing on a solid icon; use pop or a wipe.";
  expect((await show({ itemId: ICON, name: "bell" })).content).not.toContain("Note:");
  const { layers: before } = icon();
  const reply = await show({ itemId: ICON, name: "heart", solid: true });
  expect(reply.isError).toBeUndefined();
  expect(reply.content).toContain(note);
  expect(icon().layers).not.toEqual(before);
  expect(icon().keyframes).toEqual(value);
});

test("an unknown name changes nothing and offers the nearest of both families", async () => {
  const { journal, show } = start();
  const { revision } = journal.load(PROJECT);
  const reply = await show({ ...place, name: "calender" });
  expect(reply.isError).toBe(true);
  expect(reply.content).toMatch(
    /^No line icon fits "calender"\. Nearest: calendar, .+In solid: calendar, /,
  );
  const brand = await show({ ...place, name: "youtube" });
  expect(brand.isError).toBe(true);
  expect(brand.content).toContain("never a lookalike");
  expect(journal.load(PROJECT).revision).toBe(revision);
});

test("advice comes with the saved icon, never instead of it", async () => {
  const { show } = start();
  const solid = await show({ ...place, name: "play", solid: true, lineWidth: 3 });
  expect(solid.content).toContain("Note: lineWidth does nothing on a solid icon.");
  const faint = await show({ itemId: ICON, name: "play", sizePermille: 300, lineWidth: 1 });
  expect(faint.content).toContain("Note: lineWidth 1 looks faint at 27 px; use 2.");
  const large = await show({ itemId: ICON, name: "play", lineWidth: 1 });
  expect(large.content).not.toContain("Note:");
});

test("says what a new item is missing, and refuses a track or item of another kind", async () => {
  const { show } = start();
  const refused = async (input: object) => {
    const reply = await show({ name: "mic", ...input });
    expect(reply.isError).toBe(true);
    return reply.content;
  };
  expect(await refused({ itemId: ICON })).toBe(
    `New item ${ICON} needs trackId, startFrame and endFrame.`,
  );
  expect(await refused({ ...place, startFrame: 9, endFrame: 9 })).toBe(
    "endFrame must be over startFrame 9.",
  );
  expect(await refused({ ...place, trackId: id(77) })).toBe(
    `No track ${id(77)}. Check the ids in read_project.`,
  );
});

describe("the user's own file", () => {
  const NS = 'xmlns="http://www.w3.org/2000/svg"';
  const TWO = `<svg ${NS} viewBox="0 0 48 24"><path fill="#c22" d="M0 0h20v24h-20zM5 5v9h9v-9z"/><circle cx="36" cy="12" r="8" fill="none" stroke="#225" stroke-width="2"/></svg>`;
  const FADED = `<svg ${NS} viewBox="0 0 10 20"><linearGradient id="g"><stop/></linearGradient><path fill="url(#g)" d="M0 0h10v20h-10z"/></svg>`;

  async function imported(text: string, name = "logo.svg") {
    const made = start();
    const path = join(clip, "..", name);
    writeFileSync(path, text);
    const reply = await made.call("import_media", { paths: [path] });
    const assetId = made.project().assets.find((a) => a.name === name)!.id;
    const place = (input: object = {}) =>
      made.call("place_icon", { ...PLACE, sizePermille: 700, assetId, ...input });
    return { ...made, reply, assetId, place };
  }
  const PLACE = { itemId: ICON, trackId: TRACK, startFrame: 0, endFrame: 30 };

  test("a simple SVG is placed as shapes in its own colours, and undo takes them away", async () => {
    const { reply, place, icon, project, call } = await imported(TWO);
    expect(reply.content).toContain("logo.svg: simple drawing, 2 shapes. place_icon with assetId");
    const placed = await place();
    expect(placed.content).toMatch(
      /^Done\. Revision \d+\.\nPlaced logo\.svg \(2 shapes, 63 px\)\.$/,
    );
    expect(icon().layers).toMatchObject([
      { kind: "shape", fill: "#cc2222", geometry: { type: "polygon" } },
      { kind: "shape", stroke: "#222255", geometry: { type: "ellipse" } },
    ]);
    await call("undo", {});
    expect(itemsOf(project())).toEqual([]);
  });

  test("a colour and line width can be set, and it says what that cost", async () => {
    const { place, icon } = await imported(TWO);
    const reply = await place({ color: "accent", lineWidth: 1.5, solid: true });
    expect(reply.content).toContain(
      "Note: color painted its 2 colours alike; leave it out to keep them.",
    );
    expect(reply.content).toContain("Note: solid did nothing: the file decides.");
    expect(icon().layers).toMatchObject([
      { fill: "accent" },
      { stroke: "accent", strokeWidthPermille: 43.75 },
    ]);
  });

  test("any other file is placed as a picture in its own shape", async () => {
    const { assetId, place, icon, project } = await imported(FADED);
    const { width, height } = project().sequences[0]!;
    const reply = await place({ sizePermille: 500, color: "accent" });
    expect(reply.content).toContain(
      "Placed logo.svg as a picture (45 px), because it uses gradients.",
    );
    expect(reply.content).toContain("Note: color did nothing: it is a picture.");
    const [layer] = icon().layers;
    expect(layer).toMatchObject({
      kind: "rect",
      box: { yPermille: 250, heightPermille: 500 },
      texture: { kind: "image", assetId, fit: "cover" },
    });
    const box = (layer as Extract<typeof layer, { kind: "rect" }>).box;
    expect((box.widthPermille * width) / 1_000).toBeCloseTo((500 * height) / 2_000, 5);
    expect(box.xPermille + box.widthPermille / 2).toBeCloseTo(500, 5);
  });

  test("swapping an icon for the file keeps its place, time and keys", async () => {
    const { place, icon, show } = await imported(TWO);
    await show({ ...PLACE, name: "mic", xPermille: 120 });
    const { layers: before, ...kept } = icon();
    await place({ trackId: undefined, startFrame: undefined, endFrame: undefined });
    const { layers: after, ...now } = icon();
    expect(now).toEqual(kept);
    expect(after).not.toEqual(before);
  });

  test("a file whose clean copy is gone is still placed, as a picture", async () => {
    const { place, project } = await imported(TWO);
    rmSync(project().assets.at(-1)!.path.replace(/png$/, "svg"));
    expect((await place()).content).toContain("Placed logo.svg as a picture (63 px).");
  });

  test("asks for exactly one of name and assetId, a colour for an icon, and a picture", async () => {
    const { call, assetId, place, project } = await imported(TWO);
    const one = "Give name (a bundled icon) or assetId (the user's file), exactly one.";
    expect((await place({ name: "mic" })).content).toBe(one);
    expect((await call("place_icon", { ...PLACE, sizePermille: 9 })).content).toBe(one);
    expect((await call("place_icon", { ...PLACE, sizePermille: 9, name: "mic" })).content).toBe(
      "color is missing: an icon needs one.",
    );
    const film = project().assets.find((a) => a.media === "video")!;
    expect((await place({ assetId: film.id })).content).toContain(`${film.name} is video.`);
    expect(assetId).not.toBe(film.id);
  });

  test("edit_timeline sends an SVG to import_media", async () => {
    const { call } = start();
    const path = join(clip, "..", "logo.svg");
    const asset = { id: id(70), name: "logo", path, media: "image" };
    const reply = await call("edit_timeline", { commands: [{ type: "addAsset", asset }] });
    expect(reply.isError).toBe(true);
    expect(reply.content).toContain("is an SVG: use import_media");
  });
});

test("a missing icon file is named, with a way on", () => {
  expect(() => iconSet("line", () => {}, ["C:/nowhere"])).toThrow(/lucide\.json.*edit_timeline/);
});

test("both licences ship beside the icons and the build copies every file", async () => {
  const dir = join(import.meta.dir, "../../assets/icons");
  expect(readFileSync(join(dir, "lucide-LICENSE"), "utf8")).toMatch(
    /ISC License[\s\S]*The MIT License/,
  );
  expect(readFileSync(join(dir, "phosphor-LICENSE"), "utf8")).toContain("MIT License");
  const { default: config } = await import("../../electrobun.config");
  const copied = Object.entries(config.build.copy).filter(([, to]) => to.startsWith("bun/icons/"));
  expect(copied).toHaveLength(4);
  for (const [from] of copied) expect(existsSync(join(import.meta.dir, "../..", from))).toBe(true);
});
