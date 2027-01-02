import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_BUILD,
  framesToMicroseconds,
  type Project,
  type SoundCue,
  type TimelineItem,
  type ToneReading,
} from "@ummea/core";
import { CHANNELS, RATE, dMinorPad, firstSeconds, noteSound } from "@ummea/core/test-signals";
import { openJournal, type Journal } from "./journal";
import { CACHE_FILES, analyseMedia, sourceDigest } from "./media-cache";
import { floatWav } from "./render-stretch";
import { resolveTools } from "./toolchain";
import { createVideoTools } from "./video-tools";
import {
  attackNote,
  barNote,
  keyNote,
  songAssetId,
  songKey,
  songPlayback,
  songTempo,
} from "./sound-tools";
import { songChords, tune } from "./sound-notes";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const rate = { numerator: 30, denominator: 1 };
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const us = (f: number) => framesToMicroseconds(f, rate, "nearestTiesAwayFromZero");
const [PROJECT, SEQ, SONG, HIT, PAD, VOICE] = [id(99), id(10), id(1), id(2), id(3), id(4)];
const [CHORD, NOTE, WIDE] = [id(5), id(6), id(7)];
const [SONG_TRACK, FX_TRACK, SONG_ITEM] = [id(21), id(22), id(31)];

let dir: string;
const paths: Record<string, string> = {};

const writeWav = (path: string, stereo: Float32Array) => {
  const channels = Array.from({ length: CHANNELS }, (_, c) =>
    stereo.filter((_, i) => i % CHANNELS === c),
  );
  writeFileSync(path, floatWav(channels, RATE));
};

beforeAll(async () => {
  await resolveTools(DEFAULT_BUILD, toolsDir);
  dir = mkdtempSync(join(tmpdir(), "ummea-sound-tools-"));
  const pad = dMinorPad();
  // A D minor hit: 0.3 s of silence, then a sharp attack decaying over 0.6 s.
  const hit = new Float32Array(Math.round(0.9 * RATE) * CHANNELS);
  for (let i = 0; i < hit.length; i++) {
    const s = Math.floor(i / CHANNELS) / RATE;
    hit[i] = s < 0.3 ? 0 : 4 * pad[i]! * Math.exp(-(s - 0.3) / 0.2);
  }
  paths.hit = join(dir, "hit.wav");
  writeWav(paths.hit, hit);
  paths.pad = join(dir, "pad.wav");
  writeWav(paths.pad, firstSeconds(pad, 2.2));
  paths.chord = join(dir, "chord.wav");
  // A C major hit with a C2 bass, after 0.3 s of silence so its attack is found.
  const late = (sound: Float32Array) => {
    const out = new Float32Array(Math.round(0.3 * RATE) * CHANNELS + sound.length);
    out.set(sound, out.length - sound.length);
    return out;
  };
  writeWav(paths.chord, late(noteSound([36, 48, 52, 55], { decay: 0.4 })));
  paths.note = join(dir, "note.wav");
  writeWav(paths.note, late(noteSound([62], { decay: 0.4 })));
  // So widely spread that it may be one note.
  paths.wide = join(dir, "wide.wav");
  writeWav(paths.wide, late(noteSound([48, 67, 76], { decay: 0.4 })));
  paths.song = join(dir, "song.wav");
  writeWav(paths.song, new Float32Array(8 * RATE * CHANNELS));
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function startProject(): Project {
  return {
    id: PROJECT,
    name: "Demo",
    assets: [
      { id: SONG, name: "song", path: paths.song!, media: "audio" },
      { id: HIT, name: "hit", path: paths.hit!, media: "audio" },
      { id: PAD, name: "pad", path: paths.pad!, media: "audio" },
      { id: CHORD, name: "chord", path: paths.chord!, media: "audio" },
      { id: NOTE, name: "note", path: paths.note!, media: "audio" },
      { id: WIDE, name: "wide", path: paths.wide!, media: "audio" },
    ],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        rate,
        width: 160,
        height: 90,
        audioSampleRate: 48_000,
        tracks: [
          {
            id: SONG_TRACK,
            kind: "audio",
            items: [
              {
                id: SONG_ITEM,
                kind: "audio",
                range: { in: t(0), out: t(240) },
                source: { kind: "asset", assetId: SONG },
                sourceIn: t(0),
                gainMilliDecibels: 0,
              },
            ],
          },
          { id: FX_TRACK, kind: "audio", items: [] },
        ],
      },
    ],
    activeSequenceId: SEQ,
  };
}

