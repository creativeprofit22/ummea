// Pitch-shifted and time-stretched sound, prepared as cached WAV files before the render.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { join } from "node:path";
import {
  DEFAULT_BUILD,
  STRETCH_ENGINE_SHA256,
  STRETCH_RECIPE_VERSION,
  stretchAudio,
  stretchNote,
  type StretchJob,
} from "@ummea/core";
import { runFfmpeg } from "./ffmpeg";
import { ms, type RenderOptions, signed, STALL_MS } from "./render-shared";
import type { Tools } from "./toolchain";

// 32-bit float stereo WAV; fixed header, so equal samples give equal bytes.
export function floatWav(channels: Float32Array[], sampleRate: number): Uint8Array {
  const ch = channels.length;
  const frames = channels[0]?.length ?? 0;
  const data = frames * ch * 4;
  const out = new Uint8Array(44 + data);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  text(0, "RIFF");
  v.setUint32(4, 36 + data, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 3, true);
  v.setUint16(22, ch, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * ch * 4, true);
  v.setUint16(32, ch * 4, true);
  v.setUint16(34, 32, true);
  text(36, "data");
  v.setUint32(40, data, true);
  for (let i = 0, at = 44; i < frames; i++)
    for (let c = 0; c < ch; c++, at += 4) v.setFloat32(at, channels[c]![i]!, true);
  return out;
}

// Everything besides the job and source file that changes the stretched samples.
const STRETCH_RECIPE = [STRETCH_ENGINE_SHA256, STRETCH_RECIPE_VERSION, DEFAULT_BUILD] as const;

export function stretchKey(
  job: StretchJob,
  stat: { size: number; mtimeMs: number },
  recipe: readonly unknown[] = STRETCH_RECIPE,
) {
  const { itemId: _, path, ...rest } = job;
  return new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([{ path, size: stat.size, mtimeMs: stat.mtimeMs, ...rest }, recipe]))
    .digest("hex");
}

const samplesOf = (us: number, sampleRate: number) => Math.round((us * sampleRate) / 1_000_000);

// Decodes the job's source window to stereo float at the sequence rate, padded or cut to length.
async function decodeWindow(job: StretchJob, tools: Tools, options: RenderOptions) {
  const raw = join(os.tmpdir(), `ummea-stretch-${crypto.randomUUID()}.f32`);
  try {
    await runFfmpeg(
      tools.ffmpeg,
      [
        "-ss",
        (job.sourceInUs / 1_000_000).toFixed(6),
        "-t",
        (job.sourceLenUs / 1_000_000).toFixed(6),
        "-i",
        job.path,
        "-vn",
        "-ac",
        "2",
        "-ar",
        String(job.sampleRate),
        "-f",
        "f32le",
        "-y",
        raw,
      ],
      { label: "stretch decode", log: options.log, signal: options.signal, stallMs: STALL_MS },
    );
    const bytes = readFileSync(raw);
    const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
    const n = samplesOf(job.sourceLenUs, job.sampleRate);
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let i = 0; i < n && 2 * i + 1 < pcm.length; i++) {
      left[i] = pcm[2 * i]!;
      right[i] = pcm[2 * i + 1]!;
    }
    return [left, right];
  } finally {
    rmSync(raw, { force: true });
  }
}

// Pitch-shifts and time-stretches each job into <cacheDir>/stretch/<key>.wav, keyed by the source
// file, window, params and engine; returns the prepared file per item, and advice notes.
export async function prepareStretch(
  jobs: readonly StretchJob[],
  tools: Tools,
  options: RenderOptions,
): Promise<{ stretched: Map<string, string>; notes: string[] }> {
  const stretched = new Map<string, string>();
  const notes: string[] = [];
  if (jobs.length === 0) return { stretched, notes };
  if (!options.cacheDir)
    throw new Error("render needs a cache folder (cacheDir) for pitch-shifted or stretched sound");
  const dir = join(options.cacheDir, "stretch");
  for (const job of jobs) {
    const started = performance.now();
    const { itemId } = job;
    const file = join(dir, `${stretchKey(job, statSync(job.path))}.wav`);
    const { pitchSemitones = 0, timeRatio = 1 } = job.params;
    const what = `stretch ${itemId} ${signed(pitchSemitones)} st x${timeRatio.toFixed(2)}`;
    const note = stretchNote(job.params);
    if (note) notes.push(`Item ${itemId}: ${note}.`);
    stretched.set(itemId, file);
    if (existsSync(file)) {
      options.log(`${what} reused`);
      continue;
    }
    const input = await decodeWindow(job, tools, options);
    const outSamples = samplesOf(job.outLenUs, job.sampleRate);
    // Exact played length: the ratio of the sample counts, not the rounded item setting.
    const ratio = input[0]!.length > 0 ? outSamples / input[0]!.length : 1;
    const output = await stretchAudio(input, job.sampleRate, { ...job.params, timeRatio: ratio });
    mkdirSync(dir, { recursive: true });
    const part = `${file}.${crypto.randomUUID()}.part`;
    writeFileSync(part, floatWav(output, job.sampleRate));
    try {
      renameSync(part, file);
    } catch (error) {
      rmSync(part, { force: true });
      if (!existsSync(file)) throw error;
    }
    options.log(`${what} done in ${ms(started)} ms`);
  }
  return { stretched, notes };
}
