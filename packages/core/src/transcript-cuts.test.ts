import { describe, expect, it } from "bun:test";
import {
  SCRIPT_ALIGNMENT_MAX_TOKENS,
  SNAP_NOTES,
  alignScript,
  alignScriptTokens,
  cutCandidates,
  detectFillerRanges,
  findPauses,
  findRetakes,
  frameForSpeechTime,
  normalizeToken,
  onVoiceToleranceUs,
  pausesToFrameRanges,
  planSpeechSnap,
  speechBoundaryAt,
  summarizeFillers,
  type FillerRange,
  type SnapCut,
  type SpeechWord,
  type TranscriptWord,
} from "./transcript-cuts";

const ms = (value: number): number => value * 1000;
const word = (text: string, startMs: number, endMs: number, speaker?: string): SpeechWord =>
  speaker === undefined
    ? { text, startUs: ms(startMs), endUs: ms(endMs) }
    : { text, startUs: ms(startMs), endUs: ms(endMs), speaker };

// One second per word.
const spoken = (text: string): SpeechWord[] =>
  text
    .split(" ")
    .filter((w) => w.length > 0)
    .map((w, i) => ({ text: w, startUs: i * 1_000_000, endUs: (i + 1) * 1_000_000 }));

// Words 300 ms long with 50 ms gaps.
const timed = (text: string, startMs = 0): SpeechWord[] => {
  let t = startMs;
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      const out = word(w, t, t + 300);
      t += 350;
      return out;
    });
};

const ranges = (result: ReturnType<typeof alignScript>): [number, number][] => {
  if (!result.ok) throw new Error(result.message);
  return result.offScript.map((r) => [r.fromWordIndex, r.toWordIndex]);
};
const spans = (result: ReturnType<typeof alignScript>) => {
  if (!result.ok) throw new Error(result.message);
  return result.lines.map((line) => [line.lineIndex, line.fromWordIndex, line.toWordIndex]);
};

describe("normalizeToken", () => {
  it.each([
    ["Hello,", "hello"],
    ["DON'T", "dont"],
    ["42%", "42"],
    ["Café", "café"],
    ["—", ""],
    ["rock-and-roll", "rockandroll"],
  ])("%j → %j", (input, expected) => {
    expect(normalizeToken(input)).toBe(expected);
  });
});

describe("alignScript", () => {
  it("aligns an exact read line by line", () => {
    const result = alignScript(
      "Hello world.\nThis is a test.",
      spoken("hello world this is a test"),
    );
    expect(spans(result)).toEqual([
      [0, 0, 1],
      [1, 2, 5],
    ]);
    expect(ranges(result)).toEqual([]);
  });

  it("keeps the later take of a retaken line and marks the earlier one off-script", () => {
    const result = alignScript(
      "the quick brown fox\njumps over the dog",
      spoken("the quick brown the quick brown fox jumps over the dog"),
    );
    expect(spans(result)).toEqual([
      [0, 3, 6],
      [1, 7, 10],
    ]);
    expect(ranges(result)).toEqual([[0, 2]]);
  });

  it("marks an ad-lib between lines off-script", () => {
    const result = alignScript(
      "first line here\nsecond line here",
      spoken("first line here oh wow look at that second line here"),
    );
    expect(ranges(result)).toEqual([[3, 7]]);
  });

  it("reports a line that was never said", () => {
    const result = alignScript(
      "opening words now\nskipped sentence entirely\nclosing words now",
      spoken("opening words now closing words now"),
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.unmatchedLines).toEqual([1]);
    expect(result.offScript).toEqual([]);
  });

  it("treats a misheard word as on-script", () => {
    const result = alignScript("we sail at dawn", spoken("we sale at dawn"));
    expect(ranges(result)).toEqual([]);
    if (!result.ok) throw new Error(result.message);
    expect(result.lines[0]).toMatchObject({ matchedTokens: 3, totalTokens: 4 });
  });

  it("joins punctuation-only words to the off-script range around them", () => {
    expect(ranges(alignScript("keep this", spoken("um — uh keep this")))).toEqual([[0, 2]]);
  });

  it("handles an empty script or transcript", () => {
    expect(ranges(alignScript("", spoken("a b c")))).toEqual([[0, 2]]);
    const result = alignScript("a b", []);
    expect(result.ok && result.unmatchedLines).toEqual([0]);
  });

  it("refuses inputs past the token and cell caps", () => {
    const script = Array.from({ length: SCRIPT_ALIGNMENT_MAX_TOKENS + 1 }, () => "w").join(" ");
    expect(alignScript(script, spoken("w"))).toMatchObject({ ok: false, error: "too_large" });
    const long = Array.from({ length: 19_000 }, () => "w").join(" ");
    const words = Array.from({ length: 2_000 }, (_, i) => ({
      text: "w",
      startUs: i,
      endUs: i + 1,
    }));
    expect(alignScript(long, words)).toMatchObject({ ok: false, error: "too_large" });
  });

  it("aligns a long read inside the band", () => {
    const vocabulary = ["red", "green", "blue", "cyan", "magenta", "yellow", "black"];
    const lineWords = (line: number) =>
      Array.from({ length: 8 }, (_, i) => `${vocabulary[(line + i) % 7]}${line}`);
    const lines = Array.from({ length: 300 }, (_, line) => lineWords(line).join(" "));
    const read = lines.flatMap((line, i) => (i === 150 ? [line, line] : [line])).join(" ");
    expect(ranges(alignScript(lines.join("\n"), spoken(read)))).toEqual([[1_200, 1_207]]);
  });
});

