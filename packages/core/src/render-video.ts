// Video and image items as FFmpeg overlay chains, including keyed (animated) transforms.
import { captionColour } from "./caption-style";
import { driftMoves, IDENTITY_TRANSFORM, keyframeExpression, keyframeRuns } from "./keyframes";
import { shiftDrift, type Drift } from "./timeline-items";
import { sourceFilter, type MediaInfo } from "./media";
import type { CardDecoder } from "./render-decode";
import { between, filterPath, frameRanges, permille, quote, seconds } from "./render-format";
import type { RenderQuality } from "./render-plan";
import type { Palette } from "./style-preset";
import type {
  ImageItem,
  Keyframe,
  Transform,
  TransformProperty,
  Transition,
  VideoItem,
} from "./timeline";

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

type HeldPose = { values: number[]; frames: number[] };

const isIdentityPose = (v: readonly number[]) =>
  v[0] === 0 && v[1] === 0 && v[2] === 1000 && v[3] === 1000;

// Rotated or degenerate holds are rare: they take the per-frame path.
function holdsAsResize(frames: number, values: readonly number[], W: number, H: number): boolean {
  const [, , sx, sy, rot] = values as [number, number, number, number, number];
  return frames !== 1 && rot === 0 && sx * W >= 2000 && sy * H >= 2000;
}

// Frames that need per-frame corners, and held poses keyed by their values in first-seen order.
function splitRuns(
  keys: readonly Keyframe[],
  t: Transform,
  W: number,
  H: number,
  length: number,
  drift: Drift | undefined,
): { moving: number[]; held: Map<string, HeldPose> } {
  const moving: number[] = [];
  const held = new Map<string, HeldPose>();
  for (const run of keyframeRuns(keys, GEOMETRY, t, length, drift)) {
    const frames = Array.from({ length: run.end - run.start + 1 }, (_, i) => run.start + i);
    if (!holdsAsResize(frames.length, run.values, W, H)) {
      moving.push(...frames);
      continue;
    }
    const id = run.values.join(",");
    const pose = held.get(id) ?? { values: run.values, frames: [] };
    pose.frames.push(...frames);
    held.set(id, pose);
  }
  return { moving, held };
}

// Identity plus the MAX_HELD longest zoom poses keep a branch; the rest move per frame.
function keptPoses(
  held: Map<string, HeldPose>,
  moving: readonly number[],
): { poses: HeldPose[]; moving: number[] } {
  // Map order is first appearance; the sort is stable, so ties stay deterministic.
  const ranked = [...held.values()]
    .filter((pose) => !isIdentityPose(pose.values))
    .sort((a, b) => b.frames.length - a.frames.length);
  const kept = new Set(ranked.slice(0, MAX_HELD));
  const overflow = ranked.slice(MAX_HELD).flatMap((pose) => pose.frames);
  return {
    poses: [...held.values()].filter((pose) => isIdentityPose(pose.values) || kept.has(pose)),
    moving: [...moving, ...overflow].sort((a, b) => a - b),
  };
}

// Even left/top edge (overlay rounds to the chroma grid), size chosen so the far edge lands true.
function evenEdge(centre: number, half: number): [number, number] {
  const lo = 2 * Math.round((centre - half) / 2);
  return [lo, Math.round(centre + half) - lo];
}

function heldBranch(
  values: readonly number[],
  frames: number[] | null,
  W: number,
  H: number,
): KeyedBranch {
  if (isIdentityPose(values)) return { frames, zoom: null, size: null, filters: [], xy: "x=0:y=0" };
  const [px, py, sxp, syp] = values as [number, number, number, number];
  const [x, w] = evenEdge(W / 2 + (px * W) / 1000, (W * sxp) / 2000);
  const [y, h] = evenEdge(H / 2 + (py * H) / 1000, (H * syp) / 2000);
  return {
    frames,
    zoom: `scale=w='max(1\\,round(iw*${w}/${W}))':h='max(1\\,round(ih*${h}/${H}))':flags=lanczos`,
    size: [w, h],
    filters: [],
    xy: `x=${x}:y=${y}`,
  };
}

