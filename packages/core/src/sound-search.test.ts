import { describe, expect, test } from "bun:test";
import {
  SOUND_MAX_WORDS,
  guessKind,
  parseKey,
  searchSounds,
  soundName,
  soundTags,
  soundWords,
  type SearchableSound,
} from "./sound-search";

// Adapted from supa tags.rs tests.
describe("words and names", () => {
  test("words come from folders and the file name", () => {
    expect(soundTags("Sonniss Pack/Whooshes/AirWhoosh_Fast-03.wav")).toEqual(
      "sonniss pack whooshes air whoosh fast".split(" "),
    );
    expect(soundWords("Café BigDoor2Slam")).toEqual(["café", "big", "door2", "slam"]);
  });

  test("stop words, numbers and repeats are dropped, and the list is capped", () => {
    expect(soundTags("SFX/Hits/The Hit and Hit 2 of 3.WAV")).toEqual(["hits", "hit"]);
    const long = Array.from({ length: 40 }, (_, i) => `word${i}x`).join(" ");
    expect(soundTags(`${long}.wav`)).toHaveLength(SOUND_MAX_WORDS);
  });

  test("the name is the tidied file name", () => {
    expect(soundName("Pack/Impacts/Big_Impact  01.flac")).toBe("Big Impact 01");
    expect(soundName(".wav")).toBe(".wav");
    expect(soundName("a/_.wav")).toBe("Sound");
  });
});

test("the kind comes from the name, then the folders, then the measurements", () => {
  const short = { durationS: 0.5, tonal: false };
  expect(guessKind("Everyday/Paper Hit 02.wav", short)).toBe("hit");
  expect(guessKind("Whooshes/Air Fast 03.wav", short)).toBe("whoosh");
  expect(guessKind("Glasses/clink.wav", short)).toBe("everyday");
  expect(guessKind("Atmos 01.wav", short)).toBe("place");
  expect(guessKind("x1.wav", short)).toBe("everyday");
  expect(guessKind("x1.wav", { durationS: 12, tonal: false })).toBe("place");
  expect(guessKind("x1.wav", { durationS: 0.5, tonal: true })).toBe("tonal");
  expect(guessKind("x1.wav", { durationS: 4, tonal: true })).toBe("pad");
  expect(guessKind("x1.wav", { durationS: 60, tonal: true })).toBe("music");
});

test("keys are read however they are written", () => {
  expect(parseKey("D minor")).toEqual({ tonic: "D", mode: "minor" });
  expect(parseKey("dm")).toEqual({ tonic: "D", mode: "minor" });
  expect(parseKey("D Minor")).toEqual({ tonic: "D", mode: "minor" });
  expect(parseKey("DM")).toEqual({ tonic: "D", mode: "major" });
  expect(parseKey("F# Major")).toEqual({ tonic: "F#", mode: "major" });
  expect(parseKey("F sharp major")).toEqual({ tonic: "F#", mode: "major" });
  expect(parseKey("Bb")).toEqual({ tonic: "A#", mode: null });
  expect(parseKey("Cb")).toEqual({ tonic: "B", mode: null });
  expect(parseKey("H minor")).toBeNull();
  expect(parseKey("")).toBeNull();
});

const sound = (id: string, name: string, more: Partial<SearchableSound> = {}): SearchableSound => ({
  id,
  name,
  kind: "everyday",
  words: [],
  durationS: 1,
  key: null,
  voicing: null,
  ...more,
});
const shelf = [
  sound("a", "AirWhoosh Fast-01", { kind: "whoosh", words: ["whooshes", "pack"], durationS: 0.8 }),
  sound("b", "Air Whoosh Slow 02", { kind: "whoosh", words: ["whooshes", "pack"], durationS: 2 }),
  sound("c", "Big Impact", { kind: "impact", words: ["pack"], durationS: 1.5 }),
  sound("d", "Ceramic cup set down", { words: ["cup", "wood", "table"], durationS: 1.5 }),
  sound("e", "Warm stab", {
    kind: "tonal",
    key: { tonic: "F", mode: "major" },
    voicing: "chord",
    durationS: 2,
  }),
  sound("f", "Warm stab two", {
    kind: "tonal",
    key: { tonic: "D", mode: "minor" },
    voicing: "chord",
    durationS: 3,
  }),
  sound("g", "Bell", { kind: "tonal", key: { tonic: "D", mode: "major" }, voicing: "note" }),
];
const ids = (query: Parameters<typeof searchSounds>[1]) =>
  searchSounds(shelf, query).map((s) => s.id);

describe("search", () => {
  // Adapted from supa index.rs search tests.
  test("words match whole or from their start, in a fixed order", () => {
    expect(ids({ words: "whoosh" })).toEqual(["a", "b"]);
    expect(ids({ words: "WHOO" })).toEqual(["a", "b"]);
    expect(ids({ words: "whoosh slow" })).toEqual(["b", "a"]);
    expect(ids({ words: "impacts" })).toEqual(["c"]);
    expect(ids({ words: "laser" })).toEqual([]);
    expect(ids({})).toHaveLength(shelf.length);
    expect(searchSounds([...shelf].reverse(), { words: "pack" })).toEqual(
      searchSounds(shelf, { words: "pack" }),
    );
  });

  test("one and many are the same word", () => {
    const noises = [sound("n", "Odd one", { words: ["noises"] })];
    expect(searchSounds(noises, { words: "noise" })).toEqual(noises);
    const noise = [sound("n", "Odd one", { words: ["noise"] })];
    expect(searchSounds(noise, { words: "noises" })).toEqual(noise);
  });

  test("an ordinary phrase finds the sound though not every word matches", () => {
    expect(ids({ words: "a soft cup on a table" })).toEqual(["d"]);
  });

  test("kind and length narrow the list", () => {
    expect(ids({ kind: "whoosh", maxS: 1 })).toEqual(["a"]);
    expect(ids({ minS: 2.5 })).toEqual(["f"]);
    expect(ids({ words: "sub drop" })).toEqual([]);
  });

  test("a key finds itself and single notes first, then its relative", () => {
    expect(ids({ key: parseKey("Dm")! })).toEqual(["g", "f", "e"]);
    expect(ids({ key: parseKey("D major")! })).toEqual(["g"]);
    expect(ids({ key: parseKey("D")! })).toEqual(["g", "f"]);
  });
});
