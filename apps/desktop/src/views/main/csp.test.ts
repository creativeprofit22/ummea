import { expect, test } from "bun:test";

const html = await Bun.file(new URL("./index.html", import.meta.url)).text();
const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1] ?? "";
const directive = (name: string) =>
  csp
    .split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `));

test("index.html blocks remote and inline scripts", () => {
  expect(csp).toContain("default-src 'none'");
  const scriptSrc = directive("script-src");
  expect(scriptSrc).toBeDefined();
  for (const banned of ["http", "https", "*", "'unsafe-inline'", "'unsafe-eval'"]) {
    expect(scriptSrc?.split(/\s+/).some((token) => token.includes(banned))).toBe(false);
  }
});

test("the webview reaches no network: media and fetches stay on the app's own files", () => {
  expect(directive("media-src")).toBe("media-src 'self' views:");
  // Electrobun's preload fetches each linked stylesheet; only the app's own files and the RPC socket.
  expect(directive("connect-src")).toBe("connect-src 'self' ws://127.0.0.1:*");
  for (const token of csp.split(/[\s;]+/)) expect(token).not.toMatch(/^(https?:|\*$|data:|blob:)/);
});

const sha256 = (text: string) =>
  `'sha256-${new Bun.CryptoHasher("sha256").update(text).digest("base64")}'`;

// Every <style> Electrobun's preload injects into the window, so none is blocked by style-src.
function preloadStyleTexts(preload: string): string[] {
  const texts: string[] = [];
  for (const m of preload.matchAll(/(?:textContent = |_CSS = )`([^`]*)`/g)) texts.push(m[1]!);
  for (const m of preload.matchAll(/createTextNode\("([^"]*)"\)/g)) texts.push(m[1]!);
  // A changed preload with interpolated CSS can't be hashed ahead of time.
  for (const text of texts) expect(text).not.toContain("${");
  const compat = preload.match(/DRAG_REGION_COMPATIBILITY_CSS = `([^`]*)`/)?.[1];
  expect(compat).toBeDefined();
  const region = /(^|[{;]\s*)(?:-webkit-app-region|app-region)(?=\s*:)/g;
  // Its drag-region mirror of that CSS: rewritten, then emptied and refilled in Chromium's own
  // serialization (one declaration per rule, the last one wins).
  texts.push(compat!.replace(region, "$1--electrobun-app-region"), "");
  let serialized = "";
  for (const m of compat!.matchAll(/([^{}]+?)\s*\{([^}]*)\}/g)) {
    const value = [...m[2]!.matchAll(/app-region:\s*([\w-]+)/g)].at(-1)?.[1];
    if (value)
      serialized += `${m[1]!.trim()} { --electrobun-app-region: ${value}; }
`;
  }
  texts.push(serialized);
  return texts;
}

test("style-src allows exactly the styles Electrobun's preload injects", async () => {
  const styleTokens = directive("style-src")?.split(/\s+/).slice(1) ?? [];
  expect(styleTokens[0]).toBe("'self'");
  // Written by `electrobun prepare` (run by `bun run typecheck`).
  const compiled = new URL(
    "../../../.hutch/devkit/api/preload/.generated/compiled.ts",
    import.meta.url,
  );
  const { preloadScript } = (await import(compiled.href)) as { preloadScript: string };
  const expected = new Set(preloadStyleTexts(preloadScript).map(sha256));
  expect(new Set(styleTokens.slice(1))).toEqual(expected);
});
