// Tilts flat layers in 3D: they are painted once as a picture, which Skottie (inside the canvas
// package) turns in true perspective at twice the size, then it is shrunk 2:1. One on a drum is bent
// pixel by pixel instead (render-graphics-bend.ts).
import {
  type Canvas,
  createCanvas,
  ImageData,
  LottieAnimation,
  PngFilter,
  type SKRSContext2D,
} from "@napi-rs/canvas";
import {
  type BentMatrix,
  boxCorners,
  countText,
  everBlurs,
  hasGradient,
  isBent,
  isBentMatrix,
  isPanel,
  layerBounds,
  morphForms,
  outlineOnScreen,
  type OverlayItem,
  type Panel,
  type PanelDrawer,
  panelMagnification,
  panelMatrix,
  type PanelMatrix,
  planeOf,
  type TexturePaint,
  transformAt,
} from "@ummea/core";
import { bendPixels, bentBox, bentSight } from "./render-graphics-bend";
import { drawnBox, type Rect } from "./render-graphics-blur";
import { focusMargin } from "./render-graphics-focus";
import type { LottieAt } from "./render-graphics-items";
import { cleared } from "./render-graphics-paint";

type PanelItem = Panel["item"];
type Layer = Panel["layers"][number];
export type Mat3 = ReturnType<typeof planeOf>;

const SUPERSAMPLE = 2;
// Clear border, so Skottie's own sampling softens the picture's edge.
const BORDER = 4;
// The longest side every graphics card takes, and the most pixels: a wide title gets more of its length.
const MAX_SIDE = 8192;
const MAX_PIXELS = 4096 * 4096;
const PROBE_SIDE = 1024;
export const PICTURE_BYTES = 256 * 1024 * 1024;
// Poses are fixed when Skottie loads a picture, so this many are loaded with it: a load costs 50 ms or
// more however few it holds.
const POSES_AHEAD = 2_000;
const TILTED_BYTES = 64 * 1024 * 1024;

// The largest scale at which a picture of this area, border included, keeps within both limits.
function largestScale(width: number, height: number): number {
  // Its sides are rounded up to whole pixels.
  const border = 2 * BORDER + 1;
  const sides = border * (width + height);
  const spare = MAX_PIXELS - border * border;
  const byPixels = (2 * spare) / (sides + Math.sqrt(sides * sides + 4 * width * height * spare));
  return Math.min((MAX_SIDE - border) / Math.max(width, height), byPixels);
}

type Area = { x: number; y: number; width: number; height: number };
// The size of a painted picture and what it shows of the item, in item pixels.
export type Flat = { width: number; height: number; scale: number; area: Area; margin: number };
type Picture = Flat & {
  // As Skottie takes it, or its own pixels for a drum.
  png: string;
  pixels: Uint8Array | undefined;
  bytes: number;
  poses: Map<string, number>;
  animation: LottieAnimation | undefined;
};
type Tilted = { key: string; canvas: Canvas; box: Rect };

const around = (points: readonly (readonly [number, number])[], grow = 0): Area => {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x, y] = [Math.min(...xs) - grow, Math.min(...ys) - grow];
  return { x, y, width: Math.max(...xs) + grow - x, height: Math.max(...ys) + grow - y };
};
const cornersOf = ({ x, y, width, height }: Area): [number, number][] => [
  [x, y],
  [x + width, y],
  [x + width, y + height],
  [x, y + height],
];
const union = (areas: readonly Area[]) => around(areas.flatMap(cornersOf));

// Room for a layer and its shadow. Text can run past its box, by less than `slack`.
function roomFor(layer: Layer, width: number, height: number, slack: number, morph = 0): Area {
  const box = layerBounds(layer, width, height, morph);
  const shadow = "shadow" in layer ? layer.shadow : undefined;
  const reach = shadow
    ? ((2 * shadow.blurPermille +
        Math.max(Math.abs(shadow.offsetXPermille), Math.abs(shadow.offsetYPermille))) *
        height) /
      1000
    : 0;
  const bottom = Math.max(box.y + box.height, slack ? height : 0) + slack;
  const grown = {
    x: box.x - slack,
    y: box.y - slack,
    width: box.width + 2 * slack,
    height: bottom - box.y + slack,
  };
  // Turned about the box's middle, which the grown one doesn't share.
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const [w, h] = [
    Math.max(cx - grown.x, grown.x + grown.width - cx),
    Math.max(cy - grown.y, grown.y + grown.height - cy),
  ];
  const about = { x: cx - w, y: cy - h, width: 2 * w, height: 2 * h };
  return around(boxCorners(layer, about), reach);
}

