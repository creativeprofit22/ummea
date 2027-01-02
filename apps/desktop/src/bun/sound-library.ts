// The sound library shared by every project: <dir>/library.db plus <dir>/files/<sha256>.<ext>.
// Each sound is kept once, by content. Removing only sets a date: no row or file is ever deleted.
// The folder walk follows supa-video-produzah @7de30c35 sfx_library/index.rs (walk).
import { Database } from "bun:sqlite";
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  type Dirent,
} from "node:fs";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { errorText } from "@ummea/agent";
import {
  DEFAULT_BUILD,
  LIBRARY_KINDS,
  MIN_KEY_CONFIDENCE,
  PITCH_CLASSES,
  SOUND_MAX_NAME_CHARS,
  guessKind,
  searchSounds,
  soundName,
  soundTags,
  tidyWords,
  type LibraryKind,
  type SoundQuery,
} from "@ummea/core";
import { z } from "zod";
import { LOUDNESS_BLOCK_S, paddedLoudness } from "./clip-sound";
import { beatRunnerFor } from "./beats";
import { elapsed, toolsFor, type Log } from "./ffmpeg";
import { CACHE_FILES, analyseMedia, sourceDigest, type AnalyseOptions } from "./media-cache";
import { sha256File } from "./toolchain";
import { isPartError, partReason } from "./video-shared";

const AUDIO_EXTENSIONS = new Set(".wav .flac .mp3 .ogg .opus .aif .aiff .m4a .aac .wma".split(" "));
const MAX_FILE_BYTES = 1024 ** 3;
const MAX_DEPTH = 16;
const MAX_WALKED = 50_000;
export const MAX_ADDED_PER_CALL = 2_000;
const ADD_AT_ONCE = 3;
// Held pads with no beat read 0.35 to 0.40 (SOUND-1), so a beat must be clearer than that.
const MIN_TEMPO_CONFIDENCE = 0.5;
const SILENT_PEAK_DBFS = -70;

const originSchema = z.discriminatedUnion("from", [
  z.object({
    from: z.literal("service"),
    service: z.string().min(1),
    model: z.string().min(1),
    prompt: z.string().min(1),
    date: z.iso.date(),
    priceMicroUsd: z.int().nonnegative(),
    priceIs: z.enum(["billed", "list price"]),
    terms: z.string().min(1),
    note: z.string().min(1).optional(),
  }),
  z.object({ from: z.literal("file"), path: z.string().min(1), date: z.iso.date() }),
]);
export type SoundOrigin = z.infer<typeof originSchema>;

const measuredSchema = z.object({
  durationS: z.number().positive(),
  // Null when it is too quiet to read.
  lufs: z.number().nullable(),
  peakDbfs: z.number().nullable(),
  // The first attack, the point place_sounds lines up. Null when none was found.
  startS: z.number().nullable(),
  tonal: z.boolean(),
  // How much of it is clear notes, 0 to 1. Null in rows from before SOUND-4, until read again.
  tonality: z.number().nullable().default(null),
  key: z.object({ tonic: z.enum(PITCH_CLASSES), mode: z.enum(["major", "minor"]) }).nullable(),
  // How sure the key, or the one note it holds, is, 0 to 1; also when too unsure to give a key.
  keyConfidence: z.number().nullable().default(null),
  voicing: z.enum(["note", "chord", "unclear"]).nullable(),
  tempoBpm: z.number().positive().nullable(),
});
export type SoundMeasures = z.infer<typeof measuredSchema>;

const detailsSchema = z.object({
  name: z.string().trim().min(1).max(SOUND_MAX_NAME_CHARS),
  kind: z.enum(LIBRARY_KINDS),
  words: z.array(z.string()).transform(tidyWords),
  origin: originSchema,
});
export type SoundDetails = z.input<typeof detailsSchema>;

export type LibrarySound = z.output<typeof detailsSchema> &
  SoundMeasures & {
    id: string;
    sha256: string;
    ext: string;
    // The kind came from the name or the measurements, not from whoever added it.
    kindGuessed: boolean;
    addedAt: string;
    removedAt: string | null;
  };

