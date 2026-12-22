// Opening a link a person names: what is refused is let go at once, and stopping never waits for a name lookup. Nothing here reaches the internet.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
const lookup = vi.hoisted(() => vi.fn());
const agents = vi.hoisted(() => [] as { closed: number; destroyed: number }[]);
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("undici", () => ({ Agent: class { closed = 0; destroyed = 0; constructor() { agents.push(this); } async close() { this.closed++; } async destroy() { this.destroyed++; } } }));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } }));
const { fetchPublic } = await import("./link");

const PUBLIC = [{ address: "93.184.216.34", family: 4 }], web = vi.fn();
let cancelled: number;
/** An answer whose body goes on for ever, so only cancelling ends it. */
const endless = (init: ResponseInit) => new Response(new ReadableStream({ pull: (c) => { c.enqueue(new Uint8Array(1000)); }, cancel: () => { cancelled++; } }), init);
const type = (mime: string, more: Record<string, string> = {}) => ({ headers: { "content-type": mime, ...more } });
const open = (o: object = {}) => fetchPublic("https://shop.example/a", { allowed: (m) => m === "text/html", most: 5000, seconds: 30, accept: "text/html", ...o }).then(() => "opened", (e: Error) => e.message);
beforeEach(() => { cancelled = 0; agents.length = 0; lookup.mockReset(); lookup.mockImplementation(async (host: string) => (host === "inside.example" ? [{ address: "10.0.0.1", family: 4 }] : PUBLIC)); web.mockReset(); vi.stubGlobal("fetch", web); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("a refusal closes the answer and its connection", () => {
  test.each([
    ["the wrong type", () => endless(type("application/zip"))],
    ["too large by its own word", () => endless(type("text/html", { "content-length": "9000" }))],
    ["too large as it arrives", () => endless(type("text/html"))],
    ["a sign-in", () => endless({ status: 401 })],
    ["a missing page", () => endless({ status: 404 })],
    ["a site that is down", () => endless({ status: 503 })],
    ["a redirect to a private address", () => endless({ status: 302, headers: { location: "https://inside.example/" } })],
    ["one redirect after another", () => endless({ status: 302, headers: { location: "https://shop.example/b" } })],
  ])("%s", async (_, answer) => {
    web.mockImplementation(async () => answer());
    expect(await open()).not.toBe("opened");
    expect(cancelled).toBe(web.mock.calls.length);
    expect(agents.at(-1)!.destroyed).toBe(1);
    expect(agents.every((a) => a.closed + a.destroyed > 0)).toBe(true);
    expect(web.mock.calls.some(([url]) => String(url).includes("inside"))).toBe(false);
  });
  test("a file that is read whole only closes its connection", async () => {
    web.mockResolvedValue(new Response("<p>Hi", type("text/html")));
    expect(await open()).toBe("opened");
    expect(agents[0]).toMatchObject({ closed: 1, destroyed: 0 });
  });
});

describe("stopping", () => {
  test("ends at once while a name is looked up, and opens nothing when the answer comes", async () => {
    let answer!: (found: typeof PUBLIC) => void;
    lookup.mockImplementation(() => new Promise((done) => { answer = done; }));
    const stop = new AbortController(), work = open({ signal: stop.signal });
    stop.abort();
    expect(await work).toMatch(/didn’t open/);
    answer(PUBLIC); await Promise.resolve();
    expect(web).not.toHaveBeenCalled();
  });
  test("before it starts, asks for no name at all", async () => {
    expect(await open({ signal: AbortSignal.abort() })).toMatch(/didn’t open/);
    expect(lookup).not.toHaveBeenCalled();
  });
});