async function setup(
  keyConfidence = 0.9,
  wrap = (j: Journal) => j,
  project = startProject(),
  songIn: { tonic: string; mode: "major" | "minor" } = { tonic: "C", mode: "major" },
  // [from second, chord]; the home chord throughout by default, which tunes like the key.
  chords: [number, string, number?][] = [[0, songIn.tonic + (songIn.mode === "minor" ? "m" : "")]],
) {
  const journal = openJournal(":memory:");
  journal.createProject(project);
  const work = mkdtempSync(join(dir, "run-"));
  // One analysis and stretch cache for the file, so each sound is analysed once.
  const cacheDir = join(dir, "cache");
  const lines: string[] = [];
  // The song's analysis is cached: 120 BPM in `songIn`, a beat every 0.5 s, a downbeat every 2 s.
  const songCache = join(cacheDir, await sourceDigest(paths.song!));
  mkdirSync(songCache, { recursive: true });
  const beats = Array.from({ length: 16 }, (_, i) => i / 2);
  writeFileSync(
    join(songCache, CACHE_FILES.beats),
    JSON.stringify({ beats, downbeats: [0, 2, 4, 6], tempoBpm: 120, device: "cpu" }),
  );
  writeFileSync(
    join(songCache, CACHE_FILES.music),
    JSON.stringify({
      tone: {
        class: "tonal",
        key: { ...songIn, confidence: keyConfidence },
        tempo: { bpm: 120, confidence: 0.9 },
      },
      chords: chords.map(([from, name, confidence = 0.95], i) => ({
        startUs: from * 1e6,
        endUs: (chords[i + 1]?.[0] ?? 8) * 1e6,
        tonic: name.replace("m", ""),
        mode: name.endsWith("m") ? "minor" : "major",
        confidence,
      })),
      onsetsUs: [],
      sectionsUs: [4_000_000],
    }),
  );
  const tools = createVideoTools({
    journal: wrap(journal),
    projectId: PROJECT,
    runId: "run-1",
    appDataDir: work,
    toolsDir,
    cacheDir,
    getKey: async () => null,
    log: (line) => lines.push(line),
  });
  const call = async (name: string, input: Record<string, unknown>) => {
    const tool = tools.find((x) => x.name === name)!;
    const out = (await tool.execute(tool.parameters.parse(input), {
      signal: new AbortController().signal,
    })) as string | { content: string; isError?: boolean };
    return typeof out === "string" ? { content: out } : out;
  };
  const fx = () =>
    journal.load(PROJECT).project.sequences[0]!.tracks.find((x) => x.id === FX_TRACK)!.items;
  const transientOf = async (path: string) => {
    const tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    const r = await analyseMedia(path, {
      parts: ["music"],
      tools,
      cacheDir,
      getKey: async () => null,
    });
    return (r.music as { onsetsUs: number[] }).onsetsUs[0]!;
  };
  return { journal, call, fx, lines, transientOf, cacheDir };
}

const base = { sequenceId: SEQ, trackId: FX_TRACK, musicItemId: SONG_ITEM };

