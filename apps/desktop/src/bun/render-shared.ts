// Options and helpers shared by the render modules.
import type {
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
  // Loudness and export blur come from it; unset uses the default preset.
  style?: ReadonlyStylePreset;
  signal?: AbortSignal;
  onSpawn?: (pid: number) => void;
  // Unset: drafts get none, exports get the style's blur.
  motionBlur?: MotionBlur;
  // Grade LUTs (<cacheDir>/luts) and stretched sound (<cacheDir>/stretch) are cached here;
  // required when the grade is not neutral or an item is pitch-shifted or time-stretched.
  cacheDir?: string;
  // Export at a delivery aspect instead of the sequence size.
  frame?: DeliveryFrame;
  // Render only these sequence frames (out exclusive).
  range?: FrameRange;
  // Bench and tests only: draw graphics on the plain reference path.
  graphicsReference?: boolean;
};

export const ms = (started: number) => Math.round(performance.now() - started);

export const signed = (db: number) => `${db >= 0 ? "+" : ""}${db.toFixed(1)}`;
