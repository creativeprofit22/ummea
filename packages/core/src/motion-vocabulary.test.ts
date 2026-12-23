import { describe, expect, test } from "bun:test";
import {
  applyCommands,
  DEFAULT_STYLE_PRESET,
  MOTION_PATTERN_NAMES,
  motionPatternCommands,
  motionPresetCommands,
  transformAt,
  type Command,
  type MotionPatternName,
  type MotionPatternOverrides,
  type Project,
} from "./index";
import fixtures from "./motion-vocabulary.fixtures.json";
import { MOTION_PRESET_NAMES } from "./motion-preset-data";
import type { TimelineItem } from "./timeline";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const SEQ = id(10);
const square = (size: number) => ({
  type: "polygon" as const,
  points: [
    [500 - size, 500 - size],
    [500 + size, 500 - size],
    [500 + size, 500 + size],
    [500 - size, 500 + size],
  ] as [number, number][],
});
const shape = (n: number, from: number, to: number) =>
  ({
    id: id(n),
    kind: "graphics",
    range: { in: t(from), out: t(to) },
    transform: {
      positionXPermille: 0,
      positionYPermille: 0,
      scaleXPermille: 1_000,
      scaleYPermille: 1_000,
      rotationMilliDegrees: 0,
      opacityPermille: 1_000,
    },
    layers: [
      {
        kind: "shape",
        geometry: square(100),
        morphTo: square(200),
        stroke: "#ffffff",
        strokeWidthPermille: 10,
      },
    ],
  }) as TimelineItem;

// Three 90-frame shapes on their own tracks; `starts` offsets them on the timeline.
function project(starts = [0, 0, 0], length = 90): Project {
  const empty: Project = {
    id: id(99),
    name: "p",
    assets: [],
    sequences: [
      {
        id: SEQ,
        name: "s",
        rate: { numerator: 30, denominator: 1 },
        width: 1_000,
        height: 1_000,
        audioSampleRate: 48_000,
        tracks: [],
      },
    ],
    activeSequenceId: SEQ,
  };
  return applyCommands(
    empty,
    starts.flatMap((from, i): Command[] => [
      {
        type: "addTrack",
        sequenceId: SEQ,
        index: i,
        track: { id: id(20 + i), kind: "graphics", items: [] },
      },
      {
        type: "addItem",
        sequenceId: SEQ,
        trackId: id(20 + i),
        index: 0,
        item: shape(30 + i, from, from + length),
      },
    ]),
  ).project;
}

const IDS = [id(30), id(31), id(32)];
const itemOf = (p: Project, itemId: string) =>
  p.sequences[0]!.tracks.flatMap((track) => track.items).find((i) => i.id === itemId) as Extract<
    TimelineItem,
    { kind: "graphics" }
  >;
const commands = (
  p: Project,
  pattern: MotionPatternName,
  o: MotionPatternOverrides = {},
  ids = [IDS[0]!],
) => motionPatternCommands(p.sequences[0]!, ids, pattern, o, DEFAULT_STYLE_PRESET);
const apply = (p: Project, pattern: MotionPatternName, o: MotionPatternOverrides = {}, ids = IDS) =>
  applyCommands(p, commands(p, pattern, o, ids)).project;
const at = (p: Project, frame: number, n = 0) => transformAt(itemOf(p, IDS[n]!), frame);
// "property:frame=value" per command, short enough to read in the fixtures file.
const summary = (list: Command[]) =>
  list.map((c) => {
    const s = c as Extract<Command, { type: "setProperty" }>;
    if (s.key !== "keyframes") return `${s.key} ${JSON.stringify(s.value)}`;
    const keys = s.value as { property: string; frame: number; value: number }[];
    return keys.map((k) => `${k.property}:${k.frame}=${k.value}`).join(" ");
  });

