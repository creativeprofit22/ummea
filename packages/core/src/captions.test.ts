import { describe, expect, it } from "bun:test";
import { CommandError } from "./commands";
import { chunkCaptionWords, layoutCaptionLines, wrapCaptionText } from "./caption-chunking";
import { captionRules } from "./caption-rules";
import {
  captionMinDurationUs,
  captionTimingViolations,
  fitCaptionTiming,
  joinShortCaptionChunks,
} from "./caption-timing";
import { retimeCaptionWords } from "./caption-words";
import { captionCommands } from "./captions";
import { applyCommands, projectSchema, type Command, type Project } from "./index";
import { DEFAULT_STYLE_PRESET } from "./style-preset";
import type { SpeechWord } from "./speech-words";

// Ported from supa 7de30c35 packages/video-editorial/src/captions/*.test.ts.
const VERTICAL = captionRules(DEFAULT_STYLE_PRESET.caption, 1080, 1920);
const WIDE = captionRules(DEFAULT_STYLE_PRESET.caption, 1920, 1080);
const PER_WORD_US = 250_000;

interface Fixture {
  readonly sentenceCaptions: readonly string[];
  readonly words: readonly (SpeechWord & { readonly id: string })[];
}

const fixture = (await Bun.file(
  new URL("./captions.fixtures.json", import.meta.url),
).json()) as Fixture;

function word(text: string, startUs: number, endUs = startUs + 200_000): SpeechWord {
  return { text, startUs, endUs };
}

describe("chunkCaptionWords", () => {
  it("cuts the sixty-one-days transcript into 1 to 4 word one-line cues for shorts", () => {
    const preset = VERTICAL.chunk;
    const chunks = chunkCaptionWords(fixture.words, preset);

    // The Captions panel's sentence grouping made 21 cues of up to 16 words.
    expect(Math.max(...fixture.sentenceCaptions.map((text) => text.split(" ").length))).toBe(16);
    expect(chunks.length).toBeGreaterThan(fixture.sentenceCaptions.length * 2);
    for (const chunk of chunks) {
      expect(chunk.words.length).toBeGreaterThanOrEqual(1);
      expect(chunk.words.length).toBeLessThanOrEqual(4);
      expect(chunk.lines).toHaveLength(1);
      if (chunk.words.length > 1) expect(chunk.lines[0]?.length).toBeLessThanOrEqual(18);
      expect(chunk.startUs).toBeLessThan(chunk.endUs);
    }
    // Every word once, in order, never split.
    const flat = chunks.flatMap((chunk) => chunk.words.map(({ text }) => text));
    expect(flat).toEqual(fixture.words.map(({ text }) => text));
    expect(chunks.flatMap((chunk) => chunk.lines.join(" ").split(" "))).toEqual(flat);
    for (const [index, chunk] of chunks.entries()) {
      const next = chunks[index + 1];
      if (next !== undefined)
        expect(next.firstWordIndex).toBe(chunk.firstWordIndex + chunk.words.length);
    }
    // Sentence ends close a cue.
    for (const chunk of chunks) {
      for (const inner of chunk.words.slice(0, -1)) expect(inner.text).not.toMatch(/[.?!]$/u);
    }
    expect(chunks.map((chunk) => chunk.lines[0]).slice(0, 4)).toEqual([
      "I lost my job",
      "on a Tuesday",
      "and I didn't tell",
      "my wife.",
    ]);
  });

  it("keeps widescreen cues to two balanced lines of 42 characters", () => {
    const preset = WIDE.chunk;
    const chunks = chunkCaptionWords(fixture.words, preset);
    for (const chunk of chunks) {
      expect(chunk.words.length).toBeLessThanOrEqual(12);
      expect(chunk.lines.length).toBeLessThanOrEqual(2);
      for (const line of chunk.lines) expect(line.length).toBeLessThanOrEqual(42);
    }
    expect(chunks.flatMap((chunk) => chunk.words.map(({ text }) => text))).toEqual(
      fixture.words.map(({ text }) => text),
    );
  });

  it("breaks a full cue at the latest phrase end, else at the longest pause", () => {
    const preset = VERTICAL.chunk;
    const phrase = chunkCaptionWords(
      [
        word("one", 0),
        word("two,", 200_000),
        word("three", 400_000),
        word("four", 600_000),
        word("five", 800_000),
      ],
      preset,
    );
    expect(phrase.map((chunk) => chunk.lines[0])).toEqual(["one two,", "three four five"]);

    const pause = chunkCaptionWords(
      [
        word("aa", 0),
        word("bb", 200_000),
        word("cc", 700_000),
        word("dd", 900_000),
        word("ee", 1_100_000),
      ],
      preset,
    );
    expect(pause.map((chunk) => chunk.lines[0])).toEqual(["aa bb", "cc dd ee"]);
  });

  it("puts a word longer than a line on its own cue without splitting it", () => {
    const chunks = chunkCaptionWords(
      [word("a", 0), word("internationalisation", 200_000), word("b", 400_000)],
      VERTICAL.chunk,
    );
    expect(chunks.map((chunk) => chunk.lines)).toEqual([["a"], ["internationalisation"], ["b"]]);
  });

  it("ends a cue at a long pause", () => {
    const chunks = chunkCaptionWords([word("hi", 0), word("there", 1_300_000)], WIDE.chunk);
    expect(chunks).toHaveLength(2);
  });
});

