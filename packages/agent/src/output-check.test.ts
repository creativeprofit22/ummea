import { describe, expect, it } from "bun:test";
import { z } from "zod";

import { checkToolOutput } from "./output-check";

const clipInfo = z.object({ id: z.string(), durationMs: z.number().int() });

describe("checkToolOutput", () => {
  it("serialises the parsed value, dropping unknown keys", () => {
    expect(checkToolOutput(clipInfo, { id: "c1", durationMs: 1200, extra: "x" })).toEqual({
      ok: true,
      value: '{"id":"c1","durationMs":1200}',
    });
  });

  it("reports paths and codes but never the rejected value", () => {
    const result = checkToolOutput(clipInfo, { id: "SECRET-VALUE", durationMs: "long" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.issues).toEqual(["durationMs: invalid_type"]);
    expect(JSON.stringify(result.error)).not.toContain("SECRET-VALUE");
    expect(JSON.stringify(result.error)).not.toContain("long");
  });

  it("labels a root failure", () => {
    const result = checkToolOutput(clipInfo, "not an object");
    expect(result.ok ? [] : result.error.issues).toEqual(["(root): invalid_type"]);
  });
});
