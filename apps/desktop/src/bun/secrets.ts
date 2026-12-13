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

type Secrets = {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<boolean>;
};

// Must stay equal to electrobun.config.ts identifier; changing it loses saved keys.
export const SECRETS_SERVICE = "com.ummea.desktop";
export const ASSEMBLYAI_KEY = "assemblyai_api_key";

// Rethrow without the cause: native errors may echo the value back.
async function guarded<T>(name: string, action: string, run: () => Promise<T>): Promise<T> {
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
    get: (name) => guarded(name, "read", () => store.get({ service, name })),
    set: (name, value) =>
      guarded(name, "saved", () => store.set({ service, name, value, persist: "local" })),
    delete: (name) => guarded(name, "deleted", () => store.delete({ service, name })),
  };
}