describe("caption chunk presets", () => {
  it("picks the vertical fields for tall frames and the wide ones otherwise", () => {
    expect(captionRules(DEFAULT_STYLE_PRESET.caption, 1080, 1920).chunk).toEqual({
      maxWords: 4,
      maxLines: 1,
      maxCharactersPerLine: 18,
    });
    expect(captionRules(DEFAULT_STYLE_PRESET.caption, 1920, 1080)).toEqual(WIDE);
    expect(captionRules(DEFAULT_STYLE_PRESET.caption, 1080, 1080)).toEqual(WIDE);
    expect(WIDE.chunk).toEqual({ maxWords: 12, maxLines: 2, maxCharactersPerLine: 42 });
    expect(VERTICAL.timing).toEqual({
      minDurationUs: 800_000,
      minDurationPerWordUs: 250_000,
      maxDurationUs: 3_000_000,
      maxCharactersPerSecond: 25,
      minGapFrames: 2,
      shotCutClearanceFrames: 4,
    });
    expect(WIDE.timing).toEqual({
      minDurationUs: 800_000,
      maxDurationUs: 6_000_000,
      maxCharactersPerSecond: 17,
      minGapFrames: 2,
      shotCutClearanceFrames: 4,
    });
  });

  it("balances two lines", () => {
    expect(
      layoutCaptionLines(
        "the quick brown fox jumps over the lazy dog and runs far away".split(" "),
        WIDE.chunk,
      ),
    ).toEqual(["the quick brown fox jumps over", "the lazy dog and runs far away"]);
  });

  it("counts an emoji as one character, like wrapping and timing do", () => {
    // 15 scalars but 27 UTF-16 units: fits one 18-character line.
    expect(layoutCaptionLines(["🔥🔥🔥🔥🔥🔥🔥🔥", "fire🔥🔥"], VERTICAL.chunk)).toEqual([
      "🔥🔥🔥🔥🔥🔥🔥🔥 fire🔥🔥",
    ]);
  });

  it("ends a cue on an ellipsis, a CJK stop or a curly-quoted stop", () => {
    const texts = ["wait…", "then", "go。", "she", "said.”", "okay"];
    const chunks = chunkCaptionWords(
      texts.map((text, index) => word(text, index * PER_WORD_US)),
      VERTICAL.chunk,
    );
    expect(chunks.map(({ lines }) => lines.join(" "))).toEqual([
      "wait…",
      "then go。",
      "she said.”",
      "okay",
    ]);
  });
});

