import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createPolicy } from "@ummea/agent";
import { CHANNELS, RATE, noteSound } from "@ummea/core/test-signals";
import { floatWav } from "./render-stretch";
import { createSoundLibrary } from "./sound-library";
import {
  CLIP,
  PROJECT,
  SEQ,
  dir,
  id,
  placeClip,
  setup,
  toolsDir,
  useClip,
} from "./video-tools-fixtures";

useClip();
let pack: string;

const save = (path: string, notes: number[]) => {
  const sound = noteSound(notes, { decay: 0.4 });
  const stereo = new Float32Array(Math.round(0.3 * RATE) * CHANNELS + sound.length);
  stereo.set(sound, stereo.length - sound.length);
  mkdirSync(dirname(path), { recursive: true });
  const channels = Array.from({ length: CHANNELS }, (_, c) =>
    stereo.filter((_, i) => i % CHANNELS === c),
  );
  writeFileSync(path, floatWav(channels, RATE));
};
beforeAll(() => {
  pack = join(dir, "Pack");
  save(join(pack, "Hits", "Wood_Knock 01.wav"), [62]);
  save(join(pack, "Hits", "Deep Hit.wav"), [36, 48, 52, 55]);
  save(join(pack, "Bells", "Small Bell.wav"), [69]);
});

function start() {
  const root = join(dir, crypto.randomUUID());
  const library = createSoundLibrary({
    dir: join(root, "sounds"),
    toolsDir,
    cacheDir: join(dir, "cache"),
    log: () => {},
  });
  const projectFolder = join(root, "project");
  const made = setup({ library, projectFolder, cacheDir: join(dir, "cache") });
  const idOf = async (words: string) =>
    (await made.call("find_sounds", { words })).content.split("\n")[1]!.split(" ")[0]!;
  // Makes a stored sound look measured by an older version, with the key it had then.
  const age = (soundId: string, key: { tonic: string; mode: string } | null) => {
    const db = new Database(join(root, "sounds", "library.db"));
    db.query(
      `UPDATE sounds SET measured_with = 'v1 older', measured = json_set(measured,
       '$.tonal', json(?), '$.key', json(?), '$.voicing', json(?)) WHERE id = ?`,
    ).run(key ? "true" : "false", JSON.stringify(key), key ? '"note"' : "null", soundId);
    db.close();
  };
  return { ...made, library, projectFolder, idOf, age };
}

