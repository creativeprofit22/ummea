// Calls and downloads for stock and generation providers: exact-host allowlist (or, for kie.ai
// result files, a public-https rule) checked on every redirect hop, one request at a time per host, 429/503 retries, cancel, redacted log lines.
// Mechanics after supa-video-produzah rights/src/net.rs.
import { mkdir, open as openFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import desktopPackage from "../../package.json";
import { abortable } from "./toolchain";

export type HostProvider = "elevenlabs" | "kie" | "pexels" | "pixabay";
// kie-files: kie.ai result files, served from undocumented per-file hosts; never sent a credential.
export type NetProvider = HostProvider | "kie-files";

// Exact, lowercase hostnames; https on port 443 only.
export const PROVIDER_HOSTS: Record<HostProvider, readonly string[]> = {
  elevenlabs: ["api.elevenlabs.io"],
  // The upload host takes the same key.
  kie: ["api.kie.ai", "kieai.redpandaai.co"],
  pexels: ["api.pexels.com", "images.pexels.com", "videos.pexels.com"],
  pixabay: ["pixabay.com", "cdn.pixabay.com"],
};

export type NetErrorCode =
  | "host_not_allowed"
  | "insecure_url"
  | "status"
  | "too_many_redirects"
  | "cancelled"
  | "timeout"
  | "network"
  | "too_large"
  | "bad_name"
  | "write";

// Messages name a host or status only, never a URL or key.
export class NetError extends Error {
  constructor(
    readonly code: NetErrorCode,
    message: string,
    readonly status?: number,
    /** True once the request may have reached the host; false while queued or waiting to retry. */
    readonly sent = false,
    /** The start of an error reply, without the key or links; only when errorDetail was asked for. */
    readonly detail?: string,
  ) {
    super(message);
    this.name = "NetError";
  }
}

const SENSITIVE_QUERY = new Set(["key", "api_key", "apikey", "token", "access_token", "signature"]);

export function redactUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "[bad url]";
  }
  url.username = "";
  url.password = "";
  url.hash = "";
  // Copy the names first: deleting while iterating skips entries.
  for (const name of new Set(url.searchParams.keys()))
    if (SENSITIVE_QUERY.has(name.toLowerCase())) url.searchParams.delete(name);
  return url.toString();
}

function allowedUrl(provider: NetProvider, raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new NetError("insecure_url", "not a valid https URL");
  }
  if (url.protocol !== "https:") throw new NetError("insecure_url", "only https URLs are allowed");
  if (url.username || url.password)
    throw new NetError("insecure_url", "URLs with a user name or password are not allowed");
  if (url.port !== "" || !hostAllowed(provider, url.hostname))
    throw new NetError("host_not_allowed", `host ${url.host} is not allowed for ${provider}`);
  return url;
}

// The URL parser already turns IPv4 shorthands (0x7f.1, 2130706433) into dotted form.
const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;

function hostAllowed(provider: NetProvider, hostname: string): boolean {
  if (provider !== "kie-files") return PROVIDER_HOSTS[provider].includes(hostname);
  const host = hostname.replace(/\.$/, "");
  if (host.startsWith("[") || IPV4.test(host)) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  return host.includes(".");
}

export type Credential = { header: string; value: string } | { query: string; value: string };
export type NetOptions = {
  method?: "GET" | "POST";
  /** Sent as a JSON body with content-type application/json. */
  json?: unknown;
  credential?: Credential;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  /** Keep the start of an error reply on NetError.detail. It may repeat the request: clean it first. */
  errorDetail?: boolean;
  /** True just before each try leaves, false when the host turned that try away (429, 503). */
  onSent?: (sent: boolean) => void;
};
export type DownloadOptions = NetOptions & { projectFolder: string; name: string };

const USER_AGENT = `ummea/${desktopPackage.version}`;
const MAX_REDIRECTS = 5;
const MAX_TRIES = 3;
const MAX_WAIT_MS = 30_000;
const REQUEST_MAX_BYTES = 4 * 1024 * 1024;
const DOWNLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const ERROR_DETAIL_CHARS = 4096;
const REQUEST_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const FILE_NAME = /^[A-Za-z0-9][\w.-]{0,119}$/;

type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;
const defaultSleep: Sleep = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  });

const isRedirect = (status: number) => [301, 302, 303, 307, 308].includes(status);
const formatMb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;
const tooLarge = (maxBytes: number) =>
  new NetError("too_large", `too large (over ${maxBytes} bytes)`);

// fetch unzips compressed bodies but keeps the compressed Content-Length, so skip it then.
function declaredLength(headers: Headers): number {
  const encoding = headers.get("content-encoding")?.trim().toLowerCase();
  if (encoding && encoding !== "identity") return Number.NaN;
  return Number(headers.get("content-length") ?? Number.NaN);
}

export type ProviderNet = {
  request(
    provider: NetProvider,
    url: string,
    opts?: NetOptions,
  ): Promise<{ status: number; text: string }>;
  download(
    provider: NetProvider,
    url: string,
    opts: DownloadOptions,
  ): Promise<{ path: string; bytes: number; ms: number }>;
};

