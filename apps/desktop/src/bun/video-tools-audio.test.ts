import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VIDEO_AGENT_PROMPT, createPolicy, runAgent, type AskRequest } from "@ummea/agent";
import { createFakeClaudeCode, type FakeTurn } from "@ummea/agent/testing";
import { type Command } from "@ummea/core";
import { CACHE_FILES, sourceDigest } from "./media-cache";
import { ASSEMBLYAI_MICRO_USD_PER_HOUR } from "./transcribe";
import { beatLabel, beatRows, musicKey, musicSummary } from "./music-tools";
import {
  id,
  t,
  PROJECT,
  SEQ,
  CLIP,
  dir,
  clip,
  placeClip,
  setup,
  useClip,
} from "./video-tools-fixtures";

useClip();

describe("video tools: transcripts, captions and music", () => {
  test("read_transcript prices itself from the probed length, and nothing once cached", async () => {
    const { tools } = setup();
    const transcript = tools.find((tool) => tool.name === "read_transcript")!;
    expect(await transcript.costMicroUsd!({ assetId: CLIP })).toBe(
      Math.ceil((1 / 3600) * ASSEMBLYAI_MICRO_USD_PER_HOUR),
    );
    expect(await transcript.costMicroUsd!({ assetId: id(77) })).toBe(0);
  });

  test("a fake model cuts a transcript filler candidate with zero asks, and undo restores it", async () => {
    const { journal, tools, call: direct, work } = setup();
    // A false start, an "Um," and a 1.2 s gap; cached, so the transcript costs nothing.
    const w = (text: string, startMs: number, endMs: number) => ({ text, startMs, endMs });
    const transcript = {
      languageCode: "en",
      speechModel: "universal-2",
      text: "I went to the I went to the store. Um, it was closed.",
      words: [
        w("I", 0, 200),
        w("went", 250, 500),
        w("to", 550, 650),
        w("the", 700, 850),
        w("I", 1300, 1450),
        w("went", 1500, 1750),
        w("to", 1800, 1900),
        w("the", 1950, 2050),
        w("store.", 2100, 2600),
        w("Um,", 2650, 2900),
        w("it", 2950, 3050),
        w("was", 3100, 3300),
        w("closed.", 4500, 5000),
      ],
    };
    const cache = join(work, "cache", await sourceDigest(clip));
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, CACHE_FILES.transcript), JSON.stringify(transcript));
    const asked: AskRequest[] = [];
    const policy = createPolicy({
      tools,
      projectId: PROJECT,
      roots: [dir],
      budget: { get: journal.budget, charge: journal.charge },
      ask: async (request) => {
        asked.push(request);
        return false;
      },
    });
    const turn = (name: string, input: Record<string, unknown> = {}): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const cut = { sequenceId: SEQ, trackIds: [id(20), id(21)], startFrame: 79, endFrame: 87 };
    const fake = createFakeClaudeCode([
      turn("edit_timeline", { commands: placeClip(150) }),
      turn("read_transcript", { assetId: CLIP, candidates: true, itemId: id(30) }),
      {
        text: "Cut the um.",
        ...turn("edit_timeline", { commands: [{ type: "rippleDelete", ...cut }] }),
      },
    ]);
    const result = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: dir,
      system: VIDEO_AGENT_PROMPT,
      prompt: "Cut the fillers.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });
    const run = fake.runs[0]!;
    expect(result.ok).toBe(true);
    expect(asked).toEqual([]);
    expect(run.toolResults.filter((r) => r.isError)).toEqual([]);
    const advice = run.toolResults[1]!.text;
    expect(advice).toContain("Candidates (advice; nothing is cut)");
    expect(advice).toContain('retake f0-f39 "I went to the"');
    expect(advice).toContain('filler f79-f87 "um"');
    expect(advice).toContain("pause f104-f130");
    expect(advice).toContain("Fillers in the asset: 1, 0.3 s; um 1.");
    expect(advice).not.toMatch(/score|reason/i);
    const video = () => journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items;
    expect(video().map((i) => [i.range.in.value, i.range.out.value])).toEqual([
      [0, 79],
      [79, 142],
    ]);
    expect((await direct("undo", { steps: 1 })).content).toStartWith("Undid 1 step.");
    expect(video().map((i) => [i.range.in.value, i.range.out.value])).toEqual([[0, 150]]);

    const snapped = await direct("read_transcript", {
      assetId: CLIP,
      itemId: id(30),
      snapFrames: [80, 0],
    });
    expect(snapped.content).toContain("f80 → f79 word_start");
    expect(snapped.content).toContain("f0 stays (already on a word edge)");
    const noItem = await direct("read_transcript", { assetId: CLIP, snapFrames: [80] });
    expect(noItem).toEqual({
      content: "snapFrames needs itemId: pass the item placing this asset.",
      isError: true,
    });
    const unknown = await direct("read_transcript", {
      assetId: CLIP,
      candidates: true,
      itemId: id(77),
    });
    expect(unknown).toMatchObject({
      isError: true,
      content: `No item ${id(77)}. Check the ids in read_project.`,
    });
    const seconds = await direct("read_transcript", { assetId: CLIP, candidates: true });
    expect(seconds.content).toContain('filler 2.65-2.90s "um"');
    journal.close();
  }, 30_000);

  test("a fake model splits on a downbeat from analyse_music with zero asks, and undo restores it", async () => {
    const { journal, tools, call: direct, work } = setup();
    // Cached like the transcript test, so no model runs: 120 BPM, downbeats every 2 s.
    const cache = join(work, "cache", await sourceDigest(clip));
    mkdirSync(cache, { recursive: true });
    const beats = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5];
    writeFileSync(
      join(cache, CACHE_FILES.beats),
      JSON.stringify({ beats, downbeats: [0, 2, 4], tempoBpm: 120, device: "cpu" }),
    );
    writeFileSync(
      join(cache, CACHE_FILES.music),
      JSON.stringify({
        tone: {
          class: "tonal",
          key: { tonic: "A", mode: "minor", confidence: 0.81 },
          tempo: { bpm: 119.8, confidence: 0.9 },
        },
        onsetsUs: [],
        sectionsUs: [2_000_000],
      }),
    );
    const asked: AskRequest[] = [];
    const policy = createPolicy({
      tools,
      projectId: PROJECT,
      roots: [dir],
      budget: { get: journal.budget, charge: journal.charge },
      ask: async (request) => {
        asked.push(request);
        return false;
      },
    });
    const turn = (name: string, input: Record<string, unknown> = {}): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const split = (itemId: string) => ({ type: "splitItem", sequenceId: SEQ, itemId, frame: 60 });
    const fake = createFakeClaudeCode([
      turn("edit_timeline", { commands: placeClip(150) }),
      turn("analyse_music", { assetId: CLIP, itemId: id(30) }),
      {
        text: "Cut on the downbeat.",
        ...turn("edit_timeline", { commands: [split(id(30)), split(id(31))] }),
      },
    ]);
    const result = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: dir,
      system: VIDEO_AGENT_PROMPT,
      prompt: "Cut on the music.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });
    const run = fake.runs[0]!;
    expect(result.ok).toBe(true);
    expect(asked).toEqual([]);
    expect(run.toolResults.filter((r) => r.isError)).toEqual([]);
    const read = run.toolResults[1]!.text;
    expect(read).toStartWith(
      `Tempo 120 BPM, 10 beats, 3 downbeats, key A minor (0.81); sections f60. 10 beats in range, sequence ${SEQ} frames:`,
    );
    expect(read).toContain("\nf60 *\n");
    expect(read).toContain("\nf75\n");
    const video = () => journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items;
    expect(video().map((i) => [i.range.in.value, i.range.out.value])).toEqual([
      [0, 60],
      [60, 150],
    ]);
    expect((await direct("undo", { steps: 1 })).content).toStartWith("Undid 1 step.");
    expect(video().map((i) => [i.range.in.value, i.range.out.value])).toEqual([[0, 150]]);

    const paged = await direct("analyse_music", { assetId: CLIP, fromS: 1, limit: 3 });
    expect(paged.content).toEndWith(
      "8 beats in range, source seconds:\n1.00\n1.50\n2.00 *\nMore: call again with fromS 2.50.",
    );
    journal.close();
  });

  test("read_transcript maps candidates and snaps through a stretched audio item's timeRatio", async () => {
    const { journal, call: direct, work } = setup();
    const w = (text: string, startMs: number, endMs: number) => ({ text, startMs, endMs });
    const words = [
      w("I", 0, 200),
      w("went", 250, 500),
      w("to", 550, 650),
      w("the", 700, 850),
      w("I", 1300, 1450),
      w("went", 1500, 1750),
      w("to", 1800, 1900),
      w("the", 1950, 2050),
      w("store.", 2100, 2600),
      w("Um,", 2650, 2900),
      w("it", 2950, 3050),
      w("was", 3100, 3300),
      w("closed.", 4500, 5000),
    ];
    const cache = join(work, "cache", await sourceDigest(clip));
    mkdirSync(cache, { recursive: true });
    writeFileSync(
      join(cache, CACHE_FILES.transcript),
      JSON.stringify({ languageCode: "en", speechModel: "universal-2", text: "", words }),
    );
    const commands = placeClip(400);
    const audio = commands[3] as Extract<Command, { type: "addItem" }>;
    if (audio.item.kind !== "audio") throw new Error("placeClip's second item is audio");
    audio.item = { ...audio.item, range: { in: t(10), out: t(400) }, timeRatio: 2 };
    expect((await direct("edit_timeline", { commands })).isError).toBeFalsy();
    const read = await direct("read_transcript", {
      assetId: CLIP,
      itemId: id(31),
      candidates: true,
      fromS: 2.5,
      toS: 3,
      snapFrames: [170],
    });
    // Source frames 79-87 at 30 fps land at 10 + 2 * frame.
    expect(read.content).toContain('filler f168-f184 "um"');
    expect(read.content).not.toContain("retake");
    expect(read.content).not.toContain("pause f");
    expect(read.content).toContain("f170 → f168 word_start");
    journal.close();
  });

  test("analyse_music maps beats through a stretched audio item's timeRatio", async () => {
    const { journal, call: direct, work } = setup();
    const cache = join(work, "cache", await sourceDigest(clip));
    mkdirSync(cache, { recursive: true });
    const beats = [0, 1, 2, 3, 4];
    writeFileSync(
      join(cache, CACHE_FILES.beats),
      JSON.stringify({ beats, downbeats: [0, 2, 4], tempoBpm: 60, device: "cpu" }),
    );
    writeFileSync(
      join(cache, CACHE_FILES.music),
      JSON.stringify({ tone: null, onsetsUs: [], sectionsUs: [2_000_000] }),
    );
    const commands = placeClip(250);
    const audio = commands[3] as Extract<Command, { type: "addItem" }>;
    if (audio.item.kind !== "audio") throw new Error("placeClip's second item is audio");
    audio.item = {
      ...audio.item,
      range: { in: t(10), out: t(250) },
      sourceIn: t(30),
      timeRatio: 2,
    };
    expect((await direct("edit_timeline", { commands })).isError).toBeFalsy();
    const read = (await direct("analyse_music", { assetId: CLIP, itemId: id(31) })).content;
    // Source 2.0 s = frame 60, so in + 2 * (60 - sourceIn) = 10 + 60.
    expect(read).toContain("sections f70.");
    expect(read).toEndWith(`4 beats in range, sequence ${SEQ} frames:\nf10\nf70 *\nf130\nf190 *`);
    journal.close();
  });

  test("make_captions builds cues from the cached transcript, refits in place, and undoes in one step", async () => {
    const { journal, call, work } = setup();
    const args = { sequenceId: SEQ, trackId: id(40), itemIds: [id(30)] };
    await call("edit_timeline", { commands: placeClip(120) });
    const missing = await call("make_captions", args);
    expect(missing.isError).toBe(true);
    expect(missing.content).toContain("Call read_transcript on it first.");

    const w = (text: string, startMs: number, endMs: number) => ({ text, startMs, endMs });
    const words = [
      w("Hello", 0, 300),
      w("there", 350, 600),
      w("everyone.", 650, 1100),
      w("This", 1800, 2000),
      w("is", 2050, 2150),
      w("a", 2200, 2250),
      w("caption", 2300, 2700),
      w("test.", 2750, 3200),
    ];
    const cache = join(work, "cache", await sourceDigest(clip));
    mkdirSync(cache, { recursive: true });
    const transcript = { languageCode: "en", speechModel: "universal-2", text: "", words };
    writeFileSync(join(cache, CACHE_FILES.transcript), JSON.stringify(transcript));

    const cues = () =>
      journal.load(PROJECT).project.sequences[0]!.tracks.find((tr) => tr.id === id(40))?.items ??
      [];
    const made = await call("make_captions", args);
    expect(made.content).toMatch(/^Added \d+ caption cues on track /);
    const first = cues();
    expect(first.length).toBeGreaterThan(0);
    const text = first.map((c) => (c.kind === "caption" ? c.text : "")).join(" ");
    expect(text.replace(/\s+/g, " ")).toBe(words.map((x) => x.text).join(" "));
    const again = await call("make_captions", args);
    expect(again.content).toContain(`replacing ${first.length}`);
    expect(cues()).toEqual(first);
    expect((await call("undo", { steps: 2 })).content).toStartWith("Undid 2 steps.");
    expect(cues()).toEqual([]);

    const videoTrack = await call("make_captions", { ...args, trackId: id(20) });
    expect(videoTrack.isError).toBe(true);
    expect(videoTrack.content).toContain("is a video track");
    journal.close();
  });
});

