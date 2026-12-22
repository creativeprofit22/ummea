// BENCH-6 scoring: claimed misses against the planted ones (.gg/runs/bench-6/truth.json).
// `bun scripts/detail-score.ts --summary` prints totals over every saved agent answer.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type Claim = { seconds: number; x: number; y: number; kind: string };
export type Miss = {
  id: string;
  kinds: string[];
  fromS: number;
  toS: number;
  // Where the shape is on screen while it differs, in percent of the frame.
  path: [number, number][];
};

const TIME_SLACK_S = 0.5;
// Percent of the frame.
const MAX_DISTANCE = 15;

const LINE =
  /^[\s*`>-]*MISS:\s*([\d.]+)\s*s?\s*\|\s*(-?[\d.]+)\s*%?\s*,\s*(-?[\d.]+)\s*%?\s*\|\s*(\w+)/i;

// The agent's answer; null when it has neither a MISS line nor "MISS: none".
export function parseAnswer(text: string): Claim[] | null {
  const lines = text.split(/\r?\n/);
  const claims = lines.flatMap((line) => {
    const m = LINE.exec(line);
    return m
      ? [{ seconds: Number(m[1]), x: Number(m[2]), y: Number(m[3]), kind: m[4]!.toLowerCase() }]
      : [];
  });
  if (claims.length) return claims;
  return lines.some((line) => /^[\s*`>-]*MISS:\s*none\b/i.test(line)) ? [] : null;
}

const KINDS: [RegExp, string][] = [
  [/^missing from the draft/, "missing"],
  [/^rotates in the reference/, "rotation"],
  [/ frames late$/, "late"],
  [/^easing:/, "easing"],
  [/^(travels|moves in the reference)/, "travel"],
];

// compare_reference's own element lines, one claim per difference.
export function parseNotes(text: string): Claim[] {
  return text.split("\n").flatMap((line) => {
    const m = /^([\d.]+) s: .* at (-?\d+),(-?\d+)%: (.+)$/.exec(line);
    if (!m) return [];
    return m[4]!.split("; ").map((part) => ({
      seconds: Number(m[1]),
      x: Number(m[2]),
      y: Number(m[3]),
      kind: KINDS.find(([re]) => re.test(part))?.[1] ?? "other",
    }));
  });
}

// Each planted miss is found once; every other claim, duplicates included, is a false note.
export function score(claims: Claim[], misses: Miss[]) {
  const found = new Set<string>();
  let falseNotes = 0;
  for (const c of claims) {
    const hit = misses.find(
      (m) =>
        !found.has(m.id) &&
        m.kinds.includes(c.kind) &&
        c.seconds >= m.fromS - TIME_SLACK_S &&
        c.seconds <= m.toS + TIME_SLACK_S &&
        m.path.some(([x, y]) => Math.hypot(x - c.x, y - c.y) <= MAX_DISTANCE),
    );
    if (hit) found.add(hit.id);
    else falseNotes++;
  }
  return { found: [...found].sort(), falseNotes };
}

export function summarise(answers: string[], misses: Miss[]): string {
  const parsed = answers.map(parseAnswer);
  const scored = parsed.map((claims) => score(claims ?? [], misses));
  const noteSet = (claims: Claim[] | null) =>
    claims === null
      ? "unreadable"
      : claims
          .map((c) => `${c.seconds}|${c.x},${c.y}|${c.kind}`)
          .sort()
          .join("\n");
  return [
    `answers: ${answers.length}`,
    `unreadable: ${parsed.filter((p) => p === null).length}`,
    `answers with every planted miss found: ${scored.filter((s) => s.found.length === misses.length).length}`,
    ...misses.map((m) => `found ${m.id}: ${scored.filter((s) => s.found.includes(m.id)).length}`),
    `false notes: ${scored.reduce((n, s) => n + s.falseNotes, 0)}`,
    `different note sets: ${new Set(parsed.map(noteSet)).size}`,
  ].join("\n");
}

export const RUN_DIR = resolve(import.meta.dir, "../.gg/runs/bench-6");
export const readTruth = (): Miss[] =>
  JSON.parse(readFileSync(join(RUN_DIR, "truth.json"), "utf8")).misses;

if (import.meta.main && process.argv.includes("--summary")) {
  const dir = join(RUN_DIR, "answers");
  const names = existsSync(dir) ? readdirSync(dir).sort() : [];
  const read = (name: string) =>
    readdirSync(join(dir, name))
      .sort()
      .map((file) => readFileSync(join(dir, name, file), "utf8"));
  const misses = readTruth();
  for (const name of names) console.log(`${name}\n${summarise(read(name), misses)}\n`);
  console.log(`all\n${summarise(names.flatMap(read), misses)}`);
}
