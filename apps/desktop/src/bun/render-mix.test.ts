// The mix measured in real FFmpeg output: volume curves, left and right, tone, room, and saved projects.
// Levels are read before the loudness step, which would move them all.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  applyCommands,
  compileRenderPlan,
  DEFAULT_BUILD,
  projectSchema,
  sampleKeyframes,
  type MediaInfo,
  type Project,
} from "@ummea/core";
import { probeMedia, runFfmpeg } from "./ffmpeg";
import savedMix from "./fixtures/saved-mix.json";
import { render } from "./render";
import { resolveTools, type Tools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
const SR = 48_000;
const STEADY_DB = 0.5;
const MOVING_DB = 1;
const WINDOW_S = 0.05;
let tools: Tools;
let dir: string;
const file = (name: string) => join(dir, name);
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

// Tests build items loosely.
type Loose = any;
const VIDEO = { numerator: 30_000, denominator: 1001 };
const fps = VIDEO.numerator / VIDEO.denominator;
const t = (value: number) => ({
  value,
  rateNumerator: VIDEO.numerator,
  rateDenominator: VIDEO.denominator,
});
const ASSETS = { mono: 1, left: 2, clip: 3, long: 4, noise: 5 } as const;
const FILES = {
  mono: "mono.wav",
  left: "left.wav",
  clip: "clip.mp4",
  long: "long.wav",
  noise: "noise.wav",
} as const;
const sound = (n: number, asset: keyof typeof ASSETS, from: number, to: number, x: Loose = {}) => ({
  id: id(n),
  kind: "audio",
  range: { in: t(from), out: t(to) },
  source: { kind: "asset", assetId: id(ASSETS[asset]) },
  sourceIn: t(0),
  gainMilliDecibels: 0,
  ...x,
});
const clip = (n: number, from: number, to: number, x: Loose = {}) => ({
  ...sound(n, "clip", from, to, x),
  kind: "video",
  transform: {
    positionXPermille: 0,
    positionYPermille: 0,
    scaleXPermille: 1000,
    scaleYPermille: 1000,
    rotationMilliDegrees: 0,
    opacityPermille: 1000,
  },
});
const audioTrack = (n: number, items: Loose[], x: Loose = {}) => ({
  id: id(n),
  kind: "audio",
  items,
  ...x,
});
const project = (tracks: Loose[]): Project =>
  projectSchema.parse({
    id: id(99),
    name: "Mix",
    assets: Object.entries(ASSETS).map(([name, n]) => ({
      id: id(n),
      name,
      path: file(FILES[name as keyof typeof FILES]),
      media: name === "clip" ? "video" : "audio",
    })),
    sequences: [
      {
        id: id(10),
        name: "S",
        rate: VIDEO,
        width: 160,
        height: 90,
        audioSampleRate: SR,
        tracks,
      },
    ],
    activeSequenceId: id(10),
  });

let media: Map<string, MediaInfo>;
const decode = async (args: string[], name: string) => {
  const out = file(`${name}-${crypto.randomUUID()}.f32`);
  await runFfmpeg(tools.ffmpeg, [...args, "-f", "f32le", "-y", out], { label: name });
  const bytes = readFileSync(out);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
};
const planOf = (p: Project, stretched?: Map<string, string>) =>
  compileRenderPlan({
    project: p,
    sequenceId: id(10),
    media,
    quality: "draft",
    encoder: "libx264",
    outPath: file("o.mp4"),
    ...(stretched ? { stretched } : {}),
  });
// Interleaved stereo of the whole mix, without the loudness step. A first sound that starts late only has
// a late timestamp, which raw samples lose, so the gap is filled.
const mixOf = (p: Project, stretched?: Map<string, string>) => {
  const args = planOf(p, stretched).measureArgs()!;
  const at = args.indexOf("-filter_complex") + 1;
  args[at] = args[at]!.replace(/loudnorm=[^,]*/, "aresample=async=1:first_pts=0");
  return decode(args.slice(0, args.indexOf("-f")), "mix");
};
const levelDb = (mix: Float32Array, atS: number, channel: 0 | 1, windowS = WINDOW_S) => {
  let sum = 0;
  const from = Math.round((atS - windowS / 2) * SR);
  const count = Math.round(windowS * SR);
  for (let i = from; i < from + count; i++) sum += mix[i * 2 + channel]! ** 2;
  return 10 * Math.log10(Math.max(1e-20, sum / count));
};
const seconds = (frame: number) => frame / fps;
const key = (property: string, frame: number, value: number, easing = "linear") => ({
  property,
  frame,
  value,
  easing,
});
const gain = (frame: number, value: number, easing?: string) =>
  key("gainMilliDecibels", frame, value, easing);
const pan = (frame: number, value: number) => key("panPermille", frame, value);

beforeAll(async () => {
  tools = await resolveTools(DEFAULT_BUILD, toolsDir);
  dir = mkdtempSync(join(tmpdir(), "ummea-mix-"));
  const make = (graph: string, name: string, extra: string[] = []) =>
    runFfmpeg(tools.ffmpeg, ["-f", "lavfi", "-i", graph, ...extra, "-y", file(name)], {
      label: `fixture ${name}`,
    });
  const noise = (seed: number, s: number) =>
    `anoisesrc=color=pink:amplitude=0.2:sample_rate=48000:duration=${s}:seed=${seed}`;
  await Promise.all([
    make("sine=frequency=1000:sample_rate=48000:duration=8", FILES.mono, ["-ac", "1"]),
    // Sound on the left side only.
    make("aevalsrc='0.125*sin(2*PI*1000*t)|0':s=48000:d=8", FILES.left),
    make("testsrc2=size=160x90:rate=30000/1001:duration=8", FILES.clip, [
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=1000:sample_rate=48000:duration=8",
      "-ac",
      "2",
      "-c:a",
      "pcm_s16le",
      "-f",
      "mov",
    ]),
    make("sine=frequency=1000:sample_rate=48000:duration=35", FILES.long, ["-ac", "2"]),
    make(noise(3, 8), FILES.noise, ["-ac", "2"]),
    make(noise(1, 6), "song.wav", ["-ac", "2"]),
    make(noise(2, 6), "voice.wav", ["-ac", "1"]),
  ]);
  const infos = await Promise.all(
    Object.entries(ASSETS).map(
      async ([name, n]) =>
        [id(n), await probeMedia(tools.ffprobe, file(FILES[name as keyof typeof FILES]))] as const,
    ),
  );
  media = new Map(infos);
}, 300_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a saved project's mix is sample for sample what it was before sound settings existed", async () => {
  const plan = compileRenderPlan({
    project: projectSchema.parse(savedMix.project),
    sequenceId: id(10),
    media: new Map(Object.entries(savedMix.media)) as Map<string, MediaInfo>,
    quality: "draft",
    encoder: "libx264",
    outPath: file("o.mp4"),
  });
  const args = plan.measureArgs()!;
  const at = args.indexOf("-filter_complex");
  const real = (inputs: string[]) =>
    inputs.map((a) => (a.startsWith("/mix/") ? file(a.slice("/mix/".length)) : a));
  // FFmpeg's sidechaincompress drops a varying last moment of music that ends with it, old filter text
  // included, so both get the same spare silence there.
  const ending = "volume=-2.000dB[t1]";
  expect(savedMix.filter).toContain(ending);
  const play = (inputs: string[], filter: string) => {
    const steady = filter.replace(ending, "volume=-2.000dB,apad=pad_dur=1[t1]");
    return decode([...real(inputs), "-filter_complex", steady, "-map", "[amix]"], "saved");
  };
  const [before, now] = await Promise.all([
    play(savedMix.inputs, savedMix.filter),
    play(args.slice(0, at), args[at + 1]!),
  ]);
  expect(before.length).toBeGreaterThan(SR * 2 * 3.9);
  expect(before.some((v) => Math.abs(v) > 0.01)).toBe(true);
  expect(Buffer.compare(Buffer.from(now.buffer), Buffer.from(before.buffer))).toBe(0);
  expect(args[at + 1]).toBe(savedMix.filter);
}, 60_000);