export type Added = {
  // "out": it was taken out before, and a folder add does not bring it back.
  outcome: "added" | "already" | "restored" | "out";
  sound: LibrarySound;
};
export type AddedMany = {
  results: ({ path: string } & Added)[];
  failed: { path: string; reason: string }[];
  // Files not looked at: over the per-call limit, out of time, or past the walk's own limit.
  left: number;
  truncated: boolean;
};

// Forward-only. Never edit an applied migration; add a new one instead.
const migrations = [
  `CREATE TABLE sounds (
  sha256 TEXT PRIMARY KEY CHECK (length(sha256) = 64),
  id TEXT NOT NULL UNIQUE,
  ext TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) > 0),
  kind TEXT NOT NULL,
  kind_guessed INTEGER NOT NULL CHECK (kind_guessed IN (0, 1)),
  words TEXT NOT NULL CHECK (json_valid(words)),
  origin TEXT NOT NULL CHECK (json_valid(origin)),
  measured TEXT NOT NULL CHECK (json_valid(measured)),
  measured_with TEXT NOT NULL,
  added_at TEXT NOT NULL,
  removed_at TEXT
) STRICT;`,
];

type Row = {
  sha256: string;
  id: string;
  ext: string;
  name: string;
  kind: string;
  kind_guessed: number;
  words: string;
  origin: string;
  measured: string;
  measured_with: string;
  added_at: string;
  removed_at: string | null;
};

const fromRow = (row: Row): LibrarySound => ({
  id: row.id,
  sha256: row.sha256,
  ext: row.ext,
  ...detailsSchema.parse({
    name: row.name,
    kind: row.kind,
    words: JSON.parse(row.words),
    origin: JSON.parse(row.origin),
  }),
  ...measuredSchema.parse(JSON.parse(row.measured)),
  kindGuessed: row.kind_guessed === 1,
  addedAt: row.added_at,
  removedAt: row.removed_at,
});

// Names the code behind the stored measurements; a sound added again after a change is re-read.
const MEASURED_WITH = `v1 ${CACHE_FILES.audio} ${CACHE_FILES.music} ${CACHE_FILES.beats}`;

const isoDate = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const round = (n: number, digits: number) => Number(n.toFixed(digits));
const isShare = (path: string) => /^[\\/]{2}/.test(path);

// A real file or folder on this PC: network shares (mapped drives too) and links are refused.
function checkLocal(path: string) {
  if (path.includes("\0") || !isAbsolute(path) || isShare(path))
    throw new Error("not a full path on this PC");
  const full = resolve(path);
  const info = lstatSync(full, { throwIfNoEntry: false });
  if (!info) throw new Error("not found");
  if (info.isSymbolicLink()) throw new Error("is a link; give the real path");
  if (isShare(realpathSync.native(full)))
    throw new Error("is on a network drive; copy it here first");
  return { full, info };
}

const hidden = (name: string) => name.startsWith(".") || /\p{Cc}/u.test(name);

// Every audio file under `root`, by relative path; links and dot files are skipped.
function walk(root: string) {
  const files: { path: string; relative: string }[] = [];
  const open = [{ dir: root, prefix: basename(root), depth: 0 }];
  const unread: { path: string; reason: string }[] = [];
  let truncated = false;
  while (open.length && !truncated) {
    const { dir, prefix, depth } = open.pop()!;
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      unread.push({ path: dir, reason: errorText(error) });
    }
    for (const entry of entries) {
      if (hidden(entry.name)) continue;
      const path = join(dir, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) open.push({ dir: path, prefix: relative, depth: depth + 1 });
        else truncated = true;
      } else if (entry.isFile() && AUDIO_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        if (files.length === MAX_WALKED) {
          truncated = true;
          break;
        }
        files.push({ path, relative });
      }
    }
  }
  files.sort((a, b) => (a.relative < b.relative ? -1 : 1));
  return { files, unread, truncated };
}

// Copies through a temporary name and checks the bytes, so `target` is never half written.
async function copyChecked(from: string, target: string, sha256: string) {
  const part = `${target}.${crypto.randomUUID()}.part`;
  try {
    copyFileSync(from, part);
    if ((await sha256File(part)) !== sha256) throw new Error(`${from} is damaged or was changing`);
    const handle = openSync(part, "r+");
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(part, target);
  } finally {
    rmSync(part, { force: true });
  }
}

