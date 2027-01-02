// The agent's generation tool: one still image from kie.ai, imported as an asset. No video tool.
import { join } from "node:path";
import { defineTool, type AgentTool } from "@ummea/agent";
import { z } from "zod";
import { failed, guarded } from "./agent-tools";
import type { MeasureSound } from "./clip-sound";
import { KIE_MAX_WAIT_MS } from "./kie";
import { importMedia, type Probe } from "./projects";
import { pickAsset, uuid, type VideoToolsContext } from "./video-shared";

interface Deps {
  // Per call, so the probe follows the tool call's abort signal.
  readonly probeFor: (signal: AbortSignal) => Probe;
  readonly soundFor: (signal: AbortSignal) => MeasureSound;
}

// Past kie's own wait plus its upload, submit and 10-minute download, so its clearer error wins.
const TIMEOUT_MS = KIE_MAX_WAIT_MS + 20 * 60_000;

const usd = (microUsd: number) => `$${(microUsd / 1_000_000).toFixed(2)}`;

export function createGenTools(ctx: VideoToolsContext, { probeFor, soundFor }: Deps): AgentTool[] {
  const generateImage = defineTool({
    name: "generate_image",
    description:
      "Generate a still with kie.ai (paid, inside the budget); draft is cheap, final is 2K. Imports it as an asset in one undo step; a reference is uploaded there.",
    parameters: z.object({
      prompt: z.string().min(1).max(4000),
      size: z.enum(["auto", "1:1", "16:9", "9:16", "3:2", "2:3", "21:9", "4:3"]),
      quality: z.enum(["draft", "final"]),
      referenceAssetId: uuid.optional(),
    }),
    effect: "write",
    // Cost 0 here: kie checks the budget itself and charges what kie.ai reports, once.
    tier: "budget",
    costMicroUsd: () => 0,
    journaled: true,
    timeoutMs: TIMEOUT_MS,
    execute: ({ prompt, size, quality, referenceAssetId }, { signal }) =>
      guarded(async () => {
        if (!ctx.kie) return failed("Image generation isn't set up in this run.");
        let referencePath: string | undefined;
        if (referenceAssetId) {
          const ref = pickAsset(ctx.journal.load(ctx.projectId).project, referenceAssetId);
          if (ref.media !== "image")
            return failed(
              `Asset ${referenceAssetId} is ${ref.media}, not an image. Pass an image asset as the reference, or none.`,
            );
          referencePath = ref.path;
        }
        const text = prompt.trim();
        const r = await ctx.kie.generate(
          ctx.projectId,
          ctx.projectFolder ?? join(ctx.appDataDir, "generated"),
          {
            kind: "image",
            prompt: text,
            draft: quality === "draft",
            aspectRatio: size,
            referencePath,
          },
          signal,
        );
        const paid = `Charged ${usd(r.chargedMicroUsd)} (${r.model})`;
        let imported: Awaited<ReturnType<typeof importMedia>>;
        try {
          imported = await importMedia({
            journal: ctx.journal,
            projectId: ctx.projectId,
            paths: [r.path],
            probe: probeFor(signal),
            measureSound: soundFor(signal),
            actor: "agent",
            runId: ctx.runId,
            source: { provider: "kie", model: r.model, prompt: text },
            log: ctx.log,
          });
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error);
          return failed(`${paid} but the import failed (${why}); the image is at ${r.path}.`);
        }
        const asset = imported.added[0] ?? imported.reused[0];
        if (!asset)
          return failed(
            `${paid} but the import failed (${imported.failed[0]?.reason ?? "unreadable"}); the image is at ${r.path}.`,
          );
        const added = imported.added[0];
        const dims = added?.width ? ` ${added.width}x${added.height}` : "";
        return `Asset ${asset.id} ${asset.name} image${dims}. Revision ${imported.revision}. ${paid}.`;
      }),
  });

  return [generateImage];
}
