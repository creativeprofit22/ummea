import { describe, expect, test } from "bun:test";
import { DEFAULT_STYLE_PRESET } from "./style-preset";
import {
  transitionChains,
  videoItemChains,
  type ChainMember,
  type VideoContext,
} from "./render-video";
import { createFrameRate } from "./time";
import type { ImageItem, Transform, VideoItem } from "./timeline";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const transform: Transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};
const video = (extra: Partial<VideoItem> = {}): VideoItem =>
  ({
    id: id(1),
    kind: "video",
    range: { in: t(30), out: t(90) },
    source: { kind: "asset", assetId: id(2) },
    sourceIn: t(0),
    transform,
    ...extra,
  }) as VideoItem;
const ctx: VideoContext = {
  W: 1920,
  H: 1080,
  rateText: "30",
  quality: "export",
  lut: null,
  palette: DEFAULT_STYLE_PRESET.colour.palette,
  us: (f) => Math.round((f * 1_000_000) / 30),
  input: ["-i", "clip.mp4"],
  last: "base",
};
const HEAD =
  "setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black@0";
const SPAN = "enable='between(t\\,0.983334\\,2.983334)'";
const CENTRED = "x='(main_w-overlay_w)/2':y='(main_h-overlay_h)/2'";

describe("videoItemChains, unkeyed", () => {
  test("a default item is one full-frame overlay for its span", () => {
    expect(videoItemChains(video(), 1, ctx)).toEqual({
      inputs: [ctx.input],
      chains: [
        `[1:v:0]${HEAD},fps=30,tpad=stop_mode=clone:stop=3,setpts=PTS+round(1.000000/TB)[v1]`,
        `[base][v1]overlay=x=0:y=0:format=auto:eof_action=pass:${SPAN}[c1]`,
      ],
      last: "c1",
    });
  });

  test("an untagged HD source is named BT.709 before every branch's first scale or crop", () => {
    const source = { width: 1920, height: 1080, rate: createFrameRate(30, 1) };
    const named = { ...ctx, source: { ...source, assumeBt709: true as const } };
    const keyframes = [0, 20].map((frame, i) => ({
      frame,
      property: "scaleXPermille" as const,
      value: 1_000 + i * 200,
      easing: "linear" as const,
    }));
    for (const [item, fit] of [
      [video(), "pad"],
      [video(), "crop"],
      [video({ keyframes }), "pad"],
    ] as const) {
      const plain = videoItemChains(item, 1, { ...ctx, fit }).chains;
      const chains = videoItemChains(item, 1, { ...named, fit }).chains;
      const first = fit === "crop" ? "crop=" : "scale=1920:1080:";
      expect(chains).toEqual(
        plain.map((c) => c.replace(`,${first}`, `,setparams=colorspace=bt709,${first}`)),
      );
      expect(chains).not.toEqual(plain);
    }
  });

  test("an empty keyframe list draws like no keyframes", () => {
    expect(videoItemChains(video({ keyframes: [] }), 1, ctx)).toEqual(
      videoItemChains(video(), 1, ctx),
    );
  });

  test("position, scale, rotation and opacity apply in order", () => {
    const image = {
      ...video(),
      kind: "image",
      assetId: id(3),
      transform: {
        positionXPermille: -250,
        positionYPermille: 100,
        scaleXPermille: 1_500,
        scaleYPermille: 500,
        rotationMilliDegrees: 12_500,
        opacityPermille: 800,
      },
    } as unknown as ImageItem;
    expect(videoItemChains(image, 2, ctx).chains).toEqual([
      `[2:v:0]${HEAD},scale=w='max(1\\,round(iw*1.5))':h='max(1\\,round(ih*0.5))':flags=lanczos,rotate=angle=12.5*PI/180:ow=rotw(iw):oh=roth(ih):c=black@0,colorchannelmixer=aa=0.8,fps=30,tpad=stop_mode=clone:stop=3,setpts=PTS+round(1.000000/TB)[v2]`,
      `[base][v2]overlay=x='(main_w-overlay_w)/2-main_w*0.25':y='(main_h-overlay_h)/2+main_h*0.1':format=auto:eof_action=pass:${SPAN}[c2]`,
    ]);
  });

  test("scaling one axis scales, and rotation alone rotates", () => {
    const scaled = videoItemChains(
      video({ transform: { ...transform, scaleYPermille: 1_200 } }),
      0,
      ctx,
    );
    expect(scaled.chains).toEqual([
      `[0:v:0]${HEAD},scale=w='max(1\\,round(iw*1))':h='max(1\\,round(ih*1.2))':flags=lanczos,fps=30,tpad=stop_mode=clone:stop=3,setpts=PTS+round(1.000000/TB)[v0]`,
      `[base][v0]overlay=${CENTRED}:format=auto:eof_action=pass:${SPAN}[c0]`,
    ]);
    const rotated = videoItemChains(
      video({ transform: { ...transform, rotationMilliDegrees: -90_000 } }),
      0,
      ctx,
    );
    expect(rotated.chains[0]).toBe(
      `[0:v:0]${HEAD},rotate=angle=-90*PI/180:ow=rotw(iw):oh=roth(ih):c=black@0,fps=30,tpad=stop_mode=clone:stop=3,setpts=PTS+round(1.000000/TB)[v0]`,
    );
  });
});

