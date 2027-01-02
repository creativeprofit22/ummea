// Tone score: a melody of tonal sound effects on the song's measured beats, tuned to the key's
// tonic triad, placed in the voice's phrase gaps and kept off stressed words. Adapted from
// supa-video-produzah @7de30c35 packages/video-music/src/tone-score.ts. Pure and deterministic.
import type { KeyMode, Voicing } from "./audio-analysis";
import { chordTargets } from "./chord-follow";
import { median } from "./ducking";
import {
  BEATS_PER_BAR,
  MIN_KEY_CONFIDENCE,
  chordTones,
  nearestShift,
  pitchIndex,
  tuneTargets,
  type KeyLike,
} from "./sound-cues";

export const TONE_SCORE_MAX_NOTES = 48;
export const TONE_SCORE_MELODY_MAX_US = 1_500_000;
export const TONE_SCORE_TEXTURE_MIN_US = 2_000_000;
const TONE_SCORE_PHRASE_GAP_US = 250_000;
const TONE_SCORE_STRESS_RATIO = 1.3;
export const TONE_SCORE_STRESS_GUARD_US = 80_000;

const FUNCTION_WORDS: ReadonlySet<string> = new Set(
  (
    "a an the and or but nor so yet if then than of in on at to for from by with as into onto " +
    "over under about up down out off i me my we us our you your he him his she her it its they " +
    "them their this that these those is am are was were be been being do does did have has had " +
    "will would can could shall should may might must not no just very too also there here what " +
    "which who whom whose when where why how all any some each such own same only"
  ).split(" "),
);

// Timeline microseconds.
export type ToneScoreWord = { text: string; startUs: number; endUs: number };
export type SpeechPhrase = { startUs: number; endUs: number; words: ToneScoreWord[] };

export type GridPulse = {
  frame: number;
  atUs: number;
  // Bar from the first downbeat (pulses before it are bar -1).
  bar: number;
  pulseInBar: number;
  downbeat: boolean;
};

export type ToneCandidate = {
  id: string;
  durationUs: number;
  tone: {
    class: "tonal" | "noise";
    key: { tonic: string; mode: KeyMode; confidence: number } | null;
    voicing: Voicing | null;
  } | null;
};

export type ToneScoreRole = "melody" | "texture";

export type ToneScoreNote = {
  candidateId: string;
  frame: number;
  semitones: number;
  role: ToneScoreRole;
  // Pitch class its main note is tuned to, 0 = C.
  pitchClass: number;
  // The chord it was tuned to; null when it went to the song's home notes.
  over: KeyLike | null;
  // Inside a speech phrase: the tool plays it quieter.
  underSpeech: boolean;
};

export type ToneScore = {
  notes: ToneScoreNote[];
  usableCandidates: number;
  // Tonal sounds long enough for a texture, left out because the song has no key.
  texturesWithoutKey: number;
  // noChord: beats the melody could have used, with neither a chord nor a key to tune to.
  skipped: { onStress: number; underSpeech: number; noChord: number; overCap: number };
};

// Pulses from measured beats (sequence frames), a new bar at each downbeat. Without downbeats,
// every fourth beat from the first is one.
export function beatGrid(
  beatFrames: readonly number[],
  downbeatFrames: readonly number[],
  frameUs: (frame: number) => number,
): GridPulse[] {
  const beats = [...new Set(beatFrames)].sort((a, b) => a - b);
  const downs = new Set(
    downbeatFrames.length > 0 ? downbeatFrames : beats.filter((_, i) => i % BEATS_PER_BAR === 0),
  );
  const pulses: GridPulse[] = [];
  let bar = -1;
  let pulseInBar = 0;
  for (const frame of beats) {
    const downbeat = downs.has(frame);
    if (downbeat) {
      bar++;
      pulseInBar = 0;
    }
    pulses.push({ frame, atUs: frameUs(frame), bar, pulseInBar, downbeat });
    pulseInBar++;
  }
  return pulses;
}

// Words grouped into phrases, split at silences of at least 250 ms.
export function speechPhrases(words: readonly ToneScoreWord[]): SpeechPhrase[] {
  const sorted = [...words].sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs);
  const phrases: SpeechPhrase[] = [];
  for (const word of sorted) {
    const last = phrases.at(-1);
    if (last && word.startUs - last.endUs < TONE_SCORE_PHRASE_GAP_US) {
      last.words.push(word);
      last.endUs = Math.max(last.endUs, word.endUs);
    } else phrases.push({ startUs: word.startUs, endUs: word.endUs, words: [word] });
  }
  return phrases;
}

