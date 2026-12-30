import { describe, expect, test } from "bun:test";
import type { Encoder } from "./media";
import {
  ASPECT_PRESETS,
  RenderPlanError,
  compileRenderPlan,
  encoderArgs,
  loudnessPath,
  parseLoudnorm,
  renderSize,
  type Aspect,
  type Keyframe,
  type MediaInfo,
  type Project,
  type Track,
} from "./index";
import type { TimelineItem } from "./timeline";
import { punchInCommands } from "./punch-in";
import { filterPath } from "./render-format";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const range = (a: number, b: number) => ({ in: t(a), out: t(b) });
const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};
const CLIP = id(1);
const LOGO = id(2);
const SONG = id(3);
const VOICE = id(4);
const SEQ = id(10);

const video: MediaInfo = {
  durationUs: 10_000_000,
  video: {
    width: 1920,
    height: 1080,
    rate: { numerator: 30, denominator: 1 },
  },
  audio: [],
};
const audio: MediaInfo = {
  durationUs: 10_000_000,
  video: null,
  audio: [{ index: 0 }],
};
const media = new Map<string, MediaInfo>([
  [CLIP, video],
  [LOGO, { ...video, durationUs: null }],
  [SONG, audio],
  [VOICE, audio],
]);

const clip = (n: number, a: number, b: number): TimelineItem => ({
  id: id(n),
  kind: "video",
  range: range(a, b),
  source: { kind: "asset", assetId: CLIP },
  sourceIn: t(15),
  transform,
  gainMilliDecibels: 0,
});
const sound = (n: number, asset: string, a: number, b: number): TimelineItem => ({
  id: id(n),
  kind: "audio",
  range: range(a, b),
  source: { kind: "asset", assetId: asset },
  sourceIn: t(0),
  gainMilliDecibels: 0,
});
const graphic: TimelineItem = {
  id: id(40),
  kind: "graphics",
  range: range(0, 30),
  transform,
  layers: [
    {
      kind: "rect",
      box: { xPermille: 0, yPermille: 0, widthPermille: 500, heightPermille: 100 },
      color: "#ff0000",
    },
  ],
};

function project(tracks: Track[]): Project {
  return {
    id: id(99),
    name: "P",
    assets: [
      { id: CLIP, name: "clip", path: "C:/m/clip.mp4", media: "video" },
      { id: LOGO, name: "logo", path: "C:/m/logo.png", media: "image" },
      { id: SONG, name: "song", path: "C:/m/song.wav", media: "audio" },
      { id: VOICE, name: "voice", path: "C:/m/voice.wav", media: "audio" },
    ],
    sequences: [
      {
        id: SEQ,
        name: "S",
        rate: { numerator: 30, denominator: 1 },
        width: 1080,
        height: 1920,
        audioSampleRate: 48_000,
        tracks,
      },
    ],
    activeSequenceId: SEQ,
  };
}
const plan = (
  tracks: Track[],
  quality: "draft" | "export" = "draft",
  encoder: Encoder = "libx264",
) =>
  compileRenderPlan({
    project: project(tracks),
    sequenceId: SEQ,
    media,
    quality,
    encoder,
    outPath: "C:/o/out.mp4",
  });
const music = (extra: Partial<Extract<Track, { kind: "audio" }>> = {}): Track => ({
  id: id(21),
  kind: "audio",
  items: [sound(32, SONG, 0, 90)],
  ...extra,
});
const voice = (extra: Partial<Extract<Track, { kind: "audio" }>> = {}): Track => ({
  id: id(22),
  kind: "audio",
  items: [sound(33, VOICE, 30, 60)],
  ...extra,
});
const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof RenderPlanError) return error.code;
    throw error;
  }
  return null;
};

describe("render size", () => {
  test("draft short side is 540 and both sides stay even", () => {
    expect(renderSize(1080, 1920, "draft")).toEqual({ width: 540, height: 960 });
    expect(renderSize(1920, 1080, "draft")).toEqual({ width: 960, height: 540 });
    expect(renderSize(1000, 1234, "draft")).toEqual({ width: 540, height: 666 });
    expect(renderSize(720, 1258, "draft")).toEqual({ width: 540, height: 944 });
    expect(renderSize(320, 240, "draft")).toEqual({ width: 320, height: 240 });
    expect(renderSize(1080, 1920, "export")).toEqual({ width: 1080, height: 1920 });
  });
});

describe("video graph", () => {
  test("video, image and graphics golden at draft size", () => {
    const p = plan([
      {
        id: id(20),
        kind: "video",
        items: [
          clip(30, 0, 60),
          {
            id: id(31),
            kind: "image",
            range: range(30, 60),
            assetId: LOGO,
            transform: {
              ...transform,
              positionXPermille: 250,
              scaleXPermille: 500,
              scaleYPermille: 500,
              opacityPermille: 800,
            },
          },
        ],
      },
      { id: id(23), kind: "graphics", items: [graphic] },
    ]);
    expect(p.inputs).toEqual([
      ["-ss", "0.500000", "-t", "2.000000", "-i", "C:/m/clip.mp4"],
      ["-loop", "1", "-t", "1.000000", "-i", "C:/m/logo.png"],
      ["-f", "rawvideo", "-pix_fmt", "rgba", "-s", "540x960", "-r", "30/1", "-i", "pipe:0"],
    ]);
    expect(p.videoFilter.split(";")).toEqual(GOLDEN);
    expect(p.graphics).toMatchObject({ endFrame: 30 });
    expect(p.audio).toBeNull();
    expect(p.measureArgs()).toBeNull();
  });

  test("a draft uses NVENC when given it, and libx264 for any other encoder", () => {
    const encoded = (encoder: Encoder) => {
      const p = plan([{ id: id(20), kind: "video", items: [clip(30, 0, 60)] }], "draft", encoder);
      const args = p.args();
      const from = args.indexOf("-c:v");
      expect(p.videoFilter).toContain("format=yuv420p");
      expect(p.videoFilter).not.toContain("format=nv12");
      return args.slice(from + 1, from + 4).join(" ");
    };
    expect(encoded("libx264")).toBe("libx264 -preset ultrafast");
    expect(encoded("h264_nvenc")).toBe("h264_nvenc -preset p1");
    expect(encoded("h264_mf")).toBe("libx264 -preset ultrafast");
  });

  test("encoder threads and metadata stay fixed whatever threads is passed", () => {
    const p = plan([{ id: id(20), kind: "video", items: [clip(30, 0, 60)] }]);
    const encoderThreads = (args: string[]) => args[args.lastIndexOf("-threads") + 1];
    const two = p.args({ threads: 2 });
    const sixteen = p.args({ threads: 16 });
    expect(two[two.indexOf("-filter_complex_threads") + 1]).toBe("2");
    expect(sixteen[sixteen.indexOf("-filter_complex_threads") + 1]).toBe("16");
    expect(encoderThreads(two)).toBe(encoderThreads(sixteen));
    expect(encoderThreads(p.args())).toBe(encoderThreads(two));
    expect(two.join(" ")).toContain("-fflags +bitexact -map_metadata -1");
  });

  test("graphics input only when graphics or captions are visible", () => {
    const base: Track = { id: id(20), kind: "video", items: [clip(30, 0, 60)] };
    expect(plan([base]).graphics).toBeNull();
    expect(plan([base]).args().join(" ")).not.toContain("pipe:0");
    expect(
      plan([base, { id: id(23), kind: "graphics", hidden: true, items: [graphic] }]).graphics,
    ).toBeNull();
    const caption: Track = {
      id: id(24),
      kind: "caption",
      items: [{ id: id(41), kind: "caption", range: range(10, 50), text: "hi" }],
    };
    const p = plan([base, caption], "export");
    expect(p.graphics).toMatchObject({ endFrame: 50 });
    expect(p.inputs[1]).toContain("1080x1920");
  });

  test("hidden video tracks draw nothing", () => {
    const p = plan([{ id: id(20), kind: "video", hidden: true, items: [clip(30, 0, 60)] }]);
    expect(p.inputs).toEqual([]);
    expect(p.videoFilter).toStartWith(
      "color=c=black:s=540x960:r=30/1:d=2.000000[base];[base]scale=",
    );
  });
});