export interface SoundLibraryOptions {
  readonly dir: string;
  readonly toolsDir: string;
  readonly cacheDir: string;
  readonly log: Log;
  // Test seams: the beat reader.
  readonly beatRunner?: AnalyseOptions["beatRunner"];
  readonly beatLaunch?: string[];
}

export interface AddOptions extends Partial<SoundDetails> {
  // Where the file sits in its pack, for its name and words; the file name alone by default.
  readonly relativePath?: string;
  // Keep a sound that was taken out as it is, instead of bringing it back.
  readonly leaveOut?: boolean;
  readonly signal?: AbortSignal;
}

export interface SoundLibrary {
  add(path: string, options?: AddOptions): Promise<Added>;
  /** Files and folders; a folder's sounds are named from their own paths. */
  addMany(
    paths: readonly string[],
    options?: Partial<SoundDetails> & { signal?: AbortSignal; deadlineMs?: number },
  ): Promise<AddedMany>;
  get(id: string): LibrarySound | null;
  /** Every match, best first. */
  find(query: SoundQuery & { removed?: boolean }): LibrarySound[];
  /** The same sounds, measured again where an older version of the app did it. Only the
   * measurements are rewritten; one that can't be read, or is past the time, stays as it was. */
  refresh(
    sounds: readonly LibrarySound[],
    options?: { signal?: AbortSignal; deadlineMs?: number },
  ): Promise<LibrarySound[]>;
  /** How many of them still have an older version's measurements. */
  countStale(sounds: readonly LibrarySound[]): number;
  /** Given details replace the old ones. */
  update(
    id: string,
    details: Partial<SoundDetails>,
    signal?: AbortSignal,
  ): Promise<{ before: LibrarySound; after: LibrarySound }>;
  remove(id: string): LibrarySound;
  restore(id: string): LibrarySound;
  /** A checked copy in `folder`, named after the sound; the same copy is used again. */
  copyTo(id: string, folder: string): Promise<string>;
  close(): void;
}