// perspective counts the frames it sees from 1; map that back to the item frame inline, since
// FFmpeg has only registers 0-9 (keyframeExpression uses 0-8, rotation uses 9).
function movingFrameIndex(moving: readonly number[], split: boolean): string {
  if (!split) return "(in-1)";
  let at = 0;
  let offset = 0;
  const terms: string[] = [];
  for (const [a, b] of frameRanges(moving)) {
    const d = a - at - offset;
    if (d !== 0) terms.push(at === 0 ? String(d) : `gte(in-1,${at})*${d}`);
    offset += d;
    at += b - a + 1;
  }
  return `(in-1${terms.map((x) => `+${x}`).join("")})`;
}

const sign = (s: number, e: string) => (s < 0 ? `-(${e})` : `+(${e})`);

// The four destination corners of a moving layer, as per-frame expressions of frame index `n`.
function perspectiveCorners(
  keys: readonly Keyframe[],
  t: Transform,
  W: number,
  H: number,
  n: string,
  drift: Drift | undefined,
): string {
  const P = KEYED_PAD;
  const value = (property: TransformProperty) =>
    keyframeExpression(keys, property, t[property] ?? IDENTITY_TRANSFORM[property], n, drift);
  const keyed = (property: TransformProperty) =>
    driftMoves(drift, property) || keys.some((k) => k.property === property);
  const term = (property: TransformProperty, factor: number, add = 0): string =>
    keyed(property)
      ? `${add}+(${value(property)})*${factor / 1000}`
      : String(add + ((t[property] ?? IDENTITY_TRANSFORM[property]) * factor) / 1000);
  const offX = term("positionXPermille", W, W / 2 + P);
  const offY = term("positionYPermille", H, H / 2 + P);
  const sx = term("scaleXPermille", W / 2 + P);
  const sy = term("scaleYPermille", H / 2 + P);
  const rotated = keyed("rotationMilliDegrees") || t.rotationMilliDegrees !== 0;
  const r = `st(9,(${value("rotationMilliDegrees")})*${Math.PI / 180_000});`;
  const corner = (su: number, sv: number): [string, string] =>
    rotated
      ? [
          `${r}${offX}${sign(su, `cos(ld(9))*(${sx})`)}${sign(-sv, `sin(ld(9))*(${sy})`)}`,
          `${r}${offY}${sign(su, `sin(ld(9))*(${sx})`)}${sign(sv, `cos(ld(9))*(${sy})`)}`,
        ]
      : [`${offX}${sign(su, sx)}`, `${offY}${sign(sv, sy)}`];
  return [corner(-1, -1), corner(1, -1), corner(-1, 1), corner(1, 1)]
    .map(([x, y], i) => `x${i}=${quote(x)}:y${i}=${quote(y)}`)
    .join(":");
}

const INTERPOLATION: Record<RenderQuality, string> = { draft: "linear", export: "cubic" };

function movingBranch(
  corners: string,
  frames: number[] | null,
  W: number,
  H: number,
  quality: RenderQuality,
): KeyedBranch {
  const P = KEYED_PAD;
  return {
    frames,
    zoom: null,
    size: null,
    filters: [
      `pad=${W + 2 * P}:${H + 2 * P}:${P}:${P}:color=black@0`,
      "format=gbrap",
      `perspective=${corners}:sense=destination:eval=frame:interpolation=${INTERPOLATION[quality]}`,
    ],
    xy: `x=-${P}:y=-${P}`,
  };
}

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
  drift: Drift | undefined,
): KeyedBranch[] {
  const runs = splitRuns(keys, t, W, H, length, drift);
  const { poses, moving } = keptPoses(runs.held, runs.moving);
  const split = poses.length + (moving.length > 0 ? 1 : 0) > 1;
  const whole = (frames: number[]) => (split ? frames : null);
  const branches = poses.map((pose) => heldBranch(pose.values, whole(pose.frames), W, H));
  if (moving.length === 0) return branches;
  const corners = perspectiveCorners(keys, t, W, H, movingFrameIndex(moving, split), drift);
  return [...branches, movingBranch(corners, whole(moving), W, H, quality)];
}

