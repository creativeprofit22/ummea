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
  isStreaked,
  projectStyle,
  renderSize,
  resolveSequence,
  sequenceEndFrame,
  type DecodeMode,
  type EncoderCandidate,
  type FrameRange,
  type ReadonlyStylePreset,
  type Sequence,
} from "@ummea/core";
import { FfmpegError, toolsFor, type Log } from "./ffmpeg";
import { CPU, drawnWith } from "./gpu";
import type { Snapshot } from "./journal";
import { draftEncoder, render, rendersOnCard } from "./render";
import { decodeMode } from "./render-decode";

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
  STRETCH_ENGINE_SHA256,
  STRETCH_RECIPE_VERSION,
] as const;
// How a draft's pictures were made, as render() reports it: the card's and the CPU's differ slightly,
// so they never share a draft.
type MadeWith = { drawnBy: string; decode: DecodeMode } & EncoderCandidate;
const ON_CPU: MadeWith = {
  drawnBy: CPU,
  decode: "software",
  encoder: "libx264",
  build: DEFAULT_BUILD,
};
export const recipeFor = (made: Partial<MadeWith> = {}) => {
  const { drawnBy, decode, encoder, build } = { ...ON_CPU, ...made };
  return [...DRAFT_RECIPE, drawnBy, decode, encoder, build];
};

// Style groups a draft never reads: pacing, caption, motionFeel, shape, texture and density are
// baked into timeline commands and items, and only exports and blurred drafts read motion.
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

