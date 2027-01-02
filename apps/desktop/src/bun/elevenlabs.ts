// ElevenLabs sound effects and music. The sound comes back once, in the reply, and can't be fetched
// again, so nothing here is ever resent after an unclear answer.
import { NetError, type ProviderNet } from "./provider-net";
import { parse, scrub } from "./kie-reply";
import { ELEVENLABS_KEY, type Secrets } from "./secrets";

// List prices from elevenlabs.io/pricing/api, checked 2027-01-01.
const EFFECT_MICRO_USD_PER_MINUTE = 120_000;
const MUSIC_MICRO_USD_PER_MINUTE = 150_000;
const HOST = "https://api.elevenlabs.io";
// A ten-minute song takes minutes to make, all inside one reply.
const TIMEOUT_MS = 15 * 60_000;
const MAX_BYTES = 128 * 1024 * 1024;

export const ELEVEN_EFFECTS = "eleven_text_to_sound_v3";
export const ELEVEN_MUSIC = "music_v2_5";
export const ELEVEN_SECONDS = { effects: [0.5, 30], music: [3, 600] } as const;

export type ElevenRequest = { music: boolean; prompt: string; seconds: number; vocals?: boolean };
export type ElevenErrorCode = "no_key" | "refused" | "cancelled" | "network";

// Messages never carry the key, the prompt or a URL.
export class ElevenError extends Error {
  constructor(
    readonly code: ElevenErrorCode,
    message: string,
    /** True when it may have been billed: it was sent and not clearly refused. */
    readonly billed: boolean,
  ) {
    super(message);
    this.name = "ElevenError";
  }
}

export const elevenMicroUsd = ({ music, seconds }: ElevenRequest) =>
  Math.ceil((seconds / 60) * (music ? MUSIC_MICRO_USD_PER_MINUTE : EFFECT_MICRO_USD_PER_MINUTE));

export const elevenCall = ({ music, prompt, seconds, vocals }: ElevenRequest) =>
  music
    ? {
        path: "/v1/music?output_format=mp3_44100_128",
        json: {
          prompt,
          music_length_ms: Math.round(seconds * 1000),
          model_id: ELEVEN_MUSIC,
          force_instrumental: !vocals,
        },
      }
    : {
        path: "/v1/sound-generation?output_format=mp3_44100_128",
        json: { text: prompt, duration_seconds: seconds, model_id: ELEVEN_EFFECTS, loop: false },
      };

// The reason in an error reply, in plain words: ElevenLabs uses 400 and 401 for several of them.
function refusal(status: number, body: string): string {
  const detail = parse(body)?.detail;
  const code = `${detail?.status ?? ""} ${detail?.code ?? ""}`;
  const said = typeof detail?.message === "string" ? `: ${detail.message.slice(0, 200)}` : "";
  if (/invalid_api_key/.test(code)) return "ElevenLabs rejected the key; check it in Settings";
  if (/missing_permissions/.test(code))
    return "The ElevenLabs key isn't allowed to make this; give it sound effects and music access";
  if (/quota|credit/.test(code) || (status === 402 && !/plan/.test(code)))
    return "Not enough ElevenLabs credit";
  if (/plan|subscription/.test(code) || status === 402)
    return "ElevenLabs needs a paid plan for this";
  if (/prompt|policy|moderation|terms|copyright/.test(code))
    return `ElevenLabs refused the prompt${said}`;
  if (status === 429) return "ElevenLabs is rate limiting; try again shortly";
  return `ElevenLabs refused the request (status ${status})${said}`;
}

export function createElevenLabs(deps: { net: ProviderNet; secrets: Secrets }) {
  return {
    /** Writes `<folder>/media/<name>`; onSent is false again while a busy reply waits to retry. */
    async make(
      req: ElevenRequest,
      opts: {
        folder: string;
        name: string;
        signal?: AbortSignal;
        onSent?: (sent: boolean) => void;
      },
    ): Promise<{ path: string; bytes: number }> {
      const key = await deps.secrets.get(ELEVENLABS_KEY);
      if (!key)
        throw new ElevenError("no_key", "No ElevenLabs key saved; add it in Settings", false);
      const { path, json } = elevenCall(req);
      let sent = false;
      try {
        return await deps.net.download("elevenlabs", HOST + path, {
          method: "POST",
          json,
          credential: { header: "xi-api-key", value: key },
          projectFolder: opts.folder,
          name: opts.name,
          timeoutMs: TIMEOUT_MS,
          maxBytes: MAX_BYTES,
          errorDetail: true,
          onSent: (now) => {
            opts.onSent?.(now);
            sent = now;
          },
          ...(opts.signal ? { signal: opts.signal } : {}),
        });
      } catch (error) {
        const net = error instanceof NetError ? error : new NetError("network", "network error");
        if (net.status && net.status >= 400 && net.status < 500)
          throw new ElevenError(
            "refused",
            scrub(refusal(net.status, net.detail ?? ""), [key, req.prompt]),
            false,
          );
        if (net.code === "cancelled") throw new ElevenError("cancelled", "cancelled", sent);
        throw new ElevenError("network", `ElevenLabs call failed: ${net.message}`, sent);
      }
    },
  };
}
export type ElevenLabs = ReturnType<typeof createElevenLabs>;
