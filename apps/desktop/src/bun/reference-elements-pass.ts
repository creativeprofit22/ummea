// The elements pass: each shot's flat-colour shapes, with the camera pass (vidstab) on the same decode.
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { filterPath, inputPath, sourceFilter } from "@ummea/core";
import type { Runner } from "./analyse";
import { FfmpegError, type Log } from "./ffmpeg";
import { rgbToLab, round, type Swatch } from "./reference-colour";
import {
  createElementTracker,
  elementsSize,
  type ShotElements,
  type SurfaceReading,
} from "./reference-elements";
import { draftPalette } from "./reference-look";
import { FRAME_BYTES, FRAME_SIDE } from "./reference-motion";
import type { Track } from "./reference-tracks";

// The elements pass (LOOK-17) reads at most this many frames per second, and this many in all.
const ELEMENT_RATE = 15;
export const ELEMENT_FRAMES = 900;
export const elementsRate = (durationS: number) =>
  Math.min(ELEMENT_RATE, ELEMENT_FRAMES / Math.max(durationS, 0.001));

// The elements pass decodes on the CPU on every path, so cpu and cuda runs give the same elements.
// With `camera`, the same decode also feeds the camera pass (one decode is faster than two, render.md LOOK-18).
export function elementsArgs(
  source: string,
  durationS: number,
  frames: string,
  size: { width: number; height: number },
  camera?: CameraPass,
  rate = elementsRate(durationS),
  assumeBt709?: boolean,
): string[] {
  const filter = sourceFilter(
    assumeBt709,
    `fps=${rate.toFixed(6)},scale=${size.width}:${size.height}:flags=area,format=rgb24`,
  );
  const out = ["-f", "rawvideo", "-y", frames];
  if (!camera) return ["-i", inputPath(source), "-vf", filter, ...out];
  const graph = `[0:V:0]split=2[a][b];[a]${filter}[e];[b]${cameraFilter(durationS, camera)}[c]`;
  const tail = ["-map", "[c]", "-f", "null", "-", "-map", "[e]", ...out];
  return ["-i", inputPath(source), "-an", "-filter_complex", graph, ...tail];
}

// The camera pass (LOOK-18) reads at most this many frames per second, about this many in all, this wide.
// vidstab vectors are whole pixels, so a lower rate lets slow drift add up past 1 px a step.
const CAMERA_RATE = 6;
const CAMERA_FRAMES = 360;
const CAMERA_SIDE = 640;
export const cameraRate = (durationS: number) =>
  Math.min(CAMERA_RATE, CAMERA_FRAMES / Math.max(durationS, 0.001));
export const cameraSize = (width: number, height: number) =>
  elementsSize(width, height, CAMERA_SIDE);

type CameraPass = {
  result: string;
  size: { width: number; height: number };
  // Older vid.stab (1.1.0) has no fileformat option and writes text anyway.
  fileformat: boolean;
};

// vidstabdetect's motion fields, written as text to `result`.
function cameraFilter(durationS: number, { result, size, fileformat }: CameraPass): string {
  const detect = `vidstabdetect=result=${filterPath(result)}${fileformat ? ":fileformat=1" : ""}:shakiness=10:accuracy=15`;
  return `fps=${cameraRate(durationS).toFixed(6)},scale=${size.width}:${size.height}:flags=area,${detect}`;
}

// A shot is flat graphics when this share of its sampled pixels sits within this ΔE76 of a swatch or accent.
const FLAT_SHARE = 0.85;
const FLAT_DE = 10;
// Every this-many pixels of each small frame is tested.
const FLAT_STRIDE = 4;

export function flatShots(rgb: Uint8Array, rate: number, cutsS: number[], colours: Swatch[]) {
  const frames = Math.floor(rgb.length / FRAME_BYTES);
  const near = new Float64Array(cutsS.length + 1);
  const seen = new Float64Array(cutsS.length + 1);
  const de2 = FLAT_DE ** 2;
  for (let f = 0; f < frames; f++) {
    const shot = cutsS.filter((c) => c <= f / rate + 0.0005).length;
    for (let p = 0; p < FRAME_SIDE * FRAME_SIDE; p += FLAT_STRIDE) {
      const i = f * FRAME_BYTES + p * 3;
      const [L, a, b] = rgbToLab(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!);
      seen[shot]!++;
      if (
        colours.some((c) => (L - c.lab[0]) ** 2 + (a - c.lab[1]) ** 2 + (b - c.lab[2]) ** 2 <= de2)
      )
        near[shot]!++;
    }
  }
  return [...seen].map((n, k) => n > 0 && near[k]! / n >= FLAT_SHARE);
}

// The elements decode with the camera pass on it. Returns the vidstab result text, or null (logged) when this
// FFmpeg can't give it; then elements are decoded alone, so they still return.
export async function runElements(
  ffmpeg: string,
  source: string,
  durationS: number,
  frames: string,
  size: { width: number; height: number },
  result: string,
  camSize: { width: number; height: number },
  run: Runner,
  signal: AbortSignal | undefined,
  log: Log | undefined,
  assumeBt709: boolean | undefined,
): Promise<string | null> {
  const attempt = (camera?: CameraPass) =>
    run(
      ffmpeg,
      elementsArgs(source, durationS, frames, size, camera, elementsRate(durationS), assumeBt709),
      { label: "reference elements", signal, log },
    );
  const skip = (reason: string) => {
    log?.(`reference camera skipped: ${reason}`);
    return null;
  };
  const stderrOf = (error: unknown) =>
    error instanceof FfmpegError && error.code === "failed" ? error.stderr : "";
  const camera = { result, size: camSize, fileformat: true };
  try {
    await attempt(camera).catch((error: unknown) => {
      if (!/fileformat/i.test(stderrOf(error))) throw error;
      return attempt({ ...camera, fileformat: false });
    });
  } catch (error) {
    if (!/no such filter/i.test(stderrOf(error))) throw error;
    await attempt();
    return skip("no vidstabdetect in this FFmpeg");
  }
  const text = readFileSync(result, "latin1");
  return text.startsWith("VID.STAB") ? text : skip("vidstab result is not text");
}

// Streams the elements frames from disk one at a time, so a long clip never sits in memory whole.
export function trackElements(
  path: string,
  size: { width: number; height: number },
  durationS: number,
  cutsS: number[],
  swatches: Swatch[],
  accents: Swatch[],
  // `faint`: shots to also search for shapes that match their background.
  options: { rate?: number; faint?: (shot: number) => boolean; close?: boolean },
): {
  elements: ShotElements[];
  tracks: Track[];
  surface: (keep: (shot: number) => boolean) => SurfaceReading;
} {
  const { rate = elementsRate(durationS), faint, close } = options;
  const roles = new Map<string, string>();
  for (const [role, hex] of Object.entries(draftPalette(swatches, accents)))
    if (!roles.has(hex)) roles.set(hex, role);
  const tracker = createElementTracker({
    ...size,
    rate,
    durationS: round(durationS, 3),
    cutsS,
    ...(faint && { faint }),
    close,
    colours: [...swatches, ...accents].map((s) => ({
      hex: s.hex,
      lab: s.lab,
      ...(roles.has(s.hex) && { role: roles.get(s.hex) }),
    })),
  });
  const frame = new Uint8Array(tracker.frameBytes);
  const fd = openSync(path, "r");
  try {
    for (let at = 0; readSync(fd, frame, 0, frame.length, at) === frame.length; at += frame.length)
      tracker.push(frame);
  } finally {
    closeSync(fd);
  }
  return { elements: tracker.finish(), tracks: tracker.tracks(), surface: tracker.surface };
}
