// Pure helpers for the sound tools: song and sound readings, tuning, and the notes a miss becomes.
import {
  MIN_KEY_CONFIDENCE,
  PITCH_CLASSES,
  barUs,
  chordTones,
  homeFor,
  itemFrame,
  itemAssetId,
  nearestShift,
  notesOutsideKey,
  pitchIndex,
  toneFitsKey,
  tuneTargets,
  type ChordSpan,
  type KeyLike,
  type Sequence,
  type SongChord,
  type SoundCue,
  type TimelineItem,
  type ToneReading,
} from "@ummea/core";
import { notFound } from "./video-shared";

export type SoundInfo = {
  assetId: string;
  path: string;
  durationUs: number;
  transientUs: number;
  // False when the file start stands in for an attack the analysis didn't find.
  attack: boolean;
  tone: ToneReading | null;
};

export type Song = {
  frames: { beats: number[]; downbeats: number[]; sections: number[] };
  key: KeyLike | null;
  // In sequence frames, as heard; unclear stretches are missing.
  chords: SongChord[];
  // Semitones the song plays above (+) or below (-) the notes of `key` and `chords`, -0.5..0.5.
  detune: number;
  tempoBpm: number | null;
};

const mod12 = (n: number) => ((n % 12) + 12) % 12;
// Semitones without floating-point noise (to 0.001 st).
const tidySt = (n: number) => Number(n.toFixed(3)) + 0;
export const detuned = (semitones: number, detune: number) =>
  detune === 0 ? semitones : tidySt(semitones + detune);
export const signedSt = (n: number) => `${n > 0 ? "+" : ""}${n} st`;
// The whole-semitone shift, or null when it lands between two notes (over 10 cents off).
const wholeShift = (n: number) => (Math.abs(n - Math.round(n)) > 0.1 ? null : Math.round(n));
const sure = (tone: ToneReading | null) =>
  tone?.class === "tonal" && tone.key && tone.key.confidence >= MIN_KEY_CONFIDENCE
    ? tone.key
    : null;
export const unclearKey = `No clear key measured for the song (confidence below ${MIN_KEY_CONFIDENCE})`;
export const unclearVoicing = (label: string, mode: KeyLike["mode"]) =>
  `${label}: one note or a chord is unclear; tuned as a ${mode} chord.`;
const keyText = (key: KeyLike) => `${key.tonic} ${key.mode}`;
export const frameUsOf = (sequence: Sequence) =>
  (1e6 * sequence.rate.denominator) / sequence.rate.numerator;
export const cueLabel = (cue: SoundCue) => `f${cue.cueFrame} ${cue.assetId}`;

// A pad or stretched sound should play whole bars of the song; over a frame off is a note.
export function barNote(cue: SoundCue, song: Song | null, frameUs: number): string | null {
  if (!song?.tempoBpm || (cue.kind !== "pad" && cue.timeRatio === 1)) return null;
  const bar = barUs(song.tempoBpm);
  const bars = Math.round(cue.lengthFrames * frameUs) / bar;
  const off = Math.abs(bars - Math.round(bars)) * bar > frameUs;
  return off
    ? `${cueLabel(cue)}: plays ${bars.toFixed(2)} bars, not whole bars (trimmed or clipped).`
    : null;
}

// Only sounds whose attack was measured before processing are checked for it after.
export function attackNote(
  cue: SoundCue,
  sound: Pick<SoundInfo, "attack">,
  attackUs: number | undefined,
  expectUs: number,
  frameUs: number,
): string | null {
  if (!sound.attack) return null;
  if (attackUs === undefined) return `${cueLabel(cue)}: no attack measured after processing.`;
  if (!(Math.abs(attackUs - expectUs) > frameUs)) return null;
  return `${cueLabel(cue)}: attack measured ${Math.round((attackUs - expectUs) / 1000)} ms off the cue; move frame or pick a sharper sound.`;
}

