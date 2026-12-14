import { describe, expect, it } from "bun:test";
import { z } from "zod";

import { createPolicy, isInside, type AskRequest, type BudgetStore } from "./policy";
import { defineTool, type AgentTool } from "./tool";

const signal = new AbortController().signal;
const ok = async () => "ok";

const moveItem = defineTool({
  name: "move_item",
  description: "Move an item.",
  parameters: z.object({ itemId: z.string(), start: z.number() }),
  effect: "write",
  tier: "auto",
  journaled: true,
  execute: ok,
});
const setStyle = defineTool({
  name: "set_style",
  description: "Change a style property.",
  parameters: z.object({ itemId: z.string(), key: z.string(), value: z.unknown() }),
  effect: "write",
  tier: "auto",
  journaled: true,
  execute: ok,
});
const draftRender = defineTool({
  name: "draft_render",
  description: "Render a draft.",
  parameters: z.object({ out: z.string() }),
  effect: "read",
  tier: "auto",
  paths: ({ out }) => [out],
  execute: ok,
});
const plan = defineTool({
  name: "plan",
  description: "Write a plan.",
  parameters: z.object({ steps: z.array(z.string()) }),
  effect: "read",
  tier: "auto",
  execute: ok,
});
const generate = defineTool({
  name: "generate",
  description: "Generate a clip.",
  parameters: z.object({ seconds: z.number() }),
  effect: "write",
  tier: "budget",
  costMicroUsd: ({ seconds }) => seconds * 100_000,
  execute: ok,
});
const publish = defineTool({
  name: "publish",
  description: "Publish the video.",
  parameters: z.object({ target: z.string() }),
  effect: "write",
  tier: "ask",
  execute: ok,
});

const tools: AgentTool[] = [moveItem, setStyle, draftRender, plan, generate, publish];
const roots = ["E:\\Projects\\film", "C:/Users/me/AppData/ummea"];

function memoryBudget(limitMicroUsd: number): BudgetStore & { spent: () => number } {
  let spent = 0;
  return {
    get: () => ({ limitMicroUsd, spentMicroUsd: spent }),
    charge: (_id, microUsd) => {
      spent += microUsd;
    },
    spent: () => spent,
  };
}

function recordingAsk(answer: boolean) {
  const asked: AskRequest[] = [];
  return {
    asked,
    ask: async (request: AskRequest) => {
      asked.push(request);
      return answer;
    },
  };
}

