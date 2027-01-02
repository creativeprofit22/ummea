// What a made sound is sent as: which service, its wording and settings, price and terms. Pure.
import { LIBRARY_KINDS, type LibraryKind } from "@ummea/core";
import { z } from "zod";
import {
  ELEVEN_EFFECTS,
  ELEVEN_MUSIC,
  ELEVEN_SECONDS,
  elevenMicroUsd,
  type ElevenRequest,
} from "./elevenlabs";
import { KIE_MODELS, estimateMicroUsd, type KieRequest } from "./kie-models";
import { SUNO_VERSION, checkRequest, modelFor } from "./kie-request";

export const SOUND_SERVICES = ["suno", "elevenlabs"] as const;
export type SoundService = (typeof SOUND_SERVICES)[number];

export const soundAskSchema = z.object({
  prompt: z.string(),
  name: z.string(),
  words: z.array(z.string()).optional(),
  kind: z.enum(LIBRARY_KINDS),
  seconds: z.number().positive(),
  key: z.object({ tonic: z.string(), mode: z.enum(["major", "minor"]).nullable() }).optional(),
  bpm: z.number().optional(),
  vocals: z.boolean().optional(),
  service: z.enum(SOUND_SERVICES),
});
export type SoundAsk = z.infer<typeof soundAskSchema>;

// Chosen by ear in SOUND-1 (docs/research/audio.md). Suno can't sing without written lyrics.
export const defaultService = (kind: LibraryKind, vocals = false): SoundService =>
  kind === "whoosh" || (kind === "music" && !vocals) ? "suno" : "elevenlabs";

export const otherService = (service: SoundService): SoundService =>
  service === "suno" ? "elevenlabs" : "suno";

export type SoundPlan = {
  model: string;
  estimateMicroUsd: number;
  terms: string;
} & ({ service: "suno"; request: KieRequest } | { service: "elevenlabs"; request: ElevenRequest });

const SUNO_TERMS =
  "Made with Suno through kie.ai, labelled for commercial use there; kie.ai's terms do not say who owns the output. Suno's own terms (2026-09-03) allow commercial use only for output 'downloaded by you through an approved channel', within a Suno Pro or Premier plan's download allowance, and do not mention kie.ai.";
const ELEVEN_TERMS = {
  music:
    "ElevenLabs music terms 2026-10-09: commercial use on a paid plan, except film, TV, radio and studio games. Not to be offered to others as a library. The Starter plan is 'individual use only', with 30 download minutes a month.",
  effect:
    "ElevenLabs effects terms 2026-12-18: commercial use where the plan permits it, combined with other material. Not to be offered as separate files or a library.",
};

const spoken = (ask: SoundAsk) => {
  const key = ask.key && [ask.key.tonic.replace("#", " sharp"), ask.key.mode].filter(Boolean);
  return [key && `in ${key.join(" ")}`, ask.bpm && `${ask.bpm} BPM`].filter(Boolean);
};

const NUMBER_WORDS = "one two three four five six seven eight nine ten".split(" ");
const DURATION = new RegExp(
  `(?<![\\w.,-])(\\d*\\.?\\d+|(?:${NUMBER_WORDS.join("|")})(?=[\\s-]))[\\s-]*(?:seconds?|secs?|s)\\b`,
  "gi",
);
const saysLength = (text: string, seconds: number) =>
  [...text.matchAll(DURATION)].some(([, n = ""]) => {
    const word = NUMBER_WORDS.indexOf(n.toLowerCase());
    return (word < 0 ? Number(n) : word + 1) === seconds;
  });

// Throws a plain message when the service can't make it; nothing has been sent.
export function planSound(ask: SoundAsk): SoundPlan {
  const music = ask.kind === "music";
  const { service, seconds } = ask;
  if (ask.vocals && !music) throw new Error("vocals is for kind music only.");
  const text = ask.prompt.trim();
  if (!text) throw new Error("The prompt is empty.");
  if (service === "elevenlabs") {
    const [min, max] = ELEVEN_SECONDS[music ? "music" : "effects"];
    if (seconds < min || seconds > max)
      throw new Error(
        `ElevenLabs makes ${music ? "music" : "effects"} of ${min} to ${max} s. Change seconds${music ? "" : "; for a longer place, loop it on the timeline"}.`,
      );
    const request = {
      music,
      prompt: [text, ...spoken(ask)].join(", "),
      seconds,
      vocals: ask.vocals ?? false,
    };
    return {
      service,
      request,
      model: music ? ELEVEN_MUSIC : ELEVEN_EFFECTS,
      estimateMicroUsd: elevenMicroUsd(request),
      terms: ELEVEN_TERMS[music ? "music" : "effect"],
    };
  }
  if (ask.vocals)
    throw new Error("Suno needs written lyrics for vocals. Use service elevenlabs, or no vocals.");
  const request: KieRequest = music
    ? {
        kind: "audio",
        draft: false,
        music,
        prompt: [text, ...spoken(ask)].join(", "),
        title: ask.name,
        seconds: Math.round(seconds),
      }
    : {
        kind: "audio",
        draft: false,
        // Suno effects have no length setting, so the length goes in the words unless already there.
        prompt: saysLength(text, seconds) ? text : `${text}, about ${seconds} seconds`,
        ...(ask.key ? { soundKey: ask.key.tonic + (ask.key.mode === "minor" ? "m" : "") } : {}),
        ...(ask.bpm ? { bpm: Math.round(ask.bpm) } : {}),
      };
  const model = modelFor(request);
  const limits = KIE_MODELS[model].seconds;
  if (limits && (seconds < limits[0] || seconds > limits[1]))
    throw new Error(
      `Suno makes music of ${limits[0]} to ${limits[1]} s. Change seconds, or use service elevenlabs (3 to 600 s).`,
    );
  const { maxPrompt } = KIE_MODELS[model];
  const added = request.prompt.length - text.length;
  if (request.prompt.length > maxPrompt)
    throw new Error(
      `Suno takes ${maxPrompt} characters at most for ${music ? "music" : "an effect"}${added ? `, and the ${music ? "key or tempo" : "length"} words added to the prompt use ${added} of them` : ""}. This prompt is ${text.length}; shorten it to ${maxPrompt - added}.`,
    );
  checkRequest(model, request);
  return {
    service,
    request,
    model: `${model} ${SUNO_VERSION}`,
    estimateMicroUsd: estimateMicroUsd(model),
    terms: SUNO_TERMS,
  };
}
