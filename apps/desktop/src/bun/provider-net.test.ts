import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import desktopPackage from "../../package.json";
import { NetError, createProviderNet, redactUrl } from "./provider-net";

type Seen = { host: string; path: string; ua: string | null; auth: string | null; query: string };
const seen: Seen[] = [];
const inFlight = new Map<string, number>();
const maxInFlight = new Map<string, number>();
let maxTotal = 0;
const counters = new Map<string, number>();
const bump = (name: string) => {
  const n = (counters.get(name) ?? 0) + 1;
  counters.set(name, n);
  return n;
};
const BYTES = new Uint8Array(70_000).map((_, i) => i % 251);

// Paths name the behaviour; hosts arrive as the first path segment (see localFetch).
async function route(host: string, path: string, req: Request): Promise<Response> {
  const name = path.split("?")[0]!;
  if (name === "/ok") return Response.json({ ok: true });
  if (name === "/echo")
    return Response.json({
      method: req.method,
      type: req.headers.get("content-type"),
      body: await req.text(),
    });
  if (name === "/to-ip")
    return new Response(null, { status: 302, headers: { location: "https://127.0.0.1/file.mp4" } });
  if (name === "/to-cdn")
    return new Response(null, {
      status: 302,
      headers: { location: "https://videos.pexels.com/file.mp4" },
    });
  if (name === "/to-evil")
    return new Response(null, { status: 302, headers: { location: "https://evil.example/x" } });
  if (name.startsWith("/loop"))
    return new Response(null, {
      status: 302,
      headers: { location: `/loop${Number(name.slice(5) || 0) + 1}` },
    });
  if (name === "/busy-then-ok")
    return bump(`${host}${name}`) === 1
      ? new Response("slow down", { status: 429, headers: { "retry-after": "0" } })
      : Response.json({ ok: true });
  if (name === "/unavailable") return new Response("down", { status: 503 });
  if (name === "/far")
    return new Response("later", { status: 429, headers: { "retry-after": "120" } });
  if (name === "/slow-ok") {
    await Bun.sleep(10);
    return Response.json({ ok: true });
  }
  if (name === "/file.mp4" || name === "/clip.mp4") return new Response(BYTES);
  if (name === "/gzip") {
    const packed = Bun.gzipSync(JSON.stringify({ text: "x".repeat(5000) }));
    return new Response(packed, {
      headers: {
        "content-encoding": "gzip",
        "content-length": String(packed.byteLength),
        "content-type": "application/json",
      },
    });
  }
  if (name === "/stall")
    return new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(BYTES.slice(0, 1000));
        },
        pull: () => new Promise(() => {}),
      }),
    );
  return new Response("not found", { status: 404 });
}

let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const [, host, ...rest] = url.pathname.split("/");
      const path = `/${rest.join("/")}`;
      seen.push({
        host: host!,
        path,
        ua: req.headers.get("user-agent"),
        auth: req.headers.get("authorization"),
        query: url.search,
      });
      const now = (inFlight.get(host!) ?? 0) + 1;
      inFlight.set(host!, now);
      maxInFlight.set(host!, Math.max(maxInFlight.get(host!) ?? 0, now));
      maxTotal = Math.max(
        maxTotal,
        [...inFlight.values()].reduce((a, b) => a + b, 0),
      );
      try {
        return await route(host!, path + url.search, req);
      } finally {
        inFlight.set(host!, inFlight.get(host!)! - 1);
      }
    },
  });
});
afterAll(() => server.stop(true));

// Rewrites https://<host>/<path> to the local server so the policy sees real provider URLs.
const localFetch = ((input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.pathname === "/truncated")
    return Promise.resolve(new Response("short", { headers: { "content-length": "100" } }));
  return fetch(`http://127.0.0.1:${server.port}/${url.host}${url.pathname}${url.search}`, init);
}) as typeof fetch;

const setup = (sleep?: (ms: number, signal: AbortSignal) => Promise<void>) => {
  const logs: string[] = [];
  const waits: number[] = [];
  const net = createProviderNet({
    log: (line) => logs.push(line),
    fetch: localFetch,
    sleep:
      sleep ??
      (async (ms) => {
        waits.push(ms);
      }),
  });
  return { net, logs, waits };
};
const failure = async (p: Promise<unknown>) => {
  const error = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(NetError);
  return error as NetError;
};

