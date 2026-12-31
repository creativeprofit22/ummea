// The place_icon tool: a bundled icon, found by name, or the user's own file, placed as ordinary shape
// layers. The icon files come from scripts/vendor-icons.ts.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  findIcon,
  iconLayers,
  layerColorSchema,
  type Command,
  type IconSet,
  type Project,
  type TimelineItem,
} from "@ummea/core";
import type { AgentTool } from "@ummea/agent";
import { z } from "zod";
import { journaledTool } from "./agent-tools";
import { findItem } from "./device-edit";
import type { Log } from "./ffmpeg";
import { keptSvg, loadPicture, shapesOf } from "./svg-import";
import { notFound, pickAsset, uuid, type VideoToolsContext } from "./video-shared";

// The built app keeps them beside the main script; dev and tests read them from assets.
const ICON_DIRS = [join(import.meta.dir, "icons"), join(import.meta.dir, "../../assets/icons")];
const FILES = { line: "lucide.json", solid: "phosphor-fill.json" } as const;
type Family = keyof typeof FILES;

const loaded: Partial<Record<Family, IconSet>> = {};
export function iconSet(family: Family, log: Log, dirs: readonly string[] = ICON_DIRS): IconSet {
  const kept = loaded[family];
  if (kept && dirs === ICON_DIRS) return kept;
  const started = performance.now();
  const paths = dirs.map((dir) => join(dir, FILES[family]));
  const path = paths.find((p) => existsSync(p));
  if (!path)
    throw new Error(
      `The app's ${family} icon file is missing (${paths.join(" or ")}). Tell the user; draw the icon with edit_timeline.`,
    );
  const set = JSON.parse(readFileSync(path, "utf8")) as IconSet;
  const count = Object.keys(set.icons).length;
  log(`${family} icons loaded: ${count} in ${Math.round(performance.now() - started)} ms`);
  return (loaded[family] = set);
}

const FAINT = { lineWidth: 1.5, px: 60 };

const parameters = z.object({
  name: z.string().min(1).max(100).optional(),
  assetId: uuid.describe("instead of name: the user's own logo or icon, an image asset").optional(),
  itemId: uuid.describe("new, or a graphics item to redraw where it is"),
  trackId: uuid.optional(),
  startFrame: z.int().nonnegative().optional(),
  endFrame: z.int().positive().optional(),
  xPermille: z.number().optional(),
  yPermille: z.number().optional(),
  sizePermille: z.number().positive().max(1_000).describe("of frame height; assetId: longer side"),
  color: layerColorSchema.describe("needed with name; absent keeps the file's own").optional(),
  solid: z.boolean().optional(),
  lineWidth: z.number().min(0.25).max(4).describe("on a 24-unit icon, default 2").optional(),
});
type Input = z.output<typeof parameters>;
type Frame = Project["sequences"][number];
type Layers = Extract<TimelineItem, { kind: "graphics" }>["layers"];
/** What was placed: `says` goes in the reply after its name. */
type Drawing = { layers: Layers; says: string; hasLines: boolean; notes?: string[] };

const counted = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const pixels = ({ sizePermille }: Input, { height }: Frame) =>
  Math.round((sizePermille * height) / 1_000);
// Waits only for a file, so a bundled icon is placed at once.
const withLayers = (layers: Layers | Promise<Layers>, command: (layers: Layers) => Command) =>
  layers instanceof Promise ? layers.then((l) => [command(l)]) : [command(layers)];

const PLACING = ["trackId", "startFrame", "endFrame", "xPermille", "yPermille"] as const;

