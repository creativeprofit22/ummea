// Pexels and Pixabay search and download. Mechanics after supa-video-produzah rights/src/providers
// (pexels.rs, pixabay.rs): lookup URLs, numeric ids, best video file. Records the source for credit.
import { existsSync, rmSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { resolveSequence, type AssetSource } from "@ummea/core";
import type { MediaImported } from "../shared/rpc-schema";
import type { MeasureSound } from "./clip-sound";
import type { Actor, Journal } from "./journal";
import { importMedia, type Probe } from "./projects";
import { NetError, PROVIDER_HOSTS, type Credential, type ProviderNet } from "./provider-net";
import { PEXELS_KEY, PIXABAY_KEY, type Secrets } from "./secrets";

export type StockProvider = "pexels" | "pixabay";
export type StockKind = "photo" | "video";
export type StockResult = {
  id: string;
  provider: StockProvider;
  kind: StockKind;
  width: number;
  height: number;
  durationS: number | null;
  previewUrl: string | null;
  creator: string;
  pageUrl: string;
};
export type StockFile = { url: string; width: number; height: number };
type Item = StockResult & { files: StockFile[] };

export type FetchTarget = {
  journal: Journal;
  projectId: string;
  projectFolder: string;
  probe: Probe;
  measureSound: MeasureSound;
  actor: Actor;
  runId?: string;
  signal?: AbortSignal;
};
export type StockFetched = MediaImported & { width: number; height: number };

const PROVIDERS: readonly StockProvider[] = ["pexels", "pixabay"];
const LABEL: Record<StockProvider, string> = { pexels: "Pexels", pixabay: "Pixabay" };
const KEY: Record<StockProvider, string> = { pexels: PEXELS_KEY, pixabay: PIXABAY_KEY };
const LICENCE: Record<StockProvider, string> = {
  pexels: "Pexels License",
  pixabay: "Pixabay Content License",
};
const PER_PROVIDER = 10;
const MAX_RESULTS = 10;
const ID = /^(pexels|pixabay):(photo|video):(\d{1,20})$/;
// Pexels large2x is sized to fit 940x650 at 2x; the real size is only known after the probe.
const LARGE2X_BOX = [1880, 1300] as const;
const PIXABAY_LARGE_BOX = [1280, 1280] as const;
const FALLBACK_SIZE = { width: 1920, height: 1080 };

// Provider replies are untyped JSON.
type Json = any;
const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : null);
const dim = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : null);
const httpsUrl = (v: unknown, max = 2000) => {
  const s = str(v);
  if (!s || s.length > max) return null;
  try {
    return new URL(s).protocol === "https:" ? s : null;
  } catch {
    return null;
  }
};
const pageUrl = (v: unknown) => httpsUrl(v, 500);
const creatorOf = (v: unknown) => (str(v) ?? "").slice(0, 200);

