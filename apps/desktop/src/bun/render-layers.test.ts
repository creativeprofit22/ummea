// Layer compositing renders: blend, alpha, track order, keyed opacity and very long graphs. Apart
// from render.test.ts so the two run on separate test workers.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, projectSchema, type Keyframe, type Project, type Track } from "@ummea/core";
import * as ffmpeg from "./ffmpeg";
import { probeMedia, runFfmpeg } from "./ffmpeg";
import { render } from "./render";
import { resolveTools, type Tools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let tools: Tools;
let fxDir: string;
let boxClip: string;
const log = () => {};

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
const BOX = id(3);
const SEQ = id(10);

const project = (tracks: Track[]): Project => ({
  id: id(99),
  name: "P",
  assets: [],
  sequences: [
    {
      id: SEQ,
      name: "S",
      rate: { numerator: 30, denominator: 1 },
      width: 160,
      height: 90,
      audioSampleRate: 48_000,
      tracks,
    },
  ],
  activeSequenceId: SEQ,
});
const rect = (n: number, a: number, b: number, color: string): Track["items"][number] => ({
  id: id(n),
  kind: "graphics",
  range: range(a, b),
  transform,
  layers: [
    {
      kind: "rect",
      box: { xPermille: 100, yPermille: 100, widthPermille: 300, heightPermille: 100 },
      color,
    },
  ],
});

async function pixel(path: string, at: number, x: number, y: number): Promise<number[]> {
  const args = ["-v", "error", "-ss", String(at), "-i", path, "-frames:v", "1"].concat([
    "-vf",
    `crop=1:1:${x}:${y},format=rgb24`,
    "-f",
    "rawvideo",
    "-",
  ]);
  const proc = Bun.spawn([tools.ffmpeg, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`ffmpeg exited ${code}: ${err.trim()}`);
  return [...new Uint8Array(out)];
}

beforeAll(async () => {
  tools = await resolveTools(DEFAULT_BUILD, toolsDir);
  fxDir = mkdtempSync(join(tmpdir(), "ummea-render-fx-"));
  boxClip = join(fxDir, "box.mp4");
  const lavfi = (graph: string) => ["-f", "lavfi", "-i", graph];
  // Left half clear, right half opaque red.
  const halfRed =
    "color=c=red:s=160x90:r=30:d=1,format=rgba,drawbox=x=0:y=0:w=80:h=90:c=black@0:t=fill:replace=1";
  const fixture = (args: string[], name: string) =>
    runFfmpeg(tools.ffmpeg, [...args, "-y", join(fxDir, name)], { label: `fixture ${name}` });
  await Promise.all([
    fixture([...lavfi("color=c=0x808080:s=160x90"), "-frames:v", "1"], "grey.png"),
    fixture(
      [...lavfi(halfRed), "-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le"],
      "alpha.mov",
    ),
    fixture(
      [
        ...lavfi(halfRed),
        "-c:v",
        "libvpx-vp9",
        "-pix_fmt",
        "yuva420p",
        "-deadline",
        "realtime",
        "-cpu-used",
        "8",
        "-b:v",
        "0",
        "-crf",
        "20",
      ],
      "alpha.webm",
    ),
    runFfmpeg(
      tools.ffmpeg,
      [
        ...lavfi("color=c=black:s=160x90:r=30:d=1.4,drawbox=x=60:y=35:w=40:h=20:c=white:t=fill"),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-qp",
        "0",
        "-pix_fmt",
        "yuv444p",
        "-y",
        boxClip,
      ],
      { label: "fixture box" },
    ),
  ]);
}, 300_000);

afterAll(() => rmSync(fxDir, { recursive: true, force: true }));

describe("blend and alpha", () => {
  const GREY = id(4);
  const FX = id(5);
  // A grey still under one layer item, rendered at 160x90.
  async function over(
    fx: string,
    layer: Partial<Extract<Track["items"][number], { kind: "video" }>>,
  ) {
    const p = project([
      {
        id: id(20),
        kind: "video",
        items: [{ id: id(30), kind: "image", range: range(0, 30), assetId: GREY, transform }],
      },
      {
        id: id(22),
        kind: "video",
        items: [
          {
            id: id(31),
            kind: "video",
            range: range(0, 30),
            source: { kind: "asset", assetId: FX },
            sourceIn: t(0),
            transform,
            gainMilliDecibels: 0,
            ...layer,
          },
        ],
      },
    ]);
    p.assets.push(
      { id: GREY, name: "grey", path: join(fxDir, "grey.png"), media: "image" },
      { id: FX, name: "fx", path: fx, media: "video" },
    );
    expect(projectSchema.safeParse(p).success).toBe(true);
    const out = join(fxDir, `out-${Bun.hash(fx + JSON.stringify(layer))}.mp4`);
    await render(p, SEQ, { quality: "draft", outPath: out, toolsDir, log });
    return out;
  }
  const near = (got: number[], want: number[], within: number) =>
    got.forEach((v, i) => expect(Math.abs(v - want[i]!)).toBeLessThanOrEqual(within));

  test("screen: a white-on-black clip brightens the footage and leaves black areas unchanged", async () => {
    const out = await over(boxClip, { blend: "screen" });
    const [box, black] = await Promise.all([pixel(out, 0.5, 80, 45), pixel(out, 0.5, 10, 10)]);
    for (const v of box) expect(v).toBeGreaterThanOrEqual(250);
    near(black, [128, 128, 128], 3);
  }, 30_000);

  for (const name of ["alpha.mov", "alpha.webm"])
    test(`${name} keeps its transparent area`, async () => {
      const out = await over(join(fxDir, name), {});
      const [clear, red] = await Promise.all([pixel(out, 0.5, 20, 45), pixel(out, 0.5, 140, 45)]);
      near(clear, [128, 128, 128], 3);
      expect(red[0]!).toBeGreaterThanOrEqual(230);
      expect(red[1]!).toBeLessThanOrEqual(30);
      expect(red[2]!).toBeLessThanOrEqual(30);
    }, 30_000);
});

test("an image between two graphics tracks is covered by the top graphics only", async () => {
  const GREY = id(4);
  const box = (n: number, color: string, b: [number, number, number, number]) => ({
    ...rect(n, 0, 30, color),
    layers: [
      {
        kind: "rect" as const,
        box: { xPermille: b[0], yPermille: b[1], widthPermille: b[2], heightPermille: b[3] },
        color,
      },
    ],
  });
  const p = project([
    { id: id(23), kind: "graphics", items: [box(40, "#ff0000", [0, 0, 1000, 1000])] },
    {
      id: id(20),
      kind: "video",
      items: [{ id: id(30), kind: "image", range: range(0, 30), assetId: GREY, transform }],
    },
    { id: id(24), kind: "graphics", items: [box(41, "#0000ff", [100, 100, 300, 100])] },
  ]);
  p.assets.push({ id: GREY, name: "grey", path: join(fxDir, "grey.png"), media: "image" });
  const near = (got: number[], want: number[]) =>
    got.forEach((v, i) => expect(Math.abs(v - want[i]!)).toBeLessThanOrEqual(12));
  for (const r of [null, { inFrame: 10, outFrame: 20 }]) {
    const out = join(fxDir, `order-${r ? "range" : "full"}.mp4`);
    await render(p, SEQ, {
      quality: "draft",
      outPath: out,
      toolsDir,
      log,
      ...(r ? { range: r } : {}),
    });
    // Inside the top box (x 16..64, y 9..18) it shows; elsewhere the grey image hides the red.
    const [top, middle] = await Promise.all([pixel(out, 0.1, 40, 13), pixel(out, 0.1, 120, 60)]);
    near(top, [0, 0, 255]);
    near(middle, [128, 128, 128]);
  }
}, 30_000);

test("image opacity keys half-blend at the midpoint in full, range and export renders", async () => {
  const GREY = id(4);
  const full = {
    ...rect(40, 0, 30, "#ff0000"),
    layers: [
      {
        kind: "rect" as const,
        box: { xPermille: 0, yPermille: 0, widthPermille: 1000, heightPermille: 1000 },
        color: "#ff0000",
      },
    ],
  };
  const fading: Track["items"][number] = {
    id: id(30),
    kind: "image",
    range: range(0, 30),
    assetId: GREY,
    transform,
    keyframes: [
      { property: "opacityPermille", frame: 0, value: 0, easing: "linear" },
      { property: "opacityPermille", frame: 20, value: 1_000 },
    ],
  };
  const p = project([
    { id: id(23), kind: "graphics", items: [full] },
    { id: id(20), kind: "video", items: [fading] },
  ]);
  p.assets.push({ id: GREY, name: "grey", path: join(fxDir, "grey.png"), media: "image" });
  for (const [name, quality, inFrame] of [
    ["full", "draft", 0],
    ["range", "draft", 5],
    ["export", "export", 0],
  ] as const) {
    const outPath = join(fxDir, `fade-${name}.mp4`);
    await render(p, SEQ, {
      quality,
      outPath,
      toolsDir,
      log,
      ...(inFrame ? { range: { inFrame, outFrame: 30 } } : {}),
    });
    // Half grey (128) over red.
    const got = await pixel(outPath, (10 - inFrame) / 30 - 0.001, 80, 45);
    [191, 64, 64].forEach((want, i) => expect(Math.abs(got[i]! - want)).toBeLessThanOrEqual(5));
  }
}, 30_000);

test("eased keys past the Windows command line limit still render a draft", async () => {
  const keyframes: Keyframe[] = Array.from({ length: 16 }, (_, i) =>
    (["positionXPermille", "scaleXPermille", "scaleYPermille"] as const).map((property) => ({
      property,
      frame: i * 2,
      value: (property === "positionXPermille" ? 0 : 1_000) + (i % 2) * 100,
      easing: "easeInOut",
    })),
  ).flat();
  const GREY = id(4);
  const tracks: Track[] = Array.from({ length: 6 }, (_, i) => ({
    id: id(200 + i),
    kind: "video",
    items: [
      i % 2
        ? {
            id: id(210 + i),
            kind: "image",
            range: range(0, 30),
            assetId: GREY,
            transform,
            keyframes,
          }
        : {
            id: id(210 + i),
            kind: "video",
            range: range(0, 30),
            source: { kind: "asset", assetId: BOX },
            sourceIn: t(0),
            transform,
            gainMilliDecibels: 0,
            keyframes,
          },
    ],
  }));
  const p = project(tracks);
  p.assets.push({ id: BOX, name: "box", path: boxClip, media: "video" });
  p.assets.push({ id: GREY, name: "grey", path: join(fxDir, "grey.png"), media: "image" });
  const run = spyOn(ffmpeg, "runFfmpeg");
  const spawn = spyOn(Bun, "spawn");
  try {
    const out = join(fxDir, "long-graph.mp4");
    await render(p, SEQ, { quality: "draft", outPath: out, toolsDir, log });
    const args = run.mock.calls.at(-1)![1];
    expect(args[args.indexOf("-filter_complex") + 1]!.length).toBeGreaterThan(32_767);
    expect(spawn.mock.calls.some(([argv]) => String(argv).includes("-filter_complex_script"))).toBe(
      true,
    );
    const info = await probeMedia(tools.ffprobe, out);
    expect(info.video).toMatchObject({ width: 160, height: 90 });
  } finally {
    run.mockRestore();
    spawn.mockRestore();
  }
}, 30_000);
