import { describe, expect, test } from "bun:test";
import {
  activeCaptionWord,
  captionStateKey,
  captionWordStates,
  DEFAULT_CAPTION_LOOK,
} from "./caption-style";

// "We built this fast": fast is a lifted keyword.
const words = [
  { startFrame: 0, endFrame: 8 },
  { startFrame: 10, endFrame: 18 },
  { startFrame: 20, endFrame: 26 },
  { startFrame: 40, endFrame: 50, lift: true as const },
];
const look = DEFAULT_CAPTION_LOOK;

describe("caption word state", () => {
  test("the highlighted word at a frame is the last one started", () => {
    expect(activeCaptionWord(words, -1, 8)).toBe(-1);
    expect(activeCaptionWord(words, 0, 8)).toBe(0);
    expect(activeCaptionWord(words, 9.5, 8)).toBe(0);
    expect(activeCaptionWord(words, 10, 8)).toBe(1);
    expect(activeCaptionWord(words, 21, 8)).toBe(2);
    expect(activeCaptionWord(words, 45, 8)).toBe(3);
  });

  test("the active word holds past its end, then nothing is active until the next word", () => {
    expect(activeCaptionWord(words, 33, 8)).toBe(2);
    expect(activeCaptionWord(words, 34, 8)).toBe(-1);
    expect(activeCaptionWord(words, 39, 8)).toBe(-1);
    expect(activeCaptionWord(words, 27, 0)).toBe(-1);
  });

  test("spoken, upcoming and eased entrance per word", () => {
    const s = captionWordStates(words, 12, look);
    expect(s.map((w) => w.spoken)).toEqual([true, true, false, false]);
    expect(s.map((w) => w.active)).toEqual([false, true, false, false]);
    expect(s[0]).toMatchObject({ enter: 1, moving: false });
    expect(s[1]!.enter).toBeGreaterThan(0);
    expect(s[1]!.moving).toBe(true);
    expect(s[2]).toMatchObject({ enter: 0, lift: 0, moving: false });
  });

  test("a lift word eases up from its start and settles at 1", () => {
    expect(captionWordStates(words, 39, look)[3]!.lift).toBe(0);
    const mid = captionWordStates(words, 44, look)[3]!;
    expect(mid.lift).toBeGreaterThan(0);
    expect(mid.moving).toBe(true);
    expect(captionWordStates(words, 60, look)[3]).toMatchObject({ lift: 1, moving: false });
  });

  test("with no frame the whole line is spoken, settled and unhighlighted", () => {
    expect(captionWordStates(words, undefined, look)).toEqual(
      words.map((w) => ({
        spoken: true,
        active: false,
        enter: 1,
        lift: w.lift ? 1 : 0,
        moving: false,
      })),
    );
  });

  test("state keys repeat while nothing changes and differ when the highlight moves", () => {
    expect(captionStateKey(words, 30, look)).toBe(captionStateKey(words, 31.5, look));
    expect(captionStateKey(words, 30, look)).not.toBe(captionStateKey(words, 36, look));
    expect(captionStateKey(words, 11, look)).not.toBe(captionStateKey(words, 12, look));
    expect(captionStateKey(undefined, 11, look)).toBe("");
  });
});