// Rounded up to quarter steps of two, so copies and nearly equal items share a picture.
const stepUp = (scale: number) => 2 ** (Math.ceil(4 * Math.log2(scale) - 1e-9) / 4);

type Pose = { turn: [number, number, number]; spin: number; size: number[]; at: number[] };

// Splits a plane's matrix (picture pixels to screen) into what Skottie takes: a spin of the picture,
// a stretch, then a turn in space and a position before a camera `distance` from the frame's middle.
export function poseFor(m: Mat3, width: number, height: number, distance: number): Pose | null {
  const inSpace = (i: number) => [
    m[i]! - (width / 2) * m[6 + i]!,
    m[3 + i]! - (height / 2) * m[6 + i]!,
    distance * m[6 + i]!,
  ];
  const [u, v, at] = [inSpace(0), inSpace(1), inSpace(2)] as [number[], number[], number[]];
  const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const [uu, vv, uv] = [dot(u, u), dot(v, v), dot(u, v)];
  const even = Math.abs(uu - vv) + Math.abs(2 * uv) <= 1e-9 * (uu + vv);
  const angle = even ? 0 : Math.atan2(2 * uv, uu - vv) / 2;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const a = u.map((n, i) => n * cos + v[i]! * sin);
  const b = v.map((n, i) => n * cos - u[i]! * sin);
  const [sizeA, sizeB] = [Math.sqrt(dot(a, a)), Math.sqrt(dot(b, b))];
  if (!(sizeA > 0 && sizeB > 0)) return null;
  const [p, q] = [a.map((n) => n / sizeA), b.map((n) => n / sizeB)] as [number[], number[]];
  const normal = [
    p[1]! * q[2]! - p[2]! * q[1]!,
    p[2]! * q[0]! - p[0]! * q[2]!,
    p[0]! * q[1]! - p[1]! * q[0]!,
  ];
  // Skottie turns Z, then Y, then X. Side-on to the camera, X and Z are the same turn.
  const side = Math.min(1, Math.max(-1, normal[0]!));
  const sideOn = Math.abs(side) > 1 - 1e-12;
  const degrees = (radians: number) => (radians * 180) / Math.PI;
  return {
    turn: [
      sideOn ? 0 : degrees(Math.atan2(-normal[1]!, normal[2]!)),
      degrees(Math.asin(side)),
      degrees(sideOn ? Math.atan2(p[1]!, q[1]!) : Math.atan2(-q[0]!, p[0]!)),
    ],
    spin: degrees(-angle),
    size: [100 * sizeA, 100 * sizeB, 100],
    at: [width / 2 + at[0]!, height / 2 + at[1]!, at[2]! - distance],
  };
}

const NO_TURN = { rx: { k: 0 }, ry: { k: 0 }, or: { k: [0, 0, 0] }, o: { k: 100 } };
const LAYER = { ddd: 1, sr: 1, ip: 0, op: 1e6, st: 0, bm: 0 };

// The picture as a one-layer 3D Lottie with one held key per pose: frame n draws pose n. Skottie draws
// nothing outside its page, so that includes the margin.
function load(picture: Picture, poses: readonly Pose[], frameWidth: number, frameHeight: number) {
  const distance = 2 * frameHeight;
  const width = frameWidth + 2 * picture.margin;
  const height = frameHeight + 2 * picture.margin;
  const key = (of: (pose: Pose) => number[]) =>
    poses.length === 1
      ? { a: 0, k: of(poses[0]!) }
      : { a: 1, k: poses.map((pose, t) => ({ t, s: of(pose), h: 1 })) };
  const camera = {
    ...LAYER,
    ind: 1,
    ty: 13,
    pe: { k: distance },
    // Skottie's camera sits one pixel further back than told.
    ks: { ...NO_TURN, rz: { k: 0 }, p: { k: [width / 2, height / 2, 1 - distance] } },
  };
  const image = {
    ...LAYER,
    ind: 2,
    ty: 2,
    refId: "picture",
    parent: 3,
    ks: {
      ...NO_TURN,
      rz: key((p) => [p.spin]),
      p: { k: [0, 0, 0] },
      a: { k: [0, 0, 0] },
      s: { k: [100, 100, 100] },
    },
  };
  const pose = {
    ...LAYER,
    ind: 3,
    ty: 3,
    ks: {
      o: { k: 100 },
      or: { k: [0, 0, 0] },
      rx: key((p) => [p.turn[0]]),
      ry: key((p) => [p.turn[1]]),
      rz: key((p) => [p.turn[2]]),
      p: key((p) => p.at),
      a: { k: [0, 0, 0] },
      s: key((p) => p.size),
    },
  };
  const { png: p, width: w, height: h } = picture;
  return LottieAnimation.loadFromData(
    JSON.stringify({
      v: "5.7.0",
      fr: 30,
      ip: 0,
      op: Math.max(2, poses.length),
      w: width,
      h: height,
      ddd: 1,
      assets: [{ id: "picture", w, h, u: "", p, e: 1 }],
      layers: [camera, image, pose],
    }),
  );
}

