// Reading kie.ai replies: task records, failures and result file types.
import { KieError, type KieKind, type KieStatusProblem } from "./kie-models";

// Provider replies are untyped JSON.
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

const badReply = (what: string, problem?: KieStatusProblem) =>
  new KieError("bad_reply", `kie.ai ${what}`, true, null, problem);

export const keyRejected = (status: unknown) => status === 401 || status === 403;

function reportedCredits(data: Json): number | null {
  const credits = data?.creditsConsumed;
  return typeof credits === "number" && Number.isFinite(credits) && credits >= 0 ? credits : null;
}

function resultUrl(data: Json): string {
  const url = parse(typeof data.resultJson === "string" ? data.resultJson : "")?.resultUrls?.[0];
  if (typeof url !== "string" || url.length === 0) throw badReply("returned no result URL");
  return url;
}

// Suno wraps its takes as data[].audio_url beside picture and streaming links.
function audioUrls(data: Json): string[] {
  const takes = parse(typeof data.resultJson === "string" ? data.resultJson : "")?.data;
  const urls = (Array.isArray(takes) ? takes : [])
    .map((take) => take?.audio_url)
    .filter((url): url is string => typeof url === "string" && url.length > 0);
  if (urls.length === 0) throw badReply("returned no audio link", "no_audio_link");
  return urls;
}

function taskFailure(data: Json, apiKey: string): KieError {
  const code = data.failCode;
  const failCode =
    typeof code === "string" || typeof code === "number" ? String(code).slice(0, 20) : "?";
  const why = typeof data.failMsg === "string" ? data.failMsg.slice(0, 160).trim() : "";
  const message = scrub(`kie.ai task failed (code ${failCode})${why ? `: ${why}` : ""}`, [apiKey]);
  return new KieError("failed", message, true, reportedCredits(data));
}

// urls: every take of an audio task; url is the first.
export type TaskDone = { url: string; urls?: string[]; creditsConsumed: number | null };
const stillRunning = () => null;
// A Map, so a state like "toString" can't match an Object prototype key.
const TASK_STATES = new Map<
  unknown,
  (data: Json, apiKey: string, kind: KieKind) => TaskDone | null
>([
  [
    "success",
    (data, _apiKey, kind) => {
      const creditsConsumed = reportedCredits(data);
      if (kind !== "audio") return { url: resultUrl(data), creditsConsumed };
      const urls = audioUrls(data);
      return { url: urls[0]!, urls, creditsConsumed };
    },
  ],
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
export function readTaskRecord(
  text: string,
  apiKey: string,
  kind: KieKind = "image",
): TaskDone | null {
  const record = parse(text);
  if (record?.code !== 200)
    throw badReply(
      "refused to report the task",
      keyRejected(record?.code) ? "key_rejected" : undefined,
    );
  const handle = TASK_STATES.get(record.data?.state);
  if (!handle) throw badReply("reported an unknown task state");
  return handle(record.data, apiKey, kind);
}

export function resultExt(kind: KieKind, url: string): string {
  if (kind === "video") return "mp4";
  let ext = "";
  try {
    ext = new URL(url).pathname.split(".").pop()?.toLowerCase() ?? "";
  } catch {}
  if (kind === "audio") return ["mp3", "wav", "m4a"].includes(ext) ? ext : "mp3";
  return ["png", "jpg", "jpeg", "webp"].includes(ext) ? ext : "png";
}