describe("videoItemChains, keyed", () => {
  const zoomIn = (["scaleXPermille", "scaleYPermille"] as const).flatMap((property) => [
    { property, frame: 0, value: 1_000 },
    { property, frame: 10, value: 1_000 },
    { property, frame: 20, value: 1_200 },
  ]);

  test("held and moving frames get their own branch, chained in order", () => {
    const built = videoItemChains(video({ keyframes: zoomIn }), 4, { ...ctx, last: "c3" });
    expect(built.inputs).toEqual([ctx.input, ctx.input, ctx.input]);
    expect(built.last).toBe("c4");
    const [identity, overIdentity, held, overHeld, moving, overMoving] = built.chains;
    expect(identity).toBe(
      "[4:v:0]setpts=PTS-STARTPTS,fps=30,select='between(n\\,0\\,10)',scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black@0,tpad=stop_mode=clone:stop=3,setpts=PTS+round(1.000000/TB)[v4]",
    );
    expect(overIdentity).toBe(
      "[c3][v4]overlay=x=0:y=0:format=auto:eof_action=pass:enable='between(t\\,0.983334\\,1.350000)'[c4b0]",
    );
    expect(held).toBe(
      "[5:v:0]setpts=PTS-STARTPTS,fps=30,select='between(n\\,20\\,59)',scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,scale=w='max(1\\,round(iw*2304/1920))':h='max(1\\,round(ih*1296/1080))':flags=lanczos,format=rgba,pad=2304:1296:(ow-iw)/2:(oh-ih)/2:color=black@0,tpad=stop_mode=clone:stop=3,setpts=PTS+round(1.000000/TB)[v4k1]",
    );
    expect(overHeld).toBe(
      "[c4b0][v4k1]overlay=x=-192:y=-108:format=auto:eof_action=pass:enable='between(t\\,1.650000\\,2.983334)'[c4b1]",
    );
    expect(moving).toStartWith(
      `[6:v:0]setpts=PTS-STARTPTS,fps=30,select='between(n\\,11\\,19)',${HEAD.slice("setpts=PTS-STARTPTS,".length)},pad=1924:1084:2:2:color=black@0,format=gbrap,perspective=`,
    );
    expect(moving).toEndWith(
      ":interpolation=cubic,tpad=stop_mode=clone:stop=3,setpts=PTS+round(1.000000/TB)[v4k2]",
    );
    expect(overMoving).toBe(
      "[c4b1][v4k2]overlay=x=-2:y=-2:format=auto:eof_action=pass:enable='between(t\\,1.350000\\,1.650000)'[c4]",
    );
  });

  test("keyed items keep opacity but leave scale and rotation to their branches", () => {
    const keys = [{ property: "positionXPermille" as const, frame: 0, value: 0 }];
    const built = videoItemChains(
      video({
        keyframes: keys,
        transform: { ...transform, rotationMilliDegrees: 5_000, opacityPermille: 500 },
      }),
      0,
      ctx,
    );
    expect(built.chains[0]).toContain("colorchannelmixer=aa=0.5");
    expect(built.chains[0]).not.toContain("rotate=");
  });

  // Scale held at each value for frames 20i..20i+10, eased in between.
  const holds = (values: number[]) =>
    (["scaleXPermille", "scaleYPermille"] as const).flatMap((property) =>
      values.flatMap((value, i) => [
        { property, frame: i * 20, value },
        { property, frame: i * 20 + 10, value },
      ]),
    );
  const span = (frames: number) => ({ in: t(0), out: t(frames) });

  test("only the four longest zoom holds keep a branch; the rest move per frame", () => {
    const keys = holds([1_100, 1_200, 1_300, 1_400, 1_500]);
    keys.push(
      ...(["scaleXPermille", "scaleYPermille"] as const).map((property) => ({
        property,
        frame: 95,
        value: 1_500,
      })),
    );
    const built = videoItemChains(video({ keyframes: keys, range: span(100) }), 0, ctx);
    const draws = built.chains.filter((c) => c.includes(":v:0]"));
    expect(draws).toHaveLength(5);
    // Equal-length holds keep the earliest, so 1.4x (frames 60-70) is drawn by the moving branch.
    expect(draws.some((c) => c.includes("iw*2112/1920"))).toBe(true);
    expect(draws.some((c) => c.includes("iw*2688/1920"))).toBe(false);
    expect(draws[4]).toContain(
      "select='between(n\\,11\\,19)+between(n\\,31\\,39)+between(n\\,51\\,79)'",
    );
    expect(draws[4]).toContain("perspective=");
  });

  test("separate moving stretches map perspective's frame count back to item frames", () => {
    const built = videoItemChains(
      video({ keyframes: holds([1_000, 1_200, 1_500]), range: span(60) }),
      0,
      ctx,
    );
    const moving = built.chains.find((c) => c.includes("perspective="));
    expect(moving).toContain("select='between(n\\,11\\,19)+between(n\\,31\\,39)'");
    expect(moving).toContain("(in-1+11+gte(in-1\\,9)*11)");
  });

  test("a rotated hold moves per frame, drawn in one branch over the whole span", () => {
    const built = videoItemChains(
      video({
        keyframes: holds([1_200]),
        transform: { ...transform, rotationMilliDegrees: 5_000 },
      }),
      0,
      { ...ctx, quality: "draft" },
    );
    expect(built.chains).toHaveLength(2);
    expect(built.chains[0]).not.toContain("select=");
    expect(built.chains[0]).toContain("st(9\\,");
    expect(built.chains[0]).toContain("(in-1)");
    expect(built.chains[0]).toContain(":interpolation=linear,");
    expect(built.chains[1]).toContain(SPAN);
  });
});