describe("wrapCaptionText", () => {
  it("wraps a long line at spaces into lines of at most the limit", () => {
    const text = "I lost my job on Tuesday, and I told nobody.";
    const wrapped = wrapCaptionText(text, 42);
    expect(wrapped).toBe("I lost my job on Tuesday, and I told\nnobody.");
    for (const line of wrapped.split("\n")) expect([...line].length).toBeLessThanOrEqual(42);
  });

  it("keeps the user's own line breaks and short lines as typed", () => {
    expect(wrapCaptionText("I lost my job\non Tuesday, and I told nobody at all", 20)).toBe(
      "I lost my job\non Tuesday, and I\ntold nobody at all",
    );
    expect(wrapCaptionText("short", 42)).toBe("short");
  });

  it("never splits a word, leaving an over-long word on its own line", () => {
    expect(wrapCaptionText("a supercalifragilistic word", 10)).toBe(
      "a\nsupercalifragilistic\nword",
    );
  });

  it("counts Unicode scalars, not UTF-16 units", () => {
    expect(wrapCaptionText("😀😀😀 😀😀", 6)).toBe("😀😀😀 😀😀");
  });
});

const FRAME = 1_000_000 / 30;
const rules = WIDE.timing;

describe("fitCaptionTiming", () => {
  it("extends a short cue to the minimum and the reading speed", () => {
    const [short] = fitCaptionTiming(
      [{ startUs: 0, endUs: 200_000, text: "Hi" }],
      rules,
      [],
      FRAME,
    );
    expect(short).toEqual({ startUs: 0, endUs: 800_000, unmetRules: [] });

    const text = "a".repeat(34);
    const [long] = fitCaptionTiming([{ startUs: 0, endUs: 900_000, text }], rules, [], FRAME);
    expect(long?.endUs).toBe(2_000_000);
    expect(long?.unmetRules).toEqual([]);
  });

  it("caps the duration at the preset maximum", () => {
    const [cue] = fitCaptionTiming(
      [{ startUs: 0, endUs: 5_000_000, text: "short words" }],
      VERTICAL.timing,
      [],
      FRAME,
    );
    expect(cue?.endUs).toBe(3_000_000);
  });

  it("stops two frames before the next cue and reports what it could not meet", () => {
    const fitted = fitCaptionTiming(
      [
        { startUs: 0, endUs: 100_000, text: "This line is far too long to read" },
        { startUs: 400_000, endUs: 1_400_000, text: "next" },
      ],
      rules,
      [],
      FRAME,
    );
    expect(fitted[0]?.endUs).toBe(333_333);
    expect(fitted[0]?.unmetRules).toEqual(["min_duration", "reading_speed"]);
    expect(fitted[1]?.unmetRules).toEqual([]);
  });

  it("snaps an end just before a cut onto the cut, and pulls one just after it back", () => {
    const [before] = fitCaptionTiming(
      [{ startUs: 0, endUs: 1_000_000, text: "x" }],
      rules,
      [1_000_000 + 2 * FRAME],
      FRAME,
    );
    expect(before?.endUs).toBe(Math.round(1_000_000 + 2 * FRAME));
    expect(before?.unmetRules).toEqual([]);

    const [after] = fitCaptionTiming(
      [{ startUs: 0, endUs: 1_000_000, text: "x" }],
      rules,
      [1_000_000 - 2 * FRAME],
      FRAME,
    );
    expect(after?.endUs).toBe(Math.round(1_000_000 - 2 * FRAME));
  });

  it("pulls an end back by the clearance when the cut is past the next cue", () => {
    const cut = 1_000_000 + 3 * FRAME;
    const fitted = fitCaptionTiming(
      [
        { startUs: 0, endUs: 1_000_000, text: "x" },
        { startUs: 1_000_000 + 2 * FRAME, endUs: 2_000_000, text: "y" },
      ],
      rules,
      [cut],
      FRAME,
    );
    expect(fitted[0]?.endUs).toBe(Math.round(cut - 4 * FRAME));
    expect(fitted[0]?.unmetRules).toEqual([]);
  });

  it("never leaves a cue shorter than one frame", () => {
    const fitted = fitCaptionTiming(
      [
        { startUs: 0, endUs: 10_000, text: "x" },
        { startUs: 10_000, endUs: 900_000, text: "y" },
      ],
      rules,
      [],
      FRAME,
    );
    expect(fitted[0]?.endUs).toBe(33_333);
    expect(fitted[0]?.unmetRules).toContain("min_gap");
  });
});

