import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SECRETS_SERVICE, createProviderKeys, createSecrets, type SecretStore } from "./secrets";

const memoryStore = () => {
  const values = new Map<string, string>();
  const key = (o: { service: string; name: string }) => `${o.service}|${o.name}`;
  const store: SecretStore = {
    get: async (o) => values.get(key(o)) ?? null,
    set: async (o) => void values.set(key(o), o.value),
    delete: async (o) => values.delete(key(o)),
  };
  return { store, values };
};

test("set, get and delete go to the given service", async () => {
  const { store, values } = memoryStore();
  const secrets = createSecrets("svc", store);
  expect(await secrets.get("k")).toBeNull();
  await secrets.set("k", "v");
  expect(values.get("svc|k")).toBe("v");
  expect(await secrets.get("k")).toBe("v");
  expect(await secrets.delete("k")).toBe(true);
  expect(await secrets.get("k")).toBeNull();
});

test("store errors are rethrown without the value or native message", async () => {
  const leak = "sk-secret-value";
  const store: SecretStore = {
    get: async () => {
      throw new Error(`native failure ${leak}`);
    },
    set: async () => {
      throw new Error(`native failure ${leak}`);
    },
    delete: async () => {
      throw new Error(`native failure ${leak}`);
    },
  };
  const secrets = createSecrets("svc", store);
  for (const run of [
    () => secrets.get("k"),
    () => secrets.set("k", leak),
    () => secrets.delete("k"),
  ]) {
    const error = await run().catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(leak);
    expect((error as Error).message).not.toContain("native");
    expect((error as Error).cause).toBeUndefined();
  }
});

test("the keychain service equals the app identifier", () => {
  const config = readFileSync(join(import.meta.dir, "../../electrobun.config.ts"), "utf8");
  const ids = [...config.matchAll(/identifier:\s*"([^"]+)"/g)].map((m) => m[1]);
  expect(ids, "expected one identifier in apps/desktop/electrobun.config.ts").toHaveLength(1);
  expect(
    ids[0],
    "SECRETS_SERVICE in apps/desktop/src/bun/secrets.ts must equal identifier in apps/desktop/electrobun.config.ts, or saved keys are lost",
  ).toBe(SECRETS_SERVICE);
});

