// Copyright (c) 2026 the Climbos authors. Licensed under AGPL-3.0-or-later.
// Test helper: a fetch that serves a fixture site from memory. No network.

export type Route = {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  /** Wait this long before answering (honours the abort signal). */
  delayMs?: number;
};

export type FakeSite = Record<string, Route | ((url: string) => Route)>;

export type FakeFetch = typeof fetch & { requests: string[] };

const NOT_FOUND: Route = {
  status: 404,
  headers: { "content-type": "text/html" },
  body: "<html><head><title>Not found</title></head><body><h1>Not found</h1></body></html>",
};

function wait(ms: number, signal: AbortSignal | null | undefined) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

export function fakeFetch(site: FakeSite, fallback: Route = NOT_FOUND): FakeFetch {
  const requests: string[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    requests.push(url);
    const entry = site[url];
    const route = typeof entry === "function" ? entry(url) : (entry ?? fallback);
    if (route.delayMs) await wait(route.delayMs, init?.signal);
    if (init?.signal?.aborted) throw init.signal.reason;
    const status = route.status ?? 200;
    const nullBody = status === 204 || status === 304 || (status >= 300 && status < 400);
    return new Response(nullBody ? null : (route.body ?? ""), {
      status,
      headers: route.headers ?? { "content-type": "text/html; charset=utf-8" },
    });
  };
  return Object.assign(impl as typeof fetch, { requests });
}

const FILLER =
  "We fix leaking taps, blocked drains and broken boilers across the city with friendly local plumbers who turn up on time and explain every job clearly before starting work".split(
    " ",
  );

/** `count` words of plain filler text, varied by `seed`. */
export function words(count: number, seed = ""): string {
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(FILLER[i % FILLER.length]!);
  return `${seed} ${out.join(" ")}`.trim();
}

export function html(opts: {
  title?: string;
  meta?: string;
  head?: string;
  body: string;
}): Route {
  const title = opts.title === undefined ? "" : `<title>${opts.title}</title>`;
  const meta =
    opts.meta === undefined ? "" : `<meta name="description" content="${opts.meta}">`;
  return {
    headers: { "content-type": "text/html; charset=utf-8" },
    body: `<!doctype html><html><head>${title}${meta}${opts.head ?? ""}</head><body>${opts.body}</body></html>`,
  };
}

export function redirect(to: string, status = 301): Route {
  return { status, headers: { location: to } };
}
