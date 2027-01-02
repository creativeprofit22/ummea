import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "@ummea/core";
import { soundMeasurer, soundText } from "./clip-sound";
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
const measureSound = async () => null;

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
    measureSound: soundMeasurer(toolsDir, log),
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
      importMedia({
        journal,
        projectId: project.id,
        paths: [clip],
        probe,
        measureSound,
        actor: "user",
        log,
      });
    const both = Promise.allSettled([run(), run()]);
    release();
    const [first, second] = await both;
    expect(first).toMatchObject({ status: "fulfilled", value: { revision: 1 } });
    expect(second.status).toBe("rejected");
    expect((second as PromiseRejectedResult).reason).toBeInstanceOf(StaleRevisionError);
    expect(journal.load(project.id).project.assets).toHaveLength(1);
  });

  test("import says how loud each clip's own sound is, and never fails over it", async () => {
    const { project } = store.create("Sounds");
    const named = (name: string) => join(dir, name);
    const { ffmpeg } = await resolveTools(DEFAULT_BUILD, toolsDir);
    const picture = ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1"];
    const pair = (graph: string) => [...picture, "-f", "lavfi", "-i", graph, "-shortest"];
    const files = {
      "silent-track.mp4": pair("anullsrc=r=48000:cl=stereo"),
      "hiss.mp4": pair("anoisesrc=r=48000:a=0.0003:seed=1"),
      "no-track.mp4": picture,
    };
    await Promise.all(
      Object.entries(files).map(([name, args]) =>
        runFfmpeg(ffmpeg, ["-y", ...args, named(name)], { label: "fixture" }),
      ),
    );
    const paths = [clip, tone, still, ...Object.keys(files).map(named)];
    const { added } = await store.import(project.id, paths);
    const sound = Object.fromEntries(added.map((a) => [a.name, a.soundLufs]));
    expect(sound["clip.mp4"]).toBeWithin(-30, -10);
    expect(sound["tone.wav"]).toBeWithin(-30, -10);
    expect(sound).toMatchObject({ "silent-track.mp4": null, "hiss.mp4": null });
    expect(sound).toMatchObject({ "no-track.mp4": null, "still.png": undefined });
    expect(added.map((a) => soundText(a))).toEqual([
      expect.stringMatching(/^own sound -\d+(\.\d)? LUFS$/),
      expect.stringMatching(/^-\d+(\.\d)? LUFS$/),
      "",
      "silent",
      "silent",
      "silent",
    ]);
    const saved = journal.load(project.id).project.assets;
    expect(saved.map((a) => a.soundLufs)).toEqual(added.map((a) => a.soundLufs));

    const other = store.create("Unheard").project;
    const unheard = await importMedia({
      journal,
      projectId: other.id,
      paths: [clip],
      probe: async () => ({ durationUs: 1_000_000, video: null, audio: [{ index: 0 }] }),
      measureSound: () => Promise.reject(new Error("too long")),
      actor: "user",
      log,
    });
    expect(unheard.failed).toEqual([]);
    expect(soundText(unheard.added[0]!)).toBe("sound not measured");
    // Listened to again when it is imported again.
    const { reused } = await store.import(other.id, [clip]);
    expect(reused[0]!.soundLufs).toBe(sound["clip.mp4"]!);
  });

  test("running out of listening time still imports every file", async () => {
    const paths = Array.from({ length: 5 }, (_, i) => join(dir, `slow-${i}.wav`));
    for (const path of paths) writeFileSync(path, "slow");
    const run = async (soundsTotalMs: number) => {
      const { project } = store.create("Slow");
      const result = await importMedia({
        journal,
        projectId: project.id,
        paths,
        probe: async () => ({ durationUs: 1_000_000, video: null, audio: [{ index: 0 }] }),
        measureSound: async () => {
          await Bun.sleep(300);
          return -20;
        },
        soundsTotalMs,
        actor: "agent",
        log,
      });
      expect(result.failed).toEqual([]);
      expect(journal.load(project.id).project.assets).toHaveLength(5);
      return result.added.map((a) => soundText(a));
    };
    const missed = "sound not measured";
    expect(await run(0)).toEqual(Array(5).fill(missed));
    // Readings already started are kept; the files after them are not reached.
    expect(await run(200)).toEqual([...Array(3).fill("-20 LUFS"), missed, missed]);
    expect(lines).toContain("clip sound of 2 files not measured: out of time");
  });

  test("an edit made while a clip is listened to keeps both", async () => {
    const { project } = store.create("Long clip");
    const result = await importMedia({
      journal,
      projectId: project.id,
      paths: [clip],
      probe: async () => ({ durationUs: 1_000_000, video: null, audio: [{ index: 0 }] }),
      measureSound: async () => {
        store.rename(project.id, "Renamed", 0);
        return -20;
      },
      actor: "user",
      log,
    });
    expect(result.revision).toBe(2);
    const now = journal.load(project.id).project;
    expect([now.name, now.assets.length]).toEqual(["Renamed", 1]);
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
      measureSound,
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
      measureSound,
      actor: "user",
      log,
    });
    expect(result.failed).toEqual([{ path: clip, reason: "ffprobe said no" }]);
  });

  test("an SVG whose picture can't be probed fails under its given path, without a note", async () => {
    const { project } = store.create("SVG");
    const drawing = (path: string, side: number) => {
      writeFileSync(
        path,
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="2" width="${side}" height="${side}"/></svg>`,
      );
      return path;
    };
    mkdirSync(join(dir, "copy"));
    const good = drawing(join(dir, "good.svg"), 20);
    const bad = drawing(join(dir, "bad.svg"), 10);
    const copy = drawing(join(dir, "copy", "bad.svg"), 10);
    const add = (paths: string[], fails: (path: string) => boolean) =>
      importMedia({
        journal,
        projectId: project.id,
        paths,
        measureSound,
        probe: async (path) => {
          if (fails(path)) throw new Error("ffprobe said no");
          return { durationUs: null, video: { width: 2048, height: 2048 }, audio: [] } as never;
        },
        mediaDir: join(dir, "svg-media"),
        actor: "user",
        log,
      });
    const reason = "ffprobe said no";

    expect(await add([bad], () => true)).toMatchObject({
      added: [],
      failed: [{ path: bad, reason }],
      notes: [],
    });

    const mixed = await add([good, bad, copy], (path) => path.includes("bad-"));
    expect(mixed.added.map((a) => a.name)).toEqual(["good.svg"]);
    expect(mixed.failed).toEqual([
      { path: bad, reason },
      { path: copy, reason },
    ]);
    expect(mixed.notes).toEqual([expect.stringMatching(/^good\.svg: /)]);

    const again = await add([good], () => true);
    expect(again.reused).toHaveLength(1);
    expect(again.notes).toEqual(mixed.notes);
  });

  test("a stop between SVGs ends the import: no more are drawn and nothing is added", async () => {
    const { project, revision } = store.create("Stopped");
    const mediaDir = join(dir, "stopped-media");
    const paths = ["one", "two", "three"].map((name) => {
      const path = join(dir, `${name}.svg`);
      writeFileSync(
        path,
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="20" height="20"/></svg>',
      );
      return path;
    });
    const stop = new AbortController();
    const importing = importMedia({
      journal,
      projectId: project.id,
      paths,
      measureSound,
      probe: () => Promise.reject(new Error("probed")),
      mediaDir,
      actor: "agent",
      signal: stop.signal,
      log: () => stop.abort(new Error("stopped")),
    });
    await expect(importing).rejects.toThrow("stopped");
    expect(readdirSync(mediaDir).sort()).toEqual([
      expect.stringMatching(/^one-[\da-f]{8}\.png$/),
      expect.stringMatching(/^one-[\da-f]{8}\.svg$/),
    ]);
    expect(journal.load(project.id).revision).toBe(revision);
  });

  test("a stop while probing adds nothing", async () => {
    const { project, revision } = store.create("Stopped probe");
    const stop = new AbortController();
    const importing = importMedia({
      journal,
      projectId: project.id,
      paths: [still],
      measureSound,
      probe: async () => {
        stop.abort(new Error("stopped"));
        return { durationUs: null, video: { width: 64, height: 32 }, audio: [] } as never;
      },
      actor: "agent",
      signal: stop.signal,
      log,
    });
    await expect(importing).rejects.toThrow("stopped");
    expect(journal.load(project.id).revision).toBe(revision);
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
      measureSound,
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