// FFmpeg input args for one item: a still loops for its length, a clip seeks into its source.
export function itemInput(
  kind: "video" | "image",
  path: string,
  sourceInUs: number,
  lenUs: number,
  decoder?: string,
): string[] {
  const codec = decoder ? ["-c:v", decoder] : [];
  return kind === "image"
    ? ["-loop", "1", "-t", seconds(lenUs), ...codec, "-i", path]
    : ["-ss", seconds(sourceInUs), "-t", seconds(lenUs), ...codec, "-i", path];
}

export type VideoContext = {
  W: number;
  H: number;
  rateText: string;
  quality: RenderQuality;
  us: (frames: number) => number;
  input: string[];
  // The probed picture of `input`; unset reads it as it comes.
  source?: MediaInfo["video"];
  // Unset decodes every input in software.
  cardDecoder?: CardDecoder;
  last: string;
  // Grade LUT file applied to every branch, or null for no grade.
  lut: string | null;
  // Resolves palette names in item tints.
  palette: Readonly<Palette>;
  // Unset or "pad" letterboxes each layer; "crop" fills the frame, keeping `focus` in view, but
  // only for full-frame layers (drift included): a scaled, moved, rotated or keyed-to-move layer is
  // letterboxed whole.
  fit?: Fit;
  focus?: Focus;
};

// A point in the source frame, 0-1000 across and down.
export const FITS = ["crop", "pad"] as const;
export type Fit = (typeof FITS)[number];
export type Focus = { xPermille: number; yPermille: number };

// Cut the source to the W:H shape with the focus point centred (as near as the edges allow), then
// scale, so only the kept pixels are scaled.
function fitFilters(W: number, H: number, fit: VideoContext["fit"], focus?: Focus): string[] {
  if (fit !== "crop") return [`scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos`];
  const fx = permille(focus?.xPermille ?? 500);
  const fy = permille(focus?.yPermille ?? 500);
  return [
    `crop=w='min(iw\\,ih*${W}/${H})':h='min(ih\\,iw*${H}/${W})':x='clip(iw*${fx}-ow/2\\,0\\,iw-ow)':y='clip(ih*${fy}-oh/2\\,0\\,ih-oh)'`,
    `scale=${W}:${H}:flags=lanczos`,
  ];
}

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

// Keyed opacity replaces the fixed one. Frames are grouped by 8-bit alpha level, one timed filter
// each (none where opaque). Must follow fps, so t is exactly item frame / rate.
function keyedOpacityFilters(
  keys: readonly Keyframe[],
  t: Transform,
  length: number,
  us: VideoContext["us"],
): string[] {
  const levels = new Map<number, number[]>();
  for (const run of keyframeRuns(keys, ["opacityPermille"], t, length)) {
    const level = Math.round((run.values[0]! * 255) / 1000);
    if (level === 255) continue;
    const frames = levels.get(level) ?? [];
    for (let n = run.start; n <= run.end; n++) frames.push(n);
    levels.set(level, frames);
  }
  // Half a frame either side, as for branch windows.
  const at = (n: number) => halfFrame(us, n);
  return [...levels].map(([level, frames]) => {
    const on = frameRanges(frames).map(([a, z]) => `between(t,${at(a)},${at(z + 1)})`);
    return `colorchannelmixer=aa=${(level / 255).toFixed(6)}:enable=${quote(on.join("+"))}`;
  });
}

export const lut3d = (path: string) => `lut3d=file=${filterPath(path)}:interp=tetrahedral`;

// Rec. 709 luma weights: a tint keeps each pixel's brightness.
const LUMA = [0.2126, 0.7152, 0.0722] as const;

// Colourise: black stays black (screen still drops it), white becomes the tint; alpha untouched.
function tintFilters(item: VideoItem | ImageItem, palette: Readonly<Palette>): string[] {
  if (!item.tint) return [];
  const hex = captionColour(item.tint, palette).slice(1);
  const byte = (at: number) => parseInt(hex.slice(at * 2, at * 2 + 2), 16) / 255;
  const strength = hex.length === 8 ? byte(3) : 1;
  const terms = ["r", "g", "b"].flatMap((out, o) =>
    ["r", "g", "b"].map((from, i) => {
      const keep = o === i ? 1 - strength : 0;
      return `${out}${from}=${(keep + strength * byte(o) * LUMA[i]!).toFixed(6)}`;
    }),
  );
  return [`colorchannelmixer=${terms.join(":")}`];
}