describe("place_sounds", () => {
  test("a hit snapped to a beat lands its attack in the beat frame, tuned to the song", async () => {
    const { call, fx, lines, transientOf, journal } = await setup();
    const out = await call("place_sounds", {
      ...base,
      snap: "beat",
      sounds: [{ assetId: HIT, frame: 44 }],
    });
    expect(out.isError).toBeUndefined();
    const [item] = fx();
    if (item?.kind !== "audio") throw new Error("no audio item");
    // A D minor chord in C major goes to the relative minor: down 5 to A minor.
    expect(item.pitchSemitones).toBe(-5);
    const transient = await transientOf(paths.hit!);
    const at = us(item.range.in.value) + transient - us(item.sourceIn.value);
    // Beat 1.5 s is frame 45.
    expect(at).toBeGreaterThanOrEqual(us(45));
    expect(at).toBeLessThan(us(46));
    expect(out.content).toContain(`f45 ${HIT} item ${item.id}`);
    expect(out.content).not.toContain("attack measured");
    expect(lines.some((l) => /^sound measure done in \d+ ms$/.test(l))).toBe(true);
    journal.close();
  }, 30_000);

  test("a major chord in a minor song moves to the relative major, not to a clashing chord", async () => {
    const { call, fx, journal } = await setup(0.9, undefined, undefined, {
      tonic: "E",
      mode: "minor",
    });
    const out = await call("place_sounds", { ...base, sounds: [{ assetId: CHORD, frame: 30 }] });
    expect(out.isError).toBeUndefined();
    const [item] = fx();
    if (item?.kind !== "audio") throw new Error("no audio item");
    // C major down 5 to G major; the nearest chord tone (B) would add a D# outside E minor.
    expect({ shift: item.pitchSemitones, notes: out.content.split("Notes:")[1] }).toEqual({
      shift: -5,
      notes: undefined,
    });
    journal.close();
  }, 30_000);

  test("a pad fits whole bars at the song tempo and measures in its target key", async () => {
    const { call, fx, lines, journal } = await setup();
    const out = await call("place_sounds", { ...base, sounds: [{ assetId: PAD, frame: 60 }] });
    expect(lines.filter((l) => /^sound measure done in \d+ ms$/.test(l))).toHaveLength(1);
    expect(out.isError).toBeUndefined();
    const [item] = fx();
    if (item?.kind !== "audio") throw new Error("no audio item");
    // 2.2 s at 120 BPM is 1 bar: 2 s, 60 frames at 30 fps (core tests cover 3.7 s to 2 bars).
    expect(item.timeRatio).toBeCloseTo(2 / 2.2, 6);
    expect(item.range.out.value - item.range.in.value).toBe(60);
    expect(out.content).not.toContain("not whole bars");
    // Measured after the stretch: A minor, the target (D minor down 5), so no key note.
    expect(out.content).not.toContain("re-measure failed");
    expect(out.content).not.toContain("after the shift");
    journal.close();
  }, 30_000);

  test("a wrong semitones is a note, not an error, and undo removes the placement in one step", async () => {
    const { call, fx, journal } = await setup();
    const out = await call("place_sounds", {
      ...base,
      sounds: [
        { assetId: HIT, frame: 30, semitones: 1 },
        { assetId: HIT, frame: 90, kind: "impact", gainDb: -80 },
      ],
    });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain(
      "D# minor has notes outside C major (D# F# A#); -5 st (A minor) would fit.",
    );
    expect(fx()).toHaveLength(2);
    // place_sounds accepts the same gain floor as the timeline (-96 dB), not a stricter one.
    expect(fx().map((i) => ("gainMilliDecibels" in i ? i.gainMilliDecibels : null))).toContain(
      -80_000,
    );
    // The +1 shift is applied as asked; the re-measure finds D# minor, so no key note.
    expect(out.content).not.toContain("after the shift");
    const undone = await call("undo", {});
    expect(undone.content).toStartWith("Undid 1 step.");
    expect(fx()).toEqual([]);
    journal.close();
  }, 30_000);

  describe("following the song's chords", () => {
    const sounds = (assetId: string, frames: number[], more = {}) =>
      frames.map((frame) => ({ assetId, frame, ...more }));
    const shifts = (items: TimelineItem[]) =>
      items.map((i) => (i.kind === "audio" ? (i.pitchSemitones ?? 0) : null));
    // Chords of 2 s (60 frames) in C major.
    const SONG_CHORDS: [number, string, number?][] = [
      [0, "C"],
      [2, "F"],
      [4, "G"],
      [6, "Am", 0.5],
    ];
    const run = async (input: Record<string, unknown>, chords = SONG_CHORDS, sure = 0.9) => {
      const { call, fx, journal } = await setup(sure, undefined, undefined, undefined, chords);
      const out = await call("place_sounds", { ...base, ...input });
      expect(out.isError).toBeUndefined();
      const placed = { shifts: shifts(fx()), items: fx(), text: out.content };
      const undone = await call("undo", {});
      expect(undone.content).toStartWith("Undid 1 step.");
      expect(fx()).toEqual([]);
      journal.close();
      return placed;
    };

    test("a note goes to the chord there, and tuneTo key keeps the home notes", async () => {
      const frames = [30, 90, 150];
      // D over C goes to C or E, over F to C, over G it is already in the chord.
      const followed = await run({ sounds: sounds(NOTE, frames) });
      expect(followed.shifts).toEqual([-2, -2, 0]);
      expect(followed.text).toContain("-2 st over F");
      expect(followed.text).toContain("over G");
      expect(followed.text).not.toContain("Notes:");
      const home = await run({ tuneTo: "key", sounds: sounds(NOTE, frames) });
      expect(home.shifts).toEqual([-2, -2, -2]);
      expect(home.text).not.toContain("over ");
    }, 30_000);

    test("a chord sound goes to the chord there", async () => {
      const { shifts } = await run({ sounds: sounds(CHORD, [30, 90, 150]) });
      expect(shifts).toEqual([0, 5, -5]);
    }, 30_000);

    test("a sound ringing over a change takes the shared note, or goes home", async () => {
      // 0.6 s from f55 rings into F: only C is in both C and F.
      const note = await run({ sounds: sounds(NOTE, [55]) });
      expect(note.shifts).toEqual([-2]);
      // F and G share nothing, so C's nearest home note.
      const none = await run({ sounds: sounds(NOTE, [115]) });
      expect(none.shifts).toEqual([-2]);
      expect(none.text).not.toContain("over ");
      const chord = await run({ sounds: sounds(CHORD, [115]) });
      expect(chord.shifts).toEqual([0]);
    }, 30_000);

    test("an unclear chord falls back to the home notes and says where", async () => {
      const some = await run({ sounds: sounds(NOTE, [150, 200, 225]) });
      expect(some.shifts).toEqual([0, -2, -2]);
      expect(some.text).toContain("Chord unclear at f200, f225: the key's home notes are used.");
      const all = await run({ sounds: sounds(NOTE, [150]) }, []);
      expect(all.shifts).toEqual([-2]);
      expect(all.text).toContain(
        "No clear chords measured for the song; the key's home notes are used.",
      );
    }, 30_000);

    test("an unclear key still follows clear chords; with neither nothing is tuned", async () => {
      const { shifts, text } = await run({ sounds: sounds(NOTE, [90, 200]) }, undefined, 0.3);
      expect(shifts).toEqual([-2, 0]);
      expect(text).toContain("Chord unclear at f200: no clear key either, so not tuned.");
    }, 30_000);

    test("an explicit semitones wins, and fits when it lands on the chord", async () => {
      const fits = await run({ sounds: sounds(NOTE, [150], { semitones: -3 }) });
      expect(fits.shifts).toEqual([-3]);
      expect(fits.text).not.toContain("Notes:");
      const clash = await run({ sounds: sounds(NOTE, [150], { semitones: 1 }) });
      expect(clash.shifts).toEqual([1]);
      expect(clash.text).toContain("D# is not a chord tone");
    }, 30_000);

    const rising = (frames: number[], assetId = NOTE) =>
      frames.map((frame, step) => ({ assetId, frame, step }));

    test("a set of three rises through the chords, rings over itself and is one undo step", async () => {
      // D: C over C, then the next note of F (F), then of G (G).
      const { shifts, items, text } = await run({ sounds: rising([50, 64, 122]) });
      expect(shifts).toEqual([-2, 3, 5]);
      const ends = items.map((i) => i.range.out.value);
      expect(ends[0]!).toBeGreaterThan(items[1]!.range.in.value);
      expect(text).not.toContain("Notes:");
    }, 30_000);

    test("falling steps fall, and the order given doesn't matter", async () => {
      const set = [0, -1, -2].map((step, i) => ({ assetId: NOTE, frame: 10 + 12 * i, step }));
      expect((await run({ sounds: set })).shifts).toEqual([-2, -7, -10]);
      expect((await run({ sounds: [...set].reverse() })).shifts).toEqual([-2, -7, -10]);
    }, 30_000);

    test("without a song a set is built on the sound's own note", async () => {
      const { shifts } = await run({ musicItemId: undefined, sounds: rising([10, 25, 40]) });
      expect(shifts).toEqual([0, 4, 7]);
    }, 30_000);

    test("a chord's set steps by octaves, with a note", async () => {
      const { shifts, text } = await run({ sounds: rising([5, 20], CHORD) });
      expect(shifts).toEqual([0, 12]);
      expect(text).toContain("steps by octaves; use a one-note sound for closer steps.");
    }, 30_000);

    test("a set names a chord only when it was tuned to it", async () => {
      // A major has C#, outside C major, so a chord sound stays home while one note follows.
      const chord = await run({ sounds: rising([5, 20], CHORD) }, [[0, "A"]]);
      expect(chord.shifts).toEqual([0, 12]);
      expect(chord.text).not.toContain("over ");
      const note = await run({ sounds: rising([5, 20]) }, [[0, "A"]]);
      expect(note.text).toContain("over A");
    }, 30_000);
  });

  describe("levels without gainDb", () => {
    const placed = async (change: (p: Project) => void, sounds: Record<string, unknown>[]) => {
      const project = startProject();
      project.assets.find((a) => a.id === HIT)!.soundLufs = -10;
      change(project);
      const { call, fx, journal } = await setup(0.9, undefined, project);
      const { musicItemId: _song, ...plain } = base;
      const out = await call("place_sounds", {
        ...plain,
        sounds: sounds.map((s) => ({ assetId: HIT, semitones: 0, ...s })),
      });
      const gains = fx().map((i) => ("gainMilliDecibels" in i ? i.gainMilliDecibels / 1000 : null));
      journal.close();
      return { gains, text: out.content };
    };
    const heard = (lufs: number | null) => (p: Project) => {
      p.assets.find((a) => a.id === SONG)!.soundLufs = lufs;
    };

    test("sit the style's calm distance under the voice or song as it plays", async () => {
      const { gains, text } = await placed(
        (p) => {
          heard(-20)(p);
          const [track] = p.sequences[0]!.tracks;
          if (track!.kind !== "audio") throw new Error("no audio track");
          track!.gainMilliDecibels = -2000;
        },
        [{ frame: 30 }],
      );
      // -22 heard, 14 under, from an effect at -10.
      expect(gains).toEqual([-26]);
      expect(text).toContain("under the loudest other sound, -22 LUFS.");
      expect(text).toContain("-26 dB");
    });

    test("come closer with the plan's energy, and an asked level is kept, 0 included", async () => {
      const { gains } = await placed(
        (p) => {
          heard(-20)(p);
          const part = { mood: 0, tension: 0 };
          p.sequences[0]!.plan = {
            leads: "song",
            parts: [
              { ...part, startFrame: 0, endFrame: 60, energy: 0.5 },
              { ...part, startFrame: 60, endFrame: 120, energy: 1 },
            ],
          };
        },
        [{ frame: 30 }, { frame: 90 }, { frame: 150 }, { frame: 200, gainDb: 0 }],
      );
      expect(gains).toEqual([-20, -16, -24, 0]);
    });

    test("use the style's target when nothing else can be heard", async () => {
      const silent = await placed(heard(null), [{ frame: 30 }]);
      const muted = await placed(
        (p) => {
          heard(-5)(p);
          const [track] = p.sequences[0]!.tracks;
          if (track!.kind === "audio") track!.muted = true;
        },
        [{ frame: 30 }],
      );
      const silenced = await placed(
        (p) => {
          heard(-14)(p);
          const item = p.sequences[0]!.tracks[0]!.items[0]!;
          if (item.kind === "audio") item.gainMilliDecibels = -96_000;
        },
        [{ frame: 30 }],
      );
      for (const { gains, text } of [silent, muted, silenced]) {
        expect(gains).toEqual([-20]);
        expect(text).toContain("under the style's target, -16 LUFS.");
      }
    });

    type SoundKey = NonNullable<Extract<TimelineItem, { kind: "audio" }>["soundKeys"]>[number];
    test("follow a song's volume keys at their loudest, not its place keys", async () => {
      const keyed = (soundKeys: SoundKey[]) =>
        placed(
          (p) => {
            heard(-20)(p);
            const item = p.sequences[0]!.tracks[0]!.items[0]!;
            if (item.kind === "audio") item.soundKeys = soundKeys;
          },
          [{ frame: 30 }],
        );
      const gain = (frame: number, value: number, easing?: string): SoundKey => ({
        property: "gainMilliDecibels",
        frame,
        value,
        ...(easing ? { easing } : {}),
      });
      const place: SoundKey = { property: "panPermille", frame: 0, value: 1000 };

      expect((await keyed([place])).gains).toEqual([-24]);
      const low = await keyed([place, gain(0, -12_000)]);
      expect(low.gains).toEqual([-36]);
      expect(low.text).toContain("under the loudest other sound, -32 LUFS.");
      const swell = await keyed([gain(10, -12_000), gain(45, 6000), gain(80, -12_000)]);
      expect(swell.gains).toEqual([-18]);
      // The spring passes its last key, so the song gets louder than either key says.
      const spring = await keyed([gain(0, -12_000, "strong"), gain(60, 0)]);
      expect(spring.gains[0]!).toBeGreaterThan(-24);
    }, 30_000);

    test("count a video clip's own sound", async () => {
      const { gains } = await placed(
        (p) => {
          heard(-40)(p);
          p.assets.push({ id: id(8), name: "c", path: paths.pad!, media: "video", soundLufs: -14 });
          const { range, sourceIn } = p.sequences[0]!.tracks[0]!.items[0] as never as Extract<
            TimelineItem,
            { kind: "audio" }
          >;
          p.sequences[0]!.tracks.unshift({
            id: id(23),
            kind: "video",
            items: [
              {
                id: id(33),
                kind: "video",
                range,
                sourceIn,
                source: { kind: "asset", assetId: id(8) },
                gainMilliDecibels: -1000,
                transform: {
                  positionXPermille: 0,
                  positionYPermille: 0,
                  scaleXPermille: 1000,
                  scaleYPermille: 1000,
                  rotationMilliDegrees: 0,
                  opacityPermille: 1000,
                },
              },
            ],
          });
        },
        [{ frame: 30 }],
      );
      expect(gains).toEqual([-19]);
    });
  });

  test("a short low chord shifted by hand measures in the key it was moved to", async () => {
    const path = join(dir, "low.wav");
    writeWav(path, noteSound([48, 52, 55], { decay: 0.4 }));
    const project = startProject();
    project.assets.push({ id: id(8), name: "low", path, media: "audio" });
    const { call, lines, journal } = await setup(0.9, undefined, project);
    const out = await call("place_sounds", {
      ...base,
      sounds: [{ assetId: id(8), frame: 30, semitones: -1 }],
    });
    expect(lines.some((l) => l.startsWith("sound measure done"))).toBe(true);
    expect(out.content).not.toContain("re-measure failed");
    expect(out.content).not.toContain("after the shift");
    journal.close();
  }, 30_000);

  test("a user edit made during the analysis makes the placement stale, adding nothing", async () => {
    let edited = false;
    // The user renames the project right after the tool reads the timeline.
    const { call, fx, journal } = await setup(0.9, (j) => ({
      ...j,
      load: (projectId) => {
        const snapshot = j.load(projectId);
        if (!edited) {
          edited = true;
          j.apply(projectId, {
            baseRevision: snapshot.revision,
            commands: [
              { type: "setProperty", target: "project", id: PROJECT, key: "name", value: "Mine" },
            ],
            actor: "user",
            label: "rename",
          });
        }
        return snapshot;
      },
    }));
    const out = await call("place_sounds", { ...base, sounds: [{ assetId: HIT, frame: 30 }] });
    expect(out).toEqual({
      content: "Project changed: expected revision 0, found 1. Reload and retry.",
      isError: true,
    });
    expect(fx()).toEqual([]);
    expect(journal.load(PROJECT).project.name).toBe("Mine");
    journal.close();
  }, 30_000);

  test("broken input is an error that names the fix", async () => {
    const { call, journal } = await setup();
    const snap = await call("place_sounds", {
      sequenceId: SEQ,
      trackId: FX_TRACK,
      snap: "beat",
      sounds: [{ assetId: HIT, frame: 1 }],
    });
    expect(snap).toEqual({
      content: "snap needs musicItemId: pass the song's item.",
      isError: true,
    });
    const track = await call("place_sounds", {
      ...base,
      trackId: id(77),
      sounds: [{ assetId: HIT, frame: 1 }],
    });
    expect(track.content).toBe(
      `No audio track ${id(77)} in sequence ${SEQ}. Add one with edit_timeline addTrack.`,
    );
    journal.close();
  });
});

