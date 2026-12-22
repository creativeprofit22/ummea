import { describe, expect, test } from "bun:test";
import {
  type AudioSource,
  compileAudio,
  isSilentLoudnorm,
  type LoudnessMeasured,
} from "./render-audio";
import type { Sequence } from "./timeline";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const range = (a: number, b: number) => ({ in: t(a), out: t(b) });
const MUSIC = id(20);
const VOICE = id(21);
const SFX = id(22);
const loudness = { integratedLufs: -16, truePeakDbtp: -1 };
const opts = { base: 1, json: false, loudness, dur: "4.000000" };

// oxlint-disable-next-line typescript/no-explicit-any -- tests build tracks loosely
type Loose = any;
const sequence = (tracks: Loose[]): Sequence =>
  ({
    id: id(10),
    name: "Main",
    rate: { numerator: 30, denominator: 1 },
    width: 1920,
    height: 1080,
    audioSampleRate: 48_000,
    tracks,
  }) as Sequence;
const track = (trackId: string, extra: Loose = {}) => ({
  id: trackId,
  kind: "audio",
  items: [],
  ...extra,
});
const duck = (keys: string[], depthMilliDecibels = -9_000) => ({
  ducking: { sidechainTrackIds: keys, depthMilliDecibels, attackMs: 20, releaseMs: 250 },
});
const src = (path: string, a: number, b: number, extra: Partial<AudioSource> = {}) => ({
  path,
  sourceInUs: 0,
  range: range(a, b),
  gain: 0,
  ...extra,
});
const parts = (filter: string) => filter.split(";");

describe("compileAudio", () => {
  test("is null without sources and places a lone source with fades and delay", () => {
    expect(compileAudio([], sequence([track(MUSIC)]), opts)).toBeNull();
    const out = compileAudio(
      [
        {
          trackId: MUSIC,
          source: src("song.wav", 30, 90, { gain: -3_000, fades: { inFrames: 15, outFrames: 30 } }),
        },
      ],
      sequence([track(MUSIC)]),
      opts,
    )!;
    expect(out.inputs).toEqual([["-vn", "-ss", "0.000000", "-t", "2.000000", "-i", "song.wav"]]);
    expect(parts(out.filter)).toEqual([
      "[1:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=2.000000,asetpts=PTS-STARTPTS,volume=-3.000dB,afade=t=in:st=0.000000:d=0.500000:curve=tri,afade=t=out:st=1.000000:d=1.000000:curve=tri,adelay=delays=48000S:all=1[a1]",
      "[a1]anull[t0]",
      "[t0]apad=whole_dur=4.000000,atrim=duration=4.000000,loudnorm=I=-16.0:TP=-1.0:LRA=11.0,aresample=48000[amix]",
    ]);
    expect(out.ducks).toEqual([]);
  });

  test("adds voice cleanup only to sources that ask for it", () => {
    const out = compileAudio(
      [
        { trackId: VOICE, source: src("voice.wav", 0, 30, { cleanup: true }) },
        { trackId: MUSIC, source: src("song.wav", 0, 30) },
      ],
      sequence([track(VOICE), track(MUSIC)]),
      opts,
    )!;
    const [voice, music] = parts(out.filter);
    expect(voice).toContain("channel_layouts=stereo,highpass=f=80,afftdn=nr=12:nf=-40,atrim");
    expect(music).not.toContain("afftdn");
  });

  test("folds a crossfade chain into one placed label over both handles", () => {
    const out = compileAudio(
      [
        {
          trackId: MUSIC,
          source: src("a.wav", 30, 60, {
            id: "a",
            handles: { head: 0, tail: 6 },
            crossfadeNext: "b",
            fades: { inFrames: 3, outFrames: 0 },
          }),
        },
        {
          trackId: MUSIC,
          source: src("b.wav", 60, 90, { id: "b", handles: { head: 9, tail: 0 } }),
        },
      ],
      sequence([track(MUSIC)]),
      opts,
    )!;
    // Each input reads its range plus its handle: 36 and 39 frames.
    expect(out.inputs.map((i) => i[4])).toEqual(["1.200000", "1.300000"]);
    expect(parts(out.filter)).toEqual([
      "[1:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=1.200000,asetpts=PTS-STARTPTS,afade=t=in:st=0.000000:d=0.100000:curve=tri[p1]",
      "[2:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=1.300000,asetpts=PTS-STARTPTS[p2]",
      "[p1][p2]acrossfade=d=0.500000:c1=qsin:c2=qsin,adelay=delays=48000S:all=1[a1]",
      "[a1]anull[t0]",
      "[t0]apad=whole_dur=4.000000,atrim=duration=4.000000,loudnorm=I=-16.0:TP=-1.0:LRA=11.0,aresample=48000[amix]",
    ]);
  });

  test("starts a fade-in after the head handle", () => {
    const out = compileAudio(
      [
        { trackId: MUSIC, source: src("a.wav", 0, 30, { id: "a", crossfadeNext: "b" }) },
        {
          trackId: MUSIC,
          source: src("b.wav", 30, 60, {
            id: "b",
            handles: { head: 6, tail: 0 },
            fades: { inFrames: 0, outFrames: 6 },
          }),
        },
      ],
      sequence([track(MUSIC)]),
      opts,
    )!;
    // b starts 6 frames early, so its out fade sits at 30 of its 36 frames.
    expect(parts(out.filter)[1]).toContain("afade=t=out:st=1.000000:d=0.200000:curve=tri[p2]");
    // A chain starting at frame 0 needs no delay.
    expect(parts(out.filter)[2]).toBe("[p1][p2]acrossfade=d=0.200000:c1=qsin:c2=qsin[a1]");
  });

  test("ducks music under the voice bus with the key gain and reports each duck", () => {
    const out = compileAudio(
      [
        { trackId: VOICE, source: src("voice.wav", 0, 30) },
        { trackId: MUSIC, source: src("song.wav", 0, 30) },
      ],
      sequence([track(VOICE), track(MUSIC, { gainMilliDecibels: -2_000, ...duck([VOICE]) })]),
      { ...opts, keyGainsDb: [4] },
    )!;
    // Threshold: -18 dBFS speech minus 9 dB / (1 - 1/8) = -28.29 dBFS.
    expect(parts(out.filter).slice(2)).toEqual([
      "[a1]anull[t0]",
      "[a2]volume=-2.000dB[t1]",
      "[t0]asplit=2[t0s0][t0s1]",
      "[t0s0]volume=4.0dB,apad=whole_dur=4.000000[k0]",
      "[t1][k0]sidechaincompress=threshold=0.038522:ratio=8:attack=20:release=250[d0]",
      "[t0s1][d0]amix=inputs=2:duration=longest:normalize=0,apad=whole_dur=4.000000,atrim=duration=4.000000,loudnorm=I=-16.0:TP=-1.0:LRA=11.0,aresample=48000[amix]",
    ]);
    expect(out.ducks).toEqual([{ trackId: MUSIC, askedDb: 9 }]);
  });

  test("skips ducks with zero depth or no audible key", () => {
    const sources = [{ trackId: MUSIC, source: src("song.wav", 0, 30) }];
    for (const ducking of [duck([VOICE]), duck([MUSIC], 0)]) {
      const out = compileAudio(sources, sequence([track(VOICE), track(MUSIC, ducking)]), opts)!;
      expect(out.ducks).toEqual([]);
      expect(out.filter).not.toContain("sidechaincompress");
    }
  });

  test("a tap exposes music before and after ducking and the key, per duck", () => {
    const out = compileAudio(
      [
        { trackId: VOICE, source: src("voice.wav", 0, 30) },
        { trackId: MUSIC, source: src("song.wav", 0, 30) },
        { trackId: SFX, source: src("hits.wav", 0, 30) },
      ],
      sequence([track(VOICE), track(MUSIC, duck([VOICE])), track(SFX, duck([VOICE], -6_000))]),
      { ...opts, tap: true },
    )!;
    const filter = parts(out.filter);
    expect(filter).toContain("[t0]asplit=3[t0s0][t0s1][t0s2]");
    expect(filter).toContain("[t0s0]apad=whole_dur=4.000000,asplit=2[kt0][kg0]");
    expect(filter).toContain("[kg0]anull[k0]");
    expect(filter).toContain("[t1]asplit=2[mp0][mc0]");
    expect(filter.some((p) => p.startsWith("[mc0][k0]sidechaincompress="))).toBe(true);
    expect(filter.find((p) => p.startsWith("[mc0]"))).toEndWith(",asplit=2[d0][dt0]");
    expect(filter).toContain(
      "[mp0]aformat=sample_fmts=flt:sample_rates=8000:channel_layouts=mono,apad=whole_dur=4.000000[tm0]",
    );
    expect(filter).toContain(
      "[tm0][td0][tk0][tm1][td1][tk1]amerge=inputs=6,asetnsamples=n=400:p=1[tap]",
    );
    expect(out.ducks).toEqual([
      { trackId: MUSIC, askedDb: 9 },
      { trackId: SFX, askedDb: 6 },
    ]);
  });
});

