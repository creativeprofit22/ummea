// Pure helpers for the sound tools: song and sound readings, tuning, and the notes a miss becomes.
import {
  MIN_KEY_CONFIDENCE,
  PITCH_CLASSES,
  barUs,
  chordTones,
  itemAssetId,
  nearestShift,
  pitchIndex,
  toneFitsKey,
  type KeyLike,
  type Sequence,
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
  tempoBpm: number | null;
};

const mod12 = (n: number) => ((n % 12) + 12) % 12;
export const signedSt = (n: number) => `${n > 0 ? "+" : ""}${n} st`;
const sure = (tone: ToneReading | null) =>
  tone?.class === "tonal" && tone.key && tone.key.confidence >= MIN_KEY_CONFIDENCE
    ? tone.key
    : null;
export const unclearKey = `No clear key measured for the song (confidence below ${MIN_KEY_CONFIDENCE})`;
export const keyText = (key: KeyLike) => `${key.tonic} ${key.mode}`;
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

export function keyNote(
  cue: SoundCue,
  sound: Pick<SoundInfo, "tone">,
  measured: ToneReading | null,
): string | null {
  const own = sure(sound.tone);
  if (!own || cue.semitones === 0) return null;
  const target = {
    tonic: PITCH_CLASSES[mod12(pitchIndex(own.tonic)! + cue.semitones)]!,
    mode: own.mode,
  };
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

// How the item replays its song: whole-semitone pitch shift and time stretch.
export function songPlayback(item: TimelineItem): { shift: number; ratio: number } {
  if (item.kind !== "audio") return { shift: 0, ratio: 1 };
  return { shift: Math.round(item.pitchSemitones ?? 0), ratio: item.timeRatio ?? 1 };
}

// The song's key as heard after the item's shift, or null when the reading is unsure.
export function songKey(tone: ToneReading | null, shift: number): KeyLike | null {
  const read = sure(tone);
  if (!read) return null;
  return { tonic: PITCH_CLASSES[mod12(pitchIndex(read.tonic)! + shift)]!, mode: read.mode };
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

// Shift to the nearest chord tone of the song key; an explicit `semitones` wins.
export function tune(
  sound: SoundInfo,
  key: KeyLike | null,
  semitones: number | undefined,
  label: string,
  notes: string[],
): number {
  const own = sure(sound.tone);
  if (semitones !== undefined) {
    if (key && own) {
      const pc = mod12(pitchIndex(own.tonic)! + semitones);
      const tones = chordTones(key);
      if (!tones.includes(pc))
        notes.push(
          `${label}: ${PITCH_CLASSES[pc]} is not a chord tone of ${keyText(key)} (${tones.map((t) => PITCH_CLASSES[t]).join(" ")}); ${signedSt(nearestShift(pitchIndex(own.tonic)!, tones).semitones)} would be.`,
        );
    }
    return semitones;
  }
  if (!key) return 0;
  if (!own) {
    notes.push(
      sound.tone?.class === "noise"
        ? `${label}: noise, not tuned.`
        : `${label}: no clear key, not tuned; pass semitones to tune it.`,
    );
    return 0;
  }
  return nearestShift(pitchIndex(own.tonic)!, chordTones(key)).semitones;
}