function branchFilters(
  branch: KeyedBranch,
  tail: readonly string[],
  ctx: VideoContext,
  startUs: number,
  fit: VideoContext["fit"],
  fade: readonly string[],
  tint: readonly string[],
  unpack: readonly string[],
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
    // After fps: FFmpeg 7.1 loses the clip's last frame when fps comes straight after hwdownload.
    ...unpack,
    sourceFilter(ctx.source?.assumeBt709, fitFilters(W, H, fit, ctx.focus).join(",")),
    ...(branch.zoom ? [branch.zoom] : []),
    "format=rgba",
    ...tint,
    ...(ctx.lut ? [lut3d(ctx.lut)] : []),
    `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black@0`,
    ...tail,
    ...everyFrame,
    ...branch.filters,
    ...fade,
    // FFmpeg 7.1 can end a clip up to a frame early (and times one clone on the last frame), so hold
    // spares; the show window hides them.
    "tpad=stop_mode=clone:stop=3",
    shiftPts(startUs),
  ];
}

// setpts truncates, so round: 2.933333 s is tick 88 at 30 fps, not 87.
const shiftPts = (us: number) => `setpts=PTS+round(${seconds(us)}/TB)`;

// Half a frame before frame `n`, so rounded times never miss a boundary frame.
const halfFrame = (us: VideoContext["us"], n: number) =>
  seconds(Math.round((us(n) + us(n - 1)) / 2));

// When a branch shows: its own frames, or the item's whole span.
function branchWindow(
  frames: number[] | null,
  length: number,
  at: (frame: number) => string,
): string {
  const spans: [number, number][] = frames ? frameRanges(frames) : [[0, length - 1]];
  const ranges = spans.map(([a, z]) => `between(t,${at(a)},${at(z + 1)})`);
  return `enable=${quote(ranges.join("+"))}`;
}

type Blend = NonNullable<VideoItem["blend"]>;
const BLEND_FILTER: Record<Exclude<Blend, "normal">, string> = {
  screen: "screen",
  add: "addition",
  multiply: "multiply",
};
const blendOf = (item: VideoItem | ImageItem) =>
  item.blend && item.blend !== "normal" ? BLEND_FILTER[item.blend] : null;

// A full-frame RGBA `layer` mixed into `last` with FFmpeg's blend, then laid over it by the layer's
// own alpha, so opacity, transparent padding and alpha video keep the base where the layer is clear.
function blendComposite(
  last: string,
  layer: string,
  mode: string,
  window: string,
  tag: string,
): { chains: string[]; last: string } {
  const l = (s: string) => `[${s}${tag}]`;
  return {
    chains: [
      `[${last}]format=gbrp,split${l("bm")}${l("bb")}`,
      `[${layer}]format=gbrap,split${l("bl")}${l("bs")}`,
      `${l("bl")}format=gbrp${l("bc")}`,
      `${l("bs")}alphaextract${l("ba")}`,
      `${l("bb")}${l("bc")}blend=all_mode=${mode}:eof_action=pass:${window}${l("bx")}`,
      `${l("bx")}${l("ba")}alphamerge${l("by")}`,
      `${l("bm")}${l("by")}overlay=x=0:y=0:format=auto:eof_action=pass:${window}[bo${tag}]`,
    ],
    last: `bo${tag}`,
  };
}

type Keying = { keys: Keyframe[] | null; keyedMoves: boolean; moves: boolean; fades: boolean };

const isOpacityKey = (k: Keyframe) => k.property === "opacityPermille";

// Opacity keys alone keep the unkeyed path: nothing moves.
function keyingOf(item: VideoItem | ImageItem): Keying {
  const keys = item.keyframes?.length ? item.keyframes : null;
  const keyedMoves = keys?.some((k) => !isOpacityKey(k)) ?? false;
  const fades = keys?.some(isOpacityKey) ?? false;
  return { keys, keyedMoves, moves: !!item.drift || keyedMoves, fades };
}

