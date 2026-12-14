import { z } from "zod";
import { captionLookOverrideSchema } from "./caption-style";
import { EASING_HELP, easingSpec } from "./motion";
import { frameRangeSchema, frameRateSchema, rationalTimeSchema } from "./time-schema";
import { TYPE_ROLES } from "./type-scale";

const int = z.int();
const nonNegativeInt = z.int().nonnegative();
const name = z.string().trim().min(1).max(200);
const colorSchema = z
  .string()
  .regex(/^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i, "Colour must be #rrggbb or #rrggbbaa");

const assetSchema = z
  .object({
    id: z.uuid(),
    name,
    path: z.string().min(1),
    media: z.enum(["video", "audio", "image"]),
    // Probed source length; when set, transitions check the tail handle against it.
    durationUs: z.int().positive().optional(),
  })
  .strict();

const transformSchema = z
  .object({
    positionXPermille: int.min(-1_000_000).max(1_000_000),
    positionYPermille: int.min(-1_000_000).max(1_000_000),
    scaleXPermille: int.positive().max(1_000_000),
    scaleYPermille: int.positive().max(1_000_000),
    rotationMilliDegrees: int.min(-360_000_000).max(360_000_000),
    opacityPermille: int.min(0).max(1_000),
  })
  .strict();

export const TRANSFORM_PROPERTIES = [
  "positionXPermille",
  "positionYPermille",
  "scaleXPermille",
  "scaleYPermille",
  "rotationMilliDegrees",
  "opacityPermille",
] as const satisfies readonly (keyof Transform)[];

// frame is an offset from the item start in sequence frames; easing eases into the next key.
const keyframeSchema = z
  .object({
    property: z.enum(TRANSFORM_PROPERTIES),
    frame: nonNegativeInt,
    value: int,
    easing: z.string().min(1).max(200).describe(EASING_HELP).optional(),
  })
  .strict();

const keyframesField = z.array(keyframeSchema).max(1000).optional();

const itemGainMilliDecibelsSchema = int.min(-96_000).max(24_000);
const trackGainMilliDecibelsSchema = int.min(-96_000).max(12_000);

const itemSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("asset"), assetId: z.uuid() }).strict(),
  z.object({ kind: z.literal("sequence"), sequenceId: z.uuid() }).strict(),
]);

const itemBase = { id: z.uuid(), range: frameRangeSchema };

const videoItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("video"),
    source: itemSourceSchema,
    sourceIn: rationalTimeSchema,
    transform: transformSchema,
    gainMilliDecibels: itemGainMilliDecibelsSchema,
    keyframes: keyframesField,
  })
  .strict();

const audioItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("audio"),
    source: itemSourceSchema,
    sourceIn: rationalTimeSchema,
    gainMilliDecibels: itemGainMilliDecibelsSchema,
    fades: z.object({ inFrames: nonNegativeInt, outFrames: nonNegativeInt }).strict().optional(),
  })
  .strict();

const imageItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("image"),
    assetId: z.uuid(),
    transform: transformSchema,
    keyframes: keyframesField,
  })
  .strict();

// Spoken word timing as frame offsets from the item start, for word highlighting.
const captionWordSchema = z
  .object({
    text: z.string().min(1).max(200),
    startFrame: nonNegativeInt,
    endFrame: int.positive(),
    // A keyword: drawn larger in the look's liftFill once spoken.
    lift: z.literal(true).optional(),
  })
  .strict()
  .refine((w) => w.endFrame > w.startFrame, { message: "Word endFrame must be after startFrame" });

const captionItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("caption"),
    text: z.string().min(1).max(10_000),
    language: z.string().min(2).max(35).optional(),
    keyframes: keyframesField,
    words: z.array(captionWordSchema).max(10_000).optional(),
    // Per-item overrides of the style preset's captionLook.
    look: captionLookOverrideSchema.optional(),
  })
  .strict();

const boxSchema = z
  .object({
    xPermille: int.min(0).max(1_000),
    yPermille: int.min(0).max(1_000),
    widthPermille: int.positive().max(1_000),
    heightPermille: int.positive().max(1_000),
  })
  .strict();

const graphicsLayerSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("text"),
      box: boxSchema,
      text: z.string().min(1).max(10_000),
      color: colorSchema,
      fontSizePermille: int.positive().max(1_000).optional(),
      // Size from the style's type scale (type-scale.ts) and font from the role, instead of permille.
      role: z.enum(TYPE_ROLES).optional(),
      step: int.min(-4).max(8).optional(),
      // Overrides the style's layout.align for this layer.
      align: z.enum(["left", "centre"]).optional(),
    })
    .strict()
    .refine((l) => l.fontSizePermille !== undefined || l.step !== undefined, {
      message: "text layer needs fontSizePermille or step",
    }),
  z.object({ kind: z.literal("rect"), box: boxSchema, color: colorSchema }).strict(),
]);

const graphicsItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("graphics"),
    transform: transformSchema,
    layers: z.array(graphicsLayerSchema),
    keyframes: keyframesField,
  })
  .strict();

const midiNoteSchema = z
  .object({
    startTick: nonNegativeInt,
    durationTicks: int.positive(),
    pitch: int.min(0).max(127),
    velocity: int.min(1).max(127),
  })
  .strict();

const tempoPointSchema = z
  .object({ tick: nonNegativeInt, microsecondsPerQuarter: int.positive().max(60_000_000) })
  .strict();

const midiItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("midi"),
    ticksPerQuarter: int.positive().max(32_767),
    lengthTicks: int.positive(),
    tempoMap: z.array(tempoPointSchema).min(1),
    instrumentId: z.string().min(1).max(200),
    notes: z.array(midiNoteSchema),
    gainMilliDecibels: itemGainMilliDecibelsSchema,
  })
  .strict();

export const timelineItemSchema = z.discriminatedUnion("kind", [
  videoItemSchema,
  audioItemSchema,
  imageItemSchema,
  captionItemSchema,
  graphicsItemSchema,
  midiItemSchema,
]);

// FFmpeg xfade names present in 6.1 too (CI runs Ubuntu's FFmpeg); directions are in the name.
export const TRANSITION_KINDS = [
  "fade",
  "dissolve",
  "fadeblack",
  "fadewhite",
  ...(["wipe", "slide", "smooth"] as const).flatMap(
    (k) => [`${k}left`, `${k}right`, `${k}up`, `${k}down`] as const,
  ),
  "circleopen",
  "circleclose",
  "zoomin",
  "pixelize",
  "radial",
  "hblur",
  "distance",
] as const;

// A transition sits on the cut between two adjacent items and is filled from source beyond their
// edges (handles), so no item moves: see transitionWindow.
export const transitionSchema = z
  .object({
    id: z.uuid(),
    fromItemId: z.uuid(),
    toItemId: z.uuid(),
    kind: z.enum(TRANSITION_KINDS),
    durationFrames: int.positive().max(100_000),
  })
  .strict();

const transitionsField = z.array(transitionSchema).max(1000).optional();

// Array order is stacking (visual) and mix order; overlap is allowed on every track.
const trackBase = {
  id: z.uuid(),
  items: z.array(timelineItemSchema),
  label: z.string().max(200).optional(),
  locked: z.boolean().optional(),
};

const duckingSchema = z
  .object({
    sidechainTrackIds: z.array(z.uuid()).min(1),
    depthMilliDecibels: int.min(-96_000).max(0),
    attackMs: nonNegativeInt.max(10_000),
    releaseMs: nonNegativeInt.max(10_000),
  })
  .strict();

export const trackSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...trackBase,
      kind: z.literal("video"),
      hidden: z.boolean().optional(),
      transitions: transitionsField,
    })
    .strict(),
  z
    .object({
      ...trackBase,
      kind: z.literal("audio"),
      transitions: transitionsField,
      muted: z.boolean().optional(),
      solo: z.boolean().optional(),
      gainMilliDecibels: trackGainMilliDecibelsSchema.optional(),
      ducking: duckingSchema.optional(),
    })
    .strict(),
  z.object({ ...trackBase, kind: z.literal("caption"), hidden: z.boolean().optional() }).strict(),
  z.object({ ...trackBase, kind: z.literal("graphics"), hidden: z.boolean().optional() }).strict(),
]);

const evenDimension = int.positive().max(16_384).multipleOf(2);