function fitBox(width: number, height: number, [bw, bh]: readonly [number, number]) {
  const scale = Math.min(bw / width, bh / height, 1);
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export function parseStockId(id: string) {
  const match = id.match(ID);
  if (!match)
    throw new Error(
      `Bad stock id "${id.slice(0, 80)}"; use an id from search, like pexels:video:123.`,
    );
  return { provider: match[1] as StockProvider, kind: match[2] as StockKind, num: match[3]! };
}

function pexelsVideo(r: Json): Item | null {
  const num = dim(r?.id);
  const page = pageUrl(r?.url);
  const width = dim(r?.width);
  const height = dim(r?.height);
  if (!num || !page || !width || !height) return null;
  const files: StockFile[] = [];
  for (const f of Array.isArray(r.video_files) ? r.video_files : []) {
    const url = httpsUrl(f?.link);
    const w = dim(f?.width);
    const h = dim(f?.height);
    if (f?.file_type === "video/mp4" && url && w && h) files.push({ url, width: w, height: h });
  }
  if (files.length === 0) return null;
  return {
    id: `pexels:video:${num}`,
    provider: "pexels",
    kind: "video",
    width,
    height,
    durationS: typeof r.duration === "number" ? r.duration : null,
    previewUrl: httpsUrl(r.image),
    creator: creatorOf(r.user?.name),
    pageUrl: page,
    files,
  };
}

function pexelsPhoto(r: Json): Item | null {
  const num = dim(r?.id);
  const page = pageUrl(r?.url);
  const width = dim(r?.width);
  const height = dim(r?.height);
  const original = httpsUrl(r?.src?.original);
  if (!num || !page || !width || !height || !original) return null;
  const files: StockFile[] = [{ url: original, width, height }];
  const large = httpsUrl(r.src.large2x);
  if (large) files.push({ url: large, ...fitBox(width, height, LARGE2X_BOX) });
  return {
    id: `pexels:photo:${num}`,
    provider: "pexels",
    kind: "photo",
    width,
    height,
    durationS: null,
    previewUrl: httpsUrl(r.src.medium),
    creator: creatorOf(r.photographer),
    pageUrl: page,
    files,
  };
}

function pixabayHit(r: Json, kind: StockKind): Item | null {
  const num = dim(r?.id);
  const page = pageUrl(r?.pageURL);
  if (!num || !page) return null;
  const files: StockFile[] = [];
  let preview: string | null = null;
  if (kind === "video") {
    for (const size of ["large", "medium", "small", "tiny"]) {
      const v = r.videos?.[size];
      const url = httpsUrl(v?.url);
      const w = dim(v?.width);
      const h = dim(v?.height);
      if (!url || !w || !h) continue;
      files.push({ url, width: w, height: h });
      preview ??= httpsUrl(v.thumbnail);
    }
  } else {
    const url = httpsUrl(r.largeImageURL);
    const w = dim(r.imageWidth);
    const h = dim(r.imageHeight);
    if (url && w && h) files.push({ url, ...fitBox(w, h, PIXABAY_LARGE_BOX) });
    preview = httpsUrl(r.previewURL);
  }
  const top = files[0];
  if (!top) return null;
  return {
    id: `pixabay:${kind}:${num}`,
    provider: "pixabay",
    kind,
    width: kind === "photo" ? r.imageWidth : top.width,
    height: kind === "photo" ? r.imageHeight : top.height,
    durationS: kind === "video" && typeof r.duration === "number" ? r.duration : null,
    previewUrl: preview,
    creator: creatorOf(r.user),
    pageUrl: page,
    files,
  };
}

const parseOne = (provider: StockProvider, kind: StockKind, record: Json) =>
  provider === "pixabay"
    ? pixabayHit(record, kind)
    : kind === "video"
      ? pexelsVideo(record)
      : pexelsPhoto(record);

function searchUrl(provider: StockProvider, kind: StockKind, query: string) {
  const q = encodeURIComponent(query);
  if (provider === "pexels")
    return `https://api.pexels.com/${kind === "video" ? "videos" : "v1"}/search?query=${q}&per_page=${PER_PROVIDER}`;
  const base =
    kind === "video"
      ? "https://pixabay.com/api/videos/?"
      : "https://pixabay.com/api/?image_type=photo&";
  return `${base}q=${q}&per_page=${PER_PROVIDER}&safesearch=true`;
}

function itemUrl(provider: StockProvider, kind: StockKind, num: string) {
  if (provider === "pexels")
    return kind === "video"
      ? `https://api.pexels.com/videos/videos/${num}`
      : `https://api.pexels.com/v1/photos/${num}`;
  return `https://pixabay.com/api/${kind === "video" ? "videos/" : ""}?id=${num}`;
}

// Long side against long side and short against short, so orientation never rules a file out.
const fits = (f: StockFile, w: number, h: number) =>
  Math.max(f.width, f.height) <= Math.max(w, h) && Math.min(f.width, f.height) <= Math.min(w, h);
const area = (f: StockFile) => f.width * f.height;
const byUrl = (a: StockFile, b: StockFile) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0);

