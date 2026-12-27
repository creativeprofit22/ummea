import { describe, expect, it, spyOn } from "bun:test";
import type { z } from "zod";

import { asRecord, errorText, formatIssues, linkAbort, notify } from "./util";

describe("asRecord", () => {
  it("passes objects through and turns anything else into an empty record", () => {
    const value = { a: 1 };
    expect(asRecord(value)).toBe(value);
    for (const other of [null, undefined, "text", 3]) expect(asRecord(other)).toEqual({});
  });
});

describe("errorText", () => {
  it("reads an Error's message and stringifies anything else", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText("plain")).toBe("plain");
    expect(errorText(undefined)).toBe("undefined");
  });
});

describe("linkAbort", () => {
  it("aborts the child when the parent aborts, never the other way round", () => {
    const parent = new AbortController();
    const child = new AbortController();
    linkAbort(parent.signal, child);
    expect(child.signal.aborted).toBe(false);
    parent.abort();
    expect(child.signal.aborted).toBe(true);

    const otherParent = new AbortController();
    const otherChild = new AbortController();
    linkAbort(otherParent.signal, otherChild);
    otherChild.abort();
    expect(otherParent.signal.aborted).toBe(false);
  });

  it("aborts the child at once when the parent already aborted", () => {
    const child = new AbortController();
    linkAbort(AbortSignal.abort(), child);
    expect(child.signal.aborted).toBe(true);
  });

  it("unlink stops later parent aborts, and works without a parent", () => {
    const parent = new AbortController();
    const child = new AbortController();
    linkAbort(parent.signal, child)();
    parent.abort();
    expect(child.signal.aborted).toBe(false);

    const alone = new AbortController();
    linkAbort(undefined, alone)();
    expect(alone.signal.aborted).toBe(false);
  });
});

describe("notify", () => {
  it("hands the value to the observer and logs nothing when it succeeds", () => {
    const seen: number[] = [];
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    notify("onEvent", (value: number) => seen.push(value), 7, log);
    notify("onEvent", undefined, 8, log);
    expect(seen).toEqual([7]);
    expect(lines).toEqual([]);
  });

  it("logs a throwing observer to the given log instead of throwing", () => {
    const lines: string[] = [];
    const fail = () => {
      throw new Error("observer broke");
    };
    notify("onEvent", fail, 1, (line) => lines.push(line));
    expect(lines).toEqual(["agent run: onEvent callback failed: observer broke"]);
  });

  it("falls back to console.error when no log is passed", () => {
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    try {
      notify(
        "onEvent",
        () => {
          throw "plain text";
        },
        1,
      );
      expect(consoleError.mock.calls).toEqual([["agent run: onEvent callback failed: plain text"]]);
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("formatIssues", () => {
  it("names the path and gives the message or only the code", () => {
    const message = "rejected secret-value";
    const issues = [
      { code: "custom", path: ["clips", 0, "start"], message },
      { code: "custom", path: [], message },
    ] satisfies z.core.$ZodIssue[];
    expect(formatIssues(issues, "message")).toEqual([
      `clips.0.start: ${message}`,
      `(root): ${message}`,
    ]);
    expect(formatIssues(issues, "code")).toEqual(["clips.0.start: custom", "(root): custom"]);
  });
});
