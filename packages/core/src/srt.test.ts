import { describe, expect, test } from "bun:test";
import { captionDisplay } from "./caption-style";
import { sliceItem } from "./command-split";
import { buildSrt, captionSrt, msToSrtTime } from "./srt";
import { framesToMicroseconds } from "./time";
import type { Sequence, TimelineItem, Track } from "./timeline";

describe("msToSrtTime", () => {
  test("formats zero, sub-second and hour-plus times", () => {
    expect(msToSrtTime(0)).toBe("00:00:00,000");
    expect(msToSrtTime(500)).toBe("00:00:00,500");
    expect(msToSrtTime(35_123)).toBe("00:00:35,123");
    expect(msToSrtTime(3_661_234)).toBe("01:01:01,234");
  });

  test("clamps negatives, NaN and Infinity to zero", () => {
    expect(msToSrtTime(-3)).toBe("00:00:00,000");
    expect(msToSrtTime(Number.NaN)).toBe("00:00:00,000");
    expect(msToSrtTime(Number.POSITIVE_INFINITY)).toBe("00:00:00,000");
  });
});

describe("buildSrt", () => {
  test("emits 1-indexed cues with HH:MM:SS,mmm timestamps", () => {
    const out = buildSrt([
      { startMs: 1000, endMs: 3500, text: "Hello world." },
      { startMs: 4000, endMs: 6000, text: "Second cue." },
    ]);
    expect(out).toBe(
      [
        "1",
        "00:00:01,000 --> 00:00:03,500",
        "Hello world.",
        "",
        "2",
        "00:00:04,000 --> 00:00:06,000",
        "Second cue.",
        "",
      ].join("\n"),
    );
  });

  test("preserves multi-line cue text and trims edges", () => {
    const out = buildSrt([{ startMs: 0, endMs: 1000, text: "  line one\nline two  " }]);
    expect(out).toContain("\nline one\nline two\n");
  });

  test("skips empty-text cues without breaking numbering", () => {
    const lines = buildSrt([
      { startMs: 0, endMs: 1000, text: "first" },
      { startMs: 1000, endMs: 2000, text: "   " },
      { startMs: 2000, endMs: 3000, text: "second" },
    ]).split("\n");
    expect([lines[0], lines[2], lines[4], lines[6]]).toEqual(["1", "first", "2", "second"]);
  });

  test("rejects zero-or-negative duration cues", () => {
    expect(() => buildSrt([{ startMs: 5000, endMs: 5000, text: "x" }])).toThrow(/end/);
    expect(() => buildSrt([{ startMs: 5000, endMs: 4000, text: "x" }])).toThrow(/end/);
  });

  test("returns an empty string for no usable cues", () => {
    expect(buildSrt([])).toBe("");
    expect(buildSrt([{ startMs: 0, endMs: 1000, text: "" }])).toBe("");
  });
});

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

// Test-local SRT reader: blocks of index, "a --> b", text lines.
function parseSrt(srt: string): { startMs: number; endMs: number; text: string }[] {
  const toMs = (s: string) => {
    const [h, m, rest] = s.split(":");
    const [sec, ms] = rest!.split(",");
    return ((Number(h) * 60 + Number(m)) * 60 + Number(sec)) * 1000 + Number(ms);
  };
  return srt
    .trim()
    .split("\n\n")
    .map((block) => {
      const [, times, ...text] = block.split("\n");
      const [a, b] = times!.split(" --> ");
      return { startMs: toMs(a!), endMs: toMs(b!), text: text.join("\n") };
    });
}

describe("captionSrt round trip", () => {
  const sequence = (numerator: number, denominator: number, tracks: Track[]): Sequence => ({
    id: id(10),
    name: "S",
    rate: { numerator, denominator },
    width: 1920,
    height: 1080,
    audioSampleRate: 48_000,
    tracks,
  });
  const caption = (n: number, a: number, b: number, text: string, rate: [number, number]) =>
    ({
      id: id(n),
      kind: "caption",
      range: {
        in: { value: a, rateNumerator: rate[0], rateDenominator: rate[1] },
        out: { value: b, rateNumerator: rate[0], rateDenominator: rate[1] },
      },
      text,
    }) as TimelineItem;

  for (const rate of [
    [30, 1],
    [30_000, 1001],
  ] as [number, number][]) {
    test(`cues match caption timings at ${rate[0]}/${rate[1]} fps`, () => {
      const spans: [number, number, string][] = [
        [0, 45, "First line."],
        [45, 91, "Second\nline."],
        [1799, 1801, "Past a minute."],
        [107_892, 107_950, "Hour mark."],
      ];
      const items = spans.map(([a, b, text], i) => caption(30 + i, a, b, text, rate));
      const shown: Track = { id: id(20), kind: "caption", items: items.slice(1).reverse() };
      const first: Track = { id: id(21), kind: "caption", items: items.slice(0, 1) };
      const hidden: Track = {
        id: id(22),
        kind: "caption",
        hidden: true,
        items: [caption(40, 10, 20, "Hidden.", rate)],
      };
      const seq = sequence(rate[0], rate[1], [shown, first, hidden]);
      const ms = (f: number) =>
        Math.round(framesToMicroseconds(f, seq.rate, "nearestTiesAwayFromZero") / 1000);
      expect(parseSrt(captionSrt(seq))).toEqual(
        spans.map(([a, b, text]) => ({ startMs: ms(a), endMs: ms(b), text })),
      );
    });
  }

  const worded = (text: string) =>
    ({
      ...caption(50, 0, 60, text, [30, 1]),
      words: [
        { text: "one", startFrame: 0, endFrame: 10 },
        { text: "two", startFrame: 10, endFrame: 20 },
        { text: "three", startFrame: 20, endFrame: 30 },
        { text: "four", startFrame: 30, endFrame: 40 },
      ],
    }) as TimelineItem;
  const cueTexts = (items: TimelineItem[]) =>
    parseSrt(captionSrt(sequence(30, 1, [{ id: id(20), kind: "caption", items }]))).map(
      (cue) => cue.text,
    );
  const drawn = (item: TimelineItem) =>
    item.kind === "caption" ? captionDisplay(item).words.join(" ") : "";

  test("each half of a split worded caption exports only its own words", () => {
    const item = worded("one two three four");
    const halves = [sliceItem(item, 0, 15), sliceItem(item, 15, 60)];
    halves[1]!.range = { in: { ...halves[1]!.range.in, value: 15 }, out: halves[1]!.range.out };
    expect(cueTexts(halves)).toEqual(["one two", "two three four"]);
    expect(cueTexts(halves)).toEqual(halves.map(drawn));
  });

  test("a worded caption whose text was changed exports the words it draws", () => {
    const item = worded("something else entirely");
    expect(cueTexts([item])).toEqual(["one two three four"]);
    expect(cueTexts([item])).toEqual([drawn(item)]);
    expect(cueTexts([worded("one two\nthree four")])).toEqual(["one two\nthree four"]);
  });

  test("a sequence without captions gives an empty file", () => {
    expect(captionSrt(sequence(30, 1, [{ id: id(20), kind: "caption", items: [] }]))).toBe("");
  });
});