// Largest file at or under the project size; the smallest when none fits. Deterministic.
export function bestFile(
  files: readonly StockFile[],
  width: number,
  height: number,
): StockFile | null {
  const fitting = files.filter((f) => fits(f, width, height));
  if (fitting.length > 0) return [...fitting].sort((a, b) => area(b) - area(a) || byUrl(a, b))[0]!;
  return [...files].sort((a, b) => area(a) - area(b) || byUrl(a, b))[0] ?? null;
}

const allowed = (provider: StockProvider, raw: string) => {
  const url = new URL(raw);
  return url.port === "" && PROVIDER_HOSTS[provider].includes(url.hostname);
};
const photoExt = (raw: string) => {
  const ext = extname(new URL(raw).pathname).toLowerCase();
  return [".jpg", ".jpeg", ".png", ".webp"].includes(ext) ? ext : ".jpg";
};

const signalOf = (target: FetchTarget) => (target.signal ? { signal: target.signal } : {});

function parseItem(id: string, provider: StockProvider, kind: StockKind, text: string): Item {
  const reply: Json = JSON.parse(text);
  const record = provider === "pixabay" ? reply?.hits?.[0] : reply;
  const item = record ? parseOne(provider, kind, record) : null;
  if (!item || item.id !== id) throw new Error(`${id} was not found or has no usable file.`);
  return item;
}

function projectSize(journal: Journal, projectId: string): { width: number; height: number } {
  const { project } = journal.load(projectId);
  try {
    return resolveSequence(project);
  } catch {
    return FALLBACK_SIZE;
  }
}

function pickFile(item: Item, size: { width: number; height: number }) {
  const usable = item.files.filter((f) => allowed(item.provider, f.url));
  if (usable.length === 0)
    throw new NetError(
      "host_not_allowed",
      `${item.id} has no file on an allowed ${LABEL[item.provider]} host`,
    );
  return bestFile(usable, size.width, size.height)!;
}

const sourceOf = (item: Item, num: string): AssetSource => ({
  provider: item.provider,
  id: num,
  pageUrl: item.pageUrl,
  creator: item.creator,
  licence: LICENCE[item.provider],
});

