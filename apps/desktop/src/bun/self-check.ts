// The agent's one look at its own finished video (docs/research/agent.md "Self-check in the app"):
// it carries on the build's conversation with full-size frames, may fix clear faults, and the
// finished build comes back if anything goes wrong. One pass: no scores and no second round.
import {
  errorText,
  VIDEO_AGENT_PROMPT,
  type AgentTool,
  type Policy,
  type PromptBlock,
  type RunResult,
  type ToolImage,
} from "@ummea/agent";
import {
  resolveSequence,
  sequenceEndFrame,
  timelineNotes,
  type Project,
  type Sequence,
} from "@ummea/core";
import type { CheckEdits, CheckStop } from "../shared/rpc-schema";
import type { AgentRequest } from "./agent-transport";
import type { Log } from "./ffmpeg";
import type { Journal } from "./journal";

const MAX_FRAMES = 16;
const MAX_FROM_NOTES = 4;
const MAX_AROUND_CHANGES = 8;
// Starts and ends this close together are one scene change.
const SAME_CHANGE_FRAMES = 4;
const BESIDE_CHANGE_FRAMES = 2;

const CHECK_LIMITS = { maxTurns: 15, maxCostMicroUsd: 2_500_000, maxMs: 10 * 60_000 };

const CHECK_TOOLS: readonly string[] = [
  "read_project",
  "read_craft_doc",
  "view_frames",
  "render_draft",
  "measure",
  "compare_reference",
  "edit_timeline",
  "place_icon",
  "trace_shape",
  "undo",
];

// Frames where visible items start or end, busiest first.
function sceneChanges(sequence: Sequence, end: number) {
  const edges = sequence.tracks
    .filter((track) => track.kind !== "audio" && !track.hidden)
    .flatMap((track) => track.items.flatMap((i) => [i.range.in.value, i.range.out.value]))
    .filter((frame) => frame > 0 && frame < end)
    .sort((a, b) => a - b);
  const changes: { first: number; last: number; edges: number }[] = [];
  for (const frame of edges) {
    const open = changes.at(-1);
    if (open && frame - open.first <= SAME_CHANGE_FRAMES) {
      open.last = frame;
      open.edges++;
    } else changes.push({ first: frame, last: frame, edges: 1 });
  }
  return changes.sort((a, b) => b.edges - a.edges || a.first - b.first);
}

// The middle of every frame range timelineNotes names, longest range first.
function notedFrames(notes: readonly string[]): number[] {
  return notes
    .flatMap((note) => note.match(/^(?:Frames|Also at frames) ([\d, -]+)/)?.[1]?.split(",") ?? [])
    .flatMap((range) => {
      const [from, to = from] = range.trim().split("-").map(Number);
      return from === undefined || to === undefined || !range.trim() ? [] : [{ from, to }];
    })
    .sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from)
    .map(({ from, to }) => Math.floor((from + to) / 2));
}

// The frames the check starts from: both ends, what the notes name, moments beside scene changes
// (short faults hide there), then the widest gaps.
export function pickFrames(
  sequence: Sequence,
  notes: readonly string[],
  max: number = MAX_FRAMES,
): number[] {
  const end = sequenceEndFrame(sequence);
  const total = Math.min(max, end);
  if (total === 0) return [];
  const picked = new Set([0, end - 1]);
  const take = (frames: readonly number[], limit: number) => {
    let taken = 0;
    for (const frame of frames) {
      if (taken >= limit || picked.size >= total) return;
      if (frame < 0 || frame >= end || picked.has(frame)) continue;
      picked.add(frame);
      taken++;
    }
  };
  take(notedFrames(notes), MAX_FROM_NOTES);
  const changes = sceneChanges(sequence, end);
  take(
    [
      ...changes.map((change) => change.last + BESIDE_CHANGE_FRAMES),
      ...changes.map((change) => change.first - BESIDE_CHANGE_FRAMES),
    ],
    MAX_AROUND_CHANGES,
  );
  while (picked.size < total) {
    const sorted = [...picked].sort((a, b) => a - b);
    let at = 0;
    for (let i = 1; i < sorted.length - 1; i++)
      if (sorted[i + 1]! - sorted[i]! > sorted[at + 1]! - sorted[at]!) at = i;
    picked.add(Math.floor((sorted[at]! + sorted[at + 1]!) / 2));
  }
  return [...picked].sort((a, b) => a - b);
}

