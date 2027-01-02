// Picks each placed sound's shift: to the song's chord at its moment or to the song's home notes,
// and the steps of a small set made from one sound.
import {
  chordAt,
  chordName,
  chordTones,
  followTargets,
  pitchIndex,
  soundTailUs,
  stepPitch,
  tuneTargets,
  type SoundKind,
} from "@ummea/core";
import { detuned, ownNote, tune, unclearKey, type Song, type SoundInfo } from "./sound-notes";

export type TuneTo = "chord" | "key";

// A ring over the next chord shorter than this is not heard as a clash.
const RING_GRACE_US = 120_000;
// A set that would climb or fall further than this moves back by an octave.
const SET_REACH = 30;

const frameList = (frames: Iterable<number>) =>
  [...new Set(frames)]
    .sort((a, b) => a - b)
    .map((f) => `f${f}`)
    .join(", ");

type Moment = {
  frame: number;
  kind: SoundKind;
  timeRatio: number;
  label: string;
  semitones?: number | undefined;
  step?: number | undefined;
};

// Call the returned `shift` in frame order, as a set's later notes count from the earlier ones, then
// `finish` for the notes about the whole call.
export function createTuner(song: Song | null, tuneTo: TuneTo, frameUs: number, notes: string[]) {
  const key = song?.key ?? null;
  const chords = tuneTo === "chord" ? (song?.chords ?? []) : [];
  const detune = song?.detune ?? 0;
  // The last note of each sound's set: its step and its shift without the song's detune.
  const last = new Map<string, { step: number; shift: number }>();
  const unclear: number[] = [];

  const follow = (sound: SoundInfo, at: Moment) => {
    const own = ownNote(sound);
    if (!own) return null;
    const ringUs = soundTailUs(at.kind, sound.durationUs, sound.transientUs) * at.timeRatio;
    return followTargets({
      chords,
      key,
      frame: at.frame,
      endFrame: at.frame + Math.ceil(ringUs / frameUs),
      graceFrames: RING_GRACE_US / frameUs,
      mode: own.mode,
      voicing: sound.tone!.voicing,
    });
  };

  // The notes a set may step through: the chord there, else home, else the sound's own note.
  const setTones = (sound: SoundInfo, at: Moment, follows: ReturnType<typeof follow>) => {
    const own = ownNote(sound)!;
    const { voicing } = sound.tone!;
    if (voicing === "note") {
      const chord = chordAt(chords, key, at.frame) ?? key;
      return chordTones(chord ?? { tonic: own.tonic, mode: "major" });
    }
    return (
      follows?.targets ?? (key ? tuneTargets(key, own.mode, voicing) : [pitchIndex(own.tonic)!])
    );
  };

  const setShift = (sound: SoundInfo, at: Moment & { step: number }, tones: readonly number[]) => {
    const own = pitchIndex(ownNote(sound)!.tonic)!;
    const before = last.get(sound.assetId);
    const pitch = before
      ? stepPitch(own + before.shift, at.step - before.step, tones)
      : stepPitch(own, 0, tones);
    let shift = pitch - own;
    while (Math.abs(shift) > SET_REACH) shift -= 12 * Math.sign(shift);
    if (shift !== pitch - own)
      notes.push(
        `${at.label}: the set went past ${SET_REACH} st, so this note moved an octave back.`,
      );
    return shift;
  };

  const shift = (sound: SoundInfo, at: Moment): { semitones: number; over?: string } => {
    const { step, semitones, label } = at;
    const own = ownNote(sound);
    const follows = follow(sound, at);
    if (song && own && semitones === undefined && chords.length > 0 && !follows)
      unclear.push(at.frame);
    // Only a one-note set steps through the chord itself; the rest go where `follows` says.
    const stepsChord = step !== undefined && sound.tone?.voicing === "note";
    const chord = stepsChord ? chordAt(chords, key, at.frame) : follows?.chord;
    const over = semitones === undefined && own && chord ? { over: chordName(chord) } : {};
    if (step === undefined) {
      const shifted = tune(sound, key, semitones, label, notes, detune, follows?.targets ?? null);
      return { semitones: shifted, ...over };
    }
    if (!own && semitones === undefined) {
      notes.push(`${label}: no clear note to step from, so it is placed as it is.`);
      return { semitones: 0 };
    }
    const moved =
      semitones === undefined
        ? setShift(sound, { ...at, step }, setTones(sound, at, follows))
        : Math.round(
            detuned(tune(sound, key, semitones, label, notes, detune, follows?.targets), -detune),
          );
    last.set(sound.assetId, { step, shift: moved });
    return { semitones: semitones ?? detuned(moved, detune), ...over };
  };

  const finish = (sets: readonly SoundInfo[]) => {
    for (const sound of new Set(sets))
      if (ownNote(sound) && sound.tone!.voicing !== "note")
        notes.push(
          `${sound.assetId}: a chord or an unclear note, so its set steps by octaves; use a one-note sound for closer steps.`,
        );
    if (!song) return;
    const nothing = chords.length === 0;
    if (!key && nothing)
      notes.push(`${unclearKey}; sounds not tuned. Pass semitones to tune them.`);
    else if (tuneTo === "chord" && nothing)
      notes.push("No clear chords measured for the song; the key's home notes are used.");
    else if (unclear.length)
      notes.push(
        `Chord unclear at ${frameList(unclear)}: ${key ? "the key's home notes are used" : "no clear key either, so not tuned"}.`,
      );
  };
  return { shift, finish };
}
