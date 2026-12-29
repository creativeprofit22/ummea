// Which clips FFmpeg decodes on an NVIDIA card (NVDEC), and the input options and filters that takes.
import type { MediaInfo } from "./media";

// "card": clips shown at half size or less, shrunk on the card before they are copied back.
// "card-all": also copies the rest back at full size (bench and tests).
export const DECODE_MODES = ["software", "card", "card-all"] as const;
export type DecodeMode = (typeof DECODE_MODES)[number];

type Video = NonNullable<MediaInfo["video"]>;
export type CardFormat = NonNullable<Video["cardFormat"]>;
// How large a source is drawn, as a fraction of its own size, and how many times it is read.
type Shown = { ratio: number; reads: number };
type CardRead = { input: string[]; filters: string[] };
export type CardDecoder = (source: Video | undefined, shown: Shown) => CardRead | null;

// Every clip on the timeline holds its card memory for the whole render.
const MEMORY_BUDGET = 2 * 1024 ** 3;
// Measured with one decoder thread (render.md, GPU-4) on FFmpeg 7.1, which holds more than 8.1.2.
const HELD_FRAMES = 29;
const FIXED_BYTES = 64 * 1024 ** 2;
const PACKED = { yuv420p: "nv12", yuv420p10le: "p010le" } as const;

export function cardBytes({ width, height, cardFormat }: Video): number {
  const sample = cardFormat === "yuv420p10le" ? 2 : 1;
  return FIXED_BYTES + width * height * 1.5 * sample * HELD_FRAMES;
}

// How often a source can be halved without going below the size it is drawn at, staying even.
export function halvings({ width, height }: Pick<Video, "width" | "height">, ratio: number) {
  let n = 0;
  while (ratio * 2 ** (n + 1) <= 1 && width % 2 ** (n + 2) === 0 && height % 2 ** (n + 2) === 0)
    n++;
  return n;
}

function readOnCard(source: Video, format: CardFormat, times: number): CardRead {
  // One thread: the card does the work, and each extra thread holds more frames in its memory.
  const input = ["-hwaccel", "cuda", "-threads", "1"];
  if (times === 0) return { input, filters: [`format=${format}`] };
  // Halving with bilinear averages each 2x2 block. One bigger step skips pixels, which breaks up
  // thin lines. The software scale after it finishes the job.
  const steps = Array.from({ length: times }, (_, i) => {
    const by = 2 ** (i + 1);
    return `scale_cuda=${source.width / by}:${source.height / by}:interp_algo=bilinear`;
  });
  return {
    input: [...input, "-hwaccel_output_format", "cuda"],
    filters: [...steps, "hwdownload", `format=${PACKED[format]}`, `format=${format}`],
  };
}

// Hands out card memory in the order clips are asked about; null means decode in software.
export function cardDecoder(mode: DecodeMode, budget = MEMORY_BUDGET): CardDecoder {
  let left = budget;
  return (source, { ratio, reads }) => {
    if (mode === "software" || !source?.cardFormat) return null;
    const times = halvings(source, ratio);
    if (times === 0 && mode !== "card-all") return null;
    const bytes = cardBytes(source) * reads;
    if (bytes > left) return null;
    left -= bytes;
    return readOnCard(source, source.cardFormat, times);
  };
}

// The inputs of a plan that are decoded on the card, by FFmpeg's input number.
export const cardInputsOf = (inputs: readonly string[][]) =>
  inputs.flatMap((args, index) =>
    args[0] === "-hwaccel" ? [{ index, path: args[args.indexOf("-i") + 1]! }] : [],
  );
