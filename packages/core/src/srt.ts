// SRT (SubRip) sidecar for exports. Adapted from supa 7de30c35
// packages/video-editorial/src/writers/srt.ts: integer milliseconds in, LF line endings out.
import { captionDisplayText } from "./caption-style";
import { framesToMicroseconds } from "./time";
import type { Sequence } from "./timeline";

export type SrtCue = { startMs: number; endMs: number; text: string };

const pad2 = (n: number) => String(n).padStart(2, "0");

// Integer ms as "HH:MM:SS,mmm"; negatives and non-finite values clamp to 0.
export function msToSrtTime(ms: number): string {
  const whole = Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
  const totalSec = Math.floor(whole / 1000);
  const hh = Math.floor(totalSec / 3600);
  const mm = Math.floor(totalSec / 60) % 60;
  return `${pad2(hh)}:${pad2(mm)}:${pad2(totalSec % 60)},${String(whole % 1000).padStart(3, "0")}`;
}

// Cues in input order, numbered from 1; empty-text cues are skipped, end <= start throws.
export function buildSrt(cues: readonly SrtCue[]): string {
  const out: string[] = [];
  let n = 0;
  for (const cue of cues) {
    const text = cue.text.trim();
    if (!text) continue;
    n += 1;
    if (cue.endMs <= cue.startMs)
      throw new Error(
        `cue ${n}: end (${msToSrtTime(cue.endMs)}) must be > start (${msToSrtTime(cue.startMs)})`,
      );
    out.push(String(n), `${msToSrtTime(cue.startMs)} --> ${msToSrtTime(cue.endMs)}`, text, "");
  }
  return out.join("\n");
}

// One cue per caption item on visible caption tracks, by start time, with the words draw shows; "" when there are none.
export function captionSrt(sequence: Sequence): string {
  const ms = (frames: number) =>
    Math.round(framesToMicroseconds(frames, sequence.rate, "nearestTiesAwayFromZero") / 1000);
  const cues: SrtCue[] = [];
  for (const track of sequence.tracks) {
    if (track.kind !== "caption" || track.hidden) continue;
    for (const item of track.items)
      if (item.kind === "caption")
        cues.push({
          startMs: ms(item.range.in.value),
          endMs: ms(item.range.out.value),
          text: captionDisplayText(item),
        });
  }
  // Stable sort: same-start cues keep track order.
  return buildSrt(cues.sort((a, b) => a.startMs - b.startMs));
}