describe("loudnorm in the mix", () => {
  const measured = (inputI: string, inputTp: string, inputLra: string): LoudnessMeasured => ({
    inputI,
    inputTp,
    inputLra,
    inputThresh: "-30.00",
    targetOffset: "0.20",
  });
  const master = (extra: Partial<typeof opts> & { measured?: LoudnessMeasured }) =>
    parts(
      compileAudio([{ trackId: MUSIC, source: src("song.wav", 0, 30) }], sequence([track(MUSIC)]), {
        ...opts,
        ...extra,
      })!.filter,
    ).at(-1)!;

  test("measures with JSON output on pass 1", () => {
    expect(master({ json: true })).toContain(
      "loudnorm=I=-16.0:TP=-1.0:LRA=11.0:print_format=json,",
    );
  });

  test("runs linear loudnorm with the measured values when it can", () => {
    expect(master({ measured: measured("-20.00", "-8.00", "6.00") })).toContain(
      "loudnorm=I=-16.0:TP=-1.0:LRA=11.0:measured_I=-20.00:measured_TP=-8.00:measured_LRA=6.00:measured_thresh=-30.00:offset=0.20:linear=true,",
    );
  });

  test("applies the measured gain itself where linear mode would refuse", () => {
    expect(master({ measured: measured("-20.00", "-8.00", "0.00") })).toContain(
      ",volume=4.00dB,aresample",
    );
    expect(master({ measured: measured("-20.00", "-8.00", "14.00") })).toContain(
      ",volume=4.00dB,aresample",
    );
    // -3 + 4 = +1 dBTP is past the ceiling: gain, then a limiter 1 dB under -1 dBTP.
    expect(master({ measured: measured("-20.00", "-3.00", "6.00") })).toContain(
      ",volume=4.00dB,alimiter=limit=0.7943:level=0:latency=1,aresample",
    );
  });
});

test("a mix is silent only when loudness and true peak both say so", () => {
  const silent = (tp: string) => isSilentLoudnorm(`{"input_i":"-inf","input_tp":"${tp}"}`);
  expect(silent("-inf")).toBe(true);
  expect(silent("-96.00")).toBe(true);
  // An audible mix under 400 ms.
  expect(silent("-18.06")).toBe(false);
});
