import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openJournal, type Journal } from "./journal";
import { createProjectStore, type ProjectStore } from "./projects";
import { createProviderNet, NetError } from "./provider-net";
import { PEXELS_KEY, PIXABAY_KEY, type Secrets } from "./secrets";
import { bestFile, createStock, parseStockId } from "./stock";
import { createStockTools } from "./stock-tools";
import type { VideoToolsContext } from "./video-shared";

const fixture = (name: string) =>
  JSON.parse(readFileSync(resolve(import.meta.dir, `fixtures/stock/${name}.json`), "utf8"));
const BYTES = new Uint8Array(4_000).map((_, i) => i % 251);

type Seen = { host: string; path: string; auth: string | null; query: URLSearchParams };
const seen: Seen[] = [];
let busy = 0;

function route(host: string, path: string, q: URLSearchParams, auth: string | null): Response {
  if (host === "api.pexels.com") {
    if (auth !== "px-key") return new Response("unauthorised", { status: 401 });
    if (path === "/videos/search") {
      if (q.get("query") === "busy" && ++busy === 1)
        return new Response("slow down", { status: 429, headers: { "retry-after": "0" } });
      return Response.json(fixture("pexels-videos"));
    }
    if (path === "/v1/search") return Response.json(fixture("pexels-photos"));
    if (path === "/videos/videos/1918465") return Response.json(fixture("pexels-video"));
    if (path === "/v1/photos/2014422") return Response.json(fixture("pexels-photo"));
    if (path === "/videos/videos/777") {
      const v = fixture("pexels-video");
      v.id = 777;
      v.video_files = [
        {
          file_type: "video/mp4",
          width: 1280,
          height: 720,
          link: "https://player.vimeo.com/x.mp4",
        },
      ];
      return Response.json(v);
    }
    return new Response("not found", { status: 404 });
  }
  if (host === "pixabay.com" && path.startsWith("/api/")) {
    if (q.get("key") !== "pb-key") return new Response("bad key", { status: 400 });
    const reply = fixture(path === "/api/videos/" ? "pixabay-videos" : "pixabay-images");
    const id = q.get("id");
    if (id) reply.hits = reply.hits.filter((h: { id: number }) => String(h.id) === id);
    return Response.json(reply);
  }
  if (["videos.pexels.com", "images.pexels.com", "cdn.pixabay.com", "pixabay.com"].includes(host))
    return new Response(BYTES);
  return new Response("not found", { status: 404 });
}

let server: ReturnType<typeof Bun.serve>;
let dir: string;
let journal: Journal;
let store: ProjectStore;
const lines: string[] = [];
const log = (line: string) => lines.push(line);
const probe = async (path: string) =>
  (path.endsWith(".mp4")
    ? { durationUs: 12_000_000, video: { width: 1920, height: 1080 }, audio: [] }
    : { durationUs: null, video: { width: 975, height: 1300 }, audio: [] }) as never;

const measureSound = async () => -14.2;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const [, host, ...rest] = url.pathname.split("/");
      const path = `/${rest.join("/")}`;
      const auth = req.headers.get("authorization");
      seen.push({ host: host!, path, auth, query: url.searchParams });
      return route(host!, path, url.searchParams, auth);
    },
  });
  dir = mkdtempSync(join(tmpdir(), "ummea-stock-"));
  journal = openJournal(":memory:");
  store = createProjectStore({ journal, projectsDir: dir, probe, measureSound, log });
});
afterAll(() => {
  server.stop(true);
  journal.close();
  rmSync(dir, { recursive: true, force: true });
});

// Rewrites https://<host>/<path> to the local server so the allowlist sees real provider URLs.
const localFetch = ((input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  return fetch(`http://127.0.0.1:${server.port}/${url.host}${url.pathname}${url.search}`, init);
}) as typeof fetch;

