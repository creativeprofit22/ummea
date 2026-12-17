// The make_captions tool: caption cues from cached transcripts, timed by the style preset's caption rules.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineTool, type AgentTool } from "@ummea/agent";
import {
  applyCommands,
  captionCommands,
  itemAssetId,
  resolveSequence,
  toSpeechWords,
  type Command,
  type Project,
  type ReadonlyStylePreset,
  type Sequence,
  type SpeechWord,
} from "@ummea/core";
import { z } from "zod";
import { failed, guarded } from "./agent-tools";
import type { ViewFramesDeps } from "./frame-tools";
import { CACHE_FILES } from "./media-cache";
import {
  isPartError,
  notFound,
  partReason,
  pickAsset,
  type VideoToolsContext,
} from "./video-shared";

type Deps = Pick<ViewFramesDeps, "analyse"> & {
  load: () => { project: Project; revision: number };
  styleOf: (project: Project) => ReadonlyStylePreset;
};

function placement(sequence: Sequence, itemId: string) {
  for (const track of sequence.tracks) {
    const item = track.items.find((i) => i.id === itemId);
    if (!item) continue;
    const assetId = itemAssetId(item);
    if ((item.kind !== "video" && item.kind !== "audio") || !assetId)
      throw new Error(`Item ${itemId} is not a video or audio item playing an asset.`);
    if (item.kind === "audio" && (item.timeRatio ?? 1) !== 1)
      throw new Error(`Item ${itemId} is time-stretched; caption the unstretched item instead.`);
    return { track, item, assetId };
  }
  throw new Error(notFound("item", `${itemId} in sequence ${sequence.id}`));
}

// Pure: the same project, items and transcripts give the same commands.
export function makeCaptionCommands(
  project: Project,
  args: { sequenceId: string; trackId: string; itemIds: readonly string[] },
  words: ReadonlyMap<string, readonly SpeechWord[]>,
  style: ReadonlyStylePreset["caption"],
): { commands: Command[]; added: number; removed: number } {
  const { sequenceId, trackId } = args;
  let current = project;
  const commands: Command[] = [];
  const sequence = () => resolveSequence(current, sequenceId);
  const step = (next: Command[]) => {
    if (next.length === 0) return;
    current = applyCommands(current, next).project;
    commands.push(...next);
  };
  const existing = sequence().tracks.find((t) => t.id === trackId);
  if (existing && existing.kind !== "caption")
    throw new Error(
      `Track ${trackId} is a ${existing.kind} track; pass a caption track or a new id.`,
    );
  if (!existing)
    step([
      {
        type: "addTrack",
        sequenceId,
        index: sequence().tracks.length,
        track: { id: trackId, kind: "caption", items: [] },
      },
    ]);
  const placed = [...new Set(args.itemIds)].map((id) => placement(sequence(), id));
  // Refit: cues already over these items go, so a second call after cuts move replaces them.
  const stale = (existing?.items ?? []).filter((cue) =>
    placed.some(
      ({ item }) =>
        cue.range.in.value < item.range.out.value && cue.range.out.value > item.range.in.value,
    ),
  );
  step(stale.map((cue) => ({ type: "removeItem", sequenceId, itemId: cue.id })));
  let added = 0;
  for (const { track, item, assetId } of placed) {
    const seq = sequence();
    const frameUs = (1_000_000 * seq.rate.denominator) / seq.rate.numerator;
    const src = item.sourceIn;
    const fromUs = Math.round((src.value * 1_000_000 * src.rateDenominator) / src.rateNumerator);
    const toUs = fromUs + Math.round((item.range.out.value - item.range.in.value) * frameUs);
    const cutFrames = [
      ...new Set(track.items.flatMap((i) => [i.range.in.value, i.range.out.value])),
    ].sort((a, b) => a - b);
    const cues = captionCommands(seq, trackId, words.get(assetId) ?? [], {
      fromUs,
      toUs,
      atFrame: item.range.in.value,
      cutFrames,
      style,
    });
    step(cues);
    added += cues.length;
  }
  return { commands, added, removed: stale.length };
}

export function createMakeCaptionsTool(
  ctx: VideoToolsContext,
  { analyse, load, styleOf }: Deps,
): AgentTool {
  const cachedWords = async (assetId: string, signal: AbortSignal) => {
    const asset = pickAsset(load().project, assetId);
    const probed = await analyse(asset.path, [], signal);
    if (!existsSync(join(ctx.cacheDir, probed.digest, CACHE_FILES.transcript)))
      throw new Error(`Asset ${assetId} has no transcript yet. Call read_transcript on it first.`);
    const transcript = (await analyse(asset.path, ["transcript"], signal)).transcript;
    if (!transcript || isPartError(transcript))
      throw new Error(`Transcript failed (${partReason(transcript)}). Tell the user.`);
    return toSpeechWords(transcript.words);
  };

  return defineTool({
    name: "make_captions",
    description:
      "Caption the speech under video/audio items from cached transcripts onto a caption track (new id adds one), timed by the style preset. Replaces cues over those items: call again after cuts. One undo step.",
    // Own z.uuid() per field keeps $defs out of the schema.
    parameters: z.object({
      sequenceId: z.uuid(),
      trackId: z.uuid(),
      itemIds: z.array(z.uuid()).min(1).max(100),
      baseRevision: z.number().optional(),
    }),
    effect: "write",
    tier: "auto",
    journaled: true,
    execute: ({ baseRevision, ...args }, { signal }) =>
      guarded(async () => {
        const sequence = resolveSequence(load().project, args.sequenceId);
        const words = new Map<string, SpeechWord[]>();
        for (const id of args.itemIds) {
          const { assetId } = placement(sequence, id);
          if (!words.has(assetId)) words.set(assetId, await cachedWords(assetId, signal));
        }
        const base = load();
        const plan = makeCaptionCommands(base.project, args, words, styleOf(base.project).caption);
        if (plan.added === 0)
          return failed("No transcript words under those items; nothing changed.");
        const done = ctx.journal.apply(ctx.projectId, {
          baseRevision: baseRevision ?? base.revision,
          commands: plan.commands,
          actor: "agent",
          runId: ctx.runId,
          label: "make_captions",
        });
        const replaced = plan.removed ? `, replacing ${plan.removed}` : "";
        return `Added ${plan.added} caption cues on track ${args.trackId}${replaced}. Revision ${done.revision}.`;
      }),
  });
}
