// Word timings shared by script alignment, fillers, speech sync and cut candidates.

export interface SpeechWord {
  readonly text: string;
  readonly startUs: number;
  readonly endUs: number;
  readonly speaker?: string;
}

// The transcript shape read_transcript caches (milliseconds).
export interface TranscriptWord {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly speaker?: string;
}

// Sentence stops, then any closing quotes or brackets: shared by caption cues and retake phrases.
const SENTENCE_END = /[.!?…。！？]["'”’)\]]*$/u;

export const endsSentence = (text: string): boolean => SENTENCE_END.test(text);

// Length in Unicode scalars, so an emoji counts once wherever text is measured.
export const textLength = (text: string): number => [...text].length;

export interface SpeechRate {
  readonly numerator: number;
  readonly denominator: number;
}

export const toSpeechWords = (words: readonly TranscriptWord[]): SpeechWord[] =>
  words.map((w) => ({
    text: w.text,
    startUs: Math.round(w.startMs * 1000),
    endUs: Math.round(w.endMs * 1000),
    ...(w.speaker === undefined ? {} : { speaker: w.speaker }),
  }));
