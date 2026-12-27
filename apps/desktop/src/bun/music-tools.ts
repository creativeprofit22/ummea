// The analyse_music tool: beats, tempo, key and sections, in source seconds or sequence frames.
import { defineTool, type AgentTool } from "@ummea/agent";
import { itemFrameAt, type Project, type Sequence } from "@ummea/core";
import { z } from "zod";
import { failed, guarded } from "./agent-tools";
import type { ViewFramesDeps } from "./frame-tools";
import type { MediaAnalysis, PartError } from "./media-cache";
import {
  MEDIA_TOOL_TIMEOUT_MS,
  isPartError,
  partReason,
  pickAsset,
  placedItem,
  uuid,
} from "./video-shared";

const MAX_BEATS = 200;

type Beats = Exclude<MediaAnalysis["beats"], PartError | undefined>;
type BeatLabel = (s: number) => string | null;
type Deps = Pick<ViewFramesDeps, "analyse"> & { load: () => { project: Project } };

// Source seconds, or the sequence frame when the item shows that moment.
export function beatLabel(
  placed: { item: Parameters<typeof itemFrameAt>[0]; sequence: Sequence } | null,
): BeatLabel {
  if (!placed) return (s) => s.toFixed(2);
  const frameAt = itemFrameAt(placed.item, placed.sequence.rate);
  return (s) => {
    const frame = frameAt(s);
    return frame === null ? null : `f${frame}`;
  };
}

export function beatRows(beats: Beats, fromS: number, toS: number | undefined, at: BeatLabel) {
  const down = new Set(beats.downbeats);
  const to = toS ?? Number.POSITIVE_INFINITY;
  return beats.beats.flatMap((s) => {
    const label = s >= fromS && s < to ? at(s) : null;
    return label === null ? [] : [{ s, row: down.has(s) ? `${label} *` : label }];
  });
}

export function musicKey(music: MediaAnalysis["music"]): string {
  if (isPartError(music)) return `key unknown (${partReason(music)})`;
  const key = music?.tone?.key;
  return key ? `key ${key.tonic} ${key.mode} (${key.confidence})` : "key unknown";
}

export function musicSummary(beats: Beats, music: MediaAnalysis["music"], at: BeatLabel): string {
  const ok = music && !isPartError(music) ? music : null;
  const tempo = beats.tempoBpm ?? ok?.tone?.tempo?.bpm ?? "unknown";
  const sections = (ok?.sectionsUs ?? []).map((us) => at(us / 1e6)).filter((v) => v !== null);
  return `Tempo ${tempo} BPM, ${beats.beats.length} beats, ${beats.downbeats.length} downbeats, ${musicKey(music)}; sections ${sections.join(", ") || "none"}.`;
}

export function createAnalyseMusicTool({ analyse, load }: Deps): AgentTool {
  return defineTool({
    name: "analyse_music",
    description: `Beats (* downbeat), tempo, key and sections of an asset's audio, ${MAX_BEATS} beats a call, cached. itemId gives sequence frames.`,
    parameters: z.object({
      assetId: uuid,
      itemId: z.uuid().optional(),
      fromS: z.number().nonnegative().default(0),
      toS: z.number().positive().optional(),
      limit: z.int().min(1).max(MAX_BEATS).default(MAX_BEATS),
    }),
    effect: "read",
    tier: "auto",
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
    execute: (args, { signal }) =>
      guarded(async () => {
        const asset = pickAsset(load().project, args.assetId);
        const placed = args.itemId ? placedItem(load().project, args.assetId, args.itemId) : null;
        const result = await analyse(asset.path, ["beats", "music"], signal);
        const { beats, music } = result;
        if (!beats || isPartError(beats))
          return failed(
            `Beat detection failed (${partReason(beats)}). Tell the user; other tools still work.`,
          );
        const at = beatLabel(placed);
        const rows = beatRows(beats, args.fromS, args.toS, at);
        const page = rows.slice(0, args.limit);
        const unit = placed ? `sequence ${placed.sequence.id} frames` : "source seconds";
        const head = `${musicSummary(beats, music, at)} ${rows.length} beats in range, ${unit}:`;
        const next = rows[page.length];
        const more = next ? `\nMore: call again with fromS ${next.s.toFixed(2)}.` : "";
        return `${head}\n${page.map((r) => r.row).join("\n") || "none"}${more}`;
      }),
  });
}