describe("audio mix", () => {
  test("per-track gain, item delay and loudnorm tail", () => {
    const p = plan([music({ gainMilliDecibels: -6_500 }), voice()]);
    expect(p.audio!.inputs[0]).toEqual([
      "-vn",
      "-ss",
      "0.000000",
      "-t",
      "3.000000",
      "-i",
      "C:/m/song.wav",
    ]);
    const parts = p.audio!.filter.split(";");
    expect(parts[0]).toBe(
      "[0:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=3.000000,asetpts=PTS-STARTPTS[a0]",
    );
    expect(parts[1]).toEndWith("asetpts=PTS-STARTPTS,adelay=delays=48000S:all=1[a1]");
    expect(parts[2]).toBe("[a0]volume=-6.500dB[t0]");
    expect(parts.at(-1)).toBe(
      "[t0][t1]amix=inputs=2:duration=longest:normalize=0,apad=whole_dur=3.000000,atrim=duration=3.000000,loudnorm=I=-16.0:TP=-1.0:LRA=11.0,aresample=48000[amix]",
    );
    expect(p.measureArgs()!.join(" ")).toContain(
      "LRA=11.0:print_format=json,aresample=48000[amix] -map [amix] -f null -",
    );
  });

  test("mute and solo", () => {
    expect(plan([music({ muted: true }), voice()]).audio!.inputs.map((i) => i.at(-1))).toEqual([
      "C:/m/voice.wav",
    ]);
    expect(plan([music(), voice({ solo: true })]).audio!.inputs.map((i) => i.at(-1))).toEqual([
      "C:/m/voice.wav",
    ]);
    expect(
      plan([
        music({ muted: true }),
        voice({ muted: true }),
        { id: id(20), kind: "video", items: [clip(30, 0, 60)] },
      ]).audio,
    ).toBeNull();
  });

  test("voice cleanup adds highpass and afftdn right after aformat, only where asked", () => {
    const track = voice();
    (track.items[0] as Extract<TimelineItem, { kind: "audio" }>).voiceCleanup = true;
    const parts = plan([music(), track]).audio!.filter.split(";");
    expect(parts[0]).not.toContain("afftdn");
    expect(parts[1]).toContain(
      "aformat=sample_fmts=fltp:channel_layouts=stereo,highpass=f=80,afftdn=nr=12:nf=-40,atrim=",
    );
  });

  test("fades become tri afades", () => {
    const track = music();
    (track.items[0] as Extract<TimelineItem, { kind: "audio" }>).fades = {
      inFrames: 15,
      outFrames: 30,
    };
    expect(plan([track]).audio!.filter).toContain(
      "afade=t=in:st=0.000000:d=0.500000:curve=tri,afade=t=out:st=2.000000:d=1.000000:curve=tri",
    );
  });

  test("ducking splits the key bus, pads the key and maps depth to a threshold", () => {
    const ducking = {
      sidechainTrackIds: [id(22)],
      depthMilliDecibels: -9_000,
      attackMs: 20,
      releaseMs: 250,
    };
    const parts = plan([music({ ducking }), voice()]).audio!.filter.split(";");
    expect(parts.slice(2)).toEqual([
      "[a0]anull[t0]",
      "[a1]anull[t1]",
      "[t1]asplit=2[t1s0][t1s1]",
      "[t1s0]apad=whole_dur=3.000000[k0]",
      `[t0][k0]sidechaincompress=threshold=0.038522:ratio=8:attack=20:release=250[d0]`,
      "[d0][t1s1]amix=inputs=2:duration=longest:normalize=0,apad=whole_dur=3.000000,atrim=duration=3.000000,loudnorm=I=-16.0:TP=-1.0:LRA=11.0,aresample=48000[amix]",
    ]);
    // A muted key track means no ducking, not an error.
    expect(plan([music({ ducking }), voice({ muted: true })]).audio!.filter).not.toContain(
      "sidechaincompress",
    );
  });

  const duckedPlan = () =>
    plan([
      music({
        ducking: {
          sidechainTrackIds: [id(22)],
          depthMilliDecibels: -9_000,
          attackMs: 20,
          releaseMs: 250,
        },
      }),
      voice(),
    ]);
  const graphOf = (args: string[]) => args[args.indexOf("-filter_complex") + 1]!;

  test("ducks are listed with the asked depth; a zero key gain leaves the graph alone", () => {
    const p = duckedPlan();
    expect(p.ducks).toEqual([{ trackId: id(21), askedDb: 9 }]);
    expect(p.args({ keyGainsDb: [0] })).toEqual(p.args());
    expect(p.measureArgs({ keyGainsDb: [0] })).toEqual(p.measureArgs());
  });

  test("a key gain goes on the sidechain key only", () => {
    const parts = graphOf(duckedPlan().args({ keyGainsDb: [9.44] })).split(";");
    expect(parts).toContain("[t1s0]volume=9.4dB,apad=whole_dur=3.000000[k0]");
    expect(parts.filter((x) => x.includes("volume=9.4dB"))).toHaveLength(1);
  });

  test("the tap streams music before and after ducking and the raw key", () => {
    const args = duckedPlan().measureArgs({ keyGainsDb: [6], tapPath: "C:/o/tap.f32" })!;
    const fmt = "aformat=sample_fmts=flt:sample_rates=8000:channel_layouts=mono";
    expect(graphOf(args).split(";").slice(5, -1)).toEqual([
      "[t1s0]apad=whole_dur=3.000000,asplit=2[kt0][kg0]",
      "[kg0]volume=6.0dB[k0]",
      "[t0]asplit=2[mp0][mc0]",
      "[mc0][k0]sidechaincompress=threshold=0.038522:ratio=8:attack=20:release=250,asplit=2[d0][dt0]",
      `[mp0]${fmt},apad=whole_dur=3.000000[tm0]`,
      `[dt0]${fmt},apad=whole_dur=3.000000[td0]`,
      `[kt0]${fmt},apad=whole_dur=3.000000[tk0]`,
      "[tm0][td0][tk0]amerge=inputs=3,asetnsamples=n=400:p=1[tap]",
    ]);
    expect(args.slice(-13).join(" ")).toBe(
      "-map [amix] -f null - -map [tap] -t 3.000000 -f f32le -y C:/o/tap.f32",
    );
    // Without ducks there is nothing to tap.
    expect(
      plan([music(), voice()]).measureArgs({ tapPath: "C:/o/tap.f32" })!.join(" "),
    ).not.toContain("[tap]");
  });

  test("threshold from depth, clamped to FFmpeg's range", () => {
    const threshold = (depthMilliDecibels: number) => {
      const ducking = {
        sidechainTrackIds: [id(22)],
        depthMilliDecibels,
        attackMs: 20,
        releaseMs: 250,
      };
      return /sidechaincompress=threshold=([\d.]+)/.exec(
        plan([music({ ducking }), voice()]).audio!.filter,
      )?.[1];
    };
    expect(threshold(-9_000)).toBe("0.038522");
    expect(threshold(-96_000)).toBe("0.000977");
    // Zero depth plans no compressor at all.
    expect(threshold(0)).toBeUndefined();
  });
});

