import { describe, expect, it } from "bun:test";
import { z } from "zod";

import { assertValidTools, defineTool, type AgentTool } from "./tool";

const echo = defineTool({
  name: "echo",
  description: "Echo text.",
  parameters: z.object({ text: z.string() }),
  effect: "read",
  tier: "auto",
  execute: async ({ text }) => text,
});

describe("assertValidTools", () => {
  it("accepts a valid list", () => {
    expect(() => assertValidTools([echo])).not.toThrow();
  });

  it("rejects duplicates, a missing effect and a bad name", () => {
    expect(() => assertValidTools([echo, echo])).toThrow('Duplicate tool name "echo".');
    const noEffect = { ...echo, effect: undefined } as unknown as AgentTool;
    expect(() => assertValidTools([noEffect])).toThrow("must declare effect");
    expect(() => assertValidTools([{ ...echo, name: "has space" }])).toThrow("is not valid");
  });

  it("rejects a missing tier, a budget tool without cost and an unjournaled auto write", () => {
    const noTier = { ...echo, tier: undefined } as unknown as AgentTool;
    expect(() => assertValidTools([noTier])).toThrow("must declare tier");
    expect(() => assertValidTools([{ ...echo, tier: "budget" }])).toThrow(
      "must declare costMicroUsd",
    );
    expect(() => assertValidTools([{ ...echo, effect: "write" }])).toThrow("must be journaled");
    expect(() => assertValidTools([{ ...echo, effect: "write", journaled: true }])).not.toThrow();
    expect(() =>
      assertValidTools([{ ...echo, tier: "budget", costMicroUsd: () => 1 }]),
    ).not.toThrow();
  });
});
