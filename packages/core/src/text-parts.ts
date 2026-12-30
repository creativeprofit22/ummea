// Splits a line of text into the letters or words that can move on their own.

// Where a part starts and ends in its line, counted as string indexes.
export type TextPart = { from: number; to: number };
export type SplitBy = "letter" | "word";

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

const RTL =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;
const ONLY_RTL =
  /^[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}\p{M}\s]*$/u;
export const readsFromRight = (line: string): boolean => RTL.test(line) && ONLY_RTL.test(line);

// Letters of these scripts change shape with their neighbours.
const CURSIVE =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Mongolian}\p{Script=Nko}\p{Script=Adlam}]/u;
// Letters of these hang from one bar, which a bend would break.
const BARRED = /[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}]/u;
const mixesDirections = (line: string) => RTL.test(line) && !ONLY_RTL.test(line);

// Why a text can't be set letter by letter along a path, and what to do instead.
export function bendProblem(text: string): string | undefined {
  if (/[\r\n]/.test(text)) return "Text on a path is one line; give each line its own layer";
  if (CURSIVE.test(text) || BARRED.test(text))
    return "This script's letters join up, so they can't bend along a path; use a straight text layer with a box";
  if (mixesDirections(text))
    return "Right-to-left letters mixed with other characters can't follow a path; split them into layers, or use a straight text layer with a box";
  return undefined;
}

// Measured on the bundled fonts: symbols that merge with each other, and those that sit higher beside a
// capital or digit.
const SYMBOL = /^[-<>=!|/:.;*+&#~_?(){}[\]%@$–—•→]$/u;
const RAISED = /^[-<>=:*+~(){}[\]@–—•→]$/u;
const TALL = /^[\p{Lu}\p{Nd}]/u;

// Tracking turns the fonts' own joins off, but never those of a script.
function joined(a: string, b: string, tracked: boolean): boolean {
  if (CURSIVE.test(a) && CURSIVE.test(b)) return true;
  if (tracked) return false;
  if (a === "f" && /^[fil]/.test(b)) return true;
  if (SYMBOL.test(a) && SYMBOL.test(b)) return true;
  return (RAISED.test(a) && TALL.test(b)) || (TALL.test(a) && RAISED.test(b));
}

// The parts in reading order, without the spaces between them. A line mixing directions is one part, as
// its letters are not drawn in the order they are written.
export function splitLine(line: string, by: SplitBy, tracked: boolean): TextPart[] {
  if (mixesDirections(line)) {
    const from = line.length - line.trimStart().length;
    return [{ from, to: line.trimEnd().length }];
  }
  const parts: TextPart[] = [];
  let before = "";
  for (const { segment, index } of graphemes.segment(line)) {
    const last = parts.at(-1);
    const space = /^\s+$/u.test(segment);
    if (!space) {
      const to = index + segment.length;
      if (last && before && (by === "word" || joined(before, segment, tracked))) last.to = to;
      else parts.push({ from: index, to });
    }
    before = space ? "" : segment;
  }
  return parts;
}

// The part of text that `letter` names: its first match, or the end of a longer one. Undefined when it is
// not there, or not a part of its own.
export function findLetter(text: string, letter: string, tracked: boolean): TextPart | undefined {
  const at = text.indexOf(letter);
  if (at < 0) return undefined;
  const end = at + letter.length;
  return splitLine(text, "letter", tracked).find((p) => p.to === end && p.from >= at);
}