describe("provider key checks against a local stand-in", () => {
  // Keys decide the answer: good-* ok, bad-* rejected, down-* HTTP 500.
  const seen: { host: string; auth: string | null; query: string }[] = [];
  const answer = (host: string, key: string): Response => {
    const kind = key.split("-")[0];
    if (kind === "down") return new Response("oops", { status: 500 });
    if (host === "api.kie.ai") {
      // kie answers HTTP 200 and puts the outcome in the body.
      if (kind === "weird") return Response.json({ code: 500 });
      return Response.json(kind === "good" ? { code: 200, data: 100 } : { code: 401 });
    }
    if (kind === "good") return Response.json({ hits: [] });
    return new Response("Invalid or missing API key", {
      status: host === "pixabay.com" ? 400 : 401,
    });
  };
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const [, host] = url.pathname.split("/");
        const auth = req.headers.get("authorization");
        seen.push({ host: host!, auth, query: url.search });
        const key =
          host === "pixabay.com"
            ? (url.searchParams.get("key") ?? "")
            : (auth ?? "").replace(/^Bearer /, "");
        return answer(host!, key);
      },
    });
  });
  afterAll(() => server.stop(true));
  const localFetch = ((input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    return fetch(`http://127.0.0.1:${server.port}/${url.host}${url.pathname}${url.search}`, init);
  }) as typeof fetch;

  const cases = [
    { provider: "kie", host: "api.kie.ai", label: "kie.ai", where: "bearer" },
    { provider: "pexels", host: "api.pexels.com", label: "Pexels", where: "header" },
    { provider: "pixabay", host: "pixabay.com", label: "Pixabay", where: "query" },
  ] as const;
  for (const { provider, host, label, where } of cases) {
    test(`${provider}: missing, ok, rejected, unreachable, removed; no key leaks`, async () => {
      seen.length = 0;
      const { store } = memoryStore();
      const logs: string[] = [];
      const keys = createProviderKeys({
        secrets: createSecrets("svc", store),
        fetch: localFetch,
        log: (line) => logs.push(line),
      });
      const good = `good-${provider}-[REDACTED]`;
      const bad = `bad-${provider}-[REDACTED]`;
      const down = `down-${provider}-[REDACTED]`;
      const results: unknown[] = [];
      const errors: string[] = [];
      results.push(await keys.check(provider));
      expect(results.at(-1)).toEqual({ provider, status: "missing" });
      results.push(await keys.set(provider, ` ${good} `));
      expect(results.at(-1)).toEqual({ provider, status: "ok" });
      const last = seen.at(-1)!;
      expect(last.host).toBe(host);
      if (where === "bearer") expect(last.auth).toBe(`Bearer ${good}`);
      if (where === "header") expect(last.auth).toBe(good);
      if (where === "query") {
        expect(last.auth).toBeNull();
        expect(new URLSearchParams(last.query).get("key")).toBe(good);
      }
      results.push(await keys.set(provider, bad));
      expect(results.at(-1)).toEqual({ provider, status: "rejected" });
      const unreachable = await keys.set(provider, down).catch((e: Error) => e);
      expect((unreachable as Error).message).toBe(
        `Couldn't reach ${label} to check the key. Check the connection and try again.`,
      );
      errors.push((unreachable as Error).message);
      const shape = await keys.set(provider, "has space").catch((e: Error) => e);
      expect((shape as Error).message).toBe(
        `That doesn't look like a ${label} key. Paste the whole key: 1-200 characters, no spaces.`,
      );
      errors.push((shape as Error).message);
      results.push(await keys.remove(provider));
      expect(results.at(-1)).toEqual({ provider, status: "missing" });
      expect(await keys.check(provider)).toEqual({ provider, status: "missing" });
      expect(logs).toContain(`key ${provider} check: unreachable (status 500)`);
      expect(logs).toContain(`key ${provider} removed`);
      const all = JSON.stringify({ results, logs, errors });
      for (const key of [good, bad, down]) expect(all).not.toContain(key);
    });
  }

  test("elevenlabs: a key limited to sound is fine, though it can't read the account", async () => {
    const { store } = memoryStore();
    const sent: (string | null)[] = [];
    const replies: Record<string, [number, string?]> = {
      whole: [200],
      limited: [401, "missing_permissions"],
      bad: [400, "invalid_api_key"],
      down: [500],
    };
    const keys = createProviderKeys({
      secrets: createSecrets("svc", store),
      fetch: (async (url: string, init: RequestInit) => {
        expect(url).toBe("https://api.elevenlabs.io/v1/user/subscription");
        const key = new Headers(init.headers).get("xi-api-key")!;
        sent.push(key);
        const [status, why] = replies[key.split("-")[0]!]!;
        return Response.json(why ? { detail: { status: why } } : {}, { status });
      }) as unknown as typeof fetch,
      log: () => {},
    });
    expect((await keys.set("elevenlabs", "whole-key")).status).toBe("ok");
    expect((await keys.set("elevenlabs", "limited-key")).status).toBe("ok");
    expect((await keys.set("elevenlabs", "bad-key")).status).toBe("rejected");
    const down = await keys.set("elevenlabs", "down-key").catch((e: Error) => e);
    expect((down as Error).message).toStartWith("Couldn't reach ElevenLabs");
    expect(sent).toHaveLength(4);
  });

  test("kie: a 200 with an unknown body code is unreachable", async () => {
    const { store } = memoryStore();
    const keys = createProviderKeys({
      secrets: createSecrets("svc", store),
      fetch: localFetch,
      log: () => {},
    });
    const error = await keys.set("kie", "weird-key").catch((e: Error) => e);
    expect((error as Error).message).toContain("Couldn't reach kie.ai");
  });

  test("a network error is unreachable and its message is dropped", async () => {
    const { store } = memoryStore();
    const keys = createProviderKeys({
      secrets: createSecrets("svc", store),
      fetch: (async (input: string | URL) => {
        throw new Error(`connect failed ${String(input)}`);
      }) as unknown as typeof fetch,
      log: () => {},
    });
    const error = (await keys.set("pixabay", "secret-pixabay-key").catch((e: Error) => e)) as Error;
    expect(error.message).not.toContain("secret-pixabay-key");
    expect(error.cause).toBeUndefined();
  });
});
