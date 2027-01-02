// Projects and media import over the journal; shared by the RPC handlers and the import_media tool.
import { mkdirSync, statSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { LottieAnimation } from "@napi-rs/canvas";
import { inputPath, type AssetSource, type MediaInfo, type Project } from "@ummea/core";
import { errorText } from "@ummea/agent";
import { measureSounds, type MeasureSound } from "./clip-sound";
import type { Log } from "./ffmpeg";
import type { MediaImported, MediaImportEvent, ProjectSummary } from "../shared/rpc-schema";
import type { Actor, Journal, Snapshot } from "./journal";
import { isSvg, prepareSvg, type PreparedSvg } from "./svg-import";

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
  // Required, so no way of adding a file can forget to say whether it has sound.
  measureSound: MeasureSound;
  // Time for listening to all the files; unset fits inside an agent tool's limit.
  soundsTotalMs?: number;
  actor: Actor;
  runId?: string;
  baseRevision?: number;
  // Stock credit, set on newly added assets only.
  source?: AssetSource;
  // Where an SVG's picture is written; without it SVGs are refused.
  mediaDir?: string;
  // Stops the import between SVGs and before anything is added.
  signal?: AbortSignal;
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

function checkFile(path: string) {
  inputPath(path);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error("file not found");
}

const reasonOf = (error: unknown) => {
  const why = error instanceof Error ? error.message : String(error);
  return why.split("\n")[0]?.slice(0, 200) || "unreadable";
};

// Each SVG by its given path; one that can't be used goes to `failed`.
async function preparedSvgs(options: ImportOptions, failed: MediaImported["failed"]) {
  const made = new Map<string, PreparedSvg>();
  // One at a time: each is drawn at full size in memory.
  for (const path of new Set(options.paths.filter(isSvg))) {
    options.signal?.throwIfAborted();
    try {
      checkFile(path);
      if (!options.mediaDir) throw new Error("an SVG can't be added this way; use a PNG");
      made.set(path, await prepareSvg(path, options.mediaDir, options.log));
    } catch (error) {
      failed.push({ path, reason: reasonOf(error) });
    }
  }
  return made;
}

async function probeOne(path: string, probe: Probe): Promise<ImportedAsset> {
  checkFile(path);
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
  const failed: MediaImported["failed"] = [];
  const svgs = await preparedSvgs(options, failed);
  const names = new Map([...svgs.values()].map((svg) => [svg.path, svg.name]));
  // Same-named copies of one drawing share a picture, so a picture can stand for several given files.
  const givenBy = new Map<string, string[]>();
  for (const [given, svg] of svgs) {
    const key = samePath(svg.path);
    givenBy.set(key, [...(givenBy.get(key) ?? []), given]);
  }
  const known = new Map(project.assets.map((a) => [samePath(a.path), a]));
  const reused: Asset[] = [];
  const fresh: string[] = [];
  const seen = new Set<string>();
  for (const given of options.paths) {
    if (failed.some((f) => f.path === given)) continue;
    const path = svgs.get(given)?.path ?? given;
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
  options.signal?.throwIfAborted();
  const added: ImportedAsset[] = [];
  probed.forEach((result, i) => {
    if (result.status === "fulfilled") {
      if (options.source) result.value.source = { ...options.source };
      result.value.name = names.get(result.value.path) ?? result.value.name;
      added.push(result.value);
    } else {
      const path = fresh[i]!;
      const reason = reasonOf(result.reason);
      for (const given of givenBy.get(samePath(path)) ?? [path])
        failed.push({ path: given, reason });
    }
  });
  const unheard = reused.filter((a) => a.soundLufs === undefined);
  const probedAt = journal.load(projectId).revision;
  const sounds = await measureSounds(
    [...added, ...unheard],
    options.measureSound,
    options.log,
    options.soundsTotalMs,
  );
  options.signal?.throwIfAborted();
  for (const asset of added) {
    const lufs = sounds.get(asset.path);
    if (lufs !== undefined) asset.soundLufs = lufs;
  }
  // An older import: told to the caller, not saved.
  const heard = reused.map((a) => {
    const lufs = a.soundLufs ?? sounds.get(a.path);
    return lufs === undefined ? a : { ...a, soundLufs: lufs };
  });
  let revision: number;
  if (added.length === 0) revision = journal.load(projectId).revision;
  else {
    let base = options.baseRevision ?? loadedRevision;
    // Listening to a long file takes a while. An edit made meanwhile doesn't clash with new assets, unless it
    // added the same files, which fails as stale.
    const now = journal.load(projectId);
    const present = new Set(now.project.assets.map((a) => samePath(a.path)));
    if (base === probedAt && !added.some((a) => present.has(samePath(a.path)))) base = now.revision;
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
  const imported = new Set([...added, ...reused].map((a) => samePath(a.path)));
  const notes = [...svgs.values()]
    .filter((svg) => imported.has(samePath(svg.path)))
    .map((svg) => svg.note);
  return { revision, added, reused: heard, failed, notes };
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
  // Refuses an unknown project at once; everything later, errors included, goes to `done`.
  startImport(
    projectId: string,
    paths: readonly string[],
    baseRevision: number | undefined,
    done: (event: MediaImportEvent) => void,
  ): { importId: string };
}

export interface ProjectStoreOptions {
  journal: Journal;
  projectsDir: string;
  probe: Probe;
  measureSound: MeasureSound;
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
  const store: ProjectStore = {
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
        measureSound: options.measureSound,
        // The window's import has no tool limit to stay inside.
        soundsTotalMs: Infinity,
        mediaDir: join(journal.folder(projectId) ?? options.projectsDir, "media"),
        actor: "user",
        ...(baseRevision === undefined ? {} : { baseRevision }),
        log,
      }),
    startImport: (projectId, paths, baseRevision, done) => {
      journal.folder(projectId);
      const importId = crypto.randomUUID();
      const ids = { importId, projectId };
      const play = async () => {
        let event: MediaImportEvent;
        try {
          event = { ...ids, ...(await store.import(projectId, paths, baseRevision)) };
        } catch (error) {
          const message = errorText(error);
          log(`import ${importId} failed: ${message}`);
          event = { ...ids, error: message };
        }
        try {
          done(event);
        } catch (error) {
          log(`import ${importId} result not delivered: ${errorText(error)}`);
        }
      };
      // Next tick, so the caller has the importId before any result, however fast.
      setTimeout(() => void play(), 0);
      return { importId };
    },
  };
  return store;
}
