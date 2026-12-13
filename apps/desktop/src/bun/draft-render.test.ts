import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_STYLE_PRESET, type Project, type Sequence } from "@ummea/core";
import { createDraftRenderer, draftName } from "./draft-render";
import type { Snapshot } from "./journal";

const work = mkdtempSync(join(tmpdir(), "ummea-draft-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

test("a style.mix change at the same revision names a different draft", async () => {
  const sequence = { id: "seq", width: 1920, height: 1080 } as Sequence;
  const quiet = {
    ...DEFAULT_STYLE_PRESET,
    mix: { ...DEFAULT_STYLE_PRESET.mix, integratedLufs: -23 },
  };
  const renderer = (style: typeof DEFAULT_STYLE_PRESET) =>
    createDraftRenderer({
      load: () => ({ project: {} as Project, revision: 3 }) as Snapshot,
      pickSequence: () => sequence,
      appDataDir: work,
      projectId: "p",
      toolsDir: work,
      log: () => {},
      style,
    });
  const dir = join(work, "drafts", "p");
  mkdirSync(dir, { recursive: true });
  // Both drafts already exist, so no FFmpeg run is needed to read their paths.
  for (const style of [DEFAULT_STYLE_PRESET, quiet])
    writeFileSync(join(dir, `${draftName(3, "seq", style)}.mp4`), "");
  const signal = new AbortController().signal;
  const a = await renderer(DEFAULT_STYLE_PRESET)(undefined, signal);
  const b = await renderer(quiet)(undefined, signal);
  expect(a.path).not.toBe(b.path);
  expect(a.ms).toBeNull();
  expect(draftName(3, "seq", DEFAULT_STYLE_PRESET)).toBe(draftName(3, "seq", DEFAULT_STYLE_PRESET));
});
