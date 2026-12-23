import { describe, expect, test } from "bun:test";
import { sliceItem } from "./command-split";
import type { TimelineItem } from "./timeline";

const rate = { rateNumerator: 30, rateDenominator: 1 };
const make = (fields: object) =>
  ({
    id: "00000000-0000-4000-8000-000000000001",
    range: { in: { value: 100, ...rate }, out: { value: 160, ...rate } },
    ...fields,
  }) as unknown as TimelineItem;

describe("sliceItem", () => {
  test("moves the range without touching the original", () => {
    const item = make({ kind: "caption", text: "Hi" });
    const before = structuredClone(item);
    expect(sliceItem(item, 10, 40)).toEqual({
      ...before,
      range: { in: { value: 110, ...rate }, out: { value: 140, ...rate } },
    });
    expect(item).toEqual(before);
  });

  test("shifts drift back by the cut frames", () => {
    const item = make({ kind: "caption", text: "Hi", drift: { startFrame: 5, endFrame: 50 } });
    expect(sliceItem(item, 20, 60)).toMatchObject({ drift: { startFrame: -15, endFrame: 30 } });
  });

  test("keeps the text of a caption with an empty word list", () => {
    const item = make({ kind: "caption", text: "Hi", words: [] });
    expect(sliceItem(item, 10, 40)).toMatchObject({ text: "Hi", words: [] });
  });

  test("clips words to the piece and drops them where nothing is spoken", () => {
    const item = make({
      kind: "caption",
      text: "one two",
      words: [
        { text: "one", startFrame: 0, endFrame: 20 },
        { text: "two", startFrame: 20, endFrame: 30 },
      ],
    });
    expect(sliceItem(item, 10, 25)).toMatchObject({
      text: "one two",
      words: [
        { text: "one", startFrame: 0, endFrame: 10 },
        { text: "two", startFrame: 10, endFrame: 15 },
      ],
    });
    const silent = sliceItem(item, 30, 60);
    expect(silent).toMatchObject({ text: "one two" });
    expect("words" in silent).toBe(false);
  });

  test("keeps each audio fade only at the end it belongs to, clamped to the piece", () => {
    const item = make({
      kind: "audio",
      source: { kind: "asset", assetId: "a" },
      sourceIn: { value: 0, ...rate },
      fades: { inFrames: 30, outFrames: 30 },
    });
    expect(sliceItem(item, 0, 20)).toMatchObject({ fades: { inFrames: 20, outFrames: 0 } });
    expect(sliceItem(item, 50, 60)).toMatchObject({ fades: { inFrames: 0, outFrames: 10 } });
    expect("fades" in sliceItem(item, 20, 40)).toBe(false);
  });
});