describe("captionTimingViolations", () => {
  it("flags each broken rule", () => {
    expect(
      captionTimingViolations(
        [
          { startUs: 0, endUs: 7_000_000, text: "x" },
          { startUs: 7_010_000, endUs: 7_100_000, text: "a much longer line" },
        ],
        rules,
        [7_050_000],
        FRAME,
      ),
    ).toEqual([
      ["max_duration", "min_gap", "shot_cut"],
      ["min_duration", "reading_speed", "shot_cut"],
    ]);
  });

  it("accepts a gap of exactly two frames rounded to whole microseconds", () => {
    const end = Math.round(29 * FRAME);
    const next = Math.round(31 * FRAME);
    expect(next - end).toBe(66_666);
    expect(
      captionTimingViolations(
        [
          { startUs: 0, endUs: end, text: "x" },
          { startUs: next, endUs: next + 900_000, text: "y" },
        ],
        rules,
        [],
        FRAME,
      ),
    ).toEqual([[], []]);
  });

  it("accepts an edge a microsecond off a cut (frame times rounded two ways)", () => {
    const cut = Math.round(497 * FRAME);
    expect(
      captionTimingViolations(
        [{ startUs: Math.floor(497 * FRAME), endUs: Math.floor(527 * FRAME), text: "x" }],
        rules,
        [cut],
        FRAME,
      ),
    ).toEqual([[]]);
    expect(
      captionTimingViolations(
        [{ startUs: cut - 2, endUs: cut + 900_000, text: "x" }],
        rules,
        [cut],
        FRAME,
      ),
    ).toEqual([["shot_cut"]]);
  });

  it("accepts edges that sit exactly on a cut", () => {
    expect(
      captionTimingViolations(
        [{ startUs: 0, endUs: 1_000_000, text: "x" }],
        rules,
        [0, 1_000_000],
        FRAME,
      ),
    ).toEqual([[]]);
  });
});

describe("per-word minimum duration", () => {
  const vertical = VERTICAL.timing;

  it("scales the short-vertical minimum with word count, capped at the flat minimum", () => {
    expect(PER_WORD_US).toBe(250_000);
    expect(captionMinDurationUs("So", vertical)).toBe(PER_WORD_US);
    expect(captionMinDurationUs("So then", vertical)).toBe(2 * PER_WORD_US);
    expect(captionMinDurationUs("So then we", vertical)).toBe(3 * PER_WORD_US);
    expect(captionMinDurationUs("So then we went", vertical)).toBe(vertical.minDurationUs);
    expect(vertical.minDurationUs).toBe(800_000);
  });

  it("keeps the flat widescreen minimum", () => {
    expect(captionMinDurationUs("So", rules)).toBe(800_000);
    const [cue] = fitCaptionTiming([{ startUs: 0, endUs: 100_000, text: "So" }], rules, [], FRAME);
    expect(cue?.endUs).toBe(800_000);
  });

  it("lets a one-word cue at normal pace meet its minimum before the next cue", () => {
    const cues = [
      { startUs: 0, endUs: 333_000, text: "Wait." },
      { startUs: 400_000, endUs: 1_600_000, text: "this changes everything" },
    ];
    expect(captionTimingViolations(cues, vertical, [], FRAME)[0]).toEqual([]);
    const fitted = fitCaptionTiming(cues, vertical, [], FRAME);
    expect(fitted.map((cue) => cue.unmetRules)).toEqual([[], []]);
  });
});