// Whether soft particles show, which streak by the style's motion in every draft.
export const hasStreaks = (sequence: Sequence): boolean =>
  sequence.tracks.some(
    (t) =>
      t.kind !== "audio" &&
      !t.hidden &&
      t.items.some((i) => i.kind === "graphics" && i.layers.some(isStreaked)),
  );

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
  recipe: readonly unknown[] = recipeFor(),
  range: FrameRange | null = null,
  blur = false,
  streaks = false,
) {
  const read = Object.entries(style).filter(
    ([group]) => !NOT_IN_DRAFTS.includes(group) || ((blur || streaks) && group === "motion"),
  );
  // With both the style's motion is read, so the plain one says so to keep them apart.
  const marks = streaks && !blur ? ["streaks"] : [];
  const key = JSON.stringify([...recipe, ...marks, Object.fromEntries(read)], canonical);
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

export function checkFrames(sequence: Sequence, frames: readonly number[]) {
  const end = sequenceEndFrame(sequence);
  const past = frames.find((f) => f >= end);
  if (past !== undefined)
    throw new Error(`Frame ${past} is past the end (${end} frames). Pick frames below ${end}.`);
}

// Asked frames this close share one range: drawing the gap costs less than starting another render.
const JOIN_FRAMES = 30;

// Groups nearby frames, in timeline order.
function groupFrames(frames: readonly number[]): number[][] {
  const groups: number[][] = [];
  for (const frame of [...new Set(frames)].sort((a, b) => a - b)) {
    const last = groups.at(-1);
    if (last && frame - last.at(-1)! <= JOIN_FRAMES) last.push(frame);
    else groups.push([frame]);
  }
  return groups;
}

// At least two frames where the sequence has them, as FFmpeg can't read a frame back from a one-frame MP4.
function rangeAround(group: readonly number[], end: number): FrameRange {
  const inFrame = Math.max(0, Math.min(group[0]!, end - 2));
  return { inFrame, outFrame: Math.min(end, Math.max(group.at(-1)! + 1, inFrame + 2)) };
}

// An on-disk range draft named `<base>-f<in>-<out>.mp4` holding every frame, or null.
// One-frame drafts are skipped: their frame can't be read back.
function coveringRange(dir: string, base: string, frames: readonly number[]): FrameRange | null {
  const lo = Math.min(...frames);
  const hi = Math.max(...frames);
  if (!existsSync(dir)) return null;
  for (const file of readdirSync(dir)) {
    if (!file.startsWith(`${base}-f`)) continue;
    const m = file.slice(base.length).match(/^-f(\d+)-(\d+)\.mp4$/);
    if (!m) continue;
    const range = { inFrame: Number(m[1]), outFrame: Number(m[2]) };
    if (range.inFrame <= lo && hi < range.outFrame && range.outFrame - range.inFrame > 1)
      return range;
  }
  return null;
}

type Rendered = { ms: number; notes: string[]; path: string };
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
  const dir = join(deps.appDataDir, "drafts", deps.projectId);
  // Concurrent callers for one draft share a render; it is cancelled only once all of them abort.
  const drafting = new Map<string, Drafting>();
  // Drafts asked for on the card but made in software, as with damaged footage, by revision and
  // sequence. Looked for and made in software from then on, or each request would render twice.
  const fellBack = new Set<string>();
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

  const madeWith = async (
    { project, revision }: Snapshot,
    sequence: Sequence,
    blur: boolean,
  ): Promise<MadeWith> => {
    const style = deps.style ?? projectStyle(project);
    const size = renderSize(sequence.width, sequence.height, "draft");
    const { encoder, build } = await draftEncoder(size, deps);
    return {
      encoder,
      build,
      drawnBy: rendersOnCard(sequence, { quality: "draft", exportBlur: blur }, style)
        ? await drawnWith({ log: deps.log })
        : CPU,
      decode: fellBack.has(`${revision} ${sequence.id}`)
        ? "software"
        : await decodeMode(sequence, () => toolsFor(build, deps.toolsDir), deps.log),
    };
  };

  // Renders once per revision, sequence, range and render inputs; later calls reuse the file.
  async function draftOf(
    { project, revision }: Snapshot,
    sequenceId: string | undefined,
    signal: AbortSignal,
    asked: FrameRange | null,
    expected: MadeWith,
    blur = false,
  ) {
    const sequence = resolveSequence(project, sequenceId);
    const style = deps.style ?? projectStyle(project);
    let range = asked;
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
    const nameBy = (made: MadeWith) =>
      draftName(revision, sequence.id, style, recipeFor(made), range, blur, hasStreaks(sequence));
    const pathBy = (made: MadeWith) => join(dir, `${nameBy(made)}.mp4`);
    const path = pathBy(expected);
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
      const part = join(dir, `${nameBy(expected)}.${crypto.randomUUID()}.part.mp4`);
      const result = await render(project, sequence.id, {
        quality: "draft",
        outPath: part,
        toolsDir: deps.toolsDir,
        cacheDir: deps.cacheDir,
        log: deps.log,
        style,
        signal: shared,
        ...(range ? { range } : {}),
        ...(blur ? { exportBlur: true } : {}),
        ...(fellBack.has(`${revision} ${sequence.id}`) ? { decode: "software" as const } : {}),
      });
      if (expected.decode !== "software" && result.decode === "software")
        fellBack.add(`${revision} ${sequence.id}`);
      // The card can fail part-way, so the draft is named by what made it.
      const drawn = pathBy(result);
      try {
        if (drawn !== path && existsSync(drawn)) rmSync(part, { force: true });
        else {
          if (result.notes.length > 0)
            writeFileSync(notesPath(drawn), JSON.stringify(result.notes));
          renameSync(part, drawn);
        }
      } catch (error) {
        rmSync(part, { force: true });
        throw error;
      }
      return { ms: result.ms, notes: result.notes, path: drawn };
    });
    const done = await wait(path, entry, signal);
    return { ...found, path: done.path, ms: joined ? null : done.ms, notes: done.notes };
  }

  const draft = async (
    sequenceId: string | undefined,
    signal: AbortSignal,
    { range = null, blur = false }: { range?: FrameRange | null; blur?: boolean } = {},
  ) => {
    const snapshot = deps.load();
    const made = await madeWith(snapshot, resolveSequence(snapshot.project, sequenceId), blur);
    return draftOf(snapshot, sequenceId, signal, range, made, blur);
  };

  // The draft holding each asked frame, in the order asked. Reuses a full draft or covering range
  // drafts; otherwise renders short ranges, or the full draft when they would cover most of it.
  async function forFrames(
    sequenceId: string | undefined,
    signal: AbortSignal,
    frames: readonly number[],
  ) {
    // One snapshot, so an edit between two renders can't mix revisions.
    const snapshot = deps.load();
    const { project, revision } = snapshot;
    const sequence = resolveSequence(project, sequenceId);
    const end = sequenceEndFrame(sequence);
    if (end === 0) throw emptyError(sequence.id);
    checkFrames(sequence, frames);
    // Read once, so the drafts looked for are the ones drawn.
    const made = await madeWith(snapshot, sequence, false);
    const style = deps.style ?? projectStyle(project);
    const streaks = hasStreaks(sequence);
    const base = draftName(revision, sequence.id, style, recipeFor(made), null, false, streaks);

    let plan: { group: readonly number[]; range: FrameRange }[] = [];
    if (!existsSync(join(dir, `${base}.mp4`))) {
      const held = coveringRange(dir, base, frames);
      if (held) plan = [{ group: frames, range: held }];
      else {
        let toRender = 0;
        plan = groupFrames(frames).map((group) => {
          const found = coveringRange(dir, base, group);
          const range = found ?? rangeAround(group, end);
          if (!found) toRender += range.outFrame - range.inFrame;
          return { group, range };
        });
        if (toRender * 2 > end) plan = [];
      }
    }
    if (plan.length === 0) {
      const full = await draftOf(snapshot, sequence.id, signal, null, made);
      return frames.map(() => full);
    }
    const holding = new Map<number, Awaited<ReturnType<typeof draftOf>>>();
    for (const { group, range } of plan) {
      const part = await draftOf(snapshot, sequence.id, signal, range, made);
      for (const frame of group) holding.set(frame, part);
    }
    return frames.map((frame) => holding.get(frame)!);
  }

  return Object.assign(draft, { forFrames });
}