const secretsWith = (keys: Record<string, string>): Secrets => ({
  get: async (name) => keys[name] ?? null,
  set: async () => {},
  delete: async () => false,
});
const BOTH = { [PEXELS_KEY]: "px-key", [PIXABAY_KEY]: "pb-key" };
const makeStock = (keys: Record<string, string> = BOTH) =>
  createStock({
    net: createProviderNet({ log, fetch: localFetch, sleep: async () => {} }),
    secrets: secretsWith(keys),
    log,
  });

describe("stock search", () => {
  test("Pexels videos parse; non-usable records dropped; key in the header", async () => {
    seen.length = 0;
    const { results, failed } = await makeStock().search(" ocean ", "video", "pexels");
    expect(failed).toEqual([]);
    expect(results).toEqual([
      {
        id: "pexels:video:1918465",
        provider: "pexels",
        kind: "video",
        width: 3840,
        height: 2160,
        durationS: 12,
        previewUrl: expect.stringContaining("https://images.pexels.com/videos/1918465/"),
        creator: "Ruvim Miksanskiy",
        pageUrl: "https://www.pexels.com/video/ocean-waves-1918465/",
      },
      expect.objectContaining({ id: "pexels:video:3571264", width: 1080, height: 1920 }),
    ]);
    expect(seen[0]).toMatchObject({ path: "/videos/search", auth: "px-key" });
    expect(seen[0]!.query.get("query")).toBe("ocean");
    expect(seen[0]!.query.get("per_page")).toBe("10");
    expect(lines.some((l) => /^stock pexels search video 2 results in \d+ ms$/.test(l))).toBe(true);
    expect(lines.join("\n")).not.toContain("px-key");
  });

  test("Pexels photos and Pixabay images parse; Pixabay key in the query", async () => {
    const stock = makeStock();
    const photos = await stock.search("ocean", "photo", "pexels");
    expect(photos.results[0]).toMatchObject({
      id: "pexels:photo:2014422",
      width: 3024,
      height: 4032,
      durationS: null,
      creator: "Joey Farina",
    });
    seen.length = 0;
    const images = await stock.search("ocean", "photo", "pixabay");
    expect(images.results.map((r) => [r.id, r.width, r.height, r.creator, r.pageUrl])).toEqual([
      [
        "pixabay:photo:195893",
        4000,
        2250,
        "Josch13",
        "https://pixabay.com/photos/ocean-sea-195893/",
      ],
      [
        "pixabay:photo:73424",
        900,
        1200,
        "Free-Photos",
        "https://pixabay.com/photos/ocean-sea-73424/",
      ],
    ]);
    expect(seen[0]!.auth).toBeNull();
    expect(seen[0]!.query.get("key")).toBe("pb-key");
    expect(seen[0]!.query.get("safesearch")).toBe("true");
    expect(lines.join("\n")).not.toContain("pb-key");
  });

  test("Pixabay videos skip an empty large rendition", async () => {
    const { results } = await makeStock().search("ocean", "video", "pixabay");
    expect(results.map((r) => [r.id, r.width, r.height, r.durationS])).toEqual([
      ["pixabay:video:125", 3840, 2160, 12],
      ["pixabay:video:473", 1280, 720, 9],
    ]);
    expect(results[0]!.previewUrl).toEndWith("_large.jpg");
  });

  test("no provider: every saved key, interleaved and capped at 10", async () => {
    const both = await makeStock().search("ocean", "video");
    expect(both.results.map((r) => r.id)).toEqual([
      "pexels:video:1918465",
      "pixabay:video:125",
      "pexels:video:3571264",
      "pixabay:video:473",
    ]);
    const only = await makeStock({ [PIXABAY_KEY]: "pb-key" }).search("ocean", "video");
    expect(only.results.every((r) => r.provider === "pixabay")).toBe(true);
  });

  test("a provider failing in a mixed search is reported, not thrown", async () => {
    const { results, failed } = await makeStock({ ...BOTH, [PEXELS_KEY]: "wrong" }).search(
      "ocean",
      "video",
    );
    expect(results).toHaveLength(2);
    expect(failed).toEqual([{ provider: "pexels", reason: "status 401" }]);
  });

  test("missing keys", async () => {
    const none = makeStock({});
    await expect(none.search("ocean", "video", "pexels")).rejects.toThrow(
      "No Pexels key saved. Add one in Settings.",
    );
    await expect(none.search("ocean", "photo", "pixabay")).rejects.toThrow(
      "No Pixabay key saved. Add one in Settings.",
    );
    await expect(none.search("ocean", "video")).rejects.toThrow("No Pexels or Pixabay key saved");
  });

  test("a 429 is retried and the search succeeds", async () => {
    busy = 0;
    const { results } = await makeStock().search("busy", "video", "pexels");
    expect(busy).toBe(2);
    expect(results).toHaveLength(2);
    expect(lines.some((l) => l.startsWith("net pexels 429, retry 2"))).toBe(true);
  });

  test("search text must be 1 to 100 characters", async () => {
    const stock = makeStock();
    await expect(stock.search("  ", "video")).rejects.toThrow("1 to 100");
    await expect(stock.search("x".repeat(101), "video")).rejects.toThrow("1 to 100");
  });
});