const normalWord = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
const isContentWord = (word: ToneScoreWord) => {
  const text = normalWord(word.text);
  return text.length > 0 && !FUNCTION_WORDS.has(text);
};

// Content words lasting at least 1.3 x the median word, plus each phrase's last content word.
export function stressedWords(words: readonly ToneScoreWord[]): ToneScoreWord[] {
  const medianUs = median(words.map((w) => w.endUs - w.startUs)) ?? 0;
  const stressed = new Set<ToneScoreWord>();
  for (const word of words)
    if (isContentWord(word) && word.endUs - word.startUs >= TONE_SCORE_STRESS_RATIO * medianUs)
      stressed.add(word);
  for (const phrase of speechPhrases(words)) {
    const last = [...phrase.words].reverse().find(isContentWord);
    if (last) stressed.add(last);
  }
  return [...stressed].sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs);
}

// targets: the pitch classes its main note may take in the song's key.
type Usable = {
  id: string;
  tonic: number;
  targets: number[];
  mode: KeyMode;
  voicing: Voicing | null;
};

function usableCandidates(candidates: readonly ToneCandidate[], songKey: KeyLike | null) {
  const melody: Usable[] = [];
  const texture: Usable[] = [];
  let texturesWithoutKey = 0;
  for (const c of [...candidates].sort((a, b) => a.id.localeCompare(b.id))) {
    const key = c.tone?.key;
    if (c.tone?.class !== "tonal" || !key || key.confidence < MIN_KEY_CONFIDENCE) continue;
    const tonic = pitchIndex(key.tonic);
    if (tonic === null) continue;
    const { voicing } = c.tone;
    const targets = songKey ? tuneTargets(songKey, key.mode, voicing) : [];
    const usable = { id: c.id, tonic, targets, mode: key.mode, voicing };
    if (c.durationUs < TONE_SCORE_MELODY_MAX_US) melody.push(usable);
    // A texture rings over many chords, so it needs the song's home chord.
    else if (c.durationUs >= TONE_SCORE_TEXTURE_MIN_US) {
      if (songKey) texture.push(usable);
      else texturesWithoutKey++;
    }
  }
  return { melody, texture, texturesWithoutKey };
}

