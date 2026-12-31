import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Project } from "@ummea/core";
import { iconSet } from "./icon-tools";
import { SEQ, PROJECT, id, setup, useClip } from "./video-tools-fixtures";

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
