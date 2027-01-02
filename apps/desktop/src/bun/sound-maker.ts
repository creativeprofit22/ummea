// Makes a sound with a paid service and keeps it in the sound library. Each job has a folder,
// <dir>/<id>/, with its record (job.json) written before anything is sent, so a cancel, a lost
// connection or a restart never loses a sound that can still be had, and never pays for it twice.
// Once sent, a job runs to its end whether or not anyone is waiting for it.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { errorText } from "@ummea/agent";
import { DEFAULT_BUILD, endLevelDb, inputPath, soundNotes, type KeyQuery } from "@ummea/core";
import { z } from "zod";
import { appLockHeld, holdAppLock, type AppLock } from "./app-lock";
import type { ElevenLabs } from "./elevenlabs";
import { elapsed, runFfmpeg, toolsFor, type Log } from "./ffmpeg";
import { KieError, chargedMicroUsd, type Kie } from "./kie";
import { resultExt, scrub, type TaskDone } from "./kie-reply";
import { exactUsd, type PaidBudget } from "./paid-budget";
import type { LibrarySound, SoundLibrary } from "./sound-library";
import { otherService, planSound, soundAskSchema, type SoundAsk } from "./sound-request";

// One SOUND-1 song took over 9 minutes.
export const SOUND_WAIT_MS = 20 * 60_000;
// After this a job rests until the app starts again or make_sound is next called.
const COLLECT_MS = 2 * 60 * 60_000;
const RETRY_MS = 15_000;
// kie.ai keeps files 14 days.
const EXPIRES_MS = 15 * 24 * 60 * 60_000;
const DOWNLOAD_TRIES = 3;
const NO_LINK_TRIES = 4;
const LIBRARY_TRIES = 3;
const MAX_BYTES = 128 * 1024 * 1024;
const END_RATE = 16_000;

const recordSchema = z.object({
  v: z.literal(1),
  id: z.uuid(),
  projectId: z.string(),
  ask: soundAskSchema,
  // queued: nothing sent. sending: the request may have arrived. submitted: Suno has it, taskId is
  // saved. received: every file is here.
  state: z.enum(["queued", "sending", "submitted", "received"]),
  taskId: z.string().optional(),
  // Null until the budget was charged, so a restart does not charge again.
  chargedMicroUsd: z.number().nullable(),
  // Set when Suno's price was not reported and ours was charged. Missing in older records.
  priceIs: z.literal("list price").optional(),
  files: z.array(z.object({ name: z.string(), soundId: z.string().optional() })),
  libraryTries: z.number(),
  // The app that works on it, so a second open app leaves it alone.
  pid: z.number(),
  // Its app lock, as the pid may now be another program's. Missing in older records.
  owner: z.uuid().optional(),
  at: z.iso.datetime(),
});
type JobRecord = z.infer<typeof recordSchema>;

export type SoundOutcome = {
  ask: SoundAsk;
  chargedMicroUsd: number;
  sounds: { sound: LibrarySound; notes: string[] }[];
  /** Files that are safe on disk but could not be added to the library. */
  kept: { path: string; reason: string }[];
  /** Why there is no sound, or not yet. */
  failure?: string;
};

type Job = {
  record: JobRecord;
  readonly folder: string;
  readonly stop: AbortController;
  waiters: number;
  sent: boolean;
  done: Promise<SoundOutcome>;
};

export interface MadeSound {
  outcome: SoundOutcome;
  /** Jobs of this project that ended with nobody waiting, told once. */
  earlier: SoundOutcome[];
}

export interface SoundMaker {
  /** Waits for the sound. The same sound asked for while it is being made joins that job. */
  make(projectId: string, ask: SoundAsk, signal?: AbortSignal): Promise<MadeSound>;
  /** Picks up unfinished jobs; returns how many. */
  resume(): number;
  /** Resolves when no job is running; for tests and scripts. */
  idle(): Promise<void>;
  /** Lets go of the app lock; the system does it when the app ends. */
  close(): void;
}