describe("errors are loud", () => {
  test("each code", () => {
    expect(codeOf(() => plan([]))).toBe("empty_sequence");
    expect(
      codeOf(() =>
        plan([
          {
            id: id(20),
            kind: "video",
            items: [
              {
                ...clip(30, 0, 30),
                source: { kind: "sequence", sequenceId: id(11) },
              } as TimelineItem,
            ],
          },
        ]),
      ),
    ).toBe("nested_sequence_unsupported");
    const midi: TimelineItem = {
      id: id(50),
      kind: "midi",
      range: range(0, 30),
      ticksPerQuarter: 480,
      lengthTicks: 480,
      tempoMap: [{ tick: 0, microsecondsPerQuarter: 500_000 }],
      instrumentId: "piano",
      notes: [],
      gainMilliDecibels: 0,
    };
    expect(codeOf(() => plan([{ id: id(21), kind: "audio", items: [midi] }]))).toBe(
      "midi_needs_stem",
    );
    expect(
      codeOf(() => plan([{ id: id(21), kind: "audio", muted: true, items: [midi] }, voice()])),
    ).toBeNull();
    expect(
      codeOf(() => plan([{ id: id(21), kind: "audio", items: [sound(32, CLIP, 0, 30)] }])),
    ).toBe("missing_media");
    expect(
      codeOf(() =>
        compileRenderPlan({
          project: project([music()]),
          sequenceId: SEQ,
          media: new Map(),
          quality: "draft",
          encoder: "libx264",
          outPath: "C:/o.mp4",
        }),
      ),
    ).toBe("missing_media");
  });
});

describe("loudness pass 2", () => {
  const measured = (inputI: string, inputTp: string, inputLra: string) => ({
    inputI,
    inputTp,
    inputLra,
    inputThresh: "-30.00",
    targetOffset: "0.10",
  });
  const tail = (m: ReturnType<typeof measured>) => {
    const args = plan([music()]).args({ measured: m });
    const graph = args[args.indexOf("-filter_complex") + 1]!;
    return /atrim=duration=3\.000000,([^;]*),aresample=48000\[amix\]$/.exec(graph)![1];
  };
  const target = { integratedLufs: -16, truePeakDbtp: -1 };

  test("in range: loudnorm linear with the measurement", () => {
    const m = measured("-20.00", "-8.00", "6.00");
    expect(loudnessPath(m, target)).toBe("loudnorm_linear");
    expect(tail(m)).toBe(
      "loudnorm=I=-16.0:TP=-1.0:LRA=11.0:measured_I=-20.00:measured_TP=-8.00:measured_LRA=6.00:measured_thresh=-30.00:offset=0.10:linear=true",
    );
  });

  test("peaks past the ceiling: fixed gain plus limiter", () => {
    const m = measured("-30.00", "-3.00", "6.00");
    expect(loudnessPath(m, target)).toBe("true_peak_limited");
    expect(tail(m)).toBe("volume=14.00dB,alimiter=limit=0.7943:level=0:latency=1");
  });

  test("zero or wide loudness range: fixed gain only", () => {
    expect(loudnessPath(measured("-20.00", "-10.00", "0.00"), target)).toBe("zero_loudness_range");
    expect(tail(measured("-20.00", "-10.00", "0.00"))).toBe("volume=4.00dB");
    const wide = measured("-18.50", "-10.00", "14.20");
    expect(loudnessPath(wide, target)).toBe("loudness_range_above_target");
    expect(tail(wide)).toBe("volume=2.50dB");
  });
});

test("parseLoudnorm reads the last JSON block", () => {
  const stderr = `[Parsed_loudnorm_0 @ 0x1]\n{\n\t"input_i" : "-27.61",\n\t"input_tp" : "-4.47",\n\t"input_lra" : "18.06",\n\t"input_thresh" : "-39.20",\n\t"output_i" : "-16.58",\n\t"target_offset" : "0.58"\n}\n`;
  expect(parseLoudnorm(stderr)).toEqual({
    inputI: "-27.61",
    inputTp: "-4.47",
    inputLra: "18.06",
    inputThresh: "-39.20",
    targetOffset: "0.58",
  });
  expect(parseLoudnorm(stderr.replace('"-27.61"', '"-inf"'))).toBeNull();
  expect(parseLoudnorm("no json here")).toBeNull();
});

test("encoderArgs output is unchanged by the codec/colour split", () => {
  expect(encoderArgs("h264_mf")).toEqual([
    "-c:v",
    "h264_mf",
    "-hw_encoding",
    "1",
    "-profile:v",
    "100",
    "-b:v",
    "12007k",
    "-vf",
    "scale=out_color_matrix=bt709:out_range=tv,format=nv12,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709",
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-color_range",
    "tv",
  ]);
});

const GOLDEN = [
  "color=c=black:s=540x960:r=30/1:d=2.000000[base]",
  "[0:v:0]setpts=PTS-STARTPTS,scale=540:960:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=540:960:(ow-iw)/2:(oh-ih)/2:color=black@0,fps=30/1,tpad=stop_mode=clone:stop=3,setpts=PTS+round(0.000000/TB)[v0]",
  "[base][v0]overlay=x=0:y=0:format=auto:eof_action=pass:enable='between(t\\,-0.016666\\,1.983334)'[c0]",
  "[1:v:0]setpts=PTS-STARTPTS,scale=540:960:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=540:960:(ow-iw)/2:(oh-ih)/2:color=black@0,scale=w='max(1\\,round(iw*0.5))':h='max(1\\,round(ih*0.5))':flags=lanczos,colorchannelmixer=aa=0.8,fps=30/1,tpad=stop_mode=clone:stop=3,setpts=PTS+round(1.000000/TB)[v1]",
  "[c0][v1]overlay=x='(main_w-overlay_w)/2+main_w*0.25':y='(main_h-overlay_h)/2':format=auto:eof_action=pass:enable='between(t\\,0.983334\\,1.983334)'[c1]",
  "[c1][2:v:0]overlay=x=0:y=0:format=auto:eof_action=pass[g]",
  "[g]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709[vout]",
];

