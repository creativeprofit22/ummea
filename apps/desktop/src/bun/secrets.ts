import { isKeyShaped } from "../shared/key-shape";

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
export const ELEVENLABS_KEY = "elevenlabs_api_key";
export const KIE_KEY = "kie_api_key";
export const PEXELS_KEY = "pexels_api_key";
export const PIXABAY_KEY = "pixabay_api_key";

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
export const KEY_PROVIDERS = ["assemblyai", "elevenlabs", "kie", "pexels", "pixabay"] as const;
export type KeyProvider = (typeof KEY_PROVIDERS)[number];
export type KeyStatus = { provider: KeyProvider; status: "ok" | "rejected" | "missing" };

const KEY_NAMES: Record<KeyProvider, string> = {
  assemblyai: ASSEMBLYAI_KEY,
  elevenlabs: ELEVENLABS_KEY,
  kie: KIE_KEY,
  pexels: PEXELS_KEY,
  pixabay: PIXABAY_KEY,
};

type Verdict = "ok" | "rejected" | "unreachable";
type KeyCheck = {
  label: string;
  article: "a" | "an";
  request(key: string): { url: string; headers: Record<string, string> };
  // body is read only when readBody is set (kie answers HTTP 200 with a failure code in the body).
  readBody?: true;
  verdict(status: number, body?: unknown): Verdict;
};
const byStatus =
  (rejected: number[]) =>
  (status: number): Verdict =>
    status >= 200 && status < 300 ? "ok" : rejected.includes(status) ? "rejected" : "unreachable";
const CHECKS: Record<KeyProvider, KeyCheck> = {
  assemblyai: {
    label: "AssemblyAI",
    article: "an",
    request: (key) => ({
      url: "https://api.assemblyai.com/v2/transcript?limit=1",
      headers: { authorization: key },
    }),
    verdict: byStatus([401, 403]),
  },
  elevenlabs: {
    label: "ElevenLabs",
    article: "an",
    // A free read. A key limited to sound can't read the account, but the refusal says the key is real.
    request: (key) => ({
      url: "https://api.elevenlabs.io/v1/user/subscription",
      headers: { "xi-api-key": key },
    }),
    readBody: true,
    verdict(status, body) {
      if (status >= 200 && status < 300) return "ok";
      const why = (body as { detail?: { status?: unknown } } | null)?.detail?.status;
      if (why === "missing_permissions") return "ok";
      return status === 401 || why === "invalid_api_key" ? "rejected" : "unreachable";
    },
  },
  kie: {
    label: "kie.ai",
    article: "a",
    // Free credit read (docs.kie.ai "Get Remaining Credits").
    request: (key) => ({
      url: "https://api.kie.ai/api/v1/chat/credit",
      headers: { authorization: `Bearer ${key}` },
    }),
    readBody: true,
    verdict(status, body) {
      if (status === 401 || status === 403) return "rejected";
      if (status < 200 || status >= 300) return "unreachable";
      const code = (body as { code?: unknown } | null)?.code;
      return code === 200 ? "ok" : code === 401 ? "rejected" : "unreachable";
    },
  },
  pexels: {
    label: "Pexels",
    article: "a",
    request: (key) => ({
      url: "https://api.pexels.com/v1/search?query=nature&per_page=1",
      headers: { authorization: key },
    }),
    verdict: byStatus([401, 403]),
  },
  pixabay: {
    label: "Pixabay",
    article: "a",
    // Pixabay takes the key in the query (per_page minimum is 3) and answers a bad key with 400.
    request: (key) => ({
      url: `https://pixabay.com/api/?key=${encodeURIComponent(key)}&q=nature&per_page=3`,
      headers: {},
    }),
    verdict: byStatus([400, 401, 403]),
  },
};
const CHECK_TIMEOUT_MS = 10_000;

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
    const spec = CHECKS[provider];
    let status: number;
    let body: unknown;
    // The catch drops fetch errors: Bun's message can carry the URL, and Pixabay's has the key.
    try {
      const { url, headers } = spec.request(key);
      const response = await fetcher(url, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      status = response.status;
      if (spec.readBody) body = await response.json().catch(() => null);
      else await response.body?.cancel().catch(() => {});
    } catch {
      status = 0;
    }
    const verdict = status === 0 ? "unreachable" : spec.verdict(status, body);
    if (verdict !== "unreachable") return done(verdict);
    deps.log(`key ${provider} check: unreachable (status ${status})`);
    throw new Error(
      `Couldn't reach ${spec.label} to check the key. Check the connection and try again.`,
    );
  };
  return {
    check,
    async set(provider, value) {
      const key = typeof value === "string" ? value.trim() : "";
      if (!isKeyShaped(key)) {
        throw new Error(
          `That doesn't look like ${CHECKS[provider].article} ${CHECKS[provider].label} key. Paste the whole key: 1-200 characters, no spaces.`,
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
