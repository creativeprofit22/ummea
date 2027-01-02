import { expect, test } from "bun:test";
import { endLevelDb, soundNotes, type SoundAsked, type SoundFound } from "./sound-check";

const asked = (more: Partial<SoundAsked> = {}): SoundAsked => ({
  kind: "music",
  seconds: 60,
  key: { tonic: "D", mode: "minor" },
  bpm: 124,
  ...more,
});
const found = (more: Partial<SoundFound> = {}): SoundFound => ({
  durationS: 60,
  tonal: true,
  key: { tonic: "D", mode: "minor" },
  voicing: "chord",
  tempoBpm: 124,
  endDb: -60,
  ...more,
});

test("what was asked for gives no notes, the relative key included", () => {
  expect(soundNotes(asked(), found())).toEqual([]);
  expect(soundNotes(asked(), found({ key: { tonic: "F", mode: "major" } }))).toEqual([]);
  // One note fits when it is in the key's chord; "D" alone takes either mode.
  const note = found({ key: { tonic: "A", mode: "major" }, voicing: "note" });
  expect(soundNotes(asked({ kind: "tonal" }), note)).toEqual([]);
  expect(soundNotes(asked({ key: { tonic: "D", mode: null } }), found())).toEqual([]);
  expect(soundNotes({ kind: "hit", seconds: 2 }, found({ durationS: 2, key: null }))).toEqual([]);
});

test("a wrong key: an exact shift for music, place_sounds for an effect", () => {
  const off = found({ key: { tonic: "E", mode: "minor" } });
  expect(soundNotes(asked(), off)).toEqual([
    "Measured E minor, asked for D minor: set pitchSemitones -2 on its item, or make another take.",
  ]);
  // D major shares no scale with D minor; its home there is F major.
  const mode = found({ key: { tonic: "D", mode: "major" } });
  expect(soundNotes(asked(), mode)[0]).toContain("pitchSemitones 3");
  expect(soundNotes(asked({ kind: "pad" }), off)[0]).toEndWith(
    "place_sounds tunes it to the song with musicItemId.",
  );
  expect(soundNotes(asked(), found({ key: null }))[0]).toStartWith("Key unclear");
});

test("tempo: 3% is fine, a half or double reading is named, else the exact timeRatio", () => {
  const says = (tempoBpm: number | null) => soundNotes(asked(), found({ tempoBpm }));
  expect(says(127.5)).toEqual([]);
  expect(says(62)[0]).toContain("half the 124");
  expect(says(248)[0]).toContain("double the 124");
  // 136.4 BPM slowed 1.1 times plays at 124.
  expect(says(136.4)[0]).toContain("set timeRatio 1.1 ");
  expect(says(null)[0]).toStartWith("Tempo unclear");
});

test("length and ending", () => {
  const says = (kind: SoundAsked["kind"], seconds: number, more: Partial<SoundFound>) =>
    soundNotes({ kind, seconds }, found(more));
  expect(says("hit", 2, { durationS: 2.4 })).toEqual([]);
  expect(says("whoosh", 1, { durationS: 2.27 })).toEqual([
    "2.3 s long, asked for 1: trim its item.",
  ]);
  expect(says("music", 60, { durationS: 50.8 })[0]).toContain("ask for more seconds");
  expect(says("pad", 8, { durationS: 8, endDb: -23.1 })[0]).toStartWith("Still loud when it ends");
  for (const kind of ["place", "riser"] as const)
    expect(says(kind, 8, { durationS: 8, endDb: -5 })).toEqual([]);
  expect(says("everyday", 1.5, { durationS: 1.48, endDb: -29.5 })).toEqual([]);
});

test("the end level reads the last 50 ms against the loudest", () => {
  const rate = 1000;
  const tone = Float32Array.from({ length: 1000 }, (_, i) => (i % 2 ? 1 : -1));
  expect(endLevelDb(tone, rate)).toBe(0);
  const faded = tone.map((v, i) => (i >= 900 ? v / 100 : v));
  expect(endLevelDb(faded, rate)).toBe(-40);
  expect(endLevelDb(new Float32Array(1000), rate)).toBeNull();
  expect(endLevelDb(tone.slice(0, 20), rate)).toBeNull();
});
