import { describe, expect, test } from "bun:test";
import {
  detailName,
  parseAnswer,
  parseNotes,
  score,
  succeeded,
  summarise,
  type Miss,
} from "./detail-score";

const misses: Miss[] = [
  { id: "late", kinds: ["late"], fromS: 0, toS: 1, path: [[66, 50]] },
  { id: "gone", kinds: ["missing"], fromS: 2, toS: 6, path: [[45, 80]] },
];

describe("detail score", () => {
  test("reads MISS lines, a none answer, and rejects prose", () => {
    expect(parseAnswer("notes:\n- MISS: 0.0s | 66%,50% | Late")).toEqual([
      { seconds: 0, x: 66, y: 50, kind: "late" },
    ]);
    expect(parseAnswer("MISS: none")).toEqual([]);
    expect(parseAnswer("All looks fine.")).toBeNull();
  });

  test("counts an unreadable MISS line beside a good one as a false note", () => {
    const good = "MISS: 0 | 66,50 | late";
    const mixed = `${good}\nMISS: 0.0-1.0 | 66,50 | late`;
    expect(score(parseAnswer(mixed)!, misses)).toEqual({ found: ["late"], falseNotes: 1 });
    expect(score(parseAnswer("MISS: none\nMISS: 1.0 sec | 5,5 | late")!, misses).falseNotes).toBe(
      1,
    );
    expect(summarise([good, mixed], misses)).toContain("different note sets: 2");
  });

  test("matches by kind, time and position; duplicates and strays are false", () => {
    const claims = parseAnswer(
      [
        "MISS: 0 | 66,50 | late",
        "MISS: 0 | 66,50 | late",
        "MISS: 2 | 45,80 | rotation",
        "MISS: 9 | 45,80 | missing",
        "MISS: 3 | 5,5 | missing",
        "MISS: 6.4 | 50,75 | missing",
      ].join("\n"),
    )!;
    expect(score(claims, misses)).toEqual({ found: ["gone", "late"], falseNotes: 4 });
  });

  test("reads the tool's own lines, one claim per difference", () => {
    const line =
      "0.0 s: cyan 30x40% shape at 66,50%: appears 30 frames late; differs, check frames";
    expect(parseNotes(`Elements (advice only):\n${line}`).map((c) => c.kind)).toEqual([
      "late",
      "other",
    ]);
  });

  test("a tool result counts as success unless it is an error", () => {
    expect(succeeded("Elements (advice only):")).toBe(true);
    expect(succeeded({ content: "ok" })).toBe(true);
    expect(succeeded({ content: "no draft", isError: true })).toBe(false);
  });

  test("summarises found, false notes and distinct note sets", () => {
    const out = summarise(["MISS: 0 | 66,50 | late", "MISS: 0 | 66,50 | late", "eh"], misses);
    expect(out).toContain("answers with every planted miss found: 0");
    expect(out).toContain("found late: 2");
    expect(out).toContain("unreadable: 1");
    expect(out).toContain("different note sets: 2");
  });
});

test("a malformed --detail flag is refused, not read as the default task", () => {
  expect(detailName(["--check-sign-in"])).toBeUndefined();
  expect(detailName(["--detail=a"])).toBe("a");
  for (const args of [["--detail"], ["--detail="], ["--detail", "a"]])
    expect(detailName(args)).toBeNull();
});
