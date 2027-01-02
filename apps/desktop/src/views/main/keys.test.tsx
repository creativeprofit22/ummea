import { afterEach, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { KeyProvider, KeyStatus } from "../../shared/rpc-schema";
import { KEY_PROVIDERS } from "../../bun/secrets";
import { mount } from "./fake-mount";
import {
  Keys,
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
  expect(labels).toEqual([
    "AssemblyAI key",
    "ElevenLabs key",
    "kie.ai key",
    "Pexels key",
    "Pixabay key",
  ]);
  expect(markup.match(/type="password"/g)).toHaveLength(5);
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

let mounted: ReturnType<typeof mount> | undefined;
afterEach(() => mounted?.restore());

type KeyRequest<Extra = unknown> = (
  params: { provider: KeyProvider } & Extra,
) => Promise<KeyStatus>;

async function mountKeys(saved: KeyStatus["status"] = "missing") {
  const request = {
    checkKey: mock<KeyRequest>(async ({ provider }) => ({ provider, status: saved })),
    setKey: mock<KeyRequest<{ value: string }>>(async ({ provider }) => ({
      provider,
      status: "ok",
    })),
    removeKey: mock<KeyRequest>(async ({ provider }) => ({ provider, status: "missing" })),
  };
  const app = mount(() => Keys({ rpc: { request } }));
  mounted = app;
  const pexels = () => row(app.html(), "pexels");
  expect(pexels()).toContain("Checking…");
  await app.settle();
  return { app, request, pexels };
}

test("opening the panel checks every saved key once", async () => {
  const { app, request } = await mountKeys("ok");
  expect(request.checkKey.mock.calls.map(([params]) => params.provider)).toEqual(ids);
  expect(app.html().match(/>Saved</g)).toHaveLength(5);
});

test("Save sends the trimmed key once, clears the field and shows the new status", async () => {
  const { app, request, pexels } = await mountKeys();
  app.type("key-pexels", "  TEST-KEY-123 ");
  expect(pexels()).toContain('value="  TEST-KEY-123 "');
  app.submit("Save Pexels key");
  expect(request.setKey.mock.calls).toEqual([[{ provider: "pexels", value: "TEST-KEY-123" }]]);
  expect(app.html()).not.toContain("TEST-KEY-123");
  expect(pexels()).toContain("Checking…");
  await app.settle();
  expect(pexels()).toContain(">Saved<");
  expect(row(app.html(), "kie")).toContain(">Not set<");
});

test("an over-long key is never sent and the saved status stays", async () => {
  const { app, request, pexels } = await mountKeys("ok");
  app.type("key-pexels", "k".repeat(201));
  app.submit("Save Pexels key");
  expect(request.setKey).not.toHaveBeenCalled();
  expect(pexels()).toContain("look like a Pexels key");
  expect(pexels()).toContain(">Saved<");
  expect(app.html()).not.toContain("kkk");
});

test.each(["SECRET KEY", "SECRETé"])(
  "a malformed key is never sent and the saved status stays: %s",
  async (key) => {
    const { app, request, pexels } = await mountKeys("ok");
    app.type("key-pexels", key);
    app.submit("Save Pexels key");
    expect(request.setKey).not.toHaveBeenCalled();
    expect(pexels()).toContain("look like a Pexels key");
    expect(pexels()).toContain(">Saved<");
    expect(app.html()).not.toContain("SECRET");
  },
);

test("a failed save drops the old status, and Check again reads it back", async () => {
  const { app, request, pexels } = await mountKeys("ok");
  request.setKey.mockRejectedValueOnce(new Error("vault locked"));
  app.type("key-pexels", "TEST-KEY-123");
  app.submit("Save Pexels key");
  await app.settle();
  expect(pexels()).toContain('role="alert">vault locked<');
  expect(pexels()).toContain(">Not checked<");
  app.click("Check Pexels key again");
  await app.settle();
  expect(request.checkKey.mock.calls.at(-1)).toEqual([{ provider: "pexels" }]);
  expect(pexels()).toContain(">Saved<");
  expect(pexels()).not.toContain('role="alert"');
});

test("Remove deletes only its own key", async () => {
  const { app, request, pexels } = await mountKeys("ok");
  app.click("Remove Pexels key");
  await app.settle();
  expect(request.removeKey.mock.calls).toEqual([[{ provider: "pexels" }]]);
  expect(pexels()).toContain(">Not set<");
  expect(row(app.html(), "kie")).toContain(">Saved<");
});