export type PanelPictures = ReturnType<typeof panelPictures>;

// Paints flat layers as the picture to tilt, and says where it lands on screen.
export function panelPictures(
  width: number,
  height: number,
  lottieAt: LottieAt,
  fill: TexturePaint,
  // Room kept around the frame besides, for light from out there.
  outside = 0,
) {
  const wanted = new Map<string, number>();
  const texts = new WeakMap<Layer, string>();
  const flat = createCanvas(1, 1);

  const scaleFor = (item: PanelItem) => {
    let scale = wanted.get(item.id);
    if (scale === undefined) {
      const most = panelMagnification(item, width, height);
      scale = stepUp(SUPERSAMPLE * (most > 0 ? most : 1));
      wanted.set(item.id, scale);
    }
    return scale;
  };
  const textOf = (layer: Layer) => {
    let text = texts.get(layer);
    if (text === undefined) texts.set(layer, (text = JSON.stringify(layer)));
    return text;
  };
  // Past the frame, for the camera's blur to carry in.
  const marginFor = (item: PanelItem) => outside + (everBlurs(item) ? focusMargin(height) : 0);
  const keyOf = (panel: Panel) => {
    const { item, layers, count, flow, letters, travel, relFrame, matrix, drawing } = panel;
    let key = `${scaleFor(item)}+${marginFor(item)}`;
    if (matrix.bend) key += `(${drawing})`;
    for (const layer of layers) {
      key += textOf(layer);
      if (layer.kind === "text" && layer.count) key += `%${countText(layer.count, count)}`;
      if (layer.kind === "text" && layer.letters) key += `^${letters}`;
      if (layer.kind === "text" && layer.onPath) key += `@${travel}`;
      if (hasGradient(layer)) key += `&${flow}`;
      if (layer.kind === "lottie") key += `~${lottieAt(layer, relFrame)}`;
    }
    return key;
  };

  // What the layers cover: their boxes, and text and shapes as drawn, found on a small copy.
  const areaOf = ({ layers, paint }: Panel): Area | null => {
    const asDrawn = (l: Layer) => l.kind === "text" || l.kind === "shape";
    const boxes = layers.filter((l) => !asDrawn(l)).map((l) => roomFor(l, width, height, 0));
    if (boxes.length === layers.length) return union(boxes);
    const room = union(
      layers.flatMap((l) => {
        // At each form of a morph; the slack holds what lies between them and sharp corners of lines.
        const forms = l.kind === "shape" ? morphForms(l).length : 0;
        return Array.from({ length: forms + 1 }, (_, n) =>
          roomFor(l, width, height, asDrawn(l) ? 1.5 * height : 0, n * 1000),
        );
      }),
    );
    const scale = Math.min(1, PROBE_SIDE / Math.max(room.width, room.height));
    const [w, h] = [Math.ceil(room.width * scale), Math.ceil(room.height * scale)];
    const ctx = cleared(flat, w, h);
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, -room.x * scale, -room.y * scale);
    paint(ctx, scale, fill);
    ctx.restore();
    const drawn = drawnBox(flat.data(), w, h);
    if (drawn)
      boxes.push({
        x: room.x + drawn.x / scale,
        y: room.y + drawn.y / scale,
        width: drawn.w / scale,
        height: drawn.h / scale,
      });
    return boxes.length ? union(boxes) : null;
  };

  // The canvas is used again for the next picture. Null when the layers draw nothing.
  const paint = (panel: Panel): (Flat & { canvas: Canvas }) | null => {
    const area = areaOf(panel);
    if (!area) return null;
    const scale = Math.min(scaleFor(panel.item), largestScale(area.width, area.height));
    const w = Math.max(1, Math.ceil(area.width * scale - 1e-6)) + 2 * BORDER;
    const h = Math.max(1, Math.ceil(area.height * scale - 1e-6)) + 2 * BORDER;
    const ctx = cleared(flat, w, h);
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, BORDER - area.x * scale, BORDER - area.y * scale);
    panel.paint(ctx, scale, fill);
    ctx.restore();
    return { canvas: flat, width: w, height: h, scale, area, margin: marginFor(panel.item) };
  };

  // Item pixels to the page, made to start from the picture's own pixels.
  const planeFrom = ({ scale, area, margin }: Flat, matrix: PanelMatrix): Mat3 => {
    const m = planeOf(matrix);
    const [x, y] = [area.x - BORDER / scale, area.y - BORDER / scale];
    const row = (i: number) =>
      [m[i]! / scale, m[i + 1]! / scale, m[i]! * x + m[i + 1]! * y + m[i + 2]!] as const;
    const depth = row(6);
    const onPage = (i: number) =>
      row(i).map((n, k) => n + margin * depth[k]!) as [number, number, number];
    return [...onPage(0), ...onPage(3), ...depth];
  };

  // From the frame's pixels to those of a picture on a drum.
  const sightFrom = ({ scale, area }: Flat, matrix: BentMatrix) =>
    bentSight(matrix, {
      scale,
      left: BORDER - area.x * scale,
      top: BORDER - area.y * scale,
      middle: [area.x + area.width / 2, area.y + area.height / 2],
    });

  // The whole pixels the tilted picture can touch.
  const boxOf = ({ area, scale, margin }: Flat, matrix: PanelMatrix): Rect | null => {
    const grow = BORDER / scale;
    const outline = cornersOf(around(cornersOf(area), grow));
    if (isBentMatrix(matrix)) {
      const [w, h] = [width + 2 * margin, height + 2 * margin];
      return bentBox(outline, matrix, { x: -margin, y: -margin, w, h });
    }
    const shown = outlineOnScreen(outline, matrix);
    if (!shown.length) return null;
    const seen = around(shown, 1);
    const x = Math.max(-margin, Math.floor(seen.x));
    const y = Math.max(-margin, Math.floor(seen.y));
    const w = Math.min(width + margin, Math.ceil(seen.x + seen.width)) - x;
    const h = Math.min(height + margin, Math.ceil(seen.y + seen.height)) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  };

  return { keyOf, textOf, paint, planeFrom, sightFrom, boxOf };
}

