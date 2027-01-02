// The agent's sound library tools: find, fetch into the project, keep, take out.
// Text follows uimaxxxing methodology/11-microcopy.md "Agent-facing text".
import { join } from "node:path";
import { defineTool, type AgentTool } from "@ummea/agent";
import { LIBRARY_KINDS, parseKey, type LibraryKind } from "@ummea/core";
import { z } from "zod";
import { failed, guarded } from "./agent-tools";
import type { MeasureSound } from "./clip-sound";
import { importMedia, type Probe } from "./projects";
import type { LibrarySound, SoundLibrary } from "./sound-library";
import {
  MEDIA_TOOL_TIMEOUT_MS,
  pickAsset,
  round2,
  uuid,
  type VideoToolsContext,
} from "./video-shared";

interface Deps {
  // Per call, so the probe follows the tool call's abort signal.
  readonly probeFor: (signal: AbortSignal) => Probe;
  readonly soundFor: (signal: AbortSignal) => MeasureSound;
}

const NO_LIBRARY = "The sound library isn't set up in this run.";
const DEFAULT_RESULTS = 8;
const MAX_RESULTS = 20;
const MAX_SHOWN = 20;
// Older readings are redone when shown, for this long at most; the rest wait for the next time.
const REFRESH_DEADLINE_MS = 30_000;
// Stops taking new files well before the tool's own limit, so what was kept gets reported.
const KEEP_DEADLINE_MS = MEDIA_TOOL_TIMEOUT_MS - 8 * 60_000;

const originText = (s: LibrarySound) =>
  s.origin.from === "file" ? "user's file" : s.origin.service;

// What place_sounds can tune it by, and how sure that is.
function toneText(s: LibrarySound) {
  // Without a tonality it was read before the limit let real hits through, so noise is not certain.
  if (!s.tonal) return s.tonality === null ? null : "noise";
  if (!s.key) return "tonal, note unclear";
  const name = s.voicing === "note" ? `note ${s.key.tonic}` : `${s.key.tonic} ${s.key.mode}`;
  return s.keyConfidence === null ? name : `${name} (${s.keyConfidence} sure)`;
}

export function soundLine(s: LibrarySound) {
  return [
    `${s.id} ${s.name}`,
    `${s.kind}${s.kindGuessed ? "?" : ""}`,
    `${round2(s.durationS)} s`,
    s.lufs === null ? "too quiet to measure" : `${s.lufs} LUFS`,
    s.startS === null ? "no clear attack" : `attack ${round2(s.startS)} s`,
    toneText(s),
    s.tempoBpm && `${s.tempoBpm} BPM`,
    originText(s),
  ]
    .filter(Boolean)
    .join(" | ");
}

// Each different terms text once, with the sounds under it.
function termsLines(sounds: readonly LibrarySound[]) {
  const by = new Map<string, string[]>();
  for (const { id, origin } of sounds)
    if (origin.from === "service") by.set(origin.terms, [...(by.get(origin.terms) ?? []), id]);
  return [...by].map(([terms, ids]) => `Terms for ${ids.join(", ")}: ${terms}`);
}

const staleLine = (count: number) =>
  `${count} older ${count === 1 ? "sound" : "sounds"} not read again yet, so the key may be missing or wrong. Searching again may read more.`;

const capped = (lines: readonly string[]) =>
  lines.length <= MAX_SHOWN
    ? lines
    : [...lines.slice(0, MAX_SHOWN), `...and ${lines.length - MAX_SHOWN} more.`];

