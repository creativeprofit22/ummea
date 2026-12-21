import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "@ummea/core";
import { probeMedia, runFfmpeg } from "./ffmpeg";
import { openJournal, StaleRevisionError, type Journal } from "./journal";
import { createProjectStore, importMedia, type ProjectStore } from "./projects";
import { resolveTools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let dir: string;
let journal: Journal;
let store: ProjectStore;
const lines: string[] = [];
const log = (line: string) => lines.push(line);
let clip: string;
let tone: string;
let still: string;

beforeAll(async () => {
  const tools = await resolveTools(DEFAULT_BUILD, toolsDir);
  dir = mkdtempSync(join(tmpdir(), "ummea-projects-"));
  clip = join(dir, "clip.mp4");
  tone = join(dir, "tone.wav");
  still = join(dir, "still.png");
  const make = (args: string[], out: string) =>
    runFfmpeg(tools.ffmpeg, ["-y", ...args, out], { label: "fixture" });
  await Promise.all([
    make(
      // prettier-ignore
      [
        "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
        "-t", "1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-shortest",
      ],
      clip,
    ),
    make(["-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000", "-t", "0.5"], tone),
    make(["-f", "lavfi", "-i", "testsrc2=s=64x32", "-frames:v", "1"], still),
  ]);
  journal = openJournal(":memory:");
  store = createProjectStore({
    journal,
    projectsDir: join(dir, "projects"),
    probe: (path) => probeMedia(tools.ffprobe, path),
    log,
  });
});
afterAll(() => {
  journal.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("project store", () => {
  test("create makes a folder and one sequence with a video and an audio track", () => {
    const made = store.create("My Trip!");
    expect(existsSync(made.folder)).toBe(true);
    expect(made.folder).toContain(`my-trip-${made.project.id.slice(0, 8)}`);
    const [sequence] = made.project.sequences;
    expect(made.project.activeSequenceId).toBe(sequence!.id);
    expect(sequence!.tracks.map((t) => t.kind)).toEqual(["video", "audio"]);
    expect(store.create().project.name).toMatch(/^Untitled \d{4}-\d{2}-\d{2}$/);
  });

  test("open returns the folder and moves the project to the top of the list", async () => {
    const a = store.create("A");
    store.create("B");
    await Bun.sleep(2);
    expect(store.open(a.project.id)).toMatchObject({ folder: a.folder, revision: 0 });
    expect(store.listRecent()[0]).toMatchObject({ id: a.project.id, name: "A" });
  });

  test("rename is one undoable step", () => {
    const { project } = store.create("Old");
    expect(store.rename(project.id, "New", 0).project.name).toBe("New");
    expect(journal.undo(project.id, 1).project.name).toBe("Old");
  });

  test("import probes media, undo removes it, re-import reuses it", async () => {
    const { project } = store.create("Import");
    const missing = join(dir, "missing.mp4");
    const junk = join(dir, "junk.mp4");
    writeFileSync(junk, "not media");
    const result = await store.import(project.id, [clip, tone, still, missing, "rel.mp4", junk]);
    expect(result.revision).toBe(1);
    const byName = Object.fromEntries(result.added.map((a) => [a.name, a]));
    expect(byName["clip.mp4"]).toMatchObject({ media: "video", width: 160, height: 90 });
    expect(byName["clip.mp4"]!.durationUs).toBeGreaterThan(900_000);
    expect(byName["tone.wav"]).toMatchObject({ media: "audio" });
    expect(byName["tone.wav"]!.durationUs).toBeGreaterThan(400_000);
    expect(byName["still.png"]).toMatchObject({ media: "image" });
    expect(byName["still.png"]!.durationUs).toBeUndefined();
    expect(result.failed.map((f) => [f.path, f.reason.slice(0, 30)])).toEqual([
      [missing, "file not found"],
      ["rel.mp4", "media path must be absolute: r"],
      [junk, expect.any(String)],
    ]);
    expect(journal.load(project.id).project.assets).toHaveLength(3);
    expect(journal.history(project.id).at(-1)).toMatchObject({
      label: "import 3 files",
      actor: "user",
    });
    expect(lines.some((l) => /^import done in \d+ ms/.test(l))).toBe(true);

    const again = await store.import(project.id, [clip]);
    expect(again).toMatchObject({ revision: 1, added: [], failed: [] });
    expect(again.reused.map((a) => a.id)).toEqual([byName["clip.mp4"]!.id]);

    expect(journal.undo(project.id, 1).project.assets).toEqual([]);
  });

  test("two imports of the same file at once add it once; the later one fails as stale", async () => {
    const { project } = store.create("Race");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const probe = async () => {
      await gate;
      return { durationUs: 1_000_000, video: { width: 160, height: 90 }, audio: [] } as never;
    };
    const run = () =>
      importMedia({ journal, projectId: project.id, paths: [clip], probe, actor: "user", log });
    const both = Promise.allSettled([run(), run()]);
    release();
    const [first, second] = await both;
    expect(first).toMatchObject({ status: "fulfilled", value: { revision: 1 } });
    expect(second.status).toBe("rejected");
    expect((second as PromiseRejectedResult).reason).toBeInstanceOf(StaleRevisionError);
    expect(journal.load(project.id).project.assets).toHaveLength(1);
  });

  test("import stores a stock source on the new asset", async () => {
    const { project } = store.create("Stock");
    const source = {
      provider: "pixabay" as const,
      id: "42",
      pageUrl: "https://pixabay.com/videos/id-42/",
      creator: "Ann",
      licence: "Pixabay Content License",
    };
    const probe = async () =>
      ({ durationUs: 1_000_000, video: { width: 160, height: 90 }, audio: [] }) as never;
    const opts = {
      journal,
      projectId: project.id,
      paths: [clip],
      probe,
      actor: "agent",
      log,
    } as const;
    const result = await importMedia({ ...opts, source });
    expect(result.added[0]!.source).toEqual(source);
    expect(journal.load(project.id).project.assets[0]!.source).toEqual(source);
  });

  test("a probe that rejects with a non-Error keeps its reason", async () => {
    const { project } = store.create("Odd");
    const probe = () => Promise.reject("ffprobe said no\nmore detail");
    const result = await importMedia({
      journal,
      projectId: project.id,
      paths: [clip],
      probe,
      actor: "user",
      log,
    });
    expect(result.failed).toEqual([{ path: clip, reason: "ffprobe said no" }]);
  });

  test("a Lottie .json imports as a lottie asset without FFmpeg; other JSON fails", async () => {
    const { project } = store.create("Lottie");
    const fx = resolve(import.meta.dir, "fixtures/lottie-square.json");
    const junk = join(dir, "junk.json");
    writeFileSync(junk, '{"hello": 1}');
    const probe = () => Promise.reject(new Error("probed"));
    const result = await importMedia({
      journal,
      projectId: project.id,
      paths: [fx, junk],
      probe,
      actor: "user",
      log,
    });
    expect(result.added).toMatchObject([
      {
        name: "lottie-square.json",
        media: "lottie",
        durationUs: 1_000_000,
        width: 100,
        height: 100,
      },
    ]);
    expect(result.failed).toEqual([{ path: junk, reason: "not a Lottie animation" }]);
    expect(journal.load(project.id).project.assets[0]).toMatchObject({ media: "lottie" });
  });
});
