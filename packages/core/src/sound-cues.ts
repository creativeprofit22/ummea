// Sound effects placed so their transient (not their file start) lands in a cue frame, tuned to a
// chord tone of the song's key and stretched to whole bars. Adapted from supa-video-produzah
// @7de30c35 packages/video-produce/src/sfx-cues.ts (cueSpan, layoutSfxCues) and
// packages/video-music/src/tone-score.ts (toneFitsKey, relativeKey). Pure and deterministic.
import { derivedItemId, type Command } from "./commands";
import { PITCH_CLASSES, type KeyMode, type PitchClass, type Voicing } from "./audio-analysis";
import { sequenceUs, type FrameRate } from "./time";
import type { Sequence } from "./timeline";
import type { StylePreset } from "./style-preset";
import { ITEM_GAIN_DB_MAX, ITEM_GAIN_DB_MIN, type TimelineItem } from "./timeline-items";

export type SoundKind = "hit" | "whoosh" | "impact" | "sub_drop" | "riser" | "pad";
export const SOUND_KINDS = ["hit", "whoosh", "impact", "sub_drop", "riser", "pad"] as const;

const ALL = Number.POSITIVE_INFINITY;
// Most of a sound kept before its transient, in file time. A riser builds for as long as it has.
const SOUND_LEAD_MAX_US: Readonly<Record<SoundKind, number>> = {
  whoosh: 1_500_000,
  hit: 250_000,
  impact: 500_000,
  sub_drop: 250_000,
  riser: ALL,
  pad: ALL,
};
// Most kept after the transient, in file time; a pad keeps the whole file.
const SOUND_TAIL_MAX_US: Readonly<Record<SoundKind, number>> = {
  whoosh: 1_000_000,
  hit: 750_000,
  impact: 2_500_000,
  sub_drop: 2_500_000,
  riser: 1_000_000,
  pad: ALL,
};
export const SOUND_MAX_CUES = 48;
const TRIM_FADE_FRAMES = 3;
export const MIN_KEY_CONFIDENCE = 0.5;
export const BEATS_PER_BAR = 4;

const mod12 = (n: number) => ((n % 12) + 12) % 12;
export const pitchIndex = (name: string): number | null => {
  const i = (PITCH_CLASSES as readonly string[]).indexOf(name);
  return i < 0 ? null : i;
};

export type CueSpan = {
  startFrame: number;
  // Source frames at the sequence rate where the item starts reading the file.
  sourceInFrames: number;
  lengthFrames: number;
  // Where the transient plays, timeline microseconds (inside the cue frame unless entered late).
  transientAtUs: number;
  // The tail cap ends it before the file does.
  cut: boolean;
};

// Places a sound so `startUs + (transientUs - sourceInUs) * timeRatio` falls inside the cue frame,
// using the same microsecond rounding as the render. A start before `minStartFrame` (0 by default)
// enters the file later instead. Null when the cue is before `minStartFrame`.
// There, a slowed sound (timeRatio > 1) can land up to timeRatio frames late: sourceIn is whole frames.
export function cueSpan(input: {
  cueFrame: number;
  rate: FrameRate;
  transientUs: number;
  durationUs: number;
  timeRatio?: number;
  leadMaxUs?: number;
  tailMaxUs?: number;
  minStartFrame?: number;
}): CueSpan | null {
  const { cueFrame, rate, transientUs: T, durationUs: D } = input;
  const r = input.timeRatio ?? 1;
  const minStart = input.minStartFrame ?? 0;
  if (cueFrame < minStart) return null;
  const us = sequenceUs(rate);
  const frameUs = (1_000_000 * rate.denominator) / rate.numerator;
  const lead = Math.min(T, input.leadMaxUs ?? ALL);
  let s = Math.max(0, Math.floor((T - lead) / frameUs));
  while (s > 0 && us(s) > T - lead) s--;
  const cueUs = us(cueFrame);
  const nextUs = us(cueFrame + 1);
  const startFor = (src: number) => {
    const d = (T - us(src)) * r;
    let start = cueFrame - Math.floor(d / frameUs);
    while (us(start) + d >= nextUs) start--;
    while (us(start) + d < cueUs) start++;
    return { start, d };
  };
  let at = startFor(s);
  // Entering the file one frame later moves the start later; stop once the transient would go.
  while (at.start < minStart && us(s + 1) <= T) at = startFor(++s);
  const startFrame = Math.max(minStart, at.start);
  const startUs = us(startFrame);
  const fileEndUs = startUs + (D - us(s)) * r;
  const tailEndUs = startUs + at.d + Math.min(input.tailMaxUs ?? ALL, D - T) * r;
  const endUs = Math.min(fileEndUs, tailEndUs);
  const lengthFrames = Math.max(1, Math.floor((endUs - startUs) / frameUs + 1e-6));
  return {
    startFrame,
    sourceInFrames: s,
    lengthFrames,
    transientAtUs: startUs + at.d,
    cut: tailEndUs < fileEndUs,
  };
}

