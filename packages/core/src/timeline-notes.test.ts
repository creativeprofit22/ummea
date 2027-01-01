import { describe, expect, test } from "bun:test";
import type { ShapeLayer } from "./draw-shape";
import type { FormEnd } from "./form-ends";
import { IDENTITY_TRANSFORM } from "./keyframes";
import type { Pt } from "./shape-morph";
import type { GraphicsItem, Keyframe, Sequence, Transform, TransformProperty } from "./timeline";
import { timelineNotes } from "./timeline-notes";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });

// In a 1000 px square frame permille are pixels. 24 points on a 400 px circle: pieces of 104.4 px
// turning 0.2618 radians, so 104.4 x 0.2618 / 8 = 3.4 px off the curve, and in step with the radius.
const ring = (sides: number, radius = 400): [number, number][] =>
  Array.from({ length: sides }, (_, i) => {
    const a = (i * 2 * Math.PI) / sides;
    return [500 + radius * Math.cos(a), 500 + radius * Math.sin(a)];
  });
const shape = (
  points = ring(24),
  extra: Partial<Omit<ShapeLayer, "kind" | "geometry">> = {},
): ShapeLayer => ({
  kind: "shape",
  geometry: { type: "polygon", points },
  stroke: "#ffffff",
  strokeWidthPermille: 2,
  ...extra,
});
const item = (
  n: number,
  layers: ShapeLayer[],
  extra: Partial<GraphicsItem> = {},
  transform: Partial<Transform> = {},
): GraphicsItem => ({
  id: id(n),
  kind: "graphics",
  range: { in: t(0), out: t(10) },
  transform: { ...IDENTITY_TRANSFORM, ...transform },
  layers,
  ...extra,
});
const graphics = (n: number, items: GraphicsItem[], hidden = false) => ({
  id: id(n),
  kind: "graphics" as const,
  items,
  hidden,
});
const sequence = (...tracks: Sequence["tracks"]): Sequence => ({
  id: id(900),
  name: "Main",
  rate: { numerator: 30, denominator: 1 },
  width: 1_000,
  height: 1_000,
  audioSampleRate: 48_000,
  tracks,
});
const notesOf = (...items: GraphicsItem[]) => timelineNotes(sequence(graphics(800, items)));
const note = (n: number, frames: string, px: string) =>
  `Frames ${frames}: the outline of item ${id(n)} shows corners, up to ${px} px off a smooth curve. Fine if meant.`;

