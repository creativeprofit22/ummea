import { expect, test } from "bun:test";
import { createSecrets, type SecretStore } from "./secrets";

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
