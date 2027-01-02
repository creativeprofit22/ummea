// How loud a file's own sound is, read once when it joins a project so the agent knows what it will hear.
import { DEFAULT_BUILD, type Project } from "@ummea/core";
import { audioInput, parseLoudness } from "./analyse";
import { FfmpegError, runFfmpeg, toolsFor, type Log } from "./ffmpeg";

type Asset = Project["assets"][number];
type Options = { log?: Log; signal?: AbortSignal };

// Loudness in LUFS, or null when nothing can be heard: no audio track, or one that holds only silence.
export type MeasureSound = (path: string) => Promise<number | null>;

// Loudness is read in blocks this long; padding gives a shorter sound one, and leaves a longer one alone.
export const LOUDNESS_BLOCK_S = 0.4;
const PAD_S = 0.5;
// Below this a track counts as silent: room hiss and encoder noise, not something to hear in a mix.
export const SILENT_CLIP_LUFS = -60;
export const SOUND_LIMIT_MS = 60_000;
// For all of a call's files together, well inside MEDIA_TOOL_TIMEOUT_MS so slow files never fail the edit.
export const SOUNDS_TOTAL_MS = 20 * 60_000;
const AT_ONCE = 3;

export async function paddedLoudness(ffmpeg: string, path: string, options: Options) {
  let text = "";
  const filter = `apad=whole_dur=${PAD_S},ebur128=framelog=quiet`;
  await runFfmpeg(ffmpeg, [...audioInput(path), "-af", filter, "-f", "null", "-"], {
    label: "sound loudness",
    logLevel: "info",
    onStderr: (chunk) => void (text += chunk),
    ...options,
  });
  return parseLoudness(text).integratedLufs;
}

export const soundMeasurer =
  (toolsDir: string, log: Log, signal?: AbortSignal): MeasureSound =>
  async (path) => {
    const { ffmpeg } = await toolsFor(DEFAULT_BUILD, toolsDir);
    const limit = AbortSignal.timeout(SOUND_LIMIT_MS);
    try {
      const lufs = await paddedLoudness(ffmpeg, path, {
        log,
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
      return lufs === null || lufs <= SILENT_CLIP_LUFS ? null : lufs;
    } catch (error) {
      if (error instanceof FfmpegError && /matches no streams/.test(error.stderr)) return null;
      throw error;
    }
  };

const canSound = ({ media }: Pick<Asset, "media">) => media === "video" || media === "audio";

// The files' loudness by path, a few at a time. One that can't be read is left out: it never stops an import.
// No file is started after `totalMs`; those left are not measured.
export async function measureSounds(
  assets: readonly Pick<Asset, "path" | "media">[],
  measure: MeasureSound,
  log: Log,
  totalMs = SOUNDS_TOTAL_MS,
): Promise<Map<string, number | null>> {
  const found = new Map<string, number | null>();
  const queue = [...new Set(assets.filter(canSound).map((a) => a.path))];
  const deadline = performance.now() + totalMs;
  const work = async () => {
    while (performance.now() < deadline) {
      const path = queue.shift();
      if (path === undefined) return;
      try {
        found.set(path, await measure(path));
      } catch (error) {
        log(`clip sound of ${path} not measured: ${(error as Error).message.split("\n")[0]}`);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  if (queue.length > 0) log(`clip sound of ${queue.length} files not measured: out of time`);
  return found;
}

// A few words for the agent; empty for files that can't have sound.
export function soundText(asset: Pick<Asset, "media" | "soundLufs">): string {
  if (!canSound(asset)) return "";
  const { soundLufs: lufs, media } = asset;
  if (lufs === undefined) return "sound not measured";
  if (lufs === null) return "silent";
  return `${media === "video" ? "own sound " : ""}${Math.round(lufs * 10) / 10} LUFS`;
}