describe("keyed video and image items", () => {
  const keyed = (keyframes: Keyframe[]) => ({ ...clip(30, 0, 90), keyframes }) as TimelineItem;
  const videoTrack = (item: TimelineItem): Track => ({ id: id(20), kind: "video", items: [item] });
  const zoom = (frames: number[], easing = "easeInOut") =>
    frames.flatMap((frame, i) =>
      (["scaleXPermille", "scaleYPermille"] as const).map((property) => ({
        property,
        frame,
        value: i % 2 ? 1_200 : 1_000,
        easing,
      })),
    );

  test("an item without keys keeps the static graph", () => {
    const plain = plan([videoTrack(clip(30, 0, 90))]).videoFilter;
    expect(plan([videoTrack(keyed([]))]).videoFilter).toBe(plain);
    expect(plain).not.toContain("perspective");
  });

  // Expressions hold escaped \; so split only on bare ones.
  const chainsOf = (f: string) => f.split(/(?<!\\);/);

  test("a ramp then a hold: per-frame perspective on the ramp, a plain resize on the hold", () => {
    const keys = [
      { property: "scaleXPermille" as const, frame: 0, value: 1_000, easing: "linear" },
      { property: "scaleXPermille" as const, frame: 30, value: 2_000 },
    ];
    const p = plan([videoTrack(keyed(keys))]);
    expect(p.inputs).toHaveLength(2);
    expect(p.inputs[1]).toEqual(p.inputs[0]);
    const chains = chainsOf(p.videoFilter);
    expect(chains[1]).toBe(
      "[0:v:0]setpts=PTS-STARTPTS,fps=30/1,select='between(n\\,30\\,89)',scale=540:960:force_original_aspect_ratio=decrease:flags=lanczos,scale=w='max(1\\,round(iw*1080/540))':h='max(1\\,round(ih*960/960))':flags=lanczos,format=rgba,pad=1080:960:(ow-iw)/2:(oh-ih)/2:color=black@0,tpad=stop_mode=clone:stop=3,setpts=PTS+round(0.000000/TB)[v0]",
    );
    expect(chains[2]).toBe(
      "[base][v0]overlay=x=-270:y=0:format=auto:eof_action=pass:enable='between(t\\,0.983334\\,2.983334)'[c0b0]",
    );
    expect(chains[3]).toContain(
      "[1:v:0]setpts=PTS-STARTPTS,fps=30/1,select='between(n\\,0\\,29)',scale=540:960:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=540:960:(ow-iw)/2:(oh-ih)/2:color=black@0,pad=544:964:2:2:color=black@0,format=gbrap,perspective=",
    );
    expect(chains[3]).toContain(
      "x0='272-(0+(if(lt((in-1)\\,0)\\,1000\\,if(lt((in-1)\\,30)\\,1000+1000*(((in-1)-0)/30)\\,2000)))*0.272)'",
    );
    expect(chains[3]).toMatch(
      /:sense=destination:eval=frame:interpolation=linear,tpad=stop_mode=clone:stop=3,setpts=PTS\+round\(0\.000000\/TB\)\[v0k1\]$/,
    );
    expect(chains[4]).toBe(
      "[c0b0][v0k1]overlay=x=-2:y=-2:format=auto:eof_action=pass:enable='between(t\\,-0.016666\\,0.983334)'[c0]",
    );
    expect(plan([videoTrack(keyed(keys))], "export").videoFilter).toContain("interpolation=cubic");
  });

  test("an all-moving item keeps one chain: rotation through one register, no select", () => {
    const f = plan([
      videoTrack(keyed([{ property: "rotationMilliDegrees", frame: 0, value: 10_000 }])),
    ]).videoFilter;
    expect(f).toContain("fps=30/1,pad=544:964:2:2:color=black@0,format=gbrap,perspective=");
    expect(f).toContain("x0='st(9\\,(10000)*");
    expect(f).toContain("cos(ld(9))");
    expect(f).not.toContain("select=");
    expect(f).toContain("[base][v0]overlay=x=-2:y=-2:format=auto");
  });

  test("a split rotated item maps its frame inline, never through register 10", () => {
    const keys = [
      { property: "rotationMilliDegrees" as const, frame: 10, value: 0, easing: "linear" },
      { property: "rotationMilliDegrees" as const, frame: 12, value: 90_000 },
      { property: "positionXPermille" as const, frame: 10, value: 0, easing: "linear" },
      { property: "positionXPermille" as const, frame: 30, value: 100 },
    ];
    const f = plan([videoTrack(keyed(keys))]).videoFilter;
    expect(f).toContain("select=");
    expect(f).toContain("st(9\\,");
    expect(f).toContain("(in-1+11)");
    expect(f).not.toContain("st(10");
    expect(f).not.toContain("ld(10)");
  });

  test("punch-in pays eval=frame only on its ramp; no-zoom frames draw like an unkeyed item", () => {
    const item = clip(30, 0, 90);
    const sequence = project([videoTrack(item)]).sequences[0]!;
    const [command] = punchInCommands(sequence, id(20), [30, 60], { rampFrames: 6 });
    const keys = (command as { value: Keyframe[] }).value;
    const p = plan([videoTrack({ ...item, keyframes: keys } as TimelineItem)], "export");
    const chains = chainsOf(p.videoFilter);
    expect(p.inputs).toHaveLength(3);
    expect(chains[1]).toBe(
      "[0:v:0]setpts=PTS-STARTPTS,fps=30/1,select='between(n\\,0\\,30)+between(n\\,60\\,89)',scale=1080:1920:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black@0,tpad=stop_mode=clone:stop=3,setpts=PTS+round(0.000000/TB)[v0]",
    );
    expect(chains[3]).toContain("select='between(n\\,36\\,59)'");
    expect(chains[3]).toContain("pad=1188:2112:");
    expect(chains[4]).toContain("overlay=x=-54:y=-96:");
    expect(chains[5]).toContain("select='between(n\\,31\\,35)'");
    expect(chains[5]).toContain("x0='542-(0+(if(lt((in-1+31)\\,30)");
    expect(p.videoFilter.split("eval=frame").length - 1).toBe(1);
    expect(chains[5]).toContain(":eval=frame:interpolation=cubic,");
  });

  test("an unkeyed item's chain is unchanged next to a keyed item, and plans repeat exactly", () => {
    const zoomed = { ...keyed(zoom([0, 20])), id: id(31) } as TimelineItem;
    const tracks = [videoTrack(clip(30, 0, 90)), { ...videoTrack(zoomed), id: id(21) }];
    const plain = chainsOf(plan([videoTrack(clip(30, 0, 90))]).videoFilter);
    const both = plan(tracks).videoFilter;
    expect(chainsOf(both).slice(0, 3)).toEqual(plain.slice(0, 3));
    expect(plan(tracks, "export").videoFilter).toBe(plan(tracks, "export").videoFilter);
    expect(both).toBe(plan(tracks).videoFilter);
  });

  test("a 3-segment bezier zoom stays under 6 KB of video filter", () => {
    const f = plan([videoTrack(keyed(zoom([0, 20, 40, 60])))]).videoFilter;
    expect(f.split("while(").length - 1).toBe(8);
    expect(f.length).toBeLessThan(6_144);
  });
});

describe("a video clip's own sound", () => {
  const withSound = new Map(media).set(CLIP, { ...video, audio: [{ index: 0 }] });
  const planWithSound = (tracks: Track[]) =>
    compileRenderPlan({
      project: project(tracks),
      sequenceId: SEQ,
      media: withSound,
      quality: "draft",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
    });
  const clipTrack = (extra: Partial<Extract<Track, { kind: "video" }>> = {}): Track => ({
    id: id(20),
    kind: "video",
    items: [clip(30, 0, 60)],
    ...extra,
  });
  const sources = (p: ReturnType<typeof planWithSound>) =>
    p.audio?.inputs.map((i) => i.at(-1)) ?? [];

  test("voice cleanup on a clip cleans its own sound", () => {
    const item = { ...clip(30, 0, 60), voiceCleanup: true } as TimelineItem;
    expect(planWithSound([clipTrack({ items: [item] })]).audio!.filter).toContain(
      "highpass=f=80,afftdn=nr=12:nf=-40",
    );
    expect(planWithSound([clipTrack()]).audio!.filter).not.toContain("afftdn");
  });

  test("joins the mix from its source in point", () => {
    const p = planWithSound([clipTrack()]);
    expect(p.audio!.inputs[0]).toEqual([
      "-vn",
      "-ss",
      "0.500000",
      "-t",
      "2.000000",
      "-i",
      "C:/m/clip.mp4",
    ]);
    expect(p.inputs).toHaveLength(1);
  });

  test("a hidden track still plays sound but draws nothing", () => {
    const p = planWithSound([clipTrack({ hidden: true })]);
    expect(sources(p)).toEqual(["C:/m/clip.mp4"]);
    expect(p.inputs).toEqual([]);
  });

  test("a soloed audio track silences it", () => {
    expect(sources(planWithSound([clipTrack(), voice({ solo: true })]))).toEqual([
      "C:/m/voice.wav",
    ]);
  });

  test("a clip without audio adds nothing to the mix", () => {
    expect(plan([clipTrack()]).audio).toBeNull();
  });
});

test("a nested audio item is loud only when its track is audible", () => {
  const nested = {
    ...sound(32, SONG, 0, 30),
    source: { kind: "sequence", sequenceId: id(11) },
  } as TimelineItem;
  expect(codeOf(() => plan([{ id: id(21), kind: "audio", items: [nested] }]))).toBe(
    "nested_sequence_unsupported",
  );
  expect(
    codeOf(() => plan([{ id: id(21), kind: "audio", muted: true, items: [nested] }, voice()])),
  ).toBeNull();
});

