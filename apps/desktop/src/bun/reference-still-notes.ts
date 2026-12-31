// The words for what changes in place: the list draft_look gives, and the differences compare_reference names.
import type { Box } from "./reference-elements";
import type { Covered, InPlace, StillReading } from "./reference-still";

// Said when no range was given, so silence isn't taken for stillness.
export const IN_PLACE_UNREAD = "drift after landing, colour travel, background change (pass range)";
const MAX_LISTED = 6;
const MAX_REASONS = 6;

const reasonsText = (notRead: string[]) => {
  const more = notRead.length - MAX_REASONS;
  return [...notRead.slice(0, MAX_REASONS), ...(more > 0 ? [`${more} more`] : [])].join("; ");
};
type Smallest = StillReading["smallest"];
const smallestText = ({ drift, colour, background }: Smallest) =>
  `smaller than drift ${drift} permille, colour ${colour} or background ${background} levels can't be seen`;
// Limit by limit: two sides can share the colour limit and still differ in the background one.
const coarser = (a: Smallest, b: Smallest): Smallest => ({
  drift: Math.max(a.drift, b.drift),
  colour: Math.max(a.colour, b.colour),
  background: Math.max(a.background, b.background),
});

const area = ([x0, y0, x1, y1]: Box) => (x1 - x0) * (y1 - y0);

// The biggest first, taking the three kinds in turn so none crowds out the others.
export function listInPlace(still: StillReading): {
  inPlace: InPlace[];
  moreInPlace?: number;
  notRead: string;
} {
  const kinds = (["drift", "colour", "background"] as const).map((kind) =>
    still.inPlace.filter((n) => n.kind === kind).sort((a, b) => area(b.box) - area(a.box)),
  );
  const turns = kinds.flatMap((list) => list.map((note, turn) => ({ note, turn })));
  const kept = turns.sort((a, b) => a.turn - b.turn).slice(0, MAX_LISTED);
  const more = still.inPlace.length - kept.length;
  return {
    inPlace: kept.map((k) => k.note).sort((a, b) => a.fromS - b.fromS),
    ...(more > 0 && { moreInPlace: more }),
    notRead: [
      ...(still.notRead.length ? [reasonsText(still.notRead)] : []),
      smallestText(still.smallest),
    ].join("; "),
  };
}

const across = ["left", "centre", "right"];
const down = ["top", "middle", "bottom"];
function placeName([x0, y0, x1, y1]: Box): string {
  if (x1 - x0 >= 800 && y1 - y0 >= 800) return "whole frame";
  const third = (v: number) => Math.min(2, Math.floor((v * 3) / 1000));
  const [col, row] = [third((x0 + x1) / 2), third((y0 + y1) / 2)];
  const [x, y] = [x1 - x0 >= 800 ? "" : across[col]!, y1 - y0 >= 800 ? "" : down[row]!];
  return x === "centre" && y === "middle" ? "centre" : [y, x].filter(Boolean).join(" ");
}

type Drift = Extract<InPlace, { kind: "drift" }>;
function driftWords(d: Drift): string {
  const parts: string[] = [];
  if (Math.abs(d.sizePercent) >= 0.3)
    parts.push(`${d.sizePercent < 0 ? "shrinks" : "grows"} ${Math.abs(d.sizePercent)}%`);
  const [x, y] = d.shift;
  if (Math.abs(x) >= 1) parts.push(`slides ${Math.abs(x)} permille ${x < 0 ? "left" : "right"}`);
  if (Math.abs(y) >= 1) parts.push(`slides ${Math.abs(y)} permille ${y < 0 ? "up" : "down"}`);
  if (Math.abs(d.turn) >= 0.2) parts.push(`turns ${d.turn} degrees`);
  return `${parts.join(", ") || "drifts slightly"}${d.afterLanding ? " after landing" : ""}`;
}
function words(note: InPlace): string {
  if (note.kind === "drift") return driftWords(note);
  const colours = `${note.from} to ${note.to}`;
  if (note.kind === "background")
    return `background goes ${colours}${note.share < 0.5 ? ` on ${Math.round(note.share * 100)}% of it` : ""}`;
  return `colour ${note.how} (${colours})`;
}
const HOLDS = { drift: "holds still", colour: "keeps its colours", background: "stays the same" };

