// Loudness measure passes, and ducking key gains calibrated toward the asked depth.
import { readFileSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import {
  DIP_TOLERANCE_DB,
  isSilentLoudnorm,
  loudnessPath,
  measureDucking,
  nextKeyGain,
  parseLoudnorm,
  speechLevel,
  tapWindows,
  type LoudnessResult,
  type ReadonlyStylePreset,
  type RenderPlan,
} from "@ummea/core";
import { FfmpegError, runFfmpeg, type RunOptions } from "./ffmpeg";
import { type RenderOptions, signed, STALL_MS } from "./render-shared";
import type { Tools } from "./toolchain";

const MEASURE_TAIL = 65_536;
// Measure passes spent calibrating the ducking key; the last one's loudness and gains are used.
const MAX_MEASURE_PASSES = 3;
// A dip further than this short of the asked depth is reported as a note.
const DIP_NOTE_DB = 2;

// Runs a loudnorm print_format=json pass and parses its result; null when unparseable.
export async function measureLoudness(
  ffmpeg: string,
  args: string[],
  options: Omit<RunOptions, "logLevel" | "onStderr">,
): Promise<LoudnessResult | null> {
  let tail = "";
  await runFfmpeg(ffmpeg, args, {
    ...options,
    logLevel: "info",
    onStderr: (text) => (tail = (tail + text).slice(-MEASURE_TAIL)),
  });
  return isSilentLoudnorm(tail) ? "silent" : parseLoudnorm(tail);
}
export type Calibration = {
  measured: LoudnessResult | null;
  keyGainsDb: number[];
  notes: string[];
};

// One measure pass: loudness, and with ducks the dip per duck from the tap file (null per duck
// when no speech plays over music; null overall when the tap could not be read).
async function measurePass(
  plan: RenderPlan,
  tools: Tools,
  options: RenderOptions,
  pass: number,
  keyGainsDb: number[],
  tapPath: string | undefined,
) {
  const args = plan.measureArgs({ keyGainsDb, ...(tapPath ? { tapPath } : {}) });
  if (!args) return null;
  const measured = await measureLoudness(tools.ffmpeg, args, {
    label: pass === 1 ? "loudness measure" : `loudness measure ${pass}`,
    log: options.log,
    signal: options.signal,
    belowNormal: true,
    stallMs: STALL_MS,
  });
  if (!tapPath) return { measured, windows: null };
  try {
    return { measured, windows: tapWindows(readFileSync(tapPath), plan.ducks.length) };
  } catch (error) {
    options.log(`ducking tap unreadable: ${(error as Error).message}; key gain stays`);
    return { measured, windows: null };
  }
}

// Up to 3 measure passes: each re-measures loudness and the achieved dip per duck, then steps the
// sidechain key gain toward the asked depth. Same input, same gains.
export async function measure(
  plan: RenderPlan,
  tools: Tools,
  options: RenderOptions,
  style: ReadonlyStylePreset,
): Promise<Calibration> {
  const { log } = options;
  const ducks = plan.ducks;
  let gains = ducks.map(() => 0);
  const notes: string[] = [];
  let tapPath = ducks.length
    ? join(os.tmpdir(), `ummea-tap-${crypto.randomUUID()}.f32`)
    : undefined;
  let result: Awaited<ReturnType<typeof measurePass>> = null;
  let dips: (number | null)[] = [];
  let passes = 0;
  try {
    while (passes < MAX_MEASURE_PASSES) {
      passes++;
      try {
        result = await measurePass(plan, tools, options, passes, gains, tapPath);
      } catch (error) {
        // A broken tap graph must not cost the render: measure loudness alone, gains at 0.
        if (!tapPath || !(error instanceof FfmpegError) || error.failure !== "exit") throw error;
        log(`ducking tap failed: ${error.message}; key gain 0`);
        tapPath = undefined;
        gains = ducks.map(() => 0);
        result = await measurePass(plan, tools, options, passes, gains, undefined);
      }
      if (!result?.windows) {
        // Tap unreadable or its graph failed: the render ships with an uncalibrated duck.
        if (ducks.length) notes.push("Ducking not calibrated: the level tap could not be read.");
        dips = [];
        break;
      }
      const windows = result.windows;
      dips = windows.map((w) => measureDucking(w));
      const next = gains.map((gain, i) => {
        const dip = dips[i];
        const asked = ducks[i]!.askedDb;
        if (dip === null || dip === undefined || Math.abs(dip - asked) <= DIP_TOLERANCE_DB)
          return gain;
        return nextKeyGain(dip, speechLevel(windows[i]!), gain, asked);
      });
      if (next.every((g, i) => g === gains[i]) || passes === MAX_MEASURE_PASSES) break;
      gains = next;
    }
  } finally {
    if (tapPath) rmSync(tapPath, { force: true });
  }
  const measured = result?.measured ?? null;
  if (measured === "silent") log("loudness: mix is silent; skipping loudnorm, silent track kept");
  else if (!measured) log("no loudnorm result; single-pass loudnorm");
  else {
    log(`loudness measured I=${measured.inputI} LUFS TP=${measured.inputTp} dBTP`);
    const path = loudnessPath(measured, style.mix);
    log(
      `loudness pass 2: ${path === "loudnorm_linear" ? "loudnorm linear" : `fixed gain (${path})`}`,
    );
  }
  ducks.forEach((duck, i) => {
    const dip = dips[i];
    if (dip === undefined) return;
    if (dip === null) {
      log(`ducking ${duck.trackId} not measured: no speech over music`);
      notes.push("Ducking not measured: no speech over music.");
      return;
    }
    log(
      `ducking ${duck.trackId} dip ${dip.toFixed(1)} dB (asked ${duck.askedDb}) key gain ${signed(gains[i]!)} dB, ${passes} pass${passes === 1 ? "" : "es"}`,
    );
    if (duck.askedDb - dip > DIP_NOTE_DB)
      notes.push(`Music dips ${dip.toFixed(1)} dB under speech; asked ${duck.askedDb} dB.`);
  });
  return { measured, keyGainsDb: gains, notes };
}