describe("volume curve", () => {
  const swell = [gain(0, -18_000), gain(30, -18_000, "easeInOut"), gain(90, 0), gain(150, -12_000)];

  test.each([
    ["an audio item", () => audioTrack(21, [sound(31, "mono", 15, 180, { soundKeys: swell })])],
    [
      "a clip's own sound",
      () => ({ id: id(20), kind: "video", items: [clip(30, 15, 180, { soundKeys: swell })] }),
    ],
  ])(
    "is followed by %s, on top of its own gain",
    async (_, track) => {
      const made = track() as Loose;
      const flat = structuredClone(made);
      delete flat.items[0].soundKeys;
      made.items[0].gainMilliDecibels = -2000;
      const [mix, plain] = await Promise.all([mixOf(project([made])), mixOf(project([flat]))]);
      for (let f = 20; f < 176; f += 4) {
        const asked = sampleKeyframes(swell, "gainMilliDecibels", f - 15)! / 1000 - 2;
        const got = levelDb(mix, seconds(f), 0) - levelDb(plain, seconds(f), 0);
        const steady = f < 42 || f > 168;
        expect(Math.abs(got - asked)).toBeLessThan(steady ? STEADY_DB : MOVING_DB);
      }
    },
    60_000,
  );

  test("works with a fade: the two add up", async () => {
    const fades = { inFrames: 0, outFrames: 60 };
    const faded = (x: Loose) =>
      mixOf(project([audioTrack(21, [sound(31, "mono", 0, 120, { fades, ...x })])]));
    const [both, fade] = await Promise.all([
      faded({ soundKeys: [gain(0, 0), gain(120, -12_000)] }),
      faded({}),
    ]);
    for (const f of [10, 50, 80, 105])
      expect(
        Math.abs(levelDb(both, seconds(f), 0) - levelDb(fade, seconds(f), 0) + (12 * f) / 120),
      ).toBeLessThan(STEADY_DB);
  }, 60_000);

  test("a sudden step lands on its frame without a spike, through a transition and a stretch", async () => {
    const step = [gain(0, -24_000, "steps(1)"), gain(60, 0)];
    const clips = {
      id: id(20),
      kind: "video",
      items: [clip(30, 0, 60), clip(32, 60, 180, { sourceIn: t(30), soundKeys: step })],
      transitions: [
        { id: id(40), kind: "dissolve", fromItemId: id(30), toItemId: id(32), durationFrames: 20 },
      ],
    };
    const stretched = audioTrack(21, [
      sound(33, "mono", 60, 180, { timeRatio: 1.5, soundKeys: step }),
    ]);
    const ready = new Map([[id(33), file(FILES.mono)]]);
    for (const mix of await Promise.all([
      mixOf(project([clips])),
      mixOf(project([stretched]), ready),
    ])) {
      const at = seconds(120);
      const full = levelDb(mix, at + 0.5, 0);
      expect(Math.abs(levelDb(mix, at - 0.03, 0) - (full - 24))).toBeLessThan(STEADY_DB);
      expect(Math.abs(levelDb(mix, at + 0.03, 0) - full)).toBeLessThan(STEADY_DB);
      const peak = (from: number, to: number) => {
        let top = 0;
        for (let i = Math.round(from * SR); i < to * SR; i++)
          top = Math.max(top, Math.abs(mix[i * 2]!));
        return top;
      };
      expect(peak(at - 0.01, at + 0.05)).toBeLessThan(peak(at + 0.4, at + 0.6) * 1.01);
    }
  }, 60_000);

  test("music ducks to the voice as heard, curve included", async () => {
    const ducking = {
      sidechainTrackIds: [id(22)],
      depthMilliDecibels: -12_000,
      attackMs: 20,
      releaseMs: 100,
    };
    // The voice is kept out of the sum by turning its own track's music share off on the right side.
    const voice = sound(33, "left", 0, 180, {
      gainMilliDecibels: 6000,
      soundKeys: [gain(0, 0, "steps(1)"), gain(90, -60_000)],
    });
    const music = sound(32, "noise", 0, 180);
    const mixed = (x: Loose) =>
      mixOf(project([audioTrack(21, [music], x), audioTrack(22, [voice])]));
    const [ducked, plain] = await Promise.all([mixed({ ducking }), mixed({})]);
    const dip = (s: number) => levelDb(ducked, s, 1, 0.5) - levelDb(plain, s, 1, 0.5);
    expect(dip(1.5)).toBeLessThan(-4);
    expect(Math.abs(dip(5))).toBeLessThan(STEADY_DB);
  }, 60_000);

  test("1,000 points export, and the file follows them", async () => {
    const frames = 1000;
    let seed = 5;
    const points = Array.from({ length: 1000 }, (_, i) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      const easing = ["linear", "easeInOut", "easeOut"][i % 3]!;
      return gain(i, -Math.round((seed / 2_147_483_648) * 9000), easing);
    });
    const item = sound(31, "long", 0, frames, { soundKeys: points, gainMilliDecibels: -3000 });
    const out = file("long-curve.mp4");
    // Four times the frame rate: as many points in a quarter of the sound.
    const quick = JSON.parse(JSON.stringify(project([audioTrack(21, [item])])), (name, value) =>
      /^(rateN|n)umerator$/.test(name) ? value * 4 : value,
    );
    await render(projectSchema.parse(quick), id(10), {
      quality: "export",
      outPath: out,
      toolsDir,
      log: () => {},
    });
    const mix = await decode(["-i", out, "-map", "0:a:0"], "long");
    // Loudness moves the whole file by one gain, so compare against the average difference.
    const differences: number[] = [];
    for (let f = 20; f < frames - 20; f += 7) {
      let power = 0;
      for (let i = -10; i <= 10; i++) {
        const db = sampleKeyframes(points, "gainMilliDecibels", f + (i / 20) * WINDOW_S * fps * 4)!;
        power += 10 ** (db / 10_000) / 21;
      }
      differences.push(levelDb(mix, seconds(f / 4), 0) - 10 * Math.log10(power));
    }
    const mean = differences.reduce((a, b) => a + b, 0) / differences.length;
    expect(Math.max(...differences.map((d) => Math.abs(d - mean)))).toBeLessThan(MOVING_DB);
  }, 120_000);
});

