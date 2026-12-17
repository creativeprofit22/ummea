import { describe, expect, test } from "bun:test";
import { captionDisplay } from "./caption-style";
import { sliceItem } from "./command-split";
import { captionSrt } from "./srt";
import type { Sequence, TimelineItem, Track } from "./timeline";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

const cueTexts = (srt: string) =>
  srt
    .trim()
    .split("\n\n")
    .map((block) => block.split("\n").slice(2).join("\n"));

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

  const spans: [number, number, string][] = [
    [0, 45, "First line."],
    [45, 91, "Second\nline."],
    [1799, 1801, "Past a minute."],
    [107_892, 107_950, "Hour mark."],
  ];
  // Expected times worked out by hand: ms = frames * denominator * 1000 / numerator, rounded.
  const expected: Record<string, string[]> = {
    "30/1": [
      "00:00:00,000 --> 00:00:01,500",
      "00:00:01,500 --> 00:00:03,033",
      "00:00:59,967 --> 00:01:00,033",
      "00:59:56,400 --> 00:59:58,333",
    ],
    "30000/1001": [
      "00:00:00,000 --> 00:00:01,502",
      "00:00:01,502 --> 00:00:03,036",
      "00:01:00,027 --> 00:01:00,093",
      "00:59:59,996 --> 01:00:01,932",
    ],
  };
  for (const rate of [
    [30, 1],
    [30_000, 1001],
  ] as [number, number][]) {
    test(`cues match caption timings at ${rate[0]}/${rate[1]} fps`, () => {
      const items = spans.map(([a, b, text], i) => caption(30 + i, a, b, text, rate));
      const shown: Track = { id: id(20), kind: "caption", items: items.slice(1).reverse() };
      const first: Track = { id: id(21), kind: "caption", items: items.slice(0, 1) };
      const hidden: Track = {
        id: id(22),
        kind: "caption",
        hidden: true,
        items: [caption(40, 10, 20, "Hidden.", rate)],
      };
      const times = expected[`${rate[0]}/${rate[1]}`]!;
      expect(captionSrt(sequence(rate[0], rate[1], [shown, first, hidden]))).toBe(
        spans.flatMap(([, , text], i) => [String(i + 1), times[i]!, text, ""]).join("\n"),
      );
    });
  }

  test("a whitespace-only caption is skipped and numbering stays intact", () => {
    const items = [
      caption(30, 0, 30, "first", [30, 1]),
      caption(31, 30, 60, "   ", [30, 1]),
      caption(32, 60, 90, "second", [30, 1]),
    ];
    const lines = captionSrt(sequence(30, 1, [{ id: id(20), kind: "caption", items }])).split("\n");
    expect(lines).toEqual([
      "1",
      "00:00:00,000 --> 00:00:01,000",
      "first",
      "",
      "2",
      "00:00:02,000 --> 00:00:03,000",
      "second",
      "",
    ]);
  });

  test("same-start captions keep track order", () => {
    const a: Track = { id: id(20), kind: "caption", items: [caption(30, 0, 30, "A", [30, 1])] };
    const b: Track = { id: id(21), kind: "caption", items: [caption(31, 0, 15, "B", [30, 1])] };
    expect(cueTexts(captionSrt(sequence(30, 1, [a, b])))).toEqual(["A", "B"]);
    expect(cueTexts(captionSrt(sequence(30, 1, [b, a])))).toEqual(["B", "A"]);
  });

  test("a one-frame caption above 1000 fps still exports a 1 ms cue", () => {
    const items = [caption(30, 0, 1, "Blink.", [3000, 1])];
    expect(captionSrt(sequence(3000, 1, [{ id: id(20), kind: "caption", items }]))).toBe(
      "1\n00:00:00,000 --> 00:00:00,001\nBlink.\n",
    );
  });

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
  const itemTexts = (items: TimelineItem[]) =>
    cueTexts(captionSrt(sequence(30, 1, [{ id: id(20), kind: "caption", items }])));
  const drawn = (item: TimelineItem) =>
    item.kind === "caption" ? captionDisplay(item).words.join(" ") : "";

  test("each half of a split worded caption exports only its own words", () => {
    const item = worded("one two three four");
    const halves = [sliceItem(item, 0, 15), sliceItem(item, 15, 60)];
    halves[1]!.range = { in: { ...halves[1]!.range.in, value: 15 }, out: halves[1]!.range.out };
    expect(itemTexts(halves)).toEqual(["one two", "two three four"]);
    expect(itemTexts(halves)).toEqual(halves.map(drawn));
  });

  test("a worded caption whose text was changed exports the words it draws", () => {
    const item = worded("something else entirely");
    expect(itemTexts([item])).toEqual(["one two three four"]);
    expect(itemTexts([item])).toEqual([drawn(item)]);
    expect(itemTexts([worded("one two\nthree four")])).toEqual(["one two\nthree four"]);
  });

  test("a sequence without captions gives an empty file", () => {
    expect(captionSrt(sequence(30, 1, [{ id: id(20), kind: "caption", items: [] }]))).toBe("");
  });
});