describe("videoItemChains, delivery fit", () => {
  const head = (extra: Partial<VideoContext>) =>
    videoItemChains(video(), 1, { ...ctx, W: 1080, H: 1920, ...extra }).chains[0]!;
  const cropAt = (x: string, y: string) =>
    `crop=w='min(iw\\,ih*1080/1920)':h='min(ih\\,iw*1920/1080)':x='clip(iw*${x}-ow/2\\,0\\,iw-ow)':y='clip(ih*${y}-oh/2\\,0\\,ih-oh)',scale=1080:1920:flags=lanczos`;

  test("crop fills the frame around the focus point, clamped at the edges", () => {
    for (const [focus, x, y] of [
      [0, "0", "0"],
      [500, "0.5", "0.5"],
      [1000, "1", "1"],
    ] as const)
      expect(head({ fit: "crop", focus: { xPermille: focus, yPermille: focus } })).toContain(
        `setpts=PTS-STARTPTS,${cropAt(x, y)},format=rgba,`,
      );
  });

  test("pad and no fit letterbox exactly as before", () => {
    const letterbox = head({});
    expect(letterbox).toContain("scale=1080:1920:force_original_aspect_ratio=decrease");
    expect(head({ fit: "pad", focus: { xPermille: 0, yPermille: 0 } })).toBe(letterbox);
  });

  test("crop leaves scaled, moved and keyed layers whole", () => {
    const crop: Partial<VideoContext> = { fit: "crop", W: 1080, H: 1920 };
    const keyed: VideoItem["keyframes"] = [
      { property: "scaleXPermille", frame: 0, value: 500 },
      { property: "scaleXPermille", frame: 30, value: 1_000 },
    ];
    for (const item of [
      video({ transform: { ...transform, scaleXPermille: 500, scaleYPermille: 500 } }),
      video({ transform: { ...transform, positionXPermille: 250 } }),
      video({ keyframes: keyed }),
    ]) {
      const chain = videoItemChains(item, 1, { ...ctx, ...crop }).chains[0]!;
      expect(chain).toContain("scale=1080:1920:force_original_aspect_ratio=decrease");
      expect(chain).not.toContain("crop=");
    }
  });

  test("crop still fills a full-frame layer that only fades", () => {
    const fades: VideoItem["keyframes"] = [
      { property: "opacityPermille", frame: 0, value: 0 },
      { property: "opacityPermille", frame: 30, value: 1_000 },
    ];
    const chain = videoItemChains(video({ keyframes: fades }), 1, {
      ...ctx,
      W: 1080,
      H: 1920,
      fit: "crop",
    }).chains[0]!;
    expect(chain).toContain("crop=");
  });
});

