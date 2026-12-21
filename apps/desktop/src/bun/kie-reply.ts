// Reading kie.ai replies: task records, failures and result file types.
import { KieError, type KieKind } from "./kie-models";

// oxlint-disable-next-line typescript/no-explicit-any -- provider replies are untyped JSON
type Json = any;
export const parse = (text: string): Json => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export function scrub(text: string, hidden: (string | null | undefined)[]): string {
  let safe = text.replace(/\b(?:https?|oss):\/\/\S+/gi, "[url]");
  for (const value of hidden)
    if (value && value.length >= 4) safe = safe.split(value).join("[hidden]");
  return safe;
}

const badReply = (what: string) => new KieError("bad_reply", `kie.ai ${what}`, true);

function reportedCredits(data: Json): number | null {
  const credits = data?.creditsConsumed;
  return typeof credits === "number" && Number.isFinite(credits) && credits >= 0 ? credits : null;
}

function resultUrl(data: Json): string {
  const url = parse(typeof data.resultJson === "string" ? data.resultJson : "")?.resultUrls?.[0];
  if (typeof url !== "string" || url.length === 0) throw badReply("returned no result URL");
  return url;
}

function taskFailure(data: Json, apiKey: string): KieError {
  const code = data.failCode;
  const failCode =
    typeof code === "string" || typeof code === "number" ? String(code).slice(0, 20) : "?";
  const why = typeof data.failMsg === "string" ? data.failMsg.slice(0, 160).trim() : "";
  const message = scrub(`kie.ai task failed (code ${failCode})${why ? `: ${why}` : ""}`, [apiKey]);
  return new KieError("failed", message, true, reportedCredits(data));
}

export type TaskDone = { url: string; creditsConsumed: number | null };
const stillRunning = () => null;
// A Map, so a state like "toString" can't match an Object prototype key.
const TASK_STATES = new Map<unknown, (data: Json, apiKey: string) => TaskDone | null>([
  ["success", (data) => ({ url: resultUrl(data), creditsConsumed: reportedCredits(data) })],
  [
    "fail",
    (data, apiKey) => {
      throw taskFailure(data, apiKey);
    },
  ],
  ["waiting", stillRunning],
  ["queuing", stillRunning],
  ["generating", stillRunning],
]);

/** One recordInfo reply: the result when done, null while running; throws on failure. */
export function readTaskRecord(text: string, apiKey: string): TaskDone | null {
  const record = parse(text);
  if (record?.code !== 200) throw badReply("refused to report the task");
  const handle = TASK_STATES.get(record.data?.state);
  if (!handle) throw badReply("reported an unknown task state");
  return handle(record.data, apiKey);
}

export function resultExt(kind: KieKind, url: string): string {
  if (kind === "video") return "mp4";
  let ext = "";
  try {
    ext = new URL(url).pathname.split(".").pop()?.toLowerCase() ?? "";
  } catch {}
  return ["png", "jpg", "jpeg", "webp"].includes(ext) ? ext : "png";
}
