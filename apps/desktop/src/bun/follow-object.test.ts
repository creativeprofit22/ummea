import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Runner } from "./analyse";
import {
  createFollower,
  followObject,
  frameList,
  matchTable,
  turningPoints,
} from "./follow-object";

const tmpDir = mkdtempSync(join(tmpdir(), "ummea-follow-"));
afterAll(() => rmSync(tmpDir, { recursive: true, force: true }));

type Rgb = [number, number, number];
type Disc = { x: number; y: number; r: number; colour: Rgb };
const W = 240;
const H = 180;
const DARK: Rgb = [20, 24, 30];
const LIGHT: Rgb = [240, 238, 230];
const RED: Rgb = [220, 50, 40];
const hex = (c: Rgb) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

// Each frame is a flat ground with discs painted in order, written where FFmpeg would write it.
function movie(ground: Rgb, frames: Disc[][]): Runner {
  return async (_exe, args) => {
    const all = new Uint8Array(W * H * 3 * frames.length);
    for (let i = 0; i < all.length; i += 3) all.set(ground, i);
    frames.forEach((discs, f) => {
      for (const { x, y, r, colour } of discs)
        for (let j = Math.max(0, Math.floor(y - r)); j < Math.min(H, y + r); j++)
          for (let i = Math.max(0, Math.floor(x - r)); i < Math.min(W, x + r); i++)
            if (Math.hypot(i + 0.5 - x, j + 0.5 - y) <= r)
              all.set(colour, (f * H + j) * W * 3 + i * 3);
    });
    writeFileSync(args.at(-1)!, all);
  };
}

async function follow(ground: Rgb, colour: Rgb, frames: Disc[][], outFrame = frames.length) {
  const text = await followObject({
    ffmpeg: "ffmpeg",
    source: {
      path: join(tmpDir, "in.mp4"),
      name: "in.mp4",
      size: { width: W, height: H },
      fps: 24,
    },
    range: { inFrame: 0, outFrame },
    region: { x: 0, y: 0, width: W, height: H },
    colour: hex(colour),
    rgb: colour,
    tolerance: 30,
    tmpDir,
    run: movie(ground, frames),
  });
  const [head, table] = text.split("frame x y w h dx dy\n");
  const rows = table!.split("\n").map((line) => line.split(" ").map(Number));
  // Back to pixels: frame, x, y, w, h.
  const px = rows.map(([f, x, y, w, h]) => ({
    frame: f!,
    x: (x! * W) / 1000,
    y: (y! * H) / 1000,
    w: (w! * W) / 1000,
    h: (h! * H) / 1000,
  }));
  return { text, head: head!, px, turns: head!.match(/^Turns: (.*)\.$/m)![1]! };
}

const times = <T>(n: number, make: (f: number) => T) =>
  Array.from({ length: n }, (_, f) => make(f));
const nearAll = (px: { frame: number; x: number; y: number }[], path: Disc[]) => {
  for (const p of px) {
    expect(Math.abs(p.x - path[p.frame]!.x)).toBeLessThan(0.6);
    expect(Math.abs(p.y - path[p.frame]!.y)).toBeLessThan(0.6);
  }
};

