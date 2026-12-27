// The read_transcript tool: word timings, cut candidates and speech-snapped cut frames.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineTool, type AgentTool } from "@ummea/agent";
import {
  cutCandidates,
  cutItemFrame,
  cutItemSourceFrame,
  detectFillerRanges,
  findCandidates,
  framesToSeconds,
  planSpeechSnap,
  summarizeFillers,
  toSpeechWords,
  type CutItem,
  type Project,
  type TranscriptWord,
} from "@ummea/core";
import { z } from "zod";
import { failed, guarded } from "./agent-tools";
import type { ViewFramesDeps } from "./frame-tools";
import { CACHE_FILES } from "./media-cache";
import { ASSEMBLYAI_MICRO_USD_PER_HOUR, TRANSCRIPT_DEADLINE_MS } from "./transcribe";
import {
  isPartError,
  partReason,
  pickAsset,
  placedItem,
  uuid,
  type PlacedItem,
  type VideoToolsContext,
} from "./video-shared";

// Past the transcription deadline plus audio extraction, so its clearer error wins.
const TIMEOUT_MS = TRANSCRIPT_DEADLINE_MS + 30 * 60_000;
const MAX_TRANSCRIPT_WORDS = 400;
const MAX_CANDIDATES = 200;
const MAX_SNAP_FRAMES = 100;

type Deps = Pick<ViewFramesDeps, "analyse"> & { load: () => { project: Project } };

function cutItem({ item }: PlacedItem): CutItem {
  return {
    in: item.range.in.value,
    out: item.range.out.value,
    sourceIn: item.sourceIn.value,
    timeRatio: item.kind === "audio" ? (item.timeRatio ?? 1) : 1,
  };
}

function cutAdvice(
  words: readonly TranscriptWord[],
  args: { fromS: number; candidates?: boolean; snapFrames?: number[] },
  toS: number,
  placed: PlacedItem | null,
) {
  if (!args.candidates && !args.snapFrames) return "";
  const out: string[] = [];
  if (args.candidates) {
    const inWindow = (startS: number) => startS >= args.fromS && startS < toS;
    let rows: string[];
    if (placed) {
      const { sequence } = placed;
      const rate = sequence.rate;
      const range = cutItem(placed);
      rows = cutCandidates(words, { rate, item: range })
        .filter((c) => inWindow(framesToSeconds(cutItemSourceFrame(range, c.startFrame), rate)))
        .map((c) => `${c.kind} f${c.startFrame}-f${c.endFrame}${c.text ? ` "${c.text}"` : ""}`);
      out.push(
        `Candidates (advice; nothing is cut), sequence ${sequence.id} frames as rippleDelete startFrame-endFrame:`,
      );
    } else {
      rows = findCandidates(words)
        .filter((c) => inWindow(c.startUs / 1e6))
        .map(
          (c) =>
            `${c.kind} ${(c.startUs / 1e6).toFixed(2)}-${(c.endUs / 1e6).toFixed(2)}s${c.text ? ` "${c.text}"` : ""}`,
        );
      out.push("Candidates (advice; nothing is cut), source seconds; pass itemId for frames:");
    }
    out.push(...(rows.length ? rows.slice(0, MAX_CANDIDATES) : ["none in range"]));
    if (rows.length > MAX_CANDIDATES)
      out.push(`${rows.length - MAX_CANDIDATES} more: narrow fromS/toS.`);
    const stats = summarizeFillers(detectFillerRanges(toSpeechWords(words)));
    out.push(
      stats.count === 0
        ? "Fillers in the asset: none."
        : `Fillers in the asset: ${stats.count}, ${(stats.totalUs / 1e6).toFixed(1)} s; ${stats.topFillers.map((f) => `${f.text} ${f.count}`).join(", ")}.`,
    );
  }
  if (args.snapFrames && placed) {
    const { sequence } = placed;
    const range = cutItem(placed);
    const cuts = args.snapFrames.map((frame) => ({
      id: `f${frame}`,
      frame: cutItemSourceFrame(range, frame),
      minFrame: range.sourceIn,
      maxFrame: cutItemSourceFrame(range, range.out),
    }));
    const plan = planSpeechSnap(cuts, toSpeechWords(words), sequence.rate);
    out.push("Snapped (sequence frames):");
    for (const cut of cuts) {
      const move = plan.moves.find((m) => m.cutId === cut.id);
      const left = plan.left.find((l) => l.cutId === cut.id);
      out.push(
        move
          ? `${cut.id} → f${cutItemFrame(range, move.toFrame)} ${move.target}`
          : `${cut.id} stays (${left?.note ?? "unchanged"})`,
      );
    }
  }
  return `\n${out.join("\n")}`;
}

