// SRT (SubRip) sidecar for exports; entry point captionSrt. Adapted from supa 7de30c35
// packages/video-editorial/src/writers/srt.ts: integer milliseconds in, LF line endings out.
import { captionDisplayText } from "./caption-style";
import { framesToMicroseconds } from "./time";
import type { Sequence } from "./timeline";

type SrtCue = { startMs: number; endMs: number; text: string };

const pad2 = (n: number) => String(n).padStart(2, "0");

// Non-negative ms as "HH:MM:SS,mmm".
function msToSrtTime(ms: number): string {
  const whole = Math.round(ms);
  const totalSec = Math.floor(whole / 1000);
  const hh = Math.floor(totalSec / 3600);
  const mm = Math.floor(totalSec / 60) % 60;
  return `${pad2(hh)}:${pad2(mm)}:${pad2(totalSec % 60)},${String(whole % 1000).padStart(3, "0")}`;
}

// One cue per caption item on visible caption tracks, by start time, with the words draw shows,
// numbered from 1; blank captions are skipped; "" when there are none.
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
  cues.sort((a, b) => a.startMs - b.startMs);
  const out: string[] = [];
  let n = 0;
  for (const cue of cues) {
    const text = cue.text.trim();
    if (!text) continue;
    n += 1;
    // Above ~1000 fps a one-frame caption rounds to zero ms; keep it 1 ms long.
    const endMs = Math.max(cue.endMs, cue.startMs + 1);
    out.push(String(n), `${msToSrtTime(cue.startMs)} --> ${msToSrtTime(endMs)}`, text, "");
  }
  return out.join("\n");
}