test("an allowed request sends the ummea User-Agent and the header credential", async () => {
  seen.length = 0;
  const { net, logs } = setup();
  const out = await net.request("pexels", "https://api.pexels.com/ok?query=x", {
    credential: { header: "authorization", value: "pexels-secret" },
  });
  expect(out).toEqual({ status: 200, text: '{"ok":true}' });
  expect(seen[0]).toMatchObject({
    host: "api.pexels.com",
    ua: `ummea/${desktopPackage.version}`,
    auth: "pexels-secret",
  });
  expect(logs[0]).toMatch(/^net pexels GET https:\/\/api\.pexels\.com\/ok\?query=x 200 in \d+ ms$/);
});

test("other hosts, http, other ports and user info are refused before any request", async () => {
  seen.length = 0;
  const { net } = setup();
  const cases: [string, NetError["code"]][] = [
    ["https://evil.example/ok", "host_not_allowed"],
    ["https://api.pexels.com.evil.example/ok", "host_not_allowed"],
    ["https://cdn.pixabay.com/ok", "host_not_allowed"],
    ["http://api.pexels.com/ok", "insecure_url"],
    ["https://api.pexels.com:8443/ok", "host_not_allowed"],
    ["https://user:pw@api.pexels.com/ok", "insecure_url"],
    ["not a url", "insecure_url"],
  ];
  for (const [url, code] of cases)
    expect((await failure(net.request("pexels", url))).code, url).toBe(code);
  expect(seen).toEqual([]);
});

test("a redirect to an allowed CDN is followed without the credential", async () => {
  seen.length = 0;
  const { net } = setup();
  const out = await net.request("pexels", "https://api.pexels.com/to-cdn", {
    credential: { header: "authorization", value: "pexels-secret" },
  });
  expect(out.status).toBe(200);
  expect(seen.map((s) => [s.host, s.auth])).toEqual([
    ["api.pexels.com", "pexels-secret"],
    ["videos.pexels.com", null],
  ]);
});

test("a redirect to a foreign host is refused on that hop", async () => {
  seen.length = 0;
  const { net } = setup();
  const error = await failure(net.request("pexels", "https://api.pexels.com/to-evil"));
  expect(error.code).toBe("host_not_allowed");
  expect(seen.map((s) => s.host)).toEqual(["api.pexels.com"]);
});

test("more than 5 redirects fail", async () => {
  seen.length = 0;
  const { net } = setup();
  const error = await failure(net.request("kie", "https://api.kie.ai/loop"));
  expect(error.code).toBe("too_many_redirects");
  expect(seen).toHaveLength(6);
});

test("429 with Retry-After 0 is retried once and succeeds", async () => {
  const { net, waits, logs } = setup();
  const out = await net.request("kie", "https://api.kie.ai/busy-then-ok");
  expect(out.status).toBe(200);
  expect(waits).toEqual([0]);
  expect(logs[0]).toBe("net kie 429, retry 2 in 0 ms");
});

test("503 without Retry-After waits 1 s then 2 s, then fails after 3 tries", async () => {
  seen.length = 0;
  const { net, waits, logs } = setup();
  const error = await failure(net.request("pixabay", "https://pixabay.com/unavailable"));
  expect([error.code, error.status]).toEqual(["status", 503]);
  expect(waits).toEqual([1000, 2000]);
  expect(seen).toHaveLength(3);
  expect(logs.at(-1)).toMatch(/^net pixabay failed: status 503 in \d+ ms$/);
});

test("a Retry-After past the 30 s cap fails at once", async () => {
  seen.length = 0;
  const { net, waits } = setup();
  const error = await failure(net.request("pixabay", "https://pixabay.com/far"));
  expect(error.status).toBe(429);
  expect(waits).toEqual([]);
  expect(seen).toHaveLength(1);
});

