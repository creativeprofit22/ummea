import { describe, expect, it } from "bun:test";

import { VIDEO_AGENT_PROMPT, VIDEO_AGENT_PROMPT_CHARS } from "./prompt";

const section = (name: string) => {
  const start = VIDEO_AGENT_PROMPT.indexOf(`## ${name}\n`);
  if (start < 0) return "";
  const next = VIDEO_AGENT_PROMPT.indexOf("\n## ", start + 1);
  return VIDEO_AGENT_PROMPT.slice(start, next < 0 ? undefined : next);
};

describe("video agent prompt", () => {
  it("has the sections in order", () => {
    const order = ["Work order", "Craft", "Carrying the look", "Asking", "Finishing"].map((name) =>
      VIDEO_AGENT_PROMPT.indexOf(`## ${name}\n`),
    );
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("asks only for the AGENTS.md ask-tier actions", () => {
    const asking = section("Asking");
    for (const phrase of [
      "Local, undoable edits run directly",
      "inside the budget the user set, without asking",
      "publishing",
      "controlling other apps",
      "running scripts outside the sandbox",
      "changing rights",
      "spending over the budget",
    ])
      expect(asking).toContain(phrase);
  });

  it("names every craft doc", () => {
    for (const doc of [
      "story-and-hooks",
      "pacing-and-rhythm",
      "shot-design",
      "sound-and-music",
      "captions",
      "motion-and-graphics",
    ])
      expect(section("Craft")).toContain(doc);
  });

  it("drops proposals, specialists, helpers and autonomous runs", () => {
    expect(VIDEO_AGENT_PROMPT).not.toMatch(
      /propos(e|al)_|Proposals panel|specialist|helper|autonomous|presetReason/i,
    );
  });

  it("is frozen and stays small", () => {
    expect(VIDEO_AGENT_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}|\$\{/);
    expect(VIDEO_AGENT_PROMPT_CHARS).toBe(VIDEO_AGENT_PROMPT.length);
    expect(VIDEO_AGENT_PROMPT_CHARS).toBeLessThanOrEqual(6_000);
  });
});