describe("score_tones", () => {
  test("without a cached transcript it says to read one and still places notes", async () => {
    const { call, fx, journal } = await setup();
    const out = await call("score_tones", {
      ...base,
      assetIds: [HIT, PAD],
      voiceItemId: SONG_ITEM,
      toFrame: 90,
    });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain(
      `No transcript cached for asset ${SONG}; call read_transcript on it, then score_tones again`,
    );
    expect(out.content).toStartWith("Placed ");
    const items = fx();
    // A texture on the first downbeat (frame 0) and melody hits from the next bar.
    expect(
      items.some(
        (i) => i.kind === "audio" && i.source.kind === "asset" && i.source.assetId === PAD,
      ),
    ).toBe(true);
    expect(
      items.filter(
        (i) => i.kind === "audio" && i.source.kind === "asset" && i.source.assetId === HIT,
      ).length,
    ).toBeGreaterThan(0);
    journal.close();
  }, 30_000);

  test("one-note sounds walk the chord tones; a chord-only melody says it cannot", async () => {
    const flat = "Every melody sound is a chord, so the melody stays on one or two notes";
    const unclear = `${WIDE}: one note or a chord is unclear; tuned as a major chord.`;
    const { call, fx, journal } = await setup();
    const shifts = () => new Set(fx().map((i) => (i.kind === "audio" ? i.pitchSemitones : null)));
    const walk = await call("score_tones", { ...base, assetIds: [NOTE], toFrame: 120 });
    expect(shifts()).toEqual(new Set([-2, 2, 5]));
    expect(walk.content).not.toContain(flat);
    await call("undo", {});
    const chords = await call("score_tones", { ...base, assetIds: [HIT, WIDE], toFrame: 120 });
    expect(chords.content.split(flat)).toHaveLength(2);
    expect(chords.content.split(unclear)).toHaveLength(2);
    journal.close();
  }, 30_000);

  test("a stretched, trimmed voice keeps notes off its stressed words", async () => {
    const path = join(dir, "voice.wav");
    writeWav(path, new Float32Array(3 * RATE * CHANNELS));
    const project = startProject();
    project.assets.push({ id: VOICE, name: "voice", path, media: "audio" });
    project.sequences[0]!.tracks.push({
      id: id(23),
      kind: "audio",
      items: [
        {
          id: id(32),
          kind: "audio",
          range: { in: t(30), out: t(90) },
          source: { kind: "asset", assetId: VOICE },
          sourceIn: t(15),
          gainMilliDecibels: 0,
          timeRatio: 2,
        },
      ],
    });
    const { call, journal, cacheDir } = await setup(0.9, undefined, project);
    const cache = join(cacheDir, await sourceDigest(path));
    mkdirSync(cache, { recursive: true });
    // Source 1.0-1.4 s plays at 2.0-2.8 s; the other two words are outside the trimmed item.
    const words = [
      { text: "early", startMs: 0, endMs: 200, confidence: 0.9 },
      { text: "mountain", startMs: 1000, endMs: 1400, confidence: 0.9 },
      { text: "later", startMs: 2200, endMs: 2400, confidence: 0.9 },
    ];
    writeFileSync(
      join(cache, CACHE_FILES.transcript),
      JSON.stringify({ languageCode: "en", speechModel: "universal-2", text: "", words }),
    );
    const out = await call("score_tones", {
      ...base,
      assetIds: [HIT],
      voiceItemId: id(32),
      toFrame: 150,
      notesPerBar: 4,
    });
    expect(out.isError).toBeUndefined();
    // Beats f60 and f75 fall on "mountain".
    const cues = [...out.content.matchAll(/^f(\d+) \S+ item /gm)].map((m) => Number(m[1]));
    expect(cues).toEqual([0, 15, 30, 45, 90, 105, 120, 135]);
    expect(out.content).toContain("Beats left empty: 2 on stressed words, 0 under speech");
    // The hit at f0 is cut to 8 frames; its correct shift must not read as a miss.
    expect(out.content).not.toContain("after the shift");
    journal.close();
  }, 30_000);
});