test("one request at a time per host, while different hosts overlap", async () => {
  maxInFlight.clear();
  maxTotal = 0;
  const { net } = setup();
  await Promise.all([
    net.request("pexels", "https://api.pexels.com/slow-ok"),
    net.request("pexels", "https://api.pexels.com/slow-ok"),
    net.request("pexels", "https://api.pexels.com/slow-ok"),
    net.request("pixabay", "https://pixabay.com/slow-ok"),
  ]);
  expect(maxInFlight.get("api.pexels.com")).toBe(1);
  expect(maxTotal).toBe(2);
});

test("cancelling during a retry wait gives cancelled", async () => {
  const controller = new AbortController();
  const { net } = setup((_ms, signal) => {
    controller.abort();
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve()));
  });
  const error = await failure(
    net.request("pixabay", "https://pixabay.com/unavailable", { signal: controller.signal }),
  );
  expect(error.code).toBe("cancelled");
});

const tmp = mkdtempSync(join(tmpdir(), "ummea-net-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

test("a gzip-compressed answer is read whole, not reported as truncated", async () => {
  const { net } = setup();
  const out = await net.request("pexels", "https://api.pexels.com/gzip");
  expect(JSON.parse(out.text)).toEqual({ text: "x".repeat(5000) });
});

test("a download lands with the exact bytes under the project's media folder", async () => {
  const { net, logs } = setup();
  const out = await net.download("pexels", "https://api.pexels.com/to-cdn", {
    projectFolder: tmp,
    name: "clip.mp4",
    credential: { header: "authorization", value: "pexels-secret" },
  });
  expect(out.path).toBe(join(tmp, "media", "clip.mp4"));
  expect(out.bytes).toBe(BYTES.length);
  expect(new Uint8Array(readFileSync(out.path))).toEqual(BYTES);
  expect(readdirSync(join(tmp, "media"))).toEqual(["clip.mp4"]);
  expect(logs.at(-1)).toMatch(/^net pexels download 0\.1 MB to media\/clip\.mp4 in \d+ ms$/);
});

test("a cancelled or truncated download leaves no file behind", async () => {
  const folder = mkdtempSync(join(tmp, "p-"));
  const { net } = setup();
  const controller = new AbortController();
  const stalled = net.download("pixabay", "https://cdn.pixabay.com/stall", {
    projectFolder: folder,
    name: "stall.mp4",
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 30);
  expect((await failure(stalled)).code).toBe("cancelled");
  const truncated = await failure(
    net.download("pixabay", "https://cdn.pixabay.com/truncated", {
      projectFolder: folder,
      name: "short.mp4",
    }),
  );
  expect(truncated.code).toBe("network");
  expect(readdirSync(join(folder, "media"))).toEqual([]);
});

test("a download name must be a plain file name", async () => {
  seen.length = 0;
  const { net } = setup();
  for (const name of ["../x", "a/b.mp4", "a\\b.mp4", ".hidden", "clip.mp4.part", ""])
    expect(
      (
        await failure(
          net.download("pexels", "https://videos.pexels.com/file.mp4", {
            projectFolder: tmp,
            name,
          }),
        )
      ).code,
      name,
    ).toBe("bad_name");
  expect(seen).toEqual([]);
  expect(existsSync(join(tmp, "x"))).toBe(false);
});

test("Pixabay's query key never reaches a log line or error", async () => {
  seen.length = 0;
  const key = "pixabay-[REDACTED]";
  const { net, logs } = setup();
  const credential = { query: "key", value: key };
  await net.request("pixabay", "https://pixabay.com/ok?q=cats", { credential });
  expect(new URLSearchParams(seen[0]!.query).get("key")).toBe(key);
  const error = await failure(
    net.request("pixabay", "https://pixabay.com/missing", { credential }),
  );
  expect(error.status).toBe(404);
  await net.download("pixabay", "https://pixabay.com/file.mp4", {
    projectFolder: tmp,
    name: "pix.mp4",
    credential,
  });
  expect(logs.length).toBeGreaterThanOrEqual(3);
  for (const text of [...logs, error.message]) expect(text).not.toContain(key);
  expect(redactUrl(`https://u:p@pixabay.com/api/?key=${key}&q=a&token=t#frag`)).toBe(
    "https://pixabay.com/api/?q=a",
  );
});

test("a POST sends the JSON body and content type, and logs its method", async () => {
  const { net, logs } = setup();
  const out = await net.request("kie", "https://api.kie.ai/echo", {
    method: "POST",
    json: { model: "m", input: { prompt: "hi" } },
  });
  expect(JSON.parse(out.text)).toEqual({
    method: "POST",
    type: "application/json",
    body: '{"model":"m","input":{"prompt":"hi"}}',
  });
  expect(logs[0]).toMatch(/^net kie POST https:\/\/api\.kie\.ai\/echo 200 in \d+ ms$/);
});

test("a redirect answer to a POST fails instead of being followed", async () => {
  seen.length = 0;
  const { net } = setup();
  const error = await failure(
    net.request("pexels", "https://api.pexels.com/to-cdn", { method: "POST", json: {} }),
  );
  expect([error.code, error.status]).toEqual(["status", 302]);
  expect(seen).toHaveLength(1);
});

test("kie-files takes any public https host, without a credential", async () => {
  seen.length = 0;
  const folder = mkdtempSync(join(tmp, "k-"));
  const { net } = setup();
  const out = await net.download("kie-files", "https://tempfile.1f6cxyz.example/file.mp4", {
    projectFolder: folder,
    name: "kie.mp4",
  });
  expect(out.bytes).toBe(BYTES.length);
  expect(seen.map((s) => [s.host, s.auth])).toEqual([["tempfile.1f6cxyz.example", null]]);
  const keyed = await failure(
    net.request("kie-files", "https://tempfile.example/ok", {
      credential: { header: "authorization", value: "Bearer k" },
    }),
  );
  expect(keyed.code).toBe("insecure_url");
  expect(seen).toHaveLength(1);
});

test("kie-files refuses IPs, localhost, http and bare hosts, also on a redirect", async () => {
  seen.length = 0;
  const { net } = setup();
  const cases: [string, NetError["code"]][] = [
    ["https://127.0.0.1/ok", "host_not_allowed"],
    ["https://0x7f.1/ok", "host_not_allowed"],
    ["https://[::1]/ok", "host_not_allowed"],
    ["https://localhost/ok", "host_not_allowed"],
    ["https://localhost./ok", "host_not_allowed"],
    ["https://files.localhost/ok", "host_not_allowed"],
    ["https://intranet/ok", "host_not_allowed"],
    ["https://files.example:8443/ok", "host_not_allowed"],
    ["http://files.example/ok", "insecure_url"],
  ];
  for (const [url, code] of cases)
    expect((await failure(net.request("kie-files", url))).code, url).toBe(code);
  expect(seen).toEqual([]);
  const hop = await failure(net.request("kie-files", "https://files.example/to-ip"));
  expect(hop.code).toBe("host_not_allowed");
  expect(seen.map((s) => s.host)).toEqual(["files.example"]);
});

test("cancelling while queued on the host gate gives cancelled, not sent", async () => {
  seen.length = 0;
  const { net } = setup();
  const busy = net.request("kie", "https://api.kie.ai/slow-ok");
  const controller = new AbortController();
  const queued = net.request("kie", "https://api.kie.ai/ok", { signal: controller.signal });
  controller.abort();
  const error = await failure(queued);
  expect([error.code, error.sent]).toEqual(["cancelled", false]);
  await busy;
  expect(seen.map((s) => s.path)).toEqual(["/slow-ok"]);
});

test("cancelling during a retry wait after a 503 is not sent; during the fetch it is", async () => {
  const waiting = new AbortController();
  const { net } = setup((_ms, signal) => {
    waiting.abort();
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve()));
  });
  const retry = await failure(
    net.request("pixabay", "https://pixabay.com/unavailable", { signal: waiting.signal }),
  );
  expect([retry.code, retry.sent]).toEqual(["cancelled", false]);

  const during = new AbortController();
  const slow = net.request("kie", "https://api.kie.ai/slow-ok", { signal: during.signal });
  await Bun.sleep(2);
  during.abort();
  const error = await failure(slow);
  expect([error.code, error.sent]).toEqual(["cancelled", true]);
});

const stubNet = (make: () => Response) =>
  createProviderNet({ log: () => {}, fetch: (async () => make()) as unknown as typeof fetch });
const chunks = (...parts: number[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const n of parts) c.enqueue(new Uint8Array(n));
      c.close();
    },
  });