describe("alignScriptTokens", () => {
  const matches = (script: string[], said: string[]) => {
    const result = alignScriptTokens(script, said);
    if (!result.ok) throw new Error(result.message);
    return result.matches;
  };

  it("matches an exact read regardless of case and punctuation", () => {
    expect(matches(["We", "sail!"], ["we", "sail"])).toEqual([0, 1]);
  });

  it("leaves a substituted word unmatched but keeps its neighbours", () => {
    expect(matches(["we", "sail", "at", "dawn"], ["we", "sale", "at", "dawn"])).toEqual([
      0,
      null,
      2,
      3,
    ]);
  });

  it("skips extra spoken words and missing script words", () => {
    expect(matches(["a", "b"], ["a", "um", "b"])).toEqual([0, 2]);
    expect(matches(["a", "b", "c"], ["a", "c"])).toEqual([0, null, 1]);
  });

  it("pairs a repeated phrase with its later take", () => {
    expect(matches(["go", "now"], ["go", "now", "go", "now"])).toEqual([2, 3]);
  });

  it("handles punctuation-only tokens and empty sides", () => {
    expect(matches(["—", "a"], ["a"])).toEqual([null, 0]);
    expect(matches([], ["a"])).toEqual([]);
    expect(matches(["a"], [])).toEqual([null]);
  });

  it("names which cap a too-large input hit", () => {
    const tooMany = alignScriptTokens(
      Array.from({ length: SCRIPT_ALIGNMENT_MAX_TOKENS + 1 }, () => "w"),
      ["w"],
    );
    expect(tooMany).toMatchObject({ ok: false, error: "too_large" });
    expect(!tooMany.ok && tooMany.message).toContain("the limit is");
    const tooWide = alignScriptTokens(
      Array.from({ length: 19_000 }, () => "w"),
      Array.from({ length: 2_000 }, () => "w"),
    );
    expect(!tooWide.ok && tooWide.message).toContain("cells");
  });
});

describe("detectFillerRanges", () => {
  it("finds single-word fillers and multi-word phrases first", () => {
    expect(detectFillerRanges(timed("hello um world uh goodbye")).map((f) => f.text)).toEqual([
      "um",
      "uh",
    ]);
    const known = detectFillerRanges(timed("you know about it"));
    expect(known).toHaveLength(1);
    expect(known[0]).toMatchObject({ text: "you know", startWordIndex: 0, endWordIndex: 2 });
  });

  it("strips punctuation and matches beyond English letters", () => {
    expect(detectFillerRanges(timed("Hello Um, world."))[0]?.text).toBe("um");
    const custom = detectFillerRanges(timed("bueno ehm vale"), {
      fillers: ["ehm"],
      aggressiveSingleWords: true,
    });
    expect(custom.map((f) => f.text)).toEqual(["ehm"]);
    expect(
      detectFillerRanges(timed("это ну да"), { fillers: ["ну"], aggressiveSingleWords: true }),
    ).toHaveLength(1);
  });

  it("merges adjacent fillers within the merge gap", () => {
    const fillers = detectFillerRanges(timed("um uh hello"));
    expect(fillers).toHaveLength(1);
    expect(fillers[0]?.text).toBe("um + uh");
  });

  it("skips like/so/actually unless aggressive", () => {
    const words = timed("i like the so called actually working idea");
    expect(detectFillerRanges(words)).toHaveLength(0);
    expect(detectFillerRanges(words, { aggressiveSingleWords: true }).length).toBeGreaterThan(0);
  });

  it("padding shrinks the cut, defaults to 0 and never inverts it", () => {
    const words = timed("hello um world");
    const um = words[1]!;
    expect(detectFillerRanges(words)[0]).toMatchObject({ startUs: um.startUs, endUs: um.endUs });
    expect(detectFillerRanges(words, { paddingStartMs: 50, paddingEndMs: 50 })[0]).toMatchObject({
      startUs: um.startUs + 50_000,
      endUs: um.endUs - 50_000,
    });
    expect(detectFillerRanges(words, { paddingStartMs: 200, paddingEndMs: 200 })[0]).toMatchObject({
      startUs: um.startUs,
      endUs: um.endUs,
    });
  });
});