describe("left and right", () => {
  const sides = async (asset: "mono" | "left", x: Loose) => {
    const mix = await mixOf(project([audioTrack(21, [sound(31, asset, 0, 180, x)])]));
    return (s: number) => [levelDb(mix, s, 0), levelDb(mix, s, 1)] as const;
  };

  test("a one-channel file keeps its power wherever it is placed", async () => {
    const [centre, moving, fixed] = await Promise.all([
      sides("mono", {}),
      sides("mono", { soundKeys: [pan(0, -1000), pan(30, -1000), pan(150, 1000)] }),
      sides("mono", { panPermille: 500 }),
    ]);
    const [flat] = centre(1);
    const power = ([l, r]: readonly [number, number]) =>
      10 * Math.log10(10 ** (l / 10) + 10 ** (r / 10));
    for (const s of [0.5, 2, 3, 4, 5.5])
      expect(Math.abs(power(moving(s)) - power(centre(s)))).toBeLessThan(STEADY_DB);
    expect(Math.abs(moving(0.5)[0] - flat - 3.01)).toBeLessThan(STEADY_DB);
    expect(moving(0.5)[1]).toBeLessThan(-80);
    expect(moving(5.5)[0]).toBeLessThan(-80);
    const half = seconds(90);
    expect(Math.abs(moving(half)[0] - moving(half)[1])).toBeLessThan(STEADY_DB);
    // Half right: 22.5 degrees from the right side.
    const [l, r] = fixed(2);
    expect(Math.abs(r - l - 20 * Math.log10(Math.tan((3 * Math.PI) / 8)))).toBeLessThan(STEADY_DB);
  }, 60_000);

  test("a stereo file's far side is folded in, not lost", async () => {
    const [centre, keyed, fixed] = await Promise.all([
      sides("left", {}),
      sides("left", { soundKeys: [pan(0, 1000)] }),
      sides("left", { panPermille: 1000 }),
    ]);
    const [flat] = centre(2);
    for (const placed of [keyed, fixed]) {
      expect(placed(2)[0]).toBeLessThan(-80);
      expect(Math.abs(placed(2)[1] - flat)).toBeLessThan(STEADY_DB);
    }
  }, 60_000);
});