describe("timelineNotes: corners", () => {
  test("a coarse curve gives a note with its item, frames and size", () => {
    expect(notesOf(item(1, [shape()]))).toEqual([note(1, "0-8", "3.4")]);
  });

  test("a smooth curve, a real polygon and a hidden track give none", () => {
    expect(notesOf(item(1, [shape(ring(24), { smooth: true })]))).toEqual([]);
    expect(notesOf(item(1, [shape(ring(6))]))).toEqual([]);
    expect(timelineNotes(sequence(graphics(800, [item(1, [shape()])], true)))).toEqual([]);
  });

  test("a square morphed into a coarse curve gives a note", () => {
    const layer = shape(ring(4), { morphTo: { type: "polygon", points: ring(24) } });
    expect(notesOf(item(1, [layer]))).toEqual([]);
    expect(notesOf(item(1, [layer], {}, { morphPermille: 1_000 }))).toEqual([
      note(1, "0-8", "3.4"),
    ]);
  });

  test("layers of one item over the same frames give one note, with the larger size", () => {
    expect(notesOf(item(1, [shape(ring(24, 200)), shape()]))).toEqual([note(1, "0-8", "3.4")]);
  });

  test("items over the same frames share a note, largest first", () => {
    const [small, large] = [item(1, [shape(ring(24, 200))]), item(2, [shape()])];
    expect(notesOf(small, large)).toEqual([
      `Frames 0-8: the outlines of items ${id(2)}, ${id(1)} show corners, up to 3.4 px off a smooth curve. Fine if meant.`,
    ]);
  });

  test("a shared note names four items, then counts the rest", () => {
    const items = [1, 2, 3, 4, 5, 6].map((n) => item(n, [shape()]));
    expect(notesOf(...items)).toEqual([
      `Frames 0-8: the outlines of items ${id(1)}, ${id(2)}, ${id(3)}, ${id(4)} and 2 more show corners, up to 3.4 px off a smooth curve. Fine if meant.`,
    ]);
  });

  test("twelve notes at most, largest first, then the frames of the rest", () => {
    // Item n is on screen from frame 20n; the later, the larger.
    const items = Array.from({ length: 14 }, (_, n) =>
      item(n, [shape(ring(24, 100 + 20 * n))], { range: { in: t(20 * n), out: t(20 * n + 10) } }),
    );
    const notes = notesOf(...items);
    expect(notes).toHaveLength(13);
    expect(notes[0]).toBe(note(13, "260-268", "3.1"));
    expect(notes[11]).toBe(note(2, "40-48", "1.2"));
    expect(notes[12]).toBe("Also at frames 20-28, 0-8.");
  });

  test("a range checks only its own frames", () => {
    const s = sequence(graphics(800, [item(1, [shape()], { range: { in: t(20), out: t(60) } })]));
    expect(timelineNotes(s, { inFrame: 30, outFrame: 41 })).toEqual([note(1, "30-40", "3.4")]);
    expect(timelineNotes(s, { inFrame: 0, outFrame: 20 })).toEqual([]);
  });

  test("a faint, off-frame or 3D-turned item gives none", () => {
    for (const transform of [
      { opacityPermille: 199 },
      { positionXPermille: 1_000 },
      { rotationYMilliDegrees: 30_000 },
    ])
      expect(notesOf(item(1, [shape()], {}, transform))).toEqual([]);
  });

  test("a follower is measured at the size its hidden leader gives it", () => {
    const leader = item(1, [], {}, { scaleXPermille: 500, scaleYPermille: 500 });
    const follower = item(2, [shape()], { follow: { itemId: id(1) } });
    const s = sequence(graphics(800, [leader], true), graphics(801, [follower]));
    expect(timelineNotes(s)).toEqual([note(2, "0-8", "1.7")]);
  });

  test("an item under the camera counts as 3D, still or moving, but not without one", () => {
    const deep = item(1, [shape()], { depthPermille: 0 });
    const s = sequence(graphics(800, [deep]));
    expect(timelineNotes(s)).toEqual([note(1, "0-8", "3.4")]);
    const keyframes = [0, 9].map((frame) => ({
      property: "xPermille" as const,
      frame,
      value: frame,
    }));
    for (const camera of [{}, { keyframes }]) {
      expect(timelineNotes({ ...s, camera })).toEqual([]);
      const fixed = sequence(graphics(800, [item(1, [shape()])]));
      expect(timelineNotes({ ...fixed, camera })).toEqual([note(1, "0-8", "3.4")]);
    }
  });

  test("a follower on a turned leader's plane counts as 3D, an upright one does not", () => {
    const leader = item(1, [], {}, { rotationYMilliDegrees: 30_000 });
    const rider = (upright?: boolean) =>
      item(2, [shape()], { follow: { itemId: id(1), ...(upright ? { upright } : {}) } });
    expect(notesOf(leader, rider())).toEqual([]);
    expect(notesOf(leader, rider(true))).toEqual([note(2, "0-8", "3.4")]);
  });
});

const keys = (property: TransformProperty, ...at: [frame: number, value: number][]): Keyframe[] =>
  at.map(([frame, value]) => ({ frame, property, value, easing: "linear" }));
const scaled = (...at: [frame: number, value: number][]) => [
  ...keys("scaleXPermille", ...at),
  ...keys("scaleYPermille", ...at),
];
const onScreen = { range: { in: t(0), out: t(31) } };
const lateMask = {
  mask: { type: "ellipse" as const, centre: [500, 500] as Pt, rx: 450, ry: 450 },
  keyframes: keys("maskScalePermille", [0, 0], [12, 0], [20, 1_000]),
};

describe("timelineNotes: items on a drum", () => {
  const drum = (extra: Partial<GraphicsItem> = {}) => item(1, [], { bendPermille: 900, ...extra });
  const on = (upright = false) => ({ follow: { itemId: id(1), ...(upright && { upright }) } });

  test("its own bend, a follower, that one's follower and copies give none", () => {
    const own = { bendPermille: 900 };
    expect(notesOf(item(1, [shape()], own))).toEqual([]);
    expect(notesOf(item(1, [shape()], { ...own, repeat: { count: 2, step: [50, 0] } }))).toEqual(
      [],
    );
    expect(notesOf(drum(), item(2, [shape()], on()))).toEqual([]);
    const rider = item(2, [], on());
    expect(notesOf(drum(), rider, item(3, [shape()], { follow: { itemId: id(2) } }))).toEqual([]);
  });

  test("an upright follower is flat on screen, so it still gives a note", () => {
    expect(notesOf(drum(), item(2, [shape()], on(true)))).toEqual([note(2, "0-8", "3.4")]);
  });

  test("a part on a drum is not measured against its growing host, and off it still is", () => {
    const disc: ShapeLayer = {
      ...shape(),
      geometry: { type: "ellipse", centre: [500, 500], rx: 200, ry: 200 },
      fill: "#ffffff",
    };
    const grows = (["scaleXPermille", "scaleYPermille"] as const).flatMap(
      (property): Keyframe[] => [
        { property, frame: 0, value: 100, easing: "linear" },
        { property, frame: 6, value: 1_000 },
      ],
    );
    const notes = (bend: Partial<GraphicsItem>) =>
      notesOf(
        item(1, [disc], { keyframes: grows, ...bend }),
        item(2, [shape(ring(4, 150), { smooth: true })], bend),
      );
    expect(notes({})).toHaveLength(1);
    expect(notes({ bendPermille: 900 })).toEqual([]);
  });
});