describe("the library tools", () => {
  test("a folder is kept, then found by words, kind, length and key", async () => {
    const { call, library } = start();
    expect((await call("find_sounds", {})).content).toContain("The library is empty");
    const kept = await call("keep_sounds", { paths: [pack] });
    expect(kept.content).toStartWith("Added 3, already there 0, failed 0.");

    const found = async (query: object) => (await call("find_sounds", { ...query })).content;
    expect(await found({ words: "someone knocking on wood" })).toMatch(
      /^1 of 1 found\.\n[0-9a-f]{12} Wood Knock 01 \| everyday\? \| [\d.]+ s \| -[\d.]+ LUFS \| attack 0\.3 s \| note D \([01](\.\d+)? sure\)/,
    );
    expect(await found({ kind: "hit" })).toContain("Deep Hit");
    expect(await found({ key: "A" })).toContain("Small Bell");
    expect(await found({ limit: 2 })).toStartWith("2 of 3 found.");
    expect(await found({ maxS: 0.1 })).toBe(
      "No match. In the library: hit 1, tonal 1, everyday 1. Try fewer or other words, or a kind.",
    );
    expect(await call("find_sounds", { key: "loud" })).toEqual({
      content: 'key "loud" isn\'t a key. Pass it like D minor or F#.',
      isError: true,
    });
    library.close();
  }, 60_000);

  test("a search by key reads older sounds again first", async () => {
    const { call, library, projectFolder, idOf, age } = start();
    await call("keep_sounds", { paths: [pack] });
    const byKey = async (key: string) => (await call("find_sounds", { key })).content;
    const bell = await idOf("bell");

    age(bell, null);
    const found = await byKey("A");
    expect(found).toContain(`${bell} Small Bell`);
    expect(found).not.toContain("older");

    age(bell, { tonic: "F#", mode: "major" });
    expect(await byKey("F#")).toStartWith("No match.");
    expect(await byKey("A")).toContain(`${bell} Small Bell`);

    // Its file is gone, so it can't be read again: the reply says what it may be missing.
    const knock = await idOf("knock");
    age(knock, null);
    rmSync(join(dirname(projectFolder), "sounds", "files", `${library.get(knock)!.sha256}.wav`));
    expect(await byKey("F#")).toMatch(/^No match\..*\n1 older sound not read again yet/);
    expect(await byKey("A")).toMatch(/Small Bell.*\n1 older sound not read again yet/);
    library.close();
  }, 60_000);

  test("a name, kind or words can be corrected, and the old values come back", async () => {
    const { call, library, idOf } = start();
    await call("keep_sounds", { paths: [join(pack, "Hits", "Wood_Knock 01.wav")] });
    const soundId = await idOf("knock");
    const fixed = await call("keep_sounds", { soundId, kind: "hit", words: ["door", "oak"] });
    expect(fixed.content).toStartWith("Corrected. Before: kind everyday; words wood knock.");
    expect(fixed.content).toContain("| hit |");
    expect(await idOf("oak")).toBe(soundId);
    for (const [input, says] of [
      [{}, "Nothing to add"],
      [{ soundId }, "Nothing to correct"],
      [{ soundId, paths: [pack] }, "Pass soundId alone"],
      [{ paths: [pack, pack], name: "x" }, "name fits one sound"],
      [{ assetIds: [CLIP] }, "is video, not audio"],
      [{ paths: ["\\\\server\\share"] }, "not a full path on this PC"],
    ] as const) {
      const out = await call("keep_sounds", input);
      expect([out.isError, out.content]).toEqual([true, expect.stringContaining(says)]);
    }
    library.close();
  }, 60_000);

  test("fetched sounds are one undo step, place with place_sounds, and outlive the library's", async () => {
    const { call, library, journal, projectFolder, idOf } = start();
    await call("edit_timeline", { commands: placeClip() });
    await call("edit_timeline", {
      commands: [
        {
          type: "addTrack",
          sequenceId: SEQ,
          index: 2,
          track: { id: id(22), kind: "audio", items: [] },
        },
      ],
    });
    const terms = "not as a library";
    await library.addMany([pack], {
      origin: {
        from: "service",
        service: "elevenlabs",
        model: "m",
        prompt: "p",
        date: "2027-01-01",
        priceMicroUsd: 1,
        priceIs: "billed",
        terms,
      },
    });
    const wanted = [await idOf("knock"), await idOf("deep hit")];
    const before = journal.load(PROJECT);
    const fetched = await call("fetch_sounds", { soundIds: wanted });
    expect(fetched.content).toStartWith("Fetched 2 of 2 sounds.");
    expect(fetched.content).toEndWith(`Terms for ${wanted.join(", ")}: ${terms}`);
    const assets = () => journal.load(PROJECT).project.assets.slice(1);
    expect(assets()).toHaveLength(2);
    for (const a of assets()) expect(dirname(a.path)).toBe(join(projectFolder, "media"));
    await call("undo", {});
    expect(journal.load(PROJECT).project).toEqual(before.project);
    await call("fetch_sounds", { soundIds: wanted });
    expect((await call("fetch_sounds", { soundIds: wanted })).content).toContain("Fetched 2 of 2");
    expect(assets()).toHaveLength(2);

    const placed = await call("place_sounds", {
      sequenceId: SEQ,
      trackId: id(22),
      sounds: [{ assetId: assets()[0]!.id, frame: 12 }],
    });
    expect(placed.content).toStartWith("Placed 1 sounds");

    const out = await call("remove_sounds", { soundIds: wanted });
    expect(out.content).toStartWith("Took out 2:");
    expect((await call("fetch_sounds", { soundIds: wanted })).isError).toBe(true);
    // Even with the library's own files gone, the project has its copy.
    rmSync(join(dirname(projectFolder), "sounds", "files"), { recursive: true });
    const draft = await call("render_draft", {});
    expect(draft.isError).toBeUndefined();
    expect(assets().every((a) => existsSync(a.path))).toBe(true);
    await call("remove_sounds", { soundIds: wanted, restore: true });
    expect((await call("find_sounds", {})).content).toStartWith("3 of 3");
    library.close();
  }, 120_000);

  test("the policy lets keep_sounds read a folder outside the project, and only that tool", async () => {
    const { tools, projectFolder, library } = start();
    const policy = createPolicy({ tools, roots: [projectFolder] });
    const ask = (name: string, input: Record<string, unknown>) =>
      policy.decide(name, input, new AbortController().signal).then((d) => d.behavior);
    expect(await ask("keep_sounds", { paths: [pack] })).toBe("allow");
    expect(await ask("import_media", { paths: [join(pack, "Hits", "Deep Hit.wav")] })).toBe("deny");
    library.close();
  });

  test("without a library each tool says so", async () => {
    const { call } = setup();
    for (const [name, input] of [
      ["find_sounds", {}],
      ["fetch_sounds", { soundIds: ["a"] }],
      ["keep_sounds", { paths: ["x"] }],
      ["remove_sounds", { soundIds: ["a"] }],
    ] as const)
      expect((await call(name, input)).content).toContain("isn't set up");
  });
});
