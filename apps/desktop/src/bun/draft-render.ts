// Draft renders for the video tools: one file per revision and sequence, shared by concurrent callers.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_BUILD,
  RENDER_RECIPE_VERSION,
  renderSize,
  sequenceEndFrame,
  type Project,
  type ReadonlyStylePreset,
  type Sequence,
} from "@ummea/core";
import { FfmpegError, type Log } from "./ffmpeg";
import type { Snapshot } from "./journal";
import { render } from "./render";

export interface DraftRendererDeps {
  readonly load: () => Snapshot;
  readonly pickSequence: (project: Project, sequenceId: string | undefined) => Sequence;
  readonly appDataDir: string;
  readonly projectId: string;
  readonly toolsDir: string;
  readonly log: Log;
  readonly style: ReadonlyStylePreset;
}

// Drafts persist across launches, so the name carries everything besides the timeline that render() reads.
export function draftName(revision: number, sequenceId: string, style: ReadonlyStylePreset) {
  const key = JSON.stringify([RENDER_RECIPE_VERSION, DEFAULT_BUILD, style.mix]);
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 8);
  return `r${revision}-${sequenceId}-${hash}`;
}

type Drafting = { promise: Promise<number>; controller: AbortController; waiters: number };

export function createDraftRenderer(deps: DraftRendererDeps) {
  // Concurrent callers for one draft share a render; it is cancelled only once all of them abort.
  const drafting = new Map<string, Drafting>();

  function share(path: string, start: (signal: AbortSignal) => Promise<number>) {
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

  function wait(path: string, entry: Drafting, signal: AbortSignal): Promise<number> {
    entry.waiters++;
    return new Promise<number>((resolve, reject) => {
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
        (ms) => (leave(), resolve(ms)),
        (error) => (leave(), reject(error)),
      );
    });
  }

  // Renders once per revision, sequence and render inputs; later calls reuse the file.
  async function draft(sequenceId: string | undefined, signal: AbortSignal) {
    const { project, revision } = deps.load();
    const sequence = deps.pickSequence(project, sequenceId);
    const dir = join(deps.appDataDir, "drafts", deps.projectId);
    const name = draftName(revision, sequence.id, deps.style);
    const path = join(dir, `${name}.mp4`);
    const size = renderSize(sequence.width, sequence.height, "draft");
    if (existsSync(path)) return { path, revision, sequence, size, ms: null };
    if (sequenceEndFrame(sequence) === 0)
      throw new Error(`Sequence ${sequence.id} is empty. Add items with edit_timeline.`);
    const { entry, joined } = share(path, async (shared) => {
      mkdirSync(dir, { recursive: true });
      // Unique per render so another app instance drafting the same revision never shares it.
      const part = join(dir, `${name}.${crypto.randomUUID()}.part.mp4`);
      const result = await render(project, sequence.id, {
        quality: "draft",
        outPath: part,
        toolsDir: deps.toolsDir,
        log: deps.log,
        style: deps.style,
        signal: shared,
      });
      renameSync(part, path);
      return result.ms;
    });
    const ms = await wait(path, entry, signal);
    return { path, revision, sequence, size, ms: joined ? null : ms };
  }

  return draft;
}