describe("summarizeFillers", () => {
  const f = (startUs: number, endUs: number, text: string): FillerRange => ({
    startUs,
    endUs,
    text,
    startWordIndex: 0,
    endWordIndex: 1,
  });

  it("counts occurrences, merged pieces and total removed time", () => {
    const stats = summarizeFillers([
      f(0, 300_000, "um"),
      f(1_000_000, 1_500_000, "um + uh"),
      f(2_000_000, 2_500_000, "uh"),
    ]);
    expect(stats.count).toBe(3);
    expect(stats.totalUs).toBe(1_300_000);
    expect(stats.topFillers).toEqual([
      { text: "um", count: 2 },
      { text: "uh", count: 2 },
    ]);
  });
});

describe("pausesToFrameRanges", () => {
  it("rounds inward and drops ranges that collapse", () => {
    const rate = { numerator: 30, denominator: 1 };
    expect(pausesToFrameRanges([{ startUs: 1_010_000, endUs: 1_990_000 }], rate)).toEqual([
      { startFrame: 31, endFrame: 59 },
    ]);
    expect(pausesToFrameRanges([{ startUs: 1_010_000, endUs: 1_020_000 }], rate)).toEqual([]);
    expect(pausesToFrameRanges([{ startUs: 1_000_000, endUs: 2_000_000 }], rate)).toEqual([
      { startFrame: 30, endFrame: 60 },
    ]);
  });
});

const RATE_25 = { numerator: 25, denominator: 1 } as const;
// "hello world" with a 100 ms gap (not a pause), a 600 ms pause, then "again now" touching.
const WORDS: readonly SpeechWord[] = [
  word("hello", 1000, 1400),
  word("world", 1500, 2000),
  word("again", 2600, 3000),
  word("now", 3000, 3400),
];
const cut = (id: string, frame: number, reach = 25): SnapCut => ({
  id,
  frame,
  minFrame: frame - reach,
  maxFrame: frame + reach,
});

describe("speechBoundaryAt", () => {
  it.each([
    ["a word start", 1000, { offsetUs: 0, midWord: false, target: "word_start" }],
    ["a word end", 2000, { offsetUs: 0, midWord: false, target: "word_end" }],
    ["inside a pause", 2300, { offsetUs: 0, midWord: false, target: "pause" }],
    ["before the first word", 200, { offsetUs: 0, midWord: false, target: "pause" }],
    ["after the last word", 9000, { offsetUs: 0, midWord: false, target: "pause" }],
    ["a short gap", 1440, { offsetUs: ms(40), midWord: false, target: "word_end" }],
    ["mid-word", 1200, { offsetUs: ms(200), midWord: true, target: "word_start" }],
    ["touching words", 3000, { offsetUs: 0, midWord: false, target: "word_start" }],
  ] as const)("measures %s", (_name, atMs, expected) => {
    expect(speechBoundaryAt(ms(atMs), WORDS, { rate: RATE_25 })).toMatchObject(expected);
  });

  it("names the word and treats half a frame from an edge as on the edge", () => {
    expect(speechBoundaryAt(ms(1700), WORDS, { rate: RATE_25 }).word?.text).toBe("world");
    expect(speechBoundaryAt(ms(1015), WORDS, { rate: RATE_25 }).midWord).toBe(false);
    expect(speechBoundaryAt(ms(1025), WORDS, { rate: RATE_25 }).midWord).toBe(true);
  });

  it("merges overlapping speakers so one speaker's edge inside another's word is mid-word", () => {
    const overlap = [word("yes", 1000, 1600, "A"), word("no", 1200, 1400, "B")];
    expect(speechBoundaryAt(ms(1200), overlap, { rate: RATE_25 })).toMatchObject({
      midWord: true,
      nearestUs: ms(1000),
    });
    expect(speechBoundaryAt(ms(1600), overlap, { rate: RATE_25 })).toMatchObject({
      midWord: false,
      offsetUs: 0,
    });
  });
});

