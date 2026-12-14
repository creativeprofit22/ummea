// Video and image items as FFmpeg overlay chains, including keyed (animated) transforms.
import { keyframeExpression, keyframeRuns } from "./keyframes";
import { between, frameRanges, permille, quote, seconds } from "./render-format";
import type { RenderQuality } from "./render-plan";
import type { ImageItem, Keyframe, Transform, TransformProperty, VideoItem } from "./timeline";

const isDefaultGeometry = (t: Transform) =>
  t.positionXPermille === 0 &&
  t.positionYPermille === 0 &&
  t.scaleXPermille === 1000 &&
  t.scaleYPermille === 1000 &&
  t.rotationMilliDegrees === 0;

function overlayCoordinate(axis: "x" | "y", position: number): string {
  const main = axis === "x" ? "main_w" : "main_h";
  const over = axis === "x" ? "overlay_w" : "overlay_h";
  const centred = `(${main}-${over})/2`;
  if (position === 0) return centred;
  return `${centred}${position < 0 ? "-" : "+"}${main}*${permille(Math.abs(position))}`;
}

// Transparent border around a keyed layer: perspective repeats edge pixels outside the frame.
const KEYED_PAD = 2;
// Most distinct held zoom poses that get their own branch (each one more read of the input).
const MAX_HELD = 4;
const GEOMETRY: readonly TransformProperty[] = [
  "positionXPermille",
  "positionYPermille",
  "scaleXPermille",
  "scaleYPermille",
  "rotationMilliDegrees",
];

// One way a keyed item is drawn: on `frames` (item-relative, sorted; null = every frame). A held zoom
// resizes the layer before the RGBA conversion (`zoom`) to a `size` canvas; `filters` run after fps.
type KeyedBranch = {
  frames: number[] | null;
  zoom: string | null;
  size: [number, number] | null;
  filters: string[];
  xy: string;
};

