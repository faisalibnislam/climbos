// Test-only fake fetch. No network is ever used in tests.

export type FakeReply = { status?: number; json?: unknown; headers?: Record<string, string> };
export type FakeCall = { url: string; method: string; headers: Record<string, string>; body: any };

/** Replies are served in order, one per request; `check` sees each call first. */
export function scriptedFetch(replies: FakeReply[]) {
  const calls: FakeCall[] = [];
  const queue = [...replies];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const raw = typeof init?.body === "string" ? init.body : null;
    calls.push({ url, method: init?.method ?? "GET", headers, body: raw ? JSON.parse(raw) : null });
    const r = queue.shift();
    if (!r) throw new Error(`Unexpected request ${url}`);
    return new Response(r.json === undefined ? "" : JSON.stringify(r.json), {
      status: r.status ?? 200,
      headers: { "content-type": "application/json", ...r.headers },
    });
  }) as typeof fetch;
  const sleeps: number[] = [];
  const sleep = async (ms: number) => {
    sleeps.push(ms);
  };
  return { fetch: impl, calls, sleeps, sleep, remaining: () => queue.length };
}

export async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}
