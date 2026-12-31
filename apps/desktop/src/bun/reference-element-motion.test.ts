import { describe, expect, test } from "bun:test";
import { createElementBuilder } from "./reference-element-motion";
import type { Sample } from "./reference-tracks";

// A 1000 px square frame, so pixels and permille are the same number.
const options: Parameters<typeof createElementBuilder>[0] = {
  width: 1000,
  height: 1000,
  rate: 10,
  colours: [
    { hex: "#ff0000", lab: [50, 60, 40], role: "accent" },
    { hex: "#00ff00", lab: [80, -60, 50] },
  ],
};
const build = createElementBuilder(options);

const samples = (count: number, at: (f: number) => Partial<Sample> = () => ({})): Sample[] =>
  Array.from({ length: count }, (_, f) => ({
    f,
    area: 10_000,
    cx: 150,
    cy: 150,
    box: [100, 100, 200, 200],
    opacity: 1,
    ...at(f),
  }));

describe("createElementBuilder", () => {
  test("a still shape has only its first and last key and no optional fields", () => {
    expect(build({ colour: 1, shot: 0, samples: samples(5) })).toEqual({
      colour: "#00ff00",
      box: [100, 100, 200, 200],
      centroid: [150, 150],
      area: 10,
      atS: 0,
      fromS: 0,
      toS: 0.4,
      keys: [
        { t: 0, box: [100, 100, 200, 200] },
        { t: 0.4, box: [100, 100, 200, 200] },
      ],
    });
  });

  test("a move between holds is keyed at its start, middle and end", () => {
    const xs = [100, 100, 100, 200, 300, 400, 400, 400, 400, 400];
    const moving = samples(xs.length, (f) => ({ box: [xs[f]!, 100, xs[f]! + 100, 200] }));
    const out = build({ colour: 0, shot: 0, samples: moving });
    expect(out.role).toBe("accent");
    expect(out.keys.map((k) => [k.t, k.box[0]])).toEqual([
      [0, 100],
      [0.2, 100],
      [0.3, 200],
      [0.5, 400],
      [0.9, 400],
    ]);
    expect(out.motions).toEqual([
      {
        channel: "position",
        fromS: 0.2,
        toS: 0.5,
        from: [150, 150],
        to: [450, 150],
        easing: "linear",
      },
    ]);
    expect(out.easing).toBe("linear");
  });

  test("a close reading adds keys where the path bends, up to 12", () => {
    const close = createElementBuilder({ ...options, close: true });
    const along = (xs: number[]) => {
      const moving = samples(xs.length, (f) => ({ box: [xs[f]!, 100, xs[f]! + 100, 200] }));
      return [build, close].map((b) =>
        b({ colour: 0, shot: 0, samples: moving }).keys.map((k) => k.box[0]),
      );
    };
    // Out, back and out again: both turns are keyed, straight stretches are not.
    const [few, more] = along([0, 0, 100, 200, 300, 200, 100, 200, 300, 400, 400]);
    expect(few).not.toContain(300);
    expect(more).toEqual([0, 0, 300, 200, 100, 400, 400]);
    const [, zigzag] = along(Array.from({ length: 40 }, (_, f) => (f % 2) * 100));
    expect(zigzag).toHaveLength(12);
  });

  test("only a close reading lists the separate moves", () => {
    const xs = [100, 100, 200, 300, 400, 500, 400, 300, 200, 200, 200, 200];
    const moving = samples(xs.length, (f) => ({ box: [xs[f]!, 100, xs[f]! + 100, 200] }));
    const close = createElementBuilder({ ...options, close: true });
    const [far, near] = [build, close].map((b) => b({ colour: 0, shot: 0, samples: moving }));
    expect(far).not.toHaveProperty("moves");
    expect(near!.moves).toMatchObject([
      { of: "position", fromS: 0.1, toS: 0.5, by: [400, 0], easing: "linear", misfit: 0 },
      { of: "position", fromS: 0.5, toS: 0.8, by: [-300, 0], easing: "linear", misfit: 0 },
    ]);
    // A turning shape's box grows and shrinks by itself, so its size is left out.
    const turning = samples(10, (f) => ({
      box: [100, 100, 200 + f * 10, 200],
      mark: [f * 20, 10],
    }));
    expect(close({ colour: 0, shot: 0, samples: turning }).moves?.map((m) => m.of)).toEqual([
      "position",
    ]);
  });

  test("a faint shape takes its band's colour at its largest frame, not a swatch", () => {
    const band = samples(4, (f) => ({ area: f === 2 ? 20_000 : 10_000, hex: `#00000${f}` }));
    const out = build({ colour: 0, shot: 0, samples: band }, "darker");
    expect(out).toMatchObject({ colour: "#000002", faint: "darker", atS: 0.2, area: 20 });
    expect(out.role).toBeUndefined();
  });

  test("rotation is read at the marked frame nearest the largest, the earlier on a tie", () => {
    const turning = samples(10, (f) => ({
      area: f === 2 ? 20_000 : 10_000,
      ...(f !== 2 && { mark: [f * 20, 10] }),
    }));
    const out = build({ colour: 1, shot: 0, samples: turning });
    expect(out.rotation).toBe(20);
    expect(out.motions).toMatchObject([{ channel: "rotation", from: 0, to: 180 }]);
    expect(out.easing).toBeUndefined();
  });

  test("opacity is a share of the strongest frame and count is the most seen at once", () => {
    const fading = samples(4, (f) => ({
      opacity: [0.25, 0.25, 0.5, 0.5][f]!,
      count: [3, 7, 5, 5][f]!,
    }));
    const out = build({ colour: 1, shot: 0, samples: fading });
    expect(out.count).toBe(7);
    expect(out.motions).toMatchObject([{ channel: "opacity", from: 0.5, to: 1 }]);
    const unseen = build({ colour: 1, shot: 0, samples: samples(4, () => ({ opacity: 0 })) });
    expect(unseen.motions).toBeUndefined();
  });
});