export type KeyLike = { tonic: PitchClass | string; mode: KeyMode };

// Pitch classes (0 = C) of the key's tonic triad, root first.
export function chordTones(key: KeyLike): number[] {
  const t = pitchIndex(key.tonic) ?? 0;
  return [t, mod12(t + (key.mode === "minor" ? 3 : 4)), mod12(t + 7)];
}

// Root of the chord that belongs to the song whatever else plays: its home chord for a sound of the
// same mode, the relative key's for the other.
export function homeFor(key: KeyLike, mode: KeyMode): number {
  const home = mode === key.mode ? key : (relativeKey(key) ?? key);
  return pitchIndex(home.tonic) ?? 0;
}

// Where a sound's main note may go: one note to any chord tone, a chord (or a maybe-chord) only
// where all its notes stay in the key.
export const tuneTargets = (key: KeyLike, mode: KeyMode, voicing: Voicing | null): number[] =>
  voicing === "note" ? chordTones(key) : [homeFor(key, mode)];

// The notes of the major or minor chord on `root` that the song's scale lacks.
export function notesOutsideKey(root: number, mode: KeyMode, key: KeyLike): number[] {
  const major = homeFor(key, "major");
  const scale = [0, 2, 4, 5, 7, 9, 11].map((n) => mod12(major + n));
  return chordTones({ tonic: PITCH_CLASSES[mod12(root)]!, mode }).filter((n) => !scale.includes(n));
}

// Shortest signed move from a sound's tonic to a pitch class, -6..+5.
const tuneSemitones = (soundTonic: number, target: number) => {
  const up = mod12(target - soundTonic);
  return up >= 6 ? up - 12 : up;
};

// The smallest move to any target; ties go to the earlier target.
export function nearestShift(soundTonic: number, targets: readonly number[]) {
  let best = { semitones: 0, pitchClass: soundTonic };
  let first = true;
  for (const target of targets) {
    const semitones = tuneSemitones(soundTonic, target);
    if (first || Math.abs(semitones) < Math.abs(best.semitones))
      best = { semitones, pitchClass: mod12(target) };
    first = false;
  }
  return best;
}

export const barUs = (tempoBpm: number) => (BEATS_PER_BAR * 60_000_000) / tempoBpm;

// Whole 4/4 bars nearest the sound's length (or `bars`), and the timeRatio that fits it there.
export function barsFit(durationUs: number, tempoBpm: number, bars?: number) {
  const bar = barUs(tempoBpm);
  const count = bars ?? Math.max(1, Math.round(durationUs / bar));
  const lengthUs = count * bar;
  return { bars: count, lengthUs, timeRatio: lengthUs / durationUs };
}

// How long a sound plays after its transient, in file time.
export const soundTailUs = (kind: SoundKind, durationUs: number, transientUs: number) =>
  Math.min(SOUND_TAIL_MAX_US[kind], durationUs - transientUs);

export type SoundPlacement = {
  assetId: string;
  kind: SoundKind;
  cueFrame: number;
  transientUs: number;
  durationUs: number;
  semitones?: number;
  timeRatio?: number;
  gainDb?: number;
  // Notes of one set ring over each other instead of cutting the one before off.
  set?: string;
  // The song's chord it was tuned to, such as Dm.
  over?: string;
};

export type SoundCue = SoundPlacement &
  CueSpan & { semitones: number; timeRatio: number; gainDb: number; fadeOutFrames: number };

