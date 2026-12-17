// OS keychain access through Bun.secrets (ported from supah-crm). Values are never logged or echoed.
export type SecretStore = {
  get(options: { service: string; name: string }): Promise<string | null>;
  set(options: {
    service: string;
    name: string;
    value: string;
    persist?: "local" | "enterprise";
  }): Promise<void>;
  delete(options: { service: string; name: string }): Promise<boolean>;
};

export type Secrets = {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<boolean>;
};

// Equal to electrobun.config.ts identifier (secrets.test.ts); changing one alone loses saved keys.
export const SECRETS_SERVICE = "com.ummea.desktop";
export const ASSEMBLYAI_KEY = "assemblyai_api_key";

// Rethrow without the cause: native errors may echo the value back.
async function scrubbed<T>(name: string, action: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new Error(`secret "${name}" could not be ${action}`);
  }
}

export function createSecrets(
  service: string = SECRETS_SERVICE,
  store: SecretStore = Bun.secrets,
): Secrets {
  return {
    get: (name) => scrubbed(name, "read", () => store.get({ service, name })),
    set: (name, value) =>
      scrubbed(name, "saved", () => store.set({ service, name, value, persist: "local" })),
    delete: (name) => scrubbed(name, "deleted", () => store.delete({ service, name })),
  };
}

// Same shapes as rpc-schema.ts (rpc.ts's typed handlers check they match); kept here so
// scripts that import this file don't pull in Electrobun.
export const KEY_PROVIDERS = ["assemblyai"] as const;
export type KeyProvider = (typeof KEY_PROVIDERS)[number];
export type KeyStatus = { provider: KeyProvider; status: "ok" | "rejected" | "missing" };

const KEY_NAMES: Record<KeyProvider, string> = { assemblyai: ASSEMBLYAI_KEY };
const CHECK_URL = "https://api.assemblyai.com/v2/transcript?limit=1";
const CHECK_TIMEOUT_MS = 10_000;
// Shared with transcribe.ts: a key fetch() can't put in a header would throw with the value.
const KEY_SHAPE = /^[\x21-\x7e]{1,200}$/;
export const isKeyShaped = (key: string): boolean => KEY_SHAPE.test(key);

export interface ProviderKeys {
  set(provider: KeyProvider, value: string): Promise<KeyStatus>;
  check(provider: KeyProvider): Promise<KeyStatus>;
  remove(provider: KeyProvider): Promise<KeyStatus>;
}

// Results carry only provider and status; log lines name provider, status and ms.
export function createProviderKeys(deps: {
  secrets: Secrets;
  fetch?: typeof globalThis.fetch;
  log: (line: string) => void;
}): ProviderKeys {
  const fetcher = deps.fetch ?? globalThis.fetch;
  const check = async (provider: KeyProvider): Promise<KeyStatus> => {
    const started = performance.now();
    const key = await deps.secrets.get(KEY_NAMES[provider]);
    const done = (status: KeyStatus["status"]): KeyStatus => {
      deps.log(`key ${provider} check: ${status} in ${Math.round(performance.now() - started)} ms`);
      return { provider, status };
    };
    if (!key) return done("missing");
    let status: number;
    try {
      const response = await fetcher(CHECK_URL, {
        headers: { authorization: key },
        redirect: "manual",
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      status = response.status;
      await response.body?.cancel().catch(() => {});
    } catch {
      status = 0;
    }
    if (status >= 200 && status < 300) return done("ok");
    if (status === 401 || status === 403) return done("rejected");
    deps.log(`key ${provider} check: unreachable (status ${status})`);
    throw new Error(
      "Couldn't reach AssemblyAI to check the key. Check the connection and try again.",
    );
  };
  return {
    check,
    async set(provider, value) {
      const key = typeof value === "string" ? value.trim() : "";
      if (!isKeyShaped(key)) {
        throw new Error(
          "That doesn't look like an AssemblyAI key. Paste the whole key: 1-200 characters, no spaces.",
        );
      }
      await deps.secrets.set(KEY_NAMES[provider], key);
      deps.log(`key ${provider} saved`);
      return check(provider);
    },
    async remove(provider) {
      await deps.secrets.delete(KEY_NAMES[provider]);
      deps.log(`key ${provider} removed`);
      return { provider, status: "missing" };
    },
  };
}