describe("a song shifted by part of a semitone", () => {
  const songAt = (pitchSemitones: number) => {
    const project = startProject();
    const item = project.sequences[0]!.tracks[0]!.items[0]!;
    if (item.kind !== "audio") throw new Error("no audio item");
    item.pitchSemitones = pitchSemitones;
    return project;
  };
  const shiftsOf = (items: TimelineItem[]) =>
    items.map((i) => (i.kind === "audio" ? i.pitchSemitones : null));

  test("place_sounds: automatic shifts follow it, and only a clashing explicit one is noted", async () => {
    const { call, fx, journal } = await setup(0.9, undefined, songAt(0.5));
    const place = (semitones?: number) =>
      call("place_sounds", {
        ...base,
        sounds: [{ assetId: CHORD, frame: 30, ...(semitones === undefined ? {} : { semitones }) }],
      });
    for (const semitones of [undefined, 0.5]) {
      const out = await place(semitones);
      expect(shiftsOf(fx())).toEqual([0.5]);
      expect(out.content).not.toContain("Notes:");
      await call("undo", {});
    }
    const clash = await place(1);
    expect(shiftsOf(fx())).toEqual([1]);
    expect(clash.content).toContain(
      "+1 st lands between two notes of the song, which plays -0.5 st off (nearest D); +0.5 st would fit C# major.",
    );
    journal.close();
  }, 30_000);

  test("score_tones: every shift carries the remainder", async () => {
    const { call, fx, journal } = await setup(0.9, undefined, songAt(0.4));
    const out = await call("score_tones", { ...base, assetIds: [NOTE], toFrame: 120 });
    expect(new Set(shiftsOf(fx()))).toEqual(new Set([-1.6, 2.4, 5.4]));
    expect(out.content).not.toContain("after the shift");
    journal.close();
  }, 30_000);
});

