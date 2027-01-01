import { describe, expect, test } from "bun:test";
import {
  applyCommands,
  copiesOf,
  DEFAULT_STYLE_PRESET,
  resolveStylePreset,
  MOTION_PATTERN_NAMES,
  motionPatternCommands,
  motionPresetCommands,
  projectStyle,
  transformAt,
  type Command,
  type Project,
} from "./index";
import { leaderAttacher, panelMatrix, type Leader } from "./follow";
import type { MotionPatternName, MotionPatternOverrides } from "./motion-vocabulary";
import fixtures from "./motion-vocabulary.fixtures.json";
import { MOTION_PRESET_NAMES } from "./motion-preset-data";
import { motionPresetFrames } from "./motion-preset-pose";
import { withoutHeldEntrance, type PictureItem } from "./motion-presets";
import { projectPanel } from "./panel";
import type { Camera } from "./scene-camera";
import type { Keyframe, TimelineItem } from "./timeline";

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

describe("style motionFeel", () => {
  const run = (motionFeel: object, pattern: MotionPatternName, o: MotionPatternOverrides = {}) =>
    motionPatternCommands(
      project().sequences[0]!,
      IDS,
      pattern,
      o,
      resolveStylePreset({ motionFeel }),
    );

  test("unset leaves every pattern's commands as they were", () => {
    for (const pattern of ["build", "snap", "settle", "drift"] as const)
      expect(run({}, pattern)).toEqual(commands(project(), pattern, {}, IDS));
  });

  test("replaces pattern defaults, and a call argument replaces it", () => {
    const feel = { moveSeconds: 1.34, gapSeconds: 0.2, overlap: 0.1, easing: "linear" };
    // Twice the build length, so a snap doubles too.
    expect(run(feel, "snap")).toEqual(
      commands(
        project(),
        "snap",
        { seconds: 0.54, gapSeconds: 0.2, overlap: 0.1, easing: "linear" },
        IDS,
      ),
    );
    const own = { seconds: 0.4, gapSeconds: 0, overlap: 0.5, easing: "easeIn" };
    expect(run(feel, "build", own)).toEqual(commands(project(), "build", own, IDS));
  });

  test("holdShare sets how long a drift moves; easing leaves drift alone", () => {
    const end = (list: Command[]) =>
      list.flatMap((c) =>
        c.type === "setProperty" && c.key === "drift" ? [c.value as { endFrame: number }] : [],
      )[0]!.endFrame;
    expect(end(run({ holdShare: 0.5 }, "drift"))).toBeLessThan(end(run({}, "drift")));
    expect(run({ easing: "bouncy" }, "drift")).toEqual(run({}, "drift"));
  });

  test("each job takes its own easing, then the single one, then the pattern's", () => {
    const jobs = { arriveEasing: "linear", travelEasing: "easeIn", leaveEasing: "steps(4)" };
    const all = { ...jobs, easing: "snappy" };
    const with_ = (easing: string, pattern: MotionPatternName) => run({}, pattern, { easing });
    for (const [pattern, own] of [
      ["build", "linear"],
      ["snap", "linear"],
      ["settle", "linear"],
      ["drawBuild", "easeIn"],
      ["wipe", "easeIn"],
      ["morph", "easeIn"],
      ["leave", "steps(4)"],
    ] as const) {
      expect(run(all, pattern)).toEqual(with_(own, pattern));
      expect(run(all, pattern, { easing: "easeOut" })).toEqual(with_("easeOut", pattern));
      expect(run({ ...jobs, arriveEasing: undefined }, "build")).toEqual(run({}, "build"));
    }
    for (const pattern of ["build", "wipe"] as const)
      expect(run({ easing: "snappy" }, pattern)).toEqual(with_("snappy", pattern));
    for (const pattern of ["drift", "windUp"] as const)
      expect(run(all, pattern)).toEqual(run({}, pattern));
  });

  test("the single easing plays backwards on an exit, so a soft landing never slows one down", () => {
    // easeOut backwards is easeIn.
    expect(run({ easing: "easeOut" }, "leave")).toEqual(run({}, "leave", { easing: "easeIn" }));
  });

  test("a project's single easing replaces its look's easing for every job", () => {
    const { motionFeel } = projectStyle({
      look: "gallery",
      style: { motionFeel: { easing: "linear" } },
    });
    expect(motionFeel.easing).toBe("linear");
    expect([motionFeel.arriveEasing, motionFeel.leaveEasing, motionFeel.travelEasing]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    const both = resolveStylePreset(
      { motionFeel: { easing: "linear", leaveEasing: "easeIn" } },
      resolveStylePreset({ motionFeel: { arriveEasing: "bouncy", leaveEasing: "bouncy" } }),
    ).motionFeel;
    expect(both).toEqual({ easing: "linear", leaveEasing: "easeIn" });
    expect(() => resolveStylePreset({ motionFeel: { leaveEasing: "wobbly" } })).toThrow(
      /Unknown easing/,
    );
  });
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
      for (const itemId of IDS) {
        const { keyframes, drift } = itemOf(done, itemId);
        expect(name === "drift" ? drift : keyframes?.length).toBeTruthy();
      }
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
    expect(itemOf(done, IDS[0]!).keyframes).toEqual(itemOf(built, IDS[0]!).keyframes);
    expect(itemOf(done, IDS[0]!).drift).toMatchObject({ startFrame: 30, endFrame: 77 });
  });

  test("an overshooting easing clamps draw and morph to their range", () => {
    for (const [name, property] of [
      ["drawBuild", "drawPermille"],
      ["morph", "morphPermille"],
    ] as const) {
      const done = apply(project(), name, { easing: "bouncy" }, [IDS[0]!]);
      const keys = itemOf(done, IDS[0]!).keyframes!.filter((k) => k.property === property);
      expect(keys.at(-1)!.value).toBe(1_000);
    }
  });

  test("a fade-in is not mistaken for a one-frame hidden wait", () => {
    const built = itemOf(apply(project(), "build", {}, [IDS[0]!]), IDS[0]!);
    expect(withoutHeldEntrance(built as PictureItem)).toBe(built as PictureItem);
  });

  test("a re-run with an earlier start replaces the old hidden wait", () => {
    const long = project([0, 0, 0], 300);
    for (const name of ["build", "snap", "settle", "drawBuild", "wipe"] as const) {
      const fresh = apply(long, name, {}, [IDS[0]!]);
      // One frame leaves a single hidden key; 2 s hides past the new landing.
      for (const delaySeconds of [1 / 30, 2]) {
        const late = apply(long, name, { delaySeconds }, [IDS[0]!]);
        const again = apply(late, name, {}, [IDS[0]!]);
        expect(itemOf(again, IDS[0]!)).toEqual(itemOf(fresh, IDS[0]!));
      }
    }
  });

  describe("a re-run replaces the run before it", () => {
    const REPLACED = ["build", "snap", "settle", "drawBuild", "wipe", "morph"] as const;
    const one = [IDS[0]!];
    const quick = { seconds: 0.1 };
    const frames = (p: Project, from = 0) =>
      Array.from({ length: 90 - from }, (_, f) => at(p, from + f));
    // A project whose first item morphs over `count` forms.
    const forms = (count: number, p = project()) => {
      const next = structuredClone(p);
      const layer = itemOf(next, IDS[0]!).layers[0]!;
      Object.assign(layer, {
        morphTo: Array.from({ length: count }, (_, i) => square(150 + 20 * i)),
      });
      return next;
    };
    const withKeys = (p: Project, keys: Keyframe[]) => {
      const next = structuredClone(p);
      const item = itemOf(next, IDS[0]!);
      item.keyframes = [...(item.keyframes ?? []), ...keys];
      return next;
    };

    test("shorter, longer or later, it plays as a fresh run", () => {
      const afters = [{}, quick, { ...quick, delaySeconds: 0.5 }];
      for (const name of REPLACED)
        for (const p of name === "morph" ? [forms(1), forms(3)] : [project()]) {
          const fresh = afters.map((after) => frames(apply(p, name, after, one)));
          for (const easing of [
            undefined,
            "bouncy",
            "snappy",
            "steps(2)",
            "spring(0.8,500)",
            "spring(0.95,300)",
          ])
            for (const before of [{}, quick, { delaySeconds: 0.5 }])
              for (const [i, after] of afters.entries()) {
                const again = apply(apply(p, name, { ...before, easing }, one), name, after, one);
                expect(frames(again)).toEqual(fresh[i]!);
              }
        }
    });

    test("a morph list that shrank leaves nothing of its old forms", () => {
      for (const easing of [undefined, "bouncy"]) {
        const shrunk = forms(1, apply(forms(3), "morph", { easing }, one));
        expect(frames(apply(shrunk, "morph", quick, one))).toEqual(
          frames(apply(forms(1), "morph", quick, one)),
        );
      }
    });

    test("a morph keyed back by hand stays", () => {
      const back = [
        { property: "morphPermille" as const, frame: 50, value: 1_000 },
        { property: "morphPermille" as const, frame: 60, value: 0 },
      ];
      const done = apply(
        withKeys(apply(project(), "morph", {}, one), back),
        "morph",
        { ...quick, delaySeconds: 0.5 },
        one,
      );
      expect(itemOf(done, IDS[0]!).keyframes!.slice(-2)).toEqual(back);
      expect([15, 18, 49, 60, 89].map((f) => at(done, f).morphPermille)).toEqual([
        0, 1_000, 1_000, 0, 0,
      ]);
    });

    test("exits, count keys and drift stay", () => {
      const count = [
        { property: "countPermille" as const, frame: 0, value: 0, easing: "linear" },
        { property: "countPermille" as const, frame: 40, value: 1_000 },
      ];
      for (const name of REPLACED)
        for (const exit of MOTION_PRESET_NAMES) {
          if (name === "wipe" && exit.endsWith("Wipe") && exit !== "circleWipe") continue;
          const drifted = apply(apply(project(), name, {}, one), "drift", {}, one);
          const before = withKeys(
            applyCommands(
              drifted,
              motionPresetCommands(
                drifted.sequences[0]!,
                IDS[0]!,
                { entrance: "none", exit },
                DEFAULT_STYLE_PRESET,
              ),
            ).project,
            count,
          );
          const done = apply(before, name, quick, one);
          expect(frames(done, 45)).toEqual(frames(before, 45));
          expect(itemOf(done, IDS[0]!).drift).toEqual(itemOf(before, IDS[0]!).drift!);
          expect(
            itemOf(done, IDS[0]!).keyframes!.filter((k) => k.property === "countPermille"),
          ).toEqual(count);
        }
    });

    test("another entrance and a move keyed by hand stay", () => {
      const built = apply(project(), "build", {}, one);
      const drawn = apply(apply(built, "drawBuild", {}, one), "drawBuild", quick, one);
      expect(frames(drawn).map((f) => f.scaleXPermille)).toEqual(
        frames(built).map((f) => f.scaleXPermille),
      );
      const zoom = [
        { property: "scaleXPermille" as const, frame: 0, value: 1_200, easing: "easeInOut" },
        { property: "scaleXPermille" as const, frame: 60, value: 1_000 },
      ];
      const done = apply(withKeys(project(), zoom), "build", quick, one);
      expect(itemOf(done, IDS[0]!).keyframes).toContainEqual(zoom[1]!);
    });

    test("the hold after a landing and a later hand move keep their shape", () => {
      const built = structuredClone(apply(project(), "build", {}, one));
      itemOf(built, IDS[0]!)
        .keyframes!.filter((k) => k.property === "scaleXPermille")
        .at(-1)!.easing = "steps(1)";
      const grown = withKeys(built, [{ property: "scaleXPermille", frame: 60, value: 1_500 }]);
      const done = apply(grown, "build", quick, one);
      expect([0, 3, 59, 60].map((f) => at(done, f).scaleXPermille)).toEqual([
        800, 1_000, 1_000, 1_500,
      ]);
    });

    test("a shorter wipe can change shape", () => {
      const wiped = apply(project(), "wipe", {}, one);
      const done = apply(wiped, "wipe", { ...quick, shape: "rect" }, one);
      expect(itemOf(done, IDS[0]!).mask?.type).toBe("polygon");
    });
  });

  test("count keys survive an entrance and its re-run", () => {
    const count = [
      { property: "countPermille" as const, frame: 0, value: 0, easing: "easeOut" },
      { property: "countPermille" as const, frame: 40, value: 1_000 },
    ];
    const start = project();
    start.sequences[0]!.tracks.forEach((track) => {
      for (const i of track.items)
        if (i.id === IDS[0] && i.kind === "graphics") i.keyframes = count;
    });
    const kept = (p: Project) =>
      itemOf(p, IDS[0]!).keyframes!.filter((k) => k.property === "countPermille");
    const late = apply(start, "build", { delaySeconds: 1 }, [IDS[0]!]);
    expect(kept(late)).toEqual(count);
    expect(kept(apply(late, "build", {}, [IDS[0]!]))).toEqual(count);
  });

  test("a reversed path trip survives a delayed entrance and its re-run", () => {
    const trip = [
      { property: "pathPermille" as const, frame: 0, value: 1_000, easing: "easeOut" },
      { property: "pathPermille" as const, frame: 40, value: 0 },
    ];
    const start = project();
    start.sequences[0]!.tracks.forEach((track) => {
      for (const i of track.items)
        if (i.id === IDS[0] && i.kind === "graphics") {
          i.path = { along: square(100) };
          i.keyframes = trip;
        }
    });
    const kept = (p: Project) =>
      itemOf(p, IDS[0]!).keyframes!.filter((k) => k.property === "pathPermille");
    const late = apply(start, "build", { delaySeconds: 1 }, [IDS[0]!]);
    expect(kept(late)).toEqual(trip);
    expect(kept(apply(late, "build", {}, [IDS[0]!]))).toEqual(trip);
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

  const CHOICES = [...MOTION_PRESET_NAMES, "none"] as const;
  const preset = (p: Project, entrance: (typeof CHOICES)[number], exit: (typeof CHOICES)[number]) =>
    applyCommands(
      p,
      motionPresetCommands(p.sequences[0]!, IDS[0]!, { entrance, exit }, DEFAULT_STYLE_PRESET),
    ).project;
  const framesOf = (p: Project, length: number) => Array.from({ length }, (_, f) => at(p, f));

  // 30 frames is the tightest that holds the two longest presets.
  // Every pair at 45 frames; the longest and bounciest again on a 900-frame item.
  // One test per delay, so each stays well inside its time limit on a busy machine.
  for (const [length, choices, delaySeconds] of [
    [45, CHOICES, 0],
    [45, CHOICES, 0.5],
    [900, ["cursorDrag", "slam", "pop", "none"], 0],
    [900, ["cursorDrag", "slam", "pop", "none"], 0.5],
  ] as const) {
    test(`drift keeps its size and place into every exit, and leaves entrance and exit alone: ${length} frames, ${delaySeconds} s delay`, () => {
      const broken = new Set<string>();
      for (const entrance of choices) {
        for (const exit of choices) {
          // Pairs too long for the item are refused before drift is involved.
          const frames = [entrance, exit].map((n) =>
            n === "none" ? -1 : motionPresetFrames(n, { numerator: 30, denominator: 1 }),
          );
          if (frames[0]! >= 0 && frames[1]! >= 0 && frames[0]! + frames[1]! > length - 1) continue;
          // As are two wipes with different mask shapes.
          if (entrance !== exit && entrance.endsWith("Wipe") && exit.endsWith("Wipe")) continue;
          const keyed = preset(project([0], length), entrance, exit);
          const done = apply(keyed, "drift", { delaySeconds }, [IDS[0]!]);
          const { startFrame, endFrame } = itemOf(done, IDS[0]!).drift!;
          const name = `${length} ${entrance}/${exit} +${delaySeconds}`;
          const was = framesOf(keyed, length);
          const now = framesOf(done, length);
          for (let f = 0; f < length; f++) {
            // How much drift this frame has, against the same pose without it.
            const grow = now[f]!.scaleXPermille / was[f]!.scaleXPermille;
            if (f <= startFrame && JSON.stringify(now[f]) !== JSON.stringify(was[f]))
              broken.add(`${name}: changed before the start`);
            if (f >= endFrame && Math.abs(grow - 1.06) > 1e-9) broken.add(`${name}: zoom-back`);
            if (grow < 1 - 1e-9 || grow > 1.06 + 1e-9) broken.add(`${name}: out of range`);
          }
          const twice = apply(done, "drift", { delaySeconds }, [IDS[0]!]);
          if (JSON.stringify(framesOf(twice, length)) !== JSON.stringify(now))
            broken.add(`${name}: run twice differs`);
        }
      }
      expect([...broken]).toEqual([]);
    });
  }

  test("drift waits for each entrance to land", () => {
    for (const name of MOTION_PRESET_NAMES) {
      const keyed = preset(project(), name, "none");
      const done = apply(keyed, "drift", {}, [IDS[0]!]);
      const landed = itemOf(done, IDS[0]!).drift!.startFrame;
      for (let f = 0; f < 90; f++) {
        const { positionXPermille: x, positionYPermille: y, scaleXPermille: s } = at(keyed, f);
        if (x !== 0 || y !== 0 || s !== 1000) expect(f).toBeLessThan(landed);
      }
    }
  });

  test("an entrance added after a drift moves the drift past it, in one undo", () => {
    const drifted = apply(project(), "drift", {}, [IDS[0]!]);
    const entrances = [
      (p: Project) => preset(p, "pop", "none"),
      (p: Project) => apply(p, "build", {}, [IDS[0]!]),
    ];
    for (const enter of entrances) {
      const first = apply(enter(project()), "drift", {}, [IDS[0]!]);
      const later = enter(drifted);
      const landed = itemOf(first, IDS[0]!).drift!.startFrame;
      expect(itemOf(later, IDS[0]!).drift!.startFrame).toBe(landed);
      expect(framesOf(later, landed + 1)).toEqual(framesOf(first, landed + 1));
    }
    const done = applyCommands(
      drifted,
      motionPresetCommands(
        drifted.sequences[0]!,
        IDS[0]!,
        { entrance: "pop", exit: "none" },
        DEFAULT_STYLE_PRESET,
      ),
    );
    expect(applyCommands(done.project, done.inverse).project).toEqual(drifted);
  });

  test("one undo removes the whole drift", () => {
    const keyed = preset(project(), "pop", "pop");
    const done = applyCommands(keyed, commands(keyed, "drift"));
    expect(applyCommands(done.project, done.inverse).project).toEqual(keyed);
  });

  test("motion added after a drift does not count the drift twice", () => {
    const drifted = apply(project(), "drift", {}, [IDS[0]!]);
    for (const [entrance, exit] of [
      ["pop", "pop"],
      ["none", "pop"],
    ] as const) {
      const done = preset(drifted, entrance, exit);
      // Frame 75: past the ramp, before the exit.
      expect(at(done, 75).scaleXPermille).toBe(1060);
      if (entrance === "none") expect(at(done, 0).scaleXPermille).toBe(1000);
    }
    const built = apply(drifted, "build", {}, [IDS[0]!]);
    expect(at(built, 89).scaleXPermille).toBe(1060);
  });

  test("drift zooms a turned, stretched, off-centre graphic about its own centre", () => {
    const offCentre = applyCommands(project(), [
      {
        type: "setProperty",
        target: "item",
        id: IDS[0]!,
        key: "layers",
        value: [
          {
            kind: "rect",
            box: { xPermille: 600, yPermille: 700, widthPermille: 200, heightPermille: 200 },
            color: "#ff0000",
          },
        ],
      },
      {
        type: "setProperty",
        target: "item",
        id: IDS[0]!,
        key: "transform",
        value: {
          ...itemOf(project(), IDS[0]!).transform,
          scaleXPermille: 2_000,
          rotationMilliDegrees: 90_000,
        },
      },
    ]).project;
    const done = apply(offCentre, "drift", { scalePermille: 2000 }, [IDS[0]!]);
    // The box centre (200, 300 px from the middle) drawn: scaled, then turned a quarter.
    const centre = (p: Project) => {
      const v = at(p, 89);
      return [
        v.positionXPermille - (300 * v.scaleYPermille) / 1000,
        v.positionYPermille + (200 * v.scaleXPermille) / 1000,
      ];
    };
    const [x, y] = centre(done);
    const [wasX, wasY] = centre(offCentre);
    // Only the pan (2% of the box) moves it.
    expect(Math.abs(x! - wasX!)).toBeLessThanOrEqual(10);
    expect(Math.abs(y! - wasY!)).toBeLessThanOrEqual(10);
  });

  test("drift replaces one saved as keys by the earlier version", () => {
    const old = applyCommands(project(), [
      {
        type: "setProperty",
        target: "item",
        id: IDS[0]!,
        key: "keyframes",
        value: [
          { property: "scaleXPermille", frame: 0, value: 1000, easing: "linear" },
          { property: "scaleXPermille", frame: 71, value: 1060, easing: "linear " },
        ],
      },
    ]).project;
    expect(at(apply(old, "drift", {}, [IDS[0]!]), 89).scaleXPermille).toBe(1060);
  });

  test("drift refuses to stack on an exit built over one saved as keys", () => {
    const scale = (frame: number, value: number, easing = "linear") => ({
      property: "scaleXPermille",
      frame,
      value,
      easing,
    });
    const saved = (...later: ReturnType<typeof scale>[]) =>
      applyCommands(project(), [
        {
          type: "setProperty",
          target: "item",
          id: IDS[0]!,
          key: "keyframes",
          value: [scale(0, 1000), scale(71, 1060, "linear "), ...later],
        } as Command,
      ]).project;
    expect(() => apply(saved(scale(80, 1060), scale(89, 500)), "drift", {}, [IDS[0]!])).toThrow(
      "apply the exit again",
    );
    // An exit that was there before the drift starts on the undrifted size, so nothing stacks.
    const before = apply(saved(scale(80, 1000), scale(89, 500)), "drift", {}, [IDS[0]!]);
    expect(at(before, 80).scaleXPermille).toBeLessThanOrEqual(1060);
  });

  test("a split keeps the drift running across the cut", () => {
    const done = apply(project(), "drift", {}, [IDS[0]!]);
    const split = applyCommands(done, [
      { type: "splitItem", sequenceId: SEQ, itemId: IDS[0]!, frame: 40, newItemId: id(70) },
    ]).project;
    const tail = itemOf(split, id(70));
    for (const f of [40, 60, 89]) expect(transformAt(tail, f)).toEqual(at(done, f));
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

  test("wipe lets go of a mask held still", () => {
    const p = structuredClone(project());
    Object.assign(itemOf(p, IDS[0]!), { mask: square(50), maskStill: true });
    itemOf(p, IDS[0]!).transform.positionXPermille = 300;
    const wiped = itemOf(apply(p, "wipe", { shape: "rect" }, [IDS[0]!]), IDS[0]!);
    expect(wiped.maskStill).toBeUndefined();
    // The new mask goes round the shape where it was drawn, so it only fits once it rides along.
    expect(wiped.mask).toEqual(
      itemOf(apply(project(), "wipe", { shape: "rect" }, [IDS[0]!]), IDS[0]!).mask!,
    );
  });

  test("wipe over a resized mask rests at full size, also when a later move replaces it", () => {
    const p = structuredClone(project());
    Object.assign(itemOf(p, IDS[0]!), { mask: square(50), maskStill: true });
    itemOf(p, IDS[0]!).transform.maskScalePermille = 500;
    const wipe = (from: Project, o: MotionPatternOverrides = {}) =>
      apply(from, "wipe", { shape: "rect", ...o }, [IDS[0]!]);
    const sizes = (done: Project, from: number) =>
      new Set(
        Array.from({ length: 90 - from }, (_, i) => at(done, from + i).maskScalePermille ?? 1000),
      );
    const wiped = wipe(p);
    expect(at(wiped, 0).maskScalePermille).toBe(0);
    expect(sizes(wiped, 12)).toEqual(new Set([1000]));
    expect(sizes(wipe(wiped, { seconds: 0.2 }), 6)).toEqual(new Set([1000]));
    const delayed = wipe(p, { delaySeconds: 1 });
    expect(sizes(wipe(delayed), 12)).toEqual(new Set([1000]));
    const popped = motionPresetCommands(
      delayed.sequences[0]!,
      IDS[0]!,
      { entrance: "pop", exit: "none" },
      DEFAULT_STYLE_PRESET,
    );
    expect(sizes(applyCommands(delayed, popped).project, 0)).toEqual(new Set([1000]));
  });

  test("wipe opens an exit wipe saved at half size fully, with no creep between them", () => {
    const p = structuredClone(apply(project(), "wipe", { shape: "rect" }, [IDS[0]!]));
    const item = itemOf(p, IDS[0]!);
    item.transform.maskScalePermille = 500;
    const key = (frame: number, value: number): Keyframe => ({
      property: "maskScalePermille",
      frame,
      value,
      easing: "linear",
    });
    for (const entrance of [[], [key(0, 0), key(12, 500)]]) {
      item.keyframes = [...entrance, key(77, 500), key(89, 0)];
      const done = apply(p, "wipe", { shape: "rect" }, [IDS[0]!]);
      for (let f = 12; f <= 77; f++) expect(at(done, f).maskScalePermille).toBe(1000);
      expect([0, 89].map((f) => at(done, f).maskScalePermille)).toEqual([0, 0]);
    }
  });

  describe("morph over a list of forms", () => {
    // Gives item n a second layer whose morphTo holds `counts[n]` forms.
    const withForms = (counts: number[], length = 90) => {
      const p = structuredClone(project([0, 0, 0], length));
      counts.forEach((count, n) => {
        const { layers } = itemOf(p, IDS[n]!);
        const morphTo = Array.from({ length: count }, (_, i) => square(150 + 20 * i));
        layers.push({ ...(layers[0] as object), morphTo } as (typeof layers)[number]);
      });
      return p;
    };
    const morphs = (p: Project, frames: number[], n = 0) =>
      frames.map((frame) => at(p, frame, n).morphPermille);

    test("lands on every form in turn, whatever the easing", () => {
      for (const easing of [undefined, "bouncy", "steps(2)"]) {
        const done = apply(withForms([2]), "morph", { easing }, [IDS[0]!]);
        // 0.25 s is 8 frames at 30 fps, so the forms land on frames 8 and 16.
        expect(morphs(done, [0, 8, 16, 89])).toEqual([0, 1_000, 2_000, 2_000]);
        const keys = itemOf(done, IDS[0]!).keyframes!;
        expect(Math.max(...keys.map((k) => k.value))).toBe(2_000);
      }
      const stepped = apply(withForms([2]), "morph", { easing: "steps(2)" }, [IDS[0]!]);
      expect(morphs(stepped, [3, 4, 7, 11, 12, 15])).toEqual([0, 500, 500, 1_000, 1_500, 1_500]);
    });

    test("needs room for every form", () => {
      expect(() => commands(withForms([2], 17), "morph")).not.toThrow();
      expect(() => commands(withForms([2], 16), "morph")).toThrow(
        "needs 17 frames; the item has 16",
      );
    });

    test("staggered items with different lists shrink the stagger to fit", () => {
      const roomy = apply(withForms([1, 2, 3]), "morph", { gapSeconds: 0.1, overlap: 0 });
      expect([1, 2].map((n) => morphs(roomy, [3 * n, 3 * n + 8 * (n + 1)], n))).toEqual([
        [0, 2_000],
        [0, 3_000],
      ]);
      // 27 frames leave the third item's 24-frame move a stagger of one.
      const tight = apply(withForms([1, 2, 3], 27), "morph", { gapSeconds: 0.1, overlap: 0 });
      expect(morphs(tight, [2, 26], 2)).toEqual([0, 3_000]);
    });
  });

  test("a stepped move lands on rest at 29.97 fps", () => {
    const p = structuredClone(project());
    const rate = { rateNumerator: 30_000, rateDenominator: 1_001 };
    p.sequences[0]!.rate = { numerator: 30_000, denominator: 1_001 };
    for (const { items } of p.sequences[0]!.tracks)
      for (const { range } of items)
        for (const end of [range.in, range.out]) Object.assign(end, rate);
    const o = { seconds: 0.1, easing: "steps(2)" };
    expect(at(apply(p, "morph", o, [IDS[0]!]), 3).morphPermille).toBe(1_000);
    expect(at(apply(p, "build", o, [IDS[0]!]), 3)).toMatchObject({
      scaleXPermille: 1_000,
      opacityPermille: 1_000,
    });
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
    const long = project([0], 1800);
    expect(() => commands(long, "build", { seconds: 30 }, [IDS[0]!])).toThrow(
      `The build move on item ${IDS[0]} needs 1300 keyframes; an item holds 1000. Lower seconds`,
    );
  });

  test("drawBuild refuses a filled shape with a see-through stroke, morph still takes it", () => {
    const p = structuredClone(project());
    Object.assign(itemOf(p, IDS[0]!).layers[0]!, { stroke: "#00000000", fill: "#ffffff" });
    expect(() => commands(p, "drawBuild", {}, [IDS[0]!])).toThrow("Add a stroked shape layer");
    expect(commands(p, "morph", {}, [IDS[0]!]).length).toBeGreaterThan(0);
  });

  test("refuses an empty list and a wipe on a non-graphics item", () => {
    const p = project();
    expect(() => commands(p, "build", {}, [])).toThrow("Give at least one item id");
    const captioned = applyCommands(p, [
      {
        type: "addTrack",
        sequenceId: SEQ,
        index: 3,
        track: { id: id(50), kind: "caption", items: [] },
      },
      {
        type: "addItem",
        sequenceId: SEQ,
        trackId: id(50),
        index: 0,
        item: { id: id(51), kind: "caption", range: { in: t(0), out: t(90) }, text: "hi" },
      },
    ]).project;
    expect(() => commands(captioned, "wipe", {}, [id(51)])).toThrow("wipe masks graphics layers");
  });

  test("a second run sets no stagger or motion blur it already has", () => {
    for (const [name, key] of [
      ["drawBuild", "drawStaggerPermille"],
      ["wipe", "motionBlur"],
    ] as const) {
      const keys = (p: Project) =>
        commands(p, name).map((c) => (c.type === "setProperty" ? c.key : c.type));
      expect(keys(project())).toContain(key);
      expect(keys(apply(project(), name, {}, [IDS[0]!]))).not.toContain(key);
    }
  });
});

describe("any new move plays as if the earlier one was never there", () => {
  type Edit = readonly [name: string, run: (p: Project) => Project];
  const long = project([0], 150);
  const one = [IDS[0]!];
  const preset =
    (choice: Parameters<typeof motionPresetCommands>[2]) =>
    (p: Project): Project =>
      applyCommands(p, motionPresetCommands(p.sequences[0]!, IDS[0]!, choice, DEFAULT_STYLE_PRESET))
        .project;
  const ENTERING = MOTION_PATTERN_NAMES.filter(
    (name) => name !== "drift" && name !== "leave" && name !== "windUp",
  );
  // The pairs whose picture differs from the second move alone, over what that move keys.
  const leftovers = (firsts: readonly Edit[], seconds: readonly Edit[]) => {
    const moved = firsts.map(([name, run]) => [name, run(long)] as const);
    return seconds.flatMap(([second, run]) => {
      const alone = run(long);
      const keyed = [...new Set(itemOf(alone, IDS[0]!).keyframes!.map((k) => k.property))];
      const poses = (p: Project) =>
        JSON.stringify(
          Array.from({ length: 50 }, (_, i) => {
            const pose = at(p, i * 3);
            return keyed.map((property) => pose[property]);
          }),
        );
      const wanted = poses(alone);
      return moved
        .filter(([, p]) => poses(run(p)) !== wanted)
        .map(([first]) => `${first} then ${second}`);
    });
  };

  test("entrances, across patterns and presets", () => {
    const presets = MOTION_PRESET_NAMES.map((name): Edit => [
      `preset ${name}`,
      preset({ entrance: name, exit: "none" }),
    ]);
    const patterns = (o: MotionPatternOverrides) =>
      ENTERING.map((name): Edit => [name, (p) => apply(p, name, o, one)]);
    const firsts = [...patterns({ seconds: 2 }), ...patterns({ delaySeconds: 1 }), ...presets];
    expect(leftovers(firsts, [...patterns({}), ...presets])).toEqual([]);
  });

  test("exits", () => {
    const exits = MOTION_PRESET_NAMES.map((name): Edit => [
      name,
      preset({ entrance: "none", exit: name }),
    ]);
    const patterns = (["leave", "windUp"] as const).map((name): Edit => [
      name,
      (p) => apply(p, name, {}, one),
    ]);
    const all = [...exits, ...patterns];
    expect(leftovers(all, all)).toEqual([]);
    // Over every property: nothing of a preset exit is left to hide the item, nor any slide.
    const shown = { drawPermille: 1000, maskScalePermille: 1000 };
    const poses = (p: Project) =>
      Array.from({ length: 150 }, (_, frame) => ({ ...shown, ...at(p, frame) }));
    for (const [, leave] of patterns) {
      for (const [, exit] of all) expect(poses(leave(exit(long)))).toEqual(poses(leave(long)));
      const popped = preset({ entrance: "none", exit: "pop" });
      expect(poses(popped(leave(long)))).toEqual(poses(popped(long)));
    }
  });

  test("an entrance and exit set together, after a move that lands past the exit's start", () => {
    const short = project([0], 60);
    const poses = (p: Project) =>
      JSON.stringify(Array.from({ length: 60 }, (_, frame) => at(p, frame)));
    const wrong = ENTERING.flatMap((first) => {
      const moved = apply(short, first, { delaySeconds: 1.6, seconds: 0.3 }, one);
      const keyed = new Set(itemOf(moved, IDS[0]!).keyframes!.map((k) => k.property));
      return MOTION_PRESET_NAMES.filter((name) => {
        const both = preset({ entrance: name, exit: name });
        const alone = both(short);
        // Only presets that key everything the first move did replace all of it.
        const keys = new Set(itemOf(alone, IDS[0]!).keyframes!.map((k) => k.property));
        return [...keyed].every((k) => keys.has(k)) && poses(both(moved)) !== poses(alone);
      }).map((name) => `${first} then ${name}`);
    });
    expect(wrong).toEqual([]);
  });

  test("a slow zoom keyed by hand is no earlier move", () => {
    const zoomed = (from: number, to: number) => {
      const next = structuredClone(long);
      itemOf(next, IDS[0]!).keyframes = (["scaleXPermille", "scaleYPermille"] as const).flatMap(
        (property) => [
          { property, frame: 0, value: from, easing: "linear" },
          { property, frame: 149, value: to, easing: "linear" },
        ],
      );
      return next;
    };
    // Whole permille: a move lands on a rounded value.
    const size = (p: Project) => Math.round(at(p, 75).scaleXPermille);
    const out = zoomed(1_200, 1_000);
    const push = zoomed(1_000, 1_200);
    expect(size(preset({ entrance: "pop", exit: "none" })(out))).toBe(size(out));
    expect(size(preset({ entrance: "none", exit: "pop" })(push))).toBe(size(push));
  });
});

describe("a move finds its own keys, whatever their values", () => {
  const one = [IDS[0]!];
  const preset = (p: Project, choice: Parameters<typeof motionPresetCommands>[2]) =>
    applyCommands(p, motionPresetCommands(p.sequences[0]!, IDS[0]!, choice, DEFAULT_STYLE_PRESET))
      .project;
  const poses = (p: Project, length: number, from = 0) =>
    Array.from({ length: length - from }, (_, f) => at(p, from + f));

  test("an entrance that landed on a size keyed by hand", () => {
    const sized = project([0]);
    itemOf(sized, IDS[0]!).keyframes = (["scaleXPermille", "scaleYPermille"] as const).map(
      (property) => ({ property, frame: 0, value: 1_200 }),
    );
    for (const first of [{}, { delaySeconds: 1 }]) {
      const again = apply(apply(sized, "build", first, one), "build", { seconds: 0.1 }, one);
      expect(poses(again, 90)).toEqual(poses(apply(sized, "build", { seconds: 0.1 }, one), 90));
      expect(at(again, 60).scaleXPermille).toBe(1_200);
    }
  });

  test("an exit on an item made longer since", () => {
    const longer = (p: Project) =>
      applyCommands(p, [
        { type: "trimItem", sequenceId: SEQ, itemId: IDS[0]!, range: { in: t(0), out: t(150) } },
      ]).project;
    const exit = { entrance: "none", exit: "pop" } as const;
    const again = preset(longer(preset(project([0]), exit)), exit);
    expect(poses(again, 150)).toEqual(poses(preset(longer(project([0])), exit), 150));
  });

  test("an entrance and an exit that share a frame come apart cleanly", () => {
    const frames = motionPresetFrames("pop", { numerator: 30, denominator: 1 });
    const length = 2 * frames + 1;
    const start = project([0], length);
    const both = preset(start, { entrance: "pop", exit: "pop" });
    const shorter = apply(both, "build", { seconds: 0.1 }, one);
    const exitOnly = preset(start, { entrance: "none", exit: "pop" });
    // build leaves pop's place and turn alone.
    const built = (p: Project) =>
      poses(p, length, 3).map((pose) => [pose.scaleXPermille, pose.opacityPermille]);
    expect(built(shorter)).toEqual(built(exitOnly));
    const newExit = preset(both, { entrance: "none", exit: "pop" });
    expect(poses(newExit, length)).toEqual(poses(both, length));
  });

  test("an entrance whose exit was run again on a tight item", () => {
    const fps = { numerator: 30, denominator: 1 };
    for (const entrance of ["rockSlide", "tiltIn", "pop"] as const) {
      const length = motionPresetFrames(entrance, fps) + motionPresetFrames("pop", fps) + 1;
      const exit = { entrance: "none", exit: "pop" } as const;
      const twice = preset(preset(project([0], length), { entrance, exit: "pop" }), exit);
      const built = apply(twice, "build", { seconds: 0.1 }, one);
      expect(at(built, 3).scaleXPermille).toBe(1_000);
      expect(at(built, 5).scaleXPermille).toBe(1_000);
    }
  });

  test("a move cut by a split", () => {
    const plain = project([0]);
    const split = (p: Project, frame: number) =>
      applyCommands(p, [
        { type: "splitItem", sequenceId: SEQ, itemId: IDS[0]!, frame, newItemId: id(40) },
      ]).project;
    const right = (p: Project) => {
      const item = itemOf(p, id(40));
      const { value } = item.range.in;
      return Array.from({ length: 90 - value }, (_, f) => transformAt(item, value + f));
    };
    // Inside the entrance: the right piece still knows the rest of it.
    const late = split(apply(plain, "build", { delaySeconds: 0.5, seconds: 1 }, one), 25);
    const quick = { seconds: 0.1 };
    expect(right(apply(late, "build", quick, [id(40)]))).toEqual(
      right(apply(split(plain, 25), "build", quick, [id(40)])),
    );
    // Inside the exit: the left piece still knows its start.
    const exit = { entrance: "none", exit: "pop" } as const;
    const left = split(preset(plain, exit), 86);
    expect(poses(preset(left, exit), 86)).toEqual(poses(preset(split(plain, 86), exit), 86));
  });
});

describe("patterns on a repeat with delayed copies", () => {
  const repeated = (length: number, repeat: object, starts = [0]) => {
    const p = project(starts, length);
    for (const track of p.sequences[0]!.tracks)
      track.items = track.items.map((i) => ({ ...i, repeat }) as TimelineItem);
    return p;
  };
  const only = [IDS[0]!];

  test("build and morph land every copy, or name the frames needed", () => {
    // 21 frames of move and 57 of stagger.
    const repeat = { count: 20, step: [30, 0], delayFrames: 3 };
    const built = copiesOf(itemOf(apply(repeated(79, repeat), "build", {}, only), IDS[0]!));
    expect(built).toHaveLength(20);
    for (const copy of built)
      expect(transformAt(copy, 78)).toMatchObject({ scaleXPermille: 1000, opacityPermille: 1000 });
    const short = () => commands(repeated(78, repeat), "build");
    expect(short).toThrow("needs 79 frames; the item has 78");
    expect(short).toThrow("lowering the repeat's delayFrames");
    expect(() => commands(repeated(30, repeat), "build")).toThrow("needs 79 frames");

    const morphed = copiesOf(itemOf(apply(repeated(79, repeat), "morph", {}, only), IDS[0]!));
    for (const copy of morphed) expect(transformAt(copy, 78).morphPermille).toBe(1000);
    expect(() => commands(repeated(30, repeat), "morph")).toThrow("lowering the repeat's");
  });

  test("the step between items shrinks to leave room for the stagger", () => {
    // 21-frame move, 10 of stagger, 2 spare: 1 frame apart.
    const p = repeated(34, { count: 6, step: [30, 0], delayFrames: 2 }, [0, 0, 0]);
    const done = apply(p, "build");
    expect(at(done, 2, 2).scaleXPermille).toBe(800);
    for (const itemId of IDS)
      for (const copy of copiesOf(itemOf(done, itemId)))
        expect(transformAt(copy, 33)).toMatchObject({
          scaleXPermille: 1000,
          opacityPermille: 1000,
        });
  });

  test("drift, and any pattern without a delay, are the same as on a plain item", () => {
    const late = repeated(30, { count: 20, step: [30, 0], delayFrames: 3 });
    expect(commands(late, "drift")).toEqual(commands(project([0], 30), "drift"));
    const together = repeated(90, { count: 20, step: [30, 0] });
    // An exit measures all the copies, so its slide is longer.
    for (const name of MOTION_PATTERN_NAMES.filter((n) => n !== "leave" && n !== "windUp"))
      expect(commands(together, name)).toEqual(commands(project([0]), name));
  });

  test("an exit ends with the last copy on the last frame, still in view", () => {
    const repeat = { count: 4, step: [50, 0], delayFrames: 3 };
    const done = itemOf(apply(repeated(60, repeat), "leave", {}, only), IDS[0]!);
    const copies = copiesOf(done);
    const x = (copy: TimelineItem, frame: number) =>
      transformAt(copy as typeof done, frame).positionXPermille;
    expect(x(copies[3]!, 59)).toBeLessThan(x(copies[3]!, 58));
    expect(x(copies[0]!, 59)).toBe(x(copies[0]!, 50));
    // Copies span 395..755 at rest: a third of that is left inside the left edge.
    expect(x(copies[3]!, 59)).toBe(Math.round(360 / 3 - 755));
    expect(() => commands(repeated(24, repeat), "leave")).toThrow(
      /needs 25 frames; the item has 24.*lowering the repeat's delayFrames/,
    );
  });
});

describe("exits that end on the cut", () => {
  const one = [IDS[0]!];
  // The square is 395..605 of the frame with its stroke, both ways.
  const edges = { left: 605, up: 605, right: 395, down: 395 } as const;

  test("leave starts slowly, is fastest on the last frame and ends with a third in view", () => {
    for (const toward of ["left", "right", "up", "down"] as const) {
      const done = apply(project(), "leave", { toward }, one);
      const across = toward === "left" || toward === "right";
      const place = (frame: number) =>
        at(done, frame)[across ? "positionXPermille" : "positionYPermille"];
      const steps = Array.from({ length: 15 }, (_, i) => Math.abs(place(75 + i) - place(74 + i)));
      expect([...steps].sort((a, b) => a - b)).toEqual(steps);
      expect(steps[0]!).toBeLessThan(steps[14]! / 10);
      expect(place(74)).toBe(0);
      const back = toward === "left" || toward === "up";
      expect(place(89) + edges[toward]).toBe(back ? 70 : 930);
      expect(at(done, 89)[across ? "positionYPermille" : "positionXPermille"]).toBe(0);
      expect(at(done, 89).opacityPermille).toBe(1000);
    }
    expect(commands(project(), "leave")).toEqual(commands(project(), "leave", { toward: "left" }));
  });

  test("windUp goes back a little first, then leaves the same way", () => {
    const done = apply(project(), "windUp", { toward: "right" }, one);
    const x = Array.from({ length: 16 }, (_, i) => at(done, 74 + i).positionXPermille);
    const back = Math.min(...x);
    expect(back).toBeLessThan(-10);
    expect(back).toBeGreaterThan(-30);
    expect(x.indexOf(back)).toBeLessThan(9);
    expect(x[15]).toBe(930 - 395);
    expect(x[15]! - x[14]!).toBeGreaterThan(x[14]! - x[13]!);
  });

  test("a group leaves in one piece, and each item on its own last frame", () => {
    const p = project();
    itemOf(p, IDS[1]!).transform = { ...itemOf(p, IDS[1]!).transform, positionXPermille: 200 };
    const done = apply(p, "leave");
    for (const frame of [74, 80, 85, 89])
      expect(at(done, frame, 1).positionXPermille - at(done, frame, 0).positionXPermille).toBe(200);
    // Together they span 395..805.
    expect(at(done, 89, 1).positionXPermille).toBe(200 + Math.round(410 / 3 - 805));
    const later = apply(project([0, 30, 0]), "leave");
    expect(at(later, 89, 1).positionXPermille).toBe(0);
    expect(at(later, 119, 1).positionXPermille).toBe(at(later, 89, 0).positionXPermille);
  });

  test("a follower rides its leader out instead of moving twice", () => {
    const p = project();
    itemOf(p, IDS[1]!).follow = { itemId: IDS[0]! };
    const done = apply(p, "leave", {}, IDS.slice(0, 2));
    expect(itemOf(done, IDS[1]!).keyframes).toBeUndefined();
    expect(at(done, 89).positionXPermille).toBe(-535);
  });

  test("a group with a follower leaves the same whatever exits its items had before", () => {
    const p = project();
    itemOf(p, IDS[1]!).follow = { itemId: IDS[0]! };
    const pair = IDS.slice(0, 2);
    const wanted = apply(p, "leave", {}, pair);
    const popped = (n: number) =>
      applyCommands(
        p,
        motionPresetCommands(
          p.sequences[0]!,
          IDS[n]!,
          { entrance: "none", exit: "pop" },
          DEFAULT_STYLE_PRESET,
        ),
      ).project;
    const earlier = {
      followerSlid: apply(p, "leave", { toward: "up" }, [IDS[1]!]),
      followerPopped: popped(1),
      leaderPopped: popped(0),
      bothSlid: apply(p, "leave", { seconds: 1.5 }, pair),
    };
    const poses = (q: Project) =>
      [0, 1].map((n) => Array.from({ length: 90 }, (_, frame) => at(q, frame, n)));
    for (const [name, before] of Object.entries(earlier))
      expect({ name, poses: poses(apply(before, "leave", {}, pair)) }).toEqual({
        name,
        poses: poses(wanted),
      });
  });

  test("a follower on its own slides across the screen, whatever its leader's turn and size", () => {
    const p = project();
    itemOf(p, IDS[0]!).transform = {
      ...itemOf(p, IDS[0]!).transform,
      rotationMilliDegrees: 90_000,
      scaleXPermille: 500,
      scaleYPermille: 500,
    };
    itemOf(p, IDS[1]!).follow = { itemId: IDS[0]! };
    const done = apply(p, "leave", {}, [IDS[1]!]);
    // Half size on screen: 447.5..552.5, so 517.5 to the left is 1,035 down in the leader.
    expect(at(done, 89, 1).positionXPermille).toBe(0);
    expect(at(done, 89, 1).positionYPermille).toBe(1_035);
  });

  test("words are measured by what they fill, not by a wide box", () => {
    const p = project();
    itemOf(p, IDS[0]!).layers = [
      {
        kind: "text",
        box: { xPermille: 100, yPermille: 100, widthPermille: 800, heightPermille: 200 },
        text: "Hello",
        color: "#ffffff",
        fontSizePermille: 100,
        align: "left",
      },
    ];
    // By its box it would end at 267, and five letters from 100 on would be out of sight.
    const end = 100 + at(apply(p, "leave", {}, one), 89).positionXPermille;
    expect(end).toBeGreaterThan(-150);
    expect(end).toBeLessThan(0);
  });

  describe("behind a mask", () => {
    // A layer 100..900 wide, seen through a mask 200..300 across and 450..550 down.
    const masked = (fields: Partial<ReturnType<typeof itemOf>> = {}) => {
      const p = project();
      Object.assign(itemOf(p, IDS[0]!), {
        layers: [
          {
            kind: "rect",
            box: { xPermille: 100, yPermille: 100, widthPermille: 800, heightPermille: 800 },
            color: "#ffffff",
          },
        ],
        mask: { type: "ellipse", centre: [250, 500], rx: 50, ry: 50 },
        ...fields,
      });
      return p;
    };
    const resized = (maskScalePermille: number) => ({
      transform: { ...itemOf(project(), IDS[0]!).transform, maskScalePermille },
    });
    const ends = (p: Project, toward: "left" | "right" | "up" | "down") =>
      (["leave", "windUp"] as const).map((name) => {
        const { positionXPermille: x, positionYPermille: y } = at(
          apply(p, name, { toward }, one),
          89,
        );
        return toward === "left" || toward === "right" ? x : y;
      });
    const twice = (value: number) => [value, value];

    test("a third of what the mask shows is in view on the last frame", () => {
      expect(ends(masked(), "left")).toEqual(twice(33 - 300));
      expect(ends(masked(), "right")).toEqual(twice(967 - 200));
      expect(ends(masked(), "up")).toEqual(twice(33 - 550));
      expect(ends(masked(), "down")).toEqual(twice(967 - 450));
    });

    test("the mask counts at the size it has as the item starts to leave", () => {
      expect(ends(masked(resized(2_000)), "left")).toEqual(twice(67 - 350));
    });

    test("a mask held still is the edge the item leaves by", () => {
      // The layer's right edge, 900, ends a third into the window.
      expect(ends(masked({ maskStill: true }), "left")).toEqual(twice(233 - 900));
      expect(ends(masked({ maskStill: true }), "right")).toEqual(twice(267 - 100));
    });

    test("in perspective too", () => {
      for (const maskStill of [undefined, true]) {
        const flat = masked({ maskStill });
        const p = structuredClone(flat);
        p.sequences[0]!.camera = {};
        // At depth 0 the camera sees the item as it is without one.
        itemOf(p, IDS[0]!).depthPermille = 0;
        for (const toward of ["left", "right", "up", "down"] as const) {
          const [got, want] = [ends(p, toward), ends(flat, toward)];
          got.forEach((end, i) => expect(Math.abs(end - want[i]!)).toBeLessThanOrEqual(1));
        }
      }
    });

    test("a solid shape in perspective is cut where the mask shows it", () => {
      const p = masked({
        layers: [
          {
            kind: "shape",
            geometry: {
              type: "polygon",
              points: [
                [100, 100, 0],
                [900, 100, 0],
                [900, 900, 1],
                [100, 900, 1],
              ],
            },
            fill: "#ffffff",
            stroke: "#ffffff",
            strokeWidthPermille: 1,
          },
        ],
        depthPermille: 0,
      });
      p.sequences[0]!.camera = {};
      for (const end of ends(p, "left")) expect(Math.abs(end - (33 - 300))).toBeLessThanOrEqual(2);
    });

    test("one that shows nothing is refused, and one turned inside out cuts nothing", () => {
      const away = {
        type: "ellipse" as const,
        centre: [50, 50] as [number, number],
        rx: 20,
        ry: 20,
      };
      const camera = { depthPermille: 0 };
      for (const fields of [resized(0), { mask: away }, { mask: away, maskStill: true }])
        for (const extra of [{}, camera]) {
          const p = masked({ ...fields, ...extra });
          if (extra === camera) p.sequences[0]!.camera = {};
          expect(() => commands(p, "leave")).toThrow("already out of the frame");
        }
      expect(commands(masked({ maskInvert: true }), "leave")).toEqual(
        commands(masked({ mask: undefined }), "leave"),
      );
    });
  });

  test("keeps the entrance, replaces its own earlier run, and marks its keys", () => {
    const built = apply(project(), "build", {}, one);
    const done = apply(apply(built, "leave", { seconds: 1.5 }, one), "leave", {}, one);
    const once = apply(built, "leave", {}, one);
    for (let frame = 0; frame < 90; frame++) {
      expect(at(done, frame)).toEqual(at(once, frame));
      if (frame < 74) expect(at(done, frame)).toEqual(at(built, frame));
    }
    const x = itemOf(once, IDS[0]!).keyframes!.filter((k) => k.property === "positionXPermille");
    expect(x.every((k) => k.move === "out")).toBe(true);
    expect(x.at(-1)!.frame).toBe(89);
    const again = apply(done, "build", { seconds: 0.2 }, one);
    expect(at(again, 89).positionXPermille).toBe(at(done, 89).positionXPermille);
  });

  test("moveSeconds sets its length, and errors name the fix", () => {
    const feel = resolveStylePreset({ motionFeel: { moveSeconds: 1.34 } });
    expect(motionPatternCommands(project().sequences[0]!, one, "leave", {}, feel)).toEqual(
      commands(project(), "leave", { seconds: 1 }),
    );
    expect(() => commands(project([0], 15), "leave")).toThrow("needs 16 frames; the item has 15");
    expect(() => commands(project(), "leave", { gapSeconds: 0.1 })).toThrow(
      /gapSeconds.*not leave/,
    );
    expect(() => commands(project(), "windUp", { overlap: 0.5 })).toThrow(/overlap.*not windUp/);
    expect(() => commands(project(), "leave", { delaySeconds: 1 })).toThrow(/delaySeconds/);
    expect(() => commands(project(), "build", { toward: "left" })).toThrow(
      "toward applies to leave, windUp, not build",
    );
    const gone = project();
    itemOf(gone, IDS[0]!).transform = {
      ...itemOf(gone, IDS[0]!).transform,
      positionXPermille: 3_000,
    };
    expect(() => commands(gone, "leave")).toThrow("out of the frame");
  });
});

describe("exits of footage and captions", () => {
  const one = [IDS[0]!];
  const CLIP = id(50);
  const wide = (fields: object, W = 1_600, H = 900): Project => {
    const p = project([0]);
    const { range, transform } = itemOf(p, IDS[0]!);
    const sequence = p.sequences[0]!;
    Object.assign(sequence, { width: W, height: H });
    const base = { id: IDS[0]!, range };
    const kind = "text" in fields ? "caption" : "video";
    const item = {
      ...base,
      kind,
      ...(kind === "video" && {
        source: { kind: "asset", assetId: CLIP },
        sourceIn: t(0),
        transform,
        gainMilliDecibels: 0,
      }),
      ...fields,
    };
    sequence.tracks = [{ id: id(20), kind, items: [item] }] as never;
    return p;
  };
  const end = (
    p: Project,
    pattern: "leave" | "windUp",
    toward: "left" | "right" | "up" | "down",
    size?: { width: number; height: number },
  ) => {
    const sizes = size && new Map([[CLIP, size]]);
    const [command] = motionPatternCommands(
      p.sequences[0]!,
      one,
      pattern,
      { toward },
      DEFAULT_STYLE_PRESET,
      sizes,
    );
    return (command as unknown as { value: Keyframe[] }).value.at(-1)!.value;
  };

  for (const pattern of ["leave", "windUp"] as const) {
    test(`${pattern}: a padded clip keeps a third of its picture in view`, () => {
      // 9:16 in 1600x900 is 506.25 px wide, from 546.875 to 1053.125.
      const tall = { width: 1_080, height: 1_920 };
      const slide = Math.round(((506.25 / 3 - 1_053.125) / 1_600) * 1_000);
      expect(end(wide({}), pattern, "left", tall)).toBe(slide);
      expect(end(wide({}), pattern, "right", tall)).toBe(-slide);
      expect(end(wide({}), pattern, "up", tall)).toBe(-667);
      // 16:9 in 900x1600 is 506.25 px high.
      const flat = { width: 1_920, height: 1_080 };
      expect(end(wide({}, 900, 1_600), pattern, "up", flat)).toBe(slide);
    });

    test(`${pattern}: a clip of unknown size counts as filling the frame`, () => {
      expect(end(wide({}), pattern, "left")).toBe(-667);
    });

    test(`${pattern}: a short centred caption's words are still in view`, () => {
      const p = wide({ text: "Hello there" });
      const left = end(p, pattern, "left");
      expect(end(p, pattern, "right")).toBe(-left);
      // Drawn, the words are about 160 permille wide: past -580 they would be gone.
      expect(left).toBeGreaterThan(-550);
      expect(left).toBeLessThan(-500);
      // A long line is measured no wider than it is drawn.
      expect(end(wide({ text: "word ".repeat(60) }), pattern, "left")).toBeLessThan(left);
    });
  }
});

describe("exits seen in perspective", () => {
  type Graphics = ReturnType<typeof itemOf>;
  const TOWARD = ["left", "right", "up", "down"] as const;
  const EXITS = ["leave", "windUp"] as const;
  const scene = (camera: Camera | undefined, ...items: Partial<Graphics>[]): Project => {
    const p = project();
    p.sequences[0]!.camera = camera;
    items.forEach((fields, i) => Object.assign(itemOf(p, IDS[i]!), fields));
    return p;
  };
  const turned = (fields: Partial<Graphics["transform"]>) => ({
    transform: { ...itemOf(project(), IDS[0]!).transform, ...fields },
  });
  // The square with its stroke, as drawn.
  const seen = (p: Project, frame: number, n = 0) => {
    const sequence = p.sequences[0]!;
    const items = sequence.tracks.flatMap((track) => track.items);
    const item = leaderAttacher(items, sequence.camera)(itemOf(p, IDS[n]!)) as Leader;
    const matrix = panelMatrix(item, transformAt(item, frame), frame, 1_000, 1_000);
    const corners = projectPanel(
      [
        [395, 395, 0],
        [605, 395, 0],
        [605, 605, 0],
        [395, 605, 0],
      ],
      matrix,
    )!;
    const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
    return {
      x: [Math.min(...xs), Math.max(...xs)] as const,
      y: [Math.min(...ys), Math.max(...ys)] as const,
    };
  };
  // Share of the joint box still inside the edge it leaves by.
  const shareLeft = (p: Project, toward: (typeof TOWARD)[number], frame = 89, ns = [0]) => {
    const across = toward === "left" || toward === "right" ? "x" : "y";
    const spans = ns.map((n) => seen(p, frame, n)[across]);
    const from = Math.min(...spans.map(([low]) => low));
    const to = Math.max(...spans.map(([, high]) => high));
    return (toward === "left" || toward === "up" ? to : 1_000 - from) / (to - from);
  };
  const movingCamera: Camera = {
    keyframes: [
      { property: "xPermille", frame: 0, value: 0, easing: "linear" },
      { property: "xPermille", frame: 89, value: 250, easing: "linear" },
      { property: "zPermille", frame: 60, value: 0, easing: "linear" },
      { property: "zPermille", frame: 89, value: 400, easing: "linear" },
    ],
  };
  const tilt = { rotationXMilliDegrees: 25_000, rotationYMilliDegrees: -35_000 };
  const cases: Record<string, Project> = {
    "depth -600": scene({}, { depthPermille: -600 }),
    "depth -300": scene({}, { depthPermille: -300 }),
    "depth 500": scene({}, { depthPermille: 500 }),
    "a turned item": scene(undefined, turned(tilt)),
    "a turned item off centre": scene(undefined, turned({ ...tilt, positionXPermille: 200 })),
    "a turned camera": scene(tilt, { depthPermille: -300 }),
    "a moving camera": scene(movingCamera, { depthPermille: -300 }),
  };
  for (const [name, p] of Object.entries(cases))
    test(`a third is still in view on the last frame: ${name}`, () => {
      for (const pattern of EXITS)
        for (const toward of TOWARD) {
          const done = apply(p, pattern, { toward }, [IDS[0]!]);
          const share = shareLeft(done, toward);
          expect({ pattern, toward, near: Math.abs(share - 1 / 3) < 0.02, share }).toMatchObject({
            near: true,
          });
          expect(itemOf(done, IDS[0]!).keyframes!.every((k) => Number.isInteger(k.value))).toBe(
            true,
          );
        }
    });

  test("items at different depths cross the screen as one piece", () => {
    const p = scene(
      {},
      { depthPermille: -600 },
      { depthPermille: 500, ...turned({ positionXPermille: 200 }) },
    );
    const done = apply(p, "leave", {}, IDS.slice(0, 2));
    const gap = (frame: number) => seen(done, frame, 1).x[0] - seen(done, frame, 0).x[0];
    for (const frame of [80, 85, 89]) expect(Math.abs(gap(frame) - gap(74))).toBeLessThan(2);
    expect(shareLeft(done, "left", 89, [0, 1])).toBeCloseTo(1 / 3, 2);
  });

  test("a rider still follows, and one leaving alone crosses its leader's tilted plane", () => {
    const p = scene(
      {},
      { depthPermille: -300, ...turned(tilt) },
      { follow: { itemId: IDS[0]! }, ...turned({ positionXPermille: 200 }) },
    );
    const both = apply(p, "leave", {}, IDS.slice(0, 2));
    expect(itemOf(both, IDS[1]!).keyframes).toBeUndefined();
    expect(shareLeft(both, "left", 89, [0, 1])).toBeCloseTo(1 / 3, 2);
    for (const upright of [undefined, true] as const) {
      const q = structuredClone(p);
      itemOf(q, IDS[1]!).follow = { itemId: IDS[0]!, ...(upright && { upright }) };
      const alone = apply(q, "leave", {}, [IDS[1]!]);
      expect(itemOf(alone, IDS[0]!).keyframes).toBeUndefined();
      expect(shareLeft(alone, "left", 89, [1])).toBeCloseTo(1 / 3, 2);
    }
  });

  // As seen(), with the curve of the sides.
  const onDrum = (p: Project, n: number, frame: number) => {
    const sequence = p.sequences[0]!;
    const items = sequence.tracks.flatMap((track) => track.items);
    const item = leaderAttacher(items, sequence.camera)(itemOf(p, IDS[n]!)) as Leader;
    const matrix = panelMatrix(item, transformAt(item, frame), frame, 1_000, 1_000);
    const along = Array.from({ length: 41 }, (_, i) => 395 + i * 5.25);
    const points = along.flatMap((v): [number, number, number][] => [
      [v, 395, 0],
      [v, 605, 0],
    ]);
    const places = projectPanel(points, matrix)!;
    const [xs, ys] = [places.map(([x]) => x), places.map(([, y]) => y)];
    return {
      x: [Math.min(...xs), Math.max(...xs)],
      y: [Math.min(...ys), Math.max(...ys)],
    } as const;
  };

  test("a bent item leaves with its drum, and one on a wide drum slides round it", () => {
    const bend = (bendPermille: number) =>
      scene(undefined, { bendPermille }, { follow: { itemId: IDS[0]! } });
    for (const pattern of EXITS)
      for (const toward of TOWARD)
        for (const [p, n] of [
          [bend(300), 0],
          [bend(-300), 0],
          [bend(8_000), 1],
          [bend(-8_000), 1],
        ] as const) {
          const done = apply(p, pattern, { toward }, [IDS[n]!]);
          const [low, high] = onDrum(done, n, 89)[toward === "up" || toward === "down" ? "y" : "x"];
          const left = toward === "left" || toward === "up" ? high : 1_000 - low;
          const share = left / (high - low);
          expect({ pattern, toward, n, near: Math.abs(share - 1 / 3) < 0.02, share }).toMatchObject(
            {
              near: true,
            },
          );
        }
  });

  test("what would slide round the back of its drum is told to move the drum instead", () => {
    const p = scene(undefined, { bendPermille: 400 }, { follow: { itemId: IDS[0]! } });
    expect(() => commands(p, "leave", { toward: "left" }, [IDS[1]!])).toThrow(
      `Move item ${IDS[0]}, which has bendPermille, instead`,
    );
    expect(() => apply(p, "leave", { toward: "up" }, [IDS[1]!])).not.toThrow();
    const row = scene(undefined, {
      bendPermille: 400,
      repeat: { count: 3, step: [50, 0] },
    });
    expect(() => commands(row, "leave", { toward: "left" })).toThrow("on a clear item");
  });

  test("an item at the camera's eye is refused with the way out", () => {
    const passed: Camera = {
      keyframes: [
        { property: "zPermille", frame: 80, value: 0, easing: "linear" },
        { property: "zPermille", frame: 89, value: 2_000, easing: "linear" },
      ],
    };
    for (const p of [scene({}, { depthPermille: -2_500 }), scene(passed, { depthPermille: -300 })])
      expect(() => commands(p, "leave")).toThrow(/reaches the camera's eye.*depthPermille/);
    const edgeOn = scene({ rotationYMilliDegrees: 80_000 }, { depthPermille: 0 });
    // Its plane runs to a horizon short of the right edge.
    expect(() => commands(edgeOn, "leave", { toward: "right" })).toThrow(/tilted this far/);
  });
});