// Wording follows uimaxxxing methodology/11-microcopy.md "Agent-facing text".
const INSTRUCTIONS = `Before this video goes to the user, check it once and fix what is clearly broken.

Below are render_draft's result, with its notes from code and its sheet, then single frames at full size, as the export draws them. Look closely at each one. view_frames now returns full-size pictures too, up to 20. Both include motion blur; the draft and its sheet don't. render_draft with blur: true shows the same blur on a short range, smaller.

Look for:
- a curve or outline that should be smooth but shows corners
- a gap or overlap between parts, or a part sticking out of the shape it belongs to
- a stray, cut-off or missing part, or a blank frame
- a sudden jump in place, size or tone, or motion that stalls or stops dead
- separate stacked copies in a fast move, instead of one smooth smear: raise the project style's motion.blurSamples (up to 64); don't turn blur off
- text that is wrong or hard to read
- a line of the brief that was not followed

If you can point to a clear fault and its frames, fix it. "It may be meant" is no reason to leave it, unless the brief asked for it. Leave matters of taste (look, timing, layout that works) as they are and report them. Notes are advice: each may be wrong.

This is one pass: at most ${CHECK_LIMITS.maxTurns} turns and ${CHECK_LIMITS.maxMs / 60_000} minutes. Only these tools work now: ${CHECK_TOOLS.join(", ")}. After a fix, look at it with view_frames before you stop. If nothing is clearly broken, change nothing.

End with a short list: what you fixed (with frames), what you saw and left (with frames), and what you could not check.`;

// Refuses tools outside the check's list. The list the model sees stays the build's, so the
// cached start of the conversation still counts.
function checkPolicy(policy: Policy): Policy {
  return {
    decide: async (tool, input, signal) =>
      CHECK_TOOLS.includes(tool)
        ? policy.decide(tool, input, signal)
        : {
            behavior: "deny",
            message: `${tool} is off in this check. Use: ${CHECK_TOOLS.join(", ")}.`,
          },
  };
}

export interface SelfCheckOptions {
  readonly journal: Journal;
  readonly projectId: string;
  // The saved conversation to carry on.
  readonly sessionId: string;
  // Tags the check's edits, so they can be undone apart from the build's.
  readonly checkRunId: string;
  // Built for `checkRunId`, with fullSizeFrames on.
  readonly tools: readonly AgentTool[];
  readonly policy: Policy;
  readonly run: (request: AgentRequest) => Promise<RunResult>;
  readonly picture: (project: Project, frame: number, signal: AbortSignal) => Promise<ToolImage>;
  readonly signal: AbortSignal;
  readonly log: Log;
  readonly watch?: Pick<AgentRequest, "onText" | "onTool" | "onTurn">;
  // Test seam.
  readonly maxMs?: number;
}

export interface SelfCheckResult {
  readonly stop: CheckStop;
  readonly text: string;
  readonly error: string | null;
  readonly edits: CheckEdits;
  readonly turns: number;
  readonly costMicroUsd: number;
  readonly durationMs: number;
}

async function renderDraft(tools: readonly AgentTool[], signal: AbortSignal) {
  const tool = tools.find((t) => t.name === "render_draft");
  if (!tool) throw new Error("render_draft is missing");
  const out = (await tool.execute({}, { signal })) as {
    content: string;
    isError?: boolean;
    images?: readonly ToolImage[];
  };
  if (out.isError) throw new Error(`The draft doesn't render: ${out.content}`);
  return out;
}

async function firstMessage(options: SelfCheckOptions, signal: AbortSignal) {
  const draft = await renderDraft(options.tools, signal);
  const { project } = options.journal.load(options.projectId);
  const sequence = resolveSequence(project);
  const frames = pickFrames(sequence, timelineNotes(sequence));
  const image = (picture: ToolImage): PromptBlock => ({ type: "image", image: picture });
  const blocks: PromptBlock[] = [
    { type: "text", text: INSTRUCTIONS },
    { type: "text", text: draft.content },
    ...(draft.images ?? []).map(image),
  ];
  for (const frame of frames)
    blocks.push(
      { type: "text", text: `Frame ${frame}, full size:` },
      image(await options.picture(project, frame, signal)),
    );
  options.log(`agent check ${options.checkRunId} looks at frames ${frames.join(", ")}`);
  return blocks;
}