const sequenceSchema = z
  .object({
    id: z.uuid(),
    name,
    rate: frameRateSchema,
    width: evenDimension,
    height: evenDimension,
    audioSampleRate: int.min(8_000).max(384_000),
    tracks: z.array(trackSchema),
  })
  .strict();

const allowedItemKinds = {
  video: ["video", "image"],
  audio: ["audio", "midi"],
  caption: ["caption"],
  graphics: ["graphics"],
} as const satisfies Record<Track["kind"], readonly TimelineItem["kind"][]>;

const assetMediaForItem = {
  video: ["video"],
  audio: ["audio", "video"],
  image: ["image"],
} as const;

type Path = (string | number)[];

function checkKeyframes(
  keys: readonly Keyframe[],
  length: number,
  path: Path,
  issue: (message: string, path: Path) => void,
): void {
  const last = new Map<string, number>();
  keys.forEach((key, i) => {
    const prev = last.get(key.property);
    if (prev !== undefined && key.frame <= prev) {
      issue("Keyframe frames must strictly increase per property, in array order", [
        ...path,
        i,
        "frame",
      ]);
    }
    last.set(key.property, key.frame);
    if (key.frame > length) issue("Keyframe must be within the item", [...path, i, "frame"]);
    if (!transformSchema.shape[key.property].safeParse(key.value).success) {
      issue(`Keyframe value is out of range for ${key.property}`, [...path, i, "value"]);
    }
    if (key.easing !== undefined && easingSpec(key.easing) === undefined) {
      issue(`Unknown easing: use one of ${EASING_HELP}`, [...path, i, "easing"]);
    }
  });
}

type ItemContext = {
  sequenceId: string;
  sameRate: (time: { rateNumerator: number; rateDenominator: number }) => boolean;
  assets: ReadonlyMap<string, Asset>;
  sequenceIds: ReadonlySet<string>;
  edges: Set<string>;
  issue: (message: string, path: Path) => void;
};

const itemLength = (item: TimelineItem) => item.range.out.value - item.range.in.value;

function checkAsset(
  kind: keyof typeof assetMediaForItem,
  assetId: string,
  path: Path,
  ctx: ItemContext,
): void {
  const asset = ctx.assets.get(assetId);
  if (!asset) ctx.issue("Asset does not exist", path);
  else if (!(assetMediaForItem[kind] as readonly string[]).includes(asset.media)) {
    ctx.issue(`A ${kind} item cannot use a ${asset.media} asset`, path);
  }
}

function checkMediaSource(item: VideoItem | AudioItem, itemPath: Path, ctx: ItemContext): void {
  if (!ctx.sameRate(item.sourceIn)) {
    ctx.issue("Item sourceIn must use the sequence rate", [...itemPath, "sourceIn"]);
  }
  if (item.source.kind === "asset") {
    checkAsset(item.kind, item.source.assetId, [...itemPath, "source", "assetId"], ctx);
  } else if (!ctx.sequenceIds.has(item.source.sequenceId)) {
    ctx.issue("Nested sequence does not exist", [...itemPath, "source", "sequenceId"]);
  } else {
    ctx.edges.add(`${ctx.sequenceId}>${item.source.sequenceId}`);
  }
}

function checkVisualKeyframes(
  item: VideoItem | ImageItem | CaptionItem | GraphicsItem,
  itemPath: Path,
  ctx: ItemContext,
): void {
  if (!item.keyframes) return;
  if (item.kind === "video" || item.kind === "image") {
    item.keyframes.forEach((key, i) => {
      if (key.property === "opacityPermille") {
        ctx.issue(
          "Video and image items can key position, scale and rotation; opacity stays on the transform",
          [...itemPath, "keyframes", i, "property"],
        );
      }
    });
  }
  checkKeyframes(item.keyframes, itemLength(item), [...itemPath, "keyframes"], ctx.issue);
}

function checkMidi(item: MidiItem, itemPath: Path, issue: ItemContext["issue"]): void {
  if (item.tempoMap[0]?.tick !== 0) {
    issue("Tempo map must start at tick 0", [...itemPath, "tempoMap", 0, "tick"]);
  }
  for (let p = 1; p < item.tempoMap.length; p++) {
    if (item.tempoMap[p]!.tick <= item.tempoMap[p - 1]!.tick) {
      issue("Tempo map ticks must strictly increase", [...itemPath, "tempoMap", p, "tick"]);
    }
  }
  item.notes.forEach((note, n) => {
    if (note.startTick + note.durationTicks > item.lengthTicks) {
      issue("MIDI note must end within the item", [...itemPath, "notes", n]);
    }
  });
}