export function createReadTranscriptTool(
  ctx: VideoToolsContext,
  { analyse, load }: Deps,
): AgentTool {
  const transcriptCost = async (assetId: string) => {
    const asset = load().project.assets.find((a) => a.id === assetId);
    // An unknown asset costs nothing; execute then says what is wrong.
    if (!asset || !existsSync(asset.path)) return 0;
    const probed = await analyse(asset.path, []);
    if (existsSync(join(ctx.cacheDir, probed.digest, CACHE_FILES.transcript))) return 0;
    if (probed.durationS === null) return Number.NaN;
    return Math.ceil((probed.durationS / 3600) * ASSEMBLYAI_MICRO_USD_PER_HOUR);
  };

  return defineTool({
    name: "read_transcript",
    description: `Word timings (source seconds) for an asset, at most ${MAX_TRANSCRIPT_WORDS} words per call. Paid once per asset ($${(ASSEMBLYAI_MICRO_USD_PER_HOUR / 1_000_000).toFixed(2)} an hour of audio), then cached. candidates: filler/retake/pause cuts; itemId gives frames.`,
    parameters: z.object({
      assetId: uuid,
      fromS: z.number().nonnegative().default(0),
      toS: z.number().positive().optional(),
      // Own uuid, element-level refine, length checked in execute: each keeps $defs out of the schema.
      itemId: z.uuid().optional(),
      candidates: z.boolean().optional(),
      snapFrames: z
        .array(z.number().refine((n) => Number.isInteger(n) && n >= 0, "Use whole frames >= 0"))
        .optional(),
    }),
    effect: "read",
    tier: "budget",
    timeoutMs: TIMEOUT_MS,
    costMicroUsd: ({ assetId }) => transcriptCost(assetId),
    execute: (args, { signal }) =>
      guarded(async () => {
        const asset = pickAsset(load().project, args.assetId);
        if (args.snapFrames && !args.itemId)
          return failed("snapFrames needs itemId: pass the item placing this asset.");
        if ((args.snapFrames?.length ?? 0) > MAX_SNAP_FRAMES)
          return failed(`snapFrames takes at most ${MAX_SNAP_FRAMES} frames; split the call.`);
        const placed = args.itemId ? placedItem(load().project, args.assetId, args.itemId) : null;
        const result = await analyse(asset.path, ["transcript"], signal);
        const transcript = result.transcript;
        if (!transcript || isPartError(transcript))
          return failed(
            `Transcript failed (${partReason(transcript)}). Tell the user; other tools still work.`,
          );
        const to = args.toS ?? Number.POSITIVE_INFINITY;
        const inRange = transcript.words.filter(
          (w) => w.endMs / 1000 > args.fromS && w.startMs / 1000 < to,
        );
        const words = inRange.slice(0, MAX_TRANSCRIPT_WORDS);
        const lines = words.map(
          (w) =>
            `${(w.startMs / 1000).toFixed(2)}-${(w.endMs / 1000).toFixed(2)}${w.speaker ? ` ${w.speaker}` : ""} ${w.text}`,
        );
        const more =
          inRange.length > words.length
            ? `\nMore words: call again with fromS ${(words.at(-1)!.endMs / 1000).toFixed(2)}.`
            : "";
        const head = `Language ${transcript.languageCode ?? "unknown"}, ${inRange.length} words in range.`;
        const extra = cutAdvice(transcript.words, args, to, placed);
        return `${head}\n${lines.join("\n")}${more}${extra}`;
      }),
  });
}
