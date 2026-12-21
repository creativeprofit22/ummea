// Projects and media import over the journal; shared by the RPC handlers and the import_media tool.
import { mkdirSync, statSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { LottieAnimation } from "@napi-rs/canvas";
import { inputPath, type AssetSource, type MediaInfo, type Project } from "@ummea/core";
import type { Log } from "./ffmpeg";
import type { MediaImported, ProjectSummary } from "../shared/rpc-schema";
import type { Actor, Journal, Snapshot } from "./journal";

type Asset = Project["assets"][number];
type ImportedAsset = MediaImported["added"][number];
export type Probe = (path: string) => Promise<MediaInfo>;

// ffprobe reports a still as a one-frame video stream, so stills are told apart by extension.
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"]);
const RECENT_LIMIT = 50;

export interface ImportOptions {
  journal: Journal;
  projectId: string;
  paths: readonly string[];
  probe: Probe;
  actor: Actor;
  runId?: string;
  baseRevision?: number;
  // Stock credit, set on newly added assets only.
  source?: AssetSource;
  log: Log;
}

const samePath = (path: string) => {
  const full = resolve(path);
  return process.platform === "win32" ? full.toLowerCase() : full;
};

// Skottie parses it; FFmpeg can't read Lottie, so .json never reaches the probe.
function lottieAsset(path: string): ImportedAsset {
  let anim: LottieAnimation;
  try {
    anim = LottieAnimation.loadFromFile(path);
  } catch {
    throw new Error("not a Lottie animation");
  }
  if (!(anim.frames > 0 && anim.fps > 0)) throw new Error("not a Lottie animation");
  const asset: ImportedAsset = {
    id: crypto.randomUUID(),
    name: basename(path),
    path,
    media: "lottie",
    width: anim.width,
    height: anim.height,
  };
  const us = Math.round(anim.duration * 1_000_000);
  if (us > 0) asset.durationUs = us;
  return asset;
}

async function probeOne(path: string, probe: Probe): Promise<ImportedAsset> {
  inputPath(path);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error("file not found");
  if (extname(path).toLowerCase() === ".json") return lottieAsset(path);
  const info = await probe(path);
  const media: Asset["media"] = IMAGE_EXTENSIONS.has(extname(path).toLowerCase())
    ? "image"
    : info.video
      ? "video"
      : info.audio.length > 0
        ? "audio"
        : (() => {
            throw new Error("no video or audio stream");
          })();
  const asset: ImportedAsset = { id: crypto.randomUUID(), name: basename(path), path, media };
  const us = info.durationUs === null ? 0 : Math.round(info.durationUs);
  if (media !== "image" && us > 0) asset.durationUs = us;
  if (info.video) {
    asset.width = info.video.width;
    asset.height = info.video.height;
  }
  return asset;
}

export async function importMedia(options: ImportOptions): Promise<MediaImported> {
  const started = performance.now();
  const { journal, projectId } = options;
  // One load: the apply below is based on it, so a change during probing fails as stale instead of duplicating.
  const { project, revision: loadedRevision } = journal.load(projectId);
  const known = new Map(project.assets.map((a) => [samePath(a.path), a]));
  const reused: Asset[] = [];
  const fresh: string[] = [];
  const seen = new Set<string>();
  for (const path of options.paths) {
    let key: string;
    try {
      key = samePath(path);
    } catch {
      key = path;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const existing = known.get(key);
    if (existing) reused.push(existing);
    else fresh.push(path);
  }
  const probed = await Promise.allSettled(fresh.map((path) => probeOne(path, options.probe)));
  const added: ImportedAsset[] = [];
  const failed: MediaImported["failed"] = [];
  probed.forEach((result, i) => {
    if (result.status === "fulfilled") {
      if (options.source) result.value.source = { ...options.source };
      added.push(result.value);
    } else {
      const why = result.reason instanceof Error ? result.reason.message : String(result.reason);
      const reason = why.split("\n")[0]?.slice(0, 200);
      failed.push({ path: fresh[i]!, reason: reason || "unreadable" });
    }
  });
  let revision: number;
  if (added.length === 0) revision = journal.load(projectId).revision;
  else {
    const base = options.baseRevision ?? loadedRevision;
    revision = journal.apply(projectId, {
      baseRevision: base,
      commands: added.map(({ width: _w, height: _h, ...asset }) => ({ type: "addAsset", asset })),
      actor: options.actor,
      ...(options.runId ? { runId: options.runId } : {}),
      label: `import ${added.length} file${added.length === 1 ? "" : "s"}`,
    }).revision;
  }
  options.log(
    `import done in ${Math.round(performance.now() - started)} ms (added ${added.length}, reused ${reused.length}, failed ${failed.length})`,
  );
  return { revision, added, reused, failed };
}

export interface ProjectStore {
  create(name?: string): Snapshot & { folder: string };
  open(projectId: string): Snapshot & { folder: string | null };
  listRecent(): ProjectSummary[];
  rename(projectId: string, name: string, baseRevision: number): Snapshot;
  import(
    projectId: string,
    paths: readonly string[],
    baseRevision?: number,
  ): Promise<MediaImported>;
}

export interface ProjectStoreOptions {
  journal: Journal;
  projectsDir: string;
  probe: Probe;
  log: Log;
}

const today = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const folderName = (name: string, id: string) => {
  const safe = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${safe || "project"}-${id.slice(0, 8)}`;
};

export function createProjectStore(options: ProjectStoreOptions): ProjectStore {
  const { journal, log } = options;
  return {
    create: (name) => {
      const id = crypto.randomUUID();
      const sequenceId = crypto.randomUUID();
      const title = name?.trim() || `Untitled ${today()}`;
      const folder = join(options.projectsDir, folderName(title, id));
      mkdirSync(folder, { recursive: true });
      const snapshot = journal.createProject(
        {
          id,
          name: title,
          assets: [],
          sequences: [
            {
              id: sequenceId,
              name: "Main",
              rate: { numerator: 30, denominator: 1 },
              width: 1920,
              height: 1080,
              audioSampleRate: 48_000,
              tracks: [
                { id: crypto.randomUUID(), kind: "video", items: [] },
                { id: crypto.randomUUID(), kind: "audio", items: [] },
              ],
            },
          ],
          activeSequenceId: sequenceId,
        },
        folder,
      );
      log(`project ${id} created in ${folder}`);
      return { ...snapshot, folder };
    },
    open: (projectId) => {
      const folder = journal.markOpened(projectId);
      return { ...journal.load(projectId), folder };
    },
    listRecent: () => journal.listProjects(RECENT_LIMIT),
    rename: (projectId, name, baseRevision) =>
      journal.apply(projectId, {
        baseRevision,
        commands: [
          { type: "setProperty", target: "project", id: projectId, key: "name", value: name },
        ],
        actor: "user",
        label: "rename project",
      }),
    import: (projectId, paths, baseRevision) =>
      importMedia({
        journal,
        projectId,
        paths,
        probe: options.probe,
        actor: "user",
        ...(baseRevision === undefined ? {} : { baseRevision }),
        log,
      }),
  };
}
