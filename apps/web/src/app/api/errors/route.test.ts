import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const DSN = "https://pubkey@o1.ingest.us.sentry.io/2";
const envelope = (dsn: string, event: object) => [JSON.stringify({ dsn, sent_at: "2026-12-21T00:00:00Z" }), JSON.stringify({ type: "event" }), JSON.stringify(event)].join("\n");
const post = (body: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) => POST(new Request("http://localhost/api/errors", { method: "POST", body, headers }));
const crash = {
  message: "Failed for ann@x.com at https://shop.com/cart?id=42",
  user: { email: "ann@x.com" },
  request: { url: "https://climbos.app/app?token=1", headers: { cookie: "s=1" } },
  exception: { values: [{ type: "Error", value: "The page said: call +1 415 555 0100 or ann@x.com" }] },
  breadcrumbs: [{ category: "console", message: "persona notes" }, { category: "navigation", data: { to: "/app/tests/abc?x=1" } }],
};

describe("POST /api/errors", () => {
  const fetch = vi.fn(async () => new Response(null, { status: 200 }));
  beforeEach(() => { vi.stubGlobal("fetch", fetch); fetch.mockClear(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("answers 204 and sends nothing without a DSN", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    expect((await post(envelope(DSN, crash))).status).toBe(204);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("scrubs the event again and sends it to the DSN's address", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    expect((await post(envelope(DSN, crash))).status).toBe(204);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://o1.ingest.us.sentry.io/api/2/envelope/");
    const body = String(init.body);
    expect(body).not.toContain("@");
    expect(body).not.toMatch(/token|cookie|persona|415|id=42/);
    const [, header, item] = body.split("\n");
    expect(JSON.parse(header!)).toEqual({ type: "event" });
    expect(JSON.parse(item!).breadcrumbs).toEqual([{ category: "navigation", data: { to: "/app/tests/abc" } }]);
  });

  it("sends nothing for another project's DSN", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    expect((await post(envelope("https://other@o9.ingest.us.sentry.io/9", crash))).status).toBe(204);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends only events, not replays or attachments", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    const body = [JSON.stringify({ dsn: DSN }), JSON.stringify({ type: "attachment", length: 5 }), "hello", JSON.stringify({ type: "replay_recording" }), "{}", JSON.stringify({ type: "event" }), JSON.stringify({ message: "x" })].join("\n");
    expect((await post(body)).status).toBe(204);
    const sent = String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(sent).not.toMatch(/hello|attachment|replay/);
    expect(sent).toContain('"message":"x"');
  });

  it("takes reports only from climbOS's own pages", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    expect((await post(envelope(DSN, crash), { "sec-fetch-site": "cross-site", origin: "https://evil.example" })).status).toBe(403);
    expect((await post(envelope(DSN, crash), {})).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
    expect((await post(envelope(DSN, crash), { origin: "http://localhost" })).status).toBe(204);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("knows its own DSN however it is written", async () => {
    vi.stubEnv("SENTRY_DSN", `${DSN}/`);
    expect((await post(envelope("https://pubkey@O1.ingest.US.sentry.io/2", crash))).status).toBe(204);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("refuses more than 200 KB", async () => {
    vi.stubEnv("SENTRY_DSN", DSN);
    expect((await post("x".repeat(201 * 1024))).status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
  });
});
