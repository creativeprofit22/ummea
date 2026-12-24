// Links each frame's shapes into tracks by nearest centroid inside a shot.
import type { Box } from "./reference-elements";

// A broken track re-joins one this many frames later at the same place (share of the long side) and size.
const REJOIN_FRAMES = 6;
const REJOIN_DISTANCE = 0.03;
const REJOIN_RATIO = 1.5;

// Furthest a centroid may jump between linked frames (share of the long side).
const MAX_JUMP = 0.12;
// A fast start (back-out covers a third of its travel in one frame) may jump this far if the size holds.
const FAST_JUMP = 0.25;
const FAST_RATIO = 1.3;
// A track may miss this many frames and still continue.
const MAX_MISSED = 1;

export type Sample = {
  f: number;
  area: number;
  cx: number;
  cy: number;
  box: Box;
  opacity: number;
  // Angle and distance of the enclosed mark from the box centre.
  mark?: [number, number];
  axis?: number;
  count?: number;
  // Faint shapes: the band's own colour, and the coloured shape already covering most of it.
  hex?: string;
  under?: Sample;
};

export type Track = { colour: number; shot: number; samples: Sample[] };

export function createTrackLinker(side: number) {
  const jump2 = (MAX_JUMP * side) ** 2;
  const fast2 = (FAST_JUMP * side) ** 2;
  const tracks: Track[] = [];
  let open: Track[] = [];

  // Drops tracks that can no longer continue; a cut closes every track.
  function prune(f: number, cut: boolean) {
    if (cut) open = [];
    open = open.filter((tr) => tr.samples.at(-1)!.f >= f - 1 - MAX_MISSED);
  }

  // Each group joins the nearest open track of its colour; what is left may make one fast jump.
  function link(found: { colour: number; sample: Sample }[], f: number, shot: number) {
    const taken = new Set<Track>();
    const linked = new Set<Sample>();
    const join = (reach2: number, fits: (area: number, last: Sample, tr: Track) => boolean) => {
      for (const { colour, sample } of found) {
        if (linked.has(sample)) continue;
        let best: Track | undefined;
        let bestD = reach2;
        for (const tr of open) {
          if (taken.has(tr)) continue;
          const last = tr.samples.at(-1)!;
          if (tr.colour !== colour && !(sample.count && last.count)) continue;
          const d = (last.cx - sample.cx) ** 2 + (last.cy - sample.cy) ** 2;
          if (d <= bestD && fits(sample.area, last, tr)) [best, bestD] = [tr, d];
        }
        if (!best) continue;
        best.samples.push(sample);
        taken.add(best);
        linked.add(sample);
      }
    };
    join(jump2, () => true);
    // Only a track seen on the last frame, so a new element elsewhere isn't taken for a gone one.
    join(
      fast2,
      (area, last) =>
        last.f === f - 1 && Math.max(area, last.area) <= FAST_RATIO * Math.min(area, last.area),
    );
    for (const { colour, sample } of found) {
      if (linked.has(sample)) continue;
      const tr = { colour, shot, samples: [sample] };
      tracks.push(tr);
      open.push(tr);
      taken.add(tr);
    }
  }

  // A track that stops and restarts a few frames later at the same place and size is one element.
  function rejoined(list: Track[]): Track[] {
    const out: Track[] = [];
    const near2 = (REJOIN_DISTANCE * side) ** 2;
    // Tracks were created in start order.
    for (const tr of list) {
      const first = tr.samples[0]!;
      let best: Track | undefined;
      let bestD = near2;
      for (const earlier of out) {
        const last = earlier.samples.at(-1)!;
        const missed = first.f - last.f - 1;
        if (earlier.colour !== tr.colour || earlier.shot !== tr.shot) continue;
        if (missed < 0 || missed > REJOIN_FRAMES) continue;
        if (Math.max(first.area, last.area) > REJOIN_RATIO * Math.min(first.area, last.area))
          continue;
        const d = (last.cx - first.cx) ** 2 + (last.cy - first.cy) ** 2;
        if (d <= bestD) [best, bestD] = [earlier, d];
      }
      if (best) best.samples.push(...tr.samples);
      else out.push({ ...tr, samples: [...tr.samples] });
    }
    return out;
  }

  return { prune, link, joined: () => rejoined(tracks) };
}