describe("fitCaptionTiming start moves", () => {
  const vertical = VERTICAL.timing;

  it("starts a short cue earlier, into free time after the previous cue", () => {
    const fitted = fitCaptionTiming(
      [
        { startUs: 0, endUs: 500_000, text: "one two three" },
        { startUs: 1_500_000, endUs: 1_600_000, text: "right now" },
        { startUs: 1_800_000, endUs: 2_800_000, text: "next words here" },
      ],
      vertical,
      [],
      FRAME,
    );
    const latestEnd = Math.round(1_800_000 - 2 * FRAME);
    expect(fitted[1]).toEqual({
      startUs: latestEnd - 2 * PER_WORD_US,
      endUs: latestEnd,
      unmetRules: [],
    });
  });

  it("never borrows time across a cut", () => {
    const fitted = fitCaptionTiming(
      [
        { startUs: 0, endUs: 500_000, text: "one two three" },
        { startUs: 1_500_000, endUs: 1_600_000, text: "right now" },
        { startUs: 1_800_000, endUs: 2_800_000, text: "next words here" },
      ],
      vertical,
      [1_400_000],
      FRAME,
    );
    expect(fitted[1]?.startUs).toBe(1_400_000);
  });

  it("moves a start sitting just before a cut onto the cut", () => {
    const cut = 1_000_000;
    const [cue] = fitCaptionTiming(
      [{ startUs: cut - 2 * FRAME, endUs: 1_900_000, text: "after the cut" }],
      vertical,
      [cut],
      FRAME,
    );
    expect(cue).toEqual({ startUs: cut, endUs: 1_900_000, unmetRules: [] });
  });

  it("moves a start back off a cut when the cue cannot fit after it", () => {
    const cut = 1_000_000;
    const fitted = fitCaptionTiming(
      [
        { startUs: 0, endUs: 300_000, text: "hi" },
        { startUs: cut - 2 * FRAME, endUs: 1_150_000, text: "ok" },
        { startUs: 1_200_000, endUs: 2_000_000, text: "more words here" },
      ],
      vertical,
      [cut],
      FRAME,
    );
    expect(fitted[1]?.startUs).toBeLessThanOrEqual(Math.round(cut - 4 * FRAME));
    expect(fitted[1]?.unmetRules).toEqual([]);
  });

  it("moves a start sitting just before a cut forward onto it when the cue fits", () => {
    const cut = 1_000_000 + FRAME;
    const [cue] = fitCaptionTiming(
      [{ startUs: 1_000_000 - 2 * FRAME, endUs: 2_000_000, text: "after the cut" }],
      vertical,
      [cut],
      FRAME,
    );
    expect(cue).toEqual({ startUs: Math.round(cut), endUs: 2_000_000, unmetRules: [] });
  });

  it("keeps a start off a cut that sits inside the gap after the previous cue", () => {
    const cut = 1_000_000;
    const fitted = fitCaptionTiming(
      [
        { startUs: 0, endUs: cut - FRAME, text: "first part here" },
        { startUs: cut + 2 * FRAME, endUs: 2_000_000, text: "second part here" },
      ],
      vertical,
      [cut],
      FRAME,
    );
    expect(fitted[1]?.startUs).toBe(Math.round(cut + 2 * FRAME));
    expect(fitted[1]?.unmetRules).toEqual(["shot_cut"]);
  });
});

