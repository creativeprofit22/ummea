// Context, schemas and small helpers shared by the video agent's tool modules.
import { existsSync } from "node:fs";
import type { ToolImage } from "@ummea/agent";
import { itemAssetId, type Project, type ReadonlyStylePreset, type Sequence } from "@ummea/core";
import { z } from "zod";
import type { Runner } from "./analyse";
import type { Decode } from "./reference";
import type { Log } from "./ffmpeg";
import type { Journal } from "./journal";
import type { Kie } from "./kie";
import type { PartError } from "./media-cache";
import type { SoundLibrary } from "./sound-library";
import type { PaidBudget } from "./paid-budget";
import type { SoundMaker } from "./sound-maker";
import type { Stock } from "./stock";

export interface VideoToolsContext {
  readonly journal: Journal;
  readonly projectId: string;
  readonly runId: string;
  readonly appDataDir: string;
  readonly toolsDir: string;
  readonly cacheDir: string;
  readonly getKey: () => Promise<string | null>;
  readonly fetch?: typeof globalThis.fetch;
  readonly log: Log;
  readonly style?: ReadonlyStylePreset;
  // render_draft's sheets are not counted.
  readonly maxImagesPerRun?: number;
  // view_frames returns pictures as the export draws them, not shrunk draft frames.
  readonly fullSizeFrames?: boolean;
  // The project's own folder; exports go in its exports/ subfolder (else under appDataDir).
  readonly projectFolder?: string | null;
  // Test seam: replaces FFmpeg for frame grabs and analysis.
  readonly run?: Runner;
  // Test seam: the reference decode path to try first (else the app picks).
  readonly referenceDecode?: Decode;
  // Pexels and Pixabay; missing in bench scripts and most tests.
  readonly stock?: Stock;
  // kie.ai image generation; missing in bench scripts and most tests.
  readonly kie?: Kie;
  // The sounds shared by every project; missing in bench scripts and most tests.
  readonly library?: SoundLibrary;
  // Makes paid sounds into the library; missing in bench scripts and most tests.
  readonly sounds?: SoundMaker;
  // Counts money set aside for running jobs; the journal's own budget when missing.
  readonly paid?: PaidBudget;
}

// For tools that render a draft or read whole media files; a busy machine takes minutes.
export const MEDIA_TOOL_TIMEOUT_MS = 30 * 60_000;

export const uuid = z.uuid();
export const draftSource = z.object({ kind: z.literal("draft"), sequenceId: uuid.optional() });
export const assetSource = z.object({ kind: z.literal("asset"), assetId: uuid });

export const timeRange = z.object({ startS: z.number(), endS: z.number() });
export type TimeWindow = z.infer<typeof timeRange>;

export function checkTimeWindow({ startS, endS }: TimeWindow, durationS: number) {
  if (startS < 0 || endS > durationS || endS <= startS)
    throw new Error(
      `Range ${startS}-${endS} s is not valid. Pass startS before endS, both within 0-${durationS} s.`,
    );
}

export const jpegImage = async (path: string): Promise<ToolImage> => ({
  data: Buffer.from(await Bun.file(path).bytes()).toString("base64"),
  mimeType: "image/jpeg",
});
export const round2 = (n: number) => Math.round(n * 100) / 100;
export const fps = (s: Sequence) => s.rate.numerator / s.rate.denominator;
export const isPartError = (v: unknown): v is PartError =>
  typeof v === "object" && v !== null && "error" in v;
// The first line of the failure, short, so the agent can tell the user what broke.
export const partReason = (p: PartError | undefined) => {
  if (!p) return "unknown";
  const line = p.message?.trim().split("\n")[0]?.slice(0, 200);
  return line ? `${p.error}: ${line}` : p.error;
};

export const notFound = (what: string, id: string) =>
  `No ${what} ${id}. Check the ids in read_project.`;

export function pickAsset(project: Project, assetId: string) {
  const asset = project.assets.find((a) => a.id === assetId);
  if (!asset) throw new Error(notFound("asset", assetId));
  if (!existsSync(asset.path))
    throw new Error(`Media for asset ${assetId} is missing at ${asset.path}. Tell the user.`);
  return asset;
}

// The seek for an asset frame: none for a still image's start.
export const seekTime = (asset: Project["assets"][number], seconds: number) =>
  asset.media === "image" && seconds === 0 ? null : seconds;

// Placement of an asset on a sequence, for candidates, snapping and beats in its frames.
export function placedItem(project: Project, assetId: string, itemId: string) {
  for (const sequence of project.sequences) {
    for (const track of sequence.tracks) {
      const item = track.items.find((i) => i.id === itemId);
      if (!item) continue;
      if ((item.kind !== "video" && item.kind !== "audio") || itemAssetId(item) !== assetId)
        throw new Error(
          `Item ${itemId} does not show asset ${assetId}. Pass a video or audio item placing it.`,
        );
      return { sequence, item };
    }
  }
  throw new Error(notFound("item", itemId));
}
export type PlacedItem = ReturnType<typeof placedItem>;