describe("followObject", () => {
  test("a dark object thrown over light ground: one top, one landing, then rest", async () => {
    const path = times(30, (f) => ({
      x: 40 + 5 * Math.min(f, 20),
      y: f < 20 ? 150 - 100 * (1 - ((f - 10) / 10) ** 2) : 150,
      r: 9,
      colour: DARK,
    }));
    const { px, turns, head } = await follow(
      LIGHT,
      DARK,
      path.map((d) => [d]),
    );
    expect(px).toHaveLength(30);
    nearAll(px, path);
    expect(turns).toBe("top 10, lands and rests 20");
    expect(head).not.toContain("Not found");
  });

  test("a light object on dark ground bounces twice, and reads as three landings", async () => {
    // Heights above the floor: a fall, a hop of 40 px and one of 12 px, then still.
    const hop = (f: number, from: number, n: number, high: number) =>
      high * (1 - ((f - from - n / 2) / (n / 2)) ** 2);
    const height = (f: number) => {
      if (f <= 8) return 120 * (1 - (f / 8) ** 2);
      if (f <= 18) return hop(f, 8, 10, 40);
      return f <= 24 ? hop(f, 18, 6, 12) : 0;
    };
    const path = times(36, (f) => ({ x: 120, y: 160 - height(f), r: 8, colour: LIGHT }));
    const { px, turns, text } = await follow(
      DARK,
      LIGHT,
      path.map((d) => [d]),
    );
    nearAll(px, path);
    expect(turns).toBe("lands 8, top 13, lands 18, top 21, lands and rests 24");
    // dx dy are from the last frame seen, so frame 0 is 120 px (667 permille) higher.
    expect(text.split("\n").find((line) => line.startsWith("0 "))).toEndWith(" 0 -667");
    expect(text).toEndWith(" 0 0");
  });

  test("a growing object keeps its centre and gives its size", async () => {
    const path = times(20, (f) => ({ x: 100, y: 90, r: 3 + 3 * f, colour: RED }));
    const { px, turns, head } = await follow(
      LIGHT,
      RED,
      path.map((d) => [d]),
    );
    expect(px).toHaveLength(20);
    nearAll(px, path);
    expect(Math.abs(px[19]!.w - 120)).toBeLessThan(1.5);
    expect(Math.abs(px[0]!.w - 6)).toBeLessThan(1.5);
    expect(turns).toBe("rests 0");
    expect(head).not.toContain("Not found");
  });

  test("two objects of one colour cross: it stays on its own and names the shared frames", async () => {
    const mine = times(40, (f) => ({ x: 20 + 5 * f, y: 88, r: 11, colour: RED }));
    const other = times(40, (f) => ({ x: 215 - 5 * f, y: 92, r: 10, colour: RED }));
    const { px, head } = await follow(
      DARK,
      RED,
      mine.map((d, f) => [d, other[f]!]),
    );
    nearAll(px, mine);
    expect(px[0]!.frame).toBe(0);
    expect(px.at(-1)!.frame).toBe(39);
    const missing = times(40, (f) => f).filter((f) => !px.some((p) => p.frame === f));
    expect(missing.length).toBeGreaterThan(1);
    expect(missing.length).toBeLessThan(9);
    expect(head).toContain(`touched another object of the same colour: ${frameList(missing)}.`);
    expect(head).toContain("Picked up again by size and direction");
    expect(head).toContain("about as large; the largest was followed");
  });

  test("an object that joins another for good is reported lost, not guessed", async () => {
    const frames = times(30, (f) => [
      { x: Math.min(20 + 8 * f, 150), y: 90, r: 12, colour: RED },
      { x: 165, y: 90, r: 11, colour: RED },
    ]);
    const { px, head } = await follow(DARK, RED, frames);
    expect(px.at(-1)!.frame).toBeLessThan(18);
    expect(head).toContain("could not be told apart again, so following stopped there");
    expect(head).toMatch(/^Not found: \d+-29\.$/m);
  });

  test("an object that leaves is not swapped for one that stays", async () => {
    const frames = times(30, (f) => [
      ...(f < 14 ? [{ x: 60, y: 60 + 2 * f, r: 12, colour: RED }] : []),
      { x: 110, y: 90, r: 10, colour: RED },
    ]);
    const { px, head } = await follow(DARK, RED, frames);
    expect(px.map((p) => p.frame)).toEqual(times(14, (f) => f));
    expect(head).toContain("Not found: 14-29.");
  });

  test("a hidden object is picked up again, and one cut by the edge is marked", async () => {
    const path = times(40, (f) => ({ x: 20 + 6 * f, y: 90, r: 10, colour: RED }));
    const frames = path.map((d) => [d, { x: 120, y: 90, r: 25, colour: LIGHT }]);
    const { px, head } = await follow(DARK, RED, frames);
    const hidden = px.filter((p) => p.x > 100 && p.x < 140);
    expect(hidden).toEqual([]);
    expect(px.some((p) => p.x > 170)).toBe(true);
    expect(head).toMatch(/Cut by the region's edge.*: 35-3\d\./);
  });

  test("a stray mark before the object appears is dropped", async () => {
    const frames = times(20, (f) =>
      f < 2
        ? [{ x: 200, y: 20, r: 2, colour: RED }]
        : [{ x: 40 + 3 * f, y: 120, r: 12, colour: RED }],
    );
    const { px, head } = await follow(DARK, RED, frames);
    expect(px[0]!.frame).toBe(2);
    expect(head).toContain("Not found: 0-1.");
  });

  test("the longest range stays under 10,000 characters", async () => {
    const frames = times(240, (f) => [
      { x: 120 + 100 * Math.sin(f / 7), y: 90 + 70 * Math.cos(f / 5), r: 8, colour: RED },
    ]);
    const { text, px } = await follow(DARK, RED, frames);
    expect(px).toHaveLength(240);
    expect(text.length).toBeLessThan(10_000);
  });

  test("errors name the fix, and a source that ends early says where", async () => {
    const still = times(5, () => [{ x: 50, y: 50, r: 8, colour: RED }]);
    await expect(follow(DARK, RED, still, 241)).rejects.toThrow(
      "range holds 241 frames; the limit is 240. Pass a shorter range.",
    );
    await expect(follow(DARK, RED, still, 1)).rejects.toThrow("Pass at least 2 frames.");
    await expect(follow(DARK, LIGHT, still)).rejects.toThrow(
      `No ${hex(LIGHT)} object in the region on frames 0-4.`,
    );
    await expect(follow(DARK, RED, [], 5)).rejects.toThrow("No frame 0 in in.mp4.");
    expect((await follow(DARK, RED, still, 9)).head).toContain("in.mp4 ends at frame 4.");
  });
});

test("a 4x4 object is found in a frame read near the size limit", () => {
  const [width, height] = [1333, 750];
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < rgb.length; i += 3) rgb.set(DARK, i);
  for (let y = 300; y < 304; y++) for (let x = 600; x < 604; x++) rgb.set(RED, (y * width + x) * 3);
  const follower = createFollower({ width, height, table: matchTable(RED, 30) });
  follower.push(rgb);
  expect(follower.result().seen[0]).toMatchObject({ x: 602, y: 302, w: 4, h: 4, area: 16 });
});