describe("best file", () => {
  const f = (width: number, height: number, url = `https://x/${width}x${height}`) => ({
    url,
    width,
    height,
  });
  const files = [f(3840, 2160), f(1920, 1080), f(1280, 720), f(640, 360)];

  test("largest at or under the project size, either orientation", () => {
    expect(bestFile(files, 1920, 1080)).toEqual(f(1920, 1080));
    expect(bestFile(files, 1080, 1920)).toEqual(f(1920, 1080));
    expect(bestFile(files, 1280, 720)).toEqual(f(1280, 720));
    expect(bestFile([f(1080, 1920), f(540, 960)], 1920, 1080)).toEqual(f(1080, 1920));
  });

  test("none fit: the smallest; ties break on URL", () => {
    expect(bestFile(files, 320, 180)).toEqual(f(640, 360));
    const tie = [f(1280, 720, "https://x/b"), f(1280, 720, "https://x/a")];
    expect(bestFile(tie, 1920, 1080)!.url).toBe("https://x/a");
    expect(bestFile([...tie].reverse(), 1920, 1080)!.url).toBe("https://x/a");
    expect(bestFile([], 1920, 1080)).toBeNull();
  });
});

describe("stock fetch", () => {
  test("bad ids are rejected before any request", async () => {
    const stock = makeStock();
    const target = {
      journal,
      projectId: "x",
      projectFolder: dir,
      probe,
      measureSound,
      actor: "agent",
    } as const;
    seen.length = 0;
    for (const id of [
      "pexels:video:",
      "pexels:clip:1",
      "flickr:photo:1",
      "pexels:video:1a",
      `pixabay:video:${"1".repeat(21)}`,
    ])
      await expect(stock.fetch(id, target)).rejects.toThrow("Bad stock id");
    expect(seen).toEqual([]);
    expect(parseStockId("pixabay:photo:42")).toEqual({
      provider: "pixabay",
      kind: "photo",
      num: "42",
    });
  });

  test("downloads the best file, imports it with its source, one undoable step, then reuses", async () => {
    const made = store.create("Stock");
    const stock = makeStock();
    const target = {
      journal,
      projectId: made.project.id,
      projectFolder: made.folder,
      probe,
      measureSound,
      actor: "agent",
    } as const;
    seen.length = 0;
    const first = await stock.fetch("pixabay:video:125", target);
    expect(first).toMatchObject({ revision: 1, width: 1920, height: 1080, failed: [] });
    expect(seen.map((s) => s.host + s.path)).toEqual([
      "pixabay.com/api/videos/",
      "cdn.pixabay.com/video/2015/08/08/125-135736646_medium.mp4",
    ]);
    expect(readdirSync(join(made.folder, "media"))).toEqual(["pixabay-video-125.mp4"]);
    const [asset] = journal.load(made.project.id).project.assets;
    expect(asset).toMatchObject({
      media: "video",
      durationUs: 12_000_000,
      source: {
        provider: "pixabay",
        id: "125",
        pageUrl: "https://pixabay.com/videos/id-125/",
        creator: "Coverr-Free-Footage",
        licence: "Pixabay Content License",
      },
    });
    expect(journal.history(made.project.id).at(-1)).toMatchObject({ actor: "agent" });
    expect(
      lines.some((l) => /^stock fetch pixabay:video:125 1920x1080 in \d+\.\d s$/.test(l)),
    ).toBe(true);

    seen.length = 0;
    const again = await stock.fetch("pixabay:video:125", target);
    expect(again).toMatchObject({ revision: 1, added: [] });
    expect(again.reused.map((a) => a.id)).toEqual([asset!.id]);
    expect(seen.map((s) => s.host)).toEqual(["pixabay.com"]);

    expect(journal.undo(made.project.id, 1).project.assets).toEqual([]);
  });

  test("Pexels: the largest mp4 that fits; a photo larger than the project uses large2x", async () => {
    const made = store.create("Pexels");
    const stock = makeStock();
    const target = {
      journal,
      projectId: made.project.id,
      projectFolder: made.folder,
      probe,
      measureSound,
      actor: "user",
    } as const;
    seen.length = 0;
    const video = await stock.fetch("pexels:video:1918465", target);
    expect([video.width, video.height]).toEqual([1920, 1080]);
    expect(seen[1]!.path).toBe("/video-files/1918465/1918465-hd_1920_1080_25fps.mp4");
    const photo = await stock.fetch("pexels:photo:2014422", target);
    expect([photo.width, photo.height]).toEqual([975, 1300]);
    expect(seen.at(-1)!.query.get("dpr")).toBe("2");
    expect(readdirSync(join(made.folder, "media")).sort()).toEqual([
      "pexels-photo-2014422.jpeg",
      "pexels-video-1918465.mp4",
    ]);
    expect(journal.load(made.project.id).project.assets[1]!.source).toMatchObject({
      licence: "Pexels License",
      creator: "Joey Farina",
    });
  });

  test("a file only on a host outside the allowlist fails with nothing written", async () => {
    const made = store.create("Foreign");
    const target = {
      journal,
      projectId: made.project.id,
      projectFolder: made.folder,
      probe,
      measureSound,
      actor: "agent",
    } as const;
    const error = await makeStock()
      .fetch("pexels:video:777", target)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NetError);
    expect((error as NetError).code).toBe("host_not_allowed");
    expect(existsSync(join(made.folder, "media"))).toBe(false);
    expect(journal.load(made.project.id).project.assets).toEqual([]);
  });

  test("an unreadable download is removed and reported; a missing key fails before any request", async () => {
    const made = store.create("Unreadable");
    const target = {
      journal,
      projectId: made.project.id,
      projectFolder: made.folder,
      measureSound,
      probe: async () => {
        throw new Error("no streams");
      },
      actor: "agent",
    } as const;
    await expect(makeStock().fetch("pixabay:video:125", target)).rejects.toThrow(
      "pixabay:video:125 downloaded but could not be imported: no streams",
    );
    expect(readdirSync(join(made.folder, "media"))).toEqual([]);
    seen.length = 0;
    await expect(makeStock({}).fetch("pexels:video:1", target)).rejects.toThrow(
      "No Pexels key saved",
    );
    expect(seen).toEqual([]);
  });

  test("an unknown item says so", async () => {
    const made = store.create("Gone");
    const target = {
      journal,
      projectId: made.project.id,
      projectFolder: made.folder,
      probe,
      measureSound,
      actor: "agent",
    } as const;
    await expect(makeStock().fetch("pexels:video:5", target)).rejects.toThrow("was not found");
    await expect(makeStock().fetch("pixabay:photo:5", target)).rejects.toThrow("was not found");
  });
});