describe("timelineNotes: corners not on screen", () => {
  test("an undrawn or fully masked coarse curve gives none until it shows", () => {
    expect(notesOf(item(1, [shape()], {}, { drawPermille: 0 }))).toEqual([]);
    const late = keys("drawPermille", [0, 0], [12, 0], [20, 1_000]);
    for (const hidden of [{ keyframes: late }, lateMask])
      expect(notesOf(item(1, [shape()], { ...onScreen, ...hidden }))).toEqual([
        note(1, "14-30", "3.4"),
      ]);
  });

  test("a line's part slid off its ends gives none; a closed outline has no ends", () => {
    const part = { drawPermille: 200, drawStartPermille: 1_000 };
    const open: ShapeLayer = { ...shape(), geometry: { type: "line", points: ring(24) } };
    expect(notesOf(item(1, [open], {}, { ...part, drawStartPermille: 500 }))).toHaveLength(1);
    expect(notesOf(item(1, [open], {}, part))).toEqual([]);
    expect(notesOf(item(1, [shape(ring(24))], {}, part))).toHaveLength(1);
  });

  test("a filled curve at draw 0 still gives a note", () => {
    const layer = shape(ring(24), { fill: "#ffffff" });
    expect(notesOf(item(1, [layer], {}, { drawPermille: 0 }))).toEqual([note(1, "0-8", "3.4")]);
  });

  test("a staggered layer counts only once its own stroke starts", () => {
    // Fully staggered, the second of two strokes starts at draw 500.
    const layers = [shape(ring(24, 200)), shape()];
    const drawn = (drawPermille: number) =>
      notesOf(item(1, layers, { drawStaggerPermille: 1_000 }, { drawPermille }));
    expect(drawn(400)).toEqual([note(1, "0-8", "1.7")]);
    expect(drawn(600)).toEqual([note(1, "0-8", "3.4")]);
  });
});