test("a miss in a shrunk region also suggests a smaller region", async () => {
  const size = { width: 1920, height: 1080 };
  const miss = followObject({
    ffmpeg: "ffmpeg",
    source: { path: join(tmpDir, "in.mp4"), name: "in.mp4", size, fps: 24 },
    range: { inFrame: 0, outFrame: 2 },
    region: { x: 0, y: 0, ...size },
    colour: hex(RED),
    rgb: RED,
    tolerance: 30,
    tmpDir,
    run: async (_exe, args) => writeFileSync(args.at(-1)!, new Uint8Array(1333 * 750 * 3 * 2)),
  });
  await expect(miss).rejects.toThrow("try a smaller region");
});

test("a frames file that can't be read isn't reported as a missing frame", async () => {
  const followed = (run: Runner) =>
    followObject({
      ffmpeg: "ffmpeg",
      source: {
        path: join(tmpDir, "in.mp4"),
        name: "in.mp4",
        size: { width: W, height: H },
        fps: 24,
      },
      range: { inFrame: 0, outFrame: 2 },
      region: { x: 0, y: 0, width: W, height: H },
      colour: hex(RED),
      rgb: RED,
      tolerance: 30,
      tmpDir,
      run,
    }).then(String, String);
  expect(await followed(async () => {})).toContain("No frame 0 in in.mp4");
  const unreadable = await followed(async (_exe, args) => void mkdirSync(args.at(-1)!));
  expect(unreadable).toContain("Error");
  expect(unreadable).not.toContain("No frame");
});

// Two frames of one 40x40 block, `step` pixels further right in the second.
function blocks(width: number, height: number, step: number): Runner {
  return async (_exe, args) => {
    const all = new Uint8Array(width * height * 3 * 2);
    for (const f of [0, 1])
      for (let y = 100; y < 140; y++)
        for (let x = 100 + f * step; x < 140 + f * step; x++)
          all.set(RED, ((f * height + y) * width + x) * 3);
    writeFileSync(args.at(-1)!, all);
  };
}

