import { describe, expect, it } from "bun:test";
import { z } from "zod";

import { assertValidTools, defineTool, type AgentTool } from "./tool";

const echo = defineTool({
  name: "echo",
  description: "Echo text.",
  parameters: z.object({ text: z.string() }),
  effect: "read",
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
});
