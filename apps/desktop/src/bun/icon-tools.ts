// The place_icon tool: a bundled icon, found by name, placed as ordinary shape layers. The icon files
// come from scripts/vendor-icons.ts.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  findIcon,
  iconLayers,
  layerColorSchema,
  type Command,
  type IconSet,
  type Project,
} from "@ummea/core";
import type { AgentTool } from "@ummea/agent";
import { z } from "zod";
import { journaledTool } from "./agent-tools";
import { findItem } from "./device-edit";
import type { Log } from "./ffmpeg";
import { notFound, uuid, type VideoToolsContext } from "./video-shared";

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
  name: z.string().min(1).max(100),
  itemId: uuid.describe("new, or a graphics item to redraw where it is"),
  trackId: uuid.optional(),
  startFrame: z.int().nonnegative().optional(),
  endFrame: z.int().positive().optional(),
  xPermille: z.number().optional(),
  yPermille: z.number().optional(),
  sizePermille: z.number().positive().max(1_000).describe("of frame height"),
  color: layerColorSchema,
  solid: z.boolean().optional(),
  lineWidth: z.number().min(0.25).max(4).describe("on a 24-unit icon, default 2").optional(),
});
type Input = z.output<typeof parameters>;

const PLACING = ["trackId", "startFrame", "endFrame", "xPermille", "yPermille"] as const;

export function createPlaceIconTool(ctx: VideoToolsContext): AgentTool {
  const familyOf = ({ solid }: Input): Family => (solid ? "solid" : "line");

  function pick(input: Input) {
    const family = familyOf(input);
    const set = iconSet(family, ctx.log);
    const { name, others } = findIcon(set, input.name);
    if (name) return { family, set, name, others };
    const other = family === "line" ? "solid" : "line";
    const found = findIcon(iconSet(other, ctx.log), input.name);
    const elsewhere = [...(found.name ? [found.name] : []), ...found.others].slice(0, 5);
    throw new Error(
      [
        `No ${family} icon fits "${input.name}". Nearest: ${others.join(", ") || "none"}.`,
        `In ${other}: ${elsewhere.join(", ") || "none"}.`,
        "Call again with one of these or a plainer word.",
        "Real brands' marks are not here: use the brand's own file, a plain icon or its name in text, never a lookalike.",
      ].join(" "),
    );
  }

  const layersOf = (input: Input, frame: Project["sequences"][number]) => {
    const { set, name } = pick(input);
    return iconLayers(set.icons[name]!, set.size, frame, input);
  };

  function command(input: Input, project: Project): Command {
    const { itemId, trackId, startFrame, endFrame } = input;
    const existing = findItem(project, itemId);
    if (existing) {
      if (existing.item.kind !== "graphics")
        throw new Error(`itemId: ${itemId} is not a graphics item. Use a new UUID.`);
      const value = layersOf(input, existing.sequence);
      return { type: "setProperty", target: "item", id: itemId, key: "layers", value };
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
    return {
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
        layers: layersOf(input, sequence),
      },
    };
  }

  function notes(input: Input, before: Project, after: Project): string {
    const { family, name, others } = pick(input);
    const placed = findItem(after, input.itemId)!;
    const layers = placed.item.kind === "graphics" ? placed.item.layers.length : 0;
    const existed = findItem(before, input.itemId) !== undefined;
    const keys = "keyframes" in placed.item ? placed.item.keyframes : undefined;
    const px = Math.round((input.sizePermille * placed.sequence.height) / 1_000);
    const { lineWidth } = input;
    const ignored = PLACING.filter((key) => input[key] !== undefined);
    const lines = [
      `Placed ${name} (${family}, ${layers} layer${layers === 1 ? "" : "s"}, ${px} px).${others.length > 0 ? ` Also: ${others.join(", ")}.` : ""}`,
      lineWidth !== undefined &&
        family === "solid" &&
        "Note: lineWidth does nothing on a solid icon.",
      lineWidth !== undefined &&
        family === "line" &&
        lineWidth < FAINT.lineWidth &&
        px < FAINT.px &&
        `Note: lineWidth ${lineWidth} looks faint at ${px} px; use 2.`,
      existed &&
        family === "solid" &&
        keys?.some((k) => k.property === "drawPermille") &&
        "Note: its draw-on keys do nothing on a solid icon; use pop or a wipe.",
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
        "Place a clean icon, by name or search words, as editable shape layers in a graphics item: lines, or solid. A new item needs trackId, startFrame, endFrame; x, y run from the frame's middle to the icon's.",
      parameters,
      toCommands: (input, project) => [command(input, project)],
      notes,
    },
  );
}