describe("tone and room", () => {
  test("tone turns down what it is asked to", async () => {
    const at = async (tone?: Loose) => {
      const item = sound(31, "mono", 0, 90, tone ? { tone } : {});
      return levelDb(await mixOf(project([audioTrack(21, [item])])), 1.5, 0);
    };
    const [flat, low, high, bass] = await Promise.all([
      at(),
      at({ highCutHz: 250 }),
      at({ lowCutHz: 4000 }),
      at({ bassMilliDecibels: 6000, trebleMilliDecibels: -6000 }),
    ]);
    // 1 kHz through a 12 dB-an-octave cut two octaves away.
    for (const cut of [low, high]) expect(Math.abs(cut - flat + 24)).toBeLessThan(2);
    expect(Math.abs(bass - flat)).toBeLessThan(1);
  }, 60_000);

  test("a room rings on after the sound, the same every run, and longer when larger", async () => {
    const short = (x: Loose) =>
      mixOf(
        project([
          audioTrack(21, [sound(31, "noise", 0, 30, x)]),
          audioTrack(22, [sound(32, "noise", 0, 150, { gainMilliDecibels: -96_000 })]),
        ]),
      );
    const room = (size: string) => ({ room: { size, amountPermille: 500 } });
    const [dry, small, large, again] = await Promise.all([
      short({}),
      short(room("small")),
      short(room("large")),
      short(room("large")),
    ]);
    expect(Buffer.compare(Buffer.from(large.buffer), Buffer.from(again.buffer))).toBe(0);
    expect(levelDb(dry, 1.15, 0)).toBeLessThan(-90);
    expect(levelDb(small, 1.1, 0)).toBeGreaterThan(-60);
    expect(levelDb(small, 1.8, 0)).toBeLessThan(-90);
    expect(levelDb(large, 1.8, 0)).toBeGreaterThan(levelDb(small, 1.1, 0) - 20);
    // Half a room adds about 1 dB to the sound itself.
    expect(levelDb(large, 0.8, 0, 0.3) - levelDb(dry, 0.8, 0, 0.3)).toBeLessThan(2);
  }, 60_000);

  test("a cut doesn't change a curved, placed, roomy sound", async () => {
    const x = {
      soundKeys: [gain(0, -12_000, "easeInOut"), gain(90, 0), pan(0, -1000), pan(90, 800)],
      room: { size: "medium", amountPermille: 400 },
    };
    const whole = project([audioTrack(21, [sound(31, "noise", 0, 90, x)])]);
    const split = applyCommands(whole, [
      { type: "splitItem", sequenceId: id(10), itemId: id(31), frame: 40 },
    ]).project;
    const [a, b] = await Promise.all([mixOf(whole), mixOf(split)]);
    for (const s of [0.5, 1.2, seconds(40), 1.5, 2.5])
      for (const side of [0, 1] as const)
        expect(Math.abs(levelDb(a, s, side) - levelDb(b, s, side))).toBeLessThan(STEADY_DB);
  }, 60_000);

  test("crossfaded items keep their length in a room", async () => {
    const room = { size: "large", amountPermille: 500 };
    const tracks = (x: Loose) => [
      audioTrack(
        21,
        [sound(31, "mono", 0, 60, x), sound(32, "mono", 60, 120, { sourceIn: t(60), ...x })],
        {
          transitions: [
            {
              id: id(40),
              kind: "fade",
              fromItemId: id(31),
              toItemId: id(32),
              durationFrames: 10,
            },
          ],
        },
      ),
    ];
    const [wet, dry] = await Promise.all([
      mixOf(project(tracks({ room }))),
      mixOf(project(tracks({}))),
    ]);
    expect(wet.length).toBe(dry.length);
    expect(Math.abs(levelDb(wet, 3.9, 0) - levelDb(dry, 3.9, 0))).toBeLessThan(3);
  }, 60_000);
});