// shown: the items on screen now. timesAhead: when an item is drawn from now on, soonest first. A pose
// they miss is loaded when it is drawn and gives the same pixels, only slower.
export function panelPainter(
  width: number,
  height: number,
  { keyOf, textOf, paint, planeFrom, sightFrom, boxOf }: PanelPictures,
  shown: () => readonly OverlayItem[],
  timesAhead: (item: PanelItem) => Iterable<number>,
): { draw: PanelDrawer; cover: PanelDrawer } {
  const pictures = new Map<string, Picture | null>();
  const tilted = new Map<string, Tilted>();
  const large = createCanvas(1, 1);

  const paintPicture = (panel: Panel): Picture | null => {
    const made = paint(panel);
    if (!made) return null;
    const { canvas, ...flat } = made;
    if (panel.matrix.bend) {
      const pixels = new Uint8Array(canvas.data());
      const bytes = pixels.length;
      return { ...flat, png: "", pixels, bytes, poses: new Map(), animation: undefined };
    }
    const png = canvas.toBuffer("image/png", { compressionLevel: 1, filters: PngFilter.None });
    return {
      ...flat,
      png: `data:image/png;base64,${png.toString("base64")}`,
      pixels: undefined,
      bytes: flat.width * flat.height * 4 + png.length * 2,
      poses: new Map(),
      animation: undefined,
    };
  };

  const pictureFor = (key: string, panel: Panel): Picture | null => {
    let picture = pictures.get(key);
    if (picture === undefined) picture = paintPicture(panel);
    // Moved to the end: the longest unused go first.
    pictures.delete(key);
    pictures.set(key, picture);
    let bytes = 0;
    for (const p of pictures.values()) bytes += p?.bytes ?? 0;
    for (const [old, p] of pictures) {
      if (bytes <= PICTURE_BYTES || old === key) break;
      bytes -= p?.bytes ?? 0;
      pictures.delete(old);
    }
    return picture;
  };

  const poseIn = (picture: Picture, matrix: PanelMatrix) =>
    poseFor(
      planeFrom(picture, matrix),
      width + 2 * picture.margin,
      height + 2 * picture.margin,
      2 * height,
    );
  const poseKey = (matrix: PanelMatrix) =>
    matrix.bend ? JSON.stringify(matrix) : planeOf(matrix).join(",");

  const textsOf = (layers: readonly Layer[]) => layers.map(textOf).join();
  const loadPoses = (picture: Picture, { layers, matrix }: Panel) => {
    const poses: Pose[] = [];
    picture.poses = new Map();
    const add = (m: PanelMatrix) => {
      const key = poseKey(m);
      const pose = picture.poses.has(key) ? null : poseIn(picture, m);
      if (!pose) return;
      picture.poses.set(key, poses.length);
      poses.push(pose);
    };
    add(matrix);
    // Every item drawing this picture, or copies of one would keep reloading it for each other.
    const run = textsOf(layers);
    const sharing = shown().filter(
      (i) => isPanel(i) && !isBent(i) && textsOf(i.layers).includes(run),
    );
    for (const item of sharing as PanelItem[]) {
      let left = Math.ceil(POSES_AHEAD / sharing.length);
      for (const at of timesAhead(item)) {
        if (left-- <= 0) break;
        add(panelMatrix(item, transformAt(item, at), at, width, height));
      }
    }
    picture.animation = poses.length ? load(picture, poses, width, height) : undefined;
  };

  // One canvas per run of layers, so a panel holding still under something moving is tilted once.
  const slotFor = (id: string, { w, h }: Rect): Canvas => {
    let canvas = tilted.get(id)?.canvas;
    tilted.delete(id);
    let bytes = w * h * 4;
    for (const { box } of tilted.values()) bytes += box.w * box.h * 4;
    for (const [oldest, { canvas: freed, box }] of tilted) {
      if (bytes <= TILTED_BYTES) break;
      bytes -= box.w * box.h * 4;
      tilted.delete(oldest);
      canvas ??= freed;
    }
    return canvas ?? createCanvas(1, 1);
  };

  const tilt = (panel: Panel, pictureKey: string, picture: Picture): Tilted | null => {
    const pose = poseKey(panel.matrix);
    const id = `${panel.item.id}:${panel.from}`;
    const key = `${pose}|${pictureKey}`;
    const known = tilted.get(id);
    if (known?.key === key) return known;
    const box = boxOf(picture, panel.matrix);
    if (!box) return null;
    const keep = (paintOn: (c: SKRSContext2D) => void): Tilted => {
      const canvas = slotFor(id, box);
      paintOn(cleared(canvas, box.w, box.h));
      const made = { key, canvas, box };
      tilted.set(id, made);
      return made;
    };
    if (isBentMatrix(panel.matrix)) {
      const sight = sightFrom(picture, panel.matrix);
      if (!sight) return null;
      const { pixels: data, width: w, height: h } = picture;
      const bent = bendPixels({ data: data!, width: w, height: h }, sight, box);
      return keep((c) => c.putImageData(new ImageData(bent, box.w, box.h), 0, 0));
    }
    if (!picture.poses.has(pose)) loadPoses(picture, panel);
    const frame = picture.poses.get(pose);
    if (frame === undefined || !picture.animation) return null;
    const k = SUPERSAMPLE;
    const lctx = cleared(large, box.w * k, box.h * k);
    picture.animation.seekFrame(frame);
    picture.animation.render(lctx, {
      x: -(box.x + picture.margin) * k,
      y: -(box.y + picture.margin) * k,
      width: (width + 2 * picture.margin) * k,
      height: (height + 2 * picture.margin) * k,
    });
    return keep((sctx) => {
      // At exactly 2:1 this averages each two by two pixels; "high" gives the same, far slower.
      sctx.imageSmoothingEnabled = true;
      sctx.imageSmoothingQuality = "low";
      sctx.drawImage(large, 0, 0, box.w, box.h);
    });
  };

  return {
    draw: (ctx, panel) => {
      if (ctx.globalAlpha === 0) return;
      const key = keyOf(panel);
      const picture = pictureFor(key, panel);
      const made = picture && tilt(panel, key, picture);
      if (made) (ctx as SKRSContext2D).drawImage(made.canvas, made.box.x, made.box.y);
    },
    // Fills all the panel could touch, without tilting it.
    cover: (ctx, panel) => {
      const picture = pictureFor(keyOf(panel), panel);
      const box = picture && boxOf(picture, panel.matrix);
      if (!box) return;
      ctx.fillStyle = "#808080";
      ctx.fillRect(box.x, box.y, box.w, box.h);
    },
  };
}