describe("motion patterns", () => {
  test("every pattern matches its fixture, the same on every run", () => {
    const got = Object.fromEntries(
      MOTION_PATTERN_NAMES.map((name) => [name, summary(commands(project(), name))]),
    );
    expect(got).toEqual(fixtures);
    for (const name of MOTION_PATTERN_NAMES)
      expect(commands(project(), name)).toEqual(commands(project(), name));
  });

  test("every pattern applies to a group and gives a valid timeline", () => {
    for (const name of MOTION_PATTERN_NAMES) {
      const done = apply(project(), name);
      for (const itemId of IDS) expect(itemOf(done, itemId).keyframes?.length).toBeGreaterThan(0);
    }
  });

  test("items start 0.13 s apart and stay hidden until their turn", () => {
    const done = apply(project(), "build");
    for (const [n, start] of [0, 4, 8].entries()) {
      if (start > 0) expect(at(done, start - 1, n).opacityPermille).toBe(0);
      expect(at(done, start, n).scaleXPermille).toBe(800);
      // 0.67 s is 21 frames: it lands on rest.
      expect(at(done, start + 21, n)).toMatchObject({
        scaleXPermille: 1000,
        opacityPermille: 1000,
      });
    }
  });

  test("the step is capped by the overlap, and items already offset are not delayed twice", () => {
    // snap is 0.27 s: (1 - 0.67) x 0.27 s = 3 frames, under the 4-frame gap.
    const snap = apply(project(), "snap");
    expect(at(snap, 3, 1).scaleXPermille).toBe(1500);
    expect(at(snap, 2, 1).opacityPermille).toBe(0);
    // Already 30 frames apart: each starts on its own first frame.
    const spread = apply(project([0, 30, 60]), "build");
    for (const n of [1, 2])
      expect(at(spread, itemOf(spread, IDS[n]!).range.in.value, n).scaleXPermille).toBe(800);
  });

  test("the step shrinks so the last move still fits", () => {
    // 24 frames hold a 21-frame move with 2 spare: 1 frame apart instead of 4.
    const done = apply(project([0, 0, 0], 24), "build");
    expect(at(done, 2, 2).scaleXPermille).toBe(800);
    expect(at(done, 23, 2).scaleXPermille).toBe(1000);
  });

  test("overrides change timing, size and easing", () => {
    const done = apply(project(), "settle", {
      seconds: 1,
      scalePermille: 2000,
      gapSeconds: 0.5,
      overlap: 0,
      delaySeconds: 0.5,
      easing: "steps(2)",
    });
    expect(at(done, 14, 0).opacityPermille).toBe(0);
    expect(at(done, 15, 0).scaleXPermille).toBe(2000);
    expect(at(done, 15, 1).opacityPermille).toBe(0);
    expect(at(done, 30, 1).scaleXPermille).toBe(2000);
    // steps(2): holds the start size, then half way, then rest.
    expect(
      [at(done, 29, 0), at(done, 31, 0), at(done, 45, 0)].map((v) => v.scaleXPermille),
    ).toEqual([2000, 1500, 1000]);
  });

  test("drift after an entrance keeps the entrance keys and holds the last 20%", () => {
    const built = apply(project(), "build", {}, [IDS[0]!]);
    const done = apply(built, "drift", { delaySeconds: 1 }, [IDS[0]!]);
    expect(at(done, 0).scaleXPermille).toBe(800);
    expect(at(done, 30)).toMatchObject({ scaleXPermille: 1000, opacityPermille: 1000 });
    // Frames 30-89: moves for 80% of the 59 frames, then holds.
    expect(at(done, 77).scaleXPermille).toBe(1060);
    expect(at(done, 89)).toEqual(at(done, 77));
    expect(at(done, 76).scaleXPermille).toBeLessThan(1060);
    const scaleKeys = itemOf(done, IDS[0]!).keyframes!.filter(
      (k) => k.property === "scaleXPermille" && k.frame >= 30,
    );
    expect(scaleKeys.map((k) => k.frame)).toEqual([30, 77]);
  });

  test("a re-run with an earlier start replaces the old hidden wait", () => {
    for (const name of ["build", "snap", "settle", "drawBuild", "wipe"] as const) {
      const late = apply(project(), name, { delaySeconds: 1 }, [IDS[0]!]);
      const again = apply(late, name, {}, [IDS[0]!]);
      expect(itemOf(again, IDS[0]!).keyframes).toEqual(
        itemOf(apply(project(), name, {}, [IDS[0]!]), IDS[0]!).keyframes,
      );
    }
  });

  test("drift with no delay starts once the entrance has landed", () => {
    const built = apply(project(), "build", {}, [IDS[0]!]);
    const done = apply(built, "drift", {}, [IDS[0]!]);
    expect(at(done, 0).scaleXPermille).toBe(800);
    expect(at(done, 21).scaleXPermille).toBe(1000);
    expect(at(done, 89).scaleXPermille).toBe(1060);
  });

  test("drift run again replaces the earlier drift and keeps the entrance", () => {
    const built = apply(project(), "build", {}, [IDS[0]!]);
    const once = apply(built, "drift", {}, [IDS[0]!]);
    const twice = apply(once, "drift", { scalePermille: 1200 }, [IDS[0]!]);
    expect(at(twice, 0).scaleXPermille).toBe(800);
    expect(at(twice, 21).scaleXPermille).toBe(1000);
    expect(at(twice, 89).scaleXPermille).toBe(1200);
    const alone = apply(apply(project(), "drift", {}, [IDS[0]!]), "drift", {}, [IDS[0]!]);
    expect(at(alone, 89).scaleXPermille).toBe(1060);
  });

  test("drift run again equals a single run, however long, delayed or followed by an exit", () => {
    const once = (p: Project, o: MotionPatternOverrides) => apply(p, "drift", o, [IDS[0]!]);
    const frames = (p: Project, length: number) =>
      Array.from({ length }, (_, f) => at(p, f).scaleXPermille);
    const exit = applyCommands(
      project(),
      motionPresetCommands(
        project().sequences[0]!,
        IDS[0]!,
        { entrance: "tiltIn", exit: "tiltIn" },
        DEFAULT_STYLE_PRESET,
      ),
    ).project;
    const cases: [Project, number, MotionPatternOverrides][] = [
      [project([0], 900), 900, {}],
      [project([0], 150), 150, { scalePermille: 1010 }],
      [project(), 90, { delaySeconds: 0.5 }],
      [project(), 90, { delaySeconds: 1 }],
      [exit, 90, {}],
    ];
    for (const [p, length, o] of cases)
      expect(frames(once(once(p, o), o), length)).toEqual(frames(once(p, o), length));
  });

  test("drift leaves the moving frames of every entrance and exit preset alone", () => {
    const changed: string[] = [];
    for (const name of MOTION_PRESET_NAMES) {
      const p = project();
      const choice = { entrance: name, exit: name };
      const list = motionPresetCommands(p.sequences[0]!, IDS[0]!, choice, DEFAULT_STYLE_PRESET);
      const keyed = applyCommands(p, list).project;
      const done = apply(keyed, "drift", {}, [IDS[0]!]);
      const still = itemOf(p, IDS[0]!).transform!;
      for (const property of new Set(itemOf(keyed, IDS[0]!).keyframes!.map((k) => k.property))) {
        for (let f = 0; f < 90; f++) {
          const was = at(keyed, f)[property];
          // drift may add size and place wherever the preset sits at rest.
          if (/^(position|scale)/.test(property) && was === still[property]) continue;
          if (at(done, f)[property] !== was) changed.push(`${name}@${f} ${property}`);
        }
      }
    }
    expect(changed).toEqual([]);
  });

  test("wipe masks crisply, morph drives morphPermille, drawBuild staggers strokes", () => {
    const wiped = apply(project(), "wipe", { shape: "rect" }, [IDS[0]!]);
    expect(itemOf(wiped, IDS[0]!).mask?.type).toBe("polygon");
    expect(itemOf(wiped, IDS[0]!).motionBlur).toBe(false);
    expect(at(wiped, 0).maskScalePermille).toBe(0);
    expect(at(wiped, 12).maskScalePermille).toBe(1000);
    const morphed = apply(project(), "morph", { delaySeconds: 1 }, [IDS[0]!]);
    expect(at(morphed, 0)).toMatchObject({ morphPermille: 0, opacityPermille: 1000 });
    expect(at(morphed, 38).morphPermille).toBe(1000);
    const drawn = apply(project(), "drawBuild", { stagger: 450 }, [IDS[0]!]);
    expect(itemOf(drawn, IDS[0]!).drawStaggerPermille).toBe(450);
    expect(at(drawn, 0).drawPermille).toBe(0);
    expect(at(drawn, 45).drawPermille).toBe(1000);
  });

  test("errors name the fix", () => {
    const p = project();
    const plain = applyCommands(p, [
      {
        type: "addItem",
        sequenceId: SEQ,
        trackId: id(20),
        index: 1,
        item: {
          ...shape(40, 90, 180),
          layers: [
            {
              kind: "rect",
              box: { xPermille: 0, yPermille: 0, widthPermille: 500, heightPermille: 500 },
              color: "#ff0000",
            },
          ],
        } as TimelineItem,
      },
    ]).project;
    expect(() => commands(plain, "drawBuild", {}, [id(40)])).toThrow("Add a stroked shape layer");
    expect(() => commands(plain, "morph", {}, [id(40)])).toThrow("Set morphTo first");
    expect(() => commands(p, "morph", { shape: "rect" })).toThrow("shape applies to wipe");
    expect(() => commands(p, "build", { easing: "wobble" })).toThrow('Unknown easing "wobble"');
    expect(() => commands(p, "build", {}, [IDS[0]!, IDS[0]!])).toThrow("list each item once");
    expect(() => commands(p, "build", { seconds: 4 })).toThrow("needs 121 frames; the item has 90");
    expect(() => commands(p, "drift", { delaySeconds: 3 })).toThrow("Lengthen the item");
  });
});
