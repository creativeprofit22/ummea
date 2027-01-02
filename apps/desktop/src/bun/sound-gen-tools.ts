// The agent's tool for making a sound: paid, inside the budget, kept in the sound library.
// Text follows uimaxxxing methodology/11-microcopy.md "Agent-facing text".
import { defineTool, type AgentTool } from "@ummea/agent";
import { LIBRARY_KINDS, parseKey } from "@ummea/core";
import { z } from "zod";
import { failed, guarded } from "./agent-tools";
import { soundLine } from "./library-tools";
import { exactUsd } from "./paid-budget";
import { SOUND_WAIT_MS, type SoundOutcome } from "./sound-maker";
import { SOUND_SERVICES, defaultService } from "./sound-request";
import type { VideoToolsContext } from "./video-shared";

// Past the maker's own wait, so its clearer message wins.
const TIMEOUT_MS = SOUND_WAIT_MS + 5 * 60_000;

const outcomeLines = (o: SoundOutcome) => [
  ...(o.failure ? [o.failure] : []),
  ...o.sounds.flatMap(({ sound, notes }) => [
    soundLine(sound),
    ...notes.map((note) => `  Note: ${note}`),
  ]),
  ...o.kept.map(
    ({ path, reason }) =>
      `Paid for, but the library can't take it (${reason}). The file is at ${path}.`,
  ),
];

export function createSoundGenTools(ctx: VideoToolsContext): AgentTool[] {
  const makeSound = defineTool({
    name: "make_sound",
    description:
      "Make a sound effect or music (paid, inside the budget) into the sound library; returns ids for fetch_sounds and notes on key, tempo, length and ending. Use when find_sounds has nothing that fits. Can take minutes.",
    parameters: z.object({
      prompt: z
        .string()
        .min(1)
        .max(1000)
        .describe(
          "one sound; say dry, single, no music as needed. Suno effects: 480 characters at most",
        ),
      name: z.string().min(1).max(100),
      words: z.array(z.string().min(1).max(48)).max(32).optional().describe("more search words"),
      kind: z.enum(LIBRARY_KINDS),
      seconds: z.number().min(0.5).max(600),
      key: z.string().max(20).optional().describe("D minor, F#"),
      bpm: z.number().min(20).max(300).optional(),
      vocals: z.boolean().optional().describe("music only"),
      service: z
        .enum(SOUND_SERVICES)
        .optional()
        .describe("unset: suno for whoosh and music, two takes; elevenlabs for the rest"),
    }),
    effect: "read",
    // Cost 0 here: the sound maker checks the budget and charges once itself.
    tier: "budget",
    costMicroUsd: () => 0,
    timeoutMs: TIMEOUT_MS,
    execute: ({ key, service, ...asked }, { signal }) =>
      guarded(async () => {
        if (!ctx.sounds) return failed("Making sounds isn't set up in this run.");
        const wanted = key === undefined ? undefined : parseKey(key);
        if (wanted === null) return failed(`key "${key}" isn't a key. Pass it like D minor or F#.`);
        const { outcome, earlier } = await ctx.sounds.make(
          ctx.projectId,
          {
            ...asked,
            service: service ?? defaultService(asked.kind, asked.vocals),
            ...(wanted ? { key: wanted } : {}),
          },
          signal,
        );
        const before = earlier.flatMap((o) => [
          `Asked for earlier (${o.ask.name}), charged ${exactUsd(o.chargedMicroUsd)}:`,
          ...outcomeLines(o),
        ]);
        const made = outcome.sounds.length;
        const head = made
          ? [
              `Made ${made} ${made === 1 ? "sound" : "sounds"} with ${outcome.ask.service}, charged ${exactUsd(outcome.chargedMicroUsd)}. Now in the library.`,
            ]
          : [];
        const text = [...head, ...outcomeLines(outcome), ...before].join("\n");
        return made ? text : failed(text);
      }),
  });
  return [makeSound];
}
