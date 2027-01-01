// The draft tools: render_draft renders the timeline, measure checks a draft or asset against the preset.
import { defineTool, type AgentTool, type ToolImage } from "@ummea/agent";
import {
  framesToSeconds,
  sequenceEndFrame,
  timelineNotes,
  type Project,
  type ReadonlyStylePreset,
  type Sequence,
} from "@ummea/core";
import { z } from "zod";
import { guarded } from "./agent-tools";
import { shotCuts } from "./analyse";
import { draftSheet, sheetFrames, type ViewFramesDeps } from "./frame-tools";
import type { MediaAnalysis } from "./media-cache";
import { planEnergy } from "./plan-energy";
import { exportBlursGraphics } from "./render";
import {
  MEDIA_TOOL_TIMEOUT_MS,
  assetSource,
  draftSource,
  fps,
  isPartError,
  partReason,
  pickAsset,
  round2,
  uuid,
  type VideoToolsContext,
} from "./video-shared";

export function notesFor(
  style: ReadonlyStylePreset,
  result: MediaAnalysis,
  cutsS: number[],
  durationS: number | null,
): string[] {
  const notes: string[] = [];
  const target = style.mix.integratedLufs;
  const loudness = result.loudness;
  if (loudness && !isPartError(loudness)) {
    const lufs = loudness.integratedLufs;
    if (lufs !== null && Math.abs(lufs - target) > 1)
      notes.push(`Loudness ${lufs} LUFS; the preset target is ${target} LUFS.`);
    const peak = loudness.truePeakDbfs;
    if (peak !== null && peak > style.mix.truePeakDbtp)
      notes.push(`Peak ${peak} dBFS is over the preset ${style.mix.truePeakDbtp} dBTP.`);
  }
  if (durationS !== null && cutsS.length > 0) {
    const bounds = [0, ...cutsS, durationS];
    const shots = bounds.slice(1).map((end, i) => end - bounds[i]!);
    const long = shots.filter((s) => s > style.pacing.shotMaxS).length;
    const short = shots.filter((s) => s < style.pacing.shotMinS).length;
    const mean = round2(durationS / shots.length);
    notes.push(
      `Mean shot ${mean} s (preset ${style.pacing.shotMinS}-${style.pacing.shotMaxS} s, default ${style.pacing.shotDefaultS} s).`,
    );
    if (long)
      notes.push(
        `${long} shots run past ${style.pacing.shotMaxS} s; fine if the hold is the point.`,
      );
    if (short) notes.push(`${short} shots are under ${style.pacing.shotMinS} s; fine for a burst.`);
  }
  return notes;
}

// The plan's parts beside what the draft does in them; undefined without parts to compare.
function planLines(sequence: Sequence | null, result: MediaAnalysis) {
  const parts = sequence?.plan?.parts;
  if (!sequence || !parts?.length) return undefined;
  const { loudness, motion, sceneCuts, durationS } = result;
  const noSound = isPartError(loudness)
    ? loudness.error === "no_audio"
    : loudness?.integratedLufs === null;
  return planEnergy(parts, {
    rate: fps(sequence),
    endFrame: sequenceEndFrame(sequence),
    cutsS:
      sceneCuts && !isPartError(sceneCuts) && durationS !== null
        ? shotCuts(sceneCuts, durationS)
        : null,
    loudness: noSound ? "no sound" : loudness && !isPartError(loudness) ? loudness.shortTerm : null,
    motion: motion && !isPartError(motion) ? motion : null,
  });
}

export interface DraftToolsDeps extends Pick<ViewFramesDeps, "analyse" | "draft" | "load"> {
  readonly styleOf: (project: Project) => ReadonlyStylePreset;
}