describe("joinShortCaptionChunks", () => {
  const vertical = VERTICAL.timing;
  const preset = VERTICAL.chunk;
  const word = (text: string, startUs: number, endUs: number) => ({ text, startUs, endUs });

  it("joins a cue too fast to read with a neighbour when the line still fits", () => {
    // "Right." is its own sentence, spoken in 0.15 s right before the next cue.
    const chunks = chunkCaptionWords(
      [
        word("Right.", 0, 150_000),
        word("so", 180_000, 300_000),
        word("we", 320_000, 400_000),
        word("go", 420_000, 900_000),
      ],
      preset,
    );
    expect(chunks.map(({ lines }) => lines)).toEqual([["Right."], ["so we go"]]);
    const joined = joinShortCaptionChunks(chunks, preset, vertical, [], FRAME);
    expect(joined.map(({ lines, startUs, endUs }) => [lines, startUs, endUs])).toEqual([
      [["Right. so we go"], 0, 900_000],
    ]);
    expect(joined[0]?.words.map(({ text }) => text)).toEqual(["Right.", "so", "we", "go"]);
  });

  it("keeps cues apart when the joined line would not fit or they meet their rules", () => {
    const tooLong = chunkCaptionWords(
      [word("Absolutely.", 0, 150_000), word("everything", 180_000, 900_000)],
      preset,
    );
    expect(joinShortCaptionChunks(tooLong, preset, vertical, [], FRAME)).toEqual(tooLong);
    const roomy = chunkCaptionWords(
      [word("Right.", 0, 600_000), word("so", 700_000, 1_400_000)],
      preset,
    );
    expect(joinShortCaptionChunks(roomy, preset, vertical, [], FRAME)).toEqual(roomy);
  });
});

const old: SpeechWord[] = [
  { text: "I", startUs: 1_000_000, endUs: 1_100_000 },
  { text: "lost", startUs: 1_100_000, endUs: 1_400_000 },
  { text: "my", startUs: 1_400_000, endUs: 1_500_000 },
  { text: "job", startUs: 1_600_000, endUs: 2_000_000 },
];

function expectOrderedInside(words: readonly SpeechWord[], start: number, end: number): void {
  let lastStart = start;
  for (const word of words) {
    expect(word.startUs).toBeGreaterThanOrEqual(lastStart);
    expect(word.startUs).toBeGreaterThanOrEqual(start);
    expect(word.startUs).toBeLessThan(word.endUs);
    expect(word.endUs).toBeLessThanOrEqual(end);
    lastStart = word.startUs;
  }
}

describe("retimeCaptionWords", () => {
  it("keeps the timings of words that still match", () => {
    const words = retimeCaptionWords("I lost my JOB!", old, 1_000_000, 2_000_000);
    expect(words).toEqual([
      { text: "I", startUs: 1_000_000, endUs: 1_100_000 },
      { text: "lost", startUs: 1_100_000, endUs: 1_400_000 },
      { text: "my", startUs: 1_400_000, endUs: 1_500_000 },
      { text: "JOB!", startUs: 1_600_000, endUs: 2_000_000 },
    ]);
  });

  it("spreads replaced words over the gap between their matched neighbours by length", () => {
    const words = retimeCaptionWords("I misplaced my job", old, 1_000_000, 2_000_000);
    expect(words[1]).toEqual({ text: "misplaced", startUs: 1_100_000, endUs: 1_400_000 });

    const inserted = retimeCaptionWords("I lost all my job", old, 1_000_000, 2_000_000);
    expect(inserted.map(({ text }) => text)).toEqual(["I", "lost", "all", "my", "job"]);
    expectOrderedInside(inserted, 1_000_000, 2_000_000);
    expect(inserted[0]).toEqual({ text: "I", startUs: 1_000_000, endUs: 1_100_000 });
    expect(inserted[4]).toEqual({ text: "job", startUs: 1_600_000, endUs: 2_000_000 });
  });

  it("weights new words by character count", () => {
    expect(retimeCaptionWords("a bbb", [], 0, 400_000)).toEqual([
      { text: "a", startUs: 0, endUs: 100_000 },
      { text: "bbb", startUs: 100_000, endUs: 400_000 },
    ]);
  });

  it("clamps kept words into a shorter cue and keeps them in order", () => {
    const words = retimeCaptionWords("I lost my job today", old, 1_200_000, 1_700_000);
    expect(words).toHaveLength(5);
    expectOrderedInside(words, 1_200_000, 1_700_000);
  });

  it("keeps order and containment for every edit of the sixty-one-days opening", () => {
    const edits = [
      "I lost my job",
      "lost job",
      "Yesterday I lost my whole job",
      "I I I lost lost my my job job",
      "completely different words here now",
      "job my lost I",
    ];
    for (const text of edits) {
      const words = retimeCaptionWords(text, old, 1_000_000, 2_000_000);
      expect(words.map((word) => word.text).join(" ")).toBe(text);
      expectOrderedInside(words, 1_000_000, 2_000_000);
    }
  });

  it("splits text on spaces and line breaks", () => {
    expect(retimeCaptionWords("I lost\nmy job", old, 1_000_000, 2_000_000)).toHaveLength(4);
    expect(retimeCaptionWords("  ", old, 0, 10)).toEqual([]);
  });

  it("refuses a cue too short to give every word a microsecond", () => {
    expect(() => retimeCaptionWords("a b c", [], 0, 2)).toThrow(RangeError);
  });

  it("retimes a swapped word instead of letting starts run backwards", () => {
    const swapped = [
      { text: "a", startUs: 100, endUs: 200 },
      { text: "b", startUs: 300, endUs: 400 },
    ];
    expect(retimeCaptionWords("b a", swapped, 0, 1_000)).toEqual([
      { text: "b", startUs: 0, endUs: 100 },
      { text: "a", startUs: 100, endUs: 200 },
    ]);
  });

  it("re-spreads neighbouring kept words when inserted words have no room between them", () => {
    const tight = [
      { text: "a", startUs: 0, endUs: 10 },
      { text: "b", startUs: 11, endUs: 20 },
    ];
    expect(retimeCaptionWords("a x y z b", tight, 0, 20)).toEqual([
      { text: "a", startUs: 0, endUs: 4 },
      { text: "x", startUs: 4, endUs: 8 },
      { text: "y", startUs: 8, endUs: 12 },
      { text: "z", startUs: 12, endUs: 16 },
      { text: "b", startUs: 16, endUs: 20 },
    ]);
  });

  it("retimes a kept word that falls outside the cue", () => {
    const late = [
      { text: "a", startUs: 0, endUs: 50 },
      { text: "b", startUs: 600, endUs: 900 },
    ];
    expect(retimeCaptionWords("a b", late, 0, 500)).toEqual([
      { text: "a", startUs: 0, endUs: 50 },
      { text: "b", startUs: 50, endUs: 500 },
    ]);
  });
});