test("a declared Content-Length over the limit fails before reading the body", async () => {
  let pulled = false;
  // highWaterMark 0: the stream only pulls when someone reads it.
  const body = new ReadableStream<Uint8Array>(
    { pull: () => void (pulled = true) },
    { highWaterMark: 0 },
  );
  const net = stubNet(() => new Response(body, { headers: { "content-length": "500" } }));
  const error = await failure(
    net.request("pexels", "https://api.pexels.com/big", { maxBytes: 100 }),
  );
  expect(error.code).toBe("too_large");
  expect(error.message).toBe("too large (over 100 bytes)");
  expect(pulled).toBe(false);
});

test("an identity Content-Encoding still checks the declared length", async () => {
  const net = stubNet(
    () =>
      new Response(chunks(10), {
        headers: { "content-encoding": " Identity ", "content-length": "20" },
      }),
  );
  const error = await failure(net.request("pexels", "https://api.pexels.com/short"));
  expect(error.message).toBe("truncated: got 10 of 20 bytes");
});

test("a body that streams past the limit fails and cancels the stream", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull: (c) => c.enqueue(new Uint8Array(60)),
    cancel: () => void (cancelled = true),
  });
  const net = stubNet(() => new Response(body));
  const error = await failure(
    net.request("pexels", "https://api.pexels.com/endless", { maxBytes: 100 }),
  );
  expect(error.code).toBe("too_large");
  expect(cancelled).toBe(true);
});

