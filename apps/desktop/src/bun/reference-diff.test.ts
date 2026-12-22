import { describe, expect, test } from "bun:test";
import { diffElements } from "./reference-diff";
import { createElementTracker, type ShotElements } from "./reference-elements";
import { rgbToLab } from "./reference-colour";

const [W, H, RATE] = [320, 180, 15];
const GROUND = [16, 16, 48] as const;
const RED = [250, 72, 90] as const;
const CYAN = [4, 180, 214] as const;
const COLOURS = [
  ["#101030", GROUND],
  ["#fa485a", RED],
  ["#04b4d6", CYAN],
].map(([hex, c]) => ({
  hex: hex as string,
  lab: rgbToLab(...(c as unknown as [number, number, number])),
}));

type Scene = { slides: boolean; cyanFrom: number };

// Two seconds: a red square that slides right and a cyan square that pops in.
function track({ slides, cyanFrom }: Scene): ShotElements[] {
  const tracker = createElementTracker({
    width: W,
    height: H,
    rate: RATE,
    durationS: 2,
    cutsS: [],
    colours: COLOURS,
  });
  const frame = new Uint8Array(W * H * 3);
  const square = (x0: number, y0: number, colour: readonly number[]) => {
    for (let y = y0; y < y0 + 30; y++)
      for (let x = x0; x < x0 + 30; x++) frame.set(colour, (y * W + x) * 3);
  };
  for (let f = 0; f < 2 * RATE; f++) {
    for (let p = 0; p < frame.length; p += 3) frame.set(GROUND, p);
    square(40 + (slides ? 3 * Math.min(f, 20) : 0), 30, RED);
    if (f >= cyanFrom) square(220, 110, CYAN);
    tracker.push(frame);
  }
  return tracker.finish();
}

const options = { fps: 30, rate: RATE, window: { startS: 0, endS: 2 } };
const reference = track({ slides: true, cyanFrom: 6 });

describe("element diff", () => {
  test("a late element and a missing motion give exactly those two notes", () => {
    const draft = track({ slides: false, cyanFrom: 8 });
    const { text, noted } = diffElements(reference, draft, options);
    expect(text.split("\n")).toEqual([
      "0.0 s: #fa485a 9x17% shape at 17,25%: moves in the reference, ours holds its place",
      "0.4 s: #04b4d6 9x17% shape at 73,69%: appears 4 frames late",
    ]);
    expect(noted).toHaveLength(2);
    expect(diffElements(reference, draft, options).text).toBe(text);
  });

  test("an identical draft gives no notes, and an empty one says missing", () => {
    expect(diffElements(reference, track({ slides: true, cyanFrom: 6 }), options).text).toBe("");
    expect(diffElements(reference, [], options).text).toContain("missing from the draft");
  });

  test("a motion that began before the range is not called still", () => {
    const window = { startS: 0.5, endS: 2 };
    const draft = track({ slides: false, cyanFrom: 6 });
    expect(diffElements(reference, draft, { ...options, window }).text).toBe("");
  });

  test("a start cut off by the range is not called late", () => {
    const draft = track({ slides: true, cyanFrom: 8 });
    const window = { startS: 0.5, endS: 2 };
    expect(diffElements(reference, draft, { ...options, window }).text).toBe("");
  });

  test("a shape the range barely holds is not called missing", () => {
    const note = (startS: number, endS: number) =>
      diffElements(reference, [], { ...options, window: { startS, endS } }).text;
    // The cyan square appears at 0.4 s; the whole reference ends at 2 s.
    expect(note(0, 0.5)).not.toContain("#04b4d6");
    expect(note(0, 0.6)).toContain("#04b4d6");
    expect(note(1.9, 2)).toBe("");
  });
});

describe("small shapes", () => {
  // Eight big squares fill the per-shot list; a ninth, small one slides or holds, and a tenth comes and goes.
  function crowded(slides: boolean, extra: boolean) {
    const tracker = createElementTracker({
      width: W,
      height: H,
      rate: RATE,
      durationS: 2,
      cutsS: [],
      colours: COLOURS,
    });
    const frame = new Uint8Array(W * H * 3);
    const square = (x0: number, y0: number, side: number, colour: readonly number[]) => {
      for (let y = y0; y < y0 + side; y++)
        for (let x = x0; x < x0 + side; x++) frame.set(colour, (y * W + x) * 3);
    };
    for (let f = 0; f < 2 * RATE; f++) {
      for (let p = 0; p < frame.length; p += 3) frame.set(GROUND, p);
      for (let i = 0; i < 8; i++) square(10 + 75 * (i % 4), 10 + 55 * Math.floor(i / 4), 30, RED);
      square(60 + (slides ? 4 * Math.min(f, 20) : 0), 140, 14, CYAN);
      if (extra) square(250, 140, 14, CYAN);
      tracker.push(frame);
    }
    return tracker.finish();
  }

  test("a ninth shape that lost its travel is noted, and a missing small one is not", () => {
    const { text } = diffElements(crowded(true, true), crowded(false, false), options);
    expect(text).toBe(
      "0.0 s: #04b4d6 4x8% shape at 21,82%: moves in the reference, ours holds its place",
    );
    expect(diffElements(crowded(false, false), crowded(true, false), options).text).toBe("");
  });

  test("a later shot's big shapes are listed before an earlier shot's small one", () => {
    const [first] = crowded(true, false);
    const [held] = crowded(false, false);
    const reference = [first!, { ...first!, shot: 1 }];
    const lines = diffElements(reference, [held!], options).text.split("\n");
    expect(lines[0]).toContain("missing from the draft");
    expect(lines.findIndex((l) => l.includes("holds its place"))).toBe(8);
  });
});