// The whole-note shift a sound aims for and how far off standard tuning it then plays. A whole
// shift given against a detuned song is taken as it is.
export function aimedShift(semitones: number, detune: number) {
  const shift = wholeShift(detuned(semitones, -detune));
  return shift === null ? { shift: wholeShift(semitones), detune: 0 } : { shift, detune };
}

// `measured` is read with aimedShift's detune taken out.
export function keyNote(
  cue: SoundCue,
  sound: Pick<SoundInfo, "tone">,
  measured: ToneReading | null,
  detune = 0,
): string | null {
  const own = sure(sound.tone);
  const { shift } = aimedShift(cue.semitones, detune);
  if (!own || !shift) return null;
  const target = {
    tonic: PITCH_CLASSES[mod12(pitchIndex(own.tonic)! + shift)]!,
    mode: own.mode,
  };
  if (sound.tone?.voicing === "note") {
    // One note has no mode, so only the note itself is compared.
    const got = sure(measured);
    return !got || got.tonic === target.tonic
      ? null
      : `${cueLabel(cue)}: measured ${got.tonic} after the shift, wanted ${target.tonic} (wrong_key).`;
  }
  const fit = toneFitsKey(target, measured);
  // Noise or an unsure reading of a short, trimmed sound is not a miss.
  if (fit !== "wrong_key" && fit !== "wrong_mode") return null;
  const got = measured?.key ? keyText(measured.key) : (measured?.class ?? "silence");
  return `${cueLabel(cue)}: measured ${got} after the shift, wanted ${keyText(target)} (${fit}).`;
}

// The asset a song item plays; images and nested sequences are not songs.
export function songAssetId(item: TimelineItem): string | null {
  return item.kind === "audio" || item.kind === "video" ? itemAssetId(item) : null;
}

// How the item replays its song: whole-semitone pitch shift, what is left of it, and time stretch.
export function songPlayback(item: TimelineItem): { shift: number; detune: number; ratio: number } {
  if (item.kind !== "audio") return { shift: 0, detune: 0, ratio: 1 };
  const semitones = item.pitchSemitones ?? 0;
  const shift = Math.round(semitones);
  return { shift, detune: tidySt(semitones - shift), ratio: item.timeRatio ?? 1 };
}

// The song's key as heard after the item's shift, or null when the reading is unsure.
export function songKey(tone: ToneReading | null, shift: number): KeyLike | null {
  const read = sure(tone);
  if (!read) return null;
  return { tonic: PITCH_CLASSES[mod12(pitchIndex(read.tonic)! + shift)]!, mode: read.mode };
}

// A chord changes on a beat; the reading is this close to it or keeps its own time.
const CHORD_SNAP_S = 0.15;

// The song's chords as the item plays them: trimmed, stretched and shifted, changes moved to the
// nearest beat when it is close. `beats` in source seconds.
export function songChords(
  chords: readonly ChordSpan[],
  item: TimelineItem,
  rate: Sequence["rate"],
  beats: readonly number[],
  shift: number,
): SongChord[] {
  const frameOf = itemFrame(item, rate);
  const at = (us: number) => {
    const s = us / 1e6;
    const near = beats.reduce((a, b) => (Math.abs(b - s) < Math.abs(a - s) ? b : a), Infinity);
    return frameOf(Math.abs(near - s) <= CHORD_SNAP_S ? near : s);
  };
  const [first, end] = [item.range.in.value, item.range.out.value];
  return chords
    .map((c) => ({
      tonic: PITCH_CLASSES[mod12(pitchIndex(c.tonic)! + shift)]!,
      mode: c.mode,
      confidence: c.confidence,
      startFrame: Math.max(first, at(c.startUs)),
      endFrame: Math.min(end, at(c.endUs)),
    }))
    .filter((c) => c.endFrame > c.startFrame);
}

