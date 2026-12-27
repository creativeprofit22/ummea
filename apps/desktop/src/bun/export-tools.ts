// Final export: the sequence as an MP4 at a delivery aspect, plus an SRT when it has captions.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineTool, errorText } from "@ummea/agent";
import {
  ASPECT_PRESETS,
  FITS,
  captionSrt,
  framesToSeconds,
  resolveSequence,
  sequenceEndFrame,
  type Aspect,
  type DeliveryFrame,
  type Project,
  type ReadonlyStylePreset,
} from "@ummea/core";
import { z } from "zod";
import { guarded } from "./agent-tools";
import type { Log } from "./ffmpeg";
import { render } from "./render";
import { round2, uuid, type VideoToolsContext } from "./video-shared";

type ExportOptions = {
  project: Project;
  sequenceId?: string | undefined;
  dir: string;
  frame?: DeliveryFrame | undefined;
  name?: string | undefined;
  toolsDir: string;
  cacheDir: string;
  log: Log;
  style: ReadonlyStylePreset;
  signal?: AbortSignal | undefined;
};

const safeName = (name: string) =>
  // oxlint-disable-next-line no-control-regex -- control characters are not allowed in file names
  name.replace(/[<>:"/\\|?*\x00-\x1f]+/g, "-").replace(/^[\s.-]+|[\s.]+$/g, "") || "export";

// The first `<base>`, `<base>-2`, ... with neither an .mp4 nor an .srt yet, so nothing is overwritten.
function freeBase(dir: string, base: string): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!existsSync(join(dir, `${name}.mp4`)) && !existsSync(join(dir, `${name}.srt`))) return name;
  }
}

// Returns why the captions couldn't be saved, or null. The video is already in place by then.
function captionsFailure(path: string, srt: string): string | null {
  try {
    writeFileSync(path, srt);
    return null;
  } catch (error) {
    try {
      rmSync(path, { force: true });
    } catch {
      // The write failure below is what the caller needs.
    }
    return errorText(error);
  }
}

// Renders through render(..., "export") (encoder probe and fallback included) into `dir`.
async function exportSequence(options: ExportOptions) {
  const { project, dir, frame } = options;
  const sequence = resolveSequence(project, options.sequenceId);
  const frames = sequenceEndFrame(sequence);
  if (frames === 0)
    throw new Error(`Sequence ${sequence.id} is empty. Add items with edit_timeline.`);
  const srt = captionSrt(sequence);
  mkdirSync(dir, { recursive: true });
  const part = join(dir, `.${crypto.randomUUID()}.part.mp4`);
  const result = await render(project, sequence.id, {
    quality: "export",
    outPath: part,
    toolsDir: options.toolsDir,
    cacheDir: options.cacheDir,
    log: options.log,
    style: options.style,
    ...(frame ? { frame } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const label = frame ? frame.aspect.replace(":", "x") : `${sequence.width}x${sequence.height}`;
  const base = freeBase(dir, safeName(options.name ?? `${project.name}-${label}`));
  const path = join(dir, `${base}.mp4`);
  const srtPath = srt ? join(dir, `${base}.srt`) : null;
  try {
    renameSync(part, path);
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
  const srtFailure = srtPath ? captionsFailure(srtPath, srt) : null;
  if (srtFailure) options.log(`export captions failed: ${srtFailure}`);
  return {
    path,
    srtPath: srtFailure ? null : srtPath,
    width: result.width,
    height: result.height,
    durationS: round2(framesToSeconds(frames, sequence.rate)),
    encoder: result.encoder,
    ms: result.ms,
    notes: srtFailure
      ? [
          ...result.notes,
          `The video is complete, but its captions file wasn't saved (${srtFailure}).`,
        ]
      : result.notes,
  };
}

interface Deps {
  readonly load: () => { project: Project; revision: number };
  readonly styleOf: (project: Project) => ReadonlyStylePreset;
}

// A busy machine took about 6x the video's length.
const TIMEOUT_MS = 3 * 60 * 60_000;

const aspects = Object.keys(ASPECT_PRESETS) as [Aspect, ...Aspect[]];
const permille = z.int().min(0).max(1000);

export function createExportTool(ctx: VideoToolsContext, { load, styleOf }: Deps) {
  return defineTool({
    name: "export_video",
    description:
      "Export the final MP4 (+ .srt if captioned) to the project's exports folder, never overwriting. No aspect = sequence size; crop keeps focus (0-1000) in frame, pad letterboxes.",
    parameters: z.object({
      sequenceId: uuid.optional(),
      aspect: z.enum(aspects).optional(),
      fit: z.enum(FITS).default("crop"),
      focus: z.object({ xPermille: permille, yPermille: permille }).optional(),
      name: z.string().min(1).max(100).optional(),
    }),
    effect: "read",
    tier: "auto",
    timeoutMs: TIMEOUT_MS,
    execute: ({ sequenceId, aspect, fit, focus, name }, { signal }) =>
      guarded(async () => {
        const { project } = load();
        const dir = ctx.projectFolder
          ? join(ctx.projectFolder, "exports")
          : join(ctx.appDataDir, "exports", ctx.projectId);
        const frame = aspect ? { aspect, fit, ...(focus ? { focus } : {}) } : undefined;
        const r = await exportSequence({
          project,
          sequenceId,
          dir,
          frame,
          name,
          toolsDir: ctx.toolsDir,
          cacheDir: ctx.cacheDir,
          log: ctx.log,
          style: styleOf(project),
          signal,
        });
        const captions = r.srtPath ? ` Captions: ${r.srtPath}.` : "";
        const notes = r.notes.length ? ` Notes: ${r.notes.join(" ")}` : "";
        return `Exported ${r.path}, ${r.width}x${r.height}, ${r.durationS} s, ${r.encoder}, in ${r.ms} ms.${captions}${notes}`;
      }),
  });
}
