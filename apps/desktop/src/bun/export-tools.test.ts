// What export_video asks render() for and what it does with the file. render() is faked here; the
// real encode is covered in video-tools.test.ts and the crop's pixels in render-frame.test.ts.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { ToolReturn } from "@ummea/agent";
import { DEFAULT_STYLE_PRESET, FITS, type Project, type Track } from "@ummea/core";
import type { z } from "zod";
import { createExportTool } from "./export-tools";
import { openJournal, type Journal } from "./journal";
import * as renderModule from "./render";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const [PROJECT, SEQ, EMPTY] = [id(99), id(10), id(11)];

const captions: Track = {
  id: id(20),
  kind: "caption",
  items: [{ id: id(30), kind: "caption", range: { in: t(0), out: t(45) }, text: "Hi." }],
};
const sequence = (sequenceId: string, tracks: Track[]): Project["sequences"][number] => ({
  id: sequenceId,
  name: "S",
  rate: { numerator: 30, denominator: 1 },
  width: 160,
  height: 90,
  audioSampleRate: 48_000,
  tracks,
});
const project: Project = {
  id: PROJECT,
  name: "Demo",
  assets: [],
  sequences: [sequence(SEQ, [captions]), sequence(EMPTY, [])],
  activeSequenceId: SEQ,
};

let dir: string;
let folder: string;
let journal: Journal;
let render: ReturnType<typeof spyOn<typeof renderModule, "render">>;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ummea-export-tools-"));
  journal = openJournal(":memory:");
});
afterAll(() => {
  journal.close();
  rmSync(dir, { recursive: true, force: true });
});

type Rendered = Awaited<ReturnType<typeof renderModule.render>>;
beforeEach(() => {
  folder = mkdtempSync(join(dir, "project-"));
  render = spyOn(renderModule, "render").mockImplementation(async (_project, _id, options) => {
    await Bun.write(options.outPath, "video");
    return { width: 160, height: 90, encoder: "libx264", ms: 12, notes: [] } as unknown as Rendered;
  });
});
afterEach(() => render.mockRestore());

const exportTool = (projectFolder: string | null = folder) =>
  createExportTool(
    {
      journal,
      projectId: PROJECT,
      runId: "run",
      appDataDir: join(folder, "app"),
      toolsDir: "tools",
      cacheDir: "cache",
      getKey: async () => null,
      log: () => {},
      projectFolder,
    },
    { load: () => ({ project, revision: 0 }), styleOf: () => DEFAULT_STYLE_PRESET },
  );

// Parses the arguments first, as the tool server does, so defaults apply.
async function call(args: unknown, tool = exportTool(), signal = new AbortController().signal) {
  const result = (await tool.execute(tool.parameters.parse(args), { signal })) as ToolReturn;
  return typeof result === "string" ? { content: result, isError: false } : result;
}
const exported = () => readdirSync(join(folder, "exports")).sort();

test("without an aspect it exports the sequence's own size, at export quality", async () => {
  const { signal } = new AbortController();
  const result = await call({}, exportTool(), signal);
  const base = join(folder, "exports", "Demo-160x90");
  expect(result.content).toBe(
    `Exported ${base}.mp4, 160x90, 1.5 s, libx264, in 12 ms. Captions: ${base}.srt.`,
  );
  const [, sequenceId, options] = render.mock.calls[0]!;
  expect(sequenceId).toBe(SEQ);
  expect(options).toMatchObject({ quality: "export", style: DEFAULT_STYLE_PRESET });
  expect(options.signal).toBe(signal);
  expect(options).not.toHaveProperty("frame");
  // Rendered beside the final file under a hidden name, then moved into place.
  expect(dirname(options.outPath)).toBe(join(folder, "exports"));
  expect(basename(options.outPath)).toMatch(/^\..+\.part\.mp4$/);
  expect(exported()).toEqual(["Demo-160x90.mp4", "Demo-160x90.srt"]);
});

test("an aspect crops by default and leaves the centre focus to the render plan", async () => {
  await call({ aspect: "9:16" });
  expect(render.mock.calls[0]![2].frame).toEqual({ aspect: "9:16", fit: "crop" });
  expect(exported()).toContain("Demo-9x16.mp4");
});