// Per-kind rules; order within each case matches the order issues are reported.
function checkItem(item: TimelineItem, itemPath: Path, ctx: ItemContext): void {
  switch (item.kind) {
    case "video":
      checkMediaSource(item, itemPath, ctx);
      checkVisualKeyframes(item, itemPath, ctx);
      break;
    case "audio":
      checkMediaSource(item, itemPath, ctx);
      if (item.fades && item.fades.inFrames + item.fades.outFrames > itemLength(item)) {
        ctx.issue("Fades cannot be longer than the item", [...itemPath, "fades"]);
      }
      break;
    case "image":
      checkVisualKeyframes(item, itemPath, ctx);
      checkAsset("image", item.assetId, [...itemPath, "assetId"], ctx);
      break;
    case "caption":
      checkVisualKeyframes(item, itemPath, ctx);
      // No bounds rule: words past a trimmed edge just don't show, so trims never fail.
      item.words?.forEach((word, w) => {
        if (w > 0 && word.startFrame < item.words![w - 1]!.startFrame) {
          ctx.issue("Caption word starts must not go backwards", [...itemPath, "words", w]);
        }
      });
      break;
    case "graphics":
      checkVisualKeyframes(item, itemPath, ctx);
      break;
    case "midi":
      checkMidi(item, itemPath, ctx.issue);
      break;
  }
}

// A cut at frame c with d frames covers [c - head, c + tail): the incoming item shows `head` frames
// of source before its in point, the outgoing item `tail` frames after its out point.
export function transitionWindow(durationFrames: number): { head: number; tail: number } {
  const tail = Math.floor(durationFrames / 2);
  return { head: durationFrames - tail, tail };
}

// Whole frames of source after an item's out point, given the source length; null when unknown.
export function tailHandleFrames(
  item: TimelineItem,
  durationUs: number | null | undefined,
  rate: { numerator: number; denominator: number },
): number | null {
  if ((item.kind !== "video" && item.kind !== "audio") || durationUs == null) return null;
  const frames = Number(
    (BigInt(durationUs) * BigInt(rate.numerator)) / (BigInt(rate.denominator) * 1_000_000n),
  );
  return Math.max(0, frames - item.sourceIn.value - itemLength(item));
}

export const shortfall = (need: number, have: number, side: "before" | "after", itemId: string) =>
  `Transition needs ${need} frames of source ${side} item ${itemId}'s ${side === "before" ? "in" : "out"} point; it has ${have} (${need - have} short)`;

const REMOVE_FIRST = "remove the transition first";

