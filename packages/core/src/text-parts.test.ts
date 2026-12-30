import { describe, expect, test } from "bun:test";
import { bendProblem, findLetter, readsFromRight, splitLine, type SplitBy } from "./text-parts";

const split = (line: string, by: SplitBy = "letter", tracked = false) =>
  splitLine(line, by, tracked).map(({ from, to }) => line.slice(from, to));

describe("splitting a line", () => {
  test.each<[string, string, string[]]>([
    ["spaces are left out", "a  bc", ["a", "b", "c"]],
    ["an accent stays on its letter", "cafe\u0301s", ["c", "a", "f", "e\u0301", "s"]],
    ["a joined emoji is one part", "a👨‍👩‍👧b", ["a", "👨‍👩‍👧", "b"]],
    ["a flag is one part", "🇬🇧x", ["🇬🇧", "x"]],
    ["joined Arabic moves by the word", "سلام عليكم", ["سلام", "عليكم"]],
    ["a Devanagari cluster is one part", "क्षि", ["क्षि"]],
    ["f pairs stay together", "office fly", ["o", "ffi", "c", "e", "fl", "y"]],
    ["symbols that merge stay together", "a -> b", ["a", "->", "b"]],
    ["a symbol raised by a capital stays with it", "T-shirt", ["T-", "s", "h", "i", "r", "t"]],
    ["Hebrew splits in reading order", "שלום", ["ש", "ל", "ו", "ם"]],
    ["mixed directions move as one", " abc שלום ", ["abc שלום"]],
    ["an empty line has no parts", "", []],
  ])("%s", (_name, line, parts) => {
    expect(split(line)).toEqual(parts);
  });

  test("tracked text has no font joins, but a joined script keeps its own", () => {
    expect(split("fi T-", "letter", true)).toEqual(["f", "i", "T", "-"]);
    expect(split("سلام", "letter", true)).toEqual(["سلام"]);
  });

  test("by word, punctuation goes with its word", () => {
    expect(split("Solve problems, now!", "word")).toEqual(["Solve", "problems,", "now!"]);
  });

  test("only a line wholly right to left reads from the right", () => {
    expect(["שלום עולם", "abc", "abc שלום"].map(readsFromRight)).toEqual([true, false, false]);
  });
});

test("a letter is found alone, by the text before it, and not inside a pair", () => {
  expect(findLetter("moor", "o", false)).toEqual({ from: 1, to: 2 });
  expect(findLetter("moor", "oo", false)).toEqual({ from: 2, to: 3 });
  expect(findLetter("moor", "x", false)).toBeUndefined();
  expect(findLetter("fin", "i", false)).toBeUndefined();
});

describe("text that can bend along a path", () => {
  test.each(["Wimmi", "cafe\u0301 – 24/7 → 👨‍👩‍👧", "Ωμέγα Привет", "東京タワー", "שלום עולם", "ދިވެހި"])(
    "%s",
    (text) => expect(bendProblem(text)).toBeUndefined(),
  );

  test.each<[string, string, string]>([
    ["a line break", "one\ntwo", "its own layer"],
    ["Arabic", "سلام", "use a straight text layer"],
    ["Syriac", "ܫܠܡܐ", "use a straight text layer"],
    ["Mongolian", "ᠮᠣᠩᠭᠣᠯ", "use a straight text layer"],
    ["N'Ko", "ߒߞߏ", "use a straight text layer"],
    ["Adlam", "𞤀𞤣𞤤𞤢𞤥", "use a straight text layer"],
    ["Devanagari", "नमस्ते", "use a straight text layer"],
    ["Bengali", "বাংলা", "use a straight text layer"],
    ["Gurmukhi", "ਪੰਜਾਬੀ", "use a straight text layer"],
    ["Arabic inside Latin", "say سلام", "use a straight text layer"],
    ["Hebrew with Latin", "abc שלום", "split them"],
    ["Hebrew with digits", "שלום 24", "split them"],
  ])("%s is refused with what to do instead", (_name, text, message) => {
    expect(bendProblem(text)).toContain(message);
  });
});