// How far under the loudest other sound the style puts an effect at a frame: from calm to excited with
// the saved plan's energy there, calm without one.
export function effectHeadroomDb(
  mix: Pick<StylePreset["mix"], "sfxHeadroomCalmDb" | "sfxHeadroomExcitedDb">,
  plan: Sequence["plan"],
  frame: number,
): number {
  const part = plan?.parts.find((p) => frame >= p.startFrame && frame < p.endFrame);
  const calm = mix.sfxHeadroomCalmDb;
  return calm + (mix.sfxHeadroomExcitedDb - calm) * (part?.energy ?? 0);
}

// The gain that brings a sound of `ownLufs` to `headroomDb` under `referenceLufs`.
export function effectGainDb(referenceLufs: number, headroomDb: number, ownLufs: number): number {
  const gain = Math.round((referenceLufs - headroomDb - ownLufs) * 10) / 10;
  return Math.min(ITEM_GAIN_DB_MAX, Math.max(ITEM_GAIN_DB_MIN, gain));
}

// Lays sounds out by cue: pads on one lane, other kinds on another, no overlap within a lane. A
// sound reaching back over the previous one starts a frame after the previous transient and the
// previous is trimmed there, unless both are notes of one set; the next sound outside the set trims
// all its notes. Cut tails get a 3-frame fade-out; nothing runs past `endFrame`.
// Dropped: transient at or past the file end, a cue at or past `endFrame`, a cue within a frame of
// the previous one on its lane. Sorted by cue, then asset id.
export function layoutSounds(input: {
  placements: readonly SoundPlacement[];
  rate: FrameRate;
  endFrame?: number;
}): SoundCue[] {
  // Per lane, the latest cues of one set, or the one latest cue without a set.
  const lanes = new Map<boolean, SoundCue[]>();
  const cues: SoundCue[] = [];
  const end = input.endFrame ?? ALL;
  for (const p of [...input.placements].sort(byCue)) {
    if (unplaceable(p, end)) continue;
    const lane = p.kind === "pad";
    const run = lanes.get(lane) ?? [];
    const previous = run.at(-1);
    if (previous && p.cueFrame <= previous.cueFrame) continue;
    const together = previous?.set !== undefined && previous.set === p.set;
    const minStart = !previous ? 0 : together ? previous.startFrame : previous.cueFrame + 1;
    const timeRatio = p.timeRatio ?? 1;
    const span = kindSpan(p, input.rate, timeRatio, minStart);
    if (!span) continue;
    const lengthFrames = Math.min(span.lengthFrames, end - span.startFrame);
    if (lengthFrames < 1) continue;
    if (!together) for (const earlier of run) trimPrevious(earlier, span.startFrame);
    const cue = placedCue(p, span, lengthFrames, timeRatio);
    lanes.set(lane, together ? [...run, cue] : [cue]);
    cues.push(cue);
  }
  return cues;
}

const byCue = (a: SoundPlacement, b: SoundPlacement) =>
  a.cueFrame - b.cueFrame || a.assetId.localeCompare(b.assetId);

// A cue before the start or at or past `end`, or a transient at or past the file end.
const unplaceable = (p: SoundPlacement, end: number) =>
  p.cueFrame < 0 || p.transientUs >= p.durationUs || p.cueFrame >= end;

// cueSpan with the lead and tail caps of the sound's kind.
function kindSpan(p: SoundPlacement, rate: FrameRate, timeRatio: number, minStartFrame: number) {
  return cueSpan({
    cueFrame: p.cueFrame,
    rate,
    transientUs: p.transientUs,
    durationUs: p.durationUs,
    timeRatio,
    leadMaxUs: SOUND_LEAD_MAX_US[p.kind],
    tailMaxUs: SOUND_TAIL_MAX_US[p.kind],
    minStartFrame,
  });
}

// The previous sound on the lane ends where the next one starts, fading out over the cut.
function trimPrevious(previous: SoundCue, startFrame: number) {
  if (startFrame >= previous.startFrame + previous.lengthFrames) return;
  previous.lengthFrames = startFrame - previous.startFrame;
  previous.fadeOutFrames = Math.min(previous.lengthFrames, TRIM_FADE_FRAMES);
}