const activeEdits = ({ journal, projectId }: SelfCheckOptions) =>
  journal.history(projectId).filter((entry) => !entry.undone);

// Puts the finished build back, unless the user edited since `before`. Synchronous from the look
// to the restore, so no edit can land between them.
function restoreBuild(options: SelfCheckOptions, before: string): CheckEdits {
  const { journal, projectId, checkRunId } = options;
  const active = activeEdits(options);
  if (!active.some((entry) => entry.runId === checkRunId)) return "none";
  if (othersOf(active, checkRunId) !== before) return "left";
  journal.restoreBeforeRun(projectId, checkRunId, journal.load(projectId).revision);
  return "undone";
}

const othersOf = (active: ReturnType<typeof activeEdits>, checkRunId: string) =>
  active
    .filter((entry) => entry.runId !== checkRunId)
    .map((entry) => entry.seq)
    .join();

interface Ending {
  readonly stop: CheckStop;
  readonly error: string | null;
}

// Carries on the conversation, then makes sure the draft still renders. Never throws; `result`
// is there whenever the agent ran, even if that last draft failed.
async function converse(
  options: SelfCheckOptions,
  signal: AbortSignal,
): Promise<Ending & { readonly result?: RunResult }> {
  let result: RunResult | undefined;
  try {
    const prompt = await firstMessage(options, signal);
    result = await options.run({
      system: VIDEO_AGENT_PROMPT,
      prompt,
      tools: options.tools,
      policy: checkPolicy(options.policy),
      session: { id: options.sessionId, resume: true },
      maxTurns: CHECK_LIMITS.maxTurns,
      maxCostMicroUsd: CHECK_LIMITS.maxCostMicroUsd,
      signal,
      ...options.watch,
    });
    if (!result.ok) return { result, stop: result.stop, error: result.error };
    await renderDraft(options.tools, signal);
    return { result, stop: result.stop, error: null };
  } catch (thrown) {
    return { ...(result && { result }), stop: "error", error: errorText(thrown) };
  }
}

// Both signals abort the same work, so they tell a cancel from a timeout, whatever that work
// reported.
function endingOf(
  { stop, error }: Ending,
  cancel: AbortSignal,
  late: AbortSignal,
  maxMs: number,
): Ending {
  if (stop === "done") return { stop, error };
  if (cancel.aborted) return { stop: "aborted", error: "Check cancelled." };
  if (late.aborted)
    return {
      stop: "max_time",
      error: `The check ran out of time (${maxMs / 60_000} minutes).`,
    };
  return { stop, error };
}

// Keeps the edits of a check that finished; any other ending puts the build back.
function settleEdits(options: SelfCheckOptions, stop: CheckStop, before: string): CheckEdits {
  if (stop !== "done") return restoreBuild(options, before);
  const edited = activeEdits(options).some((entry) => entry.runId === options.checkRunId);
  return edited ? "kept" : "none";
}

// Never throws: whatever happens here, the finished build's own result stands.
export async function runSelfCheck(options: SelfCheckOptions): Promise<SelfCheckResult> {
  const { checkRunId, log } = options;
  const maxMs = options.maxMs ?? CHECK_LIMITS.maxMs;
  const started = performance.now();
  const late = AbortSignal.timeout(maxMs);
  const signal = AbortSignal.any([options.signal, late]);
  const before = othersOf(activeEdits(options), checkRunId);
  const { result, ...ended } = await converse(options, signal);
  const { stop, error: endError } = endingOf(ended, options.signal, late, maxMs);
  let error = endError;
  let edits: CheckEdits = "left";
  try {
    edits = settleEdits(options, stop, before);
  } catch (thrown) {
    error = `${error ?? ""} The check's edits could not be undone: ${errorText(thrown)}`.trim();
  }
  const durationMs = Math.round(performance.now() - started);
  log(
    `agent check ${checkRunId} ${stop} in ${durationMs} ms, edits ${edits}${error ? `: ${error}` : ""}`,
  );
  return {
    stop,
    text: result?.text ?? "",
    error,
    edits,
    turns: result?.turns ?? 0,
    costMicroUsd: result?.costMicroUsd ?? 0,
    durationMs,
  };
}
