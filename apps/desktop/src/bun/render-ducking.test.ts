// Calibrated ducking end to end: a quiet voice still dips the music by the asked depth.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, type Project, type Track } from "@ummea/core";
import * as ffmpeg from "./ffmpeg";
import { runFfmpeg } from "./ffmpeg";
import { render } from "./render";
import { resolveTools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let dir: string;
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const MUSIC = id(1);
const VOICE = id(2);
const SILENCE = id(3);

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
const project = (depthDb: number, voice = VOICE, frames = 90): Project => ({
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

test("a quiet voice dips the music by the asked depth, within 2 dB, with no note", async () => {
  // Side by side: the two renders are independent and this file is a long pole under --parallel.
  const runs = await Promise.all(
    [6, 14].map(async (depth) => {
      const lines: string[] = [];
      const result = await render(project(depth), id(10), {
        quality: "draft",
        outPath: join(dir, `duck${depth}.mp4`),
        toolsDir,
        log: (l) => lines.push(l),
      });
      return { depth, lines, result };
    }),
  );
  for (const { depth, lines, result } of runs) {
    const line = lines.find((l) => l.startsWith("ducking "))!;
    const [, dip, asked, passes] = line.match(/dip (-?[\d.]+) dB \(asked (\d+)\).*, (\d) pass/)!;
    expect(Number(asked)).toBe(depth);
    expect(Math.abs(Number(dip) - depth)).toBeLessThanOrEqual(2);
    // -28 dBFS speech sits well under the -18 dBFS reference, so one pass is never enough.
    expect(Number(passes)).toBeGreaterThan(1);
    expect(result.notes).toEqual([]);
  }
}, 60_000);

test("no speech over the music is a note, not an error", async () => {
  const result = await render(project(14, SILENCE, 60), id(10), {
    quality: "draft",
    outPath: join(dir, "silent.mp4"),
    toolsDir,
    log: () => {},
  });
  expect(result.notes).toEqual(["Ducking not measured: no speech over music."]);
}, 60_000);

test("an unreadable ducking tap is a note, not an error", async () => {
  const real = ffmpeg.runFfmpeg;
  // Each measure pass deletes its tap file once written, so reading it fails.
  const spy = spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (exe, args, options) => {
    await real(exe, args, options);
    if (options.label?.startsWith("loudness measure"))
      for (const arg of args) if (arg.endsWith(".f32")) rmSync(arg, { force: true });
  });
  try {
    const result = await render(project(14, VOICE, 60), id(10), {
      quality: "draft",
      outPath: join(dir, "untapped.mp4"),
      toolsDir,
      log: () => {},
    });
    expect(result.notes).toEqual(["Ducking not calibrated: the level tap could not be read."]);
  } finally {
    spy.mockRestore();
  }
}, 60_000);