describe("grade", () => {
  const LUT = "C:/cache/luts/abc.cube";
  const LUT3D = "lut3d=file=C\\\\:/cache/luts/abc.cube:interp=tetrahedral";
  const graded = (tracks: Track[], graphics = false) =>
    compileRenderPlan({
      project: project(tracks),
      sequenceId: SEQ,
      media,
      quality: "export",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
      grade: { lutPath: LUT, graphics },
    });
  const chainsOf = (f: string) => f.split(/(?<!\\);/);
  const itemChains = (f: string) => chainsOf(f).filter((c) => /^\[\d+:v:0\]setpts/.test(c));

  test("filterPath escapes a Windows drive path with spaces for the graph", () => {
    expect(filterPath("C:\\Users\\A B\\x.cube")).toBe("C\\\\:/Users/A B/x.cube");
  });

  test("filterPath escapes quotes, brackets, commas and semicolons", () => {
    expect(filterPath("/t/it's [a], b; c/x.cube")).toBe("/t/it\\\\\\'s \\[a\\]\\, b\\; c/x.cube");
  });

  test("an unkeyed item gets lut3d right after format=rgba", () => {
    const f = graded([{ id: id(20), kind: "video", items: [clip(30, 0, 60)] }]).videoFilter;
    const [chain] = itemChains(f);
    expect(chain).toContain(`format=rgba,${LUT3D},pad=`);
  });

  test("every branch of a keyed item is graded", () => {
    const keys = [
      { property: "scaleXPermille" as const, frame: 0, value: 1_000, easing: "linear" },
      { property: "scaleXPermille" as const, frame: 30, value: 2_000 },
    ];
    const item = { ...clip(30, 0, 90), keyframes: keys } as TimelineItem;
    const chains = itemChains(graded([{ id: id(20), kind: "video", items: [item] }]).videoFilter);
    expect(chains).toHaveLength(2);
    for (const chain of chains) expect(chain).toContain(`format=rgba,${LUT3D},pad=`);
  });

  test("no grade adds no lut3d", () => {
    const tracks: Track[] = [
      { id: id(20), kind: "video", items: [clip(30, 0, 60)] },
      { id: id(23), kind: "graphics", items: [graphic] },
    ];
    expect(plan(tracks, "export").videoFilter).not.toContain("lut3d");
  });

  test("graphics are graded only when the flag is set", () => {
    const tracks: Track[] = [
      { id: id(20), kind: "video", items: [clip(30, 0, 60)] },
      { id: id(23), kind: "graphics", items: [graphic] },
    ];
    const off = chainsOf(graded(tracks).videoFilter);
    expect(off.filter((c) => c.includes("lut3d"))).toHaveLength(1);
    expect(off).toContain("[c0][1:v:0]overlay=x=0:y=0:format=auto:eof_action=pass[g]");
    const on = chainsOf(graded(tracks, true).videoFilter);
    expect(on).toContain(`[1:v:0]${LUT3D}[gl]`);
    expect(on).toContain("[c0][gl]overlay=x=0:y=0:format=auto:eof_action=pass[g]");
  });
});