function itemBranches(
  item: VideoItem | ImageItem,
  { keys, moves }: Keying,
  length: number,
  ctx: VideoContext,
): KeyedBranch[] {
  const t = item.transform;
  if (!moves) return [{ frames: null, zoom: null, size: null, filters: [], xy: unkeyedXy(t) }];
  return keyedBranches(keys ?? [], t, ctx.W, ctx.H, length, ctx.quality, item.drift);
}

// Geometry and fixed opacity, for whatever the branches and keyed fade don't already carry.
const tailFilters = (t: Transform, { moves, fades }: Keying): string[] => [
  ...(moves ? [] : unkeyedGeometryFilters(t)),
  ...(fades ? [] : opacityFilters(t)),
];

function fadeFilters(
  t: Transform,
  { keys, fades }: Keying,
  length: number,
  us: VideoContext["us"],
): string[] {
  if (!keys || !fades) return [];
  return keyedOpacityFilters(keys, t, length, us);
}

// Cropping an inset to the delivery shape would cut its content before it is shrunk and placed.
// Drift alone still fills the frame: it zooms and pans the cropped picture.
function layerFit(t: Transform, keyedMoves: boolean, fit: VideoContext["fit"]): Fit {
  const fullFrame = isDefaultGeometry(t) && !keyedMoves;
  return fit === "crop" && fullFrame ? "crop" : "pad";
}

// The size fitFilters draws the source at, as a fraction of its own.
function shownRatio({ W, H, source }: VideoContext, fit: Fit): number {
  if (!source) return 1;
  const ratios = [W / source.width, H / source.height];
  return fit === "crop" ? Math.max(...ratios) : Math.min(...ratios);
}

// A transparent canvas lasting until `endUs`.
const blankCanvas = (ctx: VideoContext, endUs: number, label: string) =>
  `color=c=black@0:s=${ctx.W}x${ctx.H}:r=${ctx.rateText}:d=${seconds(endUs)},format=rgba[${label}]`;

// Draws each branch over the one before, starting on `base`; each reads its own input.
function overlayBranches(
  branches: readonly KeyedBranch[],
  index: number,
  base: string,
  draw: (branch: KeyedBranch) => string[],
  window: (branch: KeyedBranch) => string,
): { chains: string[]; last: string } {
  const chains: string[] = [];
  let last = base;
  for (const [b, branch] of branches.entries()) {
    const label = b === 0 ? `${index}` : `${index}k${b}`;
    const out = b === branches.length - 1 ? `c${index}` : `c${index}b${b}`;
    chains.push(
      `[${index + b}:v:0]${draw(branch).join(",")}[v${label}]`,
      `[${last}][v${label}]overlay=${branch.xy}:format=auto:eof_action=pass:${window(branch)}[${out}]`,
    );
    last = out;
  }
  return { chains, last };
}

// One video/image item as overlay chains on `ctx.last`; each extra branch re-reads `ctx.input`.
// A blended item draws its branches onto a transparent canvas first, then blends that canvas in.
export function videoItemChains(
  item: VideoItem | ImageItem,
  index: number,
  ctx: VideoContext,
): { inputs: string[][]; chains: string[]; last: string } {
  const { us } = ctx;
  const t = item.transform;
  const start = item.range.in.value;
  const startUs = us(start);
  const length = item.range.out.value - start;
  const keying = keyingOf(item);
  const branches = itemBranches(item, keying, length, ctx);
  const tail = tailFilters(t, keying);
  const tint = tintFilters(item, ctx.palette);
  const fade = fadeFilters(t, keying, length, us);
  const fit = layerFit(t, keying.keyedMoves, ctx.fit);
  const shown = { ratio: shownRatio(ctx, fit), reads: branches.length };
  const card = ctx.cardDecoder?.(ctx.source ?? undefined, shown);
  const at = (f: number) => halfFrame(us, start + f);
  const mode = blendOf(item);
  const base = mode ? `bk${index}` : ctx.last;
  const drawn = overlayBranches(
    branches,
    index,
    base,
    (branch) => branchFilters(branch, tail, ctx, startUs, fit, fade, tint, card?.filters ?? []),
    (branch) => branchWindow(branch.frames, length, at),
  );
  const inputs = branches.map(() => [...(card?.input ?? []), ...ctx.input]);
  if (!mode) return { inputs, ...drawn };
  const canvas = blankCanvas(ctx, us(item.range.out.value), base);
  const window = branchWindow(null, length, at);
  const blended = blendComposite(ctx.last, drawn.last, mode, window, `${index}`);
  return { inputs, chains: [canvas, ...drawn.chains, ...blended.chains], last: blended.last };
}