// Short tonal sounds (under 1.5 s) play melody notes walking the chord at each beat (the tonic triad
// without one) and ending a section on the tonic when that chord has it, else on the chord's root; long ones (2 s or more) play a texture on each section's first free downbeat, tuned to
// the tonic, and the melody waits one bar after it. Notes go on gap pulses first, under speech only
// on downbeats, and never from 80 ms before a stressed word through its end. Of the sounds that can
// play the wanted note in key (all of them when none can), the smallest shift wins, ties taken round
// robin by id; a chord that cannot play it plays its home chord instead.
export function planToneScore(input: {
  grid: readonly GridPulse[];
  key: KeyLike | null;
  // The chord playing at a frame, or null where it is unclear; left out, the whole score uses `key`.
  chordAt?: (frame: number) => KeyLike | null;
  sectionStartFrames: readonly number[];
  words: readonly ToneScoreWord[];
  candidates: readonly ToneCandidate[];
  notesPerBar?: number;
}): ToneScore {
  const perBar = Math.min(BEATS_PER_BAR, Math.max(1, Math.round(input.notesPerBar ?? 2)));
  const pool = usableCandidates(input.candidates, input.key);
  const phrases = speechPhrases(input.words);
  const stressed = stressedWords(input.words);
  const inPhrase = (atUs: number) => phrases.some((p) => atUs >= p.startUs && atUs <= p.endUs);
  const onStress = (atUs: number) =>
    stressed.some((w) => atUs >= w.startUs - TONE_SCORE_STRESS_GUARD_US && atUs <= w.endUs);
  // What each beat is tuned to: its chord, else home. Without either nothing plays there.
  const chordOn = (pulse: GridPulse) => input.chordAt?.(pulse.frame) ?? input.key;
  const home = input.key ? chordTones(input.key)[0]! : null;
  const skipped = { onStress: 0, underSpeech: 0, noChord: 0, overCap: 0 };
  const notes: ToneScoreNote[] = [];
  const turns: Record<ToneScoreRole, number> = { melody: 0, texture: 0 };

  const place = (role: ToneScoreRole, pulse: GridPulse, wanted: number) => {
    if (notes.length >= TONE_SCORE_MAX_NOTES) {
      skipped.overCap++;
      return false;
    }
    const chord = role === "melody" ? input.chordAt?.(pulse.frame) : null;
    const sounds = pool[role].map((c) => {
      const targets = chord ? chordTargets(chord, input.key, c.mode, c.voicing) : c.targets;
      return { ...c, targets };
    });
    const reaching = sounds.filter((c) => c.targets.includes(wanted));
    const shifts = (reaching.length > 0 ? reaching : sounds).map((c) => ({
      id: c.id,
      mode: c.mode,
      voicing: c.voicing,
      ...nearestShift(c.tonic, reaching.length > 0 ? [wanted] : c.targets),
    }));
    const best = Math.min(...shifts.map((c) => Math.abs(c.semitones)));
    const tied = shifts.filter((c) => Math.abs(c.semitones) === best);
    const chosen = tied[turns[role]++ % tied.length]!;
    const onChord =
      chord && tuneTargets(chord, chosen.mode, chosen.voicing).includes(chosen.pitchClass);
    notes.push({
      candidateId: chosen.id,
      frame: pulse.frame,
      semitones: chosen.semitones,
      role,
      pitchClass: chosen.pitchClass,
      over: onChord ? chord : null,
      underSpeech: inPhrase(pulse.atUs),
    });
    return true;
  };

  const starts = [...input.sectionStartFrames].sort((a, b) => a - b);
  const sectionOf = (frame: number) => starts.filter((s) => s <= frame).length;
  const sections = new Map<number, GridPulse[]>();
  for (const pulse of input.grid) {
    const list = sections.get(sectionOf(pulse.frame)) ?? [];
    list.push(pulse);
    sections.set(sectionOf(pulse.frame), list);
  }

  for (const pulses of sections.values()) {
    const skipReason = (pulse: GridPulse): "onStress" | "underSpeech" | null => {
      if (onStress(pulse.atUs)) return "onStress";
      if (!inPhrase(pulse.atUs) || pulse.downbeat) return null;
      return "underSpeech";
    };
    // Keyed by frame so a pulse checked for both texture and melody is counted once.
    const rejected = new Map<number, "onStress" | "underSpeech" | "noChord">();
    const allowed = (pulse: GridPulse) => {
      const reason = skipReason(pulse);
      if (reason) rejected.set(pulse.frame, reason);
      return reason === null;
    };
    const tunable = (pulse: GridPulse) => {
      if (chordOn(pulse) !== null) return true;
      rejected.set(pulse.frame, "noChord");
      return false;
    };
    let melodyFromBar = Number.NEGATIVE_INFINITY;
    if (pool.texture.length > 0) {
      const downbeat = pulses.find((p) => p.downbeat && allowed(p));
      if (downbeat && home !== null && place("texture", downbeat, home))
        melodyFromBar = downbeat.bar + 1;
    }
    if (pool.melody.length > 0) {
      const bars = new Map<number, GridPulse[]>();
      for (const pulse of pulses) {
        if (pulse.bar < melodyFromBar) continue;
        const bar = bars.get(pulse.bar) ?? [];
        bar.push(pulse);
        bars.set(pulse.bar, bar);
      }
      const chosen: GridPulse[] = [];
      for (const barPulses of bars.values()) {
        // Strong beats first (1, 3, 2, 4), so two notes spread over the bar instead of crowding its start.
        const open = barPulses
          .filter((p) => allowed(p) && tunable(p))
          .sort((a, b) => (a.pulseInBar % 2) - (b.pulseInBar % 2) || a.frame - b.frame);
        // Call and answer: gap pulses first, then the downbeat under speech.
        const ordered = [
          ...open.filter((p) => !inPhrase(p.atUs)),
          ...open.filter((p) => inPhrase(p.atUs)),
        ];
        chosen.push(...ordered.slice(0, perBar));
      }
      chosen.sort((a, b) => a.frame - b.frame);
      chosen.forEach((pulse, i) => {
        const tones = chordTones(chordOn(pulse)!);
        const last = home !== null && tones.includes(home) ? home : tones[0]!;
        place("melody", pulse, i === chosen.length - 1 ? last : tones[i % tones.length]!);
      });
    }
    for (const reason of rejected.values()) skipped[reason]++;
  }
  notes.sort((a, b) => a.frame - b.frame || a.candidateId.localeCompare(b.candidateId));
  return {
    notes,
    usableCandidates: pool.melody.length + pool.texture.length,
    texturesWithoutKey: pool.texturesWithoutKey,
    skipped,
  };
}