const shared = (a: Box, b: Box) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? (w * h) / Math.max(1, Math.min(area(a), area(b))) : 0;
};
// Same place, for at least half of the time `a` takes.
const covers = (a: Covered, b: Covered) =>
  a.kind === b.kind &&
  shared(a.box, b.box) >= 0.3 &&
  Math.min(a.toS, b.toS) - Math.max(a.fromS, b.fromS) >= 0.5 * (a.toS - a.fromS);

const rgbOf = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const colourGap = (a: string, b: string) => {
  const to = rgbOf(b);
  return Math.hypot(...rgbOf(a).map((v, k) => v - to[k]!));
};
function alike(a: InPlace, b: InPlace): boolean {
  if (a.kind === "drift" && b.kind === "drift")
    return (
      Math.abs(a.sizePercent - b.sizePercent) < 0.7 &&
      Math.hypot(a.shift[0] - b.shift[0], a.shift[1] - b.shift[1]) < 3 &&
      Math.abs(a.turn - b.turn) < 0.5
    );
  if (a.kind === "colour" && b.kind === "colour") return a.how === b.how;
  if (a.kind === "background" && b.kind === "background")
    return colourGap(a.from, b.from) < 40 && colourGap(a.to, b.to) < 40;
  return false;
}

// Plain differences between two readings of the same stretch, both on the reference's clock. Nothing is
// claimed where either side wasn't read; `frameAt` turns seconds into draft frames, and `unreadToo` holds
// the caller's own reasons for what wasn't read.
export function compareInPlace(
  ref: StillReading,
  draft: StillReading,
  frameAt: (s: number) => number,
  unreadToo: string[] = [],
): string[] {
  const lines: { size: number; fromS: number; text: string }[] = [];
  const unread: string[] = [];
  const where = (n: InPlace) => `Frames ${frameAt(n.fromS)}-${frameAt(n.toS)}, ${placeName(n.box)}`;
  const told = new Set<InPlace>();
  const side = (mine: StillReading, theirs: StillReading, names: [string, string]) => {
    for (const note of mine.inPlace) {
      if (told.has(note)) continue;
      const add = (text: string) =>
        lines.push({ size: area(note.box), fromS: note.fromS, text: `${where(note)}: ${text}` });
      const twin = theirs.inPlace.find((n) => covers(note, n) || covers(n, note));
      if (twin) {
        told.add(twin);
        if (!alike(note, twin)) add(`${names[0]} ${words(note)}; ${names[1]} ${words(twin)}.`);
      } else if (theirs.read.some((c) => covers(note, c))) {
        add(`${names[0]} ${words(note)}; ${names[1]} ${HOLDS[note.kind]}.`);
      } else unread.push(`${where(note)}: ${names[0]} ${words(note)}, not read in ${names[1]}`);
    }
  };
  side(ref, draft, ["the reference", "ours"]);
  side(draft, ref, ["ours", "the reference"]);
  const kept = lines.sort((a, b) => b.size - a.size).slice(0, MAX_LISTED);
  const more = lines.length - kept.length;
  const texts = kept.sort((a, b) => a.fromS - b.fromS).map((l) => `- ${l.text}`);
  if (more) texts.push(`- ${more} more not listed.`);
  const missing = [
    ...unreadToo,
    ...(unread.length ? [reasonsText(unread)] : []),
    ...(ref.notRead.length ? [`the reference: ${reasonsText(ref.notRead)}`] : []),
    ...(draft.notRead.length ? [`ours: ${reasonsText(draft.notRead)}`] : []),
    smallestText(coarser(ref.smallest, draft.smallest)),
  ];
  return [
    "Changes in place (advice only):",
    ...(texts.length ? texts : ["- no differences in what was read"]),
    `Not read: ${missing.join(". ")}.`,
  ];
}
