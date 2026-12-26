// Reads fast moves again at the source's frame rate, for the sharp-or-blurred verdict in reference-edges.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inputPath, sourceFilter } from "@ummea/core";
import type { Runner } from "./analyse";
import { FfmpegError, type Log } from "./ffmpeg";
import type { Swatch } from "./reference-colour";
import {
  EDGE_SIDE,
  edgeVerdict,
  readEdges,
  type EdgeReading,
  type EdgeWindow,
  type FastEdges,
} from "./reference-edges";
import { elementsSize } from "./reference-elements";

export const EDGE_RATE = 60;

// Reads each window again at the source's rate and says whether its fast edges are sharp or blurred.
export async function measureEdges(
  ffmpeg: string,
  source: string,
  options: {
    windows: EdgeWindow[];
    // Upright source size.
    size: { width: number; height: number };
    rate: number;
    colours: Swatch[];
    assumeBt709?: boolean;
    work: string;
    run: Runner;
    signal?: AbortSignal;
    log?: Log;
  },
): Promise<FastEdges> {
  const { windows, rate, colours, assumeBt709, work, run, signal, log } = options;
  const { width, height } = options.size;
  const started = performance.now();
  const size = elementsSize(width, height, Math.min(EDGE_SIDE, Math.max(width, height)));
  const path = join(work, "edges.rgb");
  const filter = sourceFilter(
    assumeBt709,
    `fps=${rate.toFixed(6)}:start_time=0,scale=${size.width}:${size.height}:flags=area,format=rgb24`,
  );
  const read: EdgeReading[][] = [];
  for (const { startS, endS } of windows) {
    // Whole frames inside the window; the slack covers times rounded to 3 dp.
    const first = Math.ceil((startS - 0.0005) * rate);
    const count = Math.ceil((endS - 0.0005) * rate) - first;
    if (count < 3) continue;
    const seek = (Math.floor((first * 1000) / rate + 1e-6) / 1000).toFixed(3);
    const out = ["-frames:v", String(count), "-f", "rawvideo", "-y", path];
    try {
      await run(ffmpeg, ["-ss", seek, "-i", inputPath(source), "-an", "-vf", filter, ...out], {
        label: "reference edges",
        signal,
        log,
      });
    } catch (error) {
      // Not a decode-path failure: a plain error so it never sends later references to the CPU.
      throw error instanceof FfmpegError && error.code === "failed"
        ? new Error(error.message)
        : error;
    }
    const rgb = new Uint8Array(readFileSync(path));
    const bytes = size.width * size.height * 3;
    const frames = Array.from({ length: Math.floor(rgb.length / bytes) }, (_, i) =>
      rgb.subarray(i * bytes, (i + 1) * bytes),
    );
    read.push(readEdges(frames, size, colours));
  }
  const edges = edgeVerdict(read);
  log?.(
    `reference edges ${edges.verdict}: ${edges.moves} moves in ${read.length} windows, ` +
      `${Math.round(performance.now() - started)} ms`,
  );
  return edges;
}
