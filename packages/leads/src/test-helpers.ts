// Test-only fake fetch. No network is ever used in tests.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8");
}

export type FakeRoute = { status?: number; body?: string; headers?: Record<string, string> };

export type FakeCall = { url: string; method: string; body: string | null; headers: Record<string, string>; at: number };

/** Routes are keyed by full URL; anything unrouted returns 404. */
export function fakeFetch(routes: Record<string, FakeRoute | ((url: string) => FakeRoute)>) {
  const calls: FakeCall[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : null, headers, at: Date.now() });
    const r = routes[url];
    const route = typeof r === "function" ? r(url) : r;
    if (!route) return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
    return new Response(route.body ?? "", {
      status: route.status ?? 200,
      headers: { "content-type": "text/html; charset=utf-8", ...route.headers },
    });
  }) as typeof fetch;
  return { fetch: impl, calls };
}