export function createSoundLibrary(options: SoundLibraryOptions): SoundLibrary {
  const { dir, log, cacheDir, toolsDir } = options;
  const filesDir = join(dir, "files");
  let opened: Database | null = null;

  // Opened on first use, so the app's start doesn't wait for it.
  function database(): Database {
    if (opened) return opened;
    mkdirSync(filesDir, { recursive: true });
    const db = new Database(join(dir, "library.db"), { create: true, strict: true });
    try {
      db.run("PRAGMA busy_timeout = 5000");
      db.run("PRAGMA journal_mode = WAL");
      db.run("PRAGMA synchronous = FULL");
      const version = () =>
        db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
      if (version() > migrations.length)
        throw new Error(
          `The sound library is version ${version()}, but this app only knows up to ${migrations.length}. Update the app.`,
        );
      // Immediate, so two apps opening it at once don't both create the table.
      db.transaction(() => {
        for (const sql of migrations.slice(version())) db.run(sql);
        db.run(`PRAGMA user_version = ${migrations.length}`);
      }).immediate();
    } catch (error) {
      db.close();
      throw error;
    }
    return (opened = db);
  }

  const rowOf = (column: "id" | "sha256", value: string) =>
    database().query<Row, [string]>(`SELECT * FROM sounds WHERE ${column} = ?`).get(value);
  const need = (id: string) => {
    const row = rowOf("id", id);
    if (!row) throw new Error(`No sound ${id} in the library. Call find_sounds for ids.`);
    return row;
  };
  const fileOf = ({ sha256, ext }: Pick<Row, "sha256" | "ext">) => join(filesDir, sha256 + ext);

  // Refuses what is no use as a sound: unreadable files, videos and silence.
  async function measure(
    path: string,
    kindFor: (m: SoundMeasures) => LibraryKind,
    signal?: AbortSignal,
  ) {
    const tools = await toolsFor(DEFAULT_BUILD, toolsDir);
    const analyse = (parts: AnalyseOptions["parts"]) =>
      analyseMedia(path, {
        parts,
        tools,
        cacheDir,
        getKey: async () => null,
        beatRunner: options.beatRunner ?? (() => beatRunnerFor(toolsDir)),
        ...(options.beatLaunch ? { beatLaunch: options.beatLaunch } : {}),
        ...(signal ? { signal } : {}),
        log,
      });
    const read = await analyse(["music", "loudness"]);
    signal?.throwIfAborted();
    const { music, loudness, durationS } = read;
    if (read.size) throw new Error("is a video, not a sound");
    if (!durationS) throw new Error("has no readable length");
    if (!music || isPartError(music)) throw new Error(`can't be read (${partReason(music)})`);
    if (!loudness || isPartError(loudness))
      throw new Error(`can't be read (${partReason(loudness)})`);
    const peak = loudness.truePeakDbfs;
    if (peak === null || peak <= SILENT_PEAK_DBFS) throw new Error("is silent");
    const { tone } = music;
    const first = music.onsetsUs[0];
    const sure = tone?.class === "tonal" && (tone.key?.confidence ?? 0) >= MIN_KEY_CONFIDENCE;
    const tempo = tone?.tempo;
    const lufs =
      loudness.integratedLufs ??
      (durationS < LOUDNESS_BLOCK_S
        ? await paddedLoudness(tools.ffmpeg, path, { log, ...(signal ? { signal } : {}) })
        : null);
    const measures: SoundMeasures = {
      durationS: round(durationS, 3),
      lufs,
      peakDbfs: peak,
      startS: first !== undefined && first < durationS * 1e6 ? round(first / 1e6, 3) : null,
      tonal: tone?.class === "tonal",
      tonality: tone?.tonality ?? 0,
      key: sure ? { tonic: tone!.key!.tonic, mode: tone!.key!.mode } : null,
      keyConfidence: tone?.key?.confidence ?? null,
      voicing: sure ? tone!.voicing : null,
      tempoBpm: tempo && tempo.confidence >= MIN_TEMPO_CONFIDENCE ? round(tempo.bpm, 1) : null,
    };
    if (kindFor(measures) === "music") {
      const { beats } = await analyse(["beats"]);
      signal?.throwIfAborted();
      if (beats && !isPartError(beats) && beats.tempoBpm)
        measures.tempoBpm = round(beats.tempoBpm, 1);
    }
    return measures;
  }

  async function refresh(
    sounds: readonly LibrarySound[],
    {
      signal,
      deadlineMs = Number.POSITIVE_INFINITY,
    }: { signal?: AbortSignal; deadlineMs?: number } = {},
  ): Promise<LibrarySound[]> {
    const started = performance.now();
    const stale = sounds.map((s) => need(s.id)).filter((r) => r.measured_with !== MEASURED_WITH);
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < stale.length && performance.now() - started < deadlineMs) {
        signal?.throwIfAborted();
        const row = stale[next++]!;
        try {
          const measured = await measure(fileOf(row), () => fromRow(row).kind, signal);
          // Nothing else of the row is touched, and a reading made meanwhile wins.
          done += database()
            .query(
              "UPDATE sounds SET measured = ?, measured_with = ? WHERE id = ? AND measured_with = ?",
            )
            .run(JSON.stringify(measured), MEASURED_WITH, row.id, row.measured_with).changes;
        } catch (error) {
          signal?.throwIfAborted();
          log(`sound ${row.id} not measured again: ${errorText(error)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: ADD_AT_ONCE }, worker));
    if (stale.length)
      log(`sounds measured again in ${elapsed(started)} ms (${done} of ${stale.length})`);
    return sounds.map((s) => fromRow(need(s.id)));
  }

  // Details given now replace the stored ones; a sound that becomes music gets its beats read.
  async function revise(
    row: Row,
    details: Partial<SoundDetails>,
    { bringBack, signal }: { bringBack: boolean; signal?: AbortSignal },
  ): Promise<LibrarySound> {
    const given = Object.fromEntries(Object.entries(details).filter(([, v]) => v !== undefined));
    const kind = details.kind ?? fromRow(row).kind;
    const reread =
      row.measured_with !== MEASURED_WITH || (kind === "music" && row.kind !== "music")
        ? await measure(fileOf(row), () => kind, signal)
        : null;
    // Read after the measuring, so a change made meanwhile isn't written over.
    const before = fromRow(need(row.id));
    const next = detailsSchema.parse({ ...before, ...given });
    const measured = reread ?? measuredSchema.parse(before);
    database()
      .query(
        `UPDATE sounds SET name = ?, kind = ?, kind_guessed = ?, words = ?, origin = ?, measured = ?,
         measured_with = ?, removed_at = CASE WHEN ? THEN NULL ELSE removed_at END WHERE id = ?`,
      )
      .run(
        next.name,
        next.kind,
        before.kindGuessed && given.kind === undefined ? 1 : 0,
        JSON.stringify(next.words),
        JSON.stringify(next.origin),
        JSON.stringify(measured),
        MEASURED_WITH,
        bringBack ? 1 : 0,
        row.id,
      );
    return fromRow(need(row.id));
  }

  async function addKnown(path: string, row: Row, options: AddOptions): Promise<Added> {
    // The library's own file may have been deleted by hand; this is a good copy of it.
    if (!existsSync(fileOf(row))) await copyChecked(path, fileOf(row), row.sha256);
    if (row.removed_at && options.leaveOut) return { outcome: "out", sound: fromRow(row) };
    const { name, kind, origin, signal } = options;
    const words = options.words && [...options.words, ...fromRow(row).words];
    const sound = await revise(
      row,
      { name, kind, words, origin },
      { bringBack: true, ...(signal ? { signal } : {}) },
    );
    return { outcome: row.removed_at ? "restored" : "already", sound };
  }

  async function add(path: string, options: AddOptions = {}): Promise<Added> {
    const started = performance.now();
    const { full, info } = checkLocal(path);
    const ext = extname(full).toLowerCase();
    if (!info.isFile()) throw new Error("is not a file");
    if (!AUDIO_EXTENSIONS.has(ext)) throw new Error("is not an audio file");
    if (info.size > MAX_FILE_BYTES) throw new Error("is over 1 GB");
    const sha256 = await sourceDigest(full);
    const known = rowOf("sha256", sha256);
    if (known) return addKnown(full, known, options);

    const named = options.relativePath ?? basename(full);
    const kindFor = (m: SoundMeasures) => options.kind ?? guessKind(named, m);
    const measured = await measure(full, kindFor, options.signal);
    const details = detailsSchema.parse({
      name: options.name ?? soundName(named),
      kind: kindFor(measured),
      words: [...(options.words ?? []), ...soundTags(named)],
      origin: options.origin ?? { from: "file", path: full, date: isoDate() },
    });
    const db = database();
    const file = fileOf({ sha256, ext });
    // There already when another add is ahead, or an earlier one stopped before its row.
    if (!existsSync(file) || (await sha256File(file)) !== sha256)
      await copyChecked(full, file, sha256);
    const { changes } = db
      .query(
        `INSERT INTO sounds (sha256, id, ext, name, kind, kind_guessed, words, origin, measured,
         measured_with, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (sha256) DO NOTHING`,
      )
      .run(
        sha256,
        sha256.slice(0, 12),
        ext,
        details.name,
        details.kind,
        options.kind ? 0 : 1,
        JSON.stringify(details.words),
        JSON.stringify(details.origin),
        JSON.stringify(measured),
        MEASURED_WITH,
        new Date().toISOString(),
      );
    const row = rowOf("sha256", sha256)!;
    // Another add of the same sound got there first.
    if (changes === 0) {
      if (row.ext !== ext) rmSync(file, { force: true });
      return addKnown(full, row, options);
    }
    log(`sound ${row.id} added in ${elapsed(started)} ms`);
    return { outcome: "added", sound: fromRow(row) };
  }

  async function addMany(
    paths: readonly string[],
    {
      signal,
      deadlineMs = Number.POSITIVE_INFINITY,
      ...details
    }: Partial<SoundDetails> & { signal?: AbortSignal; deadlineMs?: number } = {},
  ): Promise<AddedMany> {
    const started = performance.now();
    const failed: AddedMany["failed"] = [];
    const jobs: { path: string; relative?: string }[] = [];
    let truncated = false;
    for (const path of paths)
      try {
        const { full, info } = checkLocal(path);
        if (!info.isDirectory()) jobs.push({ path: full });
        else {
          const found = walk(full);
          failed.push(...found.unread);
          if (!found.files.length && !found.unread.length) throw new Error("has no audio files");
          jobs.push(...found.files);
          truncated ||= found.truncated;
        }
      } catch (error) {
        failed.push({ path, reason: errorText(error) });
      }
    const done: (AddedMany["results"][number] | { path: string; reason: string })[] = [];
    let next = 0;
    let added = 0;
    const worker = async () => {
      while (
        next < jobs.length &&
        added < MAX_ADDED_PER_CALL &&
        performance.now() - started < deadlineMs
      ) {
        signal?.throwIfAborted();
        const at = next++;
        const { path, relative } = jobs[at]!;
        try {
          const result = await add(path, {
            ...details,
            ...(relative ? { relativePath: relative, leaveOut: true } : {}),
            ...(signal ? { signal } : {}),
          });
          if (result.outcome === "added") added++;
          done[at] = { path, ...result };
        } catch (error) {
          signal?.throwIfAborted();
          done[at] = { path, reason: errorText(error) };
        }
      }
    };
    await Promise.all(Array.from({ length: ADD_AT_ONCE }, worker));
    const results: AddedMany["results"] = [];
    for (const entry of done)
      if ("reason" in entry) failed.push(entry);
      else results.push(entry);
    log(
      `sound library add done in ${elapsed(started)} ms (added ${added}, known ${results.length - added}, failed ${failed.length})`,
    );
    return { results, failed, left: jobs.length - next, truncated };
  }

  const setRemoved = (id: string, at: string | null) => {
    const row = need(id);
    // A second removal keeps the first date.
    if (!at || !row.removed_at)
      database().query("UPDATE sounds SET removed_at = ? WHERE id = ?").run(at, id);
    return fromRow(need(id));
  };

  return {
    add,
    addMany,
    refresh,
    countStale: (sounds) => {
      const stale = new Set(
        database()
          .query<{ id: string }, [string]>("SELECT id FROM sounds WHERE measured_with <> ?")
          .all(MEASURED_WITH)
          .map((r) => r.id),
      );
      return sounds.filter((s) => stale.has(s.id)).length;
    },
    get: (id) => {
      const row = rowOf("id", id);
      return row && fromRow(row);
    },
    find: ({ removed = false, ...query }) =>
      searchSounds(
        database()
          .query<Row, []>(
            `SELECT * FROM sounds WHERE removed_at IS ${removed ? "NOT NULL" : "NULL"}`,
          )
          .all()
          .map(fromRow),
        query,
      ),
    update: async (id, details, signal) => {
      const row = need(id);
      const after = await revise(row, details, {
        bringBack: false,
        ...(signal ? { signal } : {}),
      });
      return { before: fromRow(row), after };
    },
    remove: (id) => setRemoved(id, new Date().toISOString()),
    restore: (id) => setRemoved(id, null),
    copyTo: async (id, folder) => {
      const row = need(id);
      const source = fileOf(row);
      if (!existsSync(source))
        throw new Error(
          `The library's file for sound ${id} (${row.name}) is missing. Add it again with keep_sounds.`,
        );
      mkdirSync(folder, { recursive: true });
      const slug =
        row.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40) || "sound";
      // A file of that name with other content is the user's, so the copy takes the next name.
      for (let n = 1; ; n++) {
        const target = join(folder, `${slug}-${row.id}${n > 1 ? `-${n}` : ""}${row.ext}`);
        if (!existsSync(target)) {
          await copyChecked(source, target, row.sha256);
          return target;
        }
        if (statSync(target).isFile() && (await sha256File(target)) === row.sha256) return target;
      }
    },
    close: () => {
      opened?.close();
      opened = null;
    },
  };
}