describe("videoItemChains, keyed opacity", () => {
  const fadeIn: VideoItem["keyframes"] = [
    { property: "opacityPermille", frame: 0, value: 0, easing: "linear" },
    { property: "opacityPermille", frame: 2, value: 1_000 },
  ];
  // One filter per alpha level, none once opaque; the fixed opacity is replaced, not multiplied.
  const FADE =
    "colorchannelmixer=aa=0.000000:enable='between(t\\,-0.016666\\,0.016667)'," +
    "colorchannelmixer=aa=0.501961:enable='between(t\\,0.016667\\,0.050000)'";

  test("opacity alone keeps the unkeyed path and fades after fps", () => {
    const item = video({ keyframes: fadeIn, transform: { ...transform, opacityPermille: 500 } });
    const built = videoItemChains(item, 1, ctx);
    expect(built.inputs).toEqual([ctx.input]);
    expect(built.chains).toEqual([
      `[1:v:0]${HEAD},fps=30,${FADE},tpad=stop_mode=clone:stop=3,setpts=PTS+round(1.000000/TB)[v1]`,
      `[base][v1]overlay=x=0:y=0:format=auto:eof_action=pass:${SPAN}[c1]`,
    ]);
  });

  test("with motion keys, every branch fades after perspective", () => {
    const move = { property: "positionXPermille" as const, easing: "linear" };
    const keys = [...fadeIn, { ...move, frame: 0, value: 0 }, { ...move, frame: 10, value: 100 }];
    const draws = videoItemChains(video({ keyframes: keys }), 0, ctx).chains.filter((c) =>
      c.includes(":v:0]"),
    );
    expect(draws.length).toBeGreaterThan(1);
    for (const chain of draws)
      expect(chain).toContain(`,${FADE},tpad=stop_mode=clone:stop=3,setpts=PTS+round(1.000000/TB)`);
    expect(draws.at(-1)).toContain(`:interpolation=cubic,${FADE}`);
  });
});

