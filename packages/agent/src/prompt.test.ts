import { describe, expect, it } from "bun:test";

import { VIDEO_AGENT_PROMPT } from "./prompt";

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
      "art-direction",
      "style-relay",
      "reading-a-video",
    ])
      expect(section("Craft")).toContain(doc);
  });

  it("hints that art-direction covers motion and transitions", () => {
    expect(section("Craft")).toMatch(/art-direction \([^)]*motion, transitions[^)]*\)/);
  });

  it("says to open motion-and-graphics before building, and what it covers", () => {
    expect(section("Work order")).toMatch(
      /- Motion: before building graphics or motion, open motion-and-graphics with read_craft_doc\./,
    );
    expect(section("Craft")).toContain("motion-and-graphics (easing, patterns, looks)");
  });

  it("drops proposals, specialists, helpers and autonomous runs", () => {
    expect(VIDEO_AGENT_PROMPT).not.toMatch(
      /propos(e|al)_|Proposals panel|specialist|helper|autonomous|presetReason/i,
    );
  });

  it("names the pitch and time stretch properties", () => {
    for (const key of ["pitchSemitones", "formant", "timeRatio"])
      expect(VIDEO_AGENT_PROMPT).toContain(key);
  });

  it("names the voiceCleanup property so the agent can reach it", () => {
    expect(VIDEO_AGENT_PROMPT).toContain("voiceCleanup");
  });

  it("names the blend property so the agent can reach it", () => {
    expect(VIDEO_AGENT_PROMPT).toContain("setProperty blend");
  });

  it("places the user's logo file, and traces only one with no SVG", () => {
    expect(section("Work order")).toMatch(/place_icon [^.]*the user's logo by assetId/);
    expect(section("Work order")).toMatch(/trace_shape [^.]*a logo with no SVG/);
  });

  it("names the tint property and where filmed-element advice lives", () => {
    expect(section("Work order")).toContain("setProperty tint");
    expect(section("Craft")).toMatch(/shot-design \([^)]*filmed smoke, fire, liquid\)/);
  });

  it("says render_draft returns a sheet outside the image limit", () => {
    expect(section("Work order")).toMatch(
      /render_draft \([^)]*sheet[^)]*outside the image limit\)/,
    );
  });

  it("says when to compare against a reference it should match", () => {
    expect(section("Work order")).toMatch(
      /- Reference: .*compare_reference .*match a reference, run it after building and again after big fixes\./,
    );
  });

  it("says to open reading-a-video before studying a video, and that sheets take a range", () => {
    expect(section("Work order")).toMatch(
      /- Reference: before studying any video, open reading-a-video with read_craft_doc\./,
    );
    expect(section("Work order")).toContain("a range gives the sheet close steps");
  });

  it("points at shot-design for our own version of a reference", () => {
    expect(section("Craft")).toMatch(/shot-design \([^)]*our own version of a reference/);
    expect(section("Work order")).toMatch(
      /- Reference: .*our own instead, read shot-design before choosing subjects\./,
    );
  });

  it("names the export tool when finishing", () => {
    expect(section("Finishing")).toContain("export_video");
  });

  it("is frozen", () => {
    expect(VIDEO_AGENT_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}|\$\{/);
  });
});