test("every fit mode and a given focus reach the render", async () => {
  const focus = { xPermille: 0, yPermille: 1000 };
  for (const fit of FITS) await call({ aspect: "1:1", fit, focus });
  expect(render.mock.calls.map(([, , options]) => options.frame)).toEqual(
    FITS.map((fit) => ({ aspect: "1:1", fit, focus })),
  );
});

test("unknown aspects, unknown fits and a focus outside the frame are rejected", () => {
  const parameters = exportTool().parameters as z.ZodType;
  const accepts = (args: unknown) => parameters.safeParse(args).success;
  expect(accepts({ aspect: "9:16", focus: { xPermille: 1000, yPermille: 0 } })).toBe(true);
  expect(accepts({ aspect: "3:2" })).toBe(false);
  expect(accepts({ aspect: "9:16", fit: "stretch" })).toBe(false);
  expect(accepts({ aspect: "9:16", focus: { xPermille: 1001, yPermille: 0 } })).toBe(false);
});

test("names are made safe for the file system and stay inside the exports folder", async () => {
  await call({ name: '../a<b>:"c".' });
  await call({ name: "..." });
  expect(exported()).toEqual(["a-b-c-.mp4", "a-b-c-.srt", "export.mp4", "export.srt"]);
});

test("a leftover .srt alone also moves the export to the next free name", async () => {
  const exportsDir = join(folder, "exports");
  mkdirSync(exportsDir);
  await Bun.write(join(exportsDir, "cut.srt"), "mine");
  await call({ name: "cut" });
  await call({ name: "cut" });
  expect(exported()).toEqual(["cut-2.mp4", "cut-2.srt", "cut-3.mp4", "cut-3.srt", "cut.srt"]);
  expect(readFileSync(join(exportsDir, "cut.srt"), "utf8")).toBe("mine");
});

test("a project without its own folder exports under the app's data folder", async () => {
  const result = await call({ name: "cut" }, exportTool(null));
  const path = join(folder, "app", "exports", PROJECT, "cut.mp4");
  expect(result.content).toStartWith(`Exported ${path},`);
  expect(existsSync(path)).toBe(true);
});

test("an empty sequence is refused before anything is rendered or created", async () => {
  const result = await call({ sequenceId: EMPTY });
  expect(result.isError).toBe(true);
  expect(result.content).toBe(`Sequence ${EMPTY} is empty. Add items with edit_timeline.`);
  expect(render).not.toHaveBeenCalled();
  expect(existsSync(join(folder, "exports"))).toBe(false);
});

test("a failed render is reported and writes no captions", async () => {
  render.mockRejectedValue(new Error("encoder broke"));
  expect(await call({})).toEqual({ content: "encoder broke", isError: true });
  expect(exported()).toEqual([]);
});

test("when the finished file can't be moved into place, the partial file is removed", async () => {
  const rename = spyOn(fs, "renameSync").mockImplementation(() => {
    throw new Error("file is locked");
  });
  try {
    expect(await call({})).toEqual({ content: "file is locked", isError: true });
  } finally {
    rename.mockRestore();
  }
  expect(render).toHaveBeenCalledTimes(1);
  expect(exported()).toEqual([]);
});

test("an export may run for hours before the tool server gives up on it", () => {
  // Exports took up to 6x the video's length, so 3 hours covers a 30-minute video.
  expect(exportTool().timeoutMs).toBe(3 * 60 * 60_000);
});

test("captions that can't be saved don't hide the finished video", async () => {
  const write = spyOn(fs, "writeFileSync").mockImplementation(() => {
    throw new Error("ENOSPC: no space left on device");
  });
  try {
    const result = await call({ name: "full" });
    expect(result.isError).toBe(false);
    expect(result.content).toStartWith(`Exported ${join(folder, "exports", "full.mp4")}`);
    expect(result.content).toContain(
      "The video is complete, but its captions file wasn't saved (ENOSPC: no space left on device).",
    );
    expect(result.content).not.toContain("Captions:");
  } finally {
    write.mockRestore();
  }
  expect(exported()).toEqual(["full.mp4"]);
});