export function createStock(deps: {
  net: ProviderNet;
  secrets: Secrets;
  log: (line: string) => void;
}) {
  const { net, secrets, log } = deps;

  async function credential(provider: StockProvider): Promise<Credential | null> {
    const value = await secrets.get(KEY[provider]);
    if (!value) return null;
    return provider === "pexels" ? { header: "authorization", value } : { query: "key", value };
  }
  const noKey = (provider: StockProvider) =>
    new Error(`No ${LABEL[provider]} key saved. Add one in Settings.`);

  async function requestItem(
    id: string,
    provider: StockProvider,
    url: string,
    cred: Credential,
    signal: { signal?: AbortSignal },
  ) {
    try {
      return (await net.request(provider, url, { credential: cred, ...signal })).text;
    } catch (error) {
      if (error instanceof NetError && error.status === 404)
        throw new Error(`${id} was not found; it may have been removed.`);
      throw error;
    }
  }

  // An earlier fetch left the file; reuse it (and its asset) instead of downloading again.
  async function downloadOnce(
    provider: StockProvider,
    url: string,
    path: string,
    projectFolder: string,
    signal: { signal?: AbortSignal },
  ) {
    if (existsSync(path)) return false;
    await net.download(provider, url, { projectFolder, name: basename(path), ...signal });
    return true;
  }

  async function importFetched(
    id: string,
    target: FetchTarget,
    path: string,
    source: AssetSource,
    fresh: boolean,
  ) {
    const imported = await importMedia({
      journal: target.journal,
      projectId: target.projectId,
      paths: [path],
      probe: target.probe,
      measureSound: target.measureSound,
      actor: target.actor,
      ...(target.runId ? { runId: target.runId } : {}),
      source,
      log,
    });
    if (imported.added.length > 0 || imported.reused.length > 0) return imported;
    if (fresh) rmSync(path, { force: true });
    throw new Error(
      `${id} downloaded but could not be imported: ${imported.failed[0]?.reason ?? "unreadable"}`,
    );
  }

  async function searchOne(
    provider: StockProvider,
    kind: StockKind,
    query: string,
    cred: Credential,
  ) {
    const started = performance.now();
    const { text } = await net.request(provider, searchUrl(provider, kind, query), {
      credential: cred,
    });
    const reply: Json = JSON.parse(text);
    const rows: unknown[] =
      provider === "pixabay" ? reply?.hits : kind === "video" ? reply?.videos : reply?.photos;
    const results = (Array.isArray(rows) ? rows : [])
      .map((r) => parseOne(provider, kind, r))
      .filter((r): r is Item => r !== null)
      .slice(0, PER_PROVIDER)
      .map(({ files: _f, ...result }) => result);
    log(
      `stock ${provider} search ${kind} ${results.length} results in ${Math.round(performance.now() - started)} ms`,
    );
    return results;
  }

  return {
    async search(rawQuery: string, kind: StockKind, provider?: StockProvider) {
      const query = rawQuery.trim();
      if (query.length < 1 || query.length > 100)
        throw new Error("Search text must be 1 to 100 characters.");
      if (provider) {
        const cred = await credential(provider);
        if (!cred) throw noKey(provider);
        return { results: await searchOne(provider, kind, query, cred), failed: [] };
      }
      const creds = await Promise.all(PROVIDERS.map(credential));
      const ready = PROVIDERS.flatMap((p, i) => (creds[i] ? [{ p, cred: creds[i] }] : []));
      if (ready.length === 0)
        throw new Error("No Pexels or Pixabay key saved. Add one in Settings.");
      const settled = await Promise.allSettled(
        ready.map(({ p, cred }) => searchOne(p, kind, query, cred)),
      );
      const lists: StockResult[][] = [];
      const failed: { provider: StockProvider; reason: string }[] = [];
      settled.forEach((s, i) => {
        if (s.status === "fulfilled") lists.push(s.value);
        else
          failed.push({
            provider: ready[i]!.p,
            reason: s.reason instanceof Error ? s.reason.message : "search failed",
          });
      });
      if (lists.length === 0)
        throw new Error(
          `Stock search failed: ${failed.map((f) => `${LABEL[f.provider]} ${f.reason}`).join("; ")}`,
        );
      const results: StockResult[] = [];
      for (let i = 0; results.length < MAX_RESULTS && lists.some((l) => i < l.length); i++)
        for (const list of lists)
          if (i < list.length && results.length < MAX_RESULTS) results.push(list[i]!);
      return { results, failed };
    },

    async fetch(id: string, target: FetchTarget): Promise<StockFetched> {
      const started = performance.now();
      const { provider, kind, num } = parseStockId(id);
      const cred = await credential(provider);
      if (!cred) throw noKey(provider);
      const signal = signalOf(target);
      const text = await requestItem(id, provider, itemUrl(provider, kind, num), cred, signal);
      const item = parseItem(id, provider, kind, text);
      const file = pickFile(item, projectSize(target.journal, target.projectId));
      const name = `${provider}-${kind}-${num}${kind === "video" ? ".mp4" : photoExt(file.url)}`;
      const path = join(target.projectFolder, "media", name);
      const fresh = await downloadOnce(provider, file.url, path, target.projectFolder, signal);
      const imported = await importFetched(id, target, path, sourceOf(item, num), fresh);
      log(
        `stock fetch ${id} ${file.width}x${file.height} in ${((performance.now() - started) / 1000).toFixed(1)} s`,
      );
      return { ...imported, width: file.width, height: file.height };
    },
  };
}

export type Stock = ReturnType<typeof createStock>;
