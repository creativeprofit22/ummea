// Draft renders for the video tools: one file per revision and sequence, shared by concurrent callers.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_BUILD,
  RENDER_RECIPE_VERSION,
  STRETCH_ENGINE_SHA256,
  STRETCH_RECIPE_VERSION,
  projectStyle,
  renderSize,
  resolveSequence,
  sequenceEndFrame,
  type FrameRange,
  type ReadonlyStylePreset,
} from "@ummea/core";
import { FfmpegError, type Log } from "./ffmpeg";
import type { Snapshot } from "./journal";
import { render } from "./render";

interface DraftRendererDeps {
  readonly load: () => Snapshot;
  readonly appDataDir: string;
  readonly projectId: string;
  readonly toolsDir: string;
  readonly cacheDir: string;
  readonly log: Log;
  // Unset: each draft uses the project's look.
  readonly style?: ReadonlyStylePreset | undefined;
}

// Drafts persist across launches, so the name carries everything besides the timeline that render() reads.
const DRAFT_RECIPE = [
  RENDER_RECIPE_VERSION,
  DEFAULT_BUILD,
  STRETCH_ENGINE_SHA256,
  STRETCH_RECIPE_VERSION,
] as const;

// Style groups a draft never reads: pacing, caption, motionFeel, shape, texture and density are
// baked into timeline commands and items, and only exports read motion (drafts render without blur).
// Every other group, including new ones, is keyed.
export const NOT_IN_DRAFTS: readonly string[] = [
  "pacing",
  "caption",
  "motion",
  "motionFeel",
  "shape",
  "texture",
  "density",
];

// Sorted keys, so two equal styles built in a different order share a draft.
function canonical(_key: string, value: unknown) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const entries = Object.entries(value as Record<string, unknown>);
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function draftName(
  revision: number,
  sequenceId: string,
  style: ReadonlyStylePreset,
  recipe: readonly unknown[] = DRAFT_RECIPE,
  range: FrameRange | null = null,
) {
  const read = Object.entries(style).filter(([group]) => !NOT_IN_DRAFTS.includes(group));
  const key = JSON.stringify([...recipe, Object.fromEntries(read)], canonical);
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 8);
  const span = range ? `-f${range.inFrame}-${range.outFrame}` : "";
  return `r${revision}-${sequenceId}-${hash}${span}`;
}

// Old enough that no live instance is still writing it; younger parts may belong to another instance.
const STALE_PART_MS = 60 * 60 * 1000;

// Removes part files left by a crash or a failed rename; files that can't be removed are left for next launch.
function sweepStaleParts(dir: string, now = Date.now()) {
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".part.mp4")) continue;
    const full = join(dir, file);
    try {
      if (now - statSync(full).mtimeMs > STALE_PART_MS) rmSync(full, { force: true });
    } catch {}
  }
}

const emptyError = (sequenceId: string) =>
  new Error(`Sequence ${sequenceId} is empty. Add items with edit_timeline.`);

// An on-disk range draft named `<base>-f<in>-<out>.mp4` holding every frame, or null.
function coveringRange(dir: string, base: string, frames: readonly number[]): FrameRange | null {
  const lo = Math.min(...frames);
  const hi = Math.max(...frames);
  if (!existsSync(dir)) return null;
  for (const file of readdirSync(dir)) {
    if (!file.startsWith(`${base}-f`)) continue;
    const m = file.slice(base.length).match(/^-f(\d+)-(\d+)\.mp4$/);
    if (m && Number(m[1]) <= lo && hi < Number(m[2]))
      return { inFrame: Number(m[1]), outFrame: Number(m[2]) };
  }
  return null;
}

type Rendered = { ms: number; notes: string[] };
type Drafting = { promise: Promise<Rendered>; controller: AbortController; waiters: number };