// Beat tracker tempo first, the tone reading's as fallback, scaled by the item's stretch.
export function songTempo(
  beatBpm: number | null,
  tone: ToneReading | null,
  ratio: number,
): number | null {
  const bpm = beatBpm ?? tone?.tempo?.bpm ?? null;
  return bpm === null ? null : bpm / ratio;
}

export function findItem(sequence: Sequence, itemId: string): TimelineItem {
  for (const track of sequence.tracks) {
    const item = track.items.find((i) => i.id === itemId);
    if (item) return item;
  }
  throw new Error(notFound("item", `${itemId} in sequence ${sequence.id}`));
}

export const withNotes = (text: string, notes: readonly string[]) =>
  notes.length ? `${text}\nNotes:\n${notes.join("\n")}` : text;

// Why an explicit shift may sound wrong in the song's key, or null when it fits.
function shiftNote(
  key: KeyLike,
  tone: ToneReading,
  own: KeyLike,
  semitones: number,
  detune: number,
) {
  // The shift measured from the song's own notes, and the fitting one as the agent must pass it.
  const heard = detuned(semitones, -detune);
  const tonic = pitchIndex(own.tonic)!;
  const nearest = nearestShift(tonic, tuneTargets(key, own.mode, tone.voicing)).semitones;
  const fit = detuned(nearest, detune);
  const pc = mod12(tonic + Math.round(heard));
  const name = PITCH_CLASSES[pc]!;
  if (wholeShift(heard) === null)
    return `${signedSt(semitones)} lands between two notes${detune ? ` of the song, which plays ${signedSt(detune)} off` : ""} (nearest ${name}); ${signedSt(fit)} would fit ${keyText(key)}.`;
  if (tone.voicing === "note") {
    const tones = chordTones(key);
    return tones.includes(pc)
      ? null
      : `${name} is not a chord tone of ${keyText(key)} (${tones.map((t) => PITCH_CLASSES[t]).join(" ")}); ${signedSt(fit)} would be.`;
  }
  const outside = notesOutsideKey(pc, own.mode, key);
  if (outside.length === 0) return null;
  const home = PITCH_CLASSES[homeFor(key, own.mode)];
  return `${name} ${own.mode} has notes outside ${keyText(key)} (${outside.map((n) => PITCH_CLASSES[n]).join(" ")}); ${signedSt(fit)} (${home} ${own.mode}) would fit.`;
}

// The note or chord a sound plays, when its reading is sure.
export const ownNote = (sound: Pick<SoundInfo, "tone">) => sure(sound.tone);

// Shift that keeps the sound in the song's key, or on `chordTargets` when it follows the chord
// playing there; an explicit `semitones` wins.
export function tune(
  sound: Pick<SoundInfo, "tone">,
  key: KeyLike | null,
  semitones: number | undefined,
  label: string,
  notes: string[],
  detune = 0,
  chordTargets?: readonly number[] | null,
): number {
  const { tone } = sound;
  const own = sure(tone);
  if (semitones !== undefined) {
    const pitch = own && mod12(pitchIndex(own.tonic)! + Math.round(detuned(semitones, -detune)));
    const whole = wholeShift(detuned(semitones, -detune)) !== null;
    const fits = pitch !== null && whole && chordTargets?.includes(pitch);
    const note = !fits && key && tone && own && shiftNote(key, tone, own, semitones, detune);
    if (note) notes.push(`${label}: ${note}`);
    return semitones;
  }
  if (!key && !chordTargets) return 0;
  if (!tone || !own) {
    notes.push(
      tone?.class === "noise"
        ? `${label}: noise, not tuned.`
        : `${label}: no clear key, not tuned; pass semitones to tune it.`,
    );
    return 0;
  }
  if (tone.voicing === "unclear") notes.push(unclearVoicing(label, own.mode));
  const targets = chordTargets ?? tuneTargets(key!, own.mode, tone.voicing);
  return detuned(nearestShift(pitchIndex(own.tonic)!, targets).semitones, detune);
}
