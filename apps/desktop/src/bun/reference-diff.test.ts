import { describe, expect, test } from "bun:test";
import { diffElements } from "./reference-diff";
import {
  createElementTracker,
  type Box,
  type Element,
  type Motion,
  type ShotElements,
} from "./reference-elements";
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

  test("a lost overshoot is noted when an earlier channel's easing differs too", () => {
    const shape = (
      box: Box,
      colour: string,
      position: Motion["easing"],
      size: Motion["easing"],
      from: [number, number] = [20, 20],
    ): Element => ({
      colour,
      box,
      centroid: [box[0], box[1]],
      area: (box[2] - box[0]) * (box[3] - box[1]),
      atS: 0,
      fromS: 0,
      toS: 2,
      keys: [{ t: 0, box }],
      motions: [
        {
          channel: "position",
          fromS: 0,
          toS: 1,
          from: [100, 800],
          to: [200, 800],
          easing: position,
        },
        { channel: "size", fromS: 0, toS: 1, from, to: [50, 50], easing: size },
      ],
    });
    const big = Array.from({ length: 8 }, (_, i) =>
      shape([120 * i, 100, 120 * i + 90, 300], "#fa485a", "linear", "linear"),
    );
    const shot = (
      position: Motion["easing"],
      size: Motion["easing"],
      from?: [number, number],
    ): ShotElements[] => [
      {
        shot: 0,
        startS: 0,
        endS: 2,
        elements: [...big, shape([200, 800, 250, 850], "#04b4d6", position, size, from)],
      },
    ];
    const { text } = diffElements(shot("ease-out", "back-out"), shot("linear", "linear"), options);
    expect(text).toBe(
      "0.0 s: #04b4d6 5x5% shape at 23,83%: easing: reference overshoot, ours linear",
    );
    // A line drawing on changes its proportions, so its "overshoot" is not a bounce.
    const drawn = shot("ease-out", "back-out", [50, 10]);
    expect(diffElements(drawn, shot("linear", "linear", [50, 10]), options).text).toBe("");
  });
});

