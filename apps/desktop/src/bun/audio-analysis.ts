// Music analysis of a source's first audio stream: key and tempo, onsets (SuperFlux) and sections
// (Foote), from one FFmpeg decode into two mono f32 files streamed through @ummea/core.
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  FooteSegmenter,
  ONSET_SAMPLE_RATE,
  SECTION_SAMPLE_RATE,
  SuperFluxDetector,
  TONE_MAX_SECONDS,
  inputPath,
  readToneAndChords,
  type ChordSpan,
  type ToneReading,
} from "@ummea/core";
import type { Runner } from "./analyse";
import { elapsed, runFfmpeg, type Log } from "./ffmpeg";

export type MusicAnalysis = {
  // null when the audio is silent.
  tone: ToneReading | null;
  // Source time, within the first TONE_MAX_SECONDS; unclear stretches are missing.
  chords: ChordSpan[];
  onsetsUs: number[];
  sectionsUs: number[];
};

// Part of the music cache name: bump when the decode (downmix, rates, tone input) or this glue changes.
export const MUSIC_PIPELINE_VERSION = "music-v2";

type MusicOptions = {
  tmpDir: string;
  // Semitones the source is known to play off A = 440 Hz. Cached readings never pass it.
  detune?: number;
  run?: Runner;
  signal?: AbortSignal;
  log?: Log;
};

// Each output maps the first audio stream itself; a second -map would give it two streams.
const pcm = (rate: number, out: string) => [
  "-map",
  "0:a:0",
  "-ac",
  "1",
  "-ar",
  String(rate),
  "-c:a",
  "pcm_f32le",
  "-f",
  "f32le",
  "-y",
  out,
];

// The whole decode: one input, two mono f32 outputs. The bench's --ffmpeg baseline reuses it.
export const musicDecodeArgs = (source: string, onsetPcm: string, sectionPcm: string) => [
  "-i",
  inputPath(source),
  ...pcm(ONSET_SAMPLE_RATE, onsetPcm),
  ...pcm(SECTION_SAMPLE_RATE, sectionPcm),
];

// Feeds a raw little-endian f32 file to `visit` chunk by chunk, carrying split samples over.
async function streamF32(
  file: string,
  signal: AbortSignal | undefined,
  visit: (samples: Float32Array) => void,
) {
  let carry = new Uint8Array(0);
  for await (const chunk of Bun.file(file).stream()) {
    signal?.throwIfAborted();
    const bytes = new Uint8Array(carry.length + chunk.length);
    bytes.set(carry);
    bytes.set(chunk, carry.length);
    const whole = bytes.length - (bytes.length % 4);
    carry = bytes.slice(whole);
    // bytes is a fresh buffer at offset 0, so the f32 view is aligned.
    visit(new Float32Array(bytes.buffer, 0, whole / 4));
  }
}

export async function analyseMusic(
  ffmpeg: string,
  source: string,
  options: MusicOptions,
): Promise<MusicAnalysis> {
  const started = performance.now();
  const { run = runFfmpeg, signal, log } = options;
  const dir = mkdtempSync(join(options.tmpDir, "music-"));
  try {
    const onsetPcm = join(dir, "onsets.f32");
    const sectionPcm = join(dir, "sections.f32");
    await run(ffmpeg, musicDecodeArgs(source, onsetPcm, sectionPcm), {
      label: "analyse music",
      signal,
      log,
    });

    const detector = new SuperFluxDetector();
    // Tone reads only the first TONE_MAX_SECONDS, so only that much is kept.
    const toneSamples = new Float32Array(
      Math.min(statSync(onsetPcm).size / 4, TONE_MAX_SECONDS * ONSET_SAMPLE_RATE),
    );
    let kept = 0;
    await streamF32(onsetPcm, signal, (samples) => {
      detector.push(samples);
      const take = Math.min(samples.length, toneSamples.length - kept);
      if (take > 0) toneSamples.set(samples.subarray(0, take), kept);
      kept += take;
    });
    const onsetsUs = detector.finish();
    const { tone, chords } = readToneAndChords(toneSamples, 1, ONSET_SAMPLE_RATE, options.detune);

    const segmenter = new FooteSegmenter();
    await streamF32(sectionPcm, signal, (samples) => segmenter.push(samples));
    const sectionsUs = segmenter.finish(() => signal?.aborted ?? false);
    signal?.throwIfAborted();

    log?.(`music analysis done in ${elapsed(started)} ms`);
    return { tone, chords, onsetsUs, sectionsUs: sectionsUs ?? [] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