describe("onVoiceToleranceUs", () => {
  it("is one frame, never under 40 ms", () => {
    expect(onVoiceToleranceUs({ rate: RATE_25 })).toBe(40_000);
    expect(onVoiceToleranceUs({ rate: { numerator: 60, denominator: 1 } })).toBe(40_000);
    expect(onVoiceToleranceUs({ rate: { numerator: 12, denominator: 1 } })).toBe(83_333);
    expect(onVoiceToleranceUs()).toBe(40_000);
  });
});

describe("planSpeechSnap", () => {
  const frame = (atMs: number): number => atMs / 40;

  it("moves a mid-word cut to the nearest word start", () => {
    expect(planSpeechSnap([cut("x", frame(1080))], WORDS, RATE_25)).toEqual({
      moves: [{ cutId: "x", fromFrame: 27, toFrame: 25, offsetUs: -ms(80), target: "word_start" }],
      left: [],
    });
  });

  it("moves late in a word to its end, and prefers a word start on a tie", () => {
    expect(planSpeechSnap([cut("x", frame(1880))], WORDS, RATE_25).moves[0]).toMatchObject({
      toFrame: 50,
      target: "word_end",
    });
    const tie = [word("a", 0, 400), word("b", 1000, 1080), word("c", 1080, 1600)];
    expect(planSpeechSnap([cut("x", 26)], tie, RATE_25).moves[0]).toMatchObject({
      toFrame: 25,
      target: "word_start",
    });
  });

  it("leaves cuts alone with a plain note", () => {
    expect(planSpeechSnap([cut("y", frame(2120))], WORDS, RATE_25).left).toEqual([
      { cutId: "y", note: SNAP_NOTES.onVoice },
    ]);
    expect(
      planSpeechSnap([{ id: "x", frame: 30, minFrame: 30, maxFrame: 30 }], WORDS, RATE_25).left,
    ).toEqual([{ cutId: "x", note: SNAP_NOTES.noRoom }]);
    expect(planSpeechSnap([cut("x", 62)], [word("aaaaaa", 0, 5000)], RATE_25).left).toEqual([
      { cutId: "x", note: SNAP_NOTES.outOfReach },
    ]);
    expect(planSpeechSnap([cut("x", 10)], [], RATE_25).left).toEqual([
      { cutId: "x", note: SNAP_NOTES.noWords },
    ]);
  });

  it("splits a mixed batch into moves and notes, keeping cut order", () => {
    const plan = planSpeechSnap(
      [cut("a", frame(1080)), cut("b", frame(2120)), cut("c", frame(1880))],
      WORDS,
      RATE_25,
    );
    expect(plan.moves.map((move) => move.cutId)).toEqual(["a", "c"]);
    expect(plan.left).toEqual([{ cutId: "b", note: SNAP_NOTES.onVoice }]);
    expect(planSpeechSnap([cut("a", 10), cut("b", 20)], [], RATE_25)).toEqual({
      moves: [],
      left: [
        { cutId: "a", note: SNAP_NOTES.noWords },
        { cutId: "b", note: SNAP_NOTES.noWords },
      ],
    });
  });

  it("honours a narrower search window", () => {
    expect(
      planSpeechSnap([cut("x", frame(1080))], WORDS, RATE_25, { windowUs: ms(40) }).left,
    ).toEqual([{ cutId: "x", note: SNAP_NOTES.outOfReach }]);
  });

  it("only rolls the way the handles allow", () => {
    const plan = planSpeechSnap(
      [{ id: "x", frame: 27, minFrame: 27, maxFrame: 60 }],
      WORDS,
      RATE_25,
    );
    expect(plan.moves[0]).toMatchObject({ toFrame: 35, target: "word_end" });
  });

  it("never picks a frame that rounds into a word at an odd rate", () => {
    const ntsc = { numerator: 30_000, denominator: 1001 } as const;
    const tight = [word("one", 1000, 1517), word("two", 1517, 2003)];
    const move = planSpeechSnap([{ id: "x", frame: 40, minFrame: 0, maxFrame: 90 }], tight, ntsc)
      .moves[0];
    if (move === undefined) throw new Error("expected a move");
    const at = Math.round((move.toFrame * 1001 * 1_000_000) / 30_000);
    expect(speechBoundaryAt(at, tight, { rate: ntsc }).midWord).toBe(false);
  });
});

