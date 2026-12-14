// Caption items for a track from a word-timed transcript; the pieces live in caption-rules,
// caption-chunking, caption-timing and caption-words, re-exported here.

import { chunkCaptionWords } from "./caption-chunking";
import { captionRules } from "./caption-rules";
import { fitCaptionTiming, joinShortCaptionChunks } from "./caption-timing";
import { CommandError, derivedItemId, type Command } from "./commands";
import { DEFAULT_STYLE_PRESET, type StylePreset } from "./style-preset";
import type { CaptionWord, Sequence, TimelineItem } from "./timeline";
import type { SpeechWord } from "./transcript-cuts";

export * from "./caption-chunking";
export * from "./caption-rules";
export * from "./caption-timing";
export * from "./caption-words";

export interface CaptionCommandOptions {
  // Transcript range to caption, on the transcript's clock (half-open).
  readonly fromUs: number;
  readonly toUs: number;
  // Sequence frame where fromUs lands.
  readonly atFrame: number;
  // Sequence frames of shot cuts, so cue edges sit on or clear of them.
  readonly cutFrames?: readonly number[];
  readonly style?: Readonly<StylePreset["caption"]>;
}

// One addItem per cue, appended to a caption track; the same input gives the same commands.
export function captionCommands(
  sequence: Sequence,
  trackId: string,
  words: readonly SpeechWord[],
  options: CaptionCommandOptions,
): Command[] {
  const track = sequence.tracks.find((t) => t.id === trackId);
  if (!track) throw new CommandError("unknown_track", `Track ${trackId} does not exist`);
  if (track.kind !== "caption") {
    throw new CommandError(
      "invalid_command",
      `Track ${trackId} is a ${track.kind} track; captions go on a caption track`,
    );
  }
  const { fromUs, toUs: endUs, atFrame } = options;
  if (!(endUs > fromUs) || !Number.isInteger(atFrame) || atFrame < 0) {
    throw new CommandError(
      "invalid_command",
      `Caption range needs toUs > fromUs and a whole atFrame >= 0 (got ${fromUs}-${endUs} at ${atFrame})`,
    );
  }
  const frameUs = (1_000_000 * sequence.rate.denominator) / sequence.rate.numerator;
  const offsetUs = atFrame * frameUs - fromUs;
  const timed = words
    .filter((w) => w.endUs > fromUs && w.startUs < endUs)
    .map((w) => ({
      text: w.text,
      startUs: Math.max(w.startUs, fromUs) + offsetUs,
      endUs: Math.min(w.endUs, endUs) + offsetUs,
    }))
    .sort((a, b) => a.startUs - b.startUs);
  const { chunk, timing } = captionRules(
    options.style ?? DEFAULT_STYLE_PRESET.caption,
    sequence.width,
    sequence.height,
  );
  const cutsUs = (options.cutFrames ?? []).map((f) => f * frameUs);
  const chunks = joinShortCaptionChunks(
    chunkCaptionWords(timed, chunk),
    chunk,
    timing,
    cutsUs,
    frameUs,
  );
  const fitted = fitCaptionTiming(
    chunks.map((c) => ({ startUs: c.startUs, endUs: c.endUs, text: c.lines.join("\n") })),
    timing,
    cutsUs,
    frameUs,
  );
  const time = (value: number) => ({
    value,
    rateNumerator: sequence.rate.numerator,
    rateDenominator: sequence.rate.denominator,
  });
  const frame = (us: number) => Math.max(0, Math.round(us / frameUs));
  return chunks.map((c, i): Command => {
    const fit = fitted[i]!;
    const start = frame(fit.startUs);
    const end = Math.max(frame(fit.endUs), start + 1);
    const length = end - start;
    const cueWords: CaptionWord[] = c.words.map((w) => {
      const startFrame = Math.min(Math.max(frame(w.startUs) - start, 0), length - 1);
      const endFrame = Math.min(Math.max(frame(w.endUs) - start, startFrame + 1), length);
      return { text: w.text, startFrame, endFrame };
    });
    const item: TimelineItem = {
      id: derivedItemId(`caption:${trackId}:${fromUs}:${endUs}:${atFrame}:${i}:${start}`),
      kind: "caption",
      range: { in: time(start), out: time(end) },
      text: c.lines.join("\n"),
      words: cueWords,
    };
    return {
      type: "addItem",
      sequenceId: sequence.id,
      trackId,
      index: track.items.length + i,
      item,
    };
  });
}