describe("the report", () => {
  const size = { width: 1920, height: 1080 };
  const report = (region: { x: number; y: number; width: number; height: number }, run: Runner) =>
    followObject({
      ffmpeg: "ffmpeg",
      source: {
        path: join(tmpDir, "in.mp4"),
        name: "in.mp4",
        size,
        fps: 24,
        offset: 100,
        timelineFps: 30,
      },
      range: { inFrame: 110, outFrame: 113 },
      region,
      colour: hex(RED),
      rgb: RED,
      tolerance: 30,
      tmpDir,
      run,
    });

  test("places a region inside the frame and names the sequence's own rate", async () => {
    const region = { x: 480, y: 270, width: 400, height: 300 };
    expect((await report(region, blocks(400, 300, 48))).split("\n")).toEqual([
      "in.mp4 frames 110-111 at 24 fps. Permille of the frame: x y centre, w h size; dx dy from the last frame seen.",
      "Turns: none.",
      "in.mp4 ends at frame 111.",
      "The sequence runs at 30 fps: multiply frame counts by 1.25 for its keys.",
      "frame x y w h dx dy",
      "110 312.5 361.1 20.8 37 -25 0",
      "111 337.5 361.1 20.8 37 0 0",
    ]);
  });

  test("a shrunk region is scaled back to the frame and says so", async () => {
    const lines = (await report({ x: 0, y: 0, ...size }, blocks(1333, 750, 0))).split("\n");
    expect(lines).toContain("The region was read at 1333x750; a smaller region is more exact.");
    expect(lines.at(-1)).toBe("111 90 160 30 53.3 0 0");
  });

  test("more than 40 turns are counted, not listed", async () => {
    const frames = times(120, (f) => [{ x: 120, y: f % 4 < 2 ? 80 : 100, r: 8, colour: RED }]);
    const { turns } = await follow(DARK, RED, frames);
    expect(turns.split(", ")).toHaveLength(40);
    expect(turns).toMatch(/ and \d+ more$/);
  });
});

describe("turningPoints", () => {
  const samples = (y: number[]) => y.map((v, frame) => ({ frame, x: 0, y: v }));

  test("a smooth float slows into the bottom, so it is not a landing", () => {
    const float = times(48, (f) => 500 - 100 * Math.cos((f * Math.PI) / 12));
    expect(turningPoints(samples(float)).map((t) => `${t.name} ${t.frame}`)).toEqual([
      "bottom 12",
      "top 24",
      "bottom 36",
    ]);
  });

  test("a landing just before the range ends is still named, but not a fall cut short", () => {
    const fall = [0, 10, 40, 90, 160, 250];
    expect(turningPoints(samples([...fall, 250, 250]))).toEqual([{ frame: 5, name: "lands" }]);
    expect(turningPoints(samples(fall))).toEqual([]);
  });

  test("wobble under 2 px is ignored; sideways turns are named", () => {
    expect(turningPoints(samples(times(20, (f) => 100 + (f % 2)))).map((t) => t.name)).toEqual([]);
    const sway = times(24, (f) => ({ frame: f, x: 100 * Math.sin((f * Math.PI) / 8), y: 0 }));
    expect(turningPoints(sway).map((t) => `${t.name} ${t.frame}`)).toEqual([
      "rightmost 4",
      "leftmost 12",
      "rightmost 20",
    ]);
  });

  test("a rest is named once, with the turn that led into it", () => {
    const named = (y: number[]) =>
      turningPoints(samples(y)).map((turn) => `${turn.name} ${turn.frame}`);
    const hold = (y: number) => times(8, () => y);
    const slowing = [100, 140, 170, 190, 200, 205, 207, ...hold(207.5)];
    expect(named([100, 110, 130, 160, 200, ...hold(250)])).toEqual(["lands and rests 5"]);
    expect(named(slowing)).toEqual(["rests 6"]);
    expect(named([...slowing, 190, 160, 120])).toEqual(["bottom and rests 6", "moves off 14"]);
    expect(named([200, 160, 130, 110, 102, ...hold(100), 110, 130, 160])).toEqual([
      "top and rests 5",
      "moves off 12",
    ]);
    expect(named([...hold(100), 110, 130, 160, 200])).toEqual(["rests 0", "moves off 7"]);
  });
});

test("frameList joins runs", () => {
  expect(frameList([3, 7, 8, 9, 12])).toBe("3, 7-9, 12");
});
