import { describe, expect, test } from "bun:test";
import {
  TONE_SCORE_STRESS_GUARD_US,
  beatGrid,
  planToneScore,
  speechPhrases,
  stressedWords,
  type ToneCandidate,
  type ToneScoreWord,
} from "./tone-score";

// 30 fps, 120 BPM: a beat every 15 frames, a downbeat every 60.
const frameUs = (f: number) => Math.round((f * 1_000_000) / 30);
const beats = Array.from({ length: 32 }, (_, i) => i * 15);
const downbeats = beats.filter((_, i) => i % 4 === 0);
const grid = beatGrid(beats, downbeats, frameUs);
const key = { tonic: "C", mode: "major" as const };
const s = (seconds: number) => Math.round(seconds * 1_000_000);
const word = (text: string, from: number, to: number): ToneScoreWord => ({
  text,
  startUs: s(from),
  endUs: s(to),
});
// Two phrases: 1.9-2.65 s holds the 2.0 s downbeat; "home" ends it and "answer" is long, so both
// are stressed and the pulses at 2.5 and 3.5 s are kept off them.
const words = [
  word("so", 1.9, 2.1),
  word("we", 2.1, 2.25),
  word("went", 2.25, 2.45),
  word("home", 2.45, 2.65),
  word("the", 3.4, 3.5),
  word("answer", 3.5, 3.9),
];
const tonal = (id: string, tonic: string, durationUs: number): ToneCandidate => ({
  id,
  durationUs,
  tone: { class: "tonal", key: { tonic, mode: "major", confidence: 0.8 }, voicing: "note" },
});
const chord = (id: string, tonic: string, mode: "major" | "minor", durationUs = 400_000) =>
  ({
    id,
    durationUs,
    tone: { class: "tonal", key: { tonic, mode, confidence: 0.8 }, voicing: "chord" },
  }) satisfies ToneCandidate;
const melody = [tonal("m1", "D", 400_000), tonal("m2", "E", 400_000)];

describe("speech", () => {
  test("phrases split at 250 ms gaps and stress marks long and phrase-final content words", () => {
    expect(speechPhrases(words).map((p) => p.words.length)).toEqual([4, 2]);
    expect(stressedWords(words).map((w) => w.text)).toEqual(["home", "answer"]);
  });
});