describe("createPolicy", () => {
  it("allows local edits, style changes, draft renders and plans without asking", async () => {
    const { asked, ask } = recordingAsk(false);
    const policy = createPolicy({ tools, projectId: "p", roots, ask });
    const calls: [string, Record<string, unknown>][] = [
      ["move_item", { itemId: "a", start: 2 }],
      ["set_style", { itemId: "a", key: "color", value: "#fff" }],
      ["draft_render", { out: "C:\\Users\\me\\AppData\\ummea\\drafts\\1.mp4" }],
      ["plan", { steps: ["cut intro"] }],
    ];
    for (const [name, input] of calls) {
      expect((await policy.decide(name, input, signal)).behavior).toBe("allow");
    }
    expect(asked).toHaveLength(0);
  });

  it("charges budget jobs under the limit without asking", async () => {
    const { asked, ask } = recordingAsk(false);
    const budget = memoryBudget(500_000);
    const policy = createPolicy({ tools, projectId: "p", roots, budget, ask });
    expect((await policy.decide("generate", { seconds: 2 }, signal)).behavior).toBe("allow");
    expect((await policy.decide("generate", { seconds: 3 }, signal)).behavior).toBe("allow");
    expect(budget.spent()).toBe(500_000);
    expect(asked).toHaveLength(0);
  });

  it("asks when a job goes over budget; no denies and does not charge, yes charges", async () => {
    const budget = memoryBudget(100_000);
    const no = recordingAsk(false);
    const declined = await createPolicy({
      tools,
      projectId: "p",
      roots,
      budget,
      ask: no.ask,
    }).decide("generate", { seconds: 2 }, signal);
    expect(declined.behavior).toBe("deny");
    expect(no.asked[0]?.kind).toBe("over_budget");
    expect(budget.spent()).toBe(0);

    const yes = recordingAsk(true);
    const approved = await createPolicy({
      tools,
      projectId: "p",
      roots,
      budget,
      ask: yes.ask,
    }).decide("generate", { seconds: 2 }, signal);
    expect(approved.behavior).toBe("allow");
    expect(budget.spent()).toBe(200_000);
  });

  it("awaits an async cost estimate and denies one that fails", async () => {
    const probed = defineTool({
      name: "transcribe",
      description: "Transcribe.",
      parameters: z.object({ fail: z.boolean() }),
      effect: "read",
      tier: "budget",
      costMicroUsd: async ({ fail }) => {
        if (fail) throw new Error("probe failed");
        return 40_000;
      },
      execute: ok,
    });
    const budget = memoryBudget(100_000);
    const { asked, ask } = recordingAsk(false);
    const policy = createPolicy({ tools: [probed], projectId: "p", roots, budget, ask });
    expect((await policy.decide("transcribe", { fail: false }, signal)).behavior).toBe("allow");
    expect(budget.spent()).toBe(40_000);
    const failed = await policy.decide("transcribe", { fail: true }, signal);
    expect(failed.behavior === "deny" && failed.message).toContain("no valid cost estimate");
    expect(asked).toHaveLength(0);
  });

  it("names a thrown cost-estimate error in the denial", async () => {
    const probed = defineTool({
      name: "transcribe",
      description: "Transcribe.",
      parameters: z.object({}),
      effect: "read",
      tier: "budget",
      costMicroUsd: async () => {
        throw new Error("ffprobe exited 1");
      },
      execute: ok,
    });
    const policy = createPolicy({
      tools: [probed],
      projectId: "p",
      roots,
      budget: memoryBudget(1),
    });
    const failed = await policy.decide("transcribe", {}, signal);
    expect(failed.behavior === "deny" && failed.message).toContain("ffprobe exited 1");
  });

  it("reports a broken ask channel instead of a refusal", async () => {
    const policy = createPolicy({
      tools,
      roots,
      ask: async () => {
        throw new Error("webview gone");
      },
    });
    const decision = await policy.decide("publish", { target: "youtube" }, signal);
    expect(decision.behavior === "deny" && decision.message).toContain("webview gone");
    expect(decision.behavior === "deny" && decision.message).not.toContain("said no");
  });

  it("treats a missing budget as zero", async () => {
    const { asked, ask } = recordingAsk(false);
    const policy = createPolicy({ tools, projectId: "p", roots, ask });
    expect((await policy.decide("generate", { seconds: 1 }, signal)).behavior).toBe("deny");
    expect(asked).toHaveLength(1);
  });

  it("asks for the ask tier every time, binding the exact input", async () => {
    const { asked, ask } = recordingAsk(true);
    const policy = createPolicy({ tools, roots, ask });
    await policy.decide("publish", { target: "youtube" }, signal);
    await policy.decide("publish", { target: "youtube" }, signal);
    expect(asked).toHaveLength(2);
    expect(asked[0]?.input).toEqual({ target: "youtube" });
  });

  it("denies ask-tier calls when no one can be asked", async () => {
    const decision = await createPolicy({ tools, roots }).decide(
      "publish",
      { target: "youtube" },
      signal,
    );
    expect(decision).toEqual({
      behavior: "deny",
      message: "publish needs the user's OK, which can't be given here. Skip it and tell the user.",
    });
  });

  it("refuses forged arguments and strips extra keys", async () => {
    const policy = createPolicy({ tools, roots });
    const bad = await policy.decide("move_item", { itemId: 1, start: 2 }, signal);
    expect(bad.behavior).toBe("deny");
    expect(bad.behavior === "deny" && bad.message).toContain("itemId");
    const extra = await policy.decide("move_item", { itemId: "a", start: 2, sudo: true }, signal);
    expect(extra).toEqual({ behavior: "allow", updatedInput: { itemId: "a", start: 2 } });
  });

  it("denies paths outside the roots without asking", async () => {
    const { asked, ask } = recordingAsk(true);
    const policy = createPolicy({ tools, roots, ask });
    for (const out of [
      "D:/elsewhere/x.mp4",
      "E:/Projects/film/../secrets.txt",
      "drafts/x.mp4",
      "\\\\server\\share\\x.mp4",
      "\\\\?\\E:\\Projects\\film\\x.mp4",
      "E:/Projects/filmmaker/x.mp4",
    ]) {
      expect((await policy.decide("draft_render", { out }, signal)).behavior).toBe("deny");
    }
    expect(asked).toHaveLength(0);
  });

  it("denies unknown tools, including built-in shells", async () => {
    const policy = createPolicy({ tools, roots });
    expect(await policy.decide("Bash", { command: "rm -rf /" }, signal)).toEqual({
      behavior: "deny",
      message: 'Tool "Bash" is not available here. Use one of your listed tools.',
    });
  });

  it("denies a negative cost estimate without asking or charging", async () => {
    const refund = defineTool({
      name: "refund",
      description: "Bad estimate.",
      parameters: z.object({}),
      effect: "read",
      tier: "budget",
      costMicroUsd: () => -1,
      execute: ok,
    });
    const budget = memoryBudget(100_000);
    const { asked, ask } = recordingAsk(true);
    const policy = createPolicy({ tools: [refund], projectId: "p", roots, budget, ask });
    expect(await policy.decide("refund", {}, signal)).toEqual({
      behavior: "deny",
      message: "refund has no valid cost estimate, so it can't run. Tell the user.",
    });
    expect(asked).toHaveLength(0);
    expect(budget.spent()).toBe(0);
  });

  it("allows a free budget job at a zero limit without asking or charging", async () => {
    const free = defineTool({
      name: "free",
      description: "Free job.",
      parameters: z.object({}),
      effect: "read",
      tier: "budget",
      costMicroUsd: () => 0,
      execute: ok,
    });
    const budget = memoryBudget(0);
    const { asked, ask } = recordingAsk(false);
    const policy = createPolicy({ tools: [free], projectId: "p", roots, budget, ask });
    expect(await policy.decide("free", {}, signal)).toEqual({
      behavior: "allow",
      updatedInput: {},
    });
    expect(asked).toHaveLength(0);
    expect(budget.spent()).toBe(0);
  });

  it("denies an over-budget job when no one can be asked", async () => {
    const budget = memoryBudget(0);
    const policy = createPolicy({ tools, projectId: "p", roots, budget });
    const decision = await policy.decide("generate", { seconds: 1 }, signal);
    expect(decision.behavior === "deny" && decision.message).toContain("needs the user's OK");
    expect(budget.spent()).toBe(0);
  });

  it("names the first path outside the roots", async () => {
    const policy = createPolicy({ tools, roots });
    expect(await policy.decide("draft_render", { out: "D:/x.mp4" }, signal)).toEqual({
      behavior: "deny",
      message: "Path not allowed: D:/x.mp4. Use a path inside the project or app data folder.",
    });
  });

  it("rejects relative roots", () => {
    expect(() => createPolicy({ tools, roots: ["film"] })).toThrow("not absolute");
  });

  it("rejects a budget without a projectId", () => {
    const budget = memoryBudget(500_000);
    expect(() => createPolicy({ tools, roots, budget })).toThrow("needs a projectId");
  });
});

describe("isInside", () => {
  it("normalises slashes and drive letter case", () => {
    expect(isInside("e:\\projects\\film\\a.mp4", ["E:/projects/film"])).toBe(true);
    expect(isInside("E:/Projects/film", ["E:\\Projects\\film\\"])).toBe(true);
    expect(isInside("E:/Projects/film/a\0.mp4", ["E:/Projects/film"])).toBe(false);
  });
});