export function createDraftTools(
  ctx: VideoToolsContext,
  { analyse, draft, load, styleOf }: DraftToolsDeps,
): { measure: AgentTool; renderDraft: AgentTool } {
  // Drafts whose sheet this run already has; a draft's path is unique to its revision and range.
  const sheetsShown = new Set<string>();

  const sourceSchema = z.discriminatedUnion("kind", [draftSource, assetSource]);

  const measure = defineTool({
    name: "measure",
    description:
      "Measure the draft (rendered first if needed) or an asset: loudness, silences and scene cuts, with style preset advice; on a draft with a plan, how each part's activity compares.",
    parameters: z.object({ source: sourceSchema }),
    effect: "read",
    tier: "auto",
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
    execute: ({ source }, { signal }) =>
      guarded(async () => {
        let path: string;
        let rate: number | null = null;
        let planned: Sequence | null = null;
        if (source.kind === "draft") {
          const d = await draft(source.sequenceId, signal);
          path = d.path;
          rate = fps(d.sequence);
          if (d.sequence.plan?.parts.length) planned = d.sequence;
        } else {
          path = pickAsset(load().project, source.assetId).path;
        }
        const result = await analyse(
          path,
          ["loudness", "silences", "sceneCuts", ...(planned ? (["motion"] as const) : [])],
          signal,
        );
        const at = (t: number) => (rate === null ? `${t}s` : `${t}s/f${Math.round(t * rate)}`);
        const out: Record<string, unknown> = { durationS: result.durationS };
        const { loudness, silences, sceneCuts } = result;
        out.loudness = isPartError(loudness)
          ? partReason(loudness)
          : loudness && {
              integratedLufs: loudness.integratedLufs,
              lraLu: loudness.lraLu,
              truePeakDbfs: loudness.truePeakDbfs,
            };
        out.silences = isPartError(silences)
          ? partReason(silences)
          : (silences ?? []).map((s) => `${at(s.startS)}-${at(s.endS)}`);
        const cuts = sceneCuts && !isPartError(sceneCuts) ? sceneCuts : [];
        out.cuts = isPartError(sceneCuts)
          ? partReason(sceneCuts)
          : cuts.map((c) => `${at(c.t)} ${c.kind}`);
        const durationS = result.durationS;
        const shots = durationS === null ? [] : shotCuts(cuts, durationS);
        out.notes = notesFor(styleOf(load().project), result, shots, durationS);
        const plan = planLines(planned, result);
        if (plan) out.plan = plan;
        return JSON.stringify(out);
      }),
  });

  // The sheet is a bonus: without one the draft still comes back, with a note saying why.
  async function sheetOnce(
    path: string,
    { inFrame, outFrame }: { inFrame: number; outFrame: number },
    signal: AbortSignal,
    blur: boolean,
  ): Promise<{ note: string; images?: ToolImage[] }> {
    if (sheetsShown.has(path)) return { note: "Sheet already sent for this draft." };
    // Marked before awaiting so concurrent calls send one sheet.
    sheetsShown.add(path);
    const offsets = sheetFrames(outFrame - inFrame);
    try {
      const images = [await draftSheet(ctx, path, offsets, signal, blur)];
      const frames = offsets.map((n) => inFrame + n).join(", ");
      return { note: `Sheet, left to right, top to bottom: frames ${frames}.`, images };
    } catch (error) {
      sheetsShown.delete(path);
      if (signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return { note: `No sheet (${message.trim().split("\n")[0]!.slice(0, 200)}).` };
    }
  }

  const renderDraft = defineTool({
    name: "render_draft",
    description:
      "Render a draft MP4 of the active (or given) sequence, loudness-normalised. Reused until the next edit. range (out exclusive): only those frames. blur: true adds the export's motion blur (slower; use a short range). Returns a contact sheet once per draft, outside the image limit.",
    parameters: z.object({
      sequenceId: uuid.optional(),
      range: z.object({ inFrame: z.int().nonnegative(), outFrame: z.int().positive() }).optional(),
      blur: z.boolean().optional(),
    }),
    effect: "read",
    tier: "auto",
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
    execute: ({ sequenceId, range, blur = false }, { signal }) =>
      guarded(async () => {
        const d = await draft(sequenceId, signal, { ...(range && { range }), blur });
        const end = sequenceEndFrame(d.sequence);
        const r = d.range ?? { inFrame: 0, outFrame: end };
        const frames = r.outFrame - r.inFrame;
        const span = d.range ? `frames ${r.inFrame}-${r.outFrame} of ${end}` : `${frames} frames`;
        const took = d.ms === null ? "reused" : `rendered in ${d.ms} ms`;
        const advice = [...d.notes, ...timelineNotes(d.sequence, r)];
        const notes = advice.length ? ` Notes: ${advice.join(" ")}` : "";
        const sharp =
          !blur && exportBlursGraphics(d.sequence, styleOf(load().project))
            ? " Drafts show no motion blur; exports do. To see it, pass blur: true with a short range."
            : "";
        const { note, images } = await sheetOnce(d.path, r, signal, blur);
        return {
          content: `Draft r${d.revision}: ${d.path}, ${d.size.width}x${d.size.height}, ${span} (${round2(framesToSeconds(frames, d.sequence.rate))} s), ${took}${blur ? ", with export motion blur" : ""}.${notes}${sharp} ${note}`,
          ...(images ? { images } : {}),
        };
      }),
  });

  return { measure, renderDraft };
}