describe("planToneScore", () => {
  const plan = (extra: Partial<Parameters<typeof planToneScore>[0]> = {}) =>
    planToneScore({ grid, key, sectionStartFrames: [], words, candidates: melody, ...extra });

  test("beats build bars from downbeats", () => {
    expect(grid.slice(0, 5).map((p) => [p.frame, p.bar, p.pulseInBar, p.downbeat])).toEqual([
      [0, 0, 0, true],
      [15, 0, 1, false],
      [30, 0, 2, false],
      [45, 0, 3, false],
      [60, 1, 0, true],
    ]);
  });

  test("no note lands from 80 ms before a stressed word through its end", () => {
    const score = plan({ notesPerBar: 4 });
    for (const w of stressedWords(words))
      for (const note of score.notes) {
        const at = frameUs(note.frame);
        expect(at >= w.startUs - TONE_SCORE_STRESS_GUARD_US && at <= w.endUs).toBe(false);
      }
    expect(score.skipped.onStress).toBeGreaterThan(0);
  });

  test("gap pulses come before speech, and under speech only downbeats play", () => {
    const score = plan({ notesPerBar: 1 });
    // Bar 1 (2.0-3.5 s): the downbeat is under speech, 2.5 and 3.5 s are on stressed words and
    // 3.0 s is a gap; with one note a bar the gap pulse wins.
    const bar1 = score.notes.filter((n) => n.frame >= 60 && n.frame < 120);
    expect(bar1.map((n) => [n.frame, n.underSpeech])).toEqual([[90, false]]);
    const full = plan({ notesPerBar: 4 });
    for (const note of full.notes.filter((n) => n.underSpeech))
      expect(grid.find((p) => p.frame === note.frame)!.downbeat).toBe(true);
    expect(full.notes.filter((n) => n.frame >= 60 && n.frame < 120).map((n) => n.frame)).toEqual([
      60, 90,
    ]);
    expect(full.notes.find((n) => n.frame === 60)!.underSpeech).toBe(true);
  });

  test("two notes a bar spread over beats 1 and 3", () => {
    const beats = new Map(grid.map((p) => [p.frame, p.pulseInBar]));
    const beatsOf = (notesPerBar?: number) => [
      ...new Set(plan({ words: [], notesPerBar }).notes.map((n) => beats.get(n.frame)!)),
    ];
    expect(beatsOf().sort()).toEqual([0, 2]);
    expect(beatsOf(1)).toEqual([0]);
    expect(beatsOf(4).sort()).toEqual([0, 1, 2, 3]);
  });

  test("the melody walks the triad, resolves to the tonic and picks the smallest shift", () => {
    const score = plan();
    expect(score.notes.at(-1)!.pitchClass).toBe(0);
    expect(score.notes.slice(0, 3).map((n) => n.pitchClass)).toEqual([0, 4, 7]);
    for (const n of score.notes) {
      // C from D is -2 and E is +3 from D... the nearer sound wins.
      const from = n.candidateId === "m1" ? 2 : 4;
      expect((((from + n.semitones) % 12) + 12) % 12).toBe(n.pitchClass);
      expect(Math.abs(n.semitones)).toBeLessThanOrEqual(3);
    }
    expect(score.notes[1]).toMatchObject({ candidateId: "m2", semitones: 0 });
  });

  test("each pulse kept off a stressed word is counted once, even when the texture finds no downbeat", () => {
    const small = beatGrid(beats.slice(0, 8), [0, 60], frameUs);
    const stressedOnDownbeats = [word("home", 0, 0.2), word("home", 2, 2.2)];
    const score = plan({
      grid: small,
      words: stressedOnDownbeats,
      candidates: [...melody, tonal("t1", "G", 3_000_000)],
    });
    expect(score.notes.some((n) => n.role === "texture")).toBe(false);
    const distinct = small.filter((p) =>
      stressedWords(stressedOnDownbeats).some(
        (w) => p.atUs >= w.startUs - TONE_SCORE_STRESS_GUARD_US && p.atUs <= w.endUs,
      ),
    );
    expect(distinct.length).toBe(2);
    expect(score.skipped.onStress).toBe(distinct.length);
  });

  test("a texture takes each section's first free downbeat on the tonic; the melody waits a bar", () => {
    const score = plan({
      candidates: [...melody, tonal("t1", "G", 3_000_000)],
      sectionStartFrames: [240],
    });
    const textures = score.notes.filter((n) => n.role === "texture");
    expect(textures.map((n) => [n.frame, n.pitchClass, n.semitones])).toEqual([
      [0, 0, 5],
      [240, 0, 5],
    ]);
    const firstMelody = score.notes.find((n) => n.role === "melody")!;
    expect(firstMelody.frame).toBeGreaterThanOrEqual(60);
    expect(
      score.notes.filter((n) => n.role === "melody" && n.frame >= 240 && n.frame < 300),
    ).toEqual([]);
  });

  test("a chord-only melody stays on the chords that fit the key", () => {
    const score = plan({ candidates: [chord("c1", "D", "major"), chord("c2", "D", "minor")] });
    // C major (-2) is nearer than A minor (-5), and only it reaches a wanted note.
    expect(
      new Set(score.notes.map((n) => `${n.candidateId} ${n.semitones} ${n.pitchClass}`)),
    ).toEqual(new Set(["c1 -2 0"]));
    const minor = plan({ candidates: [chord("c2", "D", "minor")] });
    expect(minor.notes.length).toBe(score.notes.length);
    expect(minor.notes.every((n) => n.semitones === -5 && n.pitchClass === 9)).toBe(true);
  });

  test("a chord that needs no shift does not flatten the melody of a one-note sound", () => {
    const score = plan({ candidates: [chord("c1", "C", "major"), tonal("m1", "D", 400_000)] });
    expect(score.notes.slice(0, 3).map((n) => [n.candidateId, n.pitchClass])).toEqual([
      ["c1", 0],
      ["m1", 4],
      ["m1", 7],
    ]);
  });

  test("a chord texture goes to the home chord of its own mode", () => {
    const pitch = (mode: "major" | "minor", song: Parameters<typeof planToneScore>[0]["key"]) =>
      plan({ key: song, candidates: [chord("t1", "D", mode, 3_000_000)] }).notes[0]!.pitchClass;
    expect([pitch("major", key), pitch("minor", key)]).toEqual([0, 9]);
    const eMinor = { tonic: "E", mode: "minor" as const };
    expect([pitch("major", eMinor), pitch("minor", eMinor)]).toEqual([7, 4]);
  });

  // C until frame 240, then F; unclear from 360.
  const chordAt = (frame: number) =>
    frame < 240 ? key : frame < 360 ? { tonic: "F", mode: "major" as const } : null;

  test("the melody walks the chord at each beat and goes home where the chord is unclear", () => {
    const names = (score: ReturnType<typeof plan>, from: number, to: number) =>
      [
        ...new Set(
          score.notes.filter((n) => n.frame >= from && n.frame < to).map((n) => n.pitchClass),
        ),
      ].sort((a, b) => a - b);
    const score = plan({ words: [], chordAt });
    expect(names(score, 0, 240)).toEqual([0, 4, 7]);
    expect(names(score, 240, 360)).toEqual([0, 5, 9]);
    expect(names(score, 360, 480)).toEqual([0, 4, 7]);
    expect(score.notes.at(-1)!.pitchClass).toBe(0);
    // Without chords the score is the key's, as before.
    expect(plan({ chordAt: () => null })).toEqual(plan());
  });

  test("a section ends on the tonic when its chord has it, else on the chord's root", () => {
    const last = (tonic: string) =>
      plan({ words: [], chordAt: () => ({ tonic, mode: "major" }) }).notes.at(-1)!.pitchClass;
    expect([last("F"), last("G")]).toEqual([0, 7]);
  });

  test("a note names its chord only when it was tuned to it", () => {
    // A major has C#, outside C major, so a chord sound stays home while one note follows.
    const over = (candidates: ToneCandidate[], tonic: string) => [
      ...new Set(
        plan({ words: [], candidates, chordAt: () => ({ tonic, mode: "major" }) }).notes.map(
          (n) => n.over?.tonic ?? null,
        ),
      ),
    ];
    const cMajor = [chord("c1", "C", "major")];
    expect([over(cMajor, "A"), over(cMajor, "F"), over(melody, "A")]).toEqual([
      [null],
      ["F"],
      ["A"],
    ]);
    const home = plan({
      words: [],
      candidates: cMajor,
      chordAt: () => ({ tonic: "A", mode: "major" }),
    });
    expect(home.notes.every((n) => n.semitones === 0 && n.pitchClass === 0)).toBe(true);
  });

  test("without a key only beats with a clear chord play, and no texture", () => {
    const score = plan({
      key: null,
      words: [],
      chordAt,
      candidates: [...melody, tonal("t1", "G", 3_000_000)],
    });
    expect(score.notes.every((n) => n.frame < 360 && n.role === "melody")).toBe(true);
    expect(score.notes.length).toBeGreaterThan(0);
  });

  test("without a key, textures left out and beats with no chord are counted", () => {
    // D minor over bar 1 only.
    const bar1 = (frame: number) => (frame < 60 ? { tonic: "D", mode: "minor" as const } : null);
    const pad = tonal("t1", "G", 3_000_000);
    const unsure = (candidates: ToneCandidate[], spoken: ToneScoreWord[] = []) =>
      plan({ key: null, words: spoken, chordAt: bar1, candidates });
    expect(unsure([pad])).toEqual({
      notes: [],
      usableCandidates: 0,
      texturesWithoutKey: 1,
      skipped: { onStress: 0, underSpeech: 0, noChord: 0, overCap: 0 },
    });
    const both = unsure([...melody, pad]);
    expect(both.notes.map((n) => [n.frame, n.role])).toEqual([
      [0, "melody"],
      [30, "melody"],
    ]);
    expect(both).toMatchObject({ usableCandidates: 2, texturesWithoutKey: 1 });
    expect(both.skipped.noChord).toBe(grid.length - 4);
    // A beat the voice already rules out counts once, for the voice.
    const { onStress, underSpeech, noChord } = unsure(melody, words).skipped;
    expect(onStress).toBeGreaterThan(0);
    expect(onStress + underSpeech + noChord).toBe(grid.length - 4);
    const keyed = plan({ chordAt: bar1, candidates: [...melody, pad] });
    expect([keyed.texturesWithoutKey, keyed.skipped.noChord]).toEqual([0, 0]);
  });

  test("equal input gives equal output, and noise or unsure sounds are never used", () => {
    const candidates = [
      ...melody,
      {
        id: "n1",
        durationUs: 300_000,
        tone: { class: "noise" as const, key: null, voicing: null },
      },
      {
        id: "u1",
        durationUs: 300_000,
        tone: {
          class: "tonal" as const,
          key: { tonic: "C", mode: "major" as const, confidence: 0.2 },
          voicing: "note" as const,
        },
      },
    ];
    const a = plan({ candidates });
    expect(plan({ candidates: [...candidates].reverse() })).toEqual(a);
    expect(a.usableCandidates).toBe(2);
    expect(a.notes.every((n) => n.candidateId.startsWith("m"))).toBe(true);
  });
});

test("stressedWords of no words is empty", () => {
  expect(stressedWords([])).toEqual([]);
});