describe("videoItemChains, blend", () => {
  const canvas = "color=c=black@0:s=1920x1080:r=30:d=3.000000,format=rgba[bk2]";

  test("normal blend draws like no blend", () => {
    expect(videoItemChains(video({ blend: "normal" }), 2, ctx)).toEqual(
      videoItemChains(video(), 2, ctx),
    );
  });

  test("a blended item draws on a blank canvas, then mixes it into the base", () => {
    for (const [blend, mode] of [
      ["screen", "screen"],
      ["add", "addition"],
      ["multiply", "multiply"],
    ] as const) {
      const built = videoItemChains(video({ blend }), 2, ctx);
      expect(built.inputs).toEqual([ctx.input]);
      expect(built.last).toBe("bo2");
      expect(built.chains[0]).toBe(canvas);
      expect(built.chains[2]).toStartWith("[bk2][v2]overlay=x=0:y=0:");
      expect(built.chains[3]).toBe("[base]format=gbrp,split[bm2][bb2]");
      expect(built.chains[4]).toBe("[c2]format=gbrap,split[bl2][bs2]");
      expect(built.chains[7]).toBe(`[bb2][bc2]blend=all_mode=${mode}:eof_action=pass:${SPAN}[bx2]`);
      expect(built.chains).toHaveLength(10);
    }
  });

  test("a drifting blended item keeps its branches on the canvas and still crops", () => {
    const drift = {
      startFrame: 0,
      endFrame: 60,
      easing: "linear",
      scalePermille: 1_100,
      xPermille: 0,
      yPermille: 0,
      pivotXPermille: 0,
      pivotYPermille: 0,
    };
    const built = videoItemChains(video({ drift, blend: "screen" }), 2, { ...ctx, fit: "crop" });
    expect(built.chains[0]).toBe(canvas);
    expect(built.chains[1]).toContain("crop=");
    expect(built.chains[1]).toContain("perspective=");
    expect(built.chains[2]).toStartWith("[bk2][v2]overlay=x=-2:y=-2:");
  });
});

describe("videoItemChains, tint", () => {
  const RED =
    "colorchannelmixer=rr=0.212600:rg=0.715200:rb=0.072200:gr=0.000000:gg=0.000000:gb=0.000000:br=0.000000:bg=0.000000:bb=0.000000";
  const draw = (tint: string, extra: Partial<VideoContext> = {}) =>
    videoItemChains(video({ tint }), 1, { ...ctx, ...extra }).chains[0]!;

  test("colourises the item's pixels before the grade", () => {
    const chain = draw("#ff0000", { lut: "grade.cube" });
    expect(chain).toContain(`,format=rgba,${RED},lut3d=`);
    expect(draw("#ff0000ff", { lut: "grade.cube" })).toBe(chain);
  });

  test("alpha is the strength", () => {
    expect(draw("#ff000080")).toContain(
      "colorchannelmixer=rr=0.604756:rg=0.359002:rb=0.036242:gr=0.000000:gg=0.498039:gb=0.000000:br=0.000000:bg=0.000000:bb=0.498039",
    );
  });

  test("a palette name resolves through the palette", () => {
    const palette = { ...ctx.palette, accent: "#ff0000" };
    expect(draw("accent", { palette })).toBe(draw("#ff0000", { palette }));
  });

  test("no tint adds nothing", () => {
    expect(videoItemChains(video(), 1, ctx).chains[0]).not.toContain("colorchannelmixer");
  });

  test("joined items keep their own tint", () => {
    const member = (n: number, tint: string, into: ChainMember["into"]): ChainMember => ({
      item: video({ id: id(n), tint }),
      path: "clip.mp4",
      sourceInUs: 0,
      head: into ? 5 : 0,
      tail: into ? 0 : 5,
      into,
    });
    const fade = { id: id(9), fromItemId: id(1), toItemId: id(3), kind: "fade" as const };
    const { chains } = transitionChains(
      [member(1, "#ff0000", null), member(3, "#00ff00", { ...fade, durationFrames: 10 })],
      1,
      ctx,
    );
    const drawn = chains.filter((c) => c.includes("colorchannelmixer"));
    expect(drawn).toHaveLength(2);
    expect(drawn[0]).toContain(RED);
    expect(drawn[1]).toContain("gr=0.212600:gg=0.715200:gb=0.072200");
  });
});
