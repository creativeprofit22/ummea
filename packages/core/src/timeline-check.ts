import { IDENTITY_TRANSFORM, type Key } from "./keyframes";
import { EASING_HELP, easingSpec } from "./motion";
import { isForm, solidLayers } from "./form-ends";
import { filledText, marksColour, marksText } from "./repeat";
import { soundKeyValues } from "./item-sound";
import { cameraFields } from "./scene-camera";
import { bendProblem } from "./text-parts";
import { hasGradient } from "./texture";
import type { Sequence, Track } from "./timeline";
import {
  type Asset,
  type AudioItem,
  type CaptionItem,
  type GraphicsItem,
  type ImageItem,
  GRAPHICS_ONLY_PROPERTIES,
  isGraphicsOnly,
  itemLength,
  type MidiItem,
  type TimelineItem,
  transformSchema,
  type VideoItem,
} from "./timeline-items";
import { checkTransitions } from "./timeline-transitions";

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
  lottie: ["lottie"],
  texture: ["image"],
} as const;

export type Path = (string | number)[];
export type Report = (message: string, path: Path) => void;

// Project-wide values every sequence check shares; built once in projectSchema.
export type ProjectCheckContext = {
  assets: ReadonlyMap<string, Asset>;
  sequenceIds: ReadonlySet<string>;
  edges: Set<string>;
  issue: Report;
};

function checkKeyframes<P extends string>(
  keys: readonly Key<P>[],
  fields: Record<P, { safeParse: (value: unknown) => { success: boolean } }>,
  length: number,
  path: Path,
  issue: Report,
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
    if (!fields[key.property].safeParse(key.value).success) {
      issue(`Keyframe value is out of range for ${key.property}`, [...path, i, "value"]);
    }
    if (key.easing !== undefined && easingSpec(key.easing) === undefined) {
      issue(`Unknown easing: use one of ${EASING_HELP}`, [...path, i, "easing"]);
    }
  });
}

type ItemContext = ProjectCheckContext & {
  sequenceId: string;
  rate: Sequence["rate"];
  sameRate: (time: { rateNumerator: number; rateDenominator: number }) => boolean;
};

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
  const keysPath = [...itemPath, "soundKeys"];
  checkKeyframes(item.soundKeys ?? [], soundKeyValues, itemLength(item), keysPath, ctx.issue);
  if (item.source.kind === "asset") {
    checkAsset(item.kind, item.source.assetId, [...itemPath, "source", "assetId"], ctx);
  } else if (!ctx.sequenceIds.has(item.source.sequenceId)) {
    ctx.issue("Nested sequence does not exist", [...itemPath, "source", "sequenceId"]);
  } else {
    ctx.edges.add(`${ctx.sequenceId}>${item.source.sequenceId}`);
  }
}

// Renderers for video and image ignore these, so a fixed non-identity value would vanish silently.
function checkFixedTransform(item: VideoItem | ImageItem, itemPath: Path, issue: Report): void {
  for (const key of Object.keys(GRAPHICS_ONLY_PROPERTIES)) {
    if (!isGraphicsOnly(key)) continue;
    const value = item.transform[key];
    if (value !== undefined && value !== IDENTITY_TRANSFORM[key]) {
      issue(`Only graphics items can use ${key} (${GRAPHICS_ONLY_PROPERTIES[key]})`, [
        ...itemPath,
        "transform",
        key,
      ]);
    }
  }
}

function checkVisualKeyframes(
  item: VideoItem | ImageItem | CaptionItem | GraphicsItem,
  itemPath: Path,
  ctx: ItemContext,
): void {
  if (!item.keyframes) return;
  if (item.kind !== "graphics") {
    item.keyframes.forEach((key, i) => {
      if (isGraphicsOnly(key.property)) {
        ctx.issue(
          `Only graphics items can key ${key.property} (${GRAPHICS_ONLY_PROPERTIES[key.property]})`,
          [...itemPath, "keyframes", i, "property"],
        );
      }
    });
  }
  // A split repeat's later piece keeps the keys from before the cut.
  const played = item.kind === "graphics" ? (item.repeat?.startFrame ?? 0) : 0;
  const path = [...itemPath, "keyframes"];
  checkKeyframes(item.keyframes, transformSchema.shape, itemLength(item) + played, path, ctx.issue);
}

