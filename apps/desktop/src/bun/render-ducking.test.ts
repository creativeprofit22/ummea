// Calibrated ducking end to end: a quiet voice still dips the music by the asked depth.
// The note cases live in render-ducking-notes.test.ts.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { render } from "./render";
import { id, project, toolsDir, useDuckingFixtures, workDir } from "./render-ducking-fixtures";

useDuckingFixtures();

test("a quiet voice dips the music by the asked depth, within 2 dB, with no note", async () => {
  // Side by side: the two renders are independent and this file is a long pole under --parallel.
  const runs = await Promise.all(
    [6, 14].map(async (depth) => {
      const lines: string[] = [];
      const result = await render(project(depth), id(10), {
        quality: "draft",
        outPath: join(workDir(), `duck${depth}.mp4`),
        toolsDir,
        log: (l) => lines.push(l),
      });
      return { depth, lines, result };
    }),
  );
  for (const { depth, lines, result } of runs) {
    const line = lines.find((l) => l.startsWith("ducking "))!;
    const [, dip, asked, passes] = line.match(/dip (-?[\d.]+) dB \(asked (\d+)\).*, (\d) pass/)!;
    expect(Number(asked)).toBe(depth);
    expect(Math.abs(Number(dip) - depth)).toBeLessThanOrEqual(2);
    // -28 dBFS speech sits well under the -18 dBFS reference, so one pass is never enough.
    expect(Number(passes)).toBeGreaterThan(1);
    expect(result.notes).toEqual([]);
  }
}, 60_000);
