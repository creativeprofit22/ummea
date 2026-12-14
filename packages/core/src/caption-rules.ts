// Caption chunk and timing rules, picked from the style preset's caption group.

import type { StylePreset } from "./style-preset";

export interface CaptionChunkPreset {
  readonly maxWords: number;
  readonly maxLines: 1 | 2;
  readonly maxCharactersPerLine: number;
}

export interface CaptionTimingRules {
  readonly minDurationUs: number;
  // When set, a cue of few words needs only this much per word (never more than minDurationUs).
  readonly minDurationPerWordUs?: number;
  readonly maxDurationUs: number;
  // Characters per second; line breaks not counted, spaces counted.
  readonly maxCharactersPerSecond: number;
  readonly minGapFrames: number;
  // A cue edge closer than this to a cut (but not on it) flickers across it.
  readonly shotCutClearanceFrames: number;
}

export interface CaptionRules {
  readonly chunk: CaptionChunkPreset;
  readonly timing: CaptionTimingRules;
}

const toUs = (seconds: number) => Math.round(seconds * 1_000_000);

// Taller-than-wide frames use the vertical fields; everything else the wide ones.
export function captionRules(
  caption: Readonly<StylePreset["caption"]>,
  width: number,
  height: number,
): CaptionRules {
  const timingBase = {
    minDurationUs: toUs(caption.minOnScreenS),
    minGapFrames: caption.minGapFrames,
    shotCutClearanceFrames: caption.cutClearanceFrames,
  };
  if (height > width) {
    return {
      chunk: {
        maxWords: caption.maxWordsVertical,
        maxLines: caption.maxLinesVertical as 1 | 2,
        maxCharactersPerLine: caption.maxCharsPerLineVertical,
      },
      timing: {
        ...timingBase,
        minDurationPerWordUs: toUs(caption.minOnScreenPerWordVerticalS),
        maxDurationUs: toUs(caption.maxOnScreenVerticalS),
        maxCharactersPerSecond: caption.readingSpeedVertical,
      },
    };
  }
  return {
    chunk: {
      maxWords: caption.maxWordsWide,
      maxLines: caption.maxLinesWide as 1 | 2,
      maxCharactersPerLine: caption.maxCharsPerLineWide,
    },
    timing: {
      ...timingBase,
      maxDurationUs: toUs(caption.maxOnScreenWideS),
      maxCharactersPerSecond: caption.readingSpeedWide,
    },
  };
}