// Without what it drives the value would do nothing, silently.
function checkUnused(
  item: GraphicsItem,
  property:
    | "pathPermille"
    | "flowPermille"
    | "drawStartPermille"
    | "glowPermille"
    | "lettersPermille"
    | "textPathPermille"
    | "formPermille",
  needs: string,
  itemPath: Path,
  issue: Report,
): void {
  const message = `${property} needs ${needs}`;
  const key = item.keyframes?.findIndex((k) => k.property === property) ?? -1;
  if (key >= 0) issue(message, [...itemPath, "keyframes", key, "property"]);
  const value = item.transform[property] ?? IDENTITY_TRANSFORM[property];
  if (value !== IDENTITY_TRANSFORM[property]) issue(message, [...itemPath, "transform", property]);
}

type Repeat = NonNullable<GraphicsItem["repeat"]>;

function checkPathSpacing(repeat: Repeat, at: Path, issue: Report): void {
  const clash = (["step", "columns"] as const).find((key) => repeat[key] !== undefined);
  if (clash) issue("Use step or path for spacing, not both", [...at, clash]);
}

function checkStepSpacing(repeat: Repeat, at: Path, issue: Report): void {
  if (!repeat.step) issue("repeat needs step, or a path to spread along", at);
  if (repeat.gapPermille !== undefined) issue("gapPermille needs path", [...at, "gapPermille"]);
}

// Each "each" mark a layer can carry, and the repeat list that fills it in.
const REPEAT_MARKS = [
  {
    list: "colors",
    marks: marksColour,
    field: [],
    needsList: 'Colour "each" needs repeat.colors',
    needsMark: 'repeat.colors needs a layer with colour "each"',
  },
  {
    list: "texts",
    marks: marksText,
    field: ["text"],
    needsList: "{each} in text needs repeat.texts",
    needsMark: "repeat.texts needs {each} in a layer's text",
  },
] as const;

function checkRepeatMarks(item: GraphicsItem, itemPath: Path, issue: Report): void {
  const found = REPEAT_MARKS.map((mark) => ({
    ...mark,
    layer: item.layers.findIndex(mark.marks),
    listed: item.repeat?.[mark.list] !== undefined,
  }));
  for (const { layer, listed, field, needsList } of found) {
    if (layer >= 0 && !listed) issue(needsList, [...itemPath, "layers", layer, ...field]);
  }
  for (const { layer, listed, list, needsMark } of found) {
    if (listed && layer < 0) issue(needsMark, [...itemPath, "repeat", list]);
  }
}

// Text along a path has rules a copy's own words can break.
function checkBentTexts({ layers, repeat }: GraphicsItem, itemPath: Path, issue: Report): void {
  for (const layer of layers) {
    if (layer.kind !== "text" || !layer.onPath || !marksText(layer)) continue;
    repeat?.texts?.forEach((own, i) => {
      const problem = bendProblem(filledText(layer.text, own));
      if (problem) issue(problem, [...itemPath, "repeat", "texts", i]);
    });
  }
}