function kindCounts(sounds: readonly LibrarySound[]) {
  const counts = new Map<LibraryKind, number>();
  for (const { kind } of sounds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return LIBRARY_KINDS.flatMap((k) => (counts.has(k) ? [`${k} ${counts.get(k)}`] : [])).join(", ");
}

const soundId = z.string().min(1).max(64);
const soundIds = z.array(soundId).min(1).max(MAX_RESULTS);

// Returned in the agent's tool order: find_sounds, fetch_sounds, keep_sounds, remove_sounds.
export function createLibraryTools(
  ctx: VideoToolsContext,
  { probeFor, soundFor }: Deps,
): AgentTool[] {
  const need = (library: SoundLibrary, ids: readonly string[]) =>
    [...new Set(ids)].map((id) => {
      const sound = library.get(id);
      if (!sound) throw new Error(`No sound ${id} in the library. Call find_sounds for ids.`);
      return sound;
    });

  const findSounds = defineTool({
    name: "find_sounds",
    description:
      "Search the sound library shared by all projects; returns ids for fetch_sounds, best first. ? marks a guessed kind.",
    parameters: z.object({
      words: z.string().max(200).optional(),
      kind: z.enum(LIBRARY_KINDS).optional(),
      minS: z.number().optional(),
      maxS: z.number().optional(),
      key: z.string().max(20).optional().describe("D minor, F#; also finds the relative key"),
      removed: z.boolean().optional(),
      limit: z.int().min(1).max(MAX_RESULTS).default(DEFAULT_RESULTS),
    }),
    effect: "read",
    tier: "auto",
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
    execute: ({ key, limit, ...query }, { signal }) =>
      guarded(async () => {
        if (!ctx.library) return failed(NO_LIBRARY);
        const wanted = key === undefined ? undefined : parseKey(key);
        if (wanted === null) return failed(`key "${key}" isn't a key. Pass it like D minor or F#.`);
        const reading = { signal, deadlineMs: REFRESH_DEADLINE_MS };
        let hits = ctx.library.find(query);
        const notes: string[] = [];
        if (wanted) {
          // Older readings can lack the key or hold a wrong one, so they are redone before it filters.
          const stale = ctx.library.countStale(await ctx.library.refresh(hits, reading));
          if (stale) notes.push(staleLine(stale));
          hits = ctx.library.find({ ...query, key: wanted });
        }
        if (hits.length === 0) {
          const all = ctx.library.find({ removed: query.removed ?? false });
          return all.length
            ? [
                `No match. ${query.removed ? "Taken out" : "In the library"}: ${kindCounts(all)}. Try fewer or other words, or a kind.`,
                ...notes,
              ].join("\n")
            : query.removed
              ? "No sounds have been taken out."
              : "The library is empty. Add sounds with keep_sounds.";
        }
        const top = hits.slice(0, limit);
        const shown = wanted ? top : await ctx.library.refresh(top, reading);
        return [`${shown.length} of ${hits.length} found.`, ...shown.map(soundLine), ...notes].join(
          "\n",
        );
      }),
  });

  const fetchSounds = defineTool({
    name: "fetch_sounds",
    description:
      "Copy library sounds into the project as assets, in one undo step; returns asset ids for place_sounds and each service's terms.",
    parameters: z.object({ soundIds }),
    effect: "write",
    tier: "auto",
    journaled: true,
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
    execute: (args, { signal }) =>
      guarded(async () => {
        const { library } = ctx;
        if (!library) return failed(NO_LIBRARY);
        const sounds = await library.refresh(need(library, args.soundIds), {
          signal,
          deadlineMs: REFRESH_DEADLINE_MS,
        });
        const out = sounds.filter((s) => s.removedAt);
        if (out.length)
          return failed(
            `Taken out of the library: ${out.map((s) => s.id).join(", ")}. Put them back with remove_sounds restore true, or leave them out.`,
          );
        const folder = join(ctx.projectFolder ?? ctx.appDataDir, "media");
        const paths: string[] = [];
        for (const { id } of sounds) {
          signal.throwIfAborted();
          paths.push(await library.copyTo(id, folder));
        }
        const r = await importMedia({
          journal: ctx.journal,
          projectId: ctx.projectId,
          paths,
          probe: probeFor(signal),
          measureSound: soundFor(signal),
          actor: "agent",
          runId: ctx.runId,
          signal,
          log: ctx.log,
        });
        const assets = new Map([...r.added, ...r.reused].map((a) => [a.path, a]));
        const rows = sounds.map((s, i) => {
          const asset = assets.get(paths[i]!);
          const why = r.failed.find((f) => f.path === paths[i])?.reason;
          return asset
            ? `asset ${asset.id} = ${soundLine(s)}`
            : `${s.id} failed: ${why ?? "unreadable"}`;
        });
        const text = [
          `Fetched ${assets.size} of ${sounds.length} sounds. Revision ${r.revision}.`,
          ...rows,
          ...termsLines(sounds),
        ].join("\n");
        return assets.size ? text : failed(text);
      }),
  });

  const details = {
    name: z.string().min(1).max(120).optional(),
    kind: z.enum(LIBRARY_KINDS).optional(),
    words: z.array(z.string().min(1).max(48)).max(32).optional(),
  };

  // No `paths` declared on purpose: the owner approved reading sounds from any local folder he names
  // (SOUND-2). The library copies audio files only and refuses network paths and links itself.
  const keepSounds = defineTool({
    name: "keep_sounds",
    description:
      "Add sounds to the library from files, folders (up to 2,000 new sounds a call; call again for more) or audio assets, each kept once. Or correct one: soundId with name, kind or words (replaces its words).",
    parameters: z.object({
      paths: z.array(z.string().min(1)).max(50).optional().describe("any local folder"),
      assetIds: z.array(uuid).max(50).optional(),
      soundId: soundId.optional(),
      ...details,
    }),
    effect: "read",
    tier: "auto",
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
    execute: ({ paths = [], assetIds = [], soundId: id, ...given }, { signal }) =>
      guarded(async () => {
        const { library } = ctx;
        if (!library) return failed(NO_LIBRARY);
        const sources = paths.length + assetIds.length;
        if (id !== undefined) {
          if (sources)
            return failed("Pass soundId alone to correct it, or paths and assetIds to add.");
          if (Object.values(given).every((v) => v === undefined))
            return failed("Nothing to correct: give name, kind or words.");
          const { before, after } = await library.update(id, given, signal);
          const old = [
            given.name !== undefined && `name ${before.name}`,
            given.kind !== undefined && `kind ${before.kind}`,
            given.words !== undefined && `words ${before.words.join(" ") || "none"}`,
          ].filter(Boolean);
          return `Corrected. Before: ${old.join("; ")}.\n${soundLine(after)} | words ${after.words.join(" ")}`;
        }
        if (!sources) return failed("Nothing to add: give paths or assetIds.");
        if (given.name !== undefined && sources > 1)
          return failed("name fits one sound: add one file at a time, or leave name out.");
        const { project } = ctx.journal.load(ctx.projectId);
        const assets = assetIds.map((assetId) => {
          const asset = pickAsset(project, assetId);
          if (asset.media !== "audio")
            throw new Error(`Asset ${assetId} is ${asset.media}, not audio. Pass audio assets.`);
          return asset.path;
        });
        const run = await library.addMany([...paths, ...assets], {
          ...given,
          signal,
          deadlineMs: KEEP_DEADLINE_MS,
        });
        const of = (outcome: string) => run.results.filter((r) => r.outcome === outcome);
        const [added, already, restored, out] = ["added", "already", "restored", "out"].map(of);
        const head = [
          `Added ${added!.length}`,
          `already there ${already!.length}`,
          restored!.length && `put back ${restored!.length}`,
          out!.length && `left taken out ${out!.length}`,
          `failed ${run.failed.length}`,
        ].filter(Boolean);
        const notes = [
          run.left > 0 && `${run.left} files not reached yet. Call again with the same paths.`,
          run.truncated && "The folder is too big or deep to read whole; add its subfolders.",
        ].filter((n) => n !== false);
        const fresh = [...added!, ...restored!, ...(already!.length <= 5 ? already! : [])];
        const text = [
          `${head.join(", ")}.`,
          ...notes,
          ...capped(fresh.map((r) => soundLine(r.sound))),
          ...capped(run.failed.map((f) => `failed ${f.path}: ${f.reason}`)),
        ].join("\n");
        return run.results.length || run.left ? text : failed(text);
      }),
  });

  const removeSounds = defineTool({
    name: "remove_sounds",
    description:
      "Take sounds out of the library, or put them back with restore. Nothing is deleted; projects using them keep their copy.",
    parameters: z.object({ soundIds, restore: z.boolean().optional() }),
    effect: "read",
    tier: "auto",
    execute: ({ soundIds: ids, restore }) =>
      guarded(async () => {
        const { library } = ctx;
        if (!library) return failed(NO_LIBRARY);
        const names = need(library, ids).map((s) => {
          if (restore) library.restore(s.id);
          else library.remove(s.id);
          return `${s.id} ${s.name}`;
        });
        return restore
          ? `Put back ${names.length}: ${names.join(", ")}.`
          : `Took out ${names.length}: ${names.join(", ")}. Put back with restore true.`;
      }),
  });

  return [findSounds, fetchSounds, keepSounds, removeSounds];
}