describe("an unsure song key", () => {
  const unclear = "No clear key measured for the song (confidence below 0.5)";

  test("place_sounds places the hit untuned with a note", async () => {
    const { call, fx, journal } = await setup(0.3, undefined, undefined, undefined, []);
    const out = await call("place_sounds", { ...base, sounds: [{ assetId: HIT, frame: 30 }] });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain(`${unclear}; sounds not tuned. Pass semitones to tune them.`);
    const [item] = fx();
    if (item?.kind !== "audio") throw new Error("no audio item");
    expect(item.pitchSemitones ?? 0).toBe(0);
    journal.close();
  }, 30_000);

  test("score_tones places nothing and says why", async () => {
    const { call, fx, journal } = await setup(0.3, undefined, undefined, undefined, []);
    const out = await call("score_tones", { ...base, assetIds: [HIT], toFrame: 120 });
    expect(out.content).toBe(
      `Nothing placed: ${unclear} (item ${SONG_ITEM}). Use place_sounds with semitones.`,
    );
    expect(fx()).toEqual([]);
    journal.close();
  }, 30_000);

  test("score_tones blames the key, not the sounds or beats, when only chords are clear", async () => {
    const { call, fx, journal } = await setup(0.3, undefined, undefined, undefined, [
      [0, "C", 0.5],
      [4, "C"],
    ]);
    const long = await call("score_tones", { ...base, assetIds: [PAD] });
    expect(long.content).toStartWith(
      `Nothing placed: ${unclear}, so only tonal sounds under 1.5 s can follow its chords.`,
    );
    const padNote =
      "1 long sound not placed: it needs the song's key, which is unclear. Use place_sounds with semitones.";
    expect(long.content).toContain(padNote);
    expect(long.content).not.toContain("left empty");
    const early = await call("score_tones", { ...base, assetIds: [NOTE], toFrame: 120 });
    expect(early.content).toStartWith("Nothing placed: no free beat with a clear chord in f0-f120");
    expect(early.content).toContain(unclear);
    expect(early.content).not.toContain("long sound");
    expect(fx()).toEqual([]);
    const both = await call("score_tones", { ...base, assetIds: [PAD, NOTE], toFrame: 180 });
    expect(both.content).toContain(padNote);
    expect(both.content).toContain("8 beats left empty: no clear chord or key there.");
    expect(fx().length).toBeGreaterThan(0);
    expect(
      fx().every(
        (i) => i.kind === "audio" && i.source.kind === "asset" && i.source.assetId === NOTE,
      ),
    ).toBe(true);
    journal.close();
  }, 30_000);
});