describe("frameForSpeechTime", () => {
  it("keeps the nearest frame when clear, else steps to the preferred side", () => {
    expect(frameForSpeechTime(ms(1000), WORDS, RATE_25, "start")).toBe(25);
    expect(frameForSpeechTime(ms(2010), WORDS, RATE_25, "end")).toBe(50);
    const rate = { numerator: 12, denominator: 1 } as const;
    expect(frameForSpeechTime(ms(1045), [word("a", 1000, 1300)], rate, "start")).toBe(12);
    expect(frameForSpeechTime(ms(1150), [word("long", 900, 1400)], rate, "end")).toBe(14);
  });
});

// Transcript words as read_transcript caches them (milliseconds).
const tw = (text: string, startMs: number, endMs: number): TranscriptWord => ({
  text,
  startMs,
  endMs,
});
// "So I went to the" (false start) / pause / "I went to the store. Um, it was" / 1.2 s gap / "closed."
const TAKE: TranscriptWord[] = [
  tw("I", 0, 200),
  tw("went", 250, 500),
  tw("to", 550, 650),
  tw("the", 700, 850),
  tw("I", 1300, 1450),
  tw("went", 1500, 1750),
  tw("to", 1800, 1900),
  tw("the", 1950, 2050),
  tw("store.", 2100, 2600),
  tw("Um,", 2650, 2900),
  tw("it", 2950, 3050),
  tw("was", 3100, 3300),
  tw("closed.", 4500, 5000),
];

describe("findRetakes", () => {
  it("flags the earlier take up to the start of the later one", () => {
    expect(findRetakes(TAKE)).toEqual([{ text: "I went to the", startUs: 0, endUs: 1_300_000 }]);
  });

  it("ignores phrases that merely share one word", () => {
    expect(
      findRetakes([
        tw("we", 0, 200),
        tw("left", 250, 500),
        tw("we", 900, 1000),
        tw("ate", 1050, 1300),
      ]),
    ).toEqual([]);
  });
});

describe("findPauses", () => {
  it("lists long gaps trimmed by a breath on each side", () => {
    expect(findPauses(TAKE)).toEqual([{ startUs: 3_450_000, endUs: 4_350_000 }]);
    expect(findPauses(TAKE, 400_000)).toEqual([
      { startUs: 1_000_000, endUs: 1_150_000 },
      { startUs: 3_450_000, endUs: 4_350_000 },
    ]);
  });
});

describe("cutCandidates", () => {
  it("maps candidates into an offset item's sequence frames", () => {
    const rate = { numerator: 25, denominator: 1 };
    const item = { in: 100, out: 225, sourceIn: 0 };
    expect(cutCandidates(TAKE, { rate, item })).toEqual([
      { kind: "retake", text: "I went to the", startFrame: 100, endFrame: 133 },
      { kind: "filler", text: "um", startFrame: 166, endFrame: 173 },
      { kind: "pause", text: "", startFrame: 187, endFrame: 208 },
    ]);
  });

  it("maps through a stretched item's timeRatio", () => {
    const rate = { numerator: 25, denominator: 1 };
    const item = { in: 100, out: 400, sourceIn: 0, timeRatio: 2 };
    expect(cutCandidates(TAKE, { rate, item })).toEqual([
      { kind: "retake", text: "I went to the", startFrame: 100, endFrame: 166 },
      { kind: "filler", text: "um", startFrame: 232, endFrame: 246 },
      { kind: "pause", text: "", startFrame: 274, endFrame: 316 },
    ]);
  });

  it("drops ranges outside the item", () => {
    const rate = { numerator: 25, denominator: 1 };
    // Source frames 20..80 only: the retake starts before, the pause ends after.
    const item = { in: 0, out: 60, sourceIn: 20 };
    expect(cutCandidates(TAKE, { rate, item }).map((c) => c.kind)).toEqual(["filler"]);
  });

  it("never lands mid-word at 30000/1001", () => {
    const rate = { numerator: 30_000, denominator: 1001 };
    const words = TAKE.map((w) => ({
      text: w.text,
      startUs: w.startMs * 1000,
      endUs: w.endMs * 1000,
    }));
    const found = cutCandidates(TAKE, { rate, item: { in: 0, out: 1000, sourceIn: 0 } });
    expect(found.map((c) => c.kind)).toEqual(["retake", "filler", "pause"]);
    for (const c of found) {
      for (const f of [c.startFrame, c.endFrame]) {
        const at = Math.round((f * 1001 * 1_000_000) / 30_000);
        expect(speechBoundaryAt(at, words, { rate }).midWord).toBe(false);
      }
    }
  });
});