// Everything that changes what is made; a new name or words alone is the same sound.
const sameSound = (projectId: string, { name: _n, words: _w, ...made }: SoundAsk) =>
  JSON.stringify([
    projectId,
    made.service,
    made.prompt.trim(),
    made.kind,
    made.seconds,
    made.key?.tonic,
    made.key?.mode,
    made.bpm,
    made.vocals ?? false,
  ]);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const localDate = (at: string) => {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const serviceName = { suno: "Suno", elevenlabs: "ElevenLabs" } as const;

export function createSoundMaker(deps: {
  dir: string;
  kie: Pick<Kie, "createTask" | "poll" | "download">;
  eleven: ElevenLabs;
  budget: PaidBudget;
  library: Pick<SoundLibrary, "add">;
  toolsDir: string;
  log: Log;
  // Test seams.
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  waitMs?: number;
}): SoundMaker {
  const { dir, log, budget } = deps;
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  const now = deps.now ?? Date.now;
  const active = new Map<string, Job>();
  // Money set aside per job, kept while an unfinished job rests.
  const held = new Map<string, () => void>();
  const untold = new Map<string, { projectId: string; outcome: SoundOutcome }>();
  // Unfinished jobs of other open apps, as of the last resume().
  let elsewhere: JobRecord[] = [];
  const lockDir = `${dir}-open`;
  let lock: AppLock | undefined;
  const owner = () => {
    lock ??= holdAppLock(lockDir);
    return { pid: process.pid, owner: lock.id };
  };
  const ownedElsewhere = (record: JobRecord) => {
    if (record.pid === process.pid || !alive(record.pid)) return false;
    if (record.owner) return appLockHeld(lockDir, record.owner);
    // An older record can't tell, so its app gets the time a job can take.
    return now() - Date.parse(record.at) < COLLECT_MS;
  };

  const save = (job: Job, change: Partial<JobRecord>) => {
    const next = { ...job.record, ...change };
    const path = join(job.folder, "job.json");
    writeFileSync(`${path}.part`, JSON.stringify(next, null, 2), { flush: true });
    renameSync(`${path}.part`, path);
    job.record = next;
  };
  const release = (id: string) => {
    held.get(id)?.();
    held.delete(id);
  };
  const drop = (job: Job) => {
    release(job.record.id);
    try {
      rmSync(job.folder, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      log(`sound job ${job.record.id} folder not removed: ${errorText(error)}`);
    }
  };
  const mediaPath = (job: Job, name: string) => join(job.folder, "media", name);

  // Charged as soon as the price is known, and marked at once in the same step.
  function charge(job: Job, microUsd: number, priceIs?: "list price") {
    if (job.record.chargedMicroUsd !== null) return;
    try {
      if (microUsd > 0) budget.charge(job.record.projectId, microUsd);
    } catch (error) {
      log(`sound job ${job.record.id} not charged: ${errorText(error)}`);
    }
    save(job, { chargedMicroUsd: microUsd, ...(priceIs ? { priceIs } : {}) });
    release(job.record.id);
  }

  const paidText = (job: Job) => `${exactUsd(job.record.chargedMicroUsd ?? 0)} was charged`;
  const ended = (job: Job, more: Partial<SoundOutcome> = {}): SoundOutcome => ({
    ask: job.record.ask,
    chargedMicroUsd: job.record.chargedMicroUsd ?? 0,
    sounds: [],
    kept: [],
    ...more,
  });
  // Nothing to collect any more: unclear replies count as paid.
  function lost(job: Job, why: string, microUsd: number): SoundOutcome {
    charge(job, microUsd);
    const outcome = ended(job, { failure: `${why} ${paidText(job)}.` });
    drop(job);
    return outcome;
  }
  const clean = (job: Job, error: unknown) =>
    scrub(errorText(error), [job.record.ask.prompt.trim()]);

  const track = (job: Job) => (sent: boolean) => {
    save(job, { state: sent ? "sending" : "queued" });
    job.sent = sent;
  };

  // Returns an outcome only when the job ends here.
  async function send(job: Job): Promise<SoundOutcome | null> {
    const plan = planSound(job.record.ask);
    try {
      if (plan.service === "suno") {
        const taskId = await deps.kie.createTask(plan.request, job.stop.signal, track(job));
        save(job, { state: "submitted", taskId });
      } else {
        const name = "take-1.mp3";
        await deps.eleven.make(plan.request, {
          folder: job.folder,
          name,
          signal: job.stop.signal,
          onSent: track(job),
        });
        save(job, { state: "received", files: [{ name }] });
      }
      return null;
    } catch (error) {
      const billed = job.sent && (error as { billed?: unknown }).billed !== false;
      if (!billed) {
        const outcome = ended(job, {
          failure: `${clean(job, error)}. Nothing was charged. Service ${otherService(plan.service)} may make it instead.`,
        });
        drop(job);
        return outcome;
      }
      const name = serviceName[plan.service];
      return lost(
        job,
        `${clean(job, error)}. ${name} got the request, but the sound can't be collected. ${name} may have billed it, so`,
        plan.estimateMicroUsd,
      );
    }
  }

  // Asks kie.ai until the job is done. A dropped connection is only asked again, never sent again.
  async function collect(job: Job, estimate: number): Promise<TaskDone | SoundOutcome> {
    const until = now() + COLLECT_MS;
    const expired = now() - Date.parse(job.record.at) > EXPIRES_MS;
    let noLink = 0;
    for (;;) {
      try {
        return await deps.kie.poll(job.record.taskId!, {
          kind: "audio",
          maxWaitMs: until - now(),
        });
      } catch (error) {
        const code = error instanceof KieError ? error.code : null;
        if (code === "failed") {
          const credits = (error as KieError).creditsConsumed;
          const why = `Suno couldn't make it: ${clean(job, error)}. Service elevenlabs may make it instead.`;
          return lost(job, why, chargedMicroUsd(credits, true, estimate));
        }
        const problem = error instanceof KieError ? error.problem : undefined;
        // Before the expiry check: a rejected key says nothing about the sound.
        if (problem === "key_rejected")
          return resting(job, "kie.ai rejected the key; check the kie.ai key in Settings");
        if (expired && code === "bad_reply")
          return lost(job, "kie.ai no longer has this sound; it keeps files 14 days.", estimate);
        if (problem === "no_audio_link" && ++noLink >= NO_LINK_TRIES)
          return resting(job, "kie.ai says the sound is finished but gave no audio link");
        if (code === "no_key" || code === "timeout" || now() + RETRY_MS > until)
          return resting(job, clean(job, error));
        await sleep(RETRY_MS);
      }
    }
  }
  const resting = (job: Job, why: string) =>
    ended(job, {
      failure: `${why}. The sound is paid for and not lost: it is collected when make_sound is next called or the app starts.`,
    });

  async function download(job: Job, first: TaskDone): Promise<SoundOutcome | null> {
    let task = first;
    for (let attempt = 1; ; attempt++) {
      try {
        const files: JobRecord["files"] = [];
        for (const [at, url] of (task.urls ?? [task.url]).entries()) {
          const name = `take-${at + 1}.${resultExt("audio", url)}`;
          // A file is only ever moved into place whole.
          if (!existsSync(mediaPath(job, name)))
            await deps.kie.download(url, { projectFolder: job.folder, name, maxBytes: MAX_BYTES });
          files.push({ name });
        }
        save(job, { state: "received", files });
        return null;
      } catch (error) {
        if (attempt >= DOWNLOAD_TRIES) return resting(job, clean(job, error));
        await sleep(RETRY_MS);
        // The links may have changed since.
        task = await deps.kie.poll(job.record.taskId!, { kind: "audio" }).catch(() => task);
      }
    }
  }

  async function endLevel(job: Job, name: string): Promise<number | null> {
    const raw = join(job.folder, `${name}.f32`);
    try {
      const { ffmpeg } = await toolsFor(DEFAULT_BUILD, deps.toolsDir);
      const to = ["-map", "0:a:0", "-ac", "1", "-ar", String(END_RATE), "-f", "f32le", "-y", raw];
      await runFfmpeg(ffmpeg, ["-i", inputPath(mediaPath(job, name)), ...to], {
        label: "sound ending",
        log,
      });
      return endLevelDb(new Float32Array(await Bun.file(raw).arrayBuffer()), END_RATE);
    } catch (error) {
      log(`sound ending not read: ${errorText(error)}`);
      return null;
    } finally {
      rmSync(raw, { force: true });
    }
  }

  async function store(job: Job): Promise<SoundOutcome> {
    const { ask, files, at, chargedMicroUsd: paid } = job.record;
    const plan = planSound(ask);
    const outcome = ended(job);
    const left = files.filter((f) => !f.soundId);
    for (const file of left) {
      const take = files.indexOf(file) + 1;
      const path = mediaPath(job, file.name);
      try {
        const { sound } = await deps.library.add(path, {
          name: take > 1 ? `${ask.name.slice(0, 110)} take ${take}` : ask.name,
          kind: ask.kind,
          ...(ask.words ? { words: ask.words } : {}),
          origin: {
            from: "service",
            service: plan.service,
            model: plan.model,
            prompt: plan.request.prompt,
            date: localDate(at),
            priceMicroUsd: Math.round((paid ?? 0) / files.length),
            priceIs: plan.service === "suno" ? (job.record.priceIs ?? "billed") : "list price",
            terms: plan.terms,
          },
        });
        const found = { ...sound, endDb: await endLevel(job, file.name) };
        const notes = soundNotes({ ...ask, key: ask.key as KeyQuery | undefined }, found);
        outcome.sounds.push({ sound, notes });
        file.soundId = sound.id;
        save(job, { files });
      } catch (error) {
        outcome.kept.push({ path, reason: errorText(error) });
      }
    }
    if (outcome.kept.length) save(job, { libraryTries: job.record.libraryTries + 1 });
    else drop(job);
    return outcome;
  }

  async function work(job: Job): Promise<SoundOutcome> {
    const plan = planSound(job.record.ask);
    if (job.record.state === "queued") {
      const over = await send(job);
      if (over) return over;
    }
    if (job.record.state === "submitted") {
      const task = await collect(job, plan.estimateMicroUsd);
      if ("ask" in task) return task;
      const credits = task.creditsConsumed;
      charge(
        job,
        chargedMicroUsd(credits, true, plan.estimateMicroUsd),
        credits === null ? "list price" : undefined,
      );
      const over = await download(job, task);
      if (over) return over;
    }
    // ElevenLabs reports no price, so its list price is charged.
    charge(job, plan.estimateMicroUsd);
    return store(job);
  }

  function start(record: JobRecord, folder: string): Job {
    const job: Job = {
      record,
      folder,
      stop: new AbortController(),
      waiters: 0,
      sent: record.state !== "queued",
      done: undefined as never,
    };
    const started = performance.now();
    active.set(record.id, job);
    job.done = work(job)
      .catch((error: unknown) => resting(job, clean(job, error)))
      .then((outcome) => {
        active.delete(record.id);
        if (job.waiters === 0) untold.set(record.id, { projectId: record.projectId, outcome });
        log(
          `sound job ${record.id} ${outcome.failure ? "failed" : "done"} in ${elapsed(started)} ms, charged ${outcome.chargedMicroUsd} micro-USD, added ${outcome.sounds.length}, kept ${outcome.kept.length}`,
        );
        return outcome;
      });
    return job;
  }

  function pickUp(id: string): boolean {
    const folder = join(dir, id);
    const path = join(folder, "job.json");
    if (!existsSync(path)) return false;
    const record = recordSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    if (record.libraryTries >= LIBRARY_TRIES) return false;
    const finished = record.files.length > 0 && record.files.every((f) => f.soundId);
    if (ownedElsewhere(record)) {
      if (!finished) elsewhere.push(record);
      return false;
    }
    const job = { record, folder } as Job;
    // Never sent, or finished but for removing its folder.
    if (record.state === "queued" || finished) {
      drop(job);
      return false;
    }
    save(job, owner());
    // What was said about it last time is out of date now.
    untold.delete(id);
    const { estimateMicroUsd: estimate } = planSound(record.ask);
    if (record.chargedMicroUsd === null && !held.has(id))
      held.set(id, budget.hold(record.projectId, estimate));
    if (record.state === "sending") {
      // The app closed during the reply; a whole file means the sound arrived first.
      if (existsSync(mediaPath(job, "take-1.mp3")))
        save(job, { state: "received", files: [{ name: "take-1.mp3" }] });
      else {
        const name = serviceName[record.ask.service];
        const why = `The app closed while ${name} was answering, so the sound can't be collected. ${name} may have billed it, so`;
        untold.set(id, { projectId: record.projectId, outcome: lost(job, why, estimate) });
        return false;
      }
    }
    start(job.record, folder);
    return true;
  }

  function resume(): number {
    elsewhere = [];
    if (!existsSync(dir)) return 0;
    let found = 0;
    for (const id of readdirSync(dir)) {
      if (active.has(id)) continue;
      try {
        if (pickUp(id)) found++;
      } catch (error) {
        log(`sound job ${id} can't be picked up: ${errorText(error)}`);
      }
    }
    if (found) log(`sound jobs picked up: ${found}`);
    return found;
  }

  function begin(projectId: string, ask: SoundAsk): Job {
    const plan = planSound(ask);
    const what = ask.kind === "music" ? "music" : "sound";
    const free = budget.reserve(projectId, what, plan.estimateMicroUsd, exactUsd);
    const id = crypto.randomUUID();
    const folder = join(dir, id);
    const job = { folder } as Job;
    try {
      mkdirSync(join(folder, "media"), { recursive: true });
      save(job, {
        v: 1,
        id,
        projectId,
        ask,
        state: "queued",
        chargedMicroUsd: null,
        files: [],
        libraryTries: 0,
        ...owner(),
        at: new Date(now()).toISOString(),
      });
    } catch (error) {
      free();
      throw error;
    }
    held.set(id, free);
    return start(job.record, folder);
  }

  async function wait(job: Job, signal?: AbortSignal): Promise<SoundOutcome> {
    job.waiters++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped!: () => void;
    const left = new Promise<"late" | "cancelled">((resolve) => {
      timer = setTimeout(() => resolve("late"), deps.waitMs ?? SOUND_WAIT_MS);
      stopped = () => resolve("cancelled");
      if (signal?.aborted) stopped();
      else signal?.addEventListener("abort", stopped, { once: true });
    });
    const first = await Promise.race([job.done, left]);
    clearTimeout(timer);
    signal?.removeEventListener("abort", stopped);
    if (typeof first !== "string") return first;
    job.waiters--;
    if (first === "cancelled" && job.waiters === 0 && !job.sent) {
      job.stop.abort();
      await job.done;
      untold.delete(job.record.id);
      throw new Error("Cancelled before anything was sent. Nothing was charged.");
    }
    throw new Error(
      `${first === "cancelled" ? "Cancelled, but the sound was already ordered" : "The sound is still being made"}. It goes into the library when it is ready; make_sound with the same input picks it up without paying again.`,
    );
  }

  return {
    resume,
    async make(projectId, ask, signal) {
      planSound(ask);
      signal?.throwIfAborted();
      resume();
      const wanted = sameSound(projectId, ask);
      const is = (job: { ask: SoundAsk }, project: string) =>
        sameSound(project, job.ask) === wanted;
      const told: SoundOutcome[] = [];
      let match: SoundOutcome | undefined;
      for (const [id, { projectId: project, outcome }] of untold) {
        if (project !== projectId) continue;
        untold.delete(id);
        if (!match && is(outcome, project)) match = outcome;
        else told.push(outcome);
      }
      if (match) return { outcome: match, earlier: told };
      try {
        const going = [...active.values()].find((j) => is(j.record, j.record.projectId));
        if (!going && elsewhere.some((record) => is(record, record.projectId)))
          throw new Error(
            "This sound is already being made by another open ummea window. It goes into the library when it is ready; nothing new was ordered.",
          );
        const outcome = await wait(going ?? begin(projectId, ask), signal);
        return { outcome, earlier: told };
      } catch (error) {
        // Not told after all: keep them for the next call.
        for (const outcome of told) untold.set(crypto.randomUUID(), { projectId, outcome });
        throw error;
      }
    },
    idle: async () => {
      while (active.size) await Promise.all([...active.values()].map((job) => job.done));
    },
    close: () => {
      lock?.close();
      lock = undefined;
    },
  };
}