// Render notes live beside the draft, so a reused draft still reports them.
const notesPath = (draftPath: string) => draftPath.replace(/\.mp4$/, ".notes.json");
// No notes file is normal (the render had none); any other failure is loud.
function readNotes(draftPath: string): string[] {
  const file = notesPath(draftPath);
  try {
    return JSON.parse(readFileSync(file, "utf8")) as string[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(
      `draft notes ${file}: ${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
      },
    );
  }
}

export function createDraftRenderer(deps: DraftRendererDeps) {
  // Concurrent callers for one draft share a render; it is cancelled only once all of them abort.
  const drafting = new Map<string, Drafting>();
  let swept = false;

  function share(path: string, start: (signal: AbortSignal) => Promise<Rendered>) {
    let entry = drafting.get(path);
    const joined = entry !== undefined;
    if (!entry) {
      const controller = new AbortController();
      const created: Drafting = { promise: start(controller.signal), controller, waiters: 0 };
      const drop = () => drafting.get(path) === created && drafting.delete(path);
      created.promise.then(drop, drop);
      drafting.set(path, created);
      entry = created;
    }
    return { entry, joined };
  }

  function wait(path: string, entry: Drafting, signal: AbortSignal): Promise<Rendered> {
    entry.waiters++;
    return new Promise<Rendered>((resolve, reject) => {
      const leave = () => {
        signal.removeEventListener("abort", onAbort);
        entry.waiters--;
      };
      const onAbort = () => {
        leave();
        if (entry.waiters === 0) {
          if (drafting.get(path) === entry) drafting.delete(path);
          entry.controller.abort();
        }
        reject(new FfmpegError("cancelled", "draft render cancelled"));
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (done) => (leave(), resolve(done)),
        (error) => (leave(), reject(error)),
      );
    });
  }

  // Renders once per revision, sequence, range and render inputs; later calls reuse the file.
  // With frames and no range, a full draft or a range draft holding every frame is reused.
  async function draft(
    sequenceId: string | undefined,
    signal: AbortSignal,
    asked: { range?: FrameRange | undefined; frames?: readonly number[] } = {},
  ) {
    const { project, revision } = deps.load();
    const sequence = resolveSequence(project, sequenceId);
    const dir = join(deps.appDataDir, "drafts", deps.projectId);
    const style = deps.style ?? projectStyle(project);
    let range = asked.range ?? null;
    if (range) {
      const { inFrame, outFrame } = range;
      const end = sequenceEndFrame(sequence);
      if (end === 0) throw emptyError(sequence.id);
      if (outFrame > end)
        throw new Error(
          `Range out ${outFrame} is past the end (${end} frames). Use ${end} or less.`,
        );
      if (inFrame >= outFrame)
        throw new Error(`Range in ${inFrame} must be below out ${outFrame}.`);
      if (inFrame === 0 && outFrame === end) range = null;
    }
    const base = draftName(revision, sequence.id, style);
    if (!range && asked.frames?.length && !existsSync(join(dir, `${base}.mp4`)))
      range = coveringRange(dir, base, asked.frames);
    const name = draftName(revision, sequence.id, style, DRAFT_RECIPE, range);
    const path = join(dir, `${name}.mp4`);
    const size = renderSize(sequence.width, sequence.height, "draft");
    const found = { path, revision, sequence, size, range };
    if (existsSync(path)) return { ...found, ms: null, notes: readNotes(path) };
    if (sequenceEndFrame(sequence) === 0) throw emptyError(sequence.id);
    const { entry, joined } = share(path, async (shared) => {
      mkdirSync(dir, { recursive: true });
      if (!swept) {
        swept = true;
        sweepStaleParts(dir);
      }
      // Unique per render so another app instance drafting the same revision never shares it.
      const part = join(dir, `${name}.${crypto.randomUUID()}.part.mp4`);
      const result = await render(project, sequence.id, {
        quality: "draft",
        outPath: part,
        toolsDir: deps.toolsDir,
        cacheDir: deps.cacheDir,
        log: deps.log,
        style,
        signal: shared,
        ...(range ? { range } : {}),
      });
      try {
        if (result.notes.length > 0) writeFileSync(notesPath(path), JSON.stringify(result.notes));
        renameSync(part, path);
      } catch (error) {
        rmSync(part, { force: true });
        throw error;
      }
      return { ms: result.ms, notes: result.notes };
    });
    const done = await wait(path, entry, signal);
    return { ...found, ms: joined ? null : done.ms, notes: done.notes };
  }

  return draft;
}