test("a body exactly at the limit is accepted", async () => {
  const net = stubNet(() => new Response(chunks(60, 40)));
  const out = await net.request("pexels", "https://api.pexels.com/exact", { maxBytes: 100 });
  expect(out.text.length).toBe(100);
});

test("a stream that errors mid-body gives connection lost", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array(5));
    },
    pull: (c) => c.error(new Error("socket reset")),
  });
  const net = stubNet(() => new Response(body));
  const error = await failure(net.request("pexels", "https://api.pexels.com/reset"));
  expect(error.code).toBe("network");
  expect(error.message).toBe("connection lost");
});

test("an answer with no body reads as empty", async () => {
  const net = stubNet(() => new Response(null, { status: 204 }));
  expect(await net.request("pexels", "https://api.pexels.com/none")).toEqual({
    status: 204,
    text: "",
  });
});

test("an error reply's start is kept only when asked, without the key or links; each try is told", async () => {
  const replies = [
    new Response("busy", { status: 503 }),
    new Response(`no: top-secret at https://a.example/x?sig=1 ${"y".repeat(9000)}`, {
      status: 400,
    }),
    new Response("no", { status: 400 }),
  ];
  const logs: string[] = [];
  const net = createProviderNet({
    log: (line) => logs.push(line),
    fetch: (async () => replies.shift()!) as unknown as typeof fetch,
    sleep: async () => {},
  });
  const sent: boolean[] = [];
  const post = (more: object) =>
    net
      .request("elevenlabs", "https://api.elevenlabs.io/v1/music", {
        method: "POST",
        credential: { header: "xi-api-key", value: "top-secret" },
        ...more,
      })
      .then(
        () => null,
        (e: unknown) => e as NetError,
      );
  const error = (await post({ errorDetail: true, onSent: (s: boolean) => sent.push(s) }))!;
  expect(sent).toEqual([true, false, true]);
  expect(error.status).toBe(400);
  expect(error.detail).toStartWith("no: [key] at [url] ");
  expect(error.detail!.length).toBeLessThanOrEqual(4096);
  expect(error.message).toBe("status 400");
  expect((await post({}))!.detail).toBeUndefined();
  expect(logs.join("\n")).not.toContain("secret");
});
