import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "@ummea/core";
import {
  CHANNELS,
  RATE,
  aMajorLoop120,
  dMinorPad,
  firstSeconds,
  noteSound,
} from "@ummea/core/test-signals";
import { runFfmpeg } from "./ffmpeg";
import { CACHE_FILES } from "./media-cache";
import { floatWav } from "./render-stretch";
import { createSoundLibrary, type SoundOrigin } from "./sound-library";
import { resolveTools, sha256File } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let dir: string;
let pack: string;
const paths: Record<string, string> = {};

const save = (path: string, stereo: Float32Array) => {
  const channels = Array.from({ length: CHANNELS }, (_, c) =>
    stereo.filter((_, i) => i % CHANNELS === c),
  );
  writeFileSync(path, floatWav(channels, RATE));
  return path;
};
const late = (sound: Float32Array) => {
  const out = new Float32Array(Math.round(0.3 * RATE) * CHANNELS + sound.length);
  out.set(sound, out.length - sound.length);
  return out;
};
// A steady noise made the same way every run.
const noise = (seconds: number, seed: number) => {
  let state = seed;
  return Float32Array.from({ length: Math.round(seconds * RATE) * CHANNELS }, () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return (state / 2 ** 31 - 0.5) * 0.4;
  });
};

beforeAll(async () => {
  const { ffmpeg } = await resolveTools(DEFAULT_BUILD, toolsDir);
  dir = mkdtempSync(join(tmpdir(), "ummea-sound-library-"));
  pack = join(dir, "My Pack");
  for (const sub of ["Whooshes", "Odd"]) mkdirSync(join(pack, sub), { recursive: true });
  paths.note = save(join(dir, "bell.wav"), late(noteSound([62], { decay: 0.4 })));
  paths.pad = save(join(dir, "pad.wav"), firstSeconds(dMinorPad(), 2.2));
  paths.short = save(join(dir, "tick.wav"), noise(0.2, 7));
  paths.whoosh = save(join(pack, "Whooshes", "Air_Fast 01.wav"), noise(0.6, 1));
  copyFileSync(paths.whoosh, join(pack, "Whooshes", "copy of it.wav"));
  save(join(pack, "Odd", "silent.wav"), new Float32Array(RATE * CHANNELS));
  writeFileSync(join(pack, "Odd", "broken.mp3"), "not a sound");
  writeFileSync(join(pack, "Odd", "readme.txt"), "hello");
  writeFileSync(join(pack, "Odd", "._ghost.wav"), "x");
  const make = (args: string[], out: string) =>
    runFfmpeg(ffmpeg, [...args, "-y", out], { label: "fixture" }).then(() => out);
  const picture = ["-f", "lavfi", "-i", "color=red:s=64x64:d=1:r=5"];
  const jpg = await make([...picture, "-frames:v", "1"], join(dir, "cover.jpg"));
  const cover = ["-map", "0:a", "-map", "1:v", "-c:v", "copy", "-disposition:v", "attached_pic"];
  await make(["-i", paths.note, "-i", jpg, ...cover], join(pack, "Odd", "door with cover.mp3"));
  paths.video = await make(["-i", paths.note, ...picture, "-shortest"], join(dir, "film.m4a.mp4"));
}, 300_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const open = (name: string = crypto.randomUUID(), more: object = {}) =>
  createSoundLibrary({
    dir: join(dir, "libraries", name),
    toolsDir,
    // One analysis cache, so each sound is read once.
    cacheDir: join(dir, "cache"),
    log: () => {},
    ...more,
  });
const files = (name: string) => readdirSync(join(dir, "libraries", name, "files"));

const made: SoundOrigin = {
  from: "service",
  service: "elevenlabs",
  model: "m",
  prompt: "one bell",
  date: "2027-01-01",
  priceMicroUsd: 4_000,
  priceIs: "list price",
  terms: "not as a library",
};

describe("adding", () => {
  test("a sound gets its name, kind, words, origin and measurements", async () => {
    const library = open();
    const { outcome, sound } = await library.add(paths.note!, {
      words: ["Warm bell"],
      origin: made,
    });
    expect(outcome).toBe("added");
    expect(sound).toMatchObject({
      name: "bell",
      kind: "tonal",
      kindGuessed: true,
      words: ["warm", "bell"],
      origin: made,
      tonal: true,
      key: { tonic: "D" },
      voicing: "note",
      removedAt: null,
    });
    expect(Math.abs(sound.startS! - 0.3)).toBeLessThan(0.04);
    expect(sound.lufs).toBeLessThan(0);
    expect(library.get(sound.id)).toEqual(sound);
    const own = await library.add(paths.pad!, { kind: "pad", name: "Dark pad" });
    expect(own.sound).toMatchObject({
      name: "Dark pad",
      kindGuessed: false,
      origin: { from: "file", path: paths.pad },
    });
    library.close();
  }, 60_000);

  test("a sound under 0.4 s still gets a loudness", async () => {
    const library = open();
    const { sound } = await library.add(paths.short!);
    expect(sound.durationS).toBe(0.2);
    expect(sound.lufs).toBeGreaterThan(-40);
    expect(sound.key).toBeNull();
    library.close();
  }, 30_000);

  test("only a clear beat counts as a tempo", async () => {
    const library = open();
    const beats = await library.add(save(join(dir, "loop.wav"), aMajorLoop120()), {
      kind: "tonal",
    });
    expect(Math.abs(beats.sound.tempoBpm! - 120)).toBeLessThan(2);
    // A held pad's reading as SOUND-1 measured it, served from the analysis cache.
    const held = save(join(dir, "held.wav"), dMinorPad());
    const cached = join(dir, "cache", await sha256File(held));
    mkdirSync(cached, { recursive: true });
    const key = { tonic: "D", mode: "minor", confidence: 0.8 };
    const tone = { class: "tonal", key, voicing: "chord", tempo: { bpm: 97.8, confidence: 0.4 } };
    writeFileSync(
      join(cached, CACHE_FILES.music),
      JSON.stringify({ tone, onsetsUs: [30_000], sectionsUs: [] }),
    );
    const pad = await library.add(held, { kind: "pad" });
    expect(pad.sound).toMatchObject({ key: { tonic: "D", mode: "minor" }, tempoBpm: null });
    library.close();
  }, 30_000);

  test("the same sound is kept once, one after the other and at the same moment", async () => {
    const library = open("twice");
    const copy = join(dir, "other name.wav");
    copyFileSync(paths.note!, copy);
    const both = await Promise.all([library.add(paths.note!), library.add(copy)]);
    expect(both.map((r) => r.outcome).sort()).toEqual(["added", "already"]);
    const first = both.find((r) => r.outcome === "added")!.sound;
    expect((await library.add(copy)).sound).toEqual(first);
    const renamed = await library.add(copy, { name: "Small bell", words: ["tiny"] });
    expect(renamed.sound).toMatchObject({ id: first.id, name: "Small bell", origin: first.origin });
    expect(renamed.sound.words).toEqual(["tiny", ...first.words]);
    expect(library.find({})).toHaveLength(1);
    expect(files("twice")).toEqual([`${first.sha256}.wav`]);
    library.close();
  }, 30_000);

  test("music gets its tempo from the beat reader, also when it becomes music later", async () => {
    const reads: number[] = [];
    const library = open("music", {
      cacheDir: join(dir, "cache-music"),
      beatRunner: async () => {
        reads.push(1);
        throw new Error("no model here");
      },
    });
    const { sound } = await library.add(paths.pad!);
    expect(reads).toHaveLength(0);
    // A beat reader that fails costs the tempo, not the sound.
    const { before, after } = await library.update(sound.id, { kind: "music" });
    expect(reads).toHaveLength(1);
    expect([before.kind, after.kind, after.kindGuessed]).toEqual(["pad", "music", false]);
    library.close();
  }, 30_000);
});

describe("a folder", () => {
  test("adds its sounds once, lists what failed and goes on", async () => {
    const library = open("folder");
    const run = await library.addMany([pack, join(dir, "nowhere")]);
    expect(run.results.map((r) => r.outcome).sort()).toEqual(["added", "added", "already"]);
    expect(run.left).toBe(0);
    const reasons = Object.fromEntries(
      run.failed.map((f) => [f.path.split(/[\\/]/).at(-1), f.reason]),
    );
    expect(Object.keys(reasons).sort()).toEqual(["broken.mp3", "nowhere", "silent.wav"]);
    expect(reasons["silent.wav"]).toBe("is silent");
    expect(reasons.nowhere).toBe("not found");
    const whoosh = library.find({ kind: "whoosh" })[0]!;
    expect(whoosh.words).toContain("whooshes");
    // An MP3 with a cover picture is a sound, not a video.
    expect(library.find({ words: "door" })[0]).toMatchObject({ kind: "everyday" });
    expect(existsSync(paths.whoosh!)).toBe(true);

    const again = await library.addMany([pack]);
    expect(again.results.map((r) => r.outcome)).toEqual(["already", "already", "already"]);
    expect(library.find({})).toHaveLength(2);
    library.close();
  }, 60_000);

  test("does not bring back a removed sound; adding that file does", async () => {
    const library = open();
    const { sound } = await library.add(paths.whoosh!);
    library.remove(sound.id);
    const run = await library.addMany([join(pack, "Whooshes")]);
    expect(run.results.map((r) => r.outcome)).toEqual(["out", "out"]);
    expect(library.find({})).toHaveLength(0);
    expect((await library.add(paths.whoosh!)).outcome).toBe("restored");
    expect(library.find({})).toHaveLength(1);
    library.close();
  }, 30_000);

  test("keeps what was finished when it is stopped, and the next call goes on", async () => {
    const library = open("stopped");
    const late = await library.addMany([pack], { deadlineMs: 0 });
    expect(late).toMatchObject({ results: [], left: 5 });
    await library.add(paths.whoosh!);
    const signal = AbortSignal.abort();
    expect(library.addMany([pack], { signal })).rejects.toThrow();
    expect(library.find({})).toHaveLength(1);
    expect(files("stopped").filter((f) => f.endsWith(".part"))).toEqual([]);
    const rest = await library.addMany([pack]);
    expect(rest.results.filter((r) => r.outcome === "added")).toHaveLength(1);
    library.close();
  }, 60_000);

  test("network folders, links, videos and other files are refused", async () => {
    const library = open();
    const link = join(dir, "link");
    symlinkSync(pack, link, "junction");
    const linkInside = join(pack, "Whooshes", "inner");
    symlinkSync(join(pack, "Odd"), linkInside, "junction");
    const refused = ["\\\\server\\share\\a.wav", "//server/share", "sounds/a.wav", link];
    const run = await library.addMany([...refused, paths.video!, join(pack, "Odd", "readme.txt")]);
    expect(run.results).toEqual([]);
    expect(run.failed.map((f) => f.reason).sort()).toEqual([
      "is a link; give the real path",
      "is not an audio file",
      "is not an audio file",
      "not a full path on this PC",
      "not a full path on this PC",
      "not a full path on this PC",
    ]);
    const film = join(dir, "film.m4a");
    copyFileSync(paths.video!, film);
    expect(library.add(film)).rejects.toThrow("is a video");
    const inside = await library.addMany([join(pack, "Whooshes")]);
    expect(inside.results).toHaveLength(2);
    expect(inside.failed).toEqual([]);
    rmSync(linkInside);
    rmSync(link);
    library.close();
  }, 30_000);
});

// The row a library from before SOUND-4 holds: no certainty, and the noise limit of then.
test("a row saved before certainty was kept still opens, and only its measurements are redone", async () => {
  const name = crypto.randomUUID();
  const library = open(name);
  const { sound } = await library.add(paths.note!, {
    name: "Old bell",
    words: ["brass"],
    origin: made,
  });
  const gone = (await library.add(paths.short!)).sound;
  library.close();

  const db = new Database(join(dir, "libraries", name, "library.db"));
  db.run(`UPDATE sounds SET measured_with = 'v1 older',
    measured = json_set(json_remove(measured, '$.tonality', '$.keyConfidence'), '$.tonal', json('false'), '$.key', NULL, '$.voicing', NULL)`);
  const rows = () =>
    db.query("SELECT * FROM sounds ORDER BY id").all() as Record<string, unknown>[];
  const before = rows();

  const again = open(name);
  const old = again.get(sound.id)!;
  expect(old).toMatchObject({
    name: "Old bell",
    tonal: false,
    tonality: null,
    keyConfidence: null,
  });
  rmSync(join(dir, "libraries", name, "files", `${gone.sha256}.wav`));
  const [fresh, kept] = await again.refresh([old, again.get(gone.id)!]);
  expect(fresh).toEqual(sound);
  expect(fresh!.keyConfidence!).toBeGreaterThan(0.5);
  expect(fresh!.tonality!).toBeGreaterThan(0.5);
  // Its file is missing, so it stays as it was.
  expect(kept!.tonality).toBeNull();
  const untouched = (row: Record<string, unknown>) => ({ ...row, measured: 0, measured_with: 0 });
  expect(rows().map(untouched)).toEqual(before.map(untouched));
  again.close();
  db.close();
}, 60_000);

test("removing keeps the row and the file, and the library is the same after reopening", async () => {
  const library = open("kept");
  const { sound } = await library.add(paths.note!);
  const out = library.remove(sound.id);
  expect(out.removedAt).not.toBeNull();
  expect(library.remove(sound.id).removedAt).toBe(out.removedAt);
  expect(library.find({})).toEqual([]);
  expect(library.find({ removed: true })).toEqual([out]);
  expect(files("kept")).toHaveLength(1);
  library.close();
  const reopened = open("kept");
  expect(reopened.get(sound.id)).toEqual(out);
  expect(reopened.restore(sound.id)).toEqual(sound);
  expect(() => reopened.remove("nope")).toThrow("find_sounds");
  reopened.close();
}, 30_000);

test("a copy is checked, used again, and never written over someone else's file", async () => {
  const library = open("copies");
  const { sound } = await library.add(paths.note!);
  const media = join(dir, "project", "media");
  const first = await library.copyTo(sound.id, media);
  expect(await sha256File(first)).toBe(sound.sha256);
  expect(await library.copyTo(sound.id, media)).toBe(first);
  writeFileSync(first, "edited by the user");
  const second = await library.copyTo(sound.id, media);
  expect(second).not.toBe(first);
  expect(await Bun.file(first).text()).toBe("edited by the user");

  const own = join(dir, "libraries", "copies", "files", `${sound.sha256}.wav`);
  writeFileSync(own, "damaged");
  expect(library.copyTo(sound.id, join(dir, "elsewhere"))).rejects.toThrow("damaged");
  rmSync(own);
  expect(library.copyTo(sound.id, join(dir, "elsewhere"))).rejects.toThrow("keep_sounds");
  await library.add(paths.note!);
  expect(await sha256File(own)).toBe(sound.sha256);
  library.close();
}, 30_000);