function checkTransitions(
  track: Track,
  trackPath: Path,
  rate: Sequence["rate"],
  assets: ReadonlyMap<string, Asset>,
  issue: (message: string, path: Path) => void,
): void {
  if (track.kind !== "video" && track.kind !== "audio") return;
  const items = new Map(track.items.map((item) => [item.id, item]));
  const joinable: readonly string[] = track.kind === "video" ? ["video", "image"] : ["audio"];
  const used = new Map<string, number>();
  const outgoing = new Set<string>();
  const incoming = new Set<string>();
  track.transitions?.forEach((tr, n) => {
    const path = [...trackPath, "transitions", n];
    const from = items.get(tr.fromItemId);
    const to = items.get(tr.toItemId);
    if (!from || !to) {
      const missing = from ? tr.toItemId : tr.fromItemId;
      issue(
        `Transition ${tr.id} links item ${missing}, which is not on this track; ${REMOVE_FIRST}`,
        path,
      );
      return;
    }
    if (!joinable.includes(from.kind) || !joinable.includes(to.kind)) {
      issue(
        `A transition on a ${track.kind} track joins ${joinable.join(" or ")} items only`,
        path,
      );
      return;
    }
    if (from.range.out.value !== to.range.in.value) {
      issue(
        `Transition ${tr.id} needs item ${from.id} to end where item ${to.id} starts (frame ${from.range.out.value} vs ${to.range.in.value}); ${REMOVE_FIRST}`,
        path,
      );
      return;
    }
    if (outgoing.has(from.id) || incoming.has(to.id)) {
      issue(`The cut between items ${from.id} and ${to.id} already has a transition`, path);
      return;
    }
    outgoing.add(from.id);
    incoming.add(to.id);
    if (track.kind === "audio" && tr.kind !== "fade") {
      issue(`Audio transitions are crossfades: use kind "fade", not "${tr.kind}"`, [
        ...path,
        "kind",
      ]);
    }
    const { head, tail } = transitionWindow(tr.durationFrames);
    // Window halves on each item: `head` at the end of `from`, `tail` at the start of `to`.
    for (const [item, frames] of [
      [from, head],
      [to, tail],
    ] as const) {
      const total = (used.get(item.id) ?? 0) + frames;
      used.set(item.id, total);
      if (total > itemLength(item)) {
        issue(
          `Transition ${tr.id} is too long: item ${item.id} is ${itemLength(item)} frames, but the transitions on it need ${total}`,
          [...path, "durationFrames"],
        );
      }
    }
    for (const item of [from, to]) {
      if ((item.kind === "video" || item.kind === "audio") && item.source.kind === "sequence") {
        issue(`Transitions can't use nested-sequence items yet (item ${item.id})`, path);
        return;
      }
    }
    if (to.kind === "video" || to.kind === "audio") {
      if (to.sourceIn.value < head)
        issue(shortfall(head, to.sourceIn.value, "before", to.id), path);
    }
    if ((from.kind === "video" || from.kind === "audio") && from.source.kind === "asset") {
      const have = tailHandleFrames(from, assets.get(from.source.assetId)?.durationUs, rate);
      if (have !== null && have < tail) issue(shortfall(tail, have, "after", from.id), path);
    }
  });
}

function checkSequence(
  sequence: Sequence,
  sequencePath: Path,
  assets: ReadonlyMap<string, Asset>,
  sequenceIds: ReadonlySet<string>,
  edges: Set<string>,
  issue: (message: string, path: Path) => void,
): void {
  const rate = sequence.rate;
  const sameRate = (time: { rateNumerator: number; rateDenominator: number }) =>
    time.rateNumerator === rate.numerator && time.rateDenominator === rate.denominator;
  const audioTrackIds = new Set(sequence.tracks.filter((t) => t.kind === "audio").map((t) => t.id));
  const ctx: ItemContext = {
    sequenceId: sequence.id,
    sameRate,
    assets,
    sequenceIds,
    edges,
    issue,
  };

  sequence.tracks.forEach((track, j) => {
    const trackPath = [...sequencePath, "tracks", j];
    if (track.kind === "audio" && track.ducking) {
      track.ducking.sidechainTrackIds.forEach((id, d) => {
        if (id === track.id || !audioTrackIds.has(id)) {
          issue("Ducking sidechain must name another audio track in this sequence", [
            ...trackPath,
            "ducking",
            "sidechainTrackIds",
            d,
          ]);
        }
      });
    }

    track.items.forEach((item, k) => {
      const itemPath = [...trackPath, "items", k];
      const allowed: readonly string[] = allowedItemKinds[track.kind];
      if (!allowed.includes(item.kind)) {
        issue(`A ${track.kind} track cannot hold a ${item.kind} item`, [...itemPath, "kind"]);
      }
      if (!sameRate(item.range.in)) {
        issue("Item range must use the sequence rate", [...itemPath, "range"]);
      }

      checkItem(item, itemPath, ctx);
    });
    checkTransitions(track, trackPath, rate, assets, issue);
  });
}

function findCycle(sequences: readonly Sequence[], edges: ReadonlySet<string>): number {
  const children = new Map<string, string[]>();
  for (const edge of edges) {
    const [from, to] = edge.split(">") as [string, string];
    children.set(from, [...(children.get(from) ?? []), to]);
  }
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string): boolean => {
    const seen = state.get(id);
    if (seen === "visiting") return true;
    if (seen === "done") return false;
    state.set(id, "visiting");
    const cyclic = (children.get(id) ?? []).some(visit);
    state.set(id, "done");
    return cyclic;
  };
  return sequences.findIndex((sequence) => visit(sequence.id));
}

