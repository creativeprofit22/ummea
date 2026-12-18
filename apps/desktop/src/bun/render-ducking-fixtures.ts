// Fixtures for the ducking tests, shared by render-ducking.test.ts and
// render-ducking-notes.test.ts so the calibration and note tests run on separate test workers.
import { afterAll, beforeAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, type Project, type Track } from "@ummea/core";
import { runFfmpeg } from "./ffmpeg";
import { resolveTools } from "./toolchain";

export const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let dir: string;
export const workDir = () => dir;
export const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const MUSIC = id(1);
export const VOICE = id(2);
export const SILENCE = id(3);

const audioTrack = (
  n: number,
  assetId: string,
  frames: number,
  extra: Partial<Track> = {},
): Track =>
  ({
    id: id(20 + n),
    kind: "audio",
    items: [
      {
        id: id(30 + n),
        kind: "audio",
        range: { in: t(0), out: t(frames) },
        source: { kind: "asset", assetId },
        sourceIn: t(0),
        gainMilliDecibels: 0,
      },
    ],
    ...extra,
  }) as Track;

// 3 s keeps music alone on both sides of the 1-2 s voice; note-only tests need just 2 s.
export const project = (depthDb: number, voice = VOICE, frames = 90): Project => ({
  id: id(99),
  name: "P",
  assets: [
    { id: MUSIC, name: "music", path: join(dir, "music.wav"), media: "audio" },
    { id: VOICE, name: "voice", path: join(dir, "voice.wav"), media: "audio" },
    { id: SILENCE, name: "silence", path: join(dir, "silence.wav"), media: "audio" },
  ],
  sequences: [
    {
      id: id(10),
      name: "S",
      rate: { numerator: 30, denominator: 1 },
      width: 160,
      height: 90,
      audioSampleRate: 48_000,
      tracks: [
        audioTrack(1, MUSIC, frames, {
          ducking: {
            sidechainTrackIds: [id(22)],
            depthMilliDecibels: -depthDb * 1000,
            attackMs: 20,
            releaseMs: 250,
          },
        }),
        audioTrack(2, voice, frames),
      ],
    },
  ],
  activeSequenceId: id(10),
});

// Call once at the top of each test file.
export function useDuckingFixtures() {
  beforeAll(async () => {
    const tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    dir = mkdtempSync(join(tmpdir(), "ummea-ducking-"));
    const make = (graph: string, file: string) =>
      runFfmpeg(tools.ffmpeg, ["-f", "lavfi", "-i", graph, "-ac", "2", "-y", join(dir, file)], {
        label: `fixture ${file}`,
      });
    // Steady pink-noise music; a 300 Hz voice at -28 dBFS RMS, 1 s on every 3 s from t=1.
    await Promise.all([
      make("anoisesrc=color=pink:amplitude=0.1:sample_rate=48000:duration=4:seed=1", "music.wav"),
      make(
        "sine=frequency=300:sample_rate=48000:duration=4,volume='if(between(mod(t,3),1,2),0.4504,0)':eval=frame",
        "voice.wav",
      ),
      make("anullsrc=sample_rate=48000:channel_layout=stereo,atrim=duration=4", "silence.wav"),
    ]);
  }, 300_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
}