// Keyed video/image layer, split by what each frame needs: held poses (identity included) are a
// plain resize placed on even pixels, as FFmpeg's overlay rounds positions (within 1 px); only
// moving frames run `perspective` with per-frame corners. With more than one branch, each reads its
// own copy of the input and keeps only its frames, so no branch waits on frames held for another.
function keyedBranches(
  keys: readonly Keyframe[],
  t: Transform,
  W: number,
  H: number,
  length: number,
  quality: RenderQuality,
): KeyedBranch[] {
  const P = KEYED_PAD;
  const hw = W / 2 + P;
  const hh = H / 2 + P;
  const moving: number[] = [];
  const held = new Map<string, { values: number[]; frames: number[] }>();
  for (const run of keyframeRuns(keys, GEOMETRY, t, length)) {
    const frames = Array.from({ length: run.end - run.start + 1 }, (_, i) => run.start + i);
    const [, , sx, sy, rot] = run.values as [number, number, number, number, number];
    // Rotated or degenerate holds are rare: they take the per-frame path.
    if (frames.length === 1 || rot !== 0 || sx * W < 2000 || sy * H < 2000) {
      moving.push(...frames);
      continue;
    }
    const id = run.values.join(",");
    const pose = held.get(id) ?? { values: run.values, frames: [] };
    pose.frames.push(...frames);
    held.set(id, pose);
  }
  const isIdentity = (v: number[]) => v[0] === 0 && v[1] === 0 && v[2] === 1000 && v[3] === 1000;
  // Map order is first appearance; the sort is stable, so ties stay deterministic.
  const ranked = [...held.values()]
    .filter((pose) => !isIdentity(pose.values))
    .sort((a, b) => b.frames.length - a.frames.length);
  for (const pose of ranked.slice(MAX_HELD)) moving.push(...pose.frames);
  moving.sort((a, b) => a - b);
  const poses = [...held.values()].filter(
    (pose) => isIdentity(pose.values) || ranked.indexOf(pose) < MAX_HELD,
  );
  const split = poses.length + (moving.length > 0 ? 1 : 0) > 1;
  const whole = (frames: number[]) => (split ? frames : null);
  const branches: KeyedBranch[] = [];
  for (const { values, frames } of poses) {
    if (isIdentity(values)) {
      branches.push({ frames: whole(frames), zoom: null, size: null, filters: [], xy: "x=0:y=0" });
      continue;
    }
    const [px, py, sxp, syp] = values as [number, number, number, number];
    // Even left/top edge (overlay rounds to the chroma grid), size chosen so the far edge lands true.
    const edge = (centre: number, half: number) => {
      const lo = 2 * Math.round((centre - half) / 2);
      return [lo, Math.round(centre + half) - lo] as const;
    };
    const [x, w] = edge(W / 2 + (px * W) / 1000, (W * sxp) / 2000);
    const [y, h] = edge(H / 2 + (py * H) / 1000, (H * syp) / 2000);
    branches.push({
      frames: whole(frames),
      zoom: `scale=w='max(1\\,round(iw*${w}/${W}))':h='max(1\\,round(ih*${h}/${H}))':flags=lanczos`,
      size: [w, h],
      filters: [],
      xy: `x=${x}:y=${y}`,
    });
  }

  if (moving.length > 0) {
    // perspective counts the frames it sees from 1; map that back to the item frame inline, since
    // FFmpeg has only registers 0-9 (keyframeExpression uses 0-8, rotation uses 9).
    let n = "(in-1)";
    if (split) {
      let at = 0;
      let offset = 0;
      const terms: string[] = [];
      for (const [a, b] of frameRanges(moving)) {
        const d = a - at - offset;
        if (d !== 0) terms.push(at === 0 ? String(d) : `gte(in-1,${at})*${d}`);
        offset += d;
        at += b - a + 1;
      }
      n = `(in-1${terms.map((x) => `+${x}`).join("")})`;
    }
    const value = (property: TransformProperty) =>
      keyframeExpression(keys, property, t[property], n);
    const keyed = (property: TransformProperty) => keys.some((k) => k.property === property);
    const term = (property: TransformProperty, factor: number, add = 0): string =>
      keyed(property)
        ? `${add}+(${value(property)})*${factor / 1000}`
        : String(add + (t[property] * factor) / 1000);
    const offX = term("positionXPermille", W, W / 2 + P);
    const offY = term("positionYPermille", H, H / 2 + P);
    const sx = term("scaleXPermille", hw);
    const sy = term("scaleYPermille", hh);
    const rotated = keyed("rotationMilliDegrees") || t.rotationMilliDegrees !== 0;
    const sign = (s: number, e: string) => (s < 0 ? `-(${e})` : `+(${e})`);
    const corner = (su: number, sv: number): [string, string] => {
      if (!rotated) return [`${offX}${sign(su, sx)}`, `${offY}${sign(sv, sy)}`];
      const r = `st(9,(${value("rotationMilliDegrees")})*${Math.PI / 180_000});`;
      return [
        `${r}${offX}${sign(su, `cos(ld(9))*(${sx})`)}${sign(-sv, `sin(ld(9))*(${sy})`)}`,
        `${r}${offY}${sign(su, `sin(ld(9))*(${sx})`)}${sign(sv, `cos(ld(9))*(${sy})`)}`,
      ];
    };
    const corners = [corner(-1, -1), corner(1, -1), corner(-1, 1), corner(1, 1)]
      .map(([x, y], i) => `x${i}=${quote(x)}:y${i}=${quote(y)}`)
      .join(":");
    const interpolation = quality === "draft" ? "linear" : "cubic";
    branches.push({
      frames: whole(moving),
      zoom: null,
      size: null,
      filters: [
        `pad=${W + 2 * P}:${H + 2 * P}:${P}:${P}:color=black@0`,
        "format=gbrap",
        `perspective=${corners}:sense=destination:eval=frame:interpolation=${interpolation}`,
      ],
      xy: `x=-${P}:y=-${P}`,
    });
  }
  return branches;
}

export type VideoContext = {
  W: number;
  H: number;
  rateText: string;
  quality: RenderQuality;
  us: (frames: number) => number;
  input: string[];
  last: string;
};

// Unkeyed layers sit centred, offset by their position.
const unkeyedXy = (t: Transform) =>
  isDefaultGeometry(t)
    ? "x=0:y=0"
    : `x='${overlayCoordinate("x", t.positionXPermille)}':y='${overlayCoordinate("y", t.positionYPermille)}'`;