export function createPlaceIconTool(ctx: VideoToolsContext): AgentTool {
  // Kept from the edit for its reply.
  const drawings = new WeakMap<Input, Drawing>();

  function bundled(input: Input, asked: string, frame: Frame): Drawing {
    const family: Family = input.solid ? "solid" : "line";
    const set = iconSet(family, ctx.log);
    const { name, others } = findIcon(set, asked);
    if (name) {
      if (input.color === undefined) throw new Error("color is missing: an icon needs one.");
      const layers = iconLayers(set.icons[name]!, set.size, frame, {
        ...input,
        color: input.color,
      });
      return {
        layers,
        says: `${name} (${family}, ${counted(layers.length, "layer")}, ${pixels(input, frame)} px).${others.length > 0 ? ` Also: ${others.join(", ")}.` : ""}`,
        hasLines: family === "line",
      };
    }
    const other = family === "line" ? "solid" : "line";
    const found = findIcon(iconSet(other, ctx.log), asked);
    const elsewhere = [...(found.name ? [found.name] : []), ...found.others].slice(0, 5);
    throw new Error(
      [
        `No ${family} icon fits "${asked}". Nearest: ${others.join(", ") || "none"}.`,
        `In ${other}: ${elsewhere.join(", ") || "none"}.`,
        "Call again with one of these or a plainer word.",
        "Real brands' marks are not here: use the brand's own file (import_media, then assetId), a plain icon or its name in text, never a lookalike.",
      ].join(" "),
    );
  }

  // The user's file: shapes if it is a simple SVG, else the picture in one layer.
  async function own(input: Input, project: Project, frame: Frame): Promise<Drawing> {
    const { path, name, media } = pickAsset(project, input.assetId!);
    if (media !== "image")
      throw new Error(`assetId: ${name} is ${media}. Use an image asset, or put it on a track.`);
    const { color, lineWidth, solid } = input;
    const px = `${pixels(input, frame)} px`;
    const svg = keptSvg(path);
    const shapes = svg && (await shapesOf(svg, frame, input));
    const useless = (names: Record<string, unknown>, why: string) => {
      const given = Object.keys(names).filter((key) => names[key] !== undefined);
      return given.length > 0 ? [`Note: ${given.join(", ")} did nothing: ${why}.`] : [];
    };
    if (shapes && "layers" in shapes) {
      const { layers, colours, lines } = shapes;
      return {
        layers,
        says: `${name} (${counted(layers.length, "shape")}, ${px}).`,
        hasLines: lines > 0,
        notes: [
          ...useless({ solid }, "the file decides"),
          ...(lines === 0 ? useless({ lineWidth }, "it has no lines") : []),
          ...(color !== undefined && colours > 1
            ? [`Note: color painted its ${colours} colours alike; leave it out to keep them.`]
            : []),
        ],
      };
    }
    const { width, height } = await loadPicture(path);
    const k = input.sizePermille / Math.max(width, height);
    const [w, h] = [(width * k * frame.height) / frame.width, height * k];
    return {
      layers: [
        {
          kind: "rect",
          box: {
            xPermille: 500 - w / 2,
            yPermille: 500 - h / 2,
            widthPermille: w,
            heightPermille: h,
          },
          color: "#00000000",
          texture: { kind: "image", assetId: input.assetId!, fit: "cover" },
        },
      ],
      says: `${name} as a picture (${px})${shapes ? `, because it uses ${shapes.uses}` : ""}.`,
      hasLines: false,
      notes: useless({ color, lineWidth, solid }, "it is a picture"),
    };
  }

  function drawn(input: Input, project: Project, frame: Frame) {
    const keep = (drawing: Drawing) => {
      drawings.set(input, drawing);
      return drawing.layers;
    };
    if ((input.name === undefined) === (input.assetId === undefined))
      throw new Error("Give name (a bundled icon) or assetId (the user's file), exactly one.");
    return input.name === undefined
      ? own(input, project, frame).then(keep)
      : keep(bundled(input, input.name, frame));
  }

  function commands(input: Input, project: Project): Command[] | Promise<Command[]> {
    const { itemId, trackId, startFrame, endFrame } = input;
    const existing = findItem(project, itemId);
    if (existing) {
      if (existing.item.kind !== "graphics")
        throw new Error(`itemId: ${itemId} is not a graphics item. Use a new UUID.`);
      return withLayers(drawn(input, project, existing.sequence), (value) => ({
        type: "setProperty",
        target: "item",
        id: itemId,
        key: "layers",
        value,
      }));
    }
    if (trackId === undefined || startFrame === undefined || endFrame === undefined)
      throw new Error(`New item ${itemId} needs trackId, startFrame and endFrame.`);
    if (endFrame <= startFrame) throw new Error(`endFrame must be over startFrame ${startFrame}.`);
    const sequence = project.sequences.find((s) => s.tracks.some((t) => t.id === trackId));
    const track = sequence?.tracks.find((t) => t.id === trackId);
    if (!sequence || !track) throw new Error(notFound("track", trackId));
    if (track.kind !== "graphics")
      throw new Error(`trackId: ${trackId} is a ${track.kind} track. Use a graphics track.`);
    const { numerator: rateNumerator, denominator: rateDenominator } = sequence.rate;
    const at = (value: number) => ({ value, rateNumerator, rateDenominator });
    return withLayers(drawn(input, project, sequence), (layers) => ({
      type: "addItem",
      sequenceId: sequence.id,
      trackId,
      index: track.items.length,
      item: {
        id: itemId,
        kind: "graphics",
        range: { in: at(startFrame), out: at(endFrame) },
        transform: {
          positionXPermille: input.xPermille ?? 0,
          positionYPermille: input.yPermille ?? 0,
          scaleXPermille: 1_000,
          scaleYPermille: 1_000,
          rotationMilliDegrees: 0,
          opacityPermille: 1_000,
        },
        layers,
      },
    }));
  }

  function notes(input: Input, before: Project, after: Project): string {
    const { says, hasLines, notes: own = [] } = drawings.get(input)!;
    const placed = findItem(after, input.itemId)!;
    const existed = findItem(before, input.itemId) !== undefined;
    const keys = "keyframes" in placed.item ? placed.item.keyframes : undefined;
    const px = pixels(input, placed.sequence);
    const { lineWidth } = input;
    const ignored = PLACING.filter((key) => input[key] !== undefined);
    const lines = [
      `Placed ${says}`,
      ...own,
      lineWidth !== undefined &&
        input.name !== undefined &&
        !hasLines &&
        "Note: lineWidth does nothing on a solid icon.",
      lineWidth !== undefined &&
        hasLines &&
        lineWidth < FAINT.lineWidth &&
        px < FAINT.px &&
        `Note: lineWidth ${lineWidth} looks faint at ${px} px; use 2.`,
      existed &&
        !hasLines &&
        keys?.some((k) => k.property === "drawPermille") &&
        `Note: its draw-on keys do nothing on ${input.name === undefined ? "a drawing without lines" : "a solid icon"}; use pop or a wipe.`,
      ignored.length > 0 &&
        existed &&
        `Note: the item was there already and kept its place and time; ${ignored.join(", ")} did nothing. Change them with edit_timeline.`,
    ];
    return lines.filter(Boolean).join("\n");
  }

  return journaledTool(
    { journal: ctx.journal, projectId: ctx.projectId, runId: ctx.runId },
    {
      name: "place_icon",
      description:
        "Place a clean icon, by name or search words, or the user's own file by assetId, as editable shape layers in a graphics item: lines, or solid; a complex file as a picture. A new item needs trackId, startFrame, endFrame; x, y run from the frame's middle to the icon's.",
      parameters,
      toCommands: commands,
      notes,
    },
  );
}
