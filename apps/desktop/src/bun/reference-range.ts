// Reads elements in one window: of a draft (measureElements) or closely of the reference (measureRange).
import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { inputPath, sourceFilter } from "@ummea/core";
import type { Runner } from "./analyse";
import { runFfmpeg, type Log } from "./ffmpeg";
import { round, type Swatch } from "./reference-colour";
import type { ShotElements } from "./reference-elements";
import { ELEMENT_FRAMES, elementsArgs, flatShots, trackElements } from "./reference-elements-pass";
import { FRAME_BYTES, FRAME_SIDE } from "./reference-motion";
import { readStill, type StillReading } from "./reference-still";

export type ElementBasis = {
  swatches: Swatch[];
  accents: Swatch[];
  cutsS: number[];
  // Frame size and rate of the elements decode.
  width: number;
  height: number;
  rate: number;
};

// Elements of a draft that covers `window` of the reference, tracked with the reference's colours, cuts,
// frame size and rate. Times and shot numbers come back in the reference's.
export async function measureElements(
  ffmpeg: string,
  source: string,
  basis: ElementBasis,
  window: { startS: number; endS: number },
  options: { tmpDir: string; run?: Runner; signal?: AbortSignal; log?: Log },
): Promise<ShotElements[]> {
  const { tmpDir, run = runFfmpeg, signal, log } = options;
  const { startS, endS } = window;
  const durationS = endS - startS;
  const { width, height, rate, swatches, accents } = basis;
  const size = { width, height };
  const cutsS = basis.cutsS
    .filter((c) => c > startS + 0.0005 && c < endS)
    .map((c) => round(c - startS, 3));
  const firstShot = basis.cutsS.filter((c) => c <= startS + 0.0005).length;
  const work = mkdtempSync(join(tmpDir, "elements-"));
  try {
    const frames = join(work, "elements.rgb");
    const args = elementsArgs(source, durationS, frames, size, undefined, rate);
    await run(ffmpeg, ["-t", durationS.toFixed(3), ...args], {
      label: "draft elements",
      signal,
      log,
    });
    const { elements } = trackElements(frames, size, durationS, cutsS, swatches, accents, {
      rate,
    });
    return onReferenceClock(elements, firstShot, (t) => round(t + startS, 3));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// Shapes read from a window of the reference, with every time passed through `at` and shots numbered as in it.
const onReferenceClock = (
  shots: ShotElements[],
  firstShot: number,
  at: (t: number) => number,
): ShotElements[] =>
  shots.map((s) => ({
    shot: s.shot + firstShot,
    startS: at(s.startS),
    endS: at(s.endS),
    elements: s.elements.map((e) => ({
      ...e,
      atS: at(e.atS),
      fromS: at(e.fromS),
      toS: at(e.toS),
      keys: e.keys.map((k) => ({ ...k, t: at(k.t) })),
      ...(e.motions && {
        motions: e.motions.map((m) => ({ ...m, fromS: at(m.fromS), toS: at(m.toS) })),
      }),
      ...(e.moves && {
        moves: e.moves.map((m) => ({ ...m, fromS: at(m.fromS), toS: at(m.toS) })),
      }),
    })),
  }));

const RANGE_RATE = 30;

// `reduced`: the window was too long to read at the source's rate (RANGE_RATE at most).
export type RangeReading = {
  elements: ShotElements[];
  rate: number;
  reduced: boolean;
  still: StillReading;
};

// Reads what changes in place from a file of raw RGB frames; `cutsS` count from its first frame.
function stillFrom(
  path: string,
  { width, height }: { width: number; height: number },
  rate: number,
  cutsS: number[],
  at: (t: number) => number,
): StillReading {
  const bytes = width * height * 3;
  const fd = openSync(path, "r");
  try {
    return readStill({
      width,
      height,
      rate,
      count: Math.floor(fstatSync(fd).size / bytes),
      frame: (i) => {
        const frame = new Uint8Array(bytes);
        readSync(fd, frame, 0, bytes, i * bytes);
        return frame;
      },
      cutsS,
      at,
    });
  } finally {
    closeSync(fd);
  }
}

// For a compare: what changes in place in `window` of the reference's clock. `offsetS` is where the window
// starts in this file, so the reference and a draft of the same stretch are read alike.
export async function measureStill(
  ffmpeg: string,
  source: string,
  window: { startS: number; endS: number },
  options: {
    offsetS: number;
    size: { width: number; height: number };
    sourceRate: number;
    cutsS: number[];
    assumeBt709?: boolean;
    tmpDir: string;
    run?: Runner;
    signal?: AbortSignal;
    log?: Log;
  },
): Promise<StillReading> {
  const { offsetS, size, sourceRate, assumeBt709, tmpDir, run = runFfmpeg, signal, log } = options;
  const { startS, endS } = window;
  const rate = Math.min(RANGE_RATE, sourceRate, ELEMENT_FRAMES / (endS - startS));
  const count = Math.min(ELEMENT_FRAMES, Math.max(1, Math.round((endS - startS) * rate)));
  const cutsS = options.cutsS.filter((c) => c > startS + 0.0005 && c < endS).map((c) => c - startS);
  const work = mkdtempSync(join(tmpDir, "still-"));
  try {
    const frames = join(work, "still.rgb");
    const filter = `fps=${rate.toFixed(6)}:start_time=0,scale=${size.width}:${size.height}:flags=area,format=rgb24`;
    await run(
      ffmpeg,
      [
        "-ss",
        offsetS.toFixed(3),
        "-i",
        inputPath(source),
        "-an",
        "-vf",
        sourceFilter(assumeBt709, filter),
        "-frames:v",
        String(count),
        "-f",
        "rawvideo",
        "-y",
        frames,
      ],
      { label: "changes in place", signal, log },
    );
    return stillFrom(frames, size, rate, cutsS, (t) => Math.min(endS, round(t + startS, 3)));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// Reads `window` of the reference again, closely: every frame up to RANGE_RATE a second, ELEMENT_FRAMES in all,
// with the whole film's colours, cuts and frame size. All times are the reference's and lie in the window.
export async function measureRange(
  ffmpeg: string,
  source: string,
  basis: ElementBasis,
  window: { startS: number; endS: number },
  options: {
    sourceRate: number;
    assumeBt709?: boolean;
    tmpDir: string;
    run?: Runner;
    signal?: AbortSignal;
    log?: Log;
  },
): Promise<RangeReading> {
  const { sourceRate, assumeBt709, tmpDir, run = runFfmpeg, signal, log } = options;
  const { startS, endS } = window;
  const { width, height, swatches, accents } = basis;
  const size = { width, height };
  const full = Math.min(RANGE_RATE, sourceRate);
  const rate = Math.min(full, ELEMENT_FRAMES / (endS - startS));
  // The first source frame in the window; the slack covers times rounded to 3 dp.
  const firstS = Math.ceil(startS * sourceRate - 0.0005 * sourceRate) / sourceRate;
  const count = Math.min(ELEMENT_FRAMES, Math.floor((endS - firstS) * rate + 0.0005 * rate) + 1);
  const none = () =>
    new Error(
      `No video frame between ${startS} and ${endS} s. Pass a longer range, at least ${round(2 / sourceRate, 3)} s, before the last frame.`,
    );
  if (count < 1) throw none();
  const cutsS = basis.cutsS
    .filter((c) => c > firstS + 0.0005 && c <= endS)
    // Not rounded again, so a frame on a cut stays on the right side of it.
    .map((c) => c - firstS);
  const firstShot = basis.cutsS.filter((c) => c <= firstS + 0.0005).length;
  const work = mkdtempSync(join(tmpDir, "range-"));
  try {
    const frames = join(work, "elements.rgb");
    const small = join(work, "frames.rgb");
    const scaled = (w: number, h: number) => `scale=${w}:${h}:flags=area,format=rgb24`;
    const read = sourceFilter(assumeBt709, `fps=${rate.toFixed(6)}:start_time=0,split=2[a][b]`);
    const graph = `[0:V:0]${read};[a]${scaled(width, height)}[e];[b]${scaled(FRAME_SIDE, FRAME_SIDE)}[s]`;
    const out = (label: string, path: string) =>
      ["-map", label, "-frames:v", String(count), "-f", "rawvideo", "-y"].concat(path);
    await run(
      ffmpeg,
      [
        "-ss",
        (Math.floor(firstS * 1000 + 1e-6) / 1000).toFixed(3),
        "-i",
        inputPath(source),
        "-an",
        "-filter_complex",
        graph,
        ...out("[e]", frames),
        ...out("[s]", small),
      ],
      { label: "reference range", signal, log },
    );
    const rgb = new Uint8Array(readFileSync(small));
    if (rgb.length < FRAME_BYTES) throw none();
    const flat = flatShots(rgb, rate, cutsS, [...swatches, ...accents]);
    const { elements } = trackElements(frames, size, endS - firstS, cutsS, swatches, accents, {
      rate,
      faint: (shot) => flat[shot] === true,
      close: true,
    });
    const at = (t: number) => Math.min(endS, Math.max(startS, round(t + firstS, 3)));
    return {
      elements: onReferenceClock(elements, firstShot, at),
      rate: round(rate, 2),
      reduced: rate < full,
      still: stillFrom(frames, size, rate, cutsS, at),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