// Scale and rotation for an unkeyed layer; keyed layers carry them in their branches.
function unkeyedGeometryFilters(t: Transform): string[] {
  const filters: string[] = [];
  if (t.scaleXPermille !== 1000 || t.scaleYPermille !== 1000)
    filters.push(
      `scale=w='max(1\\,round(iw*${permille(t.scaleXPermille)}))':h='max(1\\,round(ih*${permille(t.scaleYPermille)}))':flags=lanczos`,
    );
  if (t.rotationMilliDegrees !== 0)
    filters.push(
      `rotate=angle=${permille(t.rotationMilliDegrees)}*PI/180:ow=rotw(iw):oh=roth(ih):c=black@0`,
    );
  return filters;
}

const opacityFilters = (t: Transform): string[] =>
  t.opacityPermille === 1000 ? [] : [`colorchannelmixer=aa=${permille(t.opacityPermille)}`];

function branchFilters(
  branch: KeyedBranch,
  tail: readonly string[],
  ctx: VideoContext,
  startUs: number,
): string[] {
  const { W, H, rateText } = ctx;
  const [w, h] = branch.size ?? [W, H];
  // Drop unused frames before scaling: fps first, so select's n is the item frame.
  const select = branch.frames
    ? [`fps=${rateText}`, `select=${quote(between(branch.frames))}`]
    : [];
  const everyFrame = branch.frames ? [] : [`fps=${rateText}`];
  return [
    "setpts=PTS-STARTPTS",
    ...select,
    `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos`,
    ...(branch.zoom ? [branch.zoom] : []),
    "format=rgba",
    `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black@0`,
    ...tail,
    ...everyFrame,
    ...branch.filters,
    `setpts=PTS+${seconds(startUs)}/TB`,
  ];
}

// When a branch shows: its own frames, or the item's whole span.
function branchWindow(
  frames: number[] | null,
  startUs: number,
  lenUs: number,
  at: (frame: number) => string,
): string {
  if (!frames) return `enable='gte(t\\,${seconds(startUs)})*lt(t\\,${seconds(startUs + lenUs)})'`;
  const ranges = frameRanges(frames).map(([a, z]) => `between(t,${at(a)},${at(z + 1)})`);
  return `enable=${quote(ranges.join("+"))}`;
}

// One video/image item as overlay chains on `ctx.last`; each extra branch re-reads `ctx.input`.
export function videoItemChains(
  item: VideoItem | ImageItem,
  index: number,
  ctx: VideoContext,
): { inputs: string[][]; chains: string[]; last: string } {
  const { us } = ctx;
  const t = item.transform;
  const start = item.range.in.value;
  const startUs = us(start);
  const lenUs = us(item.range.out.value) - startUs;
  const keys = item.keyframes?.length ? item.keyframes : null;
  const branches: KeyedBranch[] = keys
    ? keyedBranches(keys, t, ctx.W, ctx.H, item.range.out.value - start, ctx.quality)
    : [{ frames: null, zoom: null, size: null, filters: [], xy: unkeyedXy(t) }];
  const tail = [...(keys ? [] : unkeyedGeometryFilters(t)), ...opacityFilters(t)];
  // Half a frame either side, so float times never miss a boundary frame.
  const at = (f: number) => seconds(Math.round((us(start + f) + us(start + f - 1)) / 2));
  const inputs: string[][] = [];
  const chains: string[] = [];
  let last = ctx.last;
  for (const [b, branch] of branches.entries()) {
    inputs.push(ctx.input);
    const label = b === 0 ? `${index}` : `${index}k${b}`;
    const out = b === branches.length - 1 ? `c${index}` : `c${index}b${b}`;
    const window = branchWindow(branch.frames, startUs, lenUs, at);
    chains.push(
      `[${index + b}:v:0]${branchFilters(branch, tail, ctx, startUs).join(",")}[v${label}]`,
    );
    chains.push(
      `[${last}][v${label}]overlay=${branch.xy}:format=auto:eof_action=pass:${window}[${out}]`,
    );
    last = out;
  }
  return { inputs, chains, last };
}
