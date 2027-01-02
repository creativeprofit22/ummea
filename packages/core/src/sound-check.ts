// Advice on a sound that was asked for and then measured: key, tempo, length and a cut-off end.
// Notes only, each with what to try next. Pure.
import type { Voicing } from "./audio-analysis";
import { chordTones, homeFor, nearestShift, pitchIndex, type KeyLike } from "./sound-cues";
import type { KeyQuery, LibraryKind } from "./sound-search";

export type SoundAsked = {
  kind: LibraryKind;
  seconds: number;
  key?: KeyQuery;
  bpm?: number;
};
export type SoundFound = {
  durationS: number;
  tonal: boolean;
  key: KeyLike | null;
  voicing: Voicing | null;
  tempoBpm: number | null;
  /** Level of the last 50 ms against the loudest 50 ms, in dB; null when not read. */
  endDb: number | null;
};

const TEMPO_TOLERANCE = 0.03;
const LENGTH_TOLERANCE = 0.15;
const LENGTH_TOLERANCE_S = 0.5;
// SOUND-1's 62 sounds: pads that stop mid-note end at -23 to -26 dB, finished sounds at -29 or lower.
export const CUT_OFF_DB = -28;
// A room has no ending, and a riser stops at its loudest.
const NO_ENDING: readonly LibraryKind[] = ["place", "riser"];

const keyText = (key: { tonic: string; mode: KeyQuery["mode"] }) =>
  key.mode ? `${key.tonic} ${key.mode}` : key.tonic;

function keyNote({ kind, key }: SoundAsked, found: SoundFound): string | null {
  if (!key) return null;
  const read = found.key;
  if (!found.tonal || !read)
    return `Key unclear: it can't be said whether this is in ${keyText(key)}.`;
  const wanted = { tonic: key.tonic, mode: key.mode ?? read.mode };
  const got = pitchIndex(read.tonic)!;
  const targets =
    found.voicing === "note" ? chordTones(wanted) : [homeFor(wanted, read.mode), ...sameTonic(key)];
  if (targets.includes(got)) return null;
  const measured = `Measured ${found.voicing === "note" ? `the note ${read.tonic}` : keyText(read)}, asked for ${keyText(key)}`;
  if (kind !== "music") return `${measured}: place_sounds tunes it to the song with musicItemId.`;
  const { semitones } = nearestShift(got, [homeFor(wanted, read.mode)]);
  return `${measured}: set pitchSemitones ${semitones} on its item, or make another take.`;
}
// Asked as "D" alone, either mode on D is right.
const sameTonic = (key: KeyQuery) => (key.mode ? [] : [pitchIndex(key.tonic)!]);

function tempoNote({ bpm }: SoundAsked, { tempoBpm }: SoundFound): string | null {
  if (!bpm) return null;
  if (!tempoBpm) return `Tempo unclear: it can't be said whether this is ${bpm} BPM.`;
  const near = (of: number) => Math.abs(tempoBpm / of - 1) <= TEMPO_TOLERANCE;
  if (near(bpm)) return null;
  const half = near(bpm / 2);
  if (half || near(bpm * 2))
    return `Reads ${tempoBpm} BPM, ${half ? "half" : "double"} the ${bpm} asked for: most likely the same beat counted ${half ? "every other time" : "twice"}.`;
  const ratio = Number((tempoBpm / bpm).toFixed(3));
  return `Measured ${tempoBpm} BPM, asked for ${bpm}: set timeRatio ${ratio} on its item, or make another take.`;
}

function lengthNote({ seconds }: SoundAsked, { durationS }: SoundFound): string | null {
  const off = durationS - seconds;
  if (Math.abs(off) <= Math.max(LENGTH_TOLERANCE_S, LENGTH_TOLERANCE * seconds)) return null;
  const is = `${Number(durationS.toFixed(1))} s long, asked for ${seconds}`;
  return off > 0 ? `${is}: trim its item.` : `${is}: loop or repeat it, or ask for more seconds.`;
}

const endNote = ({ kind }: SoundAsked, { endDb }: SoundFound): string | null =>
  endDb !== null && endDb > CUT_OFF_DB && !NO_ENDING.includes(kind)
    ? "Still loud when it ends, so it may sound cut off: add a fade-out, or make another take."
    : null;

export const soundNotes = (asked: SoundAsked, found: SoundFound): string[] =>
  [keyNote, tempoNote, lengthNote, endNote].flatMap((note) => note(asked, found) ?? []);

const WINDOW_S = 0.05;
const HOP_S = 0.005;

/** endDb for mono samples; null for silence or a sound shorter than one window. */
export function endLevelDb(samples: Float32Array, sampleRate: number): number | null {
  const size = Math.round(sampleRate * WINDOW_S);
  const hop = Math.max(1, Math.round(sampleRate * HOP_S));
  if (samples.length < size) return null;
  const rms = (at: number) => {
    let sum = 0;
    for (let i = at; i < at + size; i++) sum += samples[i]! ** 2;
    return Math.sqrt(sum / size);
  };
  let loudest = 0;
  for (let at = 0; at + size <= samples.length; at += hop) loudest = Math.max(loudest, rms(at));
  if (loudest === 0) return null;
  const end = rms(samples.length - size);
  return Number((20 * Math.log10(Math.max(end / loudest, 1e-6))).toFixed(1));
}
