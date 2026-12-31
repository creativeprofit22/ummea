import { describe, expect, test } from "bun:test";
import type { InPlace, StillReading } from "./reference-still";
import { compareInPlace, listInPlace } from "./reference-still-notes";

const reading = (part: Partial<StillReading> = {}): StillReading => ({
  inPlace: [],
  read: [],
  notRead: [],
  smallest: { drift: 1.3, colour: 24, background: 7 },
  ...part,
});
const at = { box: [350, 350, 650, 600] as InPlace["box"], fromS: 2, toS: 2.4 };
const drift = (sizePercent: number, more: object = {}): InPlace => ({
  kind: "drift",
  ...at,
  sizePercent,
  shift: [0, 0],
  turn: 0,
  afterLanding: true,
  ...more,
});
const colour = (how: string): InPlace => ({
  kind: "colour",
  ...at,
  from: "#d46e81",
  to: "#5789ec",
  how,
});
const ground = (from: string, to: string): InPlace => ({
  kind: "background",
  box: [0, 0, 1000, 1000],
  fromS: 2,
  toS: 3,
  from,
  to,
  share: 1,
});
// A draft range from frame 50 at 30 fps, which shows the reference from 5/3 s.
const frameAt = (s: number) => Math.round(s * 30);
const compare = (ref: StillReading, draft: StillReading) => compareInPlace(ref, draft, frameAt);
const LIMIT = "smaller than drift 1.3 permille, colour 24 or background 7 levels can't be seen";

describe("compareInPlace", () => {
  test("words each kind as a plain difference, naming draft frames and the place", () => {
    const ref = reading({
      inPlace: [drift(-1.5), colour("travels right"), ground("#112233", "#445566")],
    });
    const read = [
      { kind: "drift" as const, ...at },
      { kind: "colour" as const, ...at },
      { kind: "background" as const, box: [0, 0, 1000, 1000] as InPlace["box"], fromS: 2, toS: 3 },
    ];
    const lines = compare(ref, reading({ read }));
    expect(lines).toEqual([
      "Changes in place (advice only):",
      "- Frames 60-90, whole frame: the reference background goes #112233 to #445566; ours stays the same.",
      "- Frames 60-72, centre: the reference shrinks 1.5% after landing; ours holds still.",
      "- Frames 60-72, centre: the reference colour travels right (#d46e81 to #5789ec); ours keeps its colours.",
      `Not read: ${LIMIT}.`,
    ]);
    // Advice only: no score and no order.
    expect(lines.join("\n")).not.toMatch(/score|should|must|add |fix|match the/i);
  });

  test("names the draft's own changes and says nothing when both do the same", () => {
    const held = reading({ read: [{ kind: "drift", ...at }] });
    expect(compare(held, reading({ inPlace: [drift(2, { shift: [0, -4] })] }))[1]).toBe(
      "- Frames 60-72, centre: ours grows 2%, slides 4 permille up after landing; the reference holds still.",
    );
    const same = compare(
      reading({ inPlace: [drift(-1.5)] }),
      reading({ inPlace: [drift(-1.2, { fromS: 2.1 })] }),
    );
    expect(same[1]).toBe("- no differences in what was read");
    expect(
      compare(reading({ inPlace: [drift(-1.5)] }), reading({ inPlace: [drift(1.5)] })).slice(1, -1),
    ).toEqual([
      "- Frames 60-72, centre: the reference shrinks 1.5% after landing; ours grows 1.5% after landing.",
    ]);
  });

  test("says how much of the background changes when it is not most of it", () => {
    const part = { ...ground("#112233", "#445566"), share: 0.22 } as InPlace;
    const read = [{ ...part }];
    expect(compare(reading({ inPlace: [part] }), reading({ read }))[1]).toContain(
      "background goes #112233 to #445566 on 22% of it; ours stays the same.",
    );
  });

  test("claims nothing where the other side was not read", () => {
    const elsewhere = { kind: "drift" as const, ...at, box: [0, 0, 200, 200] as InPlace["box"] };
    const lines = compare(
      reading({ inPlace: [drift(-1.5)] }),
      reading({ read: [elsewhere], notRead: ["background: no clear background"] }),
    );
    expect(lines.slice(1)).toEqual([
      "- no differences in what was read",
      `Not read: Frames 60-72, centre: the reference shrinks 1.5% after landing, not read in ours. ours: background: no clear background. ${LIMIT}.`,
    ]);
  });

  test("adds the caller's own reasons to the one Not read line", () => {
    const ref = reading({ notRead: ["background: no clear background"] });
    const lines = compareInPlace(ref, reading(), frameAt, [
      "frames 60-90: after the reference ends",
    ]);
    expect(lines.slice(1)).toEqual([
      "- no differences in what was read",
      `Not read: frames 60-90: after the reference ends. the reference: background: no clear background. ${LIMIT}.`,
    ]);
  });

  test("names the coarser limit of the two sides, also when only the background's differs", () => {
    const grainy = reading({ smallest: { drift: 1.3, colour: 24, background: 15 } });
    for (const lines of [compare(grainy, reading()), compare(reading(), grainy)])
      expect(lines.at(-1)).toContain("colour 24 or background 15 levels can't be seen");
  });

  test("a long list is cut and counted", () => {
    const many = Array.from({ length: 9 }, (_, i) => drift(-2, { fromS: i, toS: i + 0.5 }));
    const read = [{ kind: "drift" as const, ...at, fromS: 0, toS: 20 }];
    const lines = compare(reading({ inPlace: many }), reading({ read }));
    expect(lines).toHaveLength(9);
    expect(lines[7]).toBe("- 3 more not listed.");
  });
});

describe("listInPlace", () => {
  test("lists six at most, every kind among them, and always says what can't be seen", () => {
    const many = Array.from({ length: 9 }, () => drift(-2));
    const list = listInPlace(
      reading({ inPlace: [...many, colour("travels up"), ground("#000000", "#101040")] }),
    );
    expect(list.inPlace).toHaveLength(6);
    expect(new Set(list.inPlace.map((n) => n.kind)).size).toBe(3);
    expect(list.moreInPlace).toBe(5);
    expect(list.notRead).toBe(LIMIT);
    const reasons = Array.from({ length: 9 }, (_, i) => `reason ${i}`);
    expect(listInPlace(reading({ notRead: reasons })).notRead).toBe(
      `${reasons.slice(0, 6).join("; ")}; 3 more; ${LIMIT}`,
    );
  });
});