// Spacing that contradicts itself, and marks or lists that would do nothing, silently.
function checkRepeat(item: GraphicsItem, itemPath: Path, issue: Report): void {
  if (item.repeat) {
    const checkSpacing = item.path ? checkPathSpacing : checkStepSpacing;
    checkSpacing(item.repeat, [...itemPath, "repeat"], issue);
  }
  checkRepeatMarks(item, itemPath, issue);
  checkBentTexts(item, itemPath, issue);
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
      checkFixedTransform(item, itemPath, ctx.issue);
      checkVisualKeyframes(item, itemPath, ctx);
      break;
    case "audio":
      checkMediaSource(item, itemPath, ctx);
      if (item.fades && item.fades.inFrames + item.fades.outFrames > itemLength(item)) {
        ctx.issue("Fades cannot be longer than the item", [...itemPath, "fades"]);
      }
      break;
    case "image":
      checkFixedTransform(item, itemPath, ctx.issue);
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
      if (!item.path) checkUnused(item, "pathPermille", "path", itemPath, ctx.issue);
      if (!item.layers.some(hasGradient))
        checkUnused(
          item,
          "flowPermille",
          "a layer with a gradient texture, strokeColors or shadow colors",
          itemPath,
          ctx.issue,
        );
      if (!item.layers.some((l) => l.kind === "shape"))
        checkUnused(item, "drawStartPermille", "a shape layer", itemPath, ctx.issue);
      if (!item.layers.some((l) => l.glow))
        checkUnused(item, "glowPermille", "a layer with glow", itemPath, ctx.issue);
      if (!item.layers.some((l) => l.kind === "text" && l.letters))
        checkUnused(item, "lettersPermille", "a text layer with letters", itemPath, ctx.issue);
      if (!item.layers.some((l) => l.kind === "text" && l.onPath))
        checkUnused(item, "textPathPermille", "a text layer with onPath", itemPath, ctx.issue);
      if (!item.layers.some(isForm))
        checkUnused(
          item,
          "formPermille",
          'a particles layer with shape "form"',
          itemPath,
          ctx.issue,
        );
      checkRepeat(item, itemPath, ctx.issue);
      item.layers.forEach((layer, l) => {
        const at = [...itemPath, "layers", l];
        if (layer.kind === "lottie") checkAsset("lottie", layer.assetId, [...at, "assetId"], ctx);
        for (const { path, layer: solid } of solidLayers(layer))
          if ("texture" in solid && solid.texture?.kind === "image")
            checkAsset(
              "texture",
              solid.texture.assetId,
              [...at, ...path, "texture", "assetId"],
              ctx,
            );
      });
      break;
    case "midi":
      checkMidi(item, itemPath, ctx.issue);
      break;
  }
}

export function checkSequence(
  sequence: Sequence,
  sequencePath: Path,
  project: ProjectCheckContext,
): void {
  const { rate } = sequence;
  const { issue } = project;
  const sameRate = (time: { rateNumerator: number; rateDenominator: number }) =>
    time.rateNumerator === rate.numerator && time.rateDenominator === rate.denominator;
  const audioTrackIds = new Set(sequence.tracks.filter((t) => t.kind === "audio").map((t) => t.id));
  const ctx: ItemContext = { ...project, sequenceId: sequence.id, rate, sameRate };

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
    checkTransitions(track, trackPath, ctx);
  });
  checkFollow(sequence, sequencePath, issue);
  const cameraPath = [...sequencePath, "camera", "keyframes"];
  checkKeyframes(sequence.camera?.keyframes ?? [], cameraFields, Infinity, cameraPath, issue);
}

const LEADER_KINDS: readonly TimelineItem["kind"][] = ["video", "image", "graphics"];

function checkFollow(sequence: Sequence, sequencePath: Path, issue: Report): void {
  const all = sequence.tracks.flatMap((track, j) =>
    track.items.map((item, k) => ({
      item,
      id: item.id,
      path: [...sequencePath, "tracks", j, "items", k, "follow"],
    })),
  );
  const kinds = new Map(all.map(({ item }) => [item.id, item.kind]));
  const edges = new Set<string>();
  const leaders = new Map<string, string>();
  for (const { item, path } of all) {
    if (item.kind !== "graphics" || !item.follow) continue;
    const leaderId = item.follow.itemId;
    const kind = kinds.get(leaderId);
    edges.add(`${item.id}>${leaderId}`);
    leaders.set(item.id, leaderId);
    if (kind === undefined) {
      issue(
        `Item ${item.id} follows ${leaderId}, which is not in this sequence. Clear its follow or follow another item`,
        [...path, "itemId"],
      );
    } else if (!LEADER_KINDS.includes(kind)) {
      issue(
        `Item ${item.id} can't follow ${leaderId} (${kind}). Follow a video, image or graphics item`,
        [...path, "itemId"],
      );
    }
  }
  if (edges.size === 0) return;
  // findCycle may return an item that only leads into the circle; the first repeat is in it.
  let id = all[findCycle(all, edges)]?.id;
  const seen = new Set<string>();
  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    id = leaders.get(id);
  }
  const looped = all.find((entry) => entry.id === id);
  if (looped) {
    issue(
      `Item ${looped.id} follows in a circle. Clear follow on one item in the circle`,
      looped.path,
    );
  }
}

// The first node that leads into a cycle of `from>to` edges, or -1.
export function findCycle(nodes: readonly { id: string }[], edges: ReadonlySet<string>): number {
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
  return nodes.findIndex((node) => visit(node.id));
}