describe("re-measure notes", () => {
  const frameUs = 1e6 / 30;
  // 120 BPM: a bar is 2 s, 60 frames.
  const song = {
    frames: { beats: [], downbeats: [], sections: [] },
    key: null,
    chords: [],
    detune: 0,
    tempoBpm: 120,
  };
  const cue = (over: Partial<SoundCue> = {}) =>
    ({
      cueFrame: 30,
      assetId: "hit",
      kind: "hit",
      lengthFrames: 60,
      semitones: 0,
      timeRatio: 1,
      ...over,
    }) as SoundCue;
  const reading = (tonic: string, mode: "major" | "minor", cls = "tonal") =>
    ({ class: cls, key: { tonic, mode, confidence: 0.9 }, tempo: null }) as ToneReading;
  const dMinor = reading("D", "minor");

  test("barNote: only pads or stretched sounds off whole bars by over a frame", () => {
    expect(barNote(cue({ lengthFrames: 75 }), song, frameUs)).toBeNull();
    expect(barNote(cue({ kind: "pad", lengthFrames: 75 }), null, frameUs)).toBeNull();
    expect(barNote(cue({ kind: "pad", lengthFrames: 61 }), song, frameUs)).toBeNull();
    expect(barNote(cue({ timeRatio: 2, lengthFrames: 75 }), song, frameUs)).toBe(
      "f30 hit: plays 1.25 bars, not whole bars (trimmed or clipped).",
    );
  });

  test("attackNote: missing or off by over a frame, only when the sound had an attack", () => {
    expect(attackNote(cue(), { attack: false }, undefined, 0, frameUs)).toBeNull();
    expect(attackNote(cue(), { attack: true }, undefined, 0, frameUs)).toBe(
      "f30 hit: no attack measured after processing.",
    );
    expect(attackNote(cue(), { attack: true }, 30_000, 0, frameUs)).toBeNull();
    expect(attackNote(cue(), { attack: true }, 10_000, 60_000, frameUs)).toBe(
      "f30 hit: attack measured -50 ms off the cue; move frame or pick a sharper sound.",
    );
  });

  test("keyNote: a shifted tonal sound measured in the wrong key or mode", () => {
    const up2 = cue({ semitones: 2 });
    expect(keyNote(cue(), { tone: dMinor }, dMinor)).toBeNull();
    expect(keyNote(up2, { tone: null }, dMinor)).toBeNull();
    expect(keyNote(up2, { tone: dMinor }, reading("E", "minor"))).toBeNull();
    expect(keyNote(up2, { tone: dMinor }, reading("D", "minor", "noise"))).toBeNull();
    expect(keyNote(up2, { tone: dMinor }, dMinor)).toBe(
      "f30 hit: measured D minor after the shift, wanted E minor (wrong_key).",
    );
    expect(keyNote(up2, { tone: dMinor }, reading("E", "major"))).toBe(
      "f30 hit: measured E major after the shift, wanted E minor (wrong_mode).",
    );
    // One note has no mode, so only its name counts.
    const one = { tone: { ...dMinor, voicing: "note" as const } };
    expect(keyNote(up2, one, reading("E", "major"))).toBeNull();
    expect(keyNote(up2, one, reading("F", "major"))).toBe(
      "f30 hit: measured F after the shift, wanted E (wrong_key).",
    );
    expect(keyNote(cue({ semitones: 1.5 }), { tone: dMinor }, dMinor)).toBeNull();
  });

  test("keyNote: a detuned song's shift is checked against the whole note it aims for", () => {
    const wrong = "f30 hit: measured G minor after the shift, wanted E minor (wrong_key).";
    const g = reading("G", "minor");
    expect(keyNote(cue({ semitones: 1.5 }), { tone: dMinor }, g, -0.5)).toBe(wrong);
    expect(
      keyNote(cue({ semitones: 1.5 }), { tone: dMinor }, reading("E", "minor"), -0.5),
    ).toBeNull();
    expect(keyNote(cue({ semitones: 2.2 }), { tone: dMinor }, reading("F", "minor"), 0.2)).toBe(
      "f30 hit: measured F minor after the shift, wanted E minor (wrong_key).",
    );
    // A whole shift is still checked as given.
    expect(keyNote(cue({ semitones: 2 }), { tone: dMinor }, g, -0.5)).toBe(wrong);
  });
});