export const projectSchema = z
  .object({
    id: z.uuid(),
    name,
    assets: z.array(assetSchema),
    sequences: z.array(sequenceSchema),
    activeSequenceId: z.uuid().nullable(),
  })
  .strict()
  .superRefine((project, ctx) => {
    const issue = (message: string, path: Path) => ctx.addIssue({ code: "custom", message, path });

    const seen = new Set<string>([project.id]);
    const claim = (id: string, path: Path) => {
      if (seen.has(id)) issue("Duplicate id", path);
      seen.add(id);
    };
    project.assets.forEach((asset, i) => claim(asset.id, ["assets", i, "id"]));
    project.sequences.forEach((sequence, i) => {
      claim(sequence.id, ["sequences", i, "id"]);
      sequence.tracks.forEach((track, j) => {
        claim(track.id, ["sequences", i, "tracks", j, "id"]);
        track.items.forEach((item, k) =>
          claim(item.id, ["sequences", i, "tracks", j, "items", k, "id"]),
        );
        if (track.kind === "video" || track.kind === "audio")
          track.transitions?.forEach((tr, n) =>
            claim(tr.id, ["sequences", i, "tracks", j, "transitions", n, "id"]),
          );
      });
    });

    const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
    const sequenceIds = new Set(project.sequences.map((sequence) => sequence.id));
    const edges = new Set<string>();
    project.sequences.forEach((sequence, i) =>
      checkSequence(sequence, ["sequences", i], assets, sequenceIds, edges, issue),
    );
    const cyclic = findCycle(project.sequences, edges);
    if (cyclic >= 0) issue("Nested sequences form a cycle", ["sequences", cyclic]);

    if (project.activeSequenceId === null) {
      if (project.sequences.length > 0) issue("Active sequence is required", ["activeSequenceId"]);
    } else if (!sequenceIds.has(project.activeSequenceId)) {
      issue("Active sequence does not exist", ["activeSequenceId"]);
    }
  });

type Asset = z.infer<typeof assetSchema>;
export type Transform = z.infer<typeof transformSchema>;
export type Keyframe = z.infer<typeof keyframeSchema>;
export type TransformProperty = (typeof TRANSFORM_PROPERTIES)[number];
export type VideoItem = z.infer<typeof videoItemSchema>;
type AudioItem = z.infer<typeof audioItemSchema>;
export type ImageItem = z.infer<typeof imageItemSchema>;
export type CaptionItem = z.infer<typeof captionItemSchema>;
export type CaptionWord = z.infer<typeof captionWordSchema>;
export type GraphicsLayer = z.infer<typeof graphicsLayerSchema>;
export type GraphicsItem = z.infer<typeof graphicsItemSchema>;
type MidiItem = z.infer<typeof midiItemSchema>;
export type TimelineItem = z.infer<typeof timelineItemSchema>;
export type Track = z.infer<typeof trackSchema>;
export type Transition = z.infer<typeof transitionSchema>;
export type TransitionKind = (typeof TRANSITION_KINDS)[number];
export type Sequence = z.infer<typeof sequenceSchema>;
export type Project = z.infer<typeof projectSchema>;

// The asset an item plays, or null for items without media and nested-sequence sources.
export function itemAssetId(item: TimelineItem): string | null {
  if (item.kind === "image") return item.assetId;
  if ((item.kind === "video" || item.kind === "audio") && item.source.kind === "asset")
    return item.source.assetId;
  return null;
}

// Where a sequence ends: the latest item out point across all tracks (0 when empty).
export function resolveSequence(project: Project, sequenceId?: string): Sequence {
  const id = sequenceId ?? project.activeSequenceId;
  const sequence = project.sequences.find((s) => s.id === id);
  if (sequence) return sequence;
  throw new Error(
    sequenceId
      ? `No sequence ${sequenceId}. Check the ids in read_project.`
      : "The project has no sequence yet. Add one with edit_timeline.",
  );
}

export function sequenceEndFrame(sequence: Sequence): number {
  return Math.max(0, ...sequence.tracks.flatMap((t) => t.items.map((i) => i.range.out.value)));
}
