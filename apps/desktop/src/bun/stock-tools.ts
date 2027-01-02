// The agent's stock tools: search Pexels and Pixabay, then import one result as an asset.
import { join } from "node:path";
import { defineTool, type AgentTool } from "@ummea/agent";
import { z } from "zod";
import { failed, guarded } from "./agent-tools";
import { soundText, type MeasureSound } from "./clip-sound";
import type { Probe } from "./projects";
import { round2, type VideoToolsContext } from "./video-shared";

interface Deps {
  // Per call, so the probe follows the tool call's abort signal.
  readonly probeFor: (signal: AbortSignal) => Probe;
  readonly soundFor: (signal: AbortSignal) => MeasureSound;
}

const LABEL = { pexels: "Pexels", pixabay: "Pixabay" } as const;
// Past the 10-minute download limit, so its clearer error wins.
const FETCH_TIMEOUT_MS = 15 * 60_000;
const NO_STOCK = "Stock isn't set up in this run.";

// Returned in the agent's tool order: search_stock, fetch_stock.
export function createStockTools(
  ctx: VideoToolsContext,
  { probeFor, soundFor }: Deps,
): AgentTool[] {
  const searchStock = defineTool({
    name: "search_stock",
    description: "Search free Pexels and Pixabay photos or videos; returns ids for fetch_stock.",
    parameters: z.object({
      query: z.string().min(1).max(100),
      kind: z.enum(["photo", "video"]),
      provider: z.enum(["pexels", "pixabay"]).optional(),
      minDurationS: z.number().positive().optional(),
    }),
    effect: "read",
    tier: "auto",
    execute: ({ query, kind, provider, minDurationS }) =>
      guarded(async () => {
        if (!ctx.stock) return failed(NO_STOCK);
        const { results, failed: down } = await ctx.stock.search(query, kind, provider);
        const kept = results.filter(
          (r) => minDurationS === undefined || r.durationS === null || r.durationS >= minDurationS,
        );
        const lines = [
          ...kept.map(
            (r) =>
              `${r.id} ${r.width}x${r.height}${r.durationS === null ? "" : ` ${r.durationS} s`} by ${r.creator || "unknown"}`,
          ),
          ...down.map((f) => `${LABEL[f.provider]} failed: ${f.reason}`),
        ];
        return kept.length === 0 ? ["No results.", ...lines].join("\n") : lines.join("\n");
      }),
  });

  const fetchStock = defineTool({
    name: "fetch_stock",
    description: "Import a search_stock result as an asset in one undo step; returns its credit.",
    parameters: z.object({ id: z.string().min(1).max(60) }),
    effect: "write",
    tier: "auto",
    journaled: true,
    timeoutMs: FETCH_TIMEOUT_MS,
    execute: ({ id }, { signal }) =>
      guarded(async () => {
        if (!ctx.stock) return failed(NO_STOCK);
        const r = await ctx.stock.fetch(id, {
          journal: ctx.journal,
          projectId: ctx.projectId,
          projectFolder: ctx.projectFolder ?? join(ctx.appDataDir, "stock"),
          probe: probeFor(signal),
          measureSound: soundFor(signal),
          actor: "agent",
          runId: ctx.runId,
          signal,
        });
        const asset = r.added[0] ?? r.reused[0]!;
        const seconds = asset.durationUs ? ` ${round2(asset.durationUs / 1e6)} s` : "";
        const sound = soundText(asset);
        const s = asset.source;
        const credit =
          s && s.provider !== "kie"
            ? ` Credit: ${asset.media === "image" ? "Photo" : "Video"} by ${s.creator || "unknown"} on ${LABEL[s.provider]} (${s.licence}) ${s.pageUrl}`
            : "";
        return `Asset ${asset.id} ${asset.name} ${asset.media} ${r.width}x${r.height}${seconds}${sound && `, ${sound}`}. Revision ${r.revision}.${credit}`;
      }),
  });

  return [searchStock, fetchStock];
}
