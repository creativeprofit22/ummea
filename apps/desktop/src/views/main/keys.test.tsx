import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { KeyProvider } from "../../shared/rpc-schema";
import { KEY_PROVIDERS } from "../../bun/secrets";
import {
  KeysPanel,
  PROVIDERS,
  saveDecision,
  type KeyDrafts,
  type KeyRow,
  type KeyRows,
} from "./keys";

const noop = () => {};
const actions = { setDraft: noop, save: noop, remove: noop, check: noop };
const ids = PROVIDERS.map((p) => p.id);
const all = <T,>(value: T) =>
  Object.fromEntries(ids.map((id) => [id, value])) as Record<KeyProvider, T>;
const html = (rows: Partial<KeyRows> = {}, drafts: Partial<KeyDrafts> = {}) =>
  renderToStaticMarkup(
    <KeysPanel
      rows={{ ...all<KeyRow>({ status: "missing", busy: false }), ...rows }}
      drafts={{ ...all(""), ...drafts }}
      actions={actions}
    />,
  );
// The markup of one provider's form, so checks can't pass on a neighbouring row.
const row = (markup: string, id: KeyProvider) => {
  const start = markup.indexOf(`<label for="key-${id}"`);
  return markup.slice(start, markup.indexOf("</form>", start));
};

test("one password row per provider, in order, with unique names", () => {
  const markup = html();
  const labels = [...markup.matchAll(/<label for="key-[a-z]+">([^<]+)<\/label>/g)].map((m) => m[1]);
  expect(labels).toEqual(["AssemblyAI key", "kie.ai key", "Pexels key", "Pixabay key"]);
  expect(markup.match(/type="password"/g)).toHaveLength(4);
  for (const { id, label } of PROVIDERS) {
    expect(row(markup, id)).toContain(`Save ${label} key</button>`);
    expect(row(markup, id)).toContain(`Remove ${label} key</button>`);
  }
});

test("each status renders its text in its own row", () => {
  const cases: [KeyRow, string][] = [
    [{ status: "ok", busy: false }, "Saved"],
    [{ status: "rejected", busy: false }, "Rejected, check the key"],
    [{ status: "missing", busy: false }, "Not set"],
    [{ busy: true }, "Checking…"],
    [{ busy: false }, "Not checked"],
  ];
  for (const id of ids) {
    for (const [state, text] of cases) {
      const markup = row(html({ [id]: state }), id);
      expect(markup).toContain(`<p role="status">${text}</p>`);
    }
  }
});

test("Save needs a draft and an idle row; Remove needs a saved key", () => {
  const saveOf = (markup: string) => markup.match(/<button [^>]*type="submit"[^>]*>/)![0];
  const removeOf = (markup: string) => markup.match(/<button [^>]*type="button"[^>]*>/)![0];
  expect(saveOf(row(html(), "pexels"))).toContain("disabled");
  expect(saveOf(row(html({}, { pexels: "   " }), "pexels"))).toContain("disabled");
  expect(saveOf(row(html({}, { pexels: "abc" }), "pexels"))).not.toContain("disabled");
  expect(saveOf(row(html({ pexels: { busy: true } }, { pexels: "abc" }), "pexels"))).toContain(
    "disabled",
  );
  expect(removeOf(row(html(), "pexels"))).toContain("disabled");
  expect(removeOf(row(html({ pexels: { status: "ok", busy: false } }), "pexels"))).not.toContain(
    "disabled",
  );
  const busy = html({ pexels: { busy: true } });
  expect(busy.match(/aria-busy="true"><label for="key-[a-z]+"/g)).toEqual([
    'aria-busy="true"><label for="key-pexels"',
  ]);
});

test("an error shows only in its row, linked to the input", () => {
  const markup = html({ kie: { busy: false, error: "Couldn't reach kie.ai." } });
  expect(row(markup, "kie")).toContain('aria-describedby="key-kie-error"');
  expect(row(markup, "kie")).toContain('<p id="key-kie-error" role="alert">Couldn');
  expect(row(markup, "pexels")).not.toContain('role="alert"');
});

test("a failed request offers Check again only in its row", () => {
  const markup = html({ kie: { busy: false, error: "Couldn't reach kie.ai." } });
  expect(row(markup, "kie")).toContain(">Check kie.ai key again</button>");
  expect(markup.match(/key again<\/button>/g)).toHaveLength(1);
  expect(html()).not.toContain("key again");
});

test("no rendered markup carries a key value once drafts are cleared", () => {
  const states: KeyRow[] = [
    { status: "ok", busy: false },
    { status: "rejected", busy: false },
    { busy: true },
    { busy: false, error: "That doesn't look like a Pexels key." },
  ];
  for (const state of states) {
    const markup = html(all(state));
    expect(markup).not.toContain("TEST-KEY-123");
    expect(markup.match(/value="[^"]*"/g)).toEqual([
      'value=""',
      'value=""',
      'value=""',
      'value=""',
    ]);
  }
});

test("a typed key appears only as its own password field's value", () => {
  const markup = html({ pexels: { status: "ok", busy: false } }, { pexels: "TEST-KEY-123" });
  expect(markup.split("TEST-KEY-123")).toHaveLength(2);
  expect(row(markup, "pexels")).toMatch(/type="password"[^>]*value="TEST-KEY-123"/);
});

test("the panel lists every key provider the app stores", () => {
  expect(PROVIDERS.map((p) => p.id).sort()).toEqual([...KEY_PROVIDERS].sort());
});

test("Save trims the draft and stops an over-long paste with the backend's wording", () => {
  expect(saveDecision("pexels", "   ")).toBeNull();
  expect(saveDecision("pexels", `  ${"k".repeat(200)}\n`)).toEqual({ value: "k".repeat(200) });
  const long = "SECRET".repeat(40);
  expect(saveDecision("pexels", long)).toEqual({
    error: "That doesn't look like a Pexels key. Paste the whole key: 1-200 characters, no spaces.",
  });
  const error = (saveDecision("assemblyai", long) as { error: string }).error;
  expect(error).toStartWith("That doesn't look like an AssemblyAI key.");
  expect(error).not.toContain("SECRET");
});
