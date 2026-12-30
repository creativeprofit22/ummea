// Options and helpers shared by the render modules.
import type {
  DecodeMode,
  DeliveryFrame,
  FrameRange,
  MotionBlur,
  ReadonlyStylePreset,
  RenderQuality,
} from "@ummea/core";
import type { Log } from "./ffmpeg";

export const STALL_MS = 60_000;

export type RenderOptions = {
  quality: RenderQuality;
  outPath: string;
  toolsDir: string;
  log: Log;
  // The look: loudness, grade, palette, grain and export blur. Unset uses the project's own.
  style?: ReadonlyStylePreset;
  signal?: AbortSignal;
  onSpawn?: (pid: number) => void;
  // Unset: drafts get none, exports get the style's blur.
  motionBlur?: MotionBlur;
  // A draft with the blur its export will have.
  exportBlur?: boolean;
  // Caches in <cacheDir>: grade LUTs (luts/), film grain plates (grain/), stretched sound (stretch/);
  // required for a non-neutral grade, grain above 0, or pitch-shifted or time-stretched items.
  cacheDir?: string;
  // Export at a delivery aspect instead of the sequence size.
  frame?: DeliveryFrame;
  // Render only these sequence frames (out exclusive).
  range?: FrameRange;
  // Bench and tests only: draw graphics on the plain reference path.
  graphicsReference?: boolean;
  // Bench and tests only: how footage is decoded, without the launch check.
  decode?: DecodeMode;
};

export const ms = (started: number) => Math.round(performance.now() - started);

export const signed = (db: number) => `${db >= 0 ? "+" : ""}${db.toFixed(1)}`;