describe("transitions", () => {
  const withSound = new Map(media).set(CLIP, { ...video, audio: [{ index: 0 }] });
  const planOf = (tracks: Track[], m: ReadonlyMap<string, MediaInfo> = media) =>
    compileRenderPlan({
      project: project(tracks),
      sequenceId: SEQ,
      media: m,
      quality: "draft",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
    });
  const cut = (n: number, from: number, to: number, kind: "fade" | "wipeleft", d: number) => ({
    id: id(n),
    fromItemId: id(from),
    toItemId: id(to),
    kind,
    durationFrames: d,
  });
  const chain3: Track = {
    id: id(20),
    kind: "video",
    items: [clip(30, 0, 60), clip(31, 60, 120), clip(32, 120, 150)],
    transitions: [cut(60, 30, 31, "fade", 10), cut(61, 31, 32, "wipeleft", 7)],
  };
  const chainsOf = (f: string) => f.split(/(?<!\\);/);

  test("a 2-item chain: stretched inputs, conform, xfade at length minus d, one overlay", () => {
    const p = planOf([
      { ...chain3, items: chain3.items.slice(0, 2), transitions: [cut(60, 30, 31, "fade", 10)] },
    ]);
    // fade of 10: 5 frames of head into item 31, 5 frames of tail after item 30.
    expect(p.inputs).toEqual([
      ["-ss", "0.500000", "-t", "2.166667", "-i", "C:/m/clip.mp4"],
      ["-ss", "0.333333", "-t", "2.166667", "-i", "C:/m/clip.mp4"],
    ]);
    const chains = chainsOf(p.videoFilter);
    expect(chains).toContain("color=c=black@0:s=540x960:r=30/1:d=2.166667,format=rgba[tk0]");
    expect(chains).toContain("[c0]format=gbrap,settb=1/30,setsar=1[tp0]");
    expect(chains).toContain(
      "[tp0][tp1]xfade=transition=fade:duration=0.333333:offset=1.833333[tx1]",
    );
    expect(chains).toContain("[tx1]setpts=PTS+round(0.000000/TB)[tv0]");
    expect(chains.filter((c) => c.startsWith("[base]"))).toEqual([
      "[base][tv0]overlay=x=0:y=0:format=auto:eof_action=pass[tc0]",
    ]);
  });

  test("a 3-item chain folds xfades with the running length", () => {
    const chains = chainsOf(planOf([chain3]).videoFilter);
    // Item 31 is 5 + 60 + 3 frames; the chain is 65 + 68 - 10 = 123 frames before the wipe.
    expect(chains).toContain(
      "[tx1][tp2]xfade=transition=wipeleft:duration=0.233333:offset=3.866667[tx2]",
    );
    expect(chains).toContain("[tx2]setpts=PTS+round(0.000000/TB)[tv0]");
  });

  test("a chain that starts later is shifted to its first item", () => {
    const late: Track = {
      id: id(20),
      kind: "video",
      items: [clip(30, 30, 90), clip(31, 90, 150)],
      transitions: [cut(60, 30, 31, "fade", 10)],
    };
    expect(chainsOf(planOf([late]).videoFilter)).toContain(
      "[tx1]setpts=PTS+round(1.000000/TB)[tv0]",
    );
  });

  test("clip sound crossfades over the same window with equal-power acrossfade", () => {
    const parts = planOf([chain3], withSound).audio!.filter.split(";");
    expect(parts).toContain("[p3][p4]acrossfade=d=0.333333:c1=qsin:c2=qsin[x4]");
    expect(parts).toContain("[x4][p5]acrossfade=d=0.233333:c1=qsin:c2=qsin[a3]");
    const late: Track = {
      ...chain3,
      items: [clip(30, 30, 90), clip(31, 90, 150)],
      transitions: [cut(60, 30, 31, "fade", 10)],
    };
    expect(planOf([late], withSound).audio!.filter).toContain(
      "[p2][p3]acrossfade=d=0.333333:c1=qsin:c2=qsin,adelay=delays=48000S:all=1[a2]",
    );
  });

  test("an audio-track crossfade reads both handles", () => {
    const songs: Track = {
      id: id(21),
      kind: "audio",
      items: [
        { ...sound(32, SONG, 0, 60), sourceIn: t(30) } as TimelineItem,
        { ...sound(33, SONG, 60, 90), sourceIn: t(30) } as TimelineItem,
      ],
      transitions: [cut(62, 32, 33, "fade", 6)],
    };
    const a = planOf([songs]).audio!;
    expect(a.inputs).toEqual([
      ["-vn", "-ss", "1.000000", "-t", "2.100000", "-i", "C:/m/song.wav"],
      ["-vn", "-ss", "0.900000", "-t", "1.100000", "-i", "C:/m/song.wav"],
    ]);
    expect(a.filter).toContain("[p0][p1]acrossfade=d=0.200000:c1=qsin:c2=qsin[a0]");
  });

  test("items without a transition keep their graph", () => {
    const plain: Track = { id: id(20), kind: "video", items: [clip(30, 0, 60)] };
    const before = chainsOf(planOf([plain]).videoFilter).slice(0, 3);
    const mixed: Track = {
      ...chain3,
      items: [clip(30, 0, 60), clip(31, 60, 120), clip(32, 120, 150)],
      transitions: [cut(61, 31, 32, "wipeleft", 7)],
    };
    expect(chainsOf(planOf([mixed]).videoFilter).slice(0, 3)).toEqual(
      before.map((c) => c.replace("d=2.000000", "d=5.000000")),
    );
  });

  test("a tail past the probed source is not_enough_handle, naming the shortfall", () => {
    const short = new Map(media).set(CLIP, { ...video, durationUs: 2_600_000 });
    // 78 source frames: item 30 reads 15..75, so 3 remain after its out point; the fade needs 5.
    const two: Track = {
      ...chain3,
      items: chain3.items.slice(0, 2),
      transitions: [cut(60, 30, 31, "fade", 10)],
    };
    let error: unknown;
    try {
      planOf([two], short);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(RenderPlanError);
    expect((error as RenderPlanError).code).toBe("not_enough_handle");
    expect((error as Error).message).toBe(
      `Transition needs 5 frames of source after item ${id(30)}'s out point; it has 3 (2 short)`,
    );
  });

  test("a keyed item in a chain has its keys shifted by its head handle", () => {
    const keys: Keyframe[] = [
      { property: "positionXPermille", frame: 0, value: 0, easing: "linear" },
      { property: "positionXPermille", frame: 30, value: 100 },
    ];
    const keyed: Track = {
      ...chain3,
      items: [clip(30, 0, 60), { ...clip(31, 60, 120), keyframes: keys } as TimelineItem],
      transitions: [cut(60, 30, 31, "fade", 10)],
    };
    const shifted: Track = {
      id: id(20),
      kind: "video",
      items: [
        {
          ...clip(31, 0, 65),
          keyframes: keys.map((k) => ({ ...k, frame: k.frame + 5 })),
        } as TimelineItem,
      ],
    };
    // Item 31's branch draws exactly like an unlinked 65-frame item keyed 5 frames later.
    const branch = (f: string, input: number) =>
      chainsOf(f)
        .find((c) => c.startsWith(`[${input}:v:0]`))!
        .replace(/^\[\d+:v:0\]/, "")
        .replace(/\[v\d+\]$/, "");
    expect(branch(planOf([keyed]).videoFilter, 1)).toBe(branch(planOf([shifted]).videoFilter, 0));
    expect(planOf([keyed]).videoFilter).toContain("perspective");
  });
});

describe("pitch and time stretch", () => {
  const stretched = (extra: Record<string, unknown>): Track => ({
    id: id(21),
    kind: "audio",
    items: [{ ...sound(32, SONG, 30, 90), sourceIn: t(15), ...extra } as TimelineItem],
  });
  const compile = (tracks: Track[], prepared?: Map<string, string>) =>
    compileRenderPlan({
      project: project(tracks),
      sequenceId: SEQ,
      media,
      quality: "draft",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
      ...(prepared ? { stretched: prepared } : {}),
    });

  test("a stretched item is listed as a job over its source window and blocks the mix until prepared", () => {
    const p = compile([stretched({ timeRatio: 2, pitchSemitones: 3 })]);
    expect(p.stretchJobs).toEqual([
      {
        itemId: id(32),
        path: "C:/m/song.wav",
        sourceInUs: 500_000,
        sourceLenUs: 1_000_000,
        outLenUs: 2_000_000,
        sampleRate: 48_000,
        params: { pitchSemitones: 3, timeRatio: 2 },
      },
    ]);
    expect(codeOf(() => p.args())).toBe("stretch_not_prepared");
    expect(codeOf(() => p.measureArgs())).toBe("stretch_not_prepared");
  });

  test("a prepared stretch is read from 0 for the item's played length", () => {
    const p = compile([stretched({ pitchSemitones: -2 })], new Map([[id(32), "C:/c/s.wav"]]));
    expect(p.audio!.inputs).toEqual([
      ["-vn", "-ss", "0.000000", "-t", "2.000000", "-i", "C:/c/s.wav"],
    ]);
    expect(p.args()).toContain("C:/c/s.wav");
  });

  test("neutral settings add no job", () => {
    const p = compile([stretched({ pitchSemitones: 0, timeRatio: 1 })]);
    expect(p.stretchJobs).toEqual([]);
    expect(p.audio!.inputs[0]).toContain("C:/m/song.wav");
  });
});

describe("delivery frame", () => {
  const track: Track = { id: id(20), kind: "video", items: [clip(30, 0, 60)] };
  const framed = (frame?: Parameters<typeof compileRenderPlan>[0]["frame"]) =>
    compileRenderPlan({
      project: project([track]),
      sequenceId: SEQ,
      media,
      quality: "export",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
      frame,
    });

  test("every aspect preset renders at its size", () => {
    const sizes = Object.entries(ASPECT_PRESETS).map(([aspect, size]) => {
      const p = framed({
        aspect: aspect as Aspect,
        fit: "crop",
        focus: { xPermille: 500, yPermille: 500 },
      });
      expect(p.videoFilter).toContain(`,scale=${size.width}:${size.height}:flags=lanczos,`);
      return [aspect, p.width, p.height];
    });
    expect(sizes).toEqual([
      ["16:9", 1920, 1080],
      ["9:16", 1080, 1920],
      ["1:1", 1080, 1080],
      ["4:5", 1080, 1350],
    ]);
  });

  test("no frame gives the same args as before; pad keeps the letterbox", () => {
    expect(framed().args()).toEqual(plan([track], "export").args());
    const padded = framed({ aspect: "1:1", fit: "pad", focus: { xPermille: 0, yPermille: 0 } });
    expect(padded.videoFilter).toContain("scale=1080:1080:force_original_aspect_ratio=decrease");
    expect(padded.videoFilter).not.toContain("crop=");
  });
});

describe("lottie layers", () => {
  const FX = id(5);
  const fx = (assetId: string): Track => ({
    id: id(23),
    kind: "graphics",
    items: [
      {
        ...graphic,
        layers: [
          {
            kind: "lottie",
            assetId,
            box: { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 },
          },
        ],
      } as TimelineItem,
    ],
  });
  const withFx = (track: Track) => {
    const p = project([track]);
    p.assets.push({ id: FX, name: "fx", path: "C:/m/fx.json", media: "lottie" });
    return compileRenderPlan({
      project: p,
      sequenceId: SEQ,
      media,
      quality: "draft",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
    });
  };

  test("the plan carries each lottie file and the sequence fps", () => {
    expect(withFx(fx(FX)).graphics).toMatchObject({
      endFrame: 30,
      lottie: { [FX]: "C:/m/fx.json" },
      fps: 30,
    });
  });

  test("the plan carries each image texture file", () => {
    const TEX = id(6);
    const track = fx(FX);
    const item = track.items[0] as Extract<TimelineItem, { kind: "graphics" }>;
    item.layers.push({
      kind: "rect",
      box: { xPermille: 0, yPermille: 0, widthPermille: 500, heightPermille: 500 },
      color: "#000000",
      texture: { kind: "image", assetId: TEX, scalePermille: 100 },
    });
    const p = project([track]);
    p.assets.push({ id: FX, name: "fx", path: "C:/m/fx.json", media: "lottie" });
    p.assets.push({ id: TEX, name: "paper", path: "C:/m/paper.png", media: "image" });
    const plan = compileRenderPlan({
      project: p,
      sequenceId: SEQ,
      media,
      quality: "draft",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
    });
    expect(plan.graphics?.textures).toEqual({ [TEX]: "C:/m/paper.png" });
  });

  test("a lottie layer without a lottie asset is missing media", () => {
    expect(codeOf(() => withFx(fx(id(500))))).toBe("missing_media");
    expect(codeOf(() => withFx(fx(CLIP)))).toBe("missing_media");
  });
});

describe("frame range", () => {
  const tracks = (): Track[] => [
    { id: id(20), kind: "video", items: [clip(30, 0, 30), clip(31, 30, 90)] },
    {
      id: id(23),
      kind: "graphics",
      items: [graphic, { ...graphic, id: id(42), range: range(40, 80) } as TimelineItem],
    },
    music(),
  ];
  const ranged = (r: { inFrame: number; outFrame: number } | null) =>
    compileRenderPlan({
      project: project(tracks()),
      sequenceId: SEQ,
      media,
      quality: "draft",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
      range: r,
    });

  test("no range gives the same args as before", () => {
    expect(ranged(null).args()).toEqual(plan(tracks()).args());
    expect(ranged(null).args().join(" ")).not.toMatch(/start_frame|arange|itsoffset/);
    expect(ranged(null).graphics).toMatchObject({ startFrame: 0, endFrame: 80 });
  });

  test("trims video and audio to the range and drops items outside it", () => {
    const p = ranged({ inFrame: 45, outFrame: 75 });
    expect(p.inputs.filter((i) => i.includes("C:/m/clip.mp4"))).toEqual([
      ["-ss", "0.500000", "-t", "2.000000", "-i", "C:/m/clip.mp4"],
    ]);
    expect(p.graphics).toMatchObject({ startFrame: 45, endFrame: 75 });
    expect(p.graphics!.items.map((i) => i.id)).toEqual([id(42)]);
    expect(p.inputs.at(-1)!.slice(0, 2)).toEqual(["-f", "rawvideo"]);
    const g = p.inputs.length - 1;
    expect(p.videoFilter).toContain(`[${g}:v:0]setpts=PTS-STARTPTS+round(1.500000/TB)[gl]`);
    expect(p.videoFilter).toEndWith(",trim=start_frame=45:end_frame=75,setpts=PTS-STARTPTS[vout]");
    const argv = p.args();
    const graphs = argv.flatMap((arg, i) => (arg === "-filter_complex" ? [argv[i + 1]!] : []));
    expect(graphs).toHaveLength(2);
    expect(graphs[0]).toBe(p.videoFilter);
    expect(graphs[1]).toEndWith(
      ";[amix]atrim=start=1.500000:end=2.500000,asetpts=PTS-STARTPTS[arange]",
    );
    const args = argv.join(" ");
    expect(args).toContain("-map [arange]");
    expect(args).toContain("-r 30/1 -t 1.000000");
    expect(p.measureArgs()).toEqual(ranged(null).measureArgs());
  });

  test("a range with no graphics in it has no graphics input", () => {
    expect(ranged({ inFrame: 30, outFrame: 40 }).graphics).toBeNull();
  });

  test("bad ranges are rejected", () => {
    for (const r of [
      { inFrame: -1, outFrame: 10 },
      { inFrame: 10, outFrame: 10 },
      { inFrame: 20, outFrame: 10 },
      { inFrame: 0, outFrame: 91 },
      { inFrame: 0.5, outFrame: 10 },
      { inFrame: 0, outFrame: 10.5 },
    ])
      expect(codeOf(() => ranged(r))).toBe("bad_range");
  });

  test("a range covering the whole sequence is accepted and trims nothing away", () => {
    const p = ranged({ inFrame: 0, outFrame: 90 });
    expect(p.graphics).toMatchObject({ startFrame: 0, endFrame: 80 });
    expect(p.args().join(" ")).toContain("-t 3.000000");
  });

  test("an unknown sequence is rejected", () => {
    expect(
      codeOf(() =>
        compileRenderPlan({
          project: project(tracks()),
          sequenceId: id(99),
          media,
          quality: "draft",
          encoder: "libx264",
          outPath: "C:/o/out.mp4",
        }),
      ),
    ).toBe("unknown_sequence");
  });
});

describe("blend modes", () => {
  const WEBM = id(5);
  const LAYER =
    "[1:v:0]setpts=PTS-STARTPTS,scale=540:960:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=540:960:(ow-iw)/2:(oh-ih)/2:color=black@0,fps=30/1,tpad=stop_mode=clone:stop=3,setpts=PTS+round(0.500000/TB)[v1]";
  const WINDOW = "enable='between(t\\,0.483334\\,1.483334)'";
  const layered = (item: Partial<TimelineItem>, m: ReadonlyMap<string, MediaInfo> = media) => {
    const p = project([
      { id: id(20), kind: "video", items: [clip(30, 0, 60)] },
      { id: id(21), kind: "video", items: [{ ...clip(31, 15, 45), ...item } as TimelineItem] },
    ]);
    p.assets.push({ id: WEBM, name: "fx", path: "C:/m/fx.webm", media: "video" });
    return compileRenderPlan({
      project: p,
      sequenceId: SEQ,
      media: m,
      quality: "draft",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
    });
  };
  // Everything after the bottom clip's overlay, minus the final delivery conversion.
  const top = (f: string) => f.split(";").slice(3, -1);

  test("unset and normal keep today's plain overlay", () => {
    const plain = [LAYER, `[c0][v1]overlay=x=0:y=0:format=auto:eof_action=pass:${WINDOW}[c1]`];
    expect(top(layered({}).videoFilter)).toEqual(plain);
    expect(top(layered({ blend: "normal" }).videoFilter)).toEqual(plain);
  });

  for (const [blend, mode] of [
    ["screen", "screen"],
    ["add", "addition"],
    ["multiply", "multiply"],
  ] as const)
    test(`${blend}: drawn on a clear canvas, blended, then laid in by its own alpha`, () => {
      expect(top(layered({ blend }).videoFilter)).toEqual([
        "color=c=black@0:s=540x960:r=30/1:d=1.500000,format=rgba[bk1]",
        LAYER,
        `[bk1][v1]overlay=x=0:y=0:format=auto:eof_action=pass:${WINDOW}[c1]`,
        "[c0]format=gbrp,split[bm1][bb1]",
        "[c1]format=gbrap,split[bl1][bs1]",
        "[bl1]format=gbrp[bc1]",
        "[bs1]alphaextract[ba1]",
        `[bb1][bc1]blend=all_mode=${mode}:eof_action=pass:${WINDOW}[bx1]`,
        "[bx1][ba1]alphamerge[by1]",
        `[bm1][by1]overlay=x=0:y=0:format=auto:eof_action=pass:${WINDOW}[bo1]`,
      ]);
    });

  test("an alpha WebM is read with libvpx-vp9, before -i", () => {
    const alpha = { ...video, video: { ...video.video!, alphaDecoder: "libvpx-vp9" as const } };
    const p = layered(
      { blend: "screen", source: { kind: "asset", assetId: WEBM } },
      new Map(media).set(WEBM, alpha),
    );
    expect(p.inputs[1]).toEqual([
      "-ss",
      "0.500000",
      "-t",
      "1.000000",
      "-c:v",
      "libvpx-vp9",
      "-i",
      "C:/m/fx.webm",
    ]);
    expect(p.inputs[0]).not.toContain("-c:v");
  });

  test("a transition chain blends once, as a whole", () => {
    const chain: Track = {
      id: id(21),
      kind: "video",
      items: [clip(31, 0, 30), clip(32, 30, 60)].map(
        (item) => ({ ...item, blend: "add" }) as TimelineItem,
      ),
      transitions: [
        { id: id(60), fromItemId: id(31), toItemId: id(32), kind: "fade", durationFrames: 10 },
      ],
    };
    const p = plan([{ id: id(20), kind: "video", items: [clip(30, 0, 60)] }, chain]);
    const chains = p.videoFilter.split(";");
    expect(chains).toContain("color=c=black@0:s=540x960:r=30/1:d=2.000000,format=rgba[tb1]");
    expect(chains).toContain(
      "[bb1][bc1]blend=all_mode=addition:eof_action=pass:enable='between(t\\,-0.016666\\,1.983334)'[bx1]",
    );
    expect(chains.filter((c) => c.includes("blend="))).toHaveLength(1);
  });
});

describe("track order", () => {
  const logo = (n: number): TimelineItem => ({
    id: id(n),
    kind: "image",
    range: range(0, 30),
    assetId: LOGO,
    transform,
  });
  const gfx = (n: number): TimelineItem => ({ ...graphic, id: id(n) });
  const tracks = (): Track[] => [
    { id: id(20), kind: "graphics", items: [gfx(40)] },
    { id: id(21), kind: "video", items: [logo(30)] },
    { id: id(22), kind: "graphics", items: [gfx(41)] },
    {
      id: id(23),
      kind: "caption",
      items: [{ id: id(42), kind: "caption", range: range(0, 30), text: "hi" }],
    },
  ];

  test("graphics between footage are stacked bands, each overlaid at its own track", () => {
    const p = plan(tracks());
    expect(p.inputs.at(-1)).toEqual([
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      "540x1920",
      "-r",
      "30/1",
      "-i",
      "pipe:0",
    ]);
    expect(p.graphics!.layers.map((l) => l.map((i) => i.id))).toEqual([[id(40)], [id(41), id(42)]]);
    expect(p.videoFilter.split(";")).toEqual([
      "color=c=black:s=540x960:r=30/1:d=1.000000[base]",
      "[1:v:0]split=2[gs0][gs1]",
      "[gs0]crop=540:960:0:0[gl0]",
      "[gs1]crop=540:960:0:960[gl1]",
      "[base][gl0]overlay=x=0:y=0:format=auto:eof_action=pass[g0]",
      "[0:v:0]setpts=PTS-STARTPTS,scale=540:960:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=540:960:(ow-iw)/2:(oh-ih)/2:color=black@0,fps=30/1,tpad=stop_mode=clone:stop=3,setpts=PTS+round(0.000000/TB)[v0]",
      "[g0][v0]overlay=x=0:y=0:format=auto:eof_action=pass:enable='between(t\\,-0.016666\\,0.983334)'[c0]",
      "[c0][gl1]overlay=x=0:y=0:format=auto:eof_action=pass[g1]",
      "[g1]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709[vout]",
    ]);
  });

  test("a LUT path containing g#<digits> survives band renaming", () => {
    const p = compileRenderPlan({
      project: project(tracks()),
      sequenceId: SEQ,
      media,
      quality: "draft",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
      grade: { lutPath: "C:/Users/Greg#2/luts/a.cube", graphics: false },
    });
    expect(p.videoFilter).toContain("lut3d=file=C\\\\:/Users/Greg#2/luts/a.cube");
    expect(p.videoFilter).toContain("[base][gl0]overlay=x=0:y=0:format=auto:eof_action=pass[g0]");
    expect(p.videoFilter).toContain("[c0][gl1]overlay=x=0:y=0:format=auto:eof_action=pass[g1]");
    expect(p.videoFilter).toContain("[g1]scale=");
    expect(p.videoFilter).not.toMatch(/\[g#|Greg2|Greg\//);
  });

  test("a range shifts the stacked input once, before it is split", () => {
    const p = compileRenderPlan({
      project: project(tracks()),
      sequenceId: SEQ,
      media,
      quality: "draft",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
      range: { inFrame: 15, outFrame: 30 },
    });
    expect(p.videoFilter).toContain(
      "[1:v:0]setpts=PTS-STARTPTS+round(0.500000/TB),split=2[gs0][gs1]",
    );
  });
});

describe("glow", () => {
  const lit = (item: TimelineItem): TimelineItem =>
    ({
      ...item,
      layers: [
        {
          ...(item as Extract<TimelineItem, { kind: "graphics" }>).layers[0]!,
          glow: { strengthPermille: 1_000, reachPermille: 100 },
        },
      ],
    }) as TimelineItem;
  const compile = (items: [TimelineItem, TimelineItem], extra: object = {}) =>
    compileRenderPlan({
      project: project([
        { id: id(23), kind: "graphics", items: [items[0]] },
        { id: id(20), kind: "video", items: [clip(30, 0, 30)] },
        { id: id(24), kind: "graphics", items: [{ ...items[1], id: id(41) }] },
      ]),
      sequenceId: SEQ,
      media,
      quality: "draft",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
      ...extra,
    });

  test("a band with glow is followed by its light, laid straight over it with screen", () => {
    const p = compile([graphic, lit(graphic)]);
    expect(p.graphics!.lights).toEqual([false, true]);
    expect(p.inputs.at(-1)).toContain("540x2880");
    const chains = p.videoFilter.split(";");
    expect(chains).toContain("[1:v:0]split=3[gs0][gs1][gs1g]");
    expect(chains).toContain("[gs1g]crop=540:960:0:1920[gl1g]");
    expect(chains.slice(-5, -1)).toEqual([
      "[c0][gl1]overlay=x=0:y=0:format=auto:eof_action=pass[go1]",
      "[go1]format=gbrp[gb1]",
      "[gl1g]format=gbrp[gg1]",
      "[gb1][gg1]blend=all_mode=screen:eof_action=pass[g1]",
    ]);
  });

  test("a lower band's light stays below the footage over it", () => {
    const chains = compile([lit(graphic), graphic]).videoFilter.split(";");
    const at = (part: string) => chains.findIndex((c) => c.includes(part));
    expect(at("blend=all_mode=screen")).toBeLessThan(at("[g0][v0]overlay"));
  });

  test("graded light loses what the grade makes of black, or it would haze the frame", () => {
    const grade = { lutPath: "C:/a.cube", graphics: true, black: [0.1, 0, 0.05] };
    const { videoFilter } = compile([graphic, lit(graphic)], { grade });
    expect(videoFilter).toContain(
      "[gl1g]format=gbrp,lutrgb=r=max(val-26\\,0):g=max(val-0\\,0):b=max(val-13\\,0)[gg1]",
    );
    const own = compile([graphic, lit(graphic)], { grade: { ...grade, graphics: false } });
    expect(own.videoFilter).toContain("[gl1g]format=gbrp[gg1]");
  });
});

describe("film grain", () => {
  const grain = { platePath: "plate.yuv", width: 2_176, height: 1_336, seed: 1 };
  const compile = (options: Partial<Parameters<typeof compileRenderPlan>[0]> = {}) =>
    compileRenderPlan({
      project: project([
        { id: id(20), kind: "video", items: [clip(30, 0, 60)] },
        { id: id(23), kind: "graphics", items: [graphic] },
      ]),
      sequenceId: SEQ,
      media,
      quality: "export",
      encoder: "libx264",
      outPath: "out.mp4",
      ...options,
    });

  test("no grain leaves the graph unchanged", () => {
    const plain = compile();
    const off = compile({ grain: null });
    expect(off.videoFilter).toBe(plain.videoFilter);
    expect(off.inputs).toEqual(plain.inputs);
    expect(off.videoFilter).not.toContain("blend=");
  });

  test("grain adds the looped plate after the graphics, before the range trim", () => {
    const plain = compile();
    const plan = compile({ grain, range: { inFrame: 10, outFrame: 20 } });
    expect(plan.inputs).toHaveLength(plain.inputs.length + 1);
    expect(plan.inputs.at(-1)).toContain("plate.yuv");
    expect(plan.videoFilter).toContain(`[${plan.inputs.length - 1}:v:0]loop=loop=-1:size=1`);
    expect(plan.videoFilter).toContain("crop=1080:1920:x='mod(n*97+");
    expect(plan.videoFilter).toMatch(
      /\[gbase\]\[gplate\]blend=c0_mode=overlay:shortest=1,trim=start_frame=10:end_frame=20,setpts=PTS-STARTPTS\[vout\]/,
    );
  });

  test("a full render states its output rate only with grain", () => {
    const outputRate = (p: ReturnType<typeof compile>) =>
      p.args().join(" ").includes("-r 30/1 -t ");
    expect(outputRate(compile({ grain }))).toBe(true);
    expect(outputRate(compile())).toBe(false);
  });

  test("an nv12 encoder blends in yuv420p and repacks", () => {
    const plan = compile({ grain, encoder: "h264_mf" });
    expect(plan.videoFilter).toContain("blend=c0_mode=overlay:shortest=1,format=nv12[vout]");
  });
});