describe("analyse_music helpers", () => {
  const beats = {
    beats: [0, 0.5, 1, 1.5],
    downbeats: [0, 1],
    tempoBpm: null,
    device: "cpu" as const,
  };
  const seconds = beatLabel(null);
  const tone = (bpm: number | null) => ({
    tone: {
      class: "tonal" as const,
      key: null,
      tempo: bpm === null ? null : { bpm, confidence: 0.9 },
    },
    onsetsUs: [],
    sectionsUs: [500_000],
  });

  test("beatRows keeps the fromS-toS window and stars downbeats", () => {
    expect(beatRows(beats, 0.5, 1.5, seconds)).toEqual([
      { s: 0.5, row: "0.50" },
      { s: 1, row: "1.00 *" },
    ]);
    expect(beatRows(beats, 0, undefined, () => null)).toEqual([]);
  });

  test("musicKey names a failed, missing or keyless analysis", () => {
    expect(musicKey({ error: "analysis_failed", message: "boom\nmore" })).toBe(
      "key unknown (analysis_failed: boom)",
    );
    expect(musicKey(undefined)).toBe("key unknown");
    expect(musicKey(tone(null) as never)).toBe("key unknown");
  });

  test("musicSummary falls back to the tone tempo, then unknown, and lists no sections on error", () => {
    expect(musicSummary(beats, tone(98) as never, seconds)).toBe(
      "Tempo 98 BPM, 4 beats, 2 downbeats, key unknown; sections 0.50.",
    );
    expect(musicSummary(beats, { error: "analysis_failed" }, seconds)).toBe(
      "Tempo unknown BPM, 4 beats, 2 downbeats, key unknown (analysis_failed); sections none.",
    );
  });
});