describe("timelineNotes: a part outside its changing host", () => {
  // A 200 px disc growing from a tenth of its size: its radius is 20 + 18 x frame until frame 10.
  const disc: ShapeLayer = {
    ...shape(),
    geometry: { type: "ellipse", centre: [500, 500], rx: 200, ry: 200 },
    fill: "#ffffff",
  };
  const growing = { ...onScreen, keyframes: scaled([0, 100], [10, 1_000]) };
  // Drawn from the disc's centre outwards, so it shares the centre by an end point.
  const hand = (length: number, extra: Partial<GraphicsItem> = {}) => {
    const line = { type: "line" as const, points: [[500, 500] as Pt, [500 + length, 500] as Pt] };
    return item(2, [{ ...shape(), geometry: line }], { ...onScreen, ...extra });
  };
  // 100 px from the centre each way, so only a follow ties it.
  const corner = (extra: Partial<GraphicsItem> = {}) => {
    const square = [80, 120].flatMap((x): Pt[] => [
      [500 + x, x === 80 ? 580 : 620],
      [500 + x, x === 80 ? 620 : 580],
    ]);
    return item(2, [shape(square)], { ...onScreen, ...extra });
  };
  const over = (host: GraphicsItem, ...parts: GraphicsItem[]) =>
    sequence(graphics(800, [host]), graphics(801, parts));
  const hostNote = (frames: string, fits = "afterwards") =>
    `Frames ${frames}: item ${id(2)} reaches outside item ${id(1)} while that one changes size; it fits ${fits}. Fine if meant.`;

  test("a part that follows a growing host gives a note", () => {
    const follower = corner({ follow: { itemId: id(1), upright: true } });
    expect(timelineNotes(over(item(1, [disc], growing), follower))).toEqual([hostNote("0-7")]);
  });

  test("a part that only shares its centre gives a note", () => {
    expect(timelineNotes(over(item(1, [disc], growing), hand(150)))).toEqual([hostNote("0-6")]);
  });

  test("a part still outside once the host stops gives none", () => {
    expect(timelineNotes(over(item(1, [disc], growing), hand(250)))).toEqual([]);
  });

  test("a host of fixed size gives none, though the part grows out of it and back", () => {
    const host = item(1, [disc], {
      ...onScreen,
      keyframes: keys("opacityPermille", [0, 500], [10, 1_000]),
    });
    const part = hand(150, { keyframes: scaled([0, 1_000], [5, 3_000], [10, 1_000]) });
    expect(timelineNotes(over(host, part))).toEqual([]);
  });

  test("two overlapping items with no tie give none", () => {
    expect(timelineNotes(over(item(1, [disc], growing), corner()))).toEqual([]);
  });

  test("a faint or 3D-turned part gives none", () => {
    for (const transform of [{ opacityPermille: 199 }, { rotationYMilliDegrees: 30_000 }]) {
      const part = hand(150, { transform: { ...IDENTITY_TRANSFORM, ...transform } });
      expect(timelineNotes(over(item(1, [disc], growing), part))).toEqual([]);
    }
  });

  const undrawn = { keyframes: keys("drawPermille", [0, 0], [12, 0], [20, 1_000]) };

  test("an undrawn or fully masked part gives none", () => {
    for (const hidden of [undrawn, lateMask])
      expect(timelineNotes(over(item(1, [disc], growing), hand(150, hidden)))).toEqual([]);
  });

  test("a filled part at draw 0, or one under an inverted mask at 0, still gives a note", () => {
    const square = corner({ ...undrawn, follow: { itemId: id(1), upright: true } });
    const filled = { ...square, layers: [{ ...square.layers[0]!, fill: "#ffffff" } as ShapeLayer] };
    expect(timelineNotes(over(item(1, [disc], growing), filled))).toEqual([hostNote("0-7")]);
    const inverted = hand(150, { ...lateMask, maskInvert: true });
    expect(timelineNotes(over(item(1, [disc], growing), inverted))).toEqual([hostNote("0-6")]);
  });

  test("text waiting to rise gives none; once rising, or with another move at 0, it gives a note", () => {
    // Its corners are 158 px from the disc's centre: outside by over a tenth up to frame 6.
    const text = (move: "rise" | "scatter", waiting: number): GraphicsItem => ({
      ...item(2, [], onScreen),
      keyframes: keys("lettersPermille", [0, waiting], [12, waiting], [20, 1_000]),
      layers: [
        {
          kind: "text",
          box: { xPermille: 350, yPermille: 450, widthPermille: 300, heightPermille: 100 },
          text: "Hello",
          color: "#ffffff",
          fontSizePermille: 80,
          letters: { move },
        },
      ],
    });
    const host = item(1, [disc], growing);
    expect(timelineNotes(over(host, text("rise", 0)))).toEqual([]);
    expect(timelineNotes(over(host, text("rise", 1)))).toEqual([hostNote("0-6")]);
    expect(timelineNotes(over(host, text("scatter", 0)))).toEqual([hostNote("0-6")]);
  });

  test("a form at rest on a loose end gives none; in flight, or on a real end, it gives a note", () => {
    // The same box as the text above, so it is outside up to frame 6.
    const box = { xPermille: 350, yPermille: 450, widthPermille: 300, heightPermille: 100 };
    const loose: FormEnd = { kind: "area", box };
    const real: FormEnd = { kind: "rect", box, color: "#ffffff" };
    const form = (from: FormEnd, to: FormEnd, formed: number): GraphicsItem => ({
      ...item(2, [], onScreen),
      keyframes: keys("formPermille", [0, formed], [12, formed]),
      layers: [{ kind: "particles", shape: "form", seed: 1, count: 60, from, to }],
    });
    const notes = (part: GraphicsItem) => timelineNotes(over(item(1, [disc], growing), part));
    expect(notes(form(loose, real, 0))).toEqual([]);
    expect(notes(form(loose, real, 1))).toEqual([hostNote("0-6")]);
    expect(notes(form(real, loose, 0))).toEqual([hostNote("0-6")]);
    expect(notes(form(real, loose, 999))).toEqual([hostNote("0-6")]);
    expect(notes(form(real, loose, 1_000))).toEqual([]);
    // A near copy shows only what flies.
    const points: [number, number, number][] = [
      [350, 450, 900],
      [650, 550, 900],
    ];
    const near = (formed: number) => {
      const part = form(real, real, formed);
      return notes({
        ...part,
        layers: part.layers.map((l) => ({ ...l, path: { points }, show: "near" }) as typeof l),
      });
    };
    expect([0, 1_000].map(near)).toEqual([[], []]);
    expect(near(500)).toEqual([hostNote("0-6")]);
  });

  test("only the layers that draw count towards a part's reach", () => {
    // Both are centred on the disc, so the whole part is tied to it.
    const line = { type: "line" as const, points: [[350, 500] as Pt, [650, 500] as Pt] };
    const dot = { ...disc, geometry: { ...disc.geometry, rx: 60, ry: 60 } } as ShapeLayer;
    const part = (extra: Partial<GraphicsItem>) =>
      item(2, [{ ...shape(), geometry: line }, dot], { ...onScreen, ...extra });
    const host = item(1, [disc], growing);
    expect(timelineNotes(over(host, part({})))).toEqual([hostNote("0-6")]);
    // The 60 px dot clears the disc, 20 + 18 x frame, by over a tenth at frames 0 and 1 only.
    expect(timelineNotes(over(host, part(undrawn)))).toEqual([hostNote("0-1")]);
  });

  test("a range over only the growth still knows the part fits later", () => {
    const s = over(item(1, [disc], growing), hand(150));
    expect(timelineNotes(s, { inFrame: 2, outFrame: 5 })).toEqual([hostNote("2-4")]);
    expect(timelineNotes(s, { inFrame: 12, outFrame: 31 })).toEqual([]);
  });

  test("a host that shrinks away at the end says the part fits before", () => {
    const host = item(1, [disc], { ...onScreen, keyframes: scaled([20, 1_000], [30, 100]) });
    expect(timelineNotes(over(host, hand(150)))).toEqual([hostNote("24-30", "before")]);
  });

  test("a host too small, too large, hidden, repeated or turned in 3D gives none", () => {
    const sized = (r: number) =>
      ({ ...disc, geometry: { ...disc.geometry, rx: r, ry: r } }) as ShapeLayer;
    expect(timelineNotes(over(item(1, [sized(29)], growing), hand(22)))).toEqual([]);
    expect(timelineNotes(over(item(1, [sized(31)], growing), hand(22)))).toEqual([hostNote("0-6")]);
    expect(timelineNotes(over(item(1, [sized(480)], growing), hand(360)))).toEqual([]);
    const host = item(1, [disc], growing);
    const hidden = sequence(graphics(800, [host], true), graphics(801, [hand(150)]));
    expect(timelineNotes(hidden)).toEqual([]);
    expect(timelineNotes(over({ ...host, repeat: { count: 2 } }, hand(150)))).toEqual([]);
    const turnedHost = item(1, [disc], growing, { rotationYMilliDegrees: 30_000 });
    expect(timelineNotes(over(turnedHost, hand(150)))).toEqual([]);
  });

  test("a faint host gives none", () => {
    const host = item(1, [disc], growing, { opacityPermille: 199 });
    expect(timelineNotes(over(host, hand(150)))).toEqual([]);
  });

  test("a part on a lower track, or never over a still host, gives none", () => {
    const host = item(1, [disc], growing);
    const under = sequence(graphics(800, [hand(150)]), graphics(801, [host]));
    expect(timelineNotes(under)).toEqual([]);
    for (const out of [3, 8])
      expect(timelineNotes(over(host, hand(150, { range: { in: t(0), out: t(out) } })))).toEqual(
        [],
      );
  });

  test("a rectangle host is measured by its sides, not a circle", () => {
    const box = { xPermille: 300, yPermille: 300, widthPermille: 400, heightPermille: 400 };
    const host: GraphicsItem = {
      ...item(1, [], growing),
      layers: [{ kind: "rect", box, color: "#ffffff" }],
    };
    // The far corner is 120 px across and down: within a tenth of the square's side, 20 + 18 x frame, from frame 5.
    const follower = corner({ follow: { itemId: id(1), upright: true } });
    expect(timelineNotes(over(host, follower))).toEqual([hostNote("0-4")]);
  });

  test("host notes come first and share the limit with corner notes", () => {
    const curves = Array.from({ length: 13 }, (_, n) =>
      item(10 + n, [shape(ring(24, 100 + 20 * n))], {
        range: { in: t(100 + 20 * n), out: t(110 + 20 * n) },
      }),
    );
    const notes = timelineNotes(over(item(1, [disc], growing), hand(150), ...curves));
    expect(notes).toHaveLength(13);
    expect(notes[0]).toBe(hostNote("0-6"));
    expect(notes[1]).toBe(note(22, "340-348", "2.9"));
    expect(notes[12]).toBe("Also at frames 120-128, 100-108.");
  });
});