describe("tune", () => {
  const eMinor = { tonic: "E", mode: "minor" as const };
  const run = (
    voicing: ToneReading["voicing"],
    semitones?: number,
    key: typeof eMinor | null = eMinor,
    over: Partial<ToneReading> = {},
  ) => {
    const tone: ToneReading = {
      class: "tonal",
      tonality: 0.9,
      key: { tonic: "C", mode: "major", confidence: 0.9 },
      voicing,
      tempo: null,
      ...over,
    };
    const notes: string[] = [];
    return [tune({ tone }, key, semitones, "f1 x", notes), ...notes];
  };

  test("automatic: a note to the nearest chord tone, a chord to its home, unclear with a note", () => {
    expect(run("note")).toEqual([-1]);
    expect(run("chord")).toEqual([-5]);
    expect(run("unclear")).toEqual([
      -5,
      "f1 x: one note or a chord is unclear; tuned as a major chord.",
    ]);
  });

  test("explicit: kept as given, with a note only when it clashes", () => {
    expect(run("chord", 0)).toEqual([0]);
    expect(run("note", -1)).toEqual([-1]);
    const clash = "f1 x: B major has notes outside E minor (D#); -5 st (G major) would fit.";
    expect(run("chord", -1)).toEqual([-1, clash]);
    expect(run("unclear", -1)).toEqual([-1, clash]);
    expect(run("note", 2)).toEqual([
      2,
      "f1 x: D is not a chord tone of E minor (E G B); -1 st would be.",
    ]);
  });

  test("explicit: a shift between two notes says so", () => {
    expect(run("chord", -4.6)).toEqual([
      -4.6,
      "f1 x: -4.6 st lands between two notes (nearest G); -5 st would fit E minor.",
    ]);
    expect(run("chord", -4.95)).toEqual([-4.95]);
  });

  test("a detuned song: shifts and suggestions carry its remainder", () => {
    const at = (voicing: ToneReading["voicing"], semitones: number | undefined, detune: number) => {
      const tone: ToneReading = {
        class: "tonal",
        tonality: 0.9,
        key: { tonic: "C", mode: "major", confidence: 0.9 },
        voicing,
        tempo: null,
      };
      const notes: string[] = [];
      return [tune({ tone }, eMinor, semitones, "f1 x", notes, detune), ...notes];
    };
    expect(at("chord", undefined, 0.4)).toEqual([-4.6]);
    expect(at("chord", -4.6, 0.4)).toEqual([-4.6]);
    expect(at("chord", -0.6, 0.4)).toEqual([
      -0.6,
      "f1 x: B major has notes outside E minor (D#); -4.6 st (G major) would fit.",
    ]);
    expect(at("note", 2.4, 0.4)).toEqual([
      2.4,
      "f1 x: D is not a chord tone of E minor (E G B); -0.6 st would be.",
    ]);
  });

  test("noise, an unsure key and a song without a key are not tuned", () => {
    const noise = { class: "noise", key: null } as const;
    expect(run(null, undefined, eMinor, noise)).toEqual([0, "f1 x: noise, not tuned."]);
    expect(run("chord", undefined, eMinor, { key: null })).toEqual([
      0,
      "f1 x: no clear key, not tuned; pass semitones to tune it.",
    ]);
    expect(run("chord", undefined, null)).toEqual([0]);
    expect(run("chord", 3, null)).toEqual([3]);
  });
});

describe("song reading", () => {
  const asset = { kind: "asset", assetId: SONG };
  const audio = (over: object = {}) => ({ kind: "audio", source: asset, ...over }) as TimelineItem;
  const tone = (confidence: number, bpm: number | null = null, cls = "tonal") =>
    ({
      class: cls,
      key: { tonic: "A", mode: "minor", confidence },
      tempo: bpm === null ? null : { bpm },
    }) as ToneReading;

  test("songAssetId: audio and video play their asset, other items none", () => {
    expect(songAssetId(audio())).toBe(SONG);
    expect(songAssetId({ kind: "video", source: asset } as TimelineItem)).toBe(SONG);
    expect(songAssetId({ kind: "image", assetId: SONG } as TimelineItem)).toBeNull();
    expect(songAssetId(audio({ source: { kind: "sequence", sequenceId: SEQ } }))).toBeNull();
  });

  test("songPlayback: audio rounds its shift and keeps its stretch; video plays as is", () => {
    expect(songPlayback(audio())).toEqual({ shift: 0, detune: 0, ratio: 1 });
    expect(songPlayback(audio({ pitchSemitones: 2.4, timeRatio: 0.5 }))).toEqual({
      shift: 2,
      detune: 0.4,
      ratio: 0.5,
    });
    expect(
      songPlayback({ kind: "video", source: asset, pitchSemitones: 3 } as unknown as TimelineItem),
    ).toEqual({ shift: 0, detune: 0, ratio: 1 });
  });

  test("songKey: a sure tonal reading moves by the shift, wrapping the octave", () => {
    expect(songKey(tone(0.9), 0)).toEqual({ tonic: "A", mode: "minor" });
    expect(songKey(tone(0.9), 3)).toEqual({ tonic: "C", mode: "minor" });
    expect(songKey(tone(0.9), -10)).toEqual({ tonic: "B", mode: "minor" });
    expect(songKey(tone(0.1), 0)).toBeNull();
    expect(songKey(tone(0.9, null, "noise"), 0)).toBeNull();
    expect(songKey(null, 0)).toBeNull();
  });

  test("songChords: trimmed, stretched and shifted, with changes moved to a close beat", () => {
    const span = (startS: number, endS: number, tonic: "C" | "B") => ({
      startUs: startS * 1e6,
      endUs: endS * 1e6,
      tonic,
      mode: "major" as const,
      confidence: 0.9,
    });
    const chords = [span(0, 1.9, "C"), span(1.9, 4.3, "B"), span(4.3, 9, "C")];
    // Plays source 1 s to 6 s at double length from frame 30: 30 + (s - 1) * 60.
    const item = audio({
      range: { in: t(30), out: t(330) },
      sourceIn: t(30),
      timeRatio: 2,
    });
    const read = songChords(chords, item, rate, [0, 1, 2, 3, 4], 2);
    // 1.9 s moves to the beat at 2 s; 4.3 s has no beat within 0.15 s and stays.
    expect(read.map((c) => [c.tonic, c.startFrame, c.endFrame])).toEqual([
      ["D", 30, 90],
      ["C#", 90, 228],
      ["D", 228, 330],
    ]);
    // Past the last chord read (120 s of a long song) nothing is known.
    expect(
      songChords(
        [span(0, 120, "C")],
        audio({ range: { in: t(0), out: t(100) }, sourceIn: t(3700) }),
        rate,
        [],
        0,
      ),
    ).toEqual([]);
  });

  test("songTempo: beats first, then the tone reading, scaled by the stretch", () => {
    expect(songTempo(120, tone(0.9, 90), 0.5)).toBe(240);
    expect(songTempo(null, tone(0.9, 90), 1)).toBe(90);
    expect(songTempo(null, tone(0.9), 1)).toBeNull();
    expect(songTempo(null, null, 2)).toBeNull();
  });
});