describe("stock tools", () => {
  const signal = new AbortController().signal;
  const toolsFor = (
    stock: ReturnType<typeof makeStock> | undefined,
    projectId = "x",
    folder = dir,
  ) => {
    const ctx: VideoToolsContext = {
      journal,
      projectId,
      runId: "run-stock",
      appDataDir: dir,
      toolsDir: dir,
      cacheDir: dir,
      getKey: async () => null,
      log,
      projectFolder: folder,
      ...(stock ? { stock } : {}),
    };
    const [search, fetchTool] = createStockTools(ctx, {
      probeFor: () => probe,
      soundFor: () => measureSound,
    });
    return { search: search!, fetchTool: fetchTool! };
  };
  const text = (r: unknown) => (typeof r === "string" ? r : (r as { content: string }).content);

  test("search_stock: compact lines, capped, no URLs; minDurationS drops short videos", async () => {
    const { search } = toolsFor(makeStock());
    const all = text(await search.execute({ query: "ocean", kind: "video" }, { signal }));
    const rows = all.split("\n");
    expect(rows.length).toBeLessThanOrEqual(10);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toBe("pexels:video:1918465 3840x2160 12 s by Ruvim Miksanskiy");
    expect(all).not.toContain("https://");
    const long = text(
      await search.execute({ query: "ocean", kind: "video", minDurationS: 10 }, { signal }),
    );
    expect(long).toContain("pixabay:video:125");
    expect(long).not.toContain("pixabay:video:473");
  });

  test("search_stock: minDurationS keeps photos, which have no duration", async () => {
    const { search } = toolsFor(makeStock());
    const out = text(
      await search.execute({ query: "ocean", kind: "photo", minDurationS: 10 }, { signal }),
    );
    expect(out).not.toContain("No results.");
    expect(out).toContain("pexels:photo:2014422");
    expect(out).toContain("pixabay:photo:195893");
  });

  test("fetch_stock imports in one agent step with a credit line; undo removes it", async () => {
    const made = store.create("Stock tools");
    const { fetchTool } = toolsFor(makeStock(), made.project.id, made.folder);
    const before = journal.history(made.project.id).length;
    const out = text(await fetchTool.execute({ id: "pixabay:video:125" }, { signal }));
    const [asset] = journal.load(made.project.id).project.assets;
    expect(out).toStartWith(
      `Asset ${asset!.id} pixabay-video-125.mp4 video 1920x1080 12 s, own sound -14.2 LUFS.`,
    );
    expect(out).toContain(
      "Credit: Video by Coverr-Free-Footage on Pixabay (Pixabay Content License) https://pixabay.com/videos/id-125/",
    );
    const steps = journal.history(made.project.id).slice(before);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ actor: "agent", runId: "run-stock" });
    expect(journal.undo(made.project.id, 1).project.assets).toEqual([]);
  });

  test("missing keys or no stock: a plain error result, not a crash", async () => {
    const none = toolsFor(makeStock({}));
    const fetched = await none.fetchTool.execute({ id: "pexels:video:1" }, { signal });
    expect(fetched).toEqual({
      content: "No Pexels key saved. Add one in Settings.",
      isError: true,
    });
    const searched = await none.search.execute({ query: "ocean", kind: "photo" }, { signal });
    expect(searched).toMatchObject({ isError: true });
    expect(text(searched)).toContain("No Pexels or Pixabay key saved");
    const off = toolsFor(undefined);
    expect(text(await off.search.execute({ query: "ocean", kind: "photo" }, { signal }))).toContain(
      "isn't set up",
    );
    expect(await off.fetchTool.execute({ id: "pexels:video:1" }, { signal })).toMatchObject({
      isError: true,
    });
  });
});