describe("captionCommands", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
  const SEQ = id(10);
  const VIDEO = id(20);
  const CAPS = id(21);
  const project = (width: number, height: number): Project => ({
    id: id(99),
    name: "Captions",
    assets: [],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        rate: { numerator: 30, denominator: 1 },
        width,
        height,
        audioSampleRate: 48_000,
        tracks: [
          { id: VIDEO, kind: "video", items: [] },
          { id: CAPS, kind: "caption", items: [] },
        ],
      },
    ],
    activeSequenceId: SEQ,
  });
  const sequenceOf = (p: Project) => p.sequences[0]!;
  const items = (commands: Command[]) =>
    commands.map((c) => {
      if (c.type !== "addItem" || c.item.kind !== "caption") throw new Error("not a caption");
      return c.item;
    });
  const all = { fromUs: 0, toUs: 600_000_000, atFrame: 0 };

  it("keeps words in the range and lands its start on atFrame, with word frames in the item", () => {
    const words: SpeechWord[] = [
      { text: "Skip", startUs: 0, endUs: 900_000 },
      { text: "Hello", startUs: 1_000_000, endUs: 1_500_000 },
      { text: "world.", startUs: 1_500_000, endUs: 2_000_000 },
      { text: "Later", startUs: 2_500_000, endUs: 3_000_000 },
    ];
    const commands = captionCommands(sequenceOf(project(1080, 1920)), CAPS, words, {
      fromUs: 1_000_000,
      toUs: 2_000_000,
      atFrame: 30,
    });
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      type: "addItem",
      sequenceId: SEQ,
      trackId: CAPS,
      index: 0,
    });
    const [item] = items(commands);
    expect(item).toMatchObject({
      kind: "caption",
      text: "Hello world.",
      range: {
        in: { value: 30, rateNumerator: 30, rateDenominator: 1 },
        out: { value: 60, rateNumerator: 30, rateDenominator: 1 },
      },
      words: [
        { text: "Hello", startFrame: 0, endFrame: 15 },
        { text: "world.", startFrame: 15, endFrame: 30 },
      ],
    });
  });

  it("captions the whole fixture into items that apply and parse, words inside each item", () => {
    const original = project(1920, 1080);
    const commands = captionCommands(sequenceOf(original), CAPS, fixture.words, all);
    const applied = applyCommands(original, commands).project;
    expect(projectSchema.parse(applied)).toEqual(applied);
    const placed = items(commands);
    expect(placed.flatMap((item) => item.words!.map((w) => w.text))).toEqual(
      fixture.words.map((w) => w.text),
    );
    for (const item of placed) {
      const length = item.range.out.value - item.range.in.value;
      expect(length).toBeGreaterThan(0);
      for (const w of item.words!) {
        expect(w.startFrame).toBeGreaterThanOrEqual(0);
        expect(w.endFrame).toBeGreaterThan(w.startFrame);
        expect(w.endFrame).toBeLessThanOrEqual(length);
      }
      for (const line of item.text.split("\n")) expect(line.length).toBeLessThanOrEqual(42);
    }
    expect(applyCommands(applied, applyCommands(original, commands).inverse).project).toEqual(
      original,
    );
  });

  it("gives the same commands for the same input and appends after existing items", () => {
    const sequence = sequenceOf(project(1080, 1920));
    const a = captionCommands(sequence, CAPS, fixture.words, all);
    expect(captionCommands(sequence, CAPS, fixture.words, all)).toEqual(a);
    const shifted = captionCommands(sequence, CAPS, fixture.words, { ...all, atFrame: 10 });
    expect(items(shifted)[0]!.id).not.toBe(items(a)[0]!.id);
    expect(items(shifted)[0]!.range.in.value).toBe(items(a)[0]!.range.in.value + 10);

    const withExisting = project(1080, 1920);
    const applied = applyCommands(withExisting, a).project;
    const more = captionCommands(sequenceOf(applied), CAPS, fixture.words, {
      ...all,
      atFrame: 100_000,
    });
    expect(more[0]).toMatchObject({ index: a.length });
    expect(() => applyCommands(applied, more)).not.toThrow();
  });

  it("follows style overrides instead of refusing them", () => {
    const sequence = sequenceOf(project(1920, 1080));
    const defaults = items(captionCommands(sequence, CAPS, fixture.words, all));
    expect(Math.max(...defaults.map((item) => item.words!.length))).toBeGreaterThan(2);
    const tight = items(
      captionCommands(sequence, CAPS, fixture.words, {
        ...all,
        style: { ...DEFAULT_STYLE_PRESET.caption, maxWordsWide: 2, maxLinesWide: 1 },
      }),
    );
    for (const item of tight) {
      expect(item.words!.length).toBeLessThanOrEqual(2);
      expect(item.text).not.toContain("\n");
    }
  });

  it("snaps cue edges onto nearby cuts", () => {
    const sequence = sequenceOf(project(1920, 1080));
    const words: SpeechWord[] = [{ text: "Hello.", startUs: 1_000_000, endUs: 1_950_000 }];
    const [item] = items(captionCommands(sequence, CAPS, words, { ...all, cutFrames: [60] }));
    expect(item!.range.out.value).toBe(60);
  });

  it("refuses a non-caption or missing track and an empty range", () => {
    const sequence = sequenceOf(project(1920, 1080));
    expect(() => captionCommands(sequence, VIDEO, fixture.words, all)).toThrow(
      expect.objectContaining({ code: "invalid_command" }),
    );
    expect(() => captionCommands(sequence, id(5), fixture.words, all)).toThrow(CommandError);
    expect(() =>
      captionCommands(sequence, CAPS, fixture.words, { fromUs: 5, toUs: 5, atFrame: 0 }),
    ).toThrow(expect.objectContaining({ code: "invalid_command" }));
    expect(captionCommands(sequence, CAPS, [], all)).toEqual([]);
  });
});