function placedCue(
  p: SoundPlacement,
  span: CueSpan,
  lengthFrames: number,
  timeRatio: number,
): SoundCue {
  const trimmed = span.cut || lengthFrames < span.lengthFrames;
  return {
    ...p,
    ...span,
    lengthFrames,
    semitones: p.semitones ?? 0,
    timeRatio,
    gainDb: p.gainDb ?? 0,
    fadeOutFrames: trimmed ? Math.min(lengthFrames, TRIM_FADE_FRAMES) : 0,
  };
}

// One addItem per cue, appended to an audio track; the same input gives the same commands.
export function soundCommands(
  sequence: Sequence,
  trackId: string,
  cues: readonly SoundCue[],
): Command[] {
  const track = sequence.tracks.find((t) => t.id === trackId);
  const at = track ? track.items.length : 0;
  const time = (value: number) => ({
    value,
    rateNumerator: sequence.rate.numerator,
    rateDenominator: sequence.rate.denominator,
  });
  return cues.map((c, i): Command => {
    const item: TimelineItem = {
      id: derivedItemId(
        `sound:${sequence.id}:${trackId}:${c.assetId}:${c.cueFrame}:${c.startFrame}:${c.semitones}:${c.timeRatio}:${at + i}`,
      ),
      kind: "audio",
      range: { in: time(c.startFrame), out: time(c.startFrame + c.lengthFrames) },
      source: { kind: "asset", assetId: c.assetId },
      sourceIn: time(c.sourceInFrames),
      gainMilliDecibels: Math.round(c.gainDb * 1000),
      ...(c.fadeOutFrames > 0 ? { fades: { inFrames: 0, outFrames: c.fadeOutFrames } } : {}),
      ...(c.semitones !== 0 ? { pitchSemitones: c.semitones } : {}),
      ...(c.timeRatio !== 1 ? { timeRatio: c.timeRatio } : {}),
    };
    return { type: "addItem", sequenceId: sequence.id, trackId, index: at + i, item };
  });
}

// The sequence frame a source second of a video or audio item falls on, also before and after it.
export function itemFrame(item: TimelineItem, rate: FrameRate) {
  const fps = rate.numerator / rate.denominator;
  const ratio = item.kind === "audio" ? (item.timeRatio ?? 1) : 1;
  const sourceIn = item.kind === "audio" || item.kind === "video" ? item.sourceIn.value : 0;
  return (s: number) => item.range.in.value + Math.round((s * fps - sourceIn) * ratio);
}

// The same, or null outside the item.
export function itemFrameAt(item: TimelineItem, rate: FrameRate) {
  const frameOf = itemFrame(item, rate);
  return (s: number): number | null => {
    const frame = frameOf(s);
    return frame >= item.range.in.value && frame < item.range.out.value ? frame : null;
  };
}

export type ToneKeyFit =
  | "in_key"
  | "relative"
  | "noise"
  | "wrong_key"
  | "wrong_mode"
  | "unsure"
  | "not_measured";

type Reading = {
  class: "tonal" | "noise";
  key: { tonic: string; mode: KeyMode; confidence: number } | null;
} | null;

// The relative key: a minor tonic t pairs with the major tonic t + 3, and back.
export function relativeKey(key: KeyLike): KeyLike | null {
  const t = pitchIndex(key.tonic);
  if (t === null) return null;
  return key.mode === "minor"
    ? { tonic: PITCH_CLASSES[mod12(t + 3)]!, mode: "major" }
    : { tonic: PITCH_CLASSES[mod12(t - 3)]!, mode: "minor" };
}

// Whether a measured tone fits `key`: the same key or its relative, read with confidence >= 0.5.
export function toneFitsKey(key: KeyLike, reading: Reading | undefined): ToneKeyFit {
  if (reading === null || reading === undefined) return "not_measured";
  if (reading.class !== "tonal") return "noise";
  const read = reading.key;
  if (read === null || read.confidence < MIN_KEY_CONFIDENCE) return "unsure";
  const wanted = pitchIndex(key.tonic);
  const got = pitchIndex(read.tonic);
  if (wanted === null || got === null) return "unsure";
  if (got === wanted) return read.mode === key.mode ? "in_key" : "wrong_mode";
  const relative = relativeKey(key);
  if (relative && read.mode === relative.mode && got === pitchIndex(relative.tonic))
    return "relative";
  return "wrong_key";
}