describe("one shape, one note", () => {
  type Square = { x: number; from: number; ring?: boolean };
  // Red squares that pop in; a ring draws a cyan outline round one.
  function popped(squares: Square[]): ShotElements[] {
    const tracker = createElementTracker({
      width: W,
      height: H,
      rate: RATE,
      durationS: 2,
      cutsS: [],
      colours: COLOURS,
    });
    const frame = new Uint8Array(W * H * 3);
    for (let f = 0; f < 2 * RATE; f++) {
      for (let p = 0; p < frame.length; p += 3) frame.set(GROUND, p);
      for (const { x, from, ring } of squares)
        for (let y = 60; f >= from && y < 100; y++)
          for (let i = 0; i < 40; i++) {
            const edge = ring && (i < 3 || i >= 37 || y < 63 || y >= 97);
            frame.set(edge ? CYAN : RED, (y * W + x + i) * 3);
          }
      tracker.push(frame);
    }
    return tracker.finish();
  }
  const lines = (a: Square[], b: Square[]) =>
    diffElements(popped(a), popped(b), options).text.split("\n");

  test("a filled and outlined shape entering late is noted once, as its fill", () => {
    const at = (from: number) => [{ x: 100, from, ring: true }];
    expect(popped(at(6))[0]!.elements).toHaveLength(2);
    expect(lines(at(6), at(12))).toEqual([
      expect.stringMatching(/#fa485a .*: appears 12 frames late$/),
    ]);
  });

  test("two separate shapes that are both late are both noted", () => {
    const at = (from: number) => [
      { x: 40, from },
      { x: 200, from, ring: true },
    ];
    expect(lines(at(6), at(12))).toHaveLength(2);
  });

  const made = (colour: string, box: Box, fromS: number): Element => ({
    colour,
    box,
    centroid: [box[0], box[1]],
    area: (box[2] - box[0]) * (box[3] - box[1]),
    atS: fromS,
    fromS,
    toS: 2,
    keys: [{ t: fromS, box }],
  });
  const shot = (elements: Element[]): ShotElements[] => [{ shot: 0, startS: 0, endS: 2, elements }];

  test("a fill and an outline with different differences keep a note each", () => {
    const box: Box = [300, 300, 500, 600];
    const reference = shot([made("#fa485a", box, 0), made("#04b4d6", box, 0)]);
    const draft = shot([made("#fa485a", box, 0.4), made("#04b4d6", box, 0.8)]);
    expect(diffElements(reference, draft, options).text.split("\n")).toHaveLength(2);
  });

  test("a shape covered in the draft gives no easing note; a different curve still does", () => {
    // A tall shape drifting down, 100 permille high in the reference.
    const drifting = (easing: Motion["easing"], height: number) => {
      const first: Box = [500, 100, 550, 200];
      const last: Box = [480, 230, 530, 230 + height];
      return shot([
        {
          ...made("#fa485a", first, 0),
          keys: [
            { t: 0, box: first },
            { t: 2, box: last },
          ],
          motions: [
            { channel: "position", fromS: 0, toS: 2, from: [525, 150], to: [505, 280], easing },
          ],
        },
      ]);
    };
    const reference = drifting("linear", 100);
    expect(diffElements(reference, drifting("ease-out", 30), options).text).toBe("");
    expect(diffElements(reference, drifting("ease-out", 100), options).text).toContain(
      "easing: reference linear, ours eased",
    );
  });
});

describe("start of a gentle motion", () => {
  // The clean BENCH-6 shape: its size creeps away from rest, ours is measured as starting sooner.
  const growing = (easing: Motion["easing"], fromS: number): ShotElements[] => {
    const box: Box = [500, 300, 779, 659];
    const size: Motion = {
      channel: "size",
      fromS,
      toS: 6.467,
      from: [279, 359],
      to: [129, 426],
      easing,
    };
    const shape: Element = {
      colour: "#fa485a",
      box,
      centroid: [640, 480],
      area: 67,
      atS: 0,
      fromS: 0,
      toS: 6.467,
      keys: [{ t: 0, box }],
      motions: [size],
    };
    return [{ shot: 0, startS: 0, endS: 6.5, elements: [shape] }];
  };
  const text = (easing: Motion["easing"]) =>
    diffElements(growing(easing, 0.333), growing(easing, 0.067), {
      ...options,
      window: { startS: 0, endS: 6.5 },
    }).text;

  test("is not noted while nothing visible has moved, but a visible early start is", () => {
    expect(text("ease-in")).toBe("");
    expect(text("linear")).toContain("starts moving 8 frames early");
  });
});

describe("what differs in a matched pair", () => {
  const box: Box = [400, 400, 600, 600];
  const motion = (channel: Motion["channel"], over: Partial<Motion> = {}): Motion => {
    const ends = {
      position: { from: [100, 500], to: [400, 500] },
      size: { from: [100, 100], to: [300, 300] },
      rotation: { from: 0, to: 90 },
      opacity: { from: 0, to: 1 },
    } as const;
    return { channel, fromS: 0, toS: 1, easing: "linear", ...ends[channel], ...over } as Motion;
  };
  const shape = (motions: Motion[], over: Partial<Element> = {}): ShotElements[] => [
    {
      shot: 0,
      startS: 0,
      endS: 2,
      elements: [
        {
          colour: "#fa485a",
          box,
          centroid: [500, 500],
          area: 400,
          atS: 0,
          fromS: 0,
          toS: 2,
          keys: [{ t: 0, box }],
          motions,
          ...over,
        },
      ],
    },
  ];
  const why = (reference: ShotElements[], draft: ShotElements[]) =>
    diffElements(reference, draft, options).text.split("% shape at 50,50%: ")[1] ?? "";

  test("each motion ours lacks is named, in the reference's order", () => {
    const all = [
      motion("position"),
      // Too little growth to read as a line drawing on, which would hide the rotation.
      motion("size", { from: [200, 200], to: [250, 250] }),
      motion("rotation"),
      motion("opacity"),
    ];
    expect(why(shape(all), shape([]))).toBe(
      "moves in the reference, ours holds its place; scales in the reference, ours keeps its size; " +
        "rotates in the reference, ours doesn't; fades in the reference, ours doesn't",
    );
  });

  test("a line drawing on is not called rotating", () => {
    const drawn = [motion("size", { from: [50, 50], to: [300, 300] }), motion("rotation")];
    expect(why(shape(drawn), shape([]))).toBe("scales in the reference, ours keeps its size");
  });

  test("only the first motion that starts off time is noted, after appearing on time", () => {
    const at = (fromS: number) =>
      shape([motion("position", { fromS, toS: 1.5 }), motion("size", { fromS, toS: 1.5 })]);
    expect(why(at(0.2), at(0.6))).toBe("starts moving 12 frames late");
  });

  test("a different travel or scale is given in percent of the frame", () => {
    const reference = shape([motion("position"), motion("size")]);
    const draft = shape([
      motion("position", { to: [200, 500] }),
      motion("size", { to: [500, 500] }),
    ]);
    expect(why(reference, draft)).toBe(
      "travels 30% of the frame in the reference, ours 10%; " +
        "scales by 28% of the frame in the reference, ours 57%",
    );
  });

  test("only the first differing easing is noted, and rotation's never is", () => {
    const all = (easing: Motion["easing"]) =>
      shape((["rotation", "position", "size"] as const).map((c) => motion(c, { easing })));
    expect(why(all("linear"), all("bounce"))).toBe("easing: reference linear, ours bounce");
    const spin = (easing: Motion["easing"]) => shape([motion("rotation", { easing })]);
    expect(why(spin("linear"), spin("bounce"))).toBe("");
  });

  test("a shape that swells mid-track gets no easing or travel note", () => {
    const small = (to: [number, number], easing: Motion["easing"]) =>
      shape([motion("position", { to, easing }), motion("size", { from: [20, 20], to: [30, 30] })]);
    expect(why(small([400, 500], "linear"), small([200, 500], "bounce"))).toBe("");
  });

  describe("a shape partly covered on one side", () => {
    // Slides down by `travel` permille; `hidden` is how much of its 200 height is covered by the end.
    const sliding = (hidden: number, travel = 300, still = false) => {
      const end = 400 + travel;
      const last: Box = [400, end, 600, end + 200 - hidden];
      const to: [number, number] = [500, (last[1] + last[3]) / 2];
      return shape(still ? [] : [motion("position", { from: [500, 500], to })], {
        keys: [
          { t: 0, box },
          { t: 1, box: last },
        ],
      });
    };

    test("covering alone gives no note of any kind", () => {
      // Covering 160 of the height shifts the centre by 80, so 130 of travel reads as 50.
      expect(why(sliding(0, 130), sliding(160, 130))).toBe("");
      expect(why(sliding(160, 130), sliding(0, 130))).toBe("");
      // Held in place on both sides, covered in the reference: its centre moves, the shape doesn't.
      expect(why(sliding(160, 0), sliding(0, 0, true))).toBe("");
    });

    test("travel that covering can't explain is still noted", () => {
      expect(why(sliding(0, 300), sliding(160, 100))).toBe(
        "travels 30% of the frame in the reference, ours 2%",
      );
      expect(why(sliding(160, 300), sliding(0, 0, true))).toBe(
        "moves in the reference, ours holds its place",
      );
    });
  });

  test("a dot grid is compared by appear time only, and another grid just differs", () => {
    const grid = (count: number, fromS = 0) =>
      shape([motion("position")], { count, fromS, keys: [{ t: fromS, box }] });
    const text = (draft: ShotElements[]) => diffElements(grid(20), draft, options).text;
    expect(text(grid(20))).toBe("");
    expect(text(grid(20, 0.4))).toEndWith("grid of 20 dots at 50,50%: appears 12 frames late");
    expect(text(grid(40))).toEndWith(": differs, check frames");
  });
});

test("faint shapes on either side leave the notes alone and take no place", () => {
  const draft = track({ slides: false, cyanFrom: 8 });
  // Ten big sheets the other side lacks, listed ahead of the coloured shapes.
  const withFaint = (shots: ShotElements[]) =>
    shots.map((s) => ({
      ...s,
      elements: [
        ...Array.from({ length: 10 }, (_, i): Element => ({
          ...s.elements[0]!,
          faint: "darker",
          area: 900 - i,
          box: [100, 100 + 20 * i, 700, 400 + 20 * i],
        })),
        ...s.elements,
      ],
    }));
  const want = diffElements(reference, draft, options);
  expect(want.noted).toHaveLength(2);
  expect(diffElements(withFaint(reference), draft, options)).toEqual(want);
  expect(diffElements(reference, withFaint(draft), options)).toEqual(want);
  expect(diffElements(withFaint(reference), withFaint(draft), options)).toEqual(want);
});
