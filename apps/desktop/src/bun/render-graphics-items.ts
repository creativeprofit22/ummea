// What a graphics frame needs to know about each item: whether it moves, and the key it redraws on.
import {
  captionLookFor,
  captionStateKey,
  countText,
  everBlurs,
  hasGlow,
  hasGradient,
  isForm,
  isPanel,
  isStreaked,
  leaderKey,
  leaderMoves,
  transformAt,
  type CaptionLook,
  type LottieLayer,
  type OverlayItem,
} from "@ummea/core";

type TimedCaption = Extract<OverlayItem, { kind: "caption" }> & {
  words: NonNullable<Extract<OverlayItem, { kind: "caption" }>["words"]>;
};
const timedCaption = (i: OverlayItem): i is TimedCaption =>
  i.kind === "caption" && !!i.words?.length;

const lottieLayers = (i: OverlayItem): LottieLayer[] =>
  i.kind === "graphics" ? i.layers.filter((l) => l.kind === "lottie") : [];

// A form's particles hold still while its formPermille does, which is keyed like any other.
const isStream = (l: Layer) => l.kind === "particles" && !isForm(l);
const hasStream = (i: OverlayItem) => i.kind === "graphics" && i.layers.some(isStream);

type Layer = Extract<OverlayItem, { kind: "graphics" }>["layers"][number];
// A panel's shadows are inside its picture, which coverage only outlines, but for its shapes' halos.
const drawsShadow = (l: Layer, panel: boolean) =>
  "shadow" in l && !!l.shadow && (!panel || (l.kind === "shape" && !!l.shadow.colors));

// Drawing these a second time, for coverage, costs more than averaging the whole frame. Focus blur
// reaches past any outline.
export const costlyToCover = (i: OverlayItem) =>
  i.kind === "graphics" &&
  (everBlurs(i) || i.layers.some((l) => l.kind === "particles" || drawsShadow(l, isPanel(i))));

type TextLayer = Extract<Layer, { kind: "text" }>;
const countLayers = (i: OverlayItem) =>
  i.kind === "graphics"
    ? i.layers.filter((l): l is TextLayer => l.kind === "text" && l.count !== undefined)
    : [];

// Read once per output frame: motion blur would average several numbers into a smear, and a slow colour
// change shows no blur but would be drawn once per sample. So would a glow's strength.
const HELD = ["countPermille", "flowPermille", "glowPermille"] as const;
const isHeld = (k: { property: string }) => (HELD as readonly string[]).includes(k.property);

// Its count, gradient flow and glow strength as they stand at frame, unkeyed.
export const withHeldAt = (i: OverlayItem, frame: number): OverlayItem => {
  if (i.kind !== "graphics" || !i.keyframes?.some(isHeld)) return i;
  const { countPermille, flowPermille, glowPermille } = transformAt(i, frame);
  return {
    ...i,
    transform: { ...i.transform, countPermille, flowPermille, glowPermille },
    keyframes: i.keyframes.filter((k) => !isHeld(k)),
  };
};

// Its motion apart from what is held, which never blurs.
export const withoutHeld = (i: OverlayItem): OverlayItem => {
  if (i.kind !== "graphics") return i;
  const {
    countPermille: _count,
    flowPermille: _flow,
    glowPermille: _glow,
    ...transform
  } = i.transform;
  return { ...i, transform, keyframes: i.keyframes?.filter((k) => !isHeld(k)) };
};

const flowOf = (i: OverlayItem) =>
  i.kind === "graphics" && i.layers.some(hasGradient) ? i.transform.flowPermille : undefined;

const glowOf = (i: OverlayItem) =>
  i.kind === "graphics" && hasGlow(i) ? i.transform.glowPermille : undefined;

export const moving = (i: OverlayItem) =>
  !!i.keyframes?.length ||
  !!i.drift ||
  leaderMoves(i) ||
  (countLayers(i).length > 0 && i.kind === "graphics" && i.transform.countPermille !== undefined) ||
  flowOf(i) !== undefined ||
  glowOf(i) !== undefined ||
  timedCaption(i) ||
  lottieLayers(i).length > 0 ||
  hasStream(i);

// Whether anything but soft particles moves, which streak whether or not the rest is blurred.
export const movesUnstreaked = (i: OverlayItem): boolean => {
  if (i.kind !== "graphics" || !i.layers.some(isStreaked)) return moving(i);
  const layers = i.layers.filter((l) => !(isStream(l) && isStreaked(l)));
  if (layers.length === 0 && !i.mask) return false;
  const flies = layers.some((l) => isForm(l) && !isStreaked(l));
  const keyframes = i.keyframes?.filter((k) => flies || k.property !== "formPermille");
  return moving({ ...i, layers, keyframes });
};

// The Lottie frame a layer shows relFrame sequence frames into its item.
export type LottieAt = (layer: LottieLayer, relFrame: number) => number;

// Equal keys draw equal pixels: keyed transforms, its leaders' poses, counted numbers, gradient flow, glow strength, caption word state (highlight, eases), Lottie
// frames and particle time (particles change every frame). The camera's focus is read at focusFrame, the output
// frame. shutter is when it is open from and to for soft particles, which show all of it whatever frame is.
export const itemKey = (
  i: OverlayItem,
  frame: number,
  focusFrame: number,
  look: Readonly<CaptionLook>,
  lottieAt: LottieAt,
  shutter: readonly [open: number, close: number],
) => {
  let key =
    i.keyframes?.length || i.drift
      ? `${i.id}@${Object.values(transformAt(i, frame)).join(":")}`
      : i.id;
  key += leaderKey(i, frame, focusFrame);
  if (timedCaption(i))
    key += `#${captionStateKey(i.words, frame - i.range.in.value, captionLookFor(i, look))}`;
  if (i.kind === "graphics")
    for (const l of countLayers(i))
      key += `%${countText(l.count!, i.transform.countPermille ?? 1000)}`;
  const flow = flowOf(i);
  if (flow !== undefined) key += `&${flow}`;
  const glow = glowOf(i);
  if (glow !== undefined) key += `!${glow}`;
  for (const l of lottieLayers(i)) key += `~${lottieAt(l, frame - i.range.in.value)}`;
  if (i.kind !== "graphics") return key;
  const start = i.range.in.value;
  if (i.layers.some((l) => isStream(l) && !isStreaked(l))) key += `*${frame - start}`;
  if (i.layers.some(isStreaked)) {
    if (i.layers.some((l) => isStream(l) && isStreaked(l))) key += `**${focusFrame - start}`;
    for (const at of shutter)
      key += `>${Object.values(transformAt(i, at)).join(":")}${leaderKey(i, at, focusFrame)}`;
  }
  return key;
};

// Full opacity, so the coverage pass marks every pixel a faded item could touch.
export const opaque = (i: OverlayItem): OverlayItem => {
  const keyframes = i.keyframes?.filter((k) => k.property !== "opacityPermille");
  return i.kind === "graphics"
    ? { ...i, transform: { ...i.transform, opacityPermille: 1000 }, keyframes }
    : { ...i, keyframes };
};
