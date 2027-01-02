import { useEffect, useState, type FormEvent } from "react";
import { isKeyShaped } from "../../shared/key-shape";
import type { KeyProvider, KeyStatus, ShellRPC } from "../../shared/rpc-schema";
import { message } from "./handlers";

type Requests = ShellRPC["bun"]["requests"];
type Used = "setKey" | "checkKey" | "removeKey";
// Derived from the schema so caller and bridge can't drift.
type Rpc = {
  request: { [K in Used]: (params: Requests[K]["params"]) => Promise<Requests[K]["response"]> };
};

export const PROVIDERS: { id: KeyProvider; label: string }[] = [
  { id: "assemblyai", label: "AssemblyAI" },
  { id: "elevenlabs", label: "ElevenLabs" },
  { id: "kie", label: "kie.ai" },
  { id: "pexels", label: "Pexels" },
  { id: "pixabay", label: "Pixabay" },
];

/** Never holds the key itself. */
export type KeyRow = { status?: KeyStatus["status"]; busy: boolean; error?: string };
export type KeyRows = Record<KeyProvider, KeyRow>;
export type KeyDrafts = Record<KeyProvider, string>;
export type KeyActions = {
  setDraft: (provider: KeyProvider, value: string) => void;
  save: (provider: KeyProvider) => void;
  remove: (provider: KeyProvider) => void;
  check: (provider: KeyProvider) => void;
};

/** Trimmed value to send, a friendly error for a malformed key, or null for an empty draft. */
export function saveDecision(
  provider: KeyProvider,
  draft: string,
): { value: string } | { error: string } | null {
  const value = draft.trim();
  if (value === "") return null;
  if (isKeyShaped(value)) return { value };
  const label = PROVIDERS.find((p) => p.id === provider)?.label ?? provider;
  const article = /^[aeiou]/i.test(label) ? "an" : "a";
  return {
    error: `That doesn't look like ${article} ${label} key. Paste the whole key: 1-200 characters, no spaces.`,
  };
}

const each = <T,>(value: T) =>
  Object.fromEntries(PROVIDERS.map(({ id }) => [id, value])) as Record<KeyProvider, T>;

export function Keys({ rpc }: { rpc: Rpc }) {
  const [rows, setRows] = useState<KeyRows>(() => each<KeyRow>({ busy: true }));
  const [drafts, setDrafts] = useState<KeyDrafts>(() => each(""));
  const update = (provider: KeyProvider, row: KeyRow) =>
    setRows((current) => ({ ...current, [provider]: row }));

  const run = (provider: KeyProvider, request: Promise<KeyStatus>) => {
    update(provider, { busy: true });
    request
      .then(({ status }) => update(provider, { status, busy: false }))
      // A failed save may already have stored the key, so the old status can't be trusted.
      .catch((error: unknown) => update(provider, { busy: false, error: message(error) }));
  };

  const actions: KeyActions = {
    setDraft: (provider, value) => setDrafts((current) => ({ ...current, [provider]: value })),
    save: (provider) => {
      const decision = saveDecision(provider, drafts[provider]);
      if (!decision || rows[provider].busy) return;
      setDrafts((current) => ({ ...current, [provider]: "" }));
      if ("error" in decision)
        update(provider, { status: rows[provider].status, busy: false, error: decision.error });
      else run(provider, rpc.request.setKey({ provider, value: decision.value }));
    },
    remove: (provider) => run(provider, rpc.request.removeKey({ provider })),
    check: (provider) => run(provider, rpc.request.checkKey({ provider })),
  };
  useEffect(() => {
    for (const { id } of PROVIDERS) actions.check(id);
    // oxlint-disable-next-line react/exhaustive-deps -- check saved keys once, on mount
  }, []);

  return <KeysPanel rows={rows} drafts={drafts} actions={actions} />;
}

const statusText = (row: KeyRow) => {
  if (row.status === "ok") return "Saved";
  if (row.status === "rejected") return "Rejected, check the key";
  if (row.status === "missing") return "Not set";
  return row.busy ? "Checking…" : "Not checked";
};

export function KeysPanel(props: { rows: KeyRows; drafts: KeyDrafts; actions: KeyActions }) {
  const { rows, drafts, actions } = props;
  return (
    <section aria-labelledby="keys-title">
      <h2 id="keys-title">Provider keys</h2>
      {PROVIDERS.map(({ id, label }) => {
        const row = rows[id];
        const inputId = `key-${id}`;
        const errorId = row.error ? `${inputId}-error` : undefined;
        const submit = (event: FormEvent) => {
          event.preventDefault();
          actions.save(id);
        };
        return (
          <form key={id} onSubmit={submit} aria-busy={row.busy}>
            <label htmlFor={inputId}>{label} key</label>{" "}
            <input
              id={inputId}
              type="password"
              value={drafts[id]}
              onChange={(event) => actions.setDraft(id, event.currentTarget.value)}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={errorId ? true : undefined}
              aria-describedby={errorId}
            />{" "}
            <button
              id={`${inputId}-save`}
              type="submit"
              disabled={row.busy || drafts[id].trim() === ""}
            >
              Save {label} key
            </button>{" "}
            <button
              id={`${inputId}-remove`}
              type="button"
              disabled={row.busy || row.status === "missing"}
              onClick={() => actions.remove(id)}
            >
              Remove {label} key
            </button>
            <p role="status">{statusText(row)}</p>
            {row.error && (
              <>
                <p id={errorId} role="alert">
                  {row.error}
                </p>
                <button
                  id={`${inputId}-check`}
                  type="button"
                  disabled={row.busy}
                  onClick={() => actions.check(id)}
                >
                  Check {label} key again
                </button>
              </>
            )}
          </form>
        );
      })}
    </section>
  );
}