export function createProviderNet(deps: {
  log: (line: string) => void;
  fetch?: typeof globalThis.fetch;
  sleep?: Sleep;
  now?: () => number;
}): ProviderNet {
  const fetcher = deps.fetch ?? globalThis.fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const tails = new Map<string, Promise<void>>();

  // Per-host queue: resolves when every earlier holder of this host has released.
  async function gate(host: string, signal: AbortSignal, fail: () => NetError) {
    const previous = tails.get(host) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => (release = resolve));
    const tail = previous.then(() => mine);
    tails.set(host, tail);
    try {
      await abortable(previous, signal, fail);
    } catch (error) {
      release();
      throw error;
    }
    return () => {
      release();
      if (tails.get(host) === tail) tails.delete(host);
    };
  }

  type Op = {
    provider: NetProvider;
    opts: NetOptions;
    signal: AbortSignal;
    fail: () => NetError;
    log: (line: string) => void;
    waited: number;
    sent: boolean;
  };

  function begin(provider: NetProvider, opts: NetOptions, defaultTimeout: number): Op {
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? defaultTimeout);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    if (provider === "kie-files" && opts.credential)
      throw new NetError("insecure_url", "kie-files never takes a credential");
    const fail = () =>
      opts.signal?.aborted
        ? new NetError("cancelled", "cancelled", undefined, op.sent)
        : new NetError("timeout", "timed out", undefined, op.sent);
    const secret = opts.credential?.value;
    const log = (line: string) => {
      let safe = line;
      if (secret) {
        safe = safe.split(secret).join("[key]");
        safe = safe.split(encodeURIComponent(secret)).join("[key]");
      }
      deps.log(safe);
    };
    const op: Op = { provider, opts, signal, fail, log, waited: 0, sent: false };
    return op;
  }

  function retryWait(header: string | null, attempt: number): number {
    const fallback = 1000 * 2 ** (attempt - 1);
    if (header === null) return fallback;
    const text = header.trim();
    if (/^\d+$/.test(text)) return Number(text) * 1000;
    const at = Date.parse(text);
    return Number.isNaN(at) ? fallback : Math.max(0, at - now());
  }

  async function fetchOnce(op: Op, url: URL, withCredential: boolean): Promise<Response> {
    const target = new URL(url);
    const headers: Record<string, string> = { "user-agent": USER_AGENT };
    const method = op.opts.method ?? "GET";
    let body: string | undefined;
    if (op.opts.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(op.opts.json);
    }
    const credential = op.opts.credential;
    if (withCredential && credential) {
      if ("header" in credential) headers[credential.header] = credential.value;
      else target.searchParams.set(credential.query, credential.value);
    }
    if (op.signal.aborted) throw op.fail();
    op.opts.onSent?.(true);
    op.sent = true;
    // The catch drops fetch errors: their message can carry the URL with a query key.
    try {
      return await fetcher(target.toString(), {
        method,
        headers,
        body,
        redirect: "manual",
        signal: op.signal,
      });
    } catch {
      throw op.signal.aborted
        ? op.fail()
        : new NetError("network", "network error", undefined, true);
    }
  }

  async function withRetries(op: Op, url: URL, withCredential: boolean): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      const response = await fetchOnce(op, url, withCredential);
      if (response.status !== 429 && response.status !== 503) return response;
      // The host refused this try, the last one included.
      op.opts.onSent?.(false);
      if (attempt >= MAX_TRIES) return response;
      const wait = retryWait(response.headers.get("retry-after"), attempt);
      await response.body?.cancel().catch(() => {});
      if (op.waited + wait > MAX_WAIT_MS)
        throw new NetError("status", `status ${response.status}`, response.status, true);
      // Nothing is sent until the next try.
      op.sent = false;
      op.log(`net ${op.provider} ${response.status}, retry ${attempt + 1} in ${wait} ms`);
      await abortable(sleep(wait, op.signal), op.signal, op.fail);
      op.waited += wait;
    }
  }

  // Returns a 2xx response with its host's gate still held; the caller releases after the body.
  async function open(op: Op, raw: string) {
    let url = allowedUrl(op.provider, raw);
    const origin = url.host;
    for (let hop = 0; ; hop++) {
      const release = await gate(url.host, op.signal, op.fail);
      let kept = false;
      try {
        const response = await withRetries(op, url, url.host === origin);
        if (isRedirect(response.status)) {
          await response.body?.cancel().catch(() => {});
          // Following would resend or drop the body; neither is safe for a paid call.
          if ((op.opts.method ?? "GET") !== "GET")
            throw new NetError("status", `status ${response.status}`, response.status);
          if (hop >= MAX_REDIRECTS)
            throw new NetError("too_many_redirects", `more than ${MAX_REDIRECTS} redirects`);
          const location = response.headers.get("location");
          if (!location) throw new NetError("status", `status ${response.status}`, response.status);
          url = allowedUrl(op.provider, new URL(location, url).toString());
          continue;
        }
        if (response.status < 200 || response.status >= 300) {
          const detail = op.opts.errorDetail ? await errorDetail(op, response) : undefined;
          await response.body?.cancel().catch(() => {});
          throw new NetError("status", `status ${response.status}`, response.status, true, detail);
        }
        kept = true;
        return { response, release, url };
      } finally {
        if (!kept) release();
      }
    }
  }

  async function readChunk(op: Op, reader: ReadableStreamDefaultReader<Uint8Array>) {
    try {
      return await abortable(reader.read(), op.signal, op.fail);
    } catch (error) {
      if (error instanceof NetError) throw error;
      throw op.signal.aborted ? op.fail() : new NetError("network", "connection lost");
    }
  }

  async function pump(
    op: Op,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    maxBytes: number,
    onChunk: (chunk: Uint8Array) => Promise<void> | void,
  ): Promise<number> {
    let bytes = 0;
    for (;;) {
      const next = await readChunk(op, reader);
      if (next.done) return bytes;
      bytes += next.value.byteLength;
      if (bytes > maxBytes) throw tooLarge(maxBytes);
      await onChunk(next.value);
    }
  }

  // Streams the body chunk by chunk, stopping at maxBytes or on cancel.
  async function readBody(
    op: Op,
    response: Response,
    maxBytes: number,
    onChunk: (chunk: Uint8Array) => Promise<void> | void,
  ): Promise<number> {
    const declared = declaredLength(response.headers);
    const known = Number.isFinite(declared);
    if (known && declared > maxBytes) throw tooLarge(maxBytes);
    if (!response.body) return 0;
    const reader = response.body.getReader();
    const bytes = await pump(op, reader, maxBytes, onChunk).catch(async (error: unknown) => {
      await reader.cancel().catch(() => {});
      throw error;
    });
    if (known && bytes !== declared)
      throw new NetError("network", `truncated: got ${bytes} of ${declared} bytes`);
    return bytes;
  }

  async function errorDetail(op: Op, response: Response): Promise<string> {
    const text = new TextDecoder();
    let kept = "";
    // Cut only after the key is out, so no part of it is left at the cut. A reply that breaks off
    // still gives its start.
    await readBody(op, response, REQUEST_MAX_BYTES, (c) => {
      kept += text.decode(c, { stream: true });
    }).catch(() => {});
    const secret = op.opts.credential?.value;
    if (secret) kept = kept.split(secret).join("[key]");
    return kept.slice(0, ERROR_DETAIL_CHARS).replace(/\bhttps?:\/\/[^\s"]+/gi, "[url]");
  }

  const elapsed = (started: number) => Math.round(performance.now() - started);

  return {
    async request(provider, url, opts = {}) {
      const started = performance.now();
      const op = begin(provider, opts, REQUEST_TIMEOUT_MS);
      try {
        const { response, release, url: final } = await open(op, url);
        try {
          const chunks: Uint8Array[] = [];
          await readBody(op, response, opts.maxBytes ?? REQUEST_MAX_BYTES, (c) => {
            chunks.push(c);
          });
          const text = new TextDecoder().decode(Buffer.concat(chunks));
          op.log(
            `net ${provider} ${opts.method ?? "GET"} ${redactUrl(final.toString())} ${response.status} in ${elapsed(started)} ms`,
          );
          return { status: response.status, text };
        } finally {
          release();
        }
      } catch (error) {
        const failure =
          error instanceof NetError ? error : new NetError("network", "network error");
        op.log(`net ${provider} failed: ${failure.message} in ${elapsed(started)} ms`);
        throw failure;
      }
    },

    async download(provider, url, opts) {
      const started = performance.now();
      const op = begin(provider, opts, DOWNLOAD_TIMEOUT_MS);
      const media = join(opts.projectFolder, "media");
      const path = join(media, opts.name);
      const part = `${path}.part`;
      let wrote = false;
      try {
        if (!FILE_NAME.test(opts.name) || opts.name.endsWith(".part"))
          throw new NetError("bad_name", "name must be a plain file name");
        const { response, release } = await open(op, url);
        try {
          const file = await mkdir(media, { recursive: true })
            .then(() => openFile(part, "w"))
            .catch(() => {
              throw new NetError("write", "could not create the file");
            });
          wrote = true;
          let bytes: number;
          try {
            bytes = await readBody(op, response, opts.maxBytes ?? DOWNLOAD_MAX_BYTES, (c) =>
              file.write(c).then(
                () => {},
                () => {
                  throw new NetError("write", "could not write the file");
                },
              ),
            );
          } finally {
            await file.close().catch(() => {});
          }
          await rename(part, path).catch(() => {
            throw new NetError("write", "could not move the file into place");
          });
          const ms = elapsed(started);
          op.log(`net ${provider} download ${formatMb(bytes)} to media/${opts.name} in ${ms} ms`);
          return { path, bytes, ms };
        } finally {
          release();
        }
      } catch (error) {
        if (wrote) await rm(part, { force: true }).catch(() => {});
        const failure =
          error instanceof NetError ? error : new NetError("network", "network error");
        op.log(`net ${provider} failed: ${failure.message} in ${elapsed(started)} ms`);
        throw failure;
      }
    },
  };
}