// One item of a transition chain: `head`/`tail` frames of source beyond its range, the transition
// into it (null for the first), and where reading starts (sourceInUs, head included).
export type ChainMember = {
  item: VideoItem | ImageItem;
  path: string;
  sourceInUs: number;
  head: number;
  tail: number;
  into: Transition | null;
  source?: MediaInfo["video"];
};

// Items joined by transitions (from supa 7de30c35 placed-video.ts, mechanics only): each is drawn
// stretched by its handles onto a transparent canvas, conformed, folded with xfade at offset
// "length so far - d", shifted to the chain start and overlaid once, so nothing moves.
export function transitionChains(
  members: readonly ChainMember[],
  index: number,
  ctx: VideoContext,
): { inputs: string[][]; chains: string[]; last: string } {
  const { rateText, us } = ctx;
  const [num, den] = rateText.split("/");
  const conform = `format=gbrap,settb=${den}/${num},setsar=1`;
  const inputs: string[][] = [];
  const chains: string[] = [];
  let current = "";
  let length = 0;
  for (const m of members) {
    const { item, head } = m;
    const ext = head + item.range.out.value - item.range.in.value + m.tail;
    const extUs = us(ext);
    const at = index + inputs.length;
    // The chain blends once as a whole (below), so members draw plainly onto its canvas.
    const { blend: _blend, ...plain } = item;
    const stretched = {
      ...plain,
      range: { in: { ...item.range.in, value: 0 }, out: { ...item.range.out, value: ext } },
      ...(item.keyframes
        ? { keyframes: item.keyframes.map((k) => ({ ...k, frame: k.frame + head })) }
        : {}),
      ...(item.drift ? { drift: shiftDrift(item.drift, head) } : {}),
    };
    const input = itemInput(item.kind, m.path, m.sourceInUs, extUs, m.source?.alphaDecoder);
    chains.push(blankCanvas(ctx, extUs, `tk${at}`));
    const built = videoItemChains(stretched, at, {
      ...ctx,
      input,
      source: m.source,
      last: `tk${at}`,
    });
    inputs.push(...built.inputs);
    chains.push(...built.chains, `[${built.last}]${conform}[tp${at}]`);
    if (!m.into || !current) {
      current = `tp${at}`;
      length = ext;
      continue;
    }
    const d = m.into.durationFrames;
    chains.push(
      `[${current}][tp${at}]xfade=transition=${m.into.kind}:duration=${seconds(us(d))}:offset=${seconds(us(length - d))}[tx${at}]`,
    );
    current = `tx${at}`;
    length += ext - d;
  }
  const startFrame = members[0]!.item.range.in.value - members[0]!.head;
  chains.push(`[${current}]${shiftPts(us(startFrame))}[tv${index}]`);
  // One layer, one mode: the first member's blend applies to the whole chain.
  const mode = blendOf(members[0]!.item);
  if (!mode) {
    chains.push(`[${ctx.last}][tv${index}]overlay=x=0:y=0:format=auto:eof_action=pass[tc${index}]`);
    return { inputs, chains, last: `tc${index}` };
  }
  const endUs = us(startFrame + length);
  chains.push(
    blankCanvas(ctx, endUs, `tb${index}`),
    `[tb${index}][tv${index}]overlay=x=0:y=0:format=auto:eof_action=pass[tw${index}]`,
  );
  const window = branchWindow(null, length, (f) => halfFrame(us, startFrame + f));
  const blended = blendComposite(ctx.last, `tw${index}`, mode, window, `${index}`);
  chains.push(...blended.chains);
  return { inputs, chains, last: blended.last };
}
