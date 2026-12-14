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
