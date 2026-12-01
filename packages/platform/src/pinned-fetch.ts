// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// The pinned fetches (pinned-fetch.node.ts) for the Mac app's background
// window, where a web view can't choose the address a connection goes to:
// the name is resolved by the shell, every address is checked here with the
// caller's `allowed`, and the shell's Rust (src-tauri/src/net.rs) connects to
// exactly the checked address, keeping the name for TLS and Host. Redirects
// are followed by hand, each hop resolved and checked again.

import { netBackend, type PinnedResponse } from "./backend";
import { bytesOf } from "./buffer";
import { isIP } from "./net";
import { BlockedAddressError, PinnedAddressError, type PinnedPost, type PinnedPostResponse, type PostTransport } from "./pinned-types";

export { BlockedAddressError, PinnedAddressError, type PinnedPost, type PinnedPostResponse, type PostTransport };

const MAX_REDIRECTS = 20;
const DEFAULT_TIMEOUT_MS = 60_000;
/** A web page or API answer; larger bodies are cut off by the shell, as callers cap far below this. */
const MAX_BYTES = 64 * 1024 * 1024;

/** Whether `allowed` refuses private addresses: then Rust checks the address again before connecting. */
const refusesPrivate = (allowed: (ip: string) => boolean) => !allowed("127.0.0.1") && !allowed("10.0.0.1") && !allowed("::1");

async function checkedAddress(hostname: string, allowed: (ip: string) => boolean): Promise<string> {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (!allowed(host)) throw new BlockedAddressError(`${host} is a private or internal address`);
    return host;
  }
  const found = await netBackend().lookup(host, 0);
  if (found.length === 0 || found.some((a) => !allowed(a.address))) throw new BlockedAddressError(`${host} resolves to a private or internal address`);
  return found[0]!.address;
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  return reason instanceof Error ? reason : Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
}

function raced<T>(p: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

async function bodyBytes(body: BodyInit | null | undefined): Promise<Uint8Array | null> {
  if (body === null || body === undefined) return null;
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return bytesOf(body as ArrayBufferView);
  return new Uint8Array(await new Response(body).arrayBuffer());
}

function headerPairs(h: HeadersInit | undefined): [string, string][] {
  const out: [string, string][] = [];
  new Headers(h).forEach((v, k) => out.push([k, v]));
  return out;
}

/** A fetch that only ever connects to addresses `allowed` accepts. */
export function pinnedFetch(allowed: (ip: string) => boolean): typeof fetch {
  const refuse = refusesPrivate(allowed);
  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const req = input instanceof Request ? input : null;
    let url = new URL(req ? req.url : String(input));
    let method = (init.method ?? req?.method ?? "GET").toUpperCase();
    let headers = headerPairs(init.headers ?? req?.headers);
    let body = await bodyBytes(init.body ?? (req && method !== "GET" && method !== "HEAD" ? await req.arrayBuffer() : null));
    const redirect = init.redirect ?? req?.redirect ?? "follow";
    const signal = init.signal ?? req?.signal ?? null;
    for (let hop = 0; ; hop++) {
      if (signal?.aborted) throw abortError(signal);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new TypeError(`fetch failed: unsupported protocol ${url.protocol}`);
      const address = await raced(checkedAddress(url.hostname, allowed), signal);
      const res: PinnedResponse = await raced(
        netBackend().fetchPinned({ url: url.toString(), address, method, headers, body, timeoutMs: DEFAULT_TIMEOUT_MS, maxBytes: MAX_BYTES, refusePrivate: refuse }, signal ?? undefined),
        signal,
      );
      const location = res.headers.find(([k]) => k.toLowerCase() === "location")?.[1];
      if (redirect === "follow" && location && [301, 302, 303, 307, 308].includes(res.status)) {
        if (hop >= MAX_REDIRECTS) throw new TypeError("fetch failed: redirect count exceeded");
        url = new URL(location, url);
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
          method = "GET";
          body = null;
          headers = headers.filter(([k]) => !/^content-(type|length)$/i.test(k));
        }
        continue;
      }
      if (redirect === "error" && location && res.status >= 300 && res.status < 400) throw new TypeError("fetch failed: unexpected redirect");
      const noBody = res.status === 204 || res.status === 205 || res.status === 304 || method === "HEAD";
      const out = new Response(noBody ? null : (res.body as Uint8Array<ArrayBuffer>), { status: res.status, statusText: res.statusText, headers: res.headers });
      Object.defineProperty(out, "url", { value: res.url || url.toString() });
      Object.defineProperty(out, "redirected", { value: hop > 0 });
      return out;
    }
  }) as typeof fetch;
}

/** Node only: the window resolves and checks before connecting instead (pinnedFetch). */
export function guardedLookup(): never {
  throw new Error("guardedLookup is Node's; the background window checks addresses in pinnedFetch.");
}

/** Node only: the window's transport pins the address in Rust (pinnedHttpsTransport). */
export function pinnedLookup(): never {
  throw new Error("pinnedLookup is Node's; the background window pins addresses in Rust.");
}

/** One webhook POST, connected to the checked address by the shell; redirects never followed, the answer's body ignored. */
export function pinnedHttpsTransport(allowed: (ip: string) => boolean): PostTransport {
  return async (req: PinnedPost): Promise<PinnedPostResponse> => {
    if (isIP(req.address) === 0 || !allowed(req.address)) throw new PinnedAddressError("The webhook address isn't allowed.");
    const res = await netBackend()
      .fetchPinned({
        url: req.url.toString(),
        address: req.address,
        method: "POST",
        headers: Object.entries(req.headers),
        body: new TextEncoder().encode(req.body),
        timeoutMs: req.timeoutMs,
        maxBytes: req.maxBodyBytes,
        refusePrivate: refusesPrivate(allowed),
      })
      .catch((e: unknown) => {
        if (e instanceof Error && /timed? ?out/i.test(e.message)) throw Object.assign(new Error("The endpoint didn't answer in time."), { name: "TimeoutError" });
        throw e;
      });
    return { status: res.status };
  };
}

/** The window's fetch (the shell's HTTP plugin) has no 10 s connect limit to lift. */
export function patientFetch(_connectTimeoutMs: number): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => fetch(input, init)) as typeof fetch;
}
